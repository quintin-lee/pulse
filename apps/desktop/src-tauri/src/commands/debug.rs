use pulse_sim::debug_map::SourceStepMode;
use serde::Serialize;
use tauri::ipc::Response;
use tauri::State;

use crate::state::{lock_unpoisoned, SimInner, SimState};
use crate::toolchain::resolve_safe_source_file;

#[derive(Serialize, Debug)]
pub struct SourceFileDto {
    /// .cdb 中记录的文件名（SDCC 只记录基名）
    pub(crate) name: String,
    /// 解析后的绝对路径（若能定位）
    #[allow(dead_code)]
    pub(crate) path: Option<String>,
    /// 源码全文（无法读取时为 None）
    pub(crate) text: Option<String>,
    /// 可设断点的行及其首个指令地址 [(line, addr)]
    pub(crate) lines: Vec<(u32, u32)>,
}

#[derive(Serialize, Debug)]
pub struct DebugInfoDto {
    #[allow(dead_code)]
    pub(crate) source: Option<String>,
    pub(crate) files: Vec<SourceFileDto>,
}

/// 源文件读取上限，避免异常大文件拖慢 IPC
const MAX_SOURCE_BYTES: u64 = 2 * 1024 * 1024;

/// 汇总当前调试信息：仅读取 .cdb 中出现、且位于源文件同目录下的文件
pub(crate) fn collect_debug_info(inner: &SimInner) -> DebugInfoDto {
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
pub struct SourceLocDto {
    pub(crate) file: String,
    pub(crate) line: u32,
}

#[tauri::command]
pub fn sim_set_breakpoint(addr: u32, enabled: bool, state: State<'_, SimState>) {
    state
        .inner
        .lock()
        .unwrap()
        .sim
        .set_breakpoint(addr, enabled);
}

#[tauri::command]
pub fn sim_disassemble(start_pc: u32, count: usize, state: State<'_, SimState>) -> String {
    let guard = lock_unpoisoned(&state.inner);
    guard.sim.disassemble(start_pc, count)
}

#[tauri::command]
pub fn sim_debug_info(state: State<'_, SimState>) -> DebugInfoDto {
    collect_debug_info(&lock_unpoisoned(&state.inner))
}

/// 点击 C 源码行号设置/取消断点，返回实际绑定的指令地址
#[tauri::command]
pub fn sim_toggle_source_breakpoint(
    file: String,
    line: u32,
    enabled: bool,
    state: State<'_, SimState>,
) -> Option<u32> {
    let mut guard = lock_unpoisoned(&state.inner);
    guard.sim.toggle_source_breakpoint(&file, line, enabled)
}

/// 查找 PC 对应的 C 源码位置
#[tauri::command]
pub fn sim_lookup_pc(pc: u32, state: State<'_, SimState>) -> Option<SourceLocDto> {
    let guard = lock_unpoisoned(&state.inner);
    guard.sim.lookup_pc(pc).map(|l| SourceLocDto {
        file: l.file.clone(),
        line: l.line,
    })
}

/// C 源码级单步：mode = "into" | "over" | "out"，返回最新二进制帧
#[tauri::command]
pub fn sim_step_source(mode: String, state: State<'_, SimState>) -> Response {
    let m = match mode.as_str() {
        "over" => SourceStepMode::Over,
        "out" => SourceStepMode::Out,
        _ => SourceStepMode::Into,
    };
    let mut guard = lock_unpoisoned(&state.inner);
    // 上限 200 万条指令（≈ 11.0592MHz 下 2~4 秒仿真时间），足以步过常见软件延时函数
    guard.sim.step_source(m, 2_000_000);
    Response::new(guard.sim.take_frame())
}

/// 读取 ROM(0) / XRAM(1) / Flash / SRAM 指定区域，供内存查看器使用
#[tauri::command]
pub fn sim_read_memory(space: u8, addr: u32, len: u32, state: State<'_, SimState>) -> Response {
    let guard = lock_unpoisoned(&state.inner);
    Response::new(guard.sim.read_memory(space, addr, len))
}

/// 暂停态调试改值：写 IRAM/Regs(0) / SFR(1) / XRAM/RAM(2) / PC(3)
#[tauri::command]
pub fn sim_write_register_or_mem(space: u8, addr: u32, value: u32, state: State<'_, SimState>) {
    let mut guard = lock_unpoisoned(&state.inner);
    guard.sim.write_register_or_mem(space, addr, value);
}

/// 获取 .cdb 全局变量表 TSV："name\tspace\taddr\tsize"
#[tauri::command]
pub fn sim_get_globals(state: State<'_, SimState>) -> String {
    lock_unpoisoned(&state.inner).sim.get_globals_tsv()
}

/// 获取调用栈 TSV："pc_hex\tsp_hex\tfunc\toffset\tfile\tline"
#[tauri::command]
pub fn sim_get_call_stack(state: State<'_, SimState>) -> String {
    lock_unpoisoned(&state.inner).sim.get_call_stack_tsv()
}

/// 获取指定调用帧局部变量 TSV："name\tlocation\tsize\tvalue_hex\tis_param"
#[tauri::command]
pub fn sim_get_frame_locals(frame_idx: usize, state: State<'_, SimState>) -> String {
    state
        .inner
        .lock()
        .unwrap()
        .sim
        .get_frame_locals_tsv(frame_idx)
}

/// 加载 .cdb 调试信息（Web 端拖入 .cdb 文件时调用）
#[tauri::command]
pub fn sim_load_cdb(cdb: String, state: State<'_, SimState>) {
    let mut guard = lock_unpoisoned(&state.inner);
    guard.sim.load_cdb(&cdb);
}
