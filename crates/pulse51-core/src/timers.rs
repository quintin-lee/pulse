use crate::cpu::Mcu;
use crate::memory::{TCON, TH0, TH1, TL0, TL1, TMOD};

// TCON 位掩码
pub const TCON_TF1: u8 = 0x80;
pub const TCON_TR1: u8 = 0x40;
pub const TCON_TF0: u8 = 0x20;
pub const TCON_TR0: u8 = 0x10;
pub const TCON_IE1: u8 = 0x08; // INT1 外部中断请求标志
pub const TCON_IT1: u8 = 0x04; // INT1 触发模式：1=下降沿，0=低电平
pub const TCON_IE0: u8 = 0x02; // INT0 外部中断请求标志
pub const TCON_IT0: u8 = 0x01; // INT0 触发模式：1=下降沿，0=低电平

impl Mcu {
    /// 判断定时器 0 或 1 当前是否处于内部时钟计数状态
    #[inline(always)]
    pub(crate) fn is_timer_running(&self, idx: usize) -> bool {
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
        if gate && ((self.ports[3].read_pin() & (1 << int_pin_bit)) == 0) {
            return false;
        }
        true
    }

    /// 惰性结算：将 Timer 0/1 从 last_timer_sync 推进到当前 total_cycles，并更新 next_event_cycle
    pub fn sync_timers(&mut self) {
        let delta = self.total_cycles.saturating_sub(self.last_timer_sync);
        if delta > 0 {
            if self.is_timer_running(0) {
                self.advance_timer(0, delta);
            }
            if self.is_timer_running(1) {
                let t1_ovf = self.advance_timer(1, delta);
                if t1_ovf > 0 {
                    self.uart_on_timer1_overflows(t1_ovf);
                }
            }
            self.last_timer_sync = self.total_cycles;
        }
        self.recalc_next_event_cycle();
    }

    /// 推进定时器并返回产生的溢出次数（Mode 2 下可为 >1）
    fn advance_timer(&mut self, idx: usize, delta: u64) -> u64 {
        let tmod = self.sfr[(TMOD - 0x80) as usize];
        let mode = if idx == 0 { tmod & 0x03 } else { (tmod >> 4) & 0x03 };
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
            // Mode 3（双 8 位拆分模式）预留
            _ => {}
        }

        self.sfr[tl_idx] = tl;
        self.sfr[th_idx] = th;
        ovf_count
    }

    /// 计算最近一次定时器溢出发生的绝对周期数
    pub fn recalc_next_event_cycle(&mut self) {
        let ie = self.sfr[(crate::memory::IE - 0x80) as usize];
        let mut min_rem = u64::MAX;

        if let Some(rem) = self.cycles_until_overflow(0) {
            min_rem = min_rem.min(rem);
        }
        // 关键优化：Timer 1 仅在开启中断（ET1=IE bit 5=0x20）时按每次溢出唤醒；
        // 作为波特率发生器（ET1=0）时，由下方 cycles_until_uart_event 接管唤醒！
        if (ie & 0x20) != 0 {
            if let Some(rem) = self.cycles_until_overflow(1) {
                min_rem = min_rem.min(rem);
            }
        }
        if let Some(rem) = self.cycles_until_uart_event() {
            min_rem = min_rem.min(rem);
        }

        self.next_event_cycle = if min_rem == u64::MAX {
            u64::MAX
        } else {
            self.total_cycles.saturating_add(min_rem)
        };
    }

    fn cycles_until_overflow(&self, idx: usize) -> Option<u64> {
        if !self.is_timer_running(idx) {
            return None;
        }
        let tmod = self.sfr[(TMOD - 0x80) as usize];
        let mode = if idx == 0 { tmod & 0x03 } else { (tmod >> 4) & 0x03 };
        let (tl, th) = if idx == 0 {
            (self.sfr[(TL0 - 0x80) as usize], self.sfr[(TH0 - 0x80) as usize])
        } else {
            (self.sfr[(TL1 - 0x80) as usize], self.sfr[(TH1 - 0x80) as usize])
        };

        match mode {
            0 => Some(8192 - (((th as u64) << 5) | ((tl & 0x1F) as u64))),
            1 => Some(65536 - (((th as u64) << 8) | (tl as u64))),
            2 => Some(256 - (tl as u64)),
            _ => None,
        }
    }
}
