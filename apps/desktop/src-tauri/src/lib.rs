mod gdb_server;
mod toolchain;

use std::ops::{Deref, DerefMut};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use notify::{EventKind as NotifyKind, RecommendedWatcher, RecursiveMode, Watcher};
use pulse_qemu_bridge::{
    QemuDownloadManifest, QemuOptions, QemuRuntimeManager, QemuRuntimeStatus, QemuSession,
    WifiControlRequest, WifiControlResponse,
};
use pulse_sim::{
    debug_map::SourceStepMode, find_mcu_profile, FirmwareImage, McuArch, McuProfile, PinLevel,
    RuntimeEngine, SimSession, Simulator,
};
use serde::Serialize;
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

use gdb_server::{start_gdb_server, stop_gdb_server, GdbServerHandle, GdbServerStatusDto};
use toolchain::{
    compile_c_for_profile, detect_toolchains, resolve_safe_source_file,
    toolchain_label_for_profile, CompiledArtifact, ToolchainInfoDto,
};
#[cfg(test)]
use toolchain::{compile_with_sdcc_artifact, run_command_with_timeout};

pub(crate) enum ActiveSession {
    Native(Box<Simulator>),
    Qemu(Box<QemuSession>),
}

impl Deref for ActiveSession {
    type Target = dyn SimSession + Send;

    fn deref(&self) -> &Self::Target {
        match self {
            ActiveSession::Native(s) => &**s,
            ActiveSession::Qemu(q) => &**q,
        }
    }
}

impl DerefMut for ActiveSession {
    fn deref_mut(&mut self) -> &mut Self::Target {
        match self {
            ActiveSession::Native(s) => &mut **s,
            ActiveSession::Qemu(q) => &mut **q,
        }
    }
}

pub(crate) struct SimInner {
    pub(crate) sim: ActiveSession,
    /// 最近一次编译的 C 源文件（用于定位 .cdb 中引用的源码）
    pub(crate) c_source: Option<PathBuf>,
    /// 最近一次加载的 ELF/固件所在目录（用于安全解析 DWARF 相对/同目录源码）
    pub(crate) source_root: Option<PathBuf>,
    pub(crate) qemu_custom_path: Option<PathBuf>,
    pub(crate) qemu_app_data_dir: Option<PathBuf>,
}

pub struct SimState {
    inner: Arc<Mutex<SimInner>>,
    watcher: Mutex<Option<RecommendedWatcher>>,
    gdb_server: Mutex<Option<GdbServerHandle>>,
    qemu_downloading: Arc<AtomicBool>,
    qemu_download_cancel: Arc<AtomicBool>,
}

impl SimState {
    fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(SimInner {
                sim: ActiveSession::Native(Box::new(Simulator::new())),
                c_source: None,
                source_root: None,
                qemu_custom_path: None,
                qemu_app_data_dir: None,
            })),
            watcher: Mutex::new(None),
            gdb_server: Mutex::new(None),
            qemu_downloading: Arc::new(AtomicBool::new(false)),
            qemu_download_cancel: Arc::new(AtomicBool::new(false)),
        }
    }
}

fn switch_session_mcu(inner: &mut SimInner, model_id: &str) -> Result<&'static McuProfile, String> {
    let profile = find_mcu_profile(model_id).ok_or_else(|| format!("未知 MCU 型号: {model_id}"))?;
    if profile.runtime_engine == RuntimeEngine::Qemu {
        // 先销毁旧 QEMU 子进程再创建新会话，确保端口与锁释放
        inner.sim = ActiveSession::Native(Box::new(Simulator::new()));
        let q = QemuSession::new(
            profile,
            inner.qemu_app_data_dir.clone(),
            inner.qemu_custom_path.clone(),
        );
        inner.sim = ActiveSession::Qemu(Box::new(q));
        Ok(profile)
    } else {
        if matches!(inner.sim, ActiveSession::Qemu(_)) {
            inner.sim = ActiveSession::Native(Box::new(Simulator::new()));
        }
        match &mut inner.sim {
            ActiveSession::Native(s) => s.select_mcu(model_id),
            ActiveSession::Qemu(_) => unreachable!(),
        }
    }
}

#[derive(Clone, Serialize)]
struct HexReloadedPayload {
    path: String,
    bytes: usize,
}

#[derive(Serialize)]
struct CompileResult {
    ihx_path: String,
    cdb_loaded: bool,
    current_loc: Option<SourceLocDto>,
    /// 编译器 stdout + stderr（含警告）
    log: String,
    /// 使用的工具链标识（sdcc / arm-none-eabi-gcc / riscv32-gcc）
    toolchain: String,
}

#[derive(Serialize, Debug)]
struct SourceFileDto {
    /// .cdb 中记录的文件名（SDCC 只记录基名）
    name: String,
    /// 解析后的绝对路径（若能定位）
    path: Option<String>,
    /// 源码全文（无法读取时为 None）
    text: Option<String>,
    /// 可设断点的行及其首个指令地址 [(line, addr)]
    lines: Vec<(u32, u32)>,
}

#[derive(Serialize, Debug)]
struct DebugInfoDto {
    source: Option<String>,
    files: Vec<SourceFileDto>,
}

/// 源文件读取上限，避免异常大文件拖慢 IPC
const MAX_SOURCE_BYTES: u64 = 2 * 1024 * 1024;

/// 汇总当前调试信息：仅读取 .cdb 中出现、且位于源文件同目录下的文件
fn collect_debug_info(inner: &SimInner) -> DebugInfoDto {
    let root = inner
        .c_source
        .as_ref()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .or_else(|| inner.source_root.clone());
    let files = inner
        .sim
        .debug_map()
        .files()
        .into_iter()
        .map(|name| {
            let resolved =
                resolve_safe_source_file(&name, root.as_deref(), inner.c_source.as_deref());
            let text = resolved.as_ref().and_then(|p| {
                let len = std::fs::metadata(p).ok()?.len();
                (len <= MAX_SOURCE_BYTES)
                    .then(|| std::fs::read_to_string(p).ok())
                    .flatten()
            });
            SourceFileDto {
                lines: inner.sim.debug_map().line_addrs(&name),
                path: resolved.map(|p| p.to_string_lossy().into_owned()),
                text,
                name,
            }
        })
        .collect();
    DebugInfoDto {
        source: inner
            .c_source
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned()),
        files,
    }
}

