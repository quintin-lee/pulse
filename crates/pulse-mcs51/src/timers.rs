use crate::cpu::Mcu;
use crate::memory::{
    AUXR, PCON, PCON_PD, RCAP2H, RCAP2L, T2CON, TCON, TH0, TH1, TH2, TL0, TL1, TL2, TMOD,
};

// TCON 位掩码
pub const TCON_TF1: u8 = 0x80;
pub const TCON_TR1: u8 = 0x40;
pub const TCON_TF0: u8 = 0x20;
pub const TCON_TR0: u8 = 0x10;
pub const TCON_IE1: u8 = 0x08; // INT1 外部中断请求标志
pub const TCON_IT1: u8 = 0x04; // INT1 触发模式：1=下降沿，0=低电平
pub const TCON_IE0: u8 = 0x02; // INT0 外部中断请求标志
pub const TCON_IT0: u8 = 0x01; // INT0 触发模式：1=下降沿，0=低电平

// T2CON 位掩码（标准 8052 Timer 2 控制寄存器，地址 0xC8）
// 位布局：TF2(0x80) | EXF2(0x40) | RCLK(0x20) | TCLK(0x10) | EXEN2(0x08) | TR2(0x04) | C/T2(0x02) | CP/RL2(0x01)
pub const T2CON_TF2: u8 = 0x80; // bit 7: Timer 2 溢出标志（软件清零；波特率发生器模式下不置位）
pub const T2CON_EXF2: u8 = 0x40; // bit 6: T2EX 外部捕获/重载标志
pub const T2CON_RCLK: u8 = 0x20; // bit 5: RCLK=1 时 Timer 2 作为 UART RX 波特率发生器
pub const T2CON_TCLK: u8 = 0x10; // bit 4: TCLK=1 时 Timer 2 作为 UART TX 波特率发生器
pub const T2CON_EXEN2: u8 = 0x08; // bit 3: 允许 T2EX 下降沿捕获/重载
pub const T2CON_TR2: u8 = 0x04; // bit 2: Timer 2 启动/停止
pub const T2CON_T2C: u8 = 0x02; // bit 1 (C/T2): 1=外部计数，0=内部时钟
pub const T2CON_CPRL: u8 = 0x01; // bit 0 (CP/RL2): 1=捕获模式，0=16 位自动重装

impl Mcu {
    /// 判断定时器 0 或 1 当前是否处于内部时钟计数状态
    #[inline(always)]
    pub(crate) fn is_timer_running(&self, idx: usize) -> bool {
        match idx {
            0 => self.is_t01_running(0),
            1 => self.is_t01_running(1),
            _ => self.is_timer2_running(),
        }
    }

    #[inline(always)]
    fn is_t01_running(&self, idx: usize) -> bool {
        let tcon = self.sfr[(TCON - 0x80) as usize];
        let tmod = self.sfr[(TMOD - 0x80) as usize];
        let (tr_mask, shift, int_pin_bit) = if idx == 0 {
            (TCON_TR0, 0, 2) // P3.2 = INT0
        } else {
            (TCON_TR1, 4, 3) // P3.3 = INT1
        };

        if (tcon & tr_mask) == 0 {
            return false;
        }
        let cfg = (tmod >> shift) & 0x0F;
        let is_counter = (cfg & 0x04) != 0; // C/T = 1 为外部脉冲计数，不由机器周期驱动
        if is_counter {
            return false;
        }
        let gate = (cfg & 0x08) != 0;
        !(gate && ((self.ports[3].read_pin() & (1 << int_pin_bit)) == 0))
    }

    /// Timer 2（8052）是否由内部机器时钟驱动计数（TR2=1 且 T2C=0）
    #[inline(always)]
    pub(crate) fn is_timer2_running(&self) -> bool {
        if !self.profile.features.mcs51_or_default().has_timer2 {
            return false;
        }
        let t2con = self.sfr[(T2CON - 0x80) as usize];
        if (t2con & T2CON_TR2) == 0 {
            return false;
        }
        // T2C=1 为外部脉冲计数（P1.0 T2），不由机器周期驱动
        (t2con & T2CON_T2C) == 0
    }

    /// Timer 2 当前是否作为 UART 波特率发生器（TCLK=1 或 RCLK=1）
    #[inline(always)]
    pub fn is_timer2_baud_gen(&self) -> bool {
        if !self.profile.features.mcs51_or_default().has_timer2 {
            return false;
        }
        let t2con = self.sfr[(T2CON - 0x80) as usize];
        (t2con & (T2CON_TCLK | T2CON_RCLK)) != 0
    }

