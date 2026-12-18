use pulse51_core::{
    debug_map::{DebugMap, MemSpace, SourceStepMode},
    wire::pack_frame,
    Mcu, RunStatus,
};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct WasmSimulator {
    mcu: Mcu,
    last_status: u8, // 0 = BudgetReached, 1 = BreakpointHit
    debug_map: DebugMap,
}

#[wasm_bindgen]
impl WasmSimulator {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            mcu: Mcu::new(),
            last_status: 0,
            debug_map: DebugMap::default(),
        }
    }

    pub fn reset(&mut self) {
        self.mcu.reset();
        self.last_status = 0;
    }

    pub fn load_hex(&mut self, hex: &str) -> Result<usize, JsValue> {
        self.mcu
            .load_hex(hex)
            .map_err(|e| JsValue::from_str(&format!("Intel HEX 解析错误: {:?}", e)))
    }

    pub fn set_breakpoint(&mut self, addr: u16, enabled: bool) {
        self.mcu.set_breakpoint(addr, enabled);
    }

    /// 供前端虚拟按键 / 开关设置外部引脚电平（port: 0..=3 对应 P0..P3）
    pub fn set_port_external_in(&mut self, port: u8, value: u8) {
        self.mcu.set_port_external_in(port, value);
    }

    /// 设置指定端口的 4×4 矩阵键盘按键掩码（bit (r*4+c) == 1: 第 r 行第 c 列按下）
    pub fn set_port_keypad_mask(&mut self, port: u8, mask: u16) {
        self.mcu.set_port_keypad_mask(port, mask);
    }

    /// 宿主机串口终端批量注入字节到单片机 RX FIFO，返回成功入队字节数
    pub fn uart_rx_bytes(&mut self, bytes: &[u8]) -> usize {
        let mut accepted = 0;
        for &b in bytes {
            if self.mcu.uart_inject_rx(b) {
                accepted += 1;
            } else {
                break;
            }
        }
        accepted
    }

    /// 单步执行一条指令（调试模式用）
    pub fn step(&mut self) -> u8 {
        self.mcu.events.clear();
        self.mcu.frame_start_cycle = self.mcu.total_cycles;
        self.last_status = 0;
        self.mcu.step()
    }

    /// 帧批处理入口：全速运行 budget 个机器周期
    pub fn run_frame(&mut self, budget: u64) -> u8 {
        self.last_status = match self.mcu.run_cycles(budget) {
            RunStatus::BudgetReached => 0,
            RunStatus::BreakpointHit(_) => 1,
        };
        self.last_status
    }

    /// 导出 404 字节紧凑状态快照（小端序）：
    /// [0..2] pc, [2..10] total_cycles, [10..14] pins(P0-P3), [14..18] latches(P0-P3),
    /// [18] status, [19] irq_active_mask, [20..276] iram(256B), [276..404] sfr(128B)
    pub fn take_snapshot(&mut self) -> Vec<u8> {
        let frame = pack_frame(&mut self.mcu, self.last_status);
        frame[..404].to_vec()
    }

    /// 导出本帧所有事件（每条 8 字节，小端序）
    pub fn take_events(&mut self) -> Vec<u8> {
        let frame = pack_frame(&mut self.mcu, self.last_status);
        frame[404..].to_vec()
    }

    /// 统一帧传输：一次调用返回 [快照 404B | 事件 N×8B]，与 Tauri 协议完全一致，
    /// 前端按 404 字节边界拆分即可，避免 take_snapshot+take_events 两次 pack_frame 的不一致。
    pub fn take_frame(&mut self) -> Vec<u8> {
        pack_frame(&mut self.mcu, self.last_status)
    }

    /// 暂停态调试改值：写 IRAM / SFR / XRAM / PC 指定地址。
    /// space: 0=iram, 1=sfr, 2=xram, 3=pc
    pub fn write_register_or_mem(&mut self, space: u8, addr: u16, value: u16) {
        match space {
            0 => {
                if (addr as usize) < self.mcu.iram.len() {
                    self.mcu.iram[addr as usize] = value as u8;
                }
            }
            1 => {
                if (0x80..0x100).contains(&addr) {
                    self.mcu.write_sfr(addr as u8, value as u8);
                }
            }
            2 => {
                if (addr as usize) < self.mcu.xram.len() {
                    self.mcu.xram[addr as usize] = value as u8;
                }
            }
            3 => self.mcu.pc = value,
            _ => {}
        }
    }

    /// 读取 ROM / XRAM 指定区域，供内存查看器使用。
    pub fn read_memory(&self, space: u8, addr: u16, len: u16) -> Vec<u8> {
        let addr = addr as usize;
        let len = len as usize;
        match space {
            0 => self.mcu.rom[addr..addr.saturating_add(len.min(65536 - addr))].to_vec(),
            1 => self.mcu.xram[addr..addr.saturating_add(len.min(65536 - addr))].to_vec(),
            _ => Vec::new(),
        }
    }

    /// 解析 SDCC .cdb 文本，供前端拖入 .cdb 文件时调用。
    pub fn load_cdb(&mut self, cdb: &str) {
        self.debug_map = DebugMap::parse_cdb(cdb);
    }

    /// 当前 PC 对应的 C 源码位置（TSV：file\tline，无则空串）
    pub fn lookup_pc(&self, pc: u16) -> String {
        match self.debug_map.lookup_pc(pc) {
            Some(loc) => format!("{}\t{}", loc.file, loc.line),
            None => String::new(),
        }
    }

    /// 前端点击 C 源码行设/取消断点，返回绑定 ROM 地址（无映射则 0xFFFF 表示失败）
    pub fn toggle_source_breakpoint(&mut self, file: &str, line: u32, enabled: bool) -> u16 {
        match self.debug_map.addr_for_line(file, line) {
            Some(addr) => {
                self.mcu.set_breakpoint(addr, enabled);
                addr
            }
            None => 0xFFFF,
        }
    }

    /// C 源码级单步：mode = 0 into / 1 over / 2 out，返回 0=BudgetReached 1=BreakpointHit
    pub fn step_source(&mut self, mode: u8) -> u8 {
        let m = match mode {
            1 => SourceStepMode::Over,
            2 => SourceStepMode::Out,
            _ => SourceStepMode::Into,
        };
        let dbg = std::mem::take(&mut self.debug_map);
        let status = match self.mcu.step_source(&dbg, m, 2_000_000) {
            RunStatus::BudgetReached => 0,
            RunStatus::BreakpointHit(_) => 1,
        };
        self.debug_map = dbg;
        self.last_status = status;
        status
    }

    /// 返回 .cdb 解析出的全局变量表（TSV：name\tspace\taddr\tsize）
    pub fn get_globals(&self) -> String {
        let mut out = String::new();
        for g in &self.debug_map.globals {
            let sp = match g.space {
                MemSpace::Iram => "iram",
                MemSpace::Xram => "xram",
                MemSpace::Code => "rom",
            };
            out.push_str(&format!("{}\t{}\t{:04X}\t{}\n", g.name, sp, g.addr, g.size));
        }
        out
    }

    /// 反汇编从 start_pc 开始的 count 条指令，返回 TSV 文本
    pub fn disassemble(&self, start_pc: u16, count: usize) -> String {
        pulse51_core::disasm::disasm_window_tsv(&self.mcu.rom, start_pc, count)
    }
}

impl Default for WasmSimulator {
    fn default() -> Self {
        Self::new()
    }
}