#[derive(Serialize)]
struct SourceLocDto {
    file: String,
    line: u32,
}

/// 加载固件时尝试加载同目录伴随的 .cdb 调试信息与 .c 源码
fn load_companion_debug_info(inner: &mut SimInner, hex_path: &std::path::Path) {
    let cdb_path = hex_path.with_extension("cdb");
    if cdb_path.is_file() {
        if let Ok(cdb) = std::fs::read_to_string(&cdb_path) {
            inner.sim.load_cdb(&cdb);
        }
    }
    let same_c = hex_path.with_extension("c");
    let parent_c = hex_path
        .parent()
        .and_then(|p| p.parent())
        .and_then(|p| hex_path.file_stem().map(|s| p.join(s).with_extension("c")));
    inner.c_source = if same_c.is_file() {
        Some(same_c)
    } else {
        parent_c.filter(|p| p.is_file())
    };
}

/// 弹出系统原生文件选择框并返回选中路径（必须异步调用非阻塞 pick_file，避免主线程死锁）
#[tauri::command]
async fn sim_pick_file(
    title: String,
    filter_name: String,
    extensions: Vec<String>,
    app: AppHandle,
) -> Option<String> {
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    let ext_refs: Vec<&str> = extensions.iter().map(String::as_str).collect();
    app.dialog()
        .file()
        .set_title(&title)
        .add_filter(&filter_name, &ext_refs)
        .pick_file(move |fp| {
            let path = fp
                .and_then(|p| p.into_path().ok())
                .map(|p| p.to_string_lossy().into_owned());
            let _ = tx.try_send(path);
        });
    rx.recv().await.flatten()
}

/// 加载本地 .hex 文件，并可选开启文件变更自动热重载
#[tauri::command]
fn sim_load_hex_file(
    path: String,
    auto_reload: bool,
    app: AppHandle,
    state: State<'_, SimState>,
) -> Result<Response, String> {
    let target = PathBuf::from(&path)
        .canonicalize()
        .map_err(|e| format!("无法定位固件路径: {e}"))?;

    let hex_text = std::fs::read_to_string(&target).map_err(|e| format!("读取 .hex 失败: {e}"))?;

    let frame = {
        let mut guard = state.inner.lock().unwrap();
        let _ = guard
            .sim
            .load_hex(&hex_text)
            .map_err(|e| format!("Intel HEX 解析失败: {e:?}"))?;
        guard.sim.clear_debug_map();
        guard.c_source = None;
        guard.source_root = None;
        load_companion_debug_info(&mut guard, &target);
        guard.sim.take_frame()
    };

    // 重置或启动父目录文件监听（兼容编译器原子重命名写入）
    let mut watcher_slot = state.watcher.lock().unwrap();
    *watcher_slot = None;

    if auto_reload {
        let watch_dir = target
            .parent()
            .ok_or_else(|| "无法获取固件所在目录".to_string())?
            .to_path_buf();
        let target_file = target.clone();
        let shared_inner = Arc::clone(&state.inner);
        let app_handle = app.clone();
        let mut last_reload = Instant::now() - Duration::from_secs(1);

        let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            let Ok(event) = res else { return };
            if !matches!(event.kind, NotifyKind::Modify(_) | NotifyKind::Create(_)) {
                return;
            }
            let target_name = target_file.file_name();
            if !event.paths.iter().any(|p| {
                p == &target_file || (target_name.is_some() && p.file_name() == target_name)
            }) {
                return;
            }
            // 150ms 防抖，避免编译器连续写盘触发多次重载
            if last_reload.elapsed() < Duration::from_millis(150) {
                return;
            }
            last_reload = Instant::now();

            // 轻微等待文件落盘完成
            std::thread::sleep(Duration::from_millis(30));
            if let Ok(content) = std::fs::read_to_string(&target_file) {
                let mut guard = shared_inner.lock().unwrap();
                if let Ok(bytes) = guard.sim.load_hex(&content) {
                    guard.sim.clear_debug_map();
                    guard.c_source = None;
                    load_companion_debug_info(&mut guard, &target_file);
                    let _ = app_handle.emit(
                        "pulse://hex-reloaded",
                        HexReloadedPayload {
                            path: target_file.to_string_lossy().into_owned(),
                            bytes,
                        },
                    );
                }
            }
        })
        .map_err(|e| format!("创建文件监听器失败: {e}"))?;

        watcher
            .watch(&watch_dir, RecursiveMode::NonRecursive)
            .map_err(|e| format!("监听目录失败: {e}"))?;
        *watcher_slot = Some(watcher);
    }

    Ok(Response::new(frame))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionMetaPayload {
    engine: String,
    image_bytes: usize,
    debug_format: String,
    guest_ip: Option<String>,
}

fn load_firmware_by_format(
    sim: &mut dyn SimSession,
    format: &str,
    data: &[u8],
    base_addr: u32,
) -> Result<usize, String> {
    match format.trim().to_ascii_lowercase().as_str() {
        "ihx" | "hex" => {
            let s = std::str::from_utf8(data).map_err(|e| format!("HEX UTF-8 解码失败: {e}"))?;
            sim.load_firmware(FirmwareImage::IntelHex(s))
                .map_err(|e| format!("{e}"))
        }
        "elf" => sim
            .load_firmware(FirmwareImage::Elf(data))
            .map_err(|e| format!("{e}")),
        "bin" => sim
            .load_firmware(FirmwareImage::RawBin { data, base_addr })
            .map_err(|e| format!("{e}")),
        "esp-flash" => sim
            .load_firmware(FirmwareImage::EspFlashImage(data))
            .map_err(|e| format!("{e}")),
        other => Err(format!("不支持的固件格式: {other}")),
    }
}