    #[inline(always)]
    pub fn is_timer2_tx_baud(&self) -> bool {
        self.profile.features.mcs51_or_default().has_timer2
            && (self.sfr[(T2CON - 0x80) as usize] & T2CON_TCLK) != 0
    }

    #[inline(always)]
    pub fn is_timer2_rx_baud(&self) -> bool {
        self.profile.features.mcs51_or_default().has_timer2
            && (self.sfr[(T2CON - 0x80) as usize] & T2CON_RCLK) != 0
    }

    /// STC12 等 1T MCU 的定时器 0 时钟分频：AUXR.7 (T0x12)=0 时按传统 12T 计，=1 时 1T 计
    #[inline(always)]
    pub(crate) fn timer0_divider(&self) -> u64 {
        if self.profile.features.mcs51_or_default().has_1t_timers
            && (self.sfr[(AUXR - 0x80) as usize] & 0x80) == 0
        {
            12
        } else {
            1
        }
    }

    /// STC12 等 1T MCU 的定时器 1 时钟分频：AUXR.6 (T1x12)=0 时按传统 12T 计，=1 时 1T 计
    #[inline(always)]
    pub(crate) fn timer1_divider(&self) -> u64 {
        if self.profile.features.mcs51_or_default().has_1t_timers
            && (self.sfr[(AUXR - 0x80) as usize] & 0x40) == 0
        {
            12
        } else {
            1
        }
    }

    /// 惰性结算：将 Timer 0/1/2 从 last_timer_sync 推进到当前 total_cycles，并更新 next_event_cycle
    pub fn sync_timers(&mut self) {
        let delta = self.total_cycles.saturating_sub(self.last_timer_sync);
        if delta > 0 {
            if (self.sfr[(PCON - 0x80) as usize] & PCON_PD) != 0 {
                self.last_timer_sync = self.total_cycles;
                self.recalc_next_event_cycle();
                return;
            }
            let tmod = self.sfr[(TMOD - 0x80) as usize];
            let t0_mode3 = (tmod & 0x03) == 3; // Timer 0 处于 Mode 3（TH0 由 TR1 驱动）
            let tcon = self.sfr[(TCON - 0x80) as usize];

            let t0_active = self.is_timer_running(0) || (t0_mode3 && (tcon & TCON_TR1) != 0);
            let t0_ticks = if !t0_active {
                0
            } else if self.timer0_divider() == 12 {
                let sum = delta + self.t0_sub as u64;
                self.t0_sub = (sum % 12) as u8;
                sum / 12
            } else {
                self.t0_sub = 0;
                delta
            };

            if t0_ticks > 0 {
                if self.is_timer_running(0) {
                    // Timer 0 推进（Mode 3 下 TL0 独立计数，TR0 驱动）
                    self.advance_timer(0, t0_ticks);
                }
                // Mode 3 下 TH0 借用 TR1/TF1：若 T0 处于 Mode 3 且 TR1=1，则推进 TH0
                if t0_mode3 && (tcon & TCON_TR1) != 0 {
                    self.advance_th0_mode3(t0_ticks);
                }
            }

            let t1_active = !t0_mode3 && self.is_timer_running(1);
            let t1_ticks = if !t1_active {
                0
            } else if self.timer1_divider() == 12 {
                let sum = delta + self.t1_sub as u64;
                self.t1_sub = (sum % 12) as u8;
                sum / 12
            } else {
                self.t1_sub = 0;
                delta
            };

            // 经典路径：Timer 1 非 Mode 3 时由 is_timer_running(1) 控制
            // Mode 3 时 TH0 已在上支推进；TL1/TH1 作为 Timer 1 不计数（硬件空闲）
            if t1_ticks > 0 {
                let t1_ovf = self.advance_timer(1, t1_ticks);
                if t1_ovf > 0 {
                    self.uart_on_timer1_overflows(t1_ovf);
                }
            }
            if self.is_timer2_running() {
                let t2_ovf = self.advance_timer2(delta);
                if t2_ovf > 0 && self.is_timer2_baud_gen() {
                    self.uart_on_timer2_overflows(t2_ovf);
                }
            }
            self.last_timer_sync = self.total_cycles;
            // 固定周期 UART 模式（Mode 0/2）：扣减剩余机器周期数，到达 0 后完成字节
            self.uart_advance_fixed_mode(delta);
            if self.wdt_is_ticking() {
                self.wdt_counter = self.wdt_counter.saturating_add(delta);
                if self.wdt_counter >= self.wdt_period_cycles() {
                    self.wdt_reset_mcu();
                    return;
                }
            }
        }
        // Mode 0/2 固定周期结算：不依赖定时器，当到达调度点时完成字节
        self.uart_complete_fixed_mode_byte();
        self.recalc_next_event_cycle();
    }

