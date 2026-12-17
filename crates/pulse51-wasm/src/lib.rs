use pulse51_core::{Mcu, RunStatus, wire::pack_frame, wire::SNAPSHOT_BYTES};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct WasmSimulator {
    mcu: Mcu,
    last_status: u8, // 0 = BudgetReached, 1 = BreakpointHit
}

#[wasm_bindgen]
impl WasmSimulator {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            mcu: Mcu::new(),
            last_status: 0,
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
        if port < 4 {
            if port == 3 {
                self.mcu.sync_timers();
            }
            self.mcu.ports[port as usize].external_in = value;
            if port == 3 {
                self.mcu.recalc_next_event_cycle();
            }
        }
    }

    /// 设置指定端口的 4×4 矩阵键盘按键掩码（bit (r*4+c) == 1: 第 r 行第 c 列按下）
    pub fn set_port_keypad_mask(&mut self, port: u8, mask: u16) {
        if port < 4 {
            self.mcu.ports[port as usize].set_keypad_mask(mask);
            if port == 3 {
                self.mcu.recalc_next_event_cycle();
            }
        }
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
        frame[..SNAPSHOT_BYTES].to_vec()
    }

    /// 导出本帧所有事件（每条 8 字节，小端序）
    pub fn take_events(&mut self) -> Vec<u8> {
        let frame = pack_frame(&mut self.mcu, self.last_status);
        frame[SNAPSHOT_BYTES..].to_vec()
    }

    /// 反汇编从 start_pc 开始的 count 条指令，返回 TSV 文本
    pub fn disassemble(&self, start_pc: u16, count: usize) -> String {
        pulse51_core::disasm::disasm_window_tsv(&self.mcu.rom, start_pc, count)
    }
}
