use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use notify::{EventKind as NotifyKind, RecommendedWatcher, RecursiveMode, Watcher};
use pulse51_core::{
    debug_map::{DebugMap, MemSpace, SourceStepMode},
    wire::pack_frame, Mcu, RunStatus,
};
use serde::Serialize;
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, State};

struct SimInner {
    mcu: Mcu,
    last_status: u8,
    debug_map: DebugMap,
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
}

#[derive(Serialize)]
struct SourceLocDto {
    file: String,
    line: u32,
}

/// 加载 hex 文本内容（Web 端 loadHex 对齐，Tauri 内置示例与拖拽 hex 字符串）
#[tauri::command]
fn sim_load_hex_text(hex: String, state: State<'_, SimState>) -> Result<Response, String> {
    let mut guard = state.inner.lock().unwrap();
    guard
        .mcu
        .load_hex(&hex)
        .map_err(|e| format!("Intel HEX 解析失败: {e:?}"))?;
    guard.last_status = 0;
    let frame = pack_frame(&mut guard.mcu, 0);
    Ok(Response::new(frame))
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

/// 一键调用本地 sdcc --debug 编译 C 文件，并自动加载 .ihx 与 .cdb
#[tauri::command]
fn sim_compile_and_load_c(
    c_path: String,
    state: State<'_, SimState>,
) -> Result<CompileResult, String> {
    let src = PathBuf::from(&c_path);
    let out_dir = src
        .parent()
        .ok_or("无效源文件路径")?
        .join(".pulse51-build");
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;

    let stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("main");
    let ihx_path = out_dir.join(format!("{stem}.ihx"));
    let cdb_path = out_dir.join(format!("{stem}.cdb"));

    let out = std::process::Command::new("sdcc")
        .args([
            "-mmcs51",
            "--debug",
            "--model-small",
            "-o",
        ])
        .arg(&ihx_path)
        .arg(&src)
        .output()
        .map_err(|e| format!("无法执行 sdcc: {e}"))?;

    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).into_owned());
    }

    let hex = std::fs::read_to_string(&ihx_path).map_err(|e| e.to_string())?;
    let cdb = std::fs::read_to_string(&cdb_path).unwrap_or_default();

    let mut guard = state.inner.lock().unwrap();
    guard.mcu.load_hex(&hex).map_err(|e| format!("{e:?}"))?;
    guard.debug_map = DebugMap::parse_cdb(&cdb);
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
        cdb_loaded: !cdb.is_empty(),
        current_loc,
    })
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
    let status = match guard.mcu.step_source(&dbg, m, 20_000) {
        RunStatus::BudgetReached => 0,
        RunStatus::BreakpointHit(_) => 1,
    };
    guard.debug_map = dbg;
    guard.last_status = status;
    Response::new(pack_frame(&mut guard.mcu, status))
}

/// 读取 ROM(0) / XRAM(1) 指定区域，供内存查看器使用
#[tauri::command]
fn sim_read_memory(space: u8, addr: u16, len: u16, state: State<'_, SimState>) -> Vec<u8> {
    let guard = state.inner.lock().unwrap();
    let addr = addr as usize;
    let len = len as usize;
    match space {
        0 => guard.mcu.rom[addr..addr.saturating_add(len.min(65536 - addr))].to_vec(),
        1 => guard.mcu.xram[addr..addr.saturating_add(len.min(65536 - addr))].to_vec(),
        _ => Vec::new(),
    }
}

/// 暂停态调试改值：写 IRAM(0) / SFR(1) / XRAM(2) / PC(3)
#[tauri::command]
fn sim_write_register_or_mem(space: u8, addr: u16, value: u8, state: State<'_, SimState>) {
    let mut guard = state.inner.lock().unwrap();
    match space {
        0 => guard.mcu.iram[addr as usize] = value,
        1 => {
            if addr >= 0x80 && addr < 0x100 {
                guard.mcu.sfr[(addr - 0x80) as usize] = value;
            }
        }
        2 => guard.mcu.xram[addr as usize] = value,
        3 => guard.mcu.pc = value as u16,
        _ => {}
    }
}

/// 获取 .cdb 全局变量表 TSV："name\tspace\taddr"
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
        out.push_str(&format!("{}\t{}\t{:04X}\n", g.name, sp, g.addr));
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
            sim_read_memory,
            sim_write_register_or_mem,
            sim_get_globals,
            sim_load_cdb,
        ])
        .run(tauri::generate_context!())
        .expect("启动 Pulse51 桌面端失败");
}