/// 加载前端传入的 Intel HEX 文本（浏览器文件选择 / 拖拽），停止旧的文件热重载监听
#[tauri::command]
fn sim_load_hex_text(hex: String, state: State<'_, SimState>) -> Result<Response, String> {
    *state.watcher.lock().unwrap() = None;
    let mut guard = state.inner.lock().unwrap();
    guard
        .sim
        .load_hex(&hex)
        .map_err(|e| format!("Intel HEX 解析失败: {e:?}"))?;
    guard.sim.clear_debug_map();
    guard.c_source = None;
    guard.source_root = None;
    Ok(Response::new(guard.sim.take_frame()))
}

/// 加载前端传入的多格式二进制固件（.hex / .ihx / .elf / .bin / .esp-flash）
#[tauri::command]
fn sim_load_firmware_bytes(
    format: String,
    data: Vec<u8>,
    base_addr: u32,
    state: State<'_, SimState>,
) -> Result<Response, String> {
    *state.watcher.lock().unwrap() = None;
    let mut guard = state.inner.lock().unwrap();
    guard.sim.clear_debug_map();
    guard.c_source = None;
    guard.source_root = None;
    load_firmware_by_format(&mut *guard.sim, &format, &data, base_addr)?;
    Ok(Response::new(guard.sim.take_frame()))
}

/// 统一多架构本地路径固件加载契约（支持 modelId 切换并推送 `pulse://session-meta`）
#[tauri::command]
async fn sim_load_firmware(
    model_id: Option<String>,
    format: String,
    path: String,
    base_addr: Option<u32>,
    qemu_options: Option<QemuOptions>,
    app: AppHandle,
    state: State<'_, SimState>,
) -> Result<Response, String> {
    *state.watcher.lock().unwrap() = None;
    let inner = Arc::clone(&state.inner);

    let (frame, meta) = tauri::async_runtime::spawn_blocking(move || {
        let target = PathBuf::from(&path)
            .canonicalize()
            .map_err(|e| format!("无法定位固件路径: {e}"))?;
        let bytes = std::fs::read(&target).map_err(|e| format!("读取固件失败: {e}"))?;

        let mut guard = inner.lock().unwrap();
        if let Some(id) = model_id.as_deref().filter(|s| !s.trim().is_empty()) {
            switch_session_mcu(&mut guard, id)?;
        }
        if let (ActiveSession::Qemu(q), Some(opts)) = (&mut guard.sim, qemu_options) {
            q.set_qemu_options(opts);
        }
        guard.sim.clear_debug_map();
        guard.c_source = None;
        guard.source_root = None;
        let base = base_addr.unwrap_or_else(|| guard.sim.profile().flash_base);
        let flasher_args_hint = target
            .parent()
            .map(|d| d.join("flasher_args.json"))
            .filter(|p| p.is_file());
        let image_bytes = if let (ActiveSession::Qemu(q), Some(args_path)) =
            (&mut guard.sim, flasher_args_hint.as_deref())
        {
            let img = match format.trim().to_ascii_lowercase().as_str() {
                "elf" => FirmwareImage::Elf(&bytes),
                "esp-flash" => FirmwareImage::EspFlashImage(&bytes),
                _ => FirmwareImage::RawBin {
                    data: &bytes,
                    base_addr: base,
                },
            };
            q.load_firmware_with_dir(img, Some(args_path))
                .map_err(|e| format!("{e}"))?
        } else {
            load_firmware_by_format(&mut *guard.sim, &format, &bytes, base)?
        };
        if format.eq_ignore_ascii_case("ihx") || format.eq_ignore_ascii_case("hex") {
            load_companion_debug_info(&mut guard, &target);
        } else if format.eq_ignore_ascii_case("elf") {
            guard.source_root = target.parent().map(|d| d.to_path_buf());
            let same_c = target.with_extension("c");
            let parent_c = target
                .parent()
                .and_then(|p| p.parent())
                .and_then(|p| target.file_stem().map(|s| p.join(s).with_extension("c")));
            guard.c_source = if same_c.is_file() {
                Some(same_c)
            } else {
                parent_c.filter(|p| p.is_file())
            };
        }
        let prof = guard.sim.profile();
        let debug_format = if guard.sim.debug_map().is_empty() {
            "none".to_string()
        } else if prof.arch == McuArch::Mcs51 {
            "cdb".to_string()
        } else {
            "dwarf".to_string()
        };
        let guest_ip = match &guard.sim {
            ActiveSession::Qemu(q) => q.guest_ip(),
            ActiveSession::Native(_) => None,
        };
        let meta = SessionMetaPayload {
            engine: prof.runtime_engine.as_str().to_string(),
            image_bytes,
            debug_format,
            guest_ip,
        };
        Ok::<_, String>((guard.sim.take_frame(), meta))
    })
    .await
    .map_err(|e| format!("固件加载任务异常中止: {e}"))??;

    let _ = app.emit("pulse://session-meta", meta);
    Ok(Response::new(frame))
}

/// 最近一次加载写入 ROM 的字节数
#[tauri::command]
fn sim_rom_bytes(state: State<'_, SimState>) -> usize {
    state.inner.lock().unwrap().sim.rom_bytes()
}

/// 列出全部内置 MCU 型号配置档案（JSON 数组）
#[tauri::command]
fn sim_list_mcu_profiles() -> String {
    Simulator::profiles_json()
}

/// 获取当前激活的 MCU 型号配置档案（JSON 对象）
#[tauri::command]
fn sim_get_mcu_profile(state: State<'_, SimState>) -> String {
    state.inner.lock().unwrap().sim.profile_json()
}

/// 切换 MCU 型号（保留已加载固件并复位内核，返回激活档案 JSON）
#[tauri::command]
fn sim_set_mcu_model(model_id: String, state: State<'_, SimState>) -> Result<String, String> {
    stop_gdb_server(&mut state.gdb_server.lock().unwrap());
    *state.watcher.lock().unwrap() = None;
    let mut guard = state.inner.lock().unwrap();
    let profile = switch_session_mcu(&mut guard, &model_id)?;
    guard.c_source = None;
    guard.source_root = None;
    Ok(profile.to_json())
}

