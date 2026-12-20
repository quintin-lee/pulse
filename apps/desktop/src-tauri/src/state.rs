use std::ops::{Deref, DerefMut};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use notify::{EventKind as NotifyKind, RecommendedWatcher, RecursiveMode, Watcher};
use pulse_qemu_bridge::QemuSession;
use pulse_sim::{
    find_mcu_profile, FirmwareImage, McuProfile, RuntimeEngine, SimSession, Simulator,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::gdb_server::GdbServerHandle;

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
    pub(crate) inner: Arc<Mutex<SimInner>>,
    pub(crate) watcher: Mutex<Option<RecommendedWatcher>>,
    pub(crate) gdb_server: Mutex<Option<GdbServerHandle>>,
    pub(crate) qemu_downloading: Arc<AtomicBool>,
    pub(crate) qemu_download_cancel: Arc<AtomicBool>,
}

impl SimState {
    pub(crate) fn new() -> Self {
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

pub(crate) fn switch_session_mcu(
    inner: &mut SimInner,
    model_id: &str,
) -> Result<&'static McuProfile, String> {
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
pub(crate) struct HexReloadedPayload {
    path: String,
    bytes: usize,
}

pub(crate) fn load_companion_debug_info(inner: &mut SimInner, hex_path: &Path) {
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

pub(crate) fn start_hex_watcher(
    target: PathBuf,
    app: AppHandle,
    shared_inner: Arc<Mutex<SimInner>>,
) -> Result<RecommendedWatcher, String> {
    let watch_dir = target
        .parent()
        .ok_or_else(|| "无法获取固件所在目录".to_string())?
        .to_path_buf();
    let target_file = target;
    let mut last_reload = Instant::now() - Duration::from_secs(1);

    let mut watcher =
        notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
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
                    let _ = app.emit(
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
    Ok(watcher)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionMetaPayload {
    pub(crate) engine: String,
    pub(crate) image_bytes: usize,
    pub(crate) debug_format: String,
    pub(crate) guest_ip: Option<String>,
}

pub(crate) fn load_firmware_by_format(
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
