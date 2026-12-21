use super::{Nvic, Stm32Variant};

/// 12-bit SAR ADC1 (0x4001_2400..=0x4001_24FF)
#[derive(Debug, Clone)]
pub struct Adc1 {
    pub variant: Stm32Variant,
    pub analog_mv: [u16; 16],
    pub sr: u32,
    pub cr1: u32,
    pub cr2: u32,
    pub smpr1: u32,
    pub smpr2: u32,
    pub sqr1: u32,
    pub sqr2: u32,
    pub sqr3: u32,
    pub chselr: u32,
    pub dr: u32,
}

impl Adc1 {
    pub fn new(variant: Stm32Variant) -> Self {
        Self {
            variant,
            analog_mv: [1650; 16],
            sr: 0,
            cr1: 0,
            cr2: 0,
            smpr1: 0,
            smpr2: 0,
            sqr1: 0,
            sqr2: 0,
            sqr3: 0,
            chselr: 0,
            dr: 0,
        }
    }

    pub fn reset(&mut self) {
        let saved_mv = self.analog_mv;
        *self = Self::new(self.variant);
        self.analog_mv = saved_mv;
    }

    pub fn pin_to_channel(bank: u8, bit: u8) -> Option<usize> {
        match (bank, bit) {
            (0, 0..=7) => Some(bit as usize),
            (1, 0..=1) => Some(8 + bit as usize),
            (2, 0..=5) => Some(10 + bit as usize),
            _ => None,
        }
    }

    pub fn set_channel_mv(&mut self, ch: usize, mv: u16) {
        if let Some(slot) = self.analog_mv.get_mut(ch) {
            *slot = mv.min(3300);
        }
    }

    fn sample_channel(&self, ch: usize) -> u32 {
        let mv = self.analog_mv.get(ch).copied().unwrap_or(0) as u32;
        ((mv * 4095) / 3300).min(4095)
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match self.variant {
            Stm32Variant::F1 | Stm32Variant::F4 => match off {
                0x00 => self.sr,
                0x04 => self.cr1,
                0x08 => self.cr2,
                0x0C => self.smpr1,
                0x10 => self.smpr2,
                0x2C => self.sqr1,
                0x30 => self.sqr2,
                0x34 => self.sqr3,
                0x4C => self.dr,
                _ => 0,
            },
            Stm32Variant::F0 => match off {
                0x00 => self.sr,
                0x04 => self.cr1,
                0x08 => self.cr2,
                0x0C => self.sqr1,
                0x14 => self.smpr1,
                0x28 => self.chselr,
                0x40 => self.dr,
                _ => 0,
            },
        }
    }

    pub fn read32(&mut self, off: u32) -> u32 {
        match self.variant {
            Stm32Variant::F1 | Stm32Variant::F4 => match off {
                0x00 => self.sr,
                0x04 => self.cr1,
                0x08 => self.cr2,
                0x0C => self.smpr1,
                0x10 => self.smpr2,
                0x2C => self.sqr1,
                0x30 => self.sqr2,
                0x34 => self.sqr3,
                0x4C => {
                    self.sr &= !(1 << 1); // 读 DR 清除 EOC
                    self.dr
                }
                _ => 0,
            },
            Stm32Variant::F0 => match off {
                0x00 => self.sr,
                0x04 => self.cr1,
                0x08 => self.cr2,
                0x0C => self.sqr1,
                0x14 => self.smpr1,
                0x28 => self.chselr,
                0x40 => {
                    self.sr &= !(1 << 2); // 读 DR 清除 EOC
                    self.dr
                }
                _ => 0,
            },
        }
    }

    pub fn write32(&mut self, off: u32, val: u32, nvic: &mut Nvic) {
        match self.variant {
            Stm32Variant::F1 | Stm32Variant::F4 => match off {
                0x00 => self.sr &= val,
                0x04 => self.cr1 = val,
                0x08 => {
                    let prev_adon = (self.cr2 & 1) != 0;
                    let swstart_bit = if self.variant == Stm32Variant::F4 {
                        1 << 30
                    } else {
                        1 << 22
                    };
                    // 立即完成 CAL / RSTCAL 校准，防止 HAL 轮询死等
                    self.cr2 = val & !((1 << 2) | (1 << 3) | swstart_bit);
                    let adon = (val & 1) != 0;
                    let swstart = (val & swstart_bit) != 0;
                    let trigger = if self.variant == Stm32Variant::F4 {
                        adon && swstart
                    } else {
                        adon && (swstart || prev_adon)
                    };
                    if trigger {
                        let ch = (self.sqr3 & 0x1F) as usize;
                        self.dr = self.sample_channel(ch);
                        self.sr |= (1 << 1) | (1 << 4); // EOC | STRT
                        if (self.cr1 & (1 << 5)) != 0 {
                            nvic.pend(18); // ADC1_2 / ADC
                        }
                    }
                }
                0x0C => self.smpr1 = val,
                0x10 => self.smpr2 = val,
                0x2C => self.sqr1 = val,
                0x30 => self.sqr2 = val,
                0x34 => self.sqr3 = val,
                _ => {}
            },
            Stm32Variant::F0 => match off {
                0x00 => self.sr &= !val,
                0x04 => self.cr1 = val,
                0x08 => {
                    if (val & 1) != 0 {
                        self.sr |= 1; // ADRDY
                    }
                    if (val & (1 << 1)) != 0 {
                        self.sr &= !1; // ADDIS
                    }
                    self.cr2 = val & !((1 << 31) | (1 << 2) | (1 << 1));
                    if (val & (1 << 2)) != 0 && (self.sr & 1) != 0 {
                        let ch = if self.chselr != 0 {
                            (self.chselr.trailing_zeros() as usize).min(15)
                        } else {
                            0
                        };
                        self.dr = self.sample_channel(ch);
                        self.sr |= 1 << 2; // EOC
                        if (self.cr1 & (1 << 2)) != 0 {
                            nvic.pend(12); // ADC1_COMP
                        }
                    }
                }
                0x0C => self.sqr1 = val,
                0x14 => self.smpr1 = val,
                0x28 => self.chselr = val,
                _ => {}
            },
        }
    }
}
