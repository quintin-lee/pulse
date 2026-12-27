use crate::memory::{
    PortState, PCON, PCON_IDL, PCON_PD, RCAP2H, RCAP2L, SP, T2CON, TCON, TH0, TH1, TH2, TL0, TL1,
    TL2, TMOD, WDT_CONTR_STC12, WDT_CONTR_STC89,
};
use crate::opcodes::OPCODE_TABLE;
use crate::profiles::{find_mcs51_profile, PROFILE_GENERIC_8052};
use crate::timers::{
    T2CON_CPRL, T2CON_EXEN2, T2CON_EXF2, T2CON_T2C, T2CON_TF2, T2CON_TR2, TCON_TF0, TCON_TF1,
    TCON_TR0, TCON_TR1,
};
use crate::uart::UartState;
use pulse_core::arch::{McuProfile, PinLevel};
use pulse_core::bus::BusSystem;
use pulse_core::debug_map::{DebugMap, SourceStepMode};
use pulse_core::events::{EventKind, EventV2Buffer};
use pulse_core::firmware::{load_intel_hex, HexError};
pub use pulse_core::machine::RunStatus;
use pulse_core::machine::{WatchpointHit, WatchpointKind, WatchpointTable};

pub struct Mcu {
    pub profile: &'static McuProfile,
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
    /// 双 DPTR 备用组（STC89/STC12 AUXR1.DPS 切换）
    pub dptr_alt: (u8, u8),
    /// 1T MCU 兼容 12T 定时器时的亚机器周期分频余数（0..11 / 0..1）
    pub t0_sub: u8,
    pub t1_sub: u8,
    pub t2_sub: u8,
    /// STC 看门狗是否已锁存使能（EN_WDT 一旦置位不可通过软件清除）与累计机器周期计数
    pub wdt_enabled: bool,
    pub wdt_counter: u64,
    /// 上一采样周期的 P3 引脚电平（read_pin 结果），用于 INT0/INT1 下降沿检测（P3.2/P3.3）
    /// 以及 Timer 0/1 外部脉冲计数（C/T=1，P3.4/P3.5 下降沿）。
    pub prev_int_pins: u8,
    /// 上一采样周期的 P1 引脚电平（read_pin 结果），用于 8052 Timer 2 外部计数（P1.0=T2）与捕获/重载（P1.1=T2EX）下降沿检测。
    pub prev_p1_pins: u8,
    pub breakpoints: [u64; 1024],
    pub bp_count: usize,
    /// 数据空间观察点（0x00..=0xFF 的 IRAM/SFR 直接/间接/位寻址访问）
    pub wp_data: WatchpointTable,
    /// XRAM 观察点（MOVX 访问；观察点地址 ≥ 0x100 时登记在此，避免与数据空间交叉误报）
    pub wp_xram: WatchpointTable,
    pub events: EventV2Buffer,
    pub uart: UartState,
    /// 晶振频率（Hz），仅用于外部总线器件的 µs ↔ 机器周期换算
    pub clock_hz: u32,
    /// 外部双向总线器件（None = 未挂载，热路径零开销）
    pub bus: Option<Box<BusSystem>>,
    /// 挂有总线器件的端口位掩码（bit p = Pp）
    pub bus_port_mask: u8,
    /// 下一次器件自发电平变化的绝对周期（无则 u64::MAX）
    pub bus_deadline: u64,
}

impl Mcu {
    pub fn new() -> Self {
        Self::with_profile(&PROFILE_GENERIC_8052)
    }

    pub fn with_profile(profile: &'static McuProfile) -> Self {
        let mut mcu = Self {
            profile,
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
            dptr_alt: (0, 0),
            t0_sub: 0,
            t1_sub: 0,
            t2_sub: 0,
            wdt_enabled: false,
            wdt_counter: 0,
            prev_int_pins: 0xFF, // P3 复位后默认高电平
            prev_p1_pins: 0xFF,  // P1 复位后默认高电平
            breakpoints: [0; 1024],
            bp_count: 0,
            wp_data: WatchpointTable::new(),
            wp_xram: WatchpointTable::new(),
            events: EventV2Buffer::new(),
            uart: UartState::new(),
            clock_hz: profile.default_clock_hz,
            bus: None,
            bus_port_mask: 0,
            bus_deadline: u64::MAX,
        };
        mcu.reset();
        mcu
    }

