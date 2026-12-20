use pulse_core::events::{EventKind, EventV2Buffer};

use super::Nvic;

/// STM32 TIM2 / TIM3 基础/通用定时器（惰性同步）
#[derive(Debug, Clone)]
pub struct BasicTimer {
    pub channel: u8,
    pub irq_num: u8,
    pub is_32bit: bool,
    pub cr1: u32,
    pub dier: u32,
    pub sr: u32,
    pub ccmr1: u32,
    pub ccmr2: u32,
    pub ccer: u32,
    pub cnt: u32,
    pub psc: u32,
    pub arr: u32,
    pub ccr: [u32; 4],
    pub last_sync: u64,
    pub sub_cycles: u64,
}

impl BasicTimer {
    pub fn new(channel: u8, irq_num: u8, is_32bit: bool) -> Self {
        Self {
            channel,
            irq_num,
            is_32bit,
            cr1: 0,
            dier: 0,
            sr: 0,
            ccmr1: 0,
            ccmr2: 0,
            ccer: 0,
            cnt: 0,
            psc: 0,
            arr: if is_32bit { 0xFFFF_FFFF } else { 0xFFFF },
            ccr: [0; 4],
            last_sync: 0,
            sub_cycles: 0,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new(self.channel, self.irq_num, self.is_32bit);
    }

    #[inline(always)]
    fn mask_val(&self, v: u32) -> u32 {
        if self.is_32bit {
            v
        } else {
            v & 0xFFFF
        }
    }

    pub fn sync(&mut self, now: u64, nvic: &mut Nvic) {
        let elapsed = now.saturating_sub(self.last_sync);
        self.last_sync = now;
        if (self.cr1 & 0x01) == 0 {
            return;
        }
        let div = (self.psc as u64) + 1;
        let total = self.sub_cycles + elapsed;
        let ticks = total / div;
        self.sub_cycles = total % div;
        if ticks == 0 {
            return;
        }
        let period = (self.mask_val(self.arr) as u64) + 1;
        let pos = (self.mask_val(self.cnt) as u64) + ticks;
        if pos >= period {
            self.sr |= 0x01;
            if (self.dier & 0x01) != 0 {
                nvic.pend(self.irq_num);
            }
            if (self.cr1 & 0x08) != 0 {
                self.cnt = 0;
                self.cr1 &= !0x01;
            } else {
                self.cnt = (pos % period) as u32;
            }
        } else {
            self.cnt = pos as u32;
        }
    }

    pub fn next_deadline(&self, now: u64) -> u64 {
        if (self.cr1 & 0x01) == 0 {
            return u64::MAX;
        }
        let period = (self.mask_val(self.arr) as u64) + 1;
        let cur = self.mask_val(self.cnt) as u64;
        let ticks_left = period.saturating_sub(cur).max(1);
        let div = (self.psc as u64) + 1;
        let cycles_left = ticks_left
            .saturating_mul(div)
            .saturating_sub(self.sub_cycles);
        now.saturating_add(cycles_left.max(1))
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.cr1,
            0x0C => self.dier,
            0x10 => self.sr,
            0x18 => self.ccmr1,
            0x1C => self.ccmr2,
            0x20 => self.ccer,
            0x24 => self.cnt,
            0x28 => self.psc,
            0x2C => self.arr,
            0x34 => self.ccr[0],
            0x38 => self.ccr[1],
            0x3C => self.ccr[2],
            0x40 => self.ccr[3],
            _ => 0,
        }
    }

    pub fn read32(&mut self, off: u32, now: u64, nvic: &mut Nvic) -> u32 {
        self.sync(now, nvic);
        match off {
            0x00 => self.cr1,
            0x0C => self.dier,
            0x10 => self.sr,
            0x18 => self.ccmr1,
            0x1C => self.ccmr2,
            0x20 => self.ccer,
            0x24 => self.cnt,
            0x28 => self.psc,
            0x2C => self.arr,
            0x34 => self.ccr[0],
            0x38 => self.ccr[1],
            0x3C => self.ccr[2],
            0x40 => self.ccr[3],
            _ => 0,
        }
    }

    pub fn write32(
        &mut self,
        off: u32,
        val: u32,
        now: u64,
        nvic: &mut Nvic,
        events: &mut EventV2Buffer,
        cycle_offset: u32,
    ) {
        self.sync(now, nvic);
        match off {
            0x00 => self.cr1 = val & 0x03FF,
            0x0C => {
                self.dier = val;
                if (val & 0x01) != 0 && (self.sr & 0x01) != 0 {
                    nvic.pend(self.irq_num);
                }
            }
            0x10 => self.sr &= val,
            0x14 => {
                if (val & 0x01) != 0 {
                    self.cnt = 0;
                    self.sr |= 0x01;
                    if (self.dier & 0x01) != 0 {
                        nvic.pend(self.irq_num);
                    }
                }
            }
            0x18 => self.ccmr1 = val,
            0x1C => self.ccmr2 = val,
            0x20 => self.ccer = val,
            0x24 => self.cnt = self.mask_val(val),
            0x28 => self.psc = val & 0xFFFF,
            0x2C => self.arr = self.mask_val(val),
            0x34 | 0x38 | 0x3C | 0x40 => {
                let ch = ((off - 0x34) >> 2) as usize;
                self.ccr[ch] = self.mask_val(val);
                if (self.ccer & (1 << (ch * 4))) != 0 {
                    let arr = self.arr.max(1);
                    let duty_permille =
                        ((self.ccr[ch] as u64 * 1000) / arr as u64).min(1000) as u32;
                    events.push(
                        cycle_offset,
                        EventKind::PwmDuty,
                        self.channel,
                        ch as u16,
                        duty_permille,
                    );
                }
            }
            _ => {}
        }
    }
}
