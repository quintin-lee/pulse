use super::Stm32Variant;

/// 独立看门狗 IWDG (0x4000_3000..=0x4000_300F)
#[derive(Debug, Clone)]
pub struct Iwdg {
    pub clock_hz: u32,
    pub pr: u32,
    pub rlr: u32,
    pub unlocked: bool,
    pub started: bool,
    pub deadline: u64,
    pub reset_requested: bool,
}

impl Iwdg {
    pub fn new(clock_hz: u32) -> Self {
        Self {
            clock_hz: clock_hz.max(1),
            pr: 0,
            rlr: 0x0FFF,
            unlocked: false,
            started: false,
            deadline: u64::MAX,
            reset_requested: false,
        }
    }

    pub fn reset(&mut self, clock_hz: u32) {
        *self = Self::new(clock_hz);
    }

    pub fn set_clock_hz(&mut self, clock_hz: u32) {
        if clock_hz > 0 {
            self.clock_hz = clock_hz;
        }
    }

    pub fn timeout_cycles(&self) -> u64 {
        let cycles_per_lsi = (self.clock_hz as u64 / 40_000).max(1);
        let div = 4u64 << (self.pr & 0x07).min(6);
        ((self.rlr & 0x0FFF) as u64 + 1)
            .saturating_mul(div)
            .saturating_mul(cycles_per_lsi)
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x04 => self.pr,
            0x08 => self.rlr,
            0x0C => 0, // SR: PVU/RVU always ready
            _ => 0,
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32, now: u64) {
        match off {
            0x00 => match val & 0xFFFF {
                0x5555 => self.unlocked = true,
                0xAAAA => {
                    self.unlocked = false;
                    if self.started {
                        self.deadline = now.saturating_add(self.timeout_cycles());
                    }
                }
                0xCCCC => {
                    self.unlocked = false;
                    self.started = true;
                    self.deadline = now.saturating_add(self.timeout_cycles());
                }
                _ => self.unlocked = false,
            },
            0x04 if self.unlocked => self.pr = val & 0x07,
            0x08 if self.unlocked => self.rlr = val & 0x0FFF,
            _ => {}
        }
    }

    pub fn sync(&mut self, now: u64) -> bool {
        if self.started && now >= self.deadline {
            self.reset_requested = true;
            self.deadline = u64::MAX;
            true
        } else {
            false
        }
    }

    pub fn next_deadline(&self, _now: u64) -> u64 {
        if self.started {
            self.deadline
        } else {
            u64::MAX
        }
    }

    pub fn take_reset_requested(&mut self) -> bool {
        let req = self.reset_requested;
        self.reset_requested = false;
        req
    }
}

/// 简化 STM32 RTC（基址 `0x4000_2800`）
///
/// - **F1**：32 位秒计数器 `CNTH`/`CNTL`（偏移 `0x18`/`0x1C`）与 `CRL`（`0x04`，RTOFF=1, RSF=1）
/// - **F4**：BCD 时间/日期寄存器 `TR`（`0x00`）、`DR`（`0x04`）、`CR`（`0x08`）、`ISR`（`0x0C`）
#[derive(Debug, Clone)]
pub struct Stm32Rtc {
    variant: Stm32Variant,
    clock_hz: u32,
    base_seconds: u32,
    base_cycle: u64,
    pub f1_crh: u32,
    pub f1_crl: u32,
    pub f1_prl: u32,
    pub f1_alr: u32,
    pub f4_dr: u32,
    pub f4_cr: u32,
    pub f4_isr: u32,
}

impl Stm32Rtc {
    pub fn new(variant: Stm32Variant, clock_hz: u32) -> Self {
        Self {
            variant,
            clock_hz: clock_hz.max(1),
            base_seconds: 0,
            base_cycle: 0,
            f1_crh: 0,
            f1_crl: 0x0028, // RTOFF | RSF
            f1_prl: 0x7FFF,
            f1_alr: 0xFFFF_FFFF,
            f4_dr: 0x0026_1220, // 2026-12-20
            f4_cr: 0,
            f4_isr: 0x0000_0027, // RSF | INITS | ALRAWF | ALRBWF | WUTWF
        }
    }