    /// Mode 3 专属：推进 TH0（借用 TR1，置 TF1）
    fn advance_th0_mode3(&mut self, delta: u64) {
        let th_idx = (TH0 - 0x80) as usize;
        let th = self.sfr[th_idx];
        let first_ovf = 256 - (th as u64);
        if delta >= first_ovf {
            let _ = 1 + (delta - first_ovf) / 256; // 溢出次数（Mode 3 下通常 <2）
            self.sfr[(TCON - 0x80) as usize] |= TCON_TF1;
        }
        self.sfr[th_idx] = th.wrapping_add(delta as u8);
    }
    /// 推进定时器并返回产生的溢出次数（Mode 2 下可为 >1）
    fn advance_timer(&mut self, idx: usize, delta: u64) -> u64 {
        let tmod = self.sfr[(TMOD - 0x80) as usize];
        let mode = if idx == 0 {
            tmod & 0x03
        } else {
            (tmod >> 4) & 0x03
        };
        let (tl_idx, th_idx, tf_mask) = if idx == 0 {
            ((TL0 - 0x80) as usize, (TH0 - 0x80) as usize, TCON_TF0)
        } else {
            ((TL1 - 0x80) as usize, (TH1 - 0x80) as usize, TCON_TF1)
        };

        let mut tl = self.sfr[tl_idx];
        let mut th = self.sfr[th_idx];
        let mut ovf_count: u64 = 0;

        match mode {
            // Mode 0: 13 位定时器（TH 为高 8 位，TL 低 5 位为低 5 位）
            0 => {
                let limit: u64 = 8192;
                let cur = ((th as u64) << 5) | ((tl & 0x1F) as u64);
                let total = cur + delta;
                ovf_count = total / limit;
                if ovf_count > 0 {
                    self.sfr[(TCON - 0x80) as usize] |= tf_mask;
                }
                let next = total % limit;
                th = (next >> 5) as u8;
                tl = (tl & 0xE0) | ((next & 0x1F) as u8);
            }
            // Mode 1: 16 位定时器
            1 => {
                let limit: u64 = 65536;
                let cur = ((th as u64) << 8) | (tl as u64);
                let total = cur + delta;
                ovf_count = total / limit;
                if ovf_count > 0 {
                    self.sfr[(TCON - 0x80) as usize] |= tf_mask;
                }
                let next = total % limit;
                th = (next >> 8) as u8;
                tl = (next & 0xFF) as u8;
            }
            // Mode 2: 8 位自动重装（TL 溢出后由 TH 重装）
            2 => {
                let first_ovf = 256 - (tl as u64);
                if delta < first_ovf {
                    tl = (tl as u64 + delta) as u8;
                } else {
                    ovf_count = 1 + (delta - first_ovf) / (256 - (th as u64));
                    let period = 256 - (th as u64); // 恒在 1..=256 之间
                    self.sfr[(TCON - 0x80) as usize] |= tf_mask;
                    tl = (th as u64 + ((delta - first_ovf) % period)) as u8;
                }
            }
            // Mode 3（双 8 位拆分）：TL0 使用 TR0/TF0，TH0 借用 TR1/TF1（advance_th0_mode3 处理）
            // Timer 1 的 Mode 3 不做任何推进（硬件上 TL1/TH1 空闲）
            3 if idx == 0 => {
                // TL0：8 位非重装计数器，TR0=1 时计数（TR0 在 is_t01_running 已校验）
                let first_ovf = 256 - (tl as u64);
                let tl_ovf = if delta >= first_ovf {
                    1 + (delta - first_ovf) / 256
                } else {
                    0
                };
                if tl_ovf > 0 {
                    self.sfr[(TCON - 0x80) as usize] |= TCON_TF0;
                }
                tl = tl.wrapping_add(delta as u8);
                ovf_count = tl_ovf;
                // TH0 由 advance_th0_mode3 在 sync_timers 中单独推进
            }
            // 其他（TMOD 高位非法值）：不推进
            _ => {}
        }

        self.sfr[tl_idx] = tl;
        self.sfr[th_idx] = th;
        ovf_count
    }

