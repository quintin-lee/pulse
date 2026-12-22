use super::{Nvic, Stm32Variant};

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

/// STM32 RTC（基址 `0x4000_2800`）
///
/// - **F1**：32 位秒计数器 `CNTH`/`CNTL`（偏移 `0x18`/`0x1C`）、`CRL`（`0x04`）、`CRH`（`0x00`），支持秒/闹钟中断
/// - **F4/F0**：BCD 时间/日期 `TR`（`0x00`）、`DR`（`0x04`）、`CR`（`0x08`）、`ISR`（`0x0C`）、`PRER`、`WUTR`、`ALRMAR`/`ALRMBR`、`WPR` 与 `BKP0R..BKP19R`
#[derive(Debug, Clone)]
pub struct Stm32Rtc {
    variant: Stm32Variant,
    clock_hz: u32,
    pub irq_num: u8,
    base_seconds: u32,
    base_cycle: u64,
    last_sec: u32,
    pub last_now: u64,
    pub f1_crh: u32,
    pub f1_crl: u32,
    pub f1_prl: u32,
    pub f1_alr: u32,
    pub f4_dr: u32,
    pub f4_cr: u32,
    pub f4_isr: u32,
    pub f4_prer: u32,
    pub f4_wutr: u32,
    pub f4_alrmar: u32,
    pub f4_alrmbr: u32,
    f4_wpr_stage: u8,
    pub f4_wpr_unlocked: bool,
    pub f4_bkp: [u32; 20],
    wut_next_cycle: u64,
    pub exti_wkup_pending: bool,
}

impl Stm32Rtc {
    pub fn new(variant: Stm32Variant, clock_hz: u32) -> Self {
        let irq_num = match variant {
            Stm32Variant::F0 | Stm32Variant::C0 | Stm32Variant::G0 => 2,
            Stm32Variant::F1 => 3,
            Stm32Variant::F4 | Stm32Variant::L4 | Stm32Variant::H7 | Stm32Variant::Wb => 41,
        };
        Self {
            variant,
            clock_hz: clock_hz.max(1),
            irq_num,
            base_seconds: 0,
            base_cycle: 0,
            last_sec: 0,
            last_now: 0,
            f1_crh: 0,
            f1_crl: 0x0028, // RTOFF | RSF
            f1_prl: 0x7FFF,
            f1_alr: 0xFFFF_FFFF,
            f4_dr: 0x0026_1220, // 2026-12-20
            f4_cr: 0,
            f4_isr: 0x0000_0027, // RSF | INITS | ALRAWF | ALRBWF | WUTWF
            f4_prer: 0x007F_00FF,
            f4_wutr: 0xFFFF,
            f4_alrmar: 0,
            f4_alrmbr: 0,
            f4_wpr_stage: 0,
            f4_wpr_unlocked: false,
            f4_bkp: [0; 20],
            wut_next_cycle: u64::MAX,
            exti_wkup_pending: false,
        }
    }

    pub fn reset(&mut self, clock_hz: u32) {
        // 备份域寄存器 BKP0R..BKP19R 在软复位下保留
        self.clock_hz = clock_hz.max(1);
        self.base_seconds = 0;
        self.base_cycle = 0;
        self.last_sec = 0;
        self.last_now = 0;
        self.f1_crh = 0;
        self.f1_crl = 0x0028;
        self.f1_prl = 0x7FFF;
        self.f1_alr = 0xFFFF_FFFF;
        self.f4_cr = 0;
        self.f4_isr = 0x0000_0027;
        self.f4_wpr_stage = 0;
        self.f4_wpr_unlocked = false;
        self.wut_next_cycle = u64::MAX;
        self.exti_wkup_pending = false;
    }

    #[inline]
    pub fn wkup_irq_num(&self) -> u8 {
        if self.variant == Stm32Variant::F4 {
            3
        } else {
            self.irq_num
        }
    }

    pub fn set_clock_hz(&mut self, clock_hz: u32) {
        if clock_hz > 0 {
            self.clock_hz = clock_hz;
        }
    }