/// 虚拟 Wi-Fi 与网络运行时控制（仅 `engine="qemu"` 会话允许）
#[tauri::command]
fn sim_wifi_control(
    req: WifiControlRequest,
    state: State<'_, SimState>,
) -> Result<WifiControlResponse, String> {
    let mut guard = state.inner.lock().unwrap();
    match &mut guard.sim {
        ActiveSession::Qemu(q) => q.wifi_control(&req).map_err(|e| e.to_string()),
        ActiveSession::Native(_) => {
            Err("[4001:UNSUPPORTED_IN_WEB] 当前 MCU 未使用桌面端 QEMU 虚拟 Wi-Fi 会话".into())
        }
    }
}

/// 查询桌面端 QEMU 运行时探测状态
#[tauri::command]
fn sim_qemu_status(app: AppHandle, state: State<'_, SimState>) -> QemuRuntimeStatus {
    let app_data_dir = app.path().app_data_dir().ok();
    let mut guard = state.inner.lock().unwrap();
    if guard.qemu_app_data_dir.is_none() {
        guard.qemu_app_data_dir = app_data_dir.clone();
    }
    match &guard.sim {
        ActiveSession::Qemu(q) => q.runtime_status(),
        ActiveSession::Native(_) => {
            let mut mgr = QemuRuntimeManager::new(guard.qemu_app_data_dir.clone());
            if let Some(p) = guard.qemu_custom_path.clone() {
                let _ = mgr.set_custom_binary(p);
            }
            mgr.status()
        }
    }
}

fn parse_qemu_arch(arch: Option<&str>) -> McuArch {
    match arch.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("riscv32" | "riscv" | "esp32c3" | "esp32-c3") => McuArch::Riscv32,
        _ => McuArch::Xtensa,
    }
}

/// 返回当前平台推荐的官方 Espressif QEMU 预编译包清单
#[tauri::command]
fn sim_qemu_manifest(arch: Option<String>) -> QemuDownloadManifest {
    QemuRuntimeManager::recommended_manifest_for_arch(parse_qemu_arch(arch.as_deref()))
}

/// 在应用内下载、校验并安装 QEMU 运行时至 app_data_dir/runtimes/qemu
#[tauri::command]
async fn sim_qemu_download(
    arch: Option<String>,
    app: AppHandle,
    state: State<'_, SimState>,
) -> Result<QemuRuntimeStatus, String> {
    if state
        .qemu_downloading
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("[4091] QEMU 运行时下载任务已在执行中".into());
    }
    state.qemu_download_cancel.store(false, Ordering::SeqCst);

    let app_data_dir = app.path().app_data_dir().map_err(|e| {
        state.qemu_downloading.store(false, Ordering::SeqCst);
        format!("获取应用数据目录失败: {e}")
    })?;
    {
        let mut guard = state.inner.lock().unwrap();
        guard.qemu_app_data_dir = Some(app_data_dir.clone());
    }

    let manifest =
        QemuRuntimeManager::recommended_manifest_for_arch(parse_qemu_arch(arch.as_deref()));
    let cancel_flag = Arc::clone(&state.qemu_download_cancel);
    let downloading_flag = Arc::clone(&state.qemu_downloading);
    let app_handle = app.clone();

    let res = tauri::async_runtime::spawn_blocking(move || {
        let mgr = QemuRuntimeManager::new(Some(app_data_dir));
        mgr.download_and_install(&manifest, &cancel_flag, |progress| {
            let _ = app_handle.emit("pulse://qemu-download-progress", progress);
        })
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("QEMU 下载线程异常中止: {e}"))
    .and_then(|r| r);

    downloading_flag.store(false, Ordering::SeqCst);
    res
}

/// 请求取消正在进行的 QEMU 运行时下载
#[tauri::command]
fn sim_qemu_download_cancel(state: State<'_, SimState>) {
    state.qemu_download_cancel.store(true, Ordering::SeqCst);
}

/// 手动指定本地 `qemu-system-xtensa` / `qemu-system-riscv32` 路径
#[tauri::command]
fn sim_set_qemu_path(
    path: String,
    app: AppHandle,
    state: State<'_, SimState>,
) -> Result<QemuRuntimeStatus, String> {
    let app_data_dir = app.path().app_data_dir().ok();
    let p = PathBuf::from(&path);
    let mut guard = state.inner.lock().unwrap();
    if guard.qemu_app_data_dir.is_none() {
        guard.qemu_app_data_dir = app_data_dir;
    }
    let mut mgr = QemuRuntimeManager::new(guard.qemu_app_data_dir.clone());
    mgr.set_custom_binary(p.clone())
        .map_err(|e| e.to_string())?;
    guard.qemu_custom_path = Some(p.clone());
    if let ActiveSession::Qemu(q) = &mut guard.sim {
        return q.set_custom_qemu_binary(p).map_err(|e| e.to_string());
    }
    Ok(mgr.status())
}

/// 设置晶振频率（Hz）：外部总线器件据此换算 µs 时隙与 RTC 走时
#[tauri::command]
fn sim_set_clock_hz(hz: u32, state: State<'_, SimState>) {
    state.inner.lock().unwrap().sim.set_clock_hz(hz);
}

/// 替换全部外部总线器件：换行分隔，行序即器件索引；空串 = 卸载
#[tauri::command]
fn sim_set_bus_devices(spec: String, state: State<'_, SimState>) {
    state.inner.lock().unwrap().sim.set_bus_devices(&spec);
}

/// 设置外部总线器件参数
#[tauri::command]
fn sim_set_bus_device_param(index: usize, key: String, value: f64, state: State<'_, SimState>) {
    state
        .inner
        .lock()
        .unwrap()
        .sim
        .set_bus_device_param(index, &key, value);
}

