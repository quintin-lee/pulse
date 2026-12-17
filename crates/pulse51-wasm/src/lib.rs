use pulse51_core::{Mcu, RunStatus};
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
        self.mcu.sync_timers();
        let mut out = Vec::with_capacity(404);
        out.extend_from_slice(&self.mcu.pc.to_le_bytes());
        out.extend_from_slice(&self.mcu.total_cycles.to_le_bytes());
        for i in 0..4 {
            out.push(self.mcu.ports[i].read_pin());
        }
        for i in 0..4 {
            out.push(self.mcu.ports[i].latch);
        }
        out.push(self.last_status);
        out.push(self.mcu.irq_active_mask);
        out.extend_from_slice(&self.mcu.iram);
        out.extend_from_slice(&self.mcu.sfr);
        out
    }

    /// 导出本帧所有事件（每条 8 字节，小端序）
    pub fn take_events(&self) -> Vec<u8> {
        let events = self.mcu.events.as_slice();
        let mut out = Vec::with_capacity(events.len() * 8);
        for ev in events {
            out.extend_from_slice(&ev.cycle_offset.to_le_bytes());
            out.push(ev.kind as u8);
            out.push(ev.port);
            out.push(ev.value);
            out.push(0);
        }
        out
    }
}