    pub fn from_model_id(id: &str) -> Option<Self> {
        find_mcs51_profile(id).map(Self::with_profile)
    }

    pub fn set_profile(&mut self, profile: &'static McuProfile) {
        self.profile = profile;
        self.reset();
    }

    pub fn reset(&mut self) {
        // 外部器件不随 MCU 复位丢失存储 / 时间：先把器件时间推进到复位前一刻，再复位协议状态机
        if let Some(bus) = self.bus.as_mut() {
            bus.advance_to(
                self.total_cycles,
                self.profile.clock_mode.cycles_per_machine(),
                self.clock_hz,
            );
            bus.on_mcu_reset();
        }
        self.bus_deadline = u64::MAX;
        self.pc = 0x0000;
        self.total_cycles = 0;
        self.frame_start_cycle = 0;
        self.next_event_cycle = u64::MAX;
        self.last_timer_sync = 0;
        self.iram.fill(0);
        self.sfr.fill(0);
        self.sfr[(SP - 0x80) as usize] = 0x07; // 8051 复位后 SP 默认为 0x07
        for sfr_desc in self.profile.extra_sfrs {
            if sfr_desc.addr >= 0x80 && sfr_desc.reset_value != 0 {
                self.sfr[(sfr_desc.addr - 0x80) as usize] = sfr_desc.reset_value;
            }
        }
        for p in &mut self.ports {
            p.latch = 0xFF;
            p.bus_in = 0xFF;
        }
        self.irq_active_mask = 0;
        self.irq_delay = false;
        self.dptr_alt = (0, 0);
        self.t0_sub = 0;
        self.t1_sub = 0;
        self.t2_sub = 0;
        self.wdt_enabled = false;
        self.wdt_counter = 0;
        self.prev_int_pins = self.ports[3].read_pin();
        self.prev_p1_pins = self.ports[1].read_pin();
        // 观察点条目跨复位保留（与断点一致），仅清除陈旧命中
        self.wp_data.clear_hit();
        self.wp_xram.clear_hit();
        self.events.clear();
        self.uart.reset();
    }

    /// 外部脉冲计数：检测 P3.4 (T0) / P3.5 (T1) 下降沿，递增对应计数器。
    /// 由 `set_port_external_in`、`set_port_keypad_mask` 与 P3 写锁存器在 P3 变化时调用。
    /// 与 INT0/INT1 边沿检测共用 `prev_int_pins`，一次采样同时服务两套硬件。
    pub fn update_ext_pulse_counters(&mut self) {
        let p3 = self.ports[3].read_pin();
        let prev = self.prev_int_pins;
        let tmod = self.sfr[(TMOD - 0x80) as usize];
        let tcon = self.sfr[(TCON - 0x80) as usize];

        if (prev & 0x10) != 0 && (p3 & 0x10) == 0 {
            self.pulse_counter_01(0, tmod & 0x0F, tcon, p3);
        }
        if (prev & 0x20) != 0 && (p3 & 0x20) == 0 {
            self.pulse_counter_01(1, (tmod >> 4) & 0x0F, tcon, p3);
        }
    }

