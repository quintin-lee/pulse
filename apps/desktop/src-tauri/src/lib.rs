use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use notify::{EventKind as NotifyKind, RecommendedWatcher, RecursiveMode, Watcher};
use pulse51_core::{wire::pack_frame, Mcu, RunStatus};
use serde::Serialize;
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, State};

struct SimInner {
    mcu: Mcu,
    last_status: u8,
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

    let hex_text = std::fs::read_to_string(&target)
        .map_err(|e| format!("读取 .hex 失败: {e}"))?;

    let frame = {
        let mut guard = state.inner.lock().unwrap();
        guard
            .mcu
            .load_hex(&hex_text)
            .map_err(|e| format!("Intel HEX 解析失败: {e:?}"))?;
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
            if !matches!(
                event.kind,
                NotifyKind::Modify(_) | NotifyKind::Create(_)
            ) {
                return;
            }
            if !event.paths.iter().any(|p| p == &target_file) {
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
    state.inner.lock().unwrap().mcu.set_breakpoint(addr, enabled);
}

#[tauri::command]
fn sim_set_port_in(port: u8, value: u8, state: State<'_, SimState>) {
    if port < 4 {
        let mut guard = state.inner.lock().unwrap();
        if port == 3 {
            guard.mcu.sync_timers();
        }
        guard.mcu.ports[port as usize].external_in = value;
        if port == 3 {
            guard.mcu.recalc_next_event_cycle();
        }
    }
}

#[tauri::command]
fn sim_set_port_keypad_mask(port: u8, mask: u16, state: State<'_, SimState>) {
    if port < 4 {
        let mut guard = state.inner.lock().unwrap();
        guard.mcu.ports[port as usize].set_keypad_mask(mask);
        if port == 3 {
            guard.mcu.recalc_next_event_cycle();
        }
    }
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(SimState::new())
        .invoke_handler(tauri::generate_handler![
            sim_load_hex_file,
            sim_run_frame,
            sim_step,
            sim_reset,
            sim_set_breakpoint,
            sim_set_port_in,
            sim_set_port_keypad_mask,
            sim_uart_rx,
            sim_disassemble,
        ])
        .run(tauri::generate_context!())
        .expect("启动 Pulse51 桌面端失败");
}