    pub fn reset(&mut self, clock_hz: u32) {
        self.clock_hz = clock_hz.max(1);
        self.base_seconds = 0;
        self.base_cycle = 0;
        self.f1_crh = 0;
        self.f1_crl = 0x0028;
        self.f1_prl = 0x7FFF;
        self.f1_alr = 0xFFFF_FFFF;
        self.f4_cr = 0;
    }

    #[inline]
    pub fn current_seconds(&self, now: u64) -> u32 {
        let elapsed = now.saturating_sub(self.base_cycle) / (self.clock_hz as u64);
        self.base_seconds.wrapping_add(elapsed as u32)
    }

    #[inline]
    fn to_bcd(v: u32) -> u32 {
        ((v / 10) % 10) << 4 | (v % 10)
    }

    #[inline]
    fn from_bcd(v: u32) -> u32 {
        ((v >> 4) & 0xF) * 10 + (v & 0xF)
    }

    fn format_f4_tr(&self, now: u64) -> u32 {
        let sec_day = self.current_seconds(now) % 86_400;
        let h = sec_day / 3600;
        let m = (sec_day % 3600) / 60;
        let s = sec_day % 60;
        (Self::to_bcd(h) << 16) | (Self::to_bcd(m) << 8) | Self::to_bcd(s)
    }

    pub fn read32(&self, off: u32, now: u64) -> u32 {
        if self.variant == Stm32Variant::F4 {
            match off {
                0x00 => self.format_f4_tr(now),
                0x04 => self.f4_dr,
                0x08 => self.f4_cr,
                0x0C => self.f4_isr,
                _ => 0,
            }
        } else {
            let secs = self.current_seconds(now);
            match off {
                0x00 => self.f1_crh,
                0x04 => self.f1_crl | 0x0028,
                0x08 => (self.f1_prl >> 16) & 0xF,
                0x0C => self.f1_prl & 0xFFFF,
                0x18 => (secs >> 16) & 0xFFFF,
                0x1C => secs & 0xFFFF,
                0x20 => (self.f1_alr >> 16) & 0xFFFF,
                0x24 => self.f1_alr & 0xFFFF,
                _ => 0,
            }
        }
    }

    pub fn write32(&mut self, off: u32, val: u32, now: u64) {
        if self.variant == Stm32Variant::F4 {
            match off {
                0x00 => {
                    let h = Self::from_bcd((val >> 16) & 0x3F).min(23);
                    let m = Self::from_bcd((val >> 8) & 0x7F).min(59);
                    let s = Self::from_bcd(val & 0x7F).min(59);
                    self.base_seconds = h * 3600 + m * 60 + s;
                    self.base_cycle = now;
                }
                0x04 => self.f4_dr = val,
                0x08 => self.f4_cr = val,
                0x0C => {
                    if (val & (1 << 7)) != 0 {
                        self.f4_isr |= (1 << 7) | (1 << 6);
                    } else {
                        self.f4_isr &= !((1 << 7) | (1 << 6));
                    }
                }
                _ => {}
            }
        } else {
            match off {
                0x00 => self.f1_crh = val & 0x7,
                0x04 => self.f1_crl = (val & 0x10) | 0x0028,
                0x08 => self.f1_prl = (self.f1_prl & 0xFFFF) | ((val & 0xF) << 16),
                0x0C => self.f1_prl = (self.f1_prl & 0xF_0000) | (val & 0xFFFF),
                0x18 => {
                    let cur = self.current_seconds(now);
                    self.base_seconds = (cur & 0xFFFF) | ((val & 0xFFFF) << 16);
                    self.base_cycle = now;
                }
                0x1C => {
                    let cur = self.current_seconds(now);
                    self.base_seconds = (cur & 0xFFFF_0000) | (val & 0xFFFF);
                    self.base_cycle = now;
                }
                0x20 => self.f1_alr = (self.f1_alr & 0xFFFF) | ((val & 0xFFFF) << 16),
                0x24 => self.f1_alr = (self.f1_alr & 0xFFFF_0000) | (val & 0xFFFF),
                _ => {}
            }
        }
    }
}
