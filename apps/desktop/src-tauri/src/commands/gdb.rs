use std::sync::Arc;

use tauri::State;

use crate::gdb_server::{start_gdb_server, stop_gdb_server, GdbServerStatusDto};
use crate::state::{lock_unpoisoned, SimState};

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
pub fn sim_gdb_server_start(
    port: Option<u16>,
    state: State<'_, SimState>,
) -> Result<GdbServerStatusDto, String> {
    let mut slot = lock_unpoisoned(&state.gdb_server);
    stop_gdb_server(&mut slot);
    let handle = start_gdb_server(Arc::clone(&state.inner), port.unwrap_or(3333))?;
    let status = handle.status();
    *slot = Some(handle);
    Ok(status)
}

/// 停止本地 GDB RSP Server
#[tauri::command]
pub fn sim_gdb_server_stop(state: State<'_, SimState>) -> GdbServerStatusDto {
    let mut slot = lock_unpoisoned(&state.gdb_server);
    let prev_port = slot.as_ref().map(|h| h.port).unwrap_or(3333);
    stop_gdb_server(&mut slot);
    idle_gdb_status(&state, prev_port)
}

/// 查询本地 GDB RSP Server 当前运行状态
#[tauri::command]
pub fn sim_gdb_server_status(state: State<'_, SimState>) -> GdbServerStatusDto {
    let slot = lock_unpoisoned(&state.gdb_server);
    if let Some(handle) = slot.as_ref() {
        handle.status()
    } else {
        idle_gdb_status(&state, 3333)
    }
}