    fn pulse_counter_01(&mut self, idx: usize, cfg: u8, tcon: u8, p3: u8) {
        let (tr_mask, tf_mask, int_bit, tl_addr, th_addr) = if idx == 0 {
            (TCON_TR0, TCON_TF0, 0x04u8, TL0, TH0)
        } else {
            (TCON_TR1, TCON_TF1, 0x08u8, TL1, TH1)
        };
        let is_counter = (cfg & 0x04) != 0;
        let tr_on = (tcon & tr_mask) != 0;
        let gate_ok = (cfg & 0x08) == 0 || (p3 & int_bit) != 0;
        if !is_counter || !tr_on || !gate_ok {
            return;
        }
        let tcon_idx = (TCON - 0x80) as usize;
        let tl_idx = (tl_addr - 0x80) as usize;
        let th_idx = (th_addr - 0x80) as usize;
        match cfg & 0x03 {
            // Mode 0: 13 位计数
            0 => {
                let tl = self.sfr[tl_idx];
                let th = self.sfr[th_idx];
                let cur = ((th as u16) << 5) | ((tl & 0x1F) as u16);
                let next = cur + 1;
                if next >= 8192 {
                    self.sfr[tcon_idx] |= tf_mask;
                }
                let n = next % 8192;
                self.sfr[tl_idx] = (tl & 0xE0) | (n & 0x1F) as u8;
                self.sfr[th_idx] = (n >> 5) as u8;
            }
            // Mode 1: 16 位计数
            1 => {
                let tl = self.sfr[tl_idx];
                let th = self.sfr[th_idx];
                let next = (((th as u16) << 8) | (tl as u16)).wrapping_add(1);
                if next == 0 {
                    self.sfr[tcon_idx] |= tf_mask;
                }
                self.sfr[tl_idx] = (next & 0xFF) as u8;
                self.sfr[th_idx] = (next >> 8) as u8;
            }
            // Mode 2: 8 位自动重装
            2 => {
                let next = self.sfr[tl_idx].wrapping_add(1);
                if next == 0 {
                    self.sfr[tcon_idx] |= tf_mask;
                    self.sfr[tl_idx] = self.sfr[th_idx];
                } else {
                    self.sfr[tl_idx] = next;
                }
            }
            // Mode 3: 仅 T0 的 TL0 作为独立 8 位计数；T1 空闲
            _ if idx == 0 => {
                let next = self.sfr[tl_idx].wrapping_add(1);
                if next == 0 {
                    self.sfr[tcon_idx] |= tf_mask;
                }
                self.sfr[tl_idx] = next;
            }
            _ => {}
        }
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
        let was_set = (self.breakpoints[word] & bit) != 0;
        if enabled {
            if !was_set {
                self.breakpoints[word] |= bit;
                self.bp_count += 1;
            }
        } else if was_set {
            self.breakpoints[word] &= !bit;
            self.bp_count = self.bp_count.saturating_sub(1);
        }
    }

    #[inline(always)]
    pub fn has_breakpoint(&self, addr: u16) -> bool {
        let word = (addr >> 6) as usize;
        (self.breakpoints[word] & (1u64 << (addr & 63))) != 0
    }

    /// 注册/移除硬件数据观察点。8051 数据空间（IRAM/SFR 0x00..=0xFF）与 XRAM
    /// （0x0000..=0xFFFF）数值重叠，而 GDB RSP 的 `Z2/Z3/Z4` 不带空间标识：
    /// 地址 <0x100 同时登记到两个空间表（漏报比误报更糟），≥0x100 只有 XRAM 能命中。
    /// 指令取指与 MOVC 代码空间读取不触发观察点（与 ARM 内核取指豁免一致）。
    pub fn set_watchpoint(
        &mut self,
        addr: u32,
        len: u32,
        kind: WatchpointKind,
        enabled: bool,
    ) -> bool {
        let len = len.max(1);
        if addr < 0x100 {
            self.wp_data.set(addr, len, kind, enabled);
        }
        self.wp_xram.set(addr, len, kind, enabled);
        true
    }

    pub fn has_watchpoint_hit(&self) -> bool {
        self.wp_data.has_hit() || self.wp_xram.has_hit()
    }

    pub fn take_watchpoint_hit(&mut self) -> Option<WatchpointHit> {
        // 两表都清，避免同一访问同时命中后残留陈旧 hit
        let data = self.wp_data.take_hit();
        let xram = self.wp_xram.take_hit();
        data.or(xram)
    }

    /// 当前型号看门狗控制寄存器 SFR 地址（无 WDT 返回 None）
    #[inline(always)]
    pub fn wdt_sfr_addr(&self) -> Option<u8> {
        if !self.profile.features.mcs51_or_default().has_wdt {
            None
        } else if self.profile.features.mcs51_or_default().has_1t_timers {
            Some(WDT_CONTR_STC12)
        } else {
            Some(WDT_CONTR_STC89)
        }
    }

    /// 看门狗超时机器周期数 = max(1, 12 / cpm) * 32768 * 2^(PS + 1)
    #[inline(always)]
    pub fn wdt_period_cycles(&self) -> u64 {
        let Some(addr) = self.wdt_sfr_addr() else {
            return u64::MAX;
        };
        let ps = (self.sfr[(addr - 0x80) as usize] & 0x07) as u32;
        let div = (12u64 / (self.profile.clock_mode.cycles_per_machine() as u64)).max(1);
        div * 32768u64 * (1u64 << (ps + 1))
    }

