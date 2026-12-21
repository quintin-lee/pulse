use super::Nvic;

/// 窗口看门狗 WWDG (0x4000_2C00..=0x4000_2CFF，F0/F1/F4，IRQ 0)
#[derive(Debug, Clone)]
pub struct Wwdg {
    pub cr: u32,
    pub cfr: u32,
    pub sr: u32,
    pub last_sync: u64,
    pub sub_cycles: u64,
    pub reset_requested: bool,
}

impl Default for Wwdg {
    fn default() -> Self {
        Self::new()
    }
}

impl Wwdg {
    pub const IRQ_NUM: u8 = 0;

    pub fn new() -> Self {
        Self {
            cr: 0x7F,
            cfr: 0x7F,
            sr: 0,
            last_sync: 0,
            sub_cycles: 0,
            reset_requested: false,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new();
    }

    #[inline]
    fn tick_div(&self) -> u64 {
        4096u64 << ((self.cfr >> 7) & 0x03)
    }

    #[inline]
    fn enabled(&self) -> bool {
        (self.cr & 0x80) != 0
    }

    #[inline]
    fn counter(&self) -> u32 {
        self.cr & 0x7F
    }

    #[inline]
    fn window(&self) -> u32 {
        self.cfr & 0x7F
    }

    pub fn sync(&mut self, now: u64, nvic: &mut Nvic) {
        let elapsed = now.saturating_sub(self.last_sync);
        self.last_sync = now;
        if !self.enabled() || elapsed == 0 {
            return;
        }
        let div = self.tick_div();
        let total = self.sub_cycles + elapsed;
        let ticks = total / div;
        self.sub_cycles = total % div;
        if ticks == 0 {
            return;
        }
        let prev = self.counter() as u64;
        if prev > 0x40 && ticks >= prev.saturating_sub(0x40) {
            self.sr |= 1; // EWIF
            if (self.cfr & (1 << 9)) != 0 {
                nvic.pend(Self::IRQ_NUM);
            }
        }
        if prev < 0x40 || ticks > prev.saturating_sub(0x40) {
            self.cr = (self.cr & 0x80) | 0x3F;
            self.reset_requested = true;
        } else {
            let next = (prev - ticks) as u32;
            self.cr = (self.cr & 0x80) | (next & 0x7F);
        }
    }

    pub fn next_deadline(&self, now: u64) -> u64 {
        if !self.enabled() {
            return u64::MAX;
        }
        let cur = self.counter() as u64;
        let ticks_to_ewi = if cur > 0x40 {
            cur - 0x40
        } else {
            // Next tick drops below 0x40 -> reset
            1
        };
        let div = self.tick_div();
        let cycles = ticks_to_ewi
            .saturating_mul(div)
            .saturating_sub(self.sub_cycles)
            .max(1);
        now.saturating_add(cycles)
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.cr,
            0x04 => self.cfr,
            0x08 => self.sr,
            _ => 0,
        }
    }

    pub fn read32(&mut self, off: u32, now: u64, nvic: &mut Nvic) -> u32 {
        self.sync(now, nvic);
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32, now: u64, nvic: &mut Nvic) {
        self.sync(now, nvic);
        match off {
            0x00 => {
                let was_enabled = self.enabled();
                let cur_t = self.counter();
                let new_t = val & 0x7F;
                let enable = was_enabled || (val & 0x80) != 0;
                if was_enabled && (cur_t > self.window() || new_t < 0x40) {
                    self.reset_requested = true;
                }
                self.cr = (if enable { 0x80 } else { 0 }) | new_t;
                if !was_enabled && enable {
                    self.last_sync = now;
                    self.sub_cycles = 0;
                    if new_t < 0x40 {
                        self.reset_requested = true;
                    }
                }
            }
            0x04 => {
                // EWI (bit 9) once set can only be cleared by reset
                let ewi = (self.cfr | val) & (1 << 9);
                self.cfr = (val & 0x01FF) | ewi;
            }
            0x08 if (val & 1) == 0 => {
                self.sr &= !1;
            }
            _ => {}
        }
    }

    pub fn take_reset_requested(&mut self) -> bool {
        let req = self.reset_requested;
        self.reset_requested = false;
        req
    }
}
