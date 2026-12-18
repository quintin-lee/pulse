use crate::debug_map::{DebugMap, SourceStepMode};
use crate::events::{EventKind, EventRingBuffer};
use crate::loader::{load_intel_hex, HexError};
use crate::memory::{TH0, TH1, TL0, TL1, TCON, TMOD, PortState, SP};
use crate::opcodes::OPCODE_TABLE;
use crate::timers::{TCON_TF0, TCON_TF1, TCON_TR0, TCON_TR1};
use crate::uart::UartState;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunStatus {
    BudgetReached,
    BreakpointHit(u16),
}

pub struct Mcu {
    pub pc: u16,
    pub total_cycles: u64,
    pub frame_start_cycle: u64,
    pub next_event_cycle: u64,
    pub last_timer_sync: u64,
    pub rom: [u8; 65536],
    pub iram: [u8; 256],
    pub sfr: [u8; 128],
    pub xram: [u8; 65536],
    pub ports: [PortState; 4],
    pub irq_active_mask: u8,
    pub irq_delay: bool,
    /// 上一采样周期的 P3 引脚电平（read_pin 结果），用于 INT0/INT1 下降沿检测（P3.2/P3.3）
    /// 以及 Timer 0/1 外部脉冲计数（C/T=1，P3.4/P3.5 下降沿）。
    pub prev_int_pins: u8,
    pub breakpoints: [u64; 1024],
    pub events: EventRingBuffer,
    pub uart: UartState,
}

impl Mcu {
    pub fn new() -> Self {
        let mut mcu = Self {
            pc: 0,
            total_cycles: 0,
            frame_start_cycle: 0,
            next_event_cycle: u64::MAX,
            last_timer_sync: 0,
            rom: [0; 65536],
            iram: [0; 256],
            sfr: [0; 128],
            xram: [0; 65536],
            ports: [PortState::new(); 4],
            irq_active_mask: 0,
            irq_delay: false,
            prev_int_pins: 0xFF, // P3 复位后默认高电平
            breakpoints: [0; 1024],
            events: EventRingBuffer::new(),
            uart: UartState::new(),
        };
        mcu.reset();
        mcu
    }

    pub fn reset(&mut self) {
        self.pc = 0x0000;
        self.total_cycles = 0;
        self.frame_start_cycle = 0;
        self.next_event_cycle = u64::MAX;
        self.last_timer_sync = 0;
        self.iram.fill(0);
        self.sfr.fill(0);
        self.sfr[(SP - 0x80) as usize] = 0x07; // 8051 复位后 SP 默认为 0x07
        self.ports = [PortState::new(); 4];
        self.irq_active_mask = 0;
        self.irq_delay = false;
        self.prev_int_pins = 0xFF;
        self.events.clear();
        self.uart.reset();
    }