    /// 看门狗当前是否处于计数状态（受 PCON.PD 与 IDLE_WDT 门控）
    #[inline(always)]
    pub fn wdt_is_ticking(&self) -> bool {
        let Some(addr) = self.wdt_sfr_addr() else {
            return false;
        };
        if !self.wdt_enabled {
            return false;
        }
        let pcon = self.sfr[(PCON - 0x80) as usize];
        if (pcon & PCON_PD) != 0 {
            return false;
        }
        if (pcon & PCON_IDL) != 0 {
            return (self.sfr[(addr - 0x80) as usize] & 0x08) != 0;
        }
        true
    }

    /// 看门狗溢出复位：保留外部输入激励并置位 WDT_FLAG (bit 7)
    pub(crate) fn wdt_reset_mcu(&mut self) {
        let ext_in = [
            self.ports[0].external_in,
            self.ports[1].external_in,
            self.ports[2].external_in,
            self.ports[3].external_in,
        ];
        let kp_mask = [
            self.ports[0].keypad_mask,
            self.ports[1].keypad_mask,
            self.ports[2].keypad_mask,
            self.ports[3].keypad_mask,
        ];
        self.reset();
        for i in 0..4 {
            self.ports[i].external_in = ext_in[i];
            self.ports[i].keypad_mask = kp_mask[i];
        }
        self.prev_p1_pins = self.ports[1].read_pin();
        self.prev_int_pins = self.ports[3].read_pin();
        if let Some(addr) = self.wdt_sfr_addr() {
            self.sfr[(addr - 0x80) as usize] |= 0x80;
        }
    }

