use std::ops::{Deref, DerefMut};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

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

/// 统一锁获取：即使前序持有线程 panic 导致 Mutex poisoned，也能安全恢复而非级联崩溃
#[inline]
pub(crate) fn lock_unpoisoned<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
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

pub(crate) fn find_companion_c_source(path: &Path) -> Option<PathBuf> {
    let same_c = path.with_extension("c");
    if same_c.is_file() {
        return Some(same_c);
    }
    path.parent()
        .and_then(|p| p.parent())
        .and_then(|p| path.file_stem().map(|s| p.join(s).with_extension("c")))
        .filter(|p| p.is_file())
}

pub(crate) fn load_companion_debug_info(inner: &mut SimInner, hex_path: &Path) {
    let cdb_path = hex_path.with_extension("cdb");
    if cdb_path.is_file() {
        if let Ok(cdb) = std::fs::read_to_string(&cdb_path) {
            inner.sim.load_cdb(&cdb);
        }
    }
    inner.c_source = find_companion_c_source(hex_path);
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
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    let worker_file = target_file.clone();
    std::thread::Builder::new()
        .name("pulse-hex-reload".into())
        .spawn(move || {
            use std::sync::mpsc::RecvTimeoutError;
            while rx.recv().is_ok() {
                // 尾沿防抖：持续吞并 150ms 内的连续写入事件，待编译器完全落盘后重载一次
                loop {
                    match rx.recv_timeout(Duration::from_millis(150)) {
                        Ok(()) => continue,
                        Err(RecvTimeoutError::Timeout) => break,
                        Err(RecvTimeoutError::Disconnected) => return,
                    }
                }
                if let Ok(content) = std::fs::read_to_string(&worker_file) {
                    let mut guard = lock_unpoisoned(&shared_inner);
                    if let Ok(bytes) = guard.sim.load_hex(&content) {
                        guard.sim.clear_debug_map();
                        guard.c_source = None;
                        load_companion_debug_info(&mut guard, &worker_file);
                        let _ = app.emit(
                            "pulse://hex-reloaded",
                            HexReloadedPayload {
                                path: worker_file.to_string_lossy().into_owned(),
                                bytes,
                            },
                        );
                    }
                }
            }
        })
        .map_err(|e| format!("启动热重载线程失败: {e}"))?;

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
            let _ = tx.send(());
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
    let image = FirmwareImage::from_bytes(format, data, base_addr)?;
    sim.load_firmware(image).map_err(|e| format!("{e}"))
}