/// 查询外部总线器件状态串
#[tauri::command]
fn sim_get_bus_device_state(index: usize, state: State<'_, SimState>) -> String {
    state.inner.lock().unwrap().sim.bus_device_state(index)
}

/// 读取拖入窗口的 board.json（仅允许 .json 扩展名，上限 1 MiB）
#[tauri::command]
fn sim_read_board_json(path: String) -> Result<String, String> {
    let p = PathBuf::from(&path);
    if p.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("json"))
        != Some(true)
    {
        return Err("仅支持 .json 板卡配置文件".into());
    }
    let meta = std::fs::metadata(&p).map_err(|e| format!("无法读取 {path}: {e}"))?;
    if meta.len() > 1024 * 1024 {
        return Err("board.json 超过 1 MiB".into());
    }
    std::fs::read_to_string(&p).map_err(|e| format!("读取 {path} 失败: {e}"))
}

#[tauri::command]
fn sim_run_frame(budget: u64, state: State<'_, SimState>) -> Response {
    let mut guard = state.inner.lock().unwrap();
    guard.sim.run_frame(budget);
    Response::new(guard.sim.take_frame())
}

#[tauri::command]
fn sim_step(state: State<'_, SimState>) -> Response {
    let mut guard = state.inner.lock().unwrap();
    guard.sim.step();
    Response::new(guard.sim.take_frame())
}

#[tauri::command]
fn sim_reset(state: State<'_, SimState>) -> Response {
    let mut guard = state.inner.lock().unwrap();
    guard.sim.reset();
    Response::new(guard.sim.take_frame())
}

#[tauri::command]
fn sim_set_breakpoint(addr: u32, enabled: bool, state: State<'_, SimState>) {
    state
        .inner
        .lock()
        .unwrap()
        .sim
        .set_breakpoint(addr, enabled);
}

#[tauri::command]
fn sim_set_port_in(port: u8, value: u8, state: State<'_, SimState>) {
    let mut guard = state.inner.lock().unwrap();
    guard.sim.set_port_external_in(port, value);
}

#[tauri::command]
fn sim_set_port_keypad_mask(port: u8, mask: u16, state: State<'_, SimState>) {
    let mut guard = state.inner.lock().unwrap();
    guard.sim.set_port_keypad_mask(port, mask);
}

#[tauri::command]
fn sim_set_pin_input(pin_id: u16, level: u8, analog_mv: u16, state: State<'_, SimState>) {
    let mut guard = state.inner.lock().unwrap();
    guard
        .sim
        .set_pin_input(pin_id, PinLevel::from_raw(level, analog_mv));
}

#[tauri::command]
fn sim_uart_rx(bytes: Vec<u8>, state: State<'_, SimState>) -> usize {
    let mut guard = state.inner.lock().unwrap();
    guard.sim.uart_rx_bytes(&bytes)
}

#[tauri::command]
fn sim_disassemble(start_pc: u32, count: usize, state: State<'_, SimState>) -> String {
    let guard = state.inner.lock().unwrap();
    guard.sim.disassemble(start_pc, count)
}

fn load_compiled_artifact(
    artifact: CompiledArtifact,
    state: &State<'_, SimState>,
) -> Result<CompileResult, String> {
    *state.watcher.lock().unwrap() = None;
    let mut guard = state.inner.lock().unwrap();
    let (src, output_path, log, toolchain) = match artifact {
        CompiledArtifact::IntelHex {
            src,
            output_path,
            hex,
            cdb,
            log,
            toolchain,
        } => {
            guard.sim.load_hex(&hex).map_err(|e| format!("{e:?}"))?;
            guard.sim.load_cdb(&cdb);
            (src, output_path, log, toolchain)
        }
        CompiledArtifact::Elf {
            src,
            output_path,
            elf_bytes,
            log,
            toolchain,
        } => {
            guard
                .sim
                .load_firmware(FirmwareImage::Elf(&elf_bytes))
                .map_err(|e| format!("ELF 加载失败: {e}"))?;
            (src, output_path, log, toolchain)
        }
    };
    guard.c_source = Some(src);

    let pc = guard.sim.pc();
    let current_loc = guard.sim.lookup_pc(pc).map(|l| SourceLocDto {
        file: l.file.clone(),
        line: l.line,
    });

    Ok(CompileResult {
        ihx_path: output_path.to_string_lossy().into_owned(),
        cdb_loaded: !guard.sim.debug_map().is_empty(),
        current_loc,
        log,
        toolchain,
    })
}

#[cfg(test)]
struct SdccOutput {
    src: PathBuf,
    ihx_path: PathBuf,
    hex: String,
    cdb: String,
}

#[cfg(test)]
fn compile_with_sdcc(c_path: &str) -> Result<SdccOutput, String> {
    match compile_with_sdcc_artifact(c_path)? {
        CompiledArtifact::IntelHex {
            src,
            output_path,
            hex,
            cdb,
            ..
        } => Ok(SdccOutput {
            src,
            ihx_path: output_path,
            hex,
            cdb,
        }),
        CompiledArtifact::Elf { .. } => unreachable!(),
    }
}