    /// 推进 8052 Timer 2 并返回产生的溢出次数（16 位自动重装模式下可为 >1）。
    ///
    /// - 16 位自动重装模式（CP/RL=0，波特率发生器）：RCAP2H:RCAP2L 作为重装值，
    ///   溢出后 TL2:TH2 ← RCAP2H:RCAP2L，周期为 65536 - RCAP2。
    /// - 16 位捕获/计数模式（CP/RL=1，定时）：连续 16 位向上计数，计满 0xFFFF 后溢出回绕 0x0000 并置 TF2。
    fn advance_timer2(&mut self, delta: u64) -> u64 {
        let t2con = self.sfr[(T2CON - 0x80) as usize];
        let tl2_idx = (TL2 - 0x80) as usize;
        let th2_idx = (TH2 - 0x80) as usize;
        let rcap2l_idx = (RCAP2L - 0x80) as usize;
        let rcap2h_idx = (RCAP2H - 0x80) as usize;

        let mut tl2 = self.sfr[tl2_idx];
        let mut th2 = self.sfr[th2_idx];
        let rcap2l = self.sfr[rcap2l_idx];
        let rcap2h = self.sfr[rcap2h_idx];
        let mut ovf_count: u64 = 0;

        let cur = ((th2 as u64) << 8) | (tl2 as u64);
        let rcap2 = ((rcap2h as u64) << 8) | (rcap2l as u64);

        if self.is_timer2_baud_gen() {
            // 8052 波特率发生器模式（RCLK=1 或 TCLK=1）：忽略 CP/RL2，
            // 按 fosc/2 计数（12T 每机器周期计 6 次；1T 每 2 机器周期计 1 次），溢出自动重载 RCAP2 且不置位 TF2
            let ticks = if self.profile.features.mcs51_or_default().has_1t_timers {
                let sum = delta + self.t2_sub as u64;
                self.t2_sub = (sum % 2) as u8;
                sum / 2
            } else {
                let t2_ticks_per_mc =
                    (self.profile.clock_mode.cycles_per_machine() as u64 / 2).max(1);
                delta.saturating_mul(t2_ticks_per_mc)
            };
            if ticks == 0 {
                return 0;
            }
            let first_ovf = 65536 - cur;
            if ticks < first_ovf {
                let total = cur + ticks;
                tl2 = (total & 0xFF) as u8;
                th2 = ((total >> 8) & 0xFF) as u8;
            } else {
                let period = 65536 - rcap2;
                ovf_count = 1 + (ticks - first_ovf) / period;
                let rem = ((ticks - first_ovf) % period) + rcap2;
                tl2 = (rem & 0xFF) as u8;
                th2 = ((rem >> 8) & 0xFF) as u8;
            }
        } else {
            let ticks = if self.profile.features.mcs51_or_default().has_1t_timers {
                let sum = delta + self.t2_sub as u64;
                self.t2_sub = (sum % 12) as u8;
                sum / 12
            } else {
                delta
            };
            if ticks == 0 {
                return 0;
            }
            if t2con & T2CON_CPRL != 0 {
                // 16 位捕获/计数模式（CP/RL2=1）：连续 16 位向上计数，溢出回绕 0x0000 并置 TF2
                let total = cur + ticks;
                ovf_count = total / 65536;
                if ovf_count > 0 {
                    self.sfr[(T2CON - 0x80) as usize] |= T2CON_TF2;
                }
                let next = total % 65536;
                tl2 = (next & 0xFF) as u8;
                th2 = ((next >> 8) & 0xFF) as u8;
            } else {
                // 16 位自动重装定时模式（CP/RL2=0 且非波特率发生器）：
                let first_ovf = 65536 - cur;
                if ticks < first_ovf {
                    let total = cur + ticks;
                    tl2 = (total & 0xFF) as u8;
                    th2 = ((total >> 8) & 0xFF) as u8;
                } else {
                    let period = 65536 - rcap2;
                    ovf_count = 1 + (ticks - first_ovf) / period;
                    self.sfr[(T2CON - 0x80) as usize] |= T2CON_TF2;
                    let rem = ((ticks - first_ovf) % period) + rcap2;
                    tl2 = (rem & 0xFF) as u8;
                    th2 = ((rem >> 8) & 0xFF) as u8;
                }
            }
        }

        self.sfr[tl2_idx] = tl2;
        self.sfr[th2_idx] = th2;
        ovf_count
    }