    /// 外部脉冲计数：检测 P3.4 (T0) / P3.5 (T1) 下降沿，递增对应计数器。
    /// 由 `set_port_external_in` 和 `set_port_keypad_mask` 在 P3 变化时调用。
    /// 与 INT0/INT1 边沿检测共用 `prev_int_pins`，一次采样同时服务两套硬件。
    pub fn update_ext_pulse_counters(&mut self) {
        let p3 = self.ports[3].read_pin();
        let prev = self.prev_int_pins;
        let tcon_idx = (TCON - 0x80) as usize;

        // T0 外部计数 (P3.4 = bit 4)：C/T=1 且 TR0=1 时，每个下降沿递增 TL0/TH0
        if (prev & 0x10) != 0 && (p3 & 0x10) == 0 {
            let tmod = self.sfr[(TMOD - 0x80) as usize];
            let t0_cfg = tmod & 0x0F;
            let tcon = self.sfr[tcon_idx];
            if (t0_cfg & 0x04) != 0 && (tcon & TCON_TR0) != 0 {
                let mode = t0_cfg & 0x03;
                match mode {
                    // Mode 0: 13 位
                    0 => {
                        let tl = self.sfr[(TL0 - 0x80) as usize];
                        let th = self.sfr[(TH0 - 0x80) as usize];
                        let cur = ((th as u64) << 5) | ((tl & 0x1F) as u64);
                        let next = cur + 1;
                        if next >= 8192 {
                            self.sfr[tcon_idx] |= TCON_TF0;
                        }
                        let n = if next >= 8192 { 0 } else { next };
                        self.sfr[(TL0 - 0x80) as usize] = (tl & 0xE0) | (n & 0x1F) as u8;
                        self.sfr[(TH0 - 0x80) as usize] = (th & 0xE0) | ((n >> 5) & 0x03) as u8;
                    }
                    // Mode 1: 16 位
                    1 => {
                        let tl = self.sfr[(TL0 - 0x80) as usize];
                        let th = self.sfr[(TH0 - 0x80) as usize];
                        let next = ((th as u16) << 8) | (tl as u16);
                        let next = next.wrapping_add(1);
                        if next == 0 {
                            self.sfr[tcon_idx] |= TCON_TF0;
                        }
                        self.sfr[(TL0 - 0x80) as usize] = (next & 0xFF) as u8;
                        self.sfr[(TH0 - 0x80) as usize] = (next >> 8) as u8;
                    }
                    // Mode 3: TL0 独立 8 位
                    _ => {
                        let tl = self.sfr[(TL0 - 0x80) as usize];
                        let next = tl.wrapping_add(1);
                        if next == 0 {
                            self.sfr[tcon_idx] |= TCON_TF0;
                        }
                        self.sfr[(TL0 - 0x80) as usize] = next;
                    }
                }
            }
        }

        // T1 外部计数 (P3.5 = bit 5)：C/T=1 且 TR1=1 时，每个下降沿递增 TL1/TH1
        if (prev & 0x20) != 0 && (p3 & 0x20) == 0 {
            let tmod = self.sfr[(TMOD - 0x80) as usize];
            let t1_cfg = (tmod >> 4) & 0x0F;
            let tcon = self.sfr[tcon_idx];
            if (t1_cfg & 0x04) != 0 && (tcon & TCON_TR1) != 0 {
                let mode = t1_cfg & 0x03;
                match mode {
                    0 => {
                        let tl = self.sfr[(TL1 - 0x80) as usize];
                        let th = self.sfr[(TH1 - 0x80) as usize];
                        let cur = ((th as u64) << 5) | ((tl & 0x1F) as u64);
                        let next = cur + 1;
                        if next >= 8192 {
                            self.sfr[tcon_idx] |= TCON_TF1;
                        }
                        let n = if next >= 8192 { 0 } else { next };
                        self.sfr[(TL1 - 0x80) as usize] = (tl & 0xE0) | (n & 0x1F) as u8;
                        self.sfr[(TH1 - 0x80) as usize] = (th & 0xE0) | ((n >> 5) & 0x03) as u8;
                    }
                    1 => {
                        let tl = self.sfr[(TL1 - 0x80) as usize];
                        let th = self.sfr[(TH1 - 0x80) as usize];
                        let next = (((th as u16) << 8) | (tl as u16)).wrapping_add(1);
                        if next == 0 {
                            self.sfr[tcon_idx] |= TCON_TF1;
                        }
                        self.sfr[(TL1 - 0x80) as usize] = (next & 0xFF) as u8;
                        self.sfr[(TH1 - 0x80) as usize] = (next >> 8) as u8;
                    }
                    _ => {}
                }
            }
        }

        // prev_int_pins 只读取不提交：提交由 update_ext_interrupts 统一负责，
        // 保证 update_ext_pulse_counters 与 update_ext_interrupts 看到同一份历史电平。
    }

    pub fn load_hex(&mut self, hex: &str) -> Result<usize, HexError> {
        self.rom.fill(0);
        let n = load_intel_hex(hex, &mut self.rom)?;
        self.reset();
        Ok(n)
    }

    #[inline(always)]
    pub fn fetch_u8(&mut self) -> u8 {
        let b = self.rom[self.pc as usize];
        self.pc = self.pc.wrapping_add(1);
        b
    }

    #[inline(always)]
    pub fn set_breakpoint(&mut self, addr: u16, enabled: bool) {
        let word = (addr >> 6) as usize;
        let bit = 1u64 << (addr & 63);
        if enabled {
            self.breakpoints[word] |= bit;
        } else {
            self.breakpoints[word] &= !bit;
        }
    }

    #[inline(always)]
    pub fn has_breakpoint(&self, addr: u16) -> bool {
        let word = (addr >> 6) as usize;
        (self.breakpoints[word] & (1u64 << (addr & 63))) != 0
    }

    /// 执行单条指令并返回消耗的机器周期数
    #[inline(always)]
    pub fn step(&mut self) -> u8 {
        let opcode = self.fetch_u8();
        let cycles = OPCODE_TABLE[opcode as usize](self);
        self.total_cycles += cycles as u64;

        if self.total_cycles >= self.next_event_cycle {
            self.service_peripherals();
        }
        if !self.irq_delay {
            self.check_interrupts();
        } else {
            self.update_ext_interrupts();
            self.irq_delay = false;
        }
        cycles
    }

    /// 帧批处理入口：每帧由 WASM Worker 或 Tauri 后端调用一次
    pub fn run_cycles(&mut self, budget: u64) -> RunStatus {
        self.events.clear();
        self.frame_start_cycle = self.total_cycles;
        let target = self.total_cycles.saturating_add(budget);

        while self.total_cycles < target {
            self.step();
            if self.has_breakpoint(self.pc) {
                let offset = (self.total_cycles - self.frame_start_cycle) as u32;
                self.events.push(offset, EventKind::BreakpointHit, 0, 0);
                return RunStatus::BreakpointHit(self.pc);
            }
        }
        RunStatus::BudgetReached
    }