    pub fn reset_backup_domain(&mut self) {
        let clk = self.clock_hz;
        *self = Self::new(self.variant, clk);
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

    fn is_leap_year(year: u32) -> bool {
        (year.is_multiple_of(4) && !year.is_multiple_of(100)) || year.is_multiple_of(400)
    }

    fn days_in_month(year: u32, month: u32) -> u32 {
        match month {
            1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
            4 | 6 | 9 | 11 => 30,
            2 => {
                if Self::is_leap_year(year) {
                    29
                } else {
                    28
                }
            }
            _ => 30,
        }
    }

    fn advance_bcd_date(dr: u32, days: u32) -> u32 {
        let mut year = 2000 + Self::from_bcd((dr >> 16) & 0xFF);
        let mut wdu = ((dr >> 13) & 0x07).clamp(1, 7);
        let mut month = Self::from_bcd((dr >> 8) & 0x1F).clamp(1, 12);
        let mut day = Self::from_bcd(dr & 0x3F).clamp(1, 31);
        for _ in 0..days {
            wdu = if wdu >= 7 { 1 } else { wdu + 1 };
            day += 1;
            let dim = Self::days_in_month(year, month);
            if day > dim {
                day = 1;
                month += 1;
                if month > 12 {
                    month = 1;
                    year += 1;
                }
            }
        }
        (Self::to_bcd(year % 100) << 16)
            | (wdu << 13)
            | (Self::to_bcd(month) << 8)
            | Self::to_bcd(day)
    }

    pub fn current_dr(&self, now: u64) -> u32 {
        let days = self.current_seconds(now) / 86_400;
        if days == 0 {
            self.f4_dr
        } else {
            Self::advance_bcd_date(self.f4_dr, days)
        }
    }

    pub fn current_ssr(&self, now: u64) -> u32 {
        let prediv_s = (self.f4_prer & 0x7FFF).max(1);
        let hz = self.clock_hz.max(1) as u64;
        let rem = now.saturating_sub(self.base_cycle) % hz;
        let frac = (rem * ((prediv_s as u64) + 1)) / hz;
        prediv_s.saturating_sub(frac as u32)
    }

    fn wut_period_cycles(&self) -> u64 {
        let wucksel = self.f4_cr & 0x07;
        if (wucksel & 0x04) != 0 {
            let secs = (self.f4_wutr as u64) + 1 + if wucksel >= 6 { 0x10000 } else { 0 };
            secs.saturating_mul(self.clock_hz as u64).max(1)
        } else {
            let div = 16u64 >> (wucksel & 3);
            let ticks = (self.f4_wutr as u64) + 1;
            ((ticks
                .saturating_mul(div)
                .saturating_mul(self.clock_hz as u64))
                / 32_768)
                .max(1)
        }
    }

    fn format_f4_tr(&self, now: u64) -> u32 {
        let sec_day = self.current_seconds(now) % 86_400;
        let h = sec_day / 3600;
        let m = (sec_day % 3600) / 60;
        let s = sec_day % 60;
        (Self::to_bcd(h) << 16) | (Self::to_bcd(m) << 8) | Self::to_bcd(s)
    }

    fn alarm_matches(alrm: u32, tr: u32, dr: u32) -> bool {
        let sec_match = (alrm & (1 << 7)) != 0 || (alrm & 0x7F) == (tr & 0x7F);
        let min_match = (alrm & (1 << 15)) != 0 || ((alrm >> 8) & 0x7F) == ((tr >> 8) & 0x7F);
        let hr_match = (alrm & (1 << 23)) != 0 || ((alrm >> 16) & 0x3F) == ((tr >> 16) & 0x3F);
        let date_match = (alrm & (1 << 31)) != 0 || ((alrm >> 24) & 0x3F) == (dr & 0x3F);
        sec_match && min_match && hr_match && date_match
    }

    pub fn sync(&mut self, now: u64, nvic: &mut Nvic) {
        self.last_now = now;
        if self.variant != Stm32Variant::F1
            && (self.f4_cr & (1 << 10)) != 0
            && now >= self.wut_next_cycle
        {
            self.f4_isr |= 1 << 10; // WUTF
            self.exti_wkup_pending = true;
            self.wut_next_cycle = now.saturating_add(self.wut_period_cycles());
            if (self.f4_cr & (1 << 14)) != 0 {
                nvic.pend(self.wkup_irq_num());
            }
        }
        let secs = self.current_seconds(now);
        if secs == self.last_sec {
            return;
        }
        let prev = self.last_sec;
        self.last_sec = secs;
        if self.variant == Stm32Variant::F1 {
            self.f1_crl |= 0x01; // SECF
            if (self.f1_crh & 0x01) != 0 {
                nvic.pend(self.irq_num);
            }
            if self.f1_alr > prev && self.f1_alr <= secs {
                self.f1_crl |= 0x02; // ALRF
                if (self.f1_crh & 0x02) != 0 {
                    nvic.pend(self.irq_num);
                }
            }
        } else {
            let tr = self.format_f4_tr(now);
            let dr = self.current_dr(now);
            if (self.f4_cr & (1 << 8)) != 0 && Self::alarm_matches(self.f4_alrmar, tr, dr) {
                self.f4_isr |= 1 << 8; // ALRAF
                if (self.f4_cr & (1 << 12)) != 0 {
                    nvic.pend(self.irq_num);
                }
            }
            if (self.f4_cr & (1 << 9)) != 0 && Self::alarm_matches(self.f4_alrmbr, tr, dr) {
                self.f4_isr |= 1 << 9; // ALRBF
                if (self.f4_cr & (1 << 13)) != 0 {
                    nvic.pend(self.irq_num);
                }
            }
        }
    }

    pub fn next_deadline(&self, now: u64) -> u64 {
        let mut deadline = u64::MAX;
        let sec_irq_active = if self.variant == Stm32Variant::F1 {
            (self.f1_crh & 0x03) != 0
        } else {
            ((self.f4_cr & (1 << 8)) != 0 && (self.f4_cr & (1 << 12)) != 0)
                || ((self.f4_cr & (1 << 9)) != 0 && (self.f4_cr & (1 << 13)) != 0)
        };
        if sec_irq_active {
            let hz = self.clock_hz as u64;
            let elapsed = now.saturating_sub(self.base_cycle);
            let rem = hz - (elapsed % hz);
            deadline = now.saturating_add(rem.max(1));
        }
        if self.variant != Stm32Variant::F1
            && (self.f4_cr & (1 << 10)) != 0
            && (self.f4_cr & (1 << 14)) != 0
        {
            deadline = deadline.min(self.wut_next_cycle);
        }
        deadline
    }

    pub fn read32(&self, off: u32, now: u64) -> u32 {
        if self.variant == Stm32Variant::F1 {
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
        } else {
            match off {
                0x00 => self.format_f4_tr(now),
                0x04 => self.current_dr(now),
                0x08 => self.f4_cr,
                0x0C => self.f4_isr,
                0x10 => self.f4_prer,
                0x14 => self.f4_wutr,
                0x1C => self.f4_alrmar,
                0x20 => self.f4_alrmbr,
                0x28 => self.current_ssr(now),
                0x50..=0x9C if (off & 3) == 0 => self.f4_bkp[((off - 0x50) >> 2) as usize],
                _ => 0,
            }
        }
    }

    pub fn write32(&mut self, off: u32, val: u32, now: u64) {
        if self.variant == Stm32Variant::F1 {
            match off {
                0x00 => self.f1_crh = val & 0x7,
                0x04 => {
                    // Preserve CNF (bit 4) and clear SECF/ALRF/OWF when written 0
                    let keep_flags = self.f1_crl & val & 0x07;
                    self.f1_crl = (val & 0x10) | keep_flags | 0x0028;
                }
                0x08 => self.f1_prl = (self.f1_prl & 0xFFFF) | ((val & 0xF) << 16),
                0x0C => self.f1_prl = (self.f1_prl & 0xF_0000) | (val & 0xFFFF),
                0x18 => {
                    let cur = self.current_seconds(now);
                    self.base_seconds = (cur & 0xFFFF) | ((val & 0xFFFF) << 16);
                    self.base_cycle = now;
                    self.last_sec = self.base_seconds;
                }
                0x1C => {
                    let cur = self.current_seconds(now);
                    self.base_seconds = (cur & 0xFFFF_0000) | (val & 0xFFFF);
                    self.base_cycle = now;
                    self.last_sec = self.base_seconds;
                }
                0x20 => self.f1_alr = (self.f1_alr & 0xFFFF) | ((val & 0xFFFF) << 16),
                0x24 => self.f1_alr = (self.f1_alr & 0xFFFF_0000) | (val & 0xFFFF),
                _ => {}
            }
        } else {
            match off {
                0x00 => {
                    let h = Self::from_bcd((val >> 16) & 0x3F).min(23);
                    let m = Self::from_bcd((val >> 8) & 0x7F).min(59);
                    let s = Self::from_bcd(val & 0x7F).min(59);
                    self.base_seconds = h * 3600 + m * 60 + s;
                    self.base_cycle = now;
                    self.last_sec = self.base_seconds;
                }
                0x04 => self.f4_dr = val,
                0x08 => {
                    let prev_wute = (self.f4_cr & (1 << 10)) != 0;
                    let now_wute = (val & (1 << 10)) != 0;
                    self.f4_cr = val;
                    if !prev_wute && now_wute {
                        self.wut_next_cycle = now.saturating_add(self.wut_period_cycles());
                    } else if !now_wute {
                        self.wut_next_cycle = u64::MAX;
                    }
                }
                0x0C => {
                    if (val & (1 << 7)) != 0 {
                        self.f4_isr |= (1 << 7) | (1 << 6);
                    } else {
                        self.f4_isr &= !((1 << 7) | (1 << 6));
                    }
                    // ALRAF (8), ALRBF (9), WUTF (10) clear when written 0
                    let flag_mask = 0x0700;
                    self.f4_isr = (self.f4_isr & !flag_mask) | (self.f4_isr & val & flag_mask);
                }
                0x10 => self.f4_prer = val,
                0x14 => self.f4_wutr = val & 0xFFFF,
                0x1C => self.f4_alrmar = val,
                0x20 => self.f4_alrmbr = val,
                0x24 => {
                    let key = val & 0xFF;
                    if self.f4_wpr_stage == 0 && key == 0xCA {
                        self.f4_wpr_stage = 1;
                    } else if self.f4_wpr_stage == 1 && key == 0x53 {
                        self.f4_wpr_stage = 0;
                        self.f4_wpr_unlocked = true;
                    } else {
                        self.f4_wpr_stage = 0;
                        self.f4_wpr_unlocked = false;
                    }
                }
                0x50..=0x9C if (off & 3) == 0 => {
                    self.f4_bkp[((off - 0x50) >> 2) as usize] = val;
                }
                _ => {}
            }
        }
    }
}