    /// 计算最近一次定时器溢出发生的绝对周期数
    pub fn recalc_next_event_cycle(&mut self) {
        if (self.sfr[(PCON - 0x80) as usize] & PCON_PD) != 0 {
            self.next_event_cycle = u64::MAX;
            return;
        }
        let ie = self.sfr[(crate::memory::IE - 0x80) as usize];
        let tmod = self.sfr[(TMOD - 0x80) as usize];
        let t0_mode3 = (tmod & 0x03) == 3;
        let tcon = self.sfr[(TCON - 0x80) as usize];
        let mut min_rem = u64::MAX;

        if let Some(rem) = self.cycles_until_overflow(0) {
            min_rem = min_rem.min(rem);
        }
        if t0_mode3 && (tcon & TCON_TR1) != 0 {
            let th0 = self.sfr[(TH0 - 0x80) as usize] as u64;
            let ticks = 256 - th0;
            let rem = if self.timer0_divider() == 12 {
                (ticks * 12).saturating_sub(self.t0_sub as u64).max(1)
            } else {
                ticks
            };
            min_rem = min_rem.min(rem);
        }
        // 关键优化：Timer 1 仅在开启中断（ET1=IE bit 3=0x08）时按每次溢出唤醒；
        // 作为波特率发生器（ET1=0）时，由下方 cycles_until_uart_event 接管唤醒！
        if !t0_mode3 && (ie & 0x08) != 0 {
            if let Some(rem) = self.cycles_until_overflow(1) {
                min_rem = min_rem.min(rem);
            }
        }
        // Timer 2 仅在开启中断（ET2=IE bit 5=0x20）且非波特率发生器时按每次溢出唤醒；
        // 作为波特率发生器（TCLK|RCLK=1）时不置 TF2，由 cycles_until_uart_event 接管！
        if self.profile.features.mcs51_or_default().has_timer2
            && (ie & 0x20) != 0
            && !self.is_timer2_baud_gen()
        {
            if let Some(rem) = self.cycles_until_overflow(2) {
                min_rem = min_rem.min(rem);
            }
        }
        if let Some(rem) = self.cycles_until_uart_event() {
            min_rem = min_rem.min(rem);
        }
        if self.wdt_is_ticking() {
            let rem = self
                .wdt_period_cycles()
                .saturating_sub(self.wdt_counter)
                .max(1);
            min_rem = min_rem.min(rem);
        }

        let timer_next = if min_rem == u64::MAX {
            u64::MAX
        } else {
            self.total_cycles.saturating_add(min_rem)
        };
        // 外部总线器件的自发电平变化截止点（如 DS18B20 存在脉冲），未挂载时为 u64::MAX
        self.next_event_cycle = timer_next.min(self.bus_deadline);
    }

    fn cycles_until_overflow(&self, idx: usize) -> Option<u64> {
        if !self.is_timer_running(idx) {
            return None;
        }
        match idx {
            0 | 1 => {
                let tmod = self.sfr[(TMOD - 0x80) as usize];
                let mode = if idx == 0 {
                    tmod & 0x03
                } else {
                    (tmod >> 4) & 0x03
                };
                let (tl, th) = if idx == 0 {
                    (
                        self.sfr[(TL0 - 0x80) as usize],
                        self.sfr[(TH0 - 0x80) as usize],
                    )
                } else {
                    (
                        self.sfr[(TL1 - 0x80) as usize],
                        self.sfr[(TH1 - 0x80) as usize],
                    )
                };

                let ticks = match mode {
                    0 => Some(8192 - (((th as u64) << 5) | ((tl & 0x1F) as u64))),
                    1 => Some(65536 - (((th as u64) << 8) | (tl as u64))),
                    2 => Some(256 - (tl as u64)),
                    3 if idx == 0 => Some(256 - (tl as u64)),
                    _ => None,
                }?;
                let (div, sub) = if idx == 0 {
                    (self.timer0_divider(), self.t0_sub)
                } else {
                    (self.timer1_divider(), self.t1_sub)
                };
                if div == 12 {
                    Some((ticks * 12).saturating_sub(sub as u64).max(1))
                } else {
                    Some(ticks)
                }
            }
            _ => {
                if !self.profile.features.mcs51_or_default().has_timer2 {
                    return None;
                }
                // Timer 2：首次溢出周期 = 65536 - (TH2:TL2)
                let tl2 = self.sfr[(TL2 - 0x80) as usize];
                let th2 = self.sfr[(TH2 - 0x80) as usize];
                let cur = ((th2 as u64) << 8) | (tl2 as u64);
                let ticks = 65536 - cur;
                if self.profile.features.mcs51_or_default().has_1t_timers {
                    Some((ticks * 12).saturating_sub(self.t2_sub as u64).max(1))
                } else {
                    Some(ticks)
                }
            }
        }
    }
}
