use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use notify::{EventKind as NotifyKind, RecommendedWatcher, RecursiveMode, Watcher};
use pulse51_core::{
    debug_map::{DebugMap, MemSpace, SourceStepMode},
    wire::pack_frame,
    Mcu, RunStatus,
};
use serde::Serialize;
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;

struct SimInner {
    mcu: Mcu,
    last_status: u8,
    debug_map: DebugMap,
    /// 最近一次加载写入 ROM 的字节数
    rom_bytes: usize,
    /// 最近一次编译的 C 源文件（用于定位 .cdb 中引用的源码）
    c_source: Option<PathBuf>,
}

pub struct SimState {
    inner: Arc<Mutex<SimInner>>,
    watcher: Mutex<Option<RecommendedWatcher>>,
}

impl SimState {
    fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(SimInner {
                mcu: Mcu::new(),
                last_status: 0,
                debug_map: DebugMap::default(),
                rom_bytes: 0,
                c_source: None,
            })),
            watcher: Mutex::new(None),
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
    /// sdcc 的 stdout + stderr（含警告）
    log: String,
}

#[derive(Serialize, Debug)]
struct SourceFileDto {
    /// .cdb 中记录的文件名（SDCC 只记录基名）
    name: String,
    /// 解析后的绝对路径（若能定位）
    path: Option<String>,
    /// 源码全文（无法读取时为 None）
    text: Option<String>,
    /// 可设断点的行及其首个 ROM 地址 [(line, addr)]
    lines: Vec<(u32, u16)>,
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
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let files = inner
        .debug_map
        .files()
        .into_iter()
        .map(|name| {
            let resolved = root.as_ref().and_then(|dir| {
                // .cdb 只记录基名；仅取最后一段，防止路径穿越
                let base = std::path::Path::new(&name).file_name()?;
                let p = dir.join(base);
                p.is_file().then_some(p)
            });
            let text = resolved.as_ref().and_then(|p| {
                let len = std::fs::metadata(p).ok()?.len();
                (len <= MAX_SOURCE_BYTES)
                    .then(|| std::fs::read_to_string(p).ok())
                    .flatten()
            });
            SourceFileDto {
                lines: inner.debug_map.line_addrs(&name),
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
            inner.debug_map = DebugMap::parse_cdb(&cdb);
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

/// 弹出系统原生文件选择框并返回选中路径
#[tauri::command]
fn sim_pick_file(
    title: String,
    filter_name: String,
    extensions: Vec<String>,
    app: AppHandle,
) -> Option<String> {
    let ext_refs: Vec<&str> = extensions.iter().map(String::as_str).collect();
    app.dialog()
        .file()
        .set_title(&title)
        .add_filter(&filter_name, &ext_refs)
        .blocking_pick_file()
        .and_then(|fp| fp.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned())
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
        let n = guard
            .mcu
            .load_hex(&hex_text)
            .map_err(|e| format!("Intel HEX 解析失败: {e:?}"))?;
        guard.rom_bytes = n;
        guard.debug_map = DebugMap::default();
        guard.c_source = None;
        load_companion_debug_info(&mut guard, &target);
        guard.last_status = 0;
        pack_frame(&mut guard.mcu, 0)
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
                if let Ok(bytes) = guard.mcu.load_hex(&content) {
                    guard.rom_bytes = bytes;
                    load_companion_debug_info(&mut guard, &target_file);
                    guard.last_status = 0;
                    let _ = app_handle.emit(
                        "pulse51://hex-reloaded",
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

/// 加载前端传入的 Intel HEX 文本（浏览器文件选择 / 拖拽），停止旧的文件热重载监听
#[tauri::command]
fn sim_load_hex_text(hex: String, state: State<'_, SimState>) -> Result<Response, String> {
    *state.watcher.lock().unwrap() = None;
    let mut guard = state.inner.lock().unwrap();
    let n = guard
        .mcu
        .load_hex(&hex)
        .map_err(|e| format!("Intel HEX 解析失败: {e:?}"))?;
    guard.rom_bytes = n;
    guard.debug_map = DebugMap::default();
    guard.c_source = None;
    guard.last_status = 0;
    Ok(Response::new(pack_frame(&mut guard.mcu, 0)))
}

/// 最近一次加载写入 ROM 的字节数
#[tauri::command]
fn sim_rom_bytes(state: State<'_, SimState>) -> usize {
    state.inner.lock().unwrap().rom_bytes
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
    let status = match guard.mcu.run_cycles(budget) {
        RunStatus::BudgetReached => 0,
        RunStatus::BreakpointHit(_) => 1,
    };
    guard.last_status = status;
    Response::new(pack_frame(&mut guard.mcu, status))
}

#[tauri::command]
fn sim_step(state: State<'_, SimState>) -> Response {
    let mut guard = state.inner.lock().unwrap();
    guard.mcu.events.clear();
    guard.mcu.frame_start_cycle = guard.mcu.total_cycles;
    guard.mcu.step();
    guard.last_status = 0;
    Response::new(pack_frame(&mut guard.mcu, 0))
}

#[tauri::command]
fn sim_reset(state: State<'_, SimState>) -> Response {
    let mut guard = state.inner.lock().unwrap();
    guard.mcu.reset();
    guard.last_status = 0;
    Response::new(pack_frame(&mut guard.mcu, 0))
}

#[tauri::command]
fn sim_set_breakpoint(addr: u16, enabled: bool, state: State<'_, SimState>) {
    state
        .inner
        .lock()
        .unwrap()
        .mcu
        .set_breakpoint(addr, enabled);
}

#[tauri::command]
fn sim_set_port_in(port: u8, value: u8, state: State<'_, SimState>) {
    let mut guard = state.inner.lock().unwrap();
    guard.mcu.set_port_external_in(port, value);
}

#[tauri::command]
fn sim_set_port_keypad_mask(port: u8, mask: u16, state: State<'_, SimState>) {
    let mut guard = state.inner.lock().unwrap();
    guard.mcu.set_port_keypad_mask(port, mask);
}

#[tauri::command]
fn sim_uart_rx(bytes: Vec<u8>, state: State<'_, SimState>) -> usize {
    let mut guard = state.inner.lock().unwrap();
    let mut accepted = 0;
    for b in bytes {
        if guard.mcu.uart_inject_rx(b) {
            accepted += 1;
        } else {
            break;
        }
    }
    accepted
}

#[tauri::command]
fn sim_disassemble(start_pc: u16, count: usize, state: State<'_, SimState>) -> String {
    let guard = state.inner.lock().unwrap();
    pulse51_core::disasm::disasm_window_tsv(&guard.mcu.rom, start_pc, count)
}

/// sdcc 编译产物
struct SdccOutput {
    src: PathBuf,
    ihx_path: PathBuf,
    hex: String,
    cdb: String,
    log: String,
}

/// 调用本地 sdcc --debug 编译 C 文件，产物写入源文件同目录的 .pulse51-build/
fn compile_with_sdcc(c_path: &str) -> Result<SdccOutput, String> {
    let src = PathBuf::from(c_path)
        .canonicalize()
        .map_err(|e| format!("无法定位源文件 {c_path}: {e}"))?;
    if src.extension().and_then(|e| e.to_str()) != Some("c") {
        return Err("仅支持编译 .c 源文件".into());
    }
    let out_dir = src.parent().ok_or("无效源文件路径")?.join(".pulse51-build");
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;

    let stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("main");
    let ihx_path = out_dir.join(format!("{stem}.ihx"));
    let cdb_path = out_dir.join(format!("{stem}.cdb"));

    let out = std::process::Command::new("sdcc")
        .args(["-mmcs51", "--debug", "--model-small", "-o"])
        .arg(&ihx_path)
        .arg(&src)
        .output()
        .map_err(|e| format!("无法执行 sdcc（请确认已安装并在 PATH 中）: {e}"))?;

    let log = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    if !out.status.success() {
        return Err(if log.trim().is_empty() {
            "sdcc 编译失败".into()
        } else {
            log
        });
    }

    let hex = std::fs::read_to_string(&ihx_path).map_err(|e| e.to_string())?;
    let cdb = std::fs::read_to_string(&cdb_path).unwrap_or_default();
    Ok(SdccOutput {
        src,
        ihx_path,
        hex,
        cdb,
        log,
    })
}

/// 一键调用本地 sdcc --debug 编译 C 文件，并自动加载 .ihx 与 .cdb
#[tauri::command]
fn sim_compile_and_load_c(
    c_path: String,
    state: State<'_, SimState>,
) -> Result<CompileResult, String> {
    let SdccOutput {
        src,
        ihx_path,
        hex,
        cdb,
        log,
    } = compile_with_sdcc(&c_path)?;

    *state.watcher.lock().unwrap() = None;
    let mut guard = state.inner.lock().unwrap();
    guard.rom_bytes = guard.mcu.load_hex(&hex).map_err(|e| format!("{e:?}"))?;
    guard.debug_map = DebugMap::parse_cdb(&cdb);
    guard.c_source = Some(src);
    guard.last_status = 0;

    let current_loc = guard
        .debug_map
        .lookup_pc(guard.mcu.pc)
        .map(|l| SourceLocDto {
            file: l.file.clone(),
            line: l.line,
        });

    Ok(CompileResult {
        ihx_path: ihx_path.to_string_lossy().into_owned(),
        cdb_loaded: !guard.debug_map.is_empty(),
        current_loc,
        log,
    })
}

/// 当前已加载的源码调试信息（源文件全文 + 可设断点行地址表）
#[tauri::command]
fn sim_debug_info(state: State<'_, SimState>) -> DebugInfoDto {
    collect_debug_info(&state.inner.lock().unwrap())
}

/// 点击 C 源码行号设置/取消断点，返回实际绑定的 ROM 地址
#[tauri::command]
fn sim_toggle_source_breakpoint(
    file: String,
    line: u32,
    enabled: bool,
    state: State<'_, SimState>,
) -> Option<u16> {
    let mut guard = state.inner.lock().unwrap();
    let addr = guard.debug_map.addr_for_line(&file, line)?;
    guard.mcu.set_breakpoint(addr, enabled);
    Some(addr)
}

/// 查找 PC 对应的 C 源码位置
#[tauri::command]
fn sim_lookup_pc(pc: u16, state: State<'_, SimState>) -> Option<SourceLocDto> {
    let guard = state.inner.lock().unwrap();
    guard.debug_map.lookup_pc(pc).map(|l| SourceLocDto {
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
    let dbg = std::mem::take(&mut guard.debug_map);
    // 上限 200 万条指令（≈ 11.0592MHz 下 2~4 秒仿真时间），足以步过常见软件延时函数
    let status = match guard.mcu.step_source(&dbg, m, 2_000_000) {
        RunStatus::BudgetReached => 0,
        RunStatus::BreakpointHit(_) => 1,
    };
    guard.debug_map = dbg;
    guard.last_status = status;
    Response::new(pack_frame(&mut guard.mcu, status))
}

fn read_memory_slice(mcu: &Mcu, space: u8, addr: u16, len: u16) -> Vec<u8> {
    let addr = addr as usize;
    let len = len as usize;
    match space {
        0 => mcu.rom[addr..addr.saturating_add(len.min(65536 - addr))].to_vec(),
        1 => mcu.xram[addr..addr.saturating_add(len.min(65536 - addr))].to_vec(),
        _ => Vec::new(),
    }
}

/// 读取 ROM(0) / XRAM(1) 指定区域，供内存查看器使用
#[tauri::command]
fn sim_read_memory(space: u8, addr: u16, len: u16, state: State<'_, SimState>) -> Response {
    let guard = state.inner.lock().unwrap();
    Response::new(read_memory_slice(&guard.mcu, space, addr, len))
}

fn write_register_or_mem(mcu: &mut Mcu, space: u8, addr: u16, value: u16) {
    match space {
        0 => {
            if (addr as usize) < mcu.iram.len() {
                mcu.iram[addr as usize] = value as u8;
            }
        }
        1 => {
            if (0x80..0x100).contains(&addr) {
                mcu.write_sfr(addr as u8, value as u8);
            }
        }
        2 => {
            if (addr as usize) < mcu.xram.len() {
                mcu.xram[addr as usize] = value as u8;
            }
        }
        3 => mcu.pc = value,
        _ => {}
    }
}

/// 暂停态调试改值：写 IRAM(0) / SFR(1) / XRAM(2) / PC(3)
#[tauri::command]
fn sim_write_register_or_mem(space: u8, addr: u16, value: u16, state: State<'_, SimState>) {
    let mut guard = state.inner.lock().unwrap();
    write_register_or_mem(&mut guard.mcu, space, addr, value);
}

/// 按需读取当前完整帧快照（零周期推进，不清除事件状态）
#[tauri::command]
fn sim_fetch_snapshot(state: State<'_, SimState>) -> Response {
    let mut guard = state.inner.lock().unwrap();
    let status = guard.last_status;
    Response::new(pack_frame(&mut guard.mcu, status))
}

/// 获取 .cdb 全局变量表 TSV："name\tspace\taddr\tsize"
#[tauri::command]
fn sim_get_globals(state: State<'_, SimState>) -> String {
    let guard = state.inner.lock().unwrap();
    let mut out = String::new();
    for g in &guard.debug_map.globals {
        let sp = match g.space {
            MemSpace::Iram => "iram",
            MemSpace::Xram => "xram",
            MemSpace::Code => "rom",
        };
        out.push_str(&format!("{}\t{}\t{:04X}\t{}\n", g.name, sp, g.addr, g.size));
    }
    out
}

/// 加载 .cdb 调试信息（Web 端拖入 .cdb 文件时调用）
#[tauri::command]
fn sim_load_cdb(cdb: String, state: State<'_, SimState>) {
    let mut guard = state.inner.lock().unwrap();
    guard.debug_map = DebugMap::parse_cdb(&cdb);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(SimState::new())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            sim_load_hex_file,
            sim_load_hex_text,
            sim_pick_file,
            sim_rom_bytes,
            sim_read_board_json,
            sim_run_frame,
            sim_step,
            sim_reset,
            sim_set_breakpoint,
            sim_set_port_in,
            sim_set_port_keypad_mask,
            sim_uart_rx,
            sim_disassemble,
            sim_compile_and_load_c,
            sim_toggle_source_breakpoint,
            sim_lookup_pc,
            sim_step_source,
            sim_debug_info,
            sim_read_memory,
            sim_write_register_or_mem,
            sim_fetch_snapshot,
            sim_get_globals,
            sim_load_cdb,
        ])
        .run(tauri::generate_context!())
        .expect("启动 Pulse51 桌面端失败");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../tests/firmware")
    }

    fn inner_with(cdb: &str, c_source: Option<PathBuf>) -> SimInner {
        SimInner {
            mcu: Mcu::new(),
            last_status: 0,
            debug_map: DebugMap::parse_cdb(cdb),
            rom_bytes: 0,
            c_source,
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
        let tmp = std::env::temp_dir().join(format!("pulse51-desktop-test-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let c = tmp.join("blink_debug.c");
        std::fs::copy(fixture_dir().join("blink_debug.c"), &c).unwrap();

        let out = compile_with_sdcc(c.to_str().unwrap()).expect("sdcc 编译应成功");
        assert!(out
            .ihx_path
            .starts_with(tmp.join(".pulse51-build").canonicalize().unwrap()));
        let mut inner = inner_with(&out.cdb, Some(out.src.clone()));
        assert!(inner.mcu.load_hex(&out.hex).unwrap() > 0);
        let info = collect_debug_info(&inner);
        assert_eq!(info.files[0].name, "blink_debug.c");
        assert!(info.files[0]
            .text
            .as_deref()
            .unwrap()
            .contains("delay(100)"));

        // 源码单步到 main
        let dbg = std::mem::take(&mut inner.debug_map);
        inner.mcu.step_source(&dbg, SourceStepMode::Over, 100_000);
        assert_eq!(dbg.lookup_pc(inner.mcu.pc).map(|l| l.line), Some(14));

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

    #[test]
    fn write_register_or_mem_handles_16bit_pc_and_bounds() {
        let mut mcu = Mcu::new();
        write_register_or_mem(&mut mcu, 3, 0, 0x1234);
        assert_eq!(mcu.pc, 0x1234);

        write_register_or_mem(&mut mcu, 0, 0x7F, 0xAB);
        assert_eq!(mcu.iram[0x7F], 0xAB);
        // IRAM 越界地址不应 panic
        write_register_or_mem(&mut mcu, 0, 0x0100, 0xCD);
        write_register_or_mem(&mut mcu, 0, 0xFFFF, 0xEF);

        write_register_or_mem(&mut mcu, 1, 0x81, 0x42);
        assert_eq!(mcu.sfr[1], 0x42);
        // 写 P1(0x90) 与 ACC(0xE0) 须走 write_sfr 触发锁存器与奇偶标志更新
        write_register_or_mem(&mut mcu, 1, 0x90, 0x55);
        assert_eq!(mcu.ports[1].latch, 0x55);
        write_register_or_mem(&mut mcu, 1, 0xE0, 0x01);
        assert_eq!(mcu.sfr[(0xD0 - 0x80) as usize] & 0x01, 0x01);
        // 非 SFR 地址应被忽略
        write_register_or_mem(&mut mcu, 1, 0x7F, 0x99);
        write_register_or_mem(&mut mcu, 1, 0x0100, 0x99);
        assert_eq!(mcu.sfr[0], 0);

        write_register_or_mem(&mut mcu, 2, 0x1234, 0x5A);
        assert_eq!(mcu.xram[0x1234], 0x5A);
    }

    #[test]
    fn read_memory_slice_reads_rom_xram_and_clamps_end() {
        let mut mcu = Mcu::new();
        mcu.rom[0x0010] = 0x74;
        mcu.rom[0x0011] = 0x55;
        mcu.rom[0xFFFF] = 0xAA;
        mcu.xram[0x2000] = 0x3C;

        assert_eq!(read_memory_slice(&mcu, 0, 0x0010, 2), vec![0x74, 0x55]);
        assert_eq!(read_memory_slice(&mcu, 1, 0x2000, 1), vec![0x3C]);

        let tail = read_memory_slice(&mcu, 0, 0xFFF0, 32);
        assert_eq!(tail.len(), 16);
        assert_eq!(tail[15], 0xAA);

        assert!(read_memory_slice(&mcu, 9, 0, 16).is_empty());
    }
}