fn resolve_save_c_target(file_name: &str, file_path: Option<&str>) -> Result<PathBuf, String> {
    if let Some(p) = file_path {
        let trimmed = p.trim();
        if !trimmed.is_empty() {
            let path = PathBuf::from(trimmed);
            if path.extension().and_then(|e| e.to_str()) != Some("c") {
                return Err("目标源码文件必须以 .c 结尾".into());
            }
            return Ok(path);
        }
    }

    let raw_base = std::path::Path::new(file_name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("scratch.c");
    let clean_name = if raw_base.ends_with(".c") && raw_base.len() > 2 {
        raw_base.to_string()
    } else {
        let stem = std::path::Path::new(raw_base)
            .file_stem()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("scratch");
        format!("{stem}.c")
    };
    let dir = std::env::temp_dir().join("pulse-scratch");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建临时编译目录失败: {e}"))?;
    Ok(dir.join(clean_name))
}

/// 探测宿主机上已安装的多架构 C 编译器工具链
#[tauri::command]
async fn sim_detect_toolchains() -> Vec<ToolchainInfoDto> {
    tauri::async_runtime::spawn_blocking(detect_toolchains)
        .await
        .unwrap_or_default()
}

/// 按当前激活 MCU 架构调用本地编译器编译 C 文件，并自动加载固件与调试映射
#[tauri::command]
async fn sim_compile_and_load_c(
    c_path: String,
    state: State<'_, SimState>,
) -> Result<CompileResult, String> {
    let profile = state.inner.lock().unwrap().sim.profile();
    let label = toolchain_label_for_profile(profile);
    let artifact =
        tauri::async_runtime::spawn_blocking(move || compile_c_for_profile(&c_path, profile))
            .await
            .map_err(|e| format!("{label} 编译任务异常中止: {e}"))??;
    load_compiled_artifact(artifact, &state)
}

/// 保存编辑器中的 C 源码并立即调用对应架构编译器编译加载
#[tauri::command]
async fn sim_save_and_compile_c(
    file_name: String,
    content: String,
    file_path: Option<String>,
    state: State<'_, SimState>,
) -> Result<CompileResult, String> {
    let profile = state.inner.lock().unwrap().sim.profile();
    let label = toolchain_label_for_profile(profile);
    let artifact = tauri::async_runtime::spawn_blocking(move || {
        let target = resolve_save_c_target(&file_name, file_path.as_deref())?;
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建源码目录失败: {e}"))?;
        }
        std::fs::write(&target, content).map_err(|e| format!("保存 .c 文件失败: {e}"))?;
        let target_str = target.to_str().ok_or("无效的 .c 文件路径")?;
        compile_c_for_profile(target_str, profile)
    })
    .await
    .map_err(|e| format!("{label} 保存并编译任务异常中止: {e}"))??;
    load_compiled_artifact(artifact, &state)
}

/// 当前已加载的源码调试信息（源文件全文 + 可设断点行地址表）
#[tauri::command]
fn sim_debug_info(state: State<'_, SimState>) -> DebugInfoDto {
    collect_debug_info(&state.inner.lock().unwrap())
}

/// 点击 C 源码行号设置/取消断点，返回实际绑定的指令地址
#[tauri::command]
fn sim_toggle_source_breakpoint(
    file: String,
    line: u32,
    enabled: bool,
    state: State<'_, SimState>,
) -> Option<u32> {
    let mut guard = state.inner.lock().unwrap();
    guard.sim.toggle_source_breakpoint(&file, line, enabled)
}

/// 查找 PC 对应的 C 源码位置
#[tauri::command]
fn sim_lookup_pc(pc: u32, state: State<'_, SimState>) -> Option<SourceLocDto> {
    let guard = state.inner.lock().unwrap();
    guard.sim.lookup_pc(pc).map(|l| SourceLocDto {
        file: l.file.clone(),
        line: l.line,
    })
}

/// C 源码级单步：mode = "into" | "over" | "out"，返回最新二进制帧
#[tauri::command]
fn sim_step_source(mode: String, state: State<'_, SimState>) -> Response {
    let m = match mode.as_str() {
        "over" => SourceStepMode::Over,
        "out" => SourceStepMode::Out,
        _ => SourceStepMode::Into,
    };
    let mut guard = state.inner.lock().unwrap();
    // 上限 200 万条指令（≈ 11.0592MHz 下 2~4 秒仿真时间），足以步过常见软件延时函数
    guard.sim.step_source(m, 2_000_000);
    Response::new(guard.sim.take_frame())
}

/// 读取 ROM(0) / XRAM(1) / Flash / SRAM 指定区域，供内存查看器使用
#[tauri::command]
fn sim_read_memory(space: u8, addr: u32, len: u32, state: State<'_, SimState>) -> Response {
    let guard = state.inner.lock().unwrap();
    Response::new(guard.sim.read_memory(space, addr, len))
}

/// 暂停态调试改值：写 IRAM/Regs(0) / SFR(1) / XRAM/RAM(2) / PC(3)
#[tauri::command]
fn sim_write_register_or_mem(space: u8, addr: u32, value: u32, state: State<'_, SimState>) {
    let mut guard = state.inner.lock().unwrap();
    guard.sim.write_register_or_mem(space, addr, value);
}

/// 按需读取当前完整帧快照（零周期推进，不清除事件状态）
#[tauri::command]
fn sim_fetch_snapshot(state: State<'_, SimState>) -> Response {
    let mut guard = state.inner.lock().unwrap();
    Response::new(guard.sim.peek_frame())
}

/// 暂停异步仿真会话（如 QEMU），返回暂停后最新寄存器与 GPIO 快照
#[tauri::command]
fn sim_pause(state: State<'_, SimState>) -> Response {
    let mut guard = state.inner.lock().unwrap();
    guard.sim.pause();
    Response::new(guard.sim.take_frame())
}

/// 获取 .cdb 全局变量表 TSV："name\tspace\taddr\tsize"
#[tauri::command]
fn sim_get_globals(state: State<'_, SimState>) -> String {
    state.inner.lock().unwrap().sim.get_globals_tsv()
}

/// 获取调用栈 TSV："pc_hex\tsp_hex\tfunc\toffset\tfile\tline"
#[tauri::command]
fn sim_get_call_stack(state: State<'_, SimState>) -> String {
    state.inner.lock().unwrap().sim.get_call_stack_tsv()
}

/// 获取指定调用帧局部变量 TSV："name\tlocation\tsize\tvalue_hex\tis_param"
#[tauri::command]
fn sim_get_frame_locals(frame_idx: usize, state: State<'_, SimState>) -> String {
    state
        .inner
        .lock()
        .unwrap()
        .sim
        .get_frame_locals_tsv(frame_idx)
}

/// 加载 .cdb 调试信息（Web 端拖入 .cdb 文件时调用）
#[tauri::command]
fn sim_load_cdb(cdb: String, state: State<'_, SimState>) {
    let mut guard = state.inner.lock().unwrap();
    guard.sim.load_cdb(&cdb);
}

