use super::{Nvic, Stm32Variant};

/// 12-bit SAR ADC（支持 ADC1/2/3、多通道 SCAN 序列及内部通道 TS/VREFINT/VBAT）
#[derive(Debug, Clone)]
pub struct Adc1 {
    pub variant: Stm32Variant,
    pub irq_num: u8,
    pub analog_mv: [u16; 19],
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
    seq_pos: usize,
}

impl Adc1 {
    pub fn new(variant: Stm32Variant) -> Self {
        let irq = if variant == Stm32Variant::F0 { 12 } else { 18 };
        Self::new_with_irq(variant, irq)
    }

    pub fn new_with_irq(variant: Stm32Variant, irq_num: u8) -> Self {
        let mut mv = [1650u16; 19];
        // Internal channels: ch16 = TempSensor, ch17 = VREFINT (1.20V), ch18 = VBAT/2 (F4)
        mv[16] = if variant == Stm32Variant::F4 {
            760
        } else {
            1430
        };
        mv[17] = 1200;
        mv[18] = 1650;
        Self {
            variant,
            irq_num,
            analog_mv: mv,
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
            seq_pos: 0,
        }
    }

    pub fn reset(&mut self) {
        let saved_mv = self.analog_mv;
        let irq = self.irq_num;
        *self = Self::new_with_irq(self.variant, irq);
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

    fn regular_seq_len(&self) -> usize {
        (((self.sqr1 >> 20) & 0x0F) as usize) + 1
    }

    fn regular_seq_channel(&self, idx: usize) -> usize {
        let raw = if idx < 6 {
            (self.sqr3 >> (idx * 5)) & 0x1F
        } else if idx < 12 {
            (self.sqr2 >> ((idx - 6) * 5)) & 0x1F
        } else if idx < 16 {
            (self.sqr1 >> ((idx - 12) * 5)) & 0x1F
        } else {
            0
        };
        (raw as usize).min(18)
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
                0x4C => {
                    let val = self.dr;
                    self.sr &= !(1 << 1); // 读 DR 清除 EOC
                    if (self.cr1 & (1 << 8)) != 0 {
                        let len = self.regular_seq_len();
                        if self.seq_pos + 1 < len {
                            self.seq_pos += 1;
                            let next_ch = self.regular_seq_channel(self.seq_pos);
                            self.dr = self.sample_channel(next_ch);
                            self.sr |= 1 << 1; // next channel ready
                        } else {
                            self.seq_pos = 0;
                        }
                    }
                    val
                }
                _ => self.peek32(off),
            },
            Stm32Variant::F0 => match off {
                0x40 => {
                    self.sr &= !(1 << 2); // 读 DR 清除 EOC
                    self.dr
                }
                _ => self.peek32(off),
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
                        self.seq_pos = 0;
                        let ch = self.regular_seq_channel(0);
                        self.dr = self.sample_channel(ch);
                        self.sr |= (1 << 1) | (1 << 4); // EOC | STRT
                        if (self.cr1 & (1 << 5)) != 0 {
                            nvic.pend(self.irq_num);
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
                            (self.chselr.trailing_zeros() as usize).min(18)
                        } else {
                            0
                        };
                        self.dr = self.sample_channel(ch);
                        self.sr |= 1 << 2; // EOC
                        if (self.cr1 & (1 << 2)) != 0 {
                            nvic.pend(self.irq_num);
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

/// STM32F4 ADC 公共控制寄存器 (0x4001_2300..=0x4001_230F)
#[derive(Debug, Clone, Default)]
pub struct AdcCommon {
    pub csr: u32,
    pub ccr: u32,
    pub cdr: u32,
}

impl AdcCommon {
    pub fn reset(&mut self) {
        *self = Self::default();
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.csr,
            0x04 => self.ccr,
            0x08 => self.cdr,
            _ => 0,
        }
    }

    pub fn write32(&mut self, off: u32, val: u32) {
        if off == 0x04 {
            self.ccr = val;
        }
    }
}