    /// 执行一次 C 源码级单步；max_ins 防止遇到 while(1) 卡死。
    /// 返回时 PC 已停在新的 C 源码行（或命中断点）。
    ///
    /// - 未加载调试信息时退化为单条指令单步。
    /// - 起点不在任何源码行（如复位后的 CRT0 启动代码会重设 SP）时，步过/跳出按步入处理，
    ///   即运行到第一条有源码的语句。
    pub fn step_source(
        &mut self,
        dbg: &DebugMap,
        mode: SourceStepMode,
        max_ins: usize,
    ) -> RunStatus {
        self.events.clear();
        self.frame_start_cycle = self.total_cycles;

        if dbg.is_empty() {
            self.step();
            return if self.has_breakpoint(self.pc) {
                RunStatus::BreakpointHit(self.pc)
            } else {
                RunStatus::BudgetReached
            };
        }

        let start_loc = dbg.lookup_pc(self.pc).cloned();
        let start_sp = self.sfr[(SP - 0x80) as usize];
        let mode = if start_loc.is_none() { SourceStepMode::Into } else { mode };

        for _ in 0..max_ins {
            self.step();

            if self.has_breakpoint(self.pc) {
                return RunStatus::BreakpointHit(self.pc);
            }

            let cur_sp = self.sfr[(SP - 0x80) as usize];
            let cur_loc = dbg.lookup_pc(self.pc);

            let reached = match mode {
                SourceStepMode::Into => cur_loc.is_some() && cur_loc != start_loc.as_ref(),
                SourceStepMode::Over => {
                    cur_sp <= start_sp && cur_loc.is_some() && cur_loc != start_loc.as_ref()
                }
                SourceStepMode::Out => cur_sp < start_sp && cur_loc.is_some(),
            };

            if reached {
                return RunStatus::BudgetReached;
            }
        }
        RunStatus::BudgetReached
    }

    fn service_peripherals(&mut self) {
        self.sync_timers();
    }

    /// 设置外部引脚输入电平（取代 WASM/Tauri 直接改 `ports[idx].external_in`）。
    /// 当 `read_pin()` 结果因外部输入变化时，同步推送 `PinChange` 事件并刷新 `next_event_cycle`。
    pub fn set_port_external_in(&mut self, port: u8, value: u8) {
        if port > 3 { return; }
        let idx = port as usize;
        if port == 3 {
            // P3 含 INT0/INT1/T0/T1/串行引脚，必须先同步定时器再改写外部输入
            self.sync_timers();
        }
        let old_pin = self.ports[idx].read_pin();
        self.ports[idx].external_in = value;
        let new_pin = self.ports[idx].read_pin();
        if old_pin != new_pin {
            let offset = (self.total_cycles - self.frame_start_cycle) as u32;
            self.events.push(offset, EventKind::PinChange, idx as u8, new_pin);
        }
        if port == 3 {
            // 顺序关键：先调用 update_ext_pulse_counters（使用旧 prev_int_pins 检测 T0/T1 脉冲边沿，不提交 prev_int_pins），
            // 再调用 update_ext_interrupts（仍使用旧 prev_int_pins 检测 INT0/INT1 边沿，末尾统一提交 prev_int_pins = 新电平）。
            // 这样两套边沿检测都看到同一份历史电平，互不干扰。
            self.update_ext_pulse_counters();
            self.update_ext_interrupts();
            self.recalc_next_event_cycle();
        }
    }

    /// 设置 4×4 矩阵键盘按键掩码（bit r*4+c == 1 表示第 r 行第 c 列被按下）。
    pub fn set_port_keypad_mask(&mut self, port: u8, mask: u16) {
        if port > 3 { return; }
        let idx = port as usize;
        let old_pin = self.ports[idx].read_pin();
        self.ports[idx].set_keypad_mask(mask);
        let new_pin = self.ports[idx].read_pin();
        if old_pin != new_pin {
            let offset = (self.total_cycles - self.frame_start_cycle) as u32;
            self.events.push(offset, EventKind::PinChange, idx as u8, new_pin);
        }
        if port == 3 {
            self.sync_timers();
            // 顺序关键：update_ext_pulse_counters 先（检测 T0/T1 脉冲边沿，不提交 prev_int_pins），
            // update_ext_interrupts 后（检测 INT 边沿，末尾统一提交 prev_int_pins = 新电平）。
            self.update_ext_pulse_counters();
            self.update_ext_interrupts();
            self.recalc_next_event_cycle();
        }
    }
}