fn idle_gdb_status(state: &SimState, port: u16) -> GdbServerStatusDto {
    let arch = state
        .inner
        .lock()
        .unwrap()
        .sim
        .profile()
        .arch
        .as_str()
        .to_string();
    GdbServerStatusDto {
        running: false,
        port,
        address: format!("127.0.0.1:{port}"),
        arch,
        client_connected: false,
    }
}

/// 启动本地 GDB RSP Server（默认端口 3333，供 VS Code Cortex-Debug / gdb-multiarch 连接）
#[tauri::command]
fn sim_gdb_server_start(
    port: Option<u16>,
    state: State<'_, SimState>,
) -> Result<GdbServerStatusDto, String> {
    let mut slot = state.gdb_server.lock().unwrap();
    stop_gdb_server(&mut slot);
    let handle = start_gdb_server(Arc::clone(&state.inner), port.unwrap_or(3333))?;
    let status = handle.status();
    *slot = Some(handle);
    Ok(status)
}

/// 停止本地 GDB RSP Server
#[tauri::command]
fn sim_gdb_server_stop(state: State<'_, SimState>) -> GdbServerStatusDto {
    let mut slot = state.gdb_server.lock().unwrap();
    let prev_port = slot.as_ref().map(|h| h.port).unwrap_or(3333);
    stop_gdb_server(&mut slot);
    idle_gdb_status(&state, prev_port)
}