    /// 执行单条指令并返回消耗的机器周期数
    #[inline(always)]
    pub fn step(&mut self) -> u8 {
        let pcon = self.sfr[(PCON - 0x80) as usize];
        let cycles = if (pcon & (PCON_IDL | PCON_PD)) != 0 {
            1
        } else {
            let opcode = self.fetch_u8();
            OPCODE_TABLE[opcode as usize](self)
        };
        self.total_cycles += cycles as u64;

        if (pcon & PCON_PD) != 0 {
            self.last_timer_sync = self.total_cycles;
        } else if self.total_cycles >= self.next_event_cycle {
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
            if self.has_watchpoint_hit() {
                let offset = (self.total_cycles - self.frame_start_cycle) as u32;
                self.events.push(offset, EventKind::BreakpointHit, 0, 0, 0);
                return RunStatus::BreakpointHit(self.pc as u32);
            }
            if self.bp_count > 0 && self.has_breakpoint(self.pc) {
                let offset = (self.total_cycles - self.frame_start_cycle) as u32;
                self.events.push(offset, EventKind::BreakpointHit, 0, 0, 0);
                return RunStatus::BreakpointHit(self.pc as u32);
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

        if !dbg.has_line_info() {
            self.step();
            if self.has_watchpoint_hit() {
                return RunStatus::BreakpointHit(self.pc as u32);
            }
            return if self.bp_count > 0 && self.has_breakpoint(self.pc) {
                RunStatus::BreakpointHit(self.pc as u32)
            } else {
                RunStatus::BudgetReached
            };
        }

        let start_loc = dbg.lookup_pc(self.pc as u32).cloned();
        let start_sp = self.sfr[(SP - 0x80) as usize];
        let mode = if start_loc.is_none() {
            SourceStepMode::Into
        } else {
            mode
        };

        for _ in 0..max_ins {
            self.step();

            if self.has_watchpoint_hit() {
                let offset = (self.total_cycles - self.frame_start_cycle) as u32;
                self.events.push(offset, EventKind::BreakpointHit, 0, 0, 0);
                return RunStatus::BreakpointHit(self.pc as u32);
            }

            if self.bp_count > 0 && self.has_breakpoint(self.pc) {
                let offset = (self.total_cycles - self.frame_start_cycle) as u32;
                self.events.push(offset, EventKind::BreakpointHit, 0, 0, 0);
                return RunStatus::BreakpointHit(self.pc as u32);
            }

            let cur_sp = self.sfr[(SP - 0x80) as usize];
            let cur_loc = dbg.lookup_pc(self.pc as u32);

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
        if self.total_cycles >= self.bus_deadline {
            self.bus_sync();
            self.recalc_next_event_cycle();
        }
    }

    /// 外部总线器件同步：推进器件时间→以主机驱动电平（latch & external_in）驱动器件状态机→
    /// 刷新各端口 `bus_in` 线与拉低掩码，引脚电平变化时推送 PinChange 事件并触发边沿检测。
    #[inline(never)]
    pub fn bus_sync(&mut self) {
        let Some(mut bus) = self.bus.take() else {
            return;
        };
        let cpm = self.profile.clock_mode.cycles_per_machine();
        bus.advance_to(self.total_cycles, cpm, self.clock_hz);
        let master = [
            self.ports[0].latch & self.ports[0].external_in,
            self.ports[1].latch & self.ports[1].external_in,
            self.ports[2].latch & self.ports[2].external_in,
            self.ports[3].latch & self.ports[3].external_in,
        ];
        let bus_in = bus.evaluate(&master);
        self.bus_deadline = bus.deadline_cycle(self.total_cycles, cpm, self.clock_hz);
        self.bus = Some(bus);
        if self.bus_deadline < self.next_event_cycle {
            self.next_event_cycle = self.bus_deadline;
        }
        for (idx, &new_in) in bus_in.iter().enumerate() {
            if self.ports[idx].bus_in == new_in {
                continue;
            }
            let old_pin = self.ports[idx].read_pin();
            self.ports[idx].bus_in = new_in;
            let new_pin = self.ports[idx].read_pin();
            if old_pin != new_pin {
                let offset = (self.total_cycles - self.frame_start_cycle) as u32;
                self.events.push(
                    offset,
                    EventKind::PinChange,
                    idx as u8,
                    idx as u16,
                    new_pin as u32,
                );
                if idx == 1 {
                    self.update_timer2_ext_pins();
                } else if idx == 3 {
                    self.update_ext_pulse_counters();
                    self.update_ext_interrupts();
                }
            }
        }
    }

    /// 设置晶振频率（Hz），影响总线器件微秒级时序与 RTC 走时
    pub fn set_clock_hz(&mut self, hz: u32) {
        if hz == 0 || hz == self.clock_hz {
            return;
        }
        // 先按旧频率结算已流逝时间
        self.bus_sync();
        self.clock_hz = hz;
        self.bus_sync();
        self.recalc_next_event_cycle();
    }

    /// 替换全部总线器件（空串 = 卸载）。见 `BusSystem::from_spec` 的行格式。
    pub fn set_bus_devices(&mut self, spec: &str) {
        let next = BusSystem::from_spec(spec).map(Box::new);
        self.install_bus(next);
    }

    /// 取出总线器件系统（用于 MCU 型号切换时迁移到新内核）
    pub fn take_bus(&mut self) -> Option<Box<BusSystem>> {
        self.bus_sync();
        let bus = self.bus.take();
        self.install_bus(None);
        bus
    }

    /// 安装总线器件系统：协议状态机复位，时间基准对齐当前 total_cycles
    pub fn install_bus(&mut self, bus: Option<Box<BusSystem>>) {
        self.bus = bus;
        self.bus_deadline = u64::MAX;
        self.bus_port_mask = 0;
        if let Some(b) = self.bus.as_mut() {
            b.on_mcu_reset();
            b.align_cycle(self.total_cycles);
            self.bus_port_mask = b.port_mask;
            self.bus_sync();
        } else {
            for idx in 0..4 {
                if self.ports[idx].bus_in != 0xFF {
                    let old_pin = self.ports[idx].read_pin();
                    self.ports[idx].bus_in = 0xFF;
                    let new_pin = self.ports[idx].read_pin();
                    if old_pin != new_pin {
                        let offset = (self.total_cycles - self.frame_start_cycle) as u32;
                        self.events.push(
                            offset,
                            EventKind::PinChange,
                            idx as u8,
                            idx as u16,
                            new_pin as u32,
                        );
                    }
                }
            }
        }
        self.recalc_next_event_cycle();
    }

    pub fn set_bus_device_param(&mut self, index: usize, key: &str, value: f64) {
        self.bus_sync();
        if let Some(bus) = self.bus.as_mut() {
            bus.set_param(index, key, value);
        }
        self.bus_sync();
    }

    pub fn bus_device_state(&mut self, index: usize) -> String {
        self.bus_sync();
        match self.bus.as_mut() {
            Some(bus) => bus.state(index),
            None => String::new(),
        }
    }

    /// 运行时动态挂载引脚级总线外设插件，返回器件索引
    pub fn attach_bus_peripheral(&mut self, dev: Box<dyn pulse_core::bus::BusPeripheral>) -> usize {
        self.bus_sync();
        let mut bus = self
            .bus
            .take()
            .unwrap_or_else(|| Box::new(BusSystem::new_empty()));
        bus.align_cycle(self.total_cycles);
        let idx = bus.push_device(pulse_core::bus::BusDevice::Custom(dev));
        self.bus_port_mask = bus.port_mask;
        self.bus = Some(bus);
        self.bus_sync();
        self.recalc_next_event_cycle();
        idx
    }

    /// 清除所有动态挂载的 `BusDevice::Custom` 外设插件（保留内置 DS18B20/AT24C02/DS1302）
    pub fn clear_plugins(&mut self) {
        self.bus_sync();
        if let Some(bus) = self.bus.as_mut() {
            bus.devices
                .retain(|d| !matches!(d, pulse_core::bus::BusDevice::Custom(_)));
            if bus.devices.is_empty() {
                self.install_bus(None);
                return;
            }
            bus.recompute_port_mask();
            self.bus_port_mask = bus.port_mask;
        }
        self.bus_sync();
        self.recalc_next_event_cycle();
    }

    /// 列出当前 8051 总线上的自定义外设插件
    pub fn loaded_plugins(&self) -> Vec<pulse_core::plugin::PluginSlotSummary> {
        let Some(bus) = self.bus.as_ref() else {
            return Vec::new();
        };
        bus.custom_plugin_summaries()
            .into_iter()
            .map(|(idx, kind)| pulse_core::plugin::PluginSlotSummary {
                id: kind,
                kind: "bus".into(),
                transport: "runtime".into(),
                detail: format!("slot={idx}"),
            })
            .collect()
    }

    /// 8052 Timer 2 外部引脚检测：P1.0 (T2) 下降沿计数与 P1.1 (T2EX) 下降沿捕获/重载。
    pub fn update_timer2_ext_pins(&mut self) {
        if !self.profile.features.mcs51_or_default().has_timer2 {
            return;
        }
        let p1 = self.ports[1].read_pin();
        let prev = self.prev_p1_pins;
        self.prev_p1_pins = p1;

        let t2con = self.sfr[(T2CON - 0x80) as usize];
        if (t2con & T2CON_TR2) == 0 {
            return;
        }

        let tl2_idx = (TL2 - 0x80) as usize;
        let th2_idx = (TH2 - 0x80) as usize;
        let rcap2l_idx = (RCAP2L - 0x80) as usize;
        let rcap2h_idx = (RCAP2H - 0x80) as usize;
        let t2con_idx = (T2CON - 0x80) as usize;

        // P1.0 (T2) 下降沿且 C/T2=1：外部脉冲计数
        if (prev & 0x01) != 0 && (p1 & 0x01) == 0 && (t2con & T2CON_T2C) != 0 {
            let cur = ((self.sfr[th2_idx] as u16) << 8) | (self.sfr[tl2_idx] as u16);
            let (next, overflow) = cur.overflowing_add(1);
            if overflow {
                if self.is_timer2_baud_gen() {
                    self.sfr[tl2_idx] = self.sfr[rcap2l_idx];
                    self.sfr[th2_idx] = self.sfr[rcap2h_idx];
                    self.uart_on_timer2_overflows(1);
                } else if (t2con & T2CON_CPRL) != 0 {
                    self.sfr[tl2_idx] = 0;
                    self.sfr[th2_idx] = 0;
                    self.sfr[t2con_idx] |= T2CON_TF2;
                } else {
                    self.sfr[tl2_idx] = self.sfr[rcap2l_idx];
                    self.sfr[th2_idx] = self.sfr[rcap2h_idx];
                    self.sfr[t2con_idx] |= T2CON_TF2;
                }
            } else {
                self.sfr[tl2_idx] = (next & 0xFF) as u8;
                self.sfr[th2_idx] = (next >> 8) as u8;
            }
        }

        // P1.1 (T2EX) 下降沿且 EXEN2=1（非波特率发生器）：置 EXF2 并执行捕获或重载
        if (prev & 0x02) != 0
            && (p1 & 0x02) == 0
            && (t2con & T2CON_EXEN2) != 0
            && !self.is_timer2_baud_gen()
        {
            self.sfr[t2con_idx] |= T2CON_EXF2;
            if (t2con & T2CON_CPRL) != 0 {
                self.sfr[rcap2l_idx] = self.sfr[tl2_idx];
                self.sfr[rcap2h_idx] = self.sfr[th2_idx];
            } else {
                self.sfr[tl2_idx] = self.sfr[rcap2l_idx];
                self.sfr[th2_idx] = self.sfr[rcap2h_idx];
            }
        }
    }

    /// 通用单引脚电平输入（pin_id 0..32 -> port=pin_id/8, bit=pin_id%8）
    pub fn set_pin_input(&mut self, pin_id: u16, level: PinLevel) {
        let port = (pin_id / 8) as u8;
        let bit = (pin_id % 8) as u8;
        if port > 3 {
            return;
        }
        let cur = self.ports[port as usize].external_in;
        let mask = 1u8 << bit;
        let next = match level {
            PinLevel::Low => cur & !mask,
            PinLevel::High | PinLevel::Floating => cur | mask,
            PinLevel::Analog(mv) => {
                if mv < 1650 {
                    cur & !mask
                } else {
                    cur | mask
                }
            }
        };
        self.set_port_external_in(port, next);
    }

    /// 设置外部引脚输入电平（取代 WASM/Tauri 直接改 `ports[idx].external_in`）。
    /// 当 `read_pin()` 结果因外部输入变化时，同步推送 `PinChange` 事件并刷新 `next_event_cycle`。
    pub fn set_port_external_in(&mut self, port: u8, value: u8) {
        if port > 3 {
            return;
        }
        let idx = port as usize;
        if port == 1 || port == 3 {
            // P1 含 T2/T2EX、P3 含 INT0/INT1/T0/T1/串行引脚，必须先同步定时器再改写外部输入
            self.sync_timers();
        }
        let old_pin = self.ports[idx].read_pin();
        self.ports[idx].external_in = value;
        if self.bus_port_mask & (1 << idx) != 0 {
            self.bus_sync();
        }
        let new_pin = self.ports[idx].read_pin();
        if old_pin != new_pin {
            let offset = (self.total_cycles - self.frame_start_cycle) as u32;
            self.events.push(
                offset,
                EventKind::PinChange,
                idx as u8,
                idx as u16,
                new_pin as u32,
            );
        }
        if port == 1 {
            self.update_timer2_ext_pins();
            self.recalc_next_event_cycle();
        } else if port == 3 {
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
        if port > 3 {
            return;
        }
        let idx = port as usize;
        if port == 1 || port == 3 {
            self.sync_timers();
        }
        let old_pin = self.ports[idx].read_pin();
        self.ports[idx].set_keypad_mask(mask);
        let new_pin = self.ports[idx].read_pin();
        if old_pin != new_pin {
            let offset = (self.total_cycles - self.frame_start_cycle) as u32;
            self.events.push(
                offset,
                EventKind::PinChange,
                idx as u8,
                idx as u16,
                new_pin as u32,
            );
        }
        if port == 1 {
            self.update_timer2_ext_pins();
            self.recalc_next_event_cycle();
        } else if port == 3 {
            // 顺序关键：update_ext_pulse_counters 先（检测 T0/T1 脉冲边沿，不提交 prev_int_pins），
            // update_ext_interrupts 后（检测 INT 边沿，末尾统一提交 prev_int_pins = 新电平）。
            self.update_ext_pulse_counters();
            self.update_ext_interrupts();
            self.recalc_next_event_cycle();
        }
    }
}

impl Default for Mcu {
    fn default() -> Self {
        Self::new()
    }
}
