use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Arc;

use pulse_qemu_bridge::{
    QemuDownloadManifest, QemuRuntimeManager, QemuRuntimeStatus, WifiControlRequest,
    WifiControlResponse,
};
use pulse_sim::McuArch;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::state::{lock_unpoisoned, ActiveSession, SimState};

#[tauri::command]
pub fn sim_wifi_control(
    req: WifiControlRequest,
    state: State<'_, SimState>,
) -> Result<WifiControlResponse, String> {
    let mut guard = lock_unpoisoned(&state.inner);
    match &mut guard.sim {
        ActiveSession::Qemu(q) => q.wifi_control(&req).map_err(|e| e.to_string()),
        ActiveSession::Native(_) => {
            Err("[4001:UNSUPPORTED_IN_WEB] 当前 MCU 未使用桌面端 QEMU 虚拟 Wi-Fi 会话".into())
        }
    }
}

/// 查询桌面端 QEMU 运行时探测状态
#[tauri::command]
pub fn sim_qemu_status(app: AppHandle, state: State<'_, SimState>) -> QemuRuntimeStatus {
    let app_data_dir = app.path().app_data_dir().ok();
    let mut guard = lock_unpoisoned(&state.inner);
    if guard.qemu_app_data_dir.is_none() {
        guard.qemu_app_data_dir = app_data_dir.clone();
    }
    if let (Some(dir), ActiveSession::Qemu(q)) = (app_data_dir, &mut guard.sim) {
        q.set_app_data_dir(dir);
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
pub fn sim_qemu_manifest(arch: Option<String>) -> QemuDownloadManifest {
    QemuRuntimeManager::recommended_manifest_for_arch(parse_qemu_arch(arch.as_deref()))
}

/// 在应用内下载、校验并安装 QEMU 运行时至 app_data_dir/runtimes/qemu
#[tauri::command]
pub async fn sim_qemu_download(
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
        let mut guard = lock_unpoisoned(&state.inner);
        guard.qemu_app_data_dir = Some(app_data_dir.clone());
        if let ActiveSession::Qemu(q) = &mut guard.sim {
            q.set_app_data_dir(app_data_dir.clone());
        }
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
pub fn sim_qemu_download_cancel(state: State<'_, SimState>) {
    state.qemu_download_cancel.store(true, Ordering::SeqCst);
}

/// 手动指定本地 `qemu-system-xtensa` / `qemu-system-riscv32` 路径
#[tauri::command]
pub fn sim_set_qemu_path(
    path: String,
    app: AppHandle,
    state: State<'_, SimState>,
) -> Result<QemuRuntimeStatus, String> {
    let app_data_dir = app.path().app_data_dir().ok();
    let p = PathBuf::from(&path);
    let mut guard = lock_unpoisoned(&state.inner);
    if guard.qemu_app_data_dir.is_none() {
        guard.qemu_app_data_dir = app_data_dir.clone();
    }
    if let (Some(dir), ActiveSession::Qemu(q)) = (app_data_dir, &mut guard.sim) {
        q.set_app_data_dir(dir);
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