/// 查询本地 GDB RSP Server 当前运行状态
#[tauri::command]
fn sim_gdb_server_status(state: State<'_, SimState>) -> GdbServerStatusDto {
    let slot = state.gdb_server.lock().unwrap();
    if let Some(handle) = slot.as_ref() {
        handle.status()
    } else {
        idle_gdb_status(&state, 3333)
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(SimState::new())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            sim_load_hex_file,
            sim_load_hex_text,
            sim_load_firmware_bytes,
            sim_load_firmware,
            sim_pick_file,
            sim_rom_bytes,
            sim_list_mcu_profiles,
            sim_get_mcu_profile,
            sim_set_mcu_model,
            sim_set_clock_hz,
            sim_set_bus_devices,
            sim_set_bus_device_param,
            sim_get_bus_device_state,
            sim_read_board_json,
            sim_run_frame,
            sim_step,
            sim_reset,
            sim_set_breakpoint,
            sim_set_port_in,
            sim_set_port_keypad_mask,
            sim_set_pin_input,
            sim_uart_rx,
            sim_disassemble,
            sim_compile_and_load_c,
            sim_save_and_compile_c,
            sim_detect_toolchains,
            sim_toggle_source_breakpoint,
            sim_lookup_pc,
            sim_step_source,
            sim_debug_info,
            sim_read_memory,
            sim_write_register_or_mem,
            sim_fetch_snapshot,
            sim_pause,
            sim_get_globals,
            sim_get_call_stack,
            sim_get_frame_locals,
            sim_load_cdb,
            sim_wifi_control,
            sim_qemu_status,
            sim_qemu_manifest,
            sim_qemu_download,
            sim_qemu_download_cancel,
            sim_set_qemu_path,
            sim_gdb_server_start,
            sim_gdb_server_stop,
            sim_gdb_server_status,
        ])
        .build(tauri::generate_context!())
        .expect("构建 Pulse 桌面端失败")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(st) = app_handle.try_state::<SimState>() {
                    if let Ok(mut slot) = st.gdb_server.lock() {
                        stop_gdb_server(&mut slot);
                    }
                    if let Ok(mut guard) = st.inner.lock() {
                        guard.sim = ActiveSession::Native(Box::new(Simulator::new()));
                    }
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../tests/firmware")
    }

    fn inner_with(cdb: &str, c_source: Option<PathBuf>) -> SimInner {
        let mut sim = Simulator::new();
        sim.load_cdb(cdb);
        SimInner {
            sim: ActiveSession::Native(Box::new(sim)),
            c_source,
            source_root: None,
            qemu_custom_path: None,
            qemu_app_data_dir: None,
        }
    }

    #[test]
    fn debug_info_reads_sources_next_to_c_file() {
        let dir = fixture_dir();
        let cdb = std::fs::read_to_string(dir.join("blink_debug.cdb")).unwrap();
        let info = collect_debug_info(&inner_with(&cdb, Some(dir.join("blink_debug.c"))));
        assert_eq!(info.files.len(), 1);
        let f = &info.files[0];
        assert_eq!(f.name, "blink_debug.c");
        assert!(f.text.as_deref().unwrap().contains("void main(void)"));
        assert!(f.lines.iter().any(|&(line, _)| line == 18));
    }

    #[test]
    fn debug_info_without_source_root_has_no_text() {
        let dir = fixture_dir();
        let cdb = std::fs::read_to_string(dir.join("blink_debug.cdb")).unwrap();
        let info = collect_debug_info(&inner_with(&cdb, None));
        assert!(info.files[0].text.is_none());
        assert!(!info.files[0].lines.is_empty());
    }

    #[test]
    fn debug_info_rejects_path_traversal_names() {
        let dir = fixture_dir();
        let cdb = "L:G$main$0$0:10\nL:XG$main$0$0:20\nL:C$../../Cargo.toml$1$0$0:10\n";
        let info = collect_debug_info(&inner_with(cdb, Some(dir.join("blink_debug.c"))));
        // 仅取基名 Cargo.toml，在 tests/firmware 下不存在 → 不读取
        assert!(info.files[0].text.is_none());
    }

    fn sdcc_available() -> bool {
        std::process::Command::new("sdcc")
            .arg("--version")
            .output()
            .is_ok()
    }

    /// 端到端：真实调用 sdcc 编译 → 加载 → 调试信息带源码；编译错误返回日志。未安装 sdcc 时跳过。
    #[test]
    fn compile_with_real_sdcc_and_collect_debug_info() {
        if !sdcc_available() {
            eprintln!("跳过：未找到 sdcc");
            return;
        }
        let tmp = std::env::temp_dir().join(format!("pulse-desktop-test-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let c = tmp.join("blink_debug.c");
        std::fs::copy(fixture_dir().join("blink_debug.c"), &c).unwrap();

        let out = compile_with_sdcc(c.to_str().unwrap()).expect("sdcc 编译应成功");
        assert!(out
            .ihx_path
            .starts_with(tmp.join(".pulse-build").canonicalize().unwrap()));
        let mut inner = inner_with("", Some(out.src.clone()));
        assert!(inner.sim.load_hex(&out.hex).unwrap() > 0);
        inner.sim.load_cdb(&out.cdb);
        let info = collect_debug_info(&inner);
        assert_eq!(info.files[0].name, "blink_debug.c");
        assert!(info.files[0]
            .text
            .as_deref()
            .unwrap()
            .contains("delay(100)"));

        // 源码单步到 main
        inner.sim.step_source(SourceStepMode::Over, 100_000);
        let pc = inner.sim.pc();
        assert_eq!(inner.sim.lookup_pc(pc).map(|l| l.line), Some(14));

        // 编译错误返回 sdcc 诊断信息
        let bad = tmp.join("bad.c");
        std::fs::write(&bad, "void main(void) { P9 = 1; }\n").unwrap();
        let err = compile_with_sdcc(bad.to_str().unwrap())
            .err()
            .expect("应编译失败");
        assert!(err.contains("P9"), "错误日志应包含未定义标识符: {err}");
        assert!(compile_with_sdcc(tmp.join("x.txt").to_str().unwrap()).is_err());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[test]
    fn run_command_with_timeout_kills_hung_process() {
        let mut fast = std::process::Command::new("sh");
        fast.args(["-c", "printf ok"]);
        let out = run_command_with_timeout(&mut fast, Duration::from_secs(2), "sh").unwrap();
        assert!(out.status.success());
        assert_eq!(out.stdout, b"ok");

        let start = Instant::now();
        let mut slow = std::process::Command::new("sh");
        // `; true` 阻止 bash 对单条命令做 exec 优化，确保在 bash/dash 下都覆盖孙进程与管道清理
        slow.args(["-c", "sleep 5; true"]);
        let err = run_command_with_timeout(&mut slow, Duration::from_millis(100), "mock-sdcc")
            .unwrap_err();
        assert!(err.contains("执行超时"), "unexpected err: {err}");
        assert!(start.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn simulator_switch_mcu_and_mem_helpers() {
        let mut sim = Simulator::new();
        sim.write_register_or_mem(3, 0, 0x1234);
        assert_eq!(sim.pc(), 0x1234);

        sim.write_register_or_mem(0, 0x7F, 0xAB);
        sim.write_register_or_mem(0, 0xFFFF, 0xEF);
        sim.write_register_or_mem(1, 0x81, 0x42);
        sim.write_register_or_mem(1, 0x90, 0x55);
        sim.write_register_or_mem(1, 0xE0, 0x01);
        sim.write_register_or_mem(2, 0x0010, 0x3C);

        let frame = sim.take_frame();
        let dec = pulse_sim::wire_v2::decode_wire_v2(&frame).expect("Wire v2 decode");
        let regs = dec
            .tlvs
            .iter()
            .find(|t| t.raw_type == pulse_sim::wire_v2::TlvType::CoreRegsMcs51 as u8)
            .expect("CoreRegsMcs51 TLV")
            .payload;
        assert_eq!(regs[8 + 0x7F], 0xAB); // iram[0x7F]
        assert_eq!(regs[4 + 1], 0x55); // P1 latch
        assert_eq!(regs[264 + (0xD0 - 0x80)] & 0x01, 0x01); // PSW.P
        assert_eq!(sim.read_memory(1, 0x0010, 1), vec![0x3C]);

        let switched = sim.select_mcu("at89c51").expect("切换到 AT89C51");
        assert_eq!(switched.id, "at89c51");
        assert_eq!(sim.pc(), 0);
    }

    #[test]
    fn resolve_save_c_target_sanitizes_paths() {
        let scratch = resolve_save_c_target("../../evil/demo.c", None).unwrap();
        assert_eq!(scratch.file_name().and_then(|s| s.to_str()), Some("demo.c"));
        assert!(scratch.to_string_lossy().contains("pulse-scratch"));

        let renamed = resolve_save_c_target("main", None).unwrap();
        assert_eq!(renamed.file_name().and_then(|s| s.to_str()), Some("main.c"));

        let explicit_ok = resolve_save_c_target("a.c", Some("/tmp/pulse-explicit.c")).unwrap();
        assert_eq!(explicit_ok, PathBuf::from("/tmp/pulse-explicit.c"));

        assert!(resolve_save_c_target("a.c", Some("/tmp/not_c.txt")).is_err());
    }

    #[test]
    fn switch_session_mcu_esp32_and_wifi_control() {
        let mut inner = SimInner {
            sim: ActiveSession::Native(Box::new(Simulator::new())),
            c_source: None,
            source_root: None,
            qemu_custom_path: None,
            qemu_app_data_dir: None,
        };
        let esp = switch_session_mcu(&mut inner, "esp32-devkitc-v4").unwrap();
        assert_eq!(esp.arch, McuArch::Xtensa);
        assert!(matches!(inner.sim, ActiveSession::Qemu(_)));

        if let ActiveSession::Qemu(q) = &mut inner.sim {
            let res = q
                .wifi_control(&WifiControlRequest {
                    action: "configure_ap".into(),
                    ssid: Some("LabAP".into()),
                    password: None,
                    link_up: Some(true),
                    latency_ms: Some(10),
                    hostfwd: None,
                })
                .unwrap();
            assert_eq!(res.guest_ip, "10.0.2.15");
        }

        let stm = switch_session_mcu(&mut inner, "stm32f103c8t6").unwrap();
        assert_eq!(stm.arch, McuArch::ArmCortexM);
        assert!(matches!(inner.sim, ActiveSession::Native(_)));
    }
}
