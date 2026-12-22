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
    pub jofr: [u32; 4],
    pub htr: u32,
    pub ltr: u32,
    pub sqr1: u32,
    pub sqr2: u32,
    pub sqr3: u32,
    pub jsqr: u32,
    pub jdr: [u32; 4],
    pub chselr: u32,
    pub dr: u32,
    seq_pos: usize,
    pub cycle_accurate: bool,
    pub bus_div: u32,
    pub adc_prescaler: u32,
    pending_conv: Option<(usize, u64)>,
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
            jofr: [0; 4],
            htr: 0x0FFF,
            ltr: 0,
            sqr1: 0,
            sqr2: 0,
            sqr3: 0,
            jsqr: 0,
            jdr: [0; 4],
            chselr: 0,
            dr: 0,
            seq_pos: 0,
            cycle_accurate: false,
            bus_div: 1,
            adc_prescaler: 2,
            pending_conv: None,
        }
    }

    pub fn reset(&mut self) {
        let saved_mv = self.analog_mv;
        let irq = self.irq_num;
        let ca = self.cycle_accurate;
        let bus_div = self.bus_div;
        let presc = self.adc_prescaler;
        *self = Self::new_with_irq(self.variant, irq);
        self.analog_mv = saved_mv;
        self.cycle_accurate = ca;
        self.bus_div = bus_div;
        self.adc_prescaler = presc;
    }

    fn sample_cycles(&self, ch: usize) -> u32 {
        let smp = match self.variant {
            Stm32Variant::F0 => (self.smpr1 & 0x07) as usize,
            Stm32Variant::F1 | Stm32Variant::F4 => {
                if ch < 10 {
                    ((self.smpr2 >> (ch * 3)) & 0x07) as usize
                } else {
                    ((self.smpr1 >> ((ch.min(18) - 10) * 3)) & 0x07) as usize
                }
            }
        };
        const F4_SMP: [u32; 8] = [3, 15, 28, 56, 84, 112, 144, 480];
        const F1_SMP: [u32; 8] = [2, 8, 14, 29, 42, 56, 72, 240];
        if self.variant == Stm32Variant::F4 {
            F4_SMP[smp]
        } else {
            F1_SMP[smp]
        }
    }

    fn resolution_bits(&self) -> u32 {
        if self.variant == Stm32Variant::F4 {
            match (self.cr1 >> 24) & 0x03 {
                0 => 12,
                1 => 10,
                2 => 8,
                _ => 6,
            }
        } else {
            12
        }
    }

    /// 单次规则转换所需 HCLK 周期数（cycle_accurate=false 返回 0，退化为即时模式）
    pub fn conv_cycles(&self, ch: usize) -> u64 {
        if !self.cycle_accurate {
            return 0;
        }
        ((self.sample_cycles(ch) + self.resolution_bits()) as u64)
            * (self.adc_prescaler.max(1) as u64)
            * (self.bus_div.max(1) as u64)
    }

    pub fn next_deadline(&self) -> u64 {
        self.pending_conv.map_or(u64::MAX, |(_, d)| d)
    }

    pub fn sync(&mut self, now: u64, nvic: &mut Nvic) -> bool {
        let Some((ch, done)) = self.pending_conv else {
            return false;
        };
        if done > now {
            return false;
        }
        self.pending_conv = None;
        let res = self.resolution_bits();
        let raw = self.sample_channel(ch);
        let val = if res < 12 { raw >> (12 - res) } else { raw };
        self.dr = val;
        if self.variant == Stm32Variant::F0 {
            self.sr |= 1 << 2; // EOC
            if (self.cr1 & (1 << 2)) != 0 {
                nvic.pend(self.irq_num);
            }
            (self.sqr1 & 1) != 0
        } else {
            self.check_awd(ch, raw, false, Some(nvic));
            self.sr |= (1 << 1) | (1 << 4); // EOC | STRT
            if (self.cr1 & (1 << 5)) != 0 {
                nvic.pend(self.irq_num);
            }
            if (self.cr1 & (1 << 10)) != 0 {
                self.start_injected_conversion(nvic);
            }
            (self.cr2 & (1 << 8)) != 0
        }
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

    fn check_awd(&mut self, ch: usize, val: u32, is_injected: bool, nvic: Option<&mut Nvic>) {
        let enabled = if is_injected {
            (self.cr1 & (1 << 22)) != 0
        } else {
            (self.cr1 & (1 << 23)) != 0
        };
        if !enabled {
            return;
        }
        if (self.cr1 & (1 << 9)) != 0 && ch != (self.cr1 & 0x1F) as usize {
            return;
        }
        if val > self.htr || val < self.ltr {
            self.sr |= 1; // AWD
            if (self.cr1 & (1 << 6)) != 0 {
                if let Some(n) = nvic {
                    n.pend(self.irq_num);
                }
            }
        }
    }

    pub fn start_regular_conversion(&mut self, nvic: &mut Nvic) -> bool {
        self.start_regular_conversion_at(0, nvic)
    }

    pub fn start_regular_conversion_at(&mut self, now: u64, nvic: &mut Nvic) -> bool {
        self.seq_pos = 0;
        let ch = if self.variant == Stm32Variant::F0 {
            if self.chselr != 0 {
                (self.chselr.trailing_zeros() as usize).min(18)
            } else {
                0
            }
        } else {
            self.regular_seq_channel(0)
        };
        let cc = self.conv_cycles(ch);
        if cc > 0 {
            if self.variant == Stm32Variant::F0 {
                self.sr &= !(1 << 2); // clear EOC
            } else {
                self.sr = (self.sr & !(1 << 1)) | (1 << 4); // clear EOC, set STRT
            }
            self.pending_conv = Some((ch, now.saturating_add(cc)));
            return false; // DMA fires on completion in sync()
        }
        let val = self.sample_channel(ch);
        self.dr = val;
        if self.variant == Stm32Variant::F0 {
            self.sr |= 1 << 2; // EOC
            if (self.cr1 & (1 << 2)) != 0 {
                nvic.pend(self.irq_num);
            }
            (self.sqr1 & 1) != 0
        } else {
            self.check_awd(ch, val, false, Some(nvic));
            self.sr |= (1 << 1) | (1 << 4); // EOC | STRT
            if (self.cr1 & (1 << 5)) != 0 {
                nvic.pend(self.irq_num);
            }
            if (self.cr1 & (1 << 10)) != 0 {
                // JAUTO
                self.start_injected_conversion(nvic);
            }
            (self.cr2 & (1 << 8)) != 0
        }
    }

    pub fn start_injected_conversion(&mut self, nvic: &mut Nvic) {
        let jl = (((self.jsqr >> 20) & 3) as usize) + 1;
        for k in 0..jl {
            let slot = 4 - jl + k;
            let ch = (((self.jsqr >> (slot * 5)) & 0x1F) as usize).min(18);
            let raw = self.sample_channel(ch);
            self.check_awd(ch, raw, true, Some(nvic));
            self.jdr[k] = raw.saturating_sub(self.jofr[k]) & 0xFFFF;
        }
        self.sr |= (1 << 2) | (1 << 3); // JEOC | JSTRT
        if (self.cr1 & (1 << 7)) != 0 {
            nvic.pend(self.irq_num);
        }
    }

    pub fn on_timer_trgo(&mut self, timer_ch: u8, nvic: &mut Nvic) -> bool {
        self.on_timer_trgo_at(timer_ch, 0, nvic)
    }

    pub fn on_timer_trgo_at(&mut self, timer_ch: u8, now: u64, nvic: &mut Nvic) -> bool {
        if (self.cr2 & 1) == 0 {
            return false;
        }
        let matched = match self.variant {
            Stm32Variant::F4 => {
                let exten = (self.cr2 >> 28) & 0x03;
                let extsel = (self.cr2 >> 24) & 0x0F;
                exten != 0 && matches!((extsel, timer_ch), (6, 2) | (8, 3) | (12, 4) | (14, 8))
            }
            Stm32Variant::F1 => {
                let exttrig = (self.cr2 & (1 << 20)) != 0;
                let extsel = (self.cr2 >> 17) & 0x07;
                exttrig && matches!((extsel, timer_ch), (3, 2) | (4, 3) | (5, 4))
            }
            Stm32Variant::F0 => false,
        };
        if matched {
            self.start_regular_conversion_at(now, nvic)
        } else {
            false
        }
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match self.variant {
            Stm32Variant::F1 | Stm32Variant::F4 => match off {
                0x00 => self.sr,
                0x04 => self.cr1,
                0x08 => self.cr2,
                0x0C => self.smpr1,
                0x10 => self.smpr2,
                0x14 => self.jofr[0],
                0x18 => self.jofr[1],
                0x1C => self.jofr[2],
                0x20 => self.jofr[3],
                0x24 => self.htr,
                0x28 => self.ltr,
                0x2C => self.sqr1,
                0x30 => self.sqr2,
                0x34 => self.sqr3,
                0x38 => self.jsqr,
                0x3C => self.jdr[0],
                0x40 => self.jdr[1],
                0x44 => self.jdr[2],
                0x48 => self.jdr[3],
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
                            let next_val = self.sample_channel(next_ch);
                            self.dr = next_val;
                            self.check_awd(next_ch, next_val, false, None);
                            self.sr |= 1 << 1; // next channel ready
                        } else {
                            self.seq_pos = 0;
                            if (self.cr2 & (1 << 1)) != 0 {
                                // CONT: wrap and start next conversion immediately
                                let ch0 = self.regular_seq_channel(0);
                                let next_val = self.sample_channel(ch0);
                                self.dr = next_val;
                                self.check_awd(ch0, next_val, false, None);
                                self.sr |= 1 << 1;
                            }
                        }
                    } else if (self.cr2 & (1 << 1)) != 0 {
                        // Non-scan continuous mode
                        let ch0 = self.regular_seq_channel(0);
                        let next_val = self.sample_channel(ch0);
                        self.dr = next_val;
                        self.check_awd(ch0, next_val, false, None);
                        self.sr |= 1 << 1;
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
        self.write32_at(off, val, 0, nvic);
    }

    pub fn write32_at(&mut self, off: u32, val: u32, now: u64, nvic: &mut Nvic) {
        match self.variant {
            Stm32Variant::F1 | Stm32Variant::F4 => match off {
                0x00 => self.sr &= val,
                0x04 => self.cr1 = val,
                0x08 => {
                    let prev_adon = (self.cr2 & 1) != 0;
                    let (swstart_bit, jswstart_bit) = if self.variant == Stm32Variant::F4 {
                        (1 << 30, 1 << 22)
                    } else {
                        (1 << 22, 1 << 21)
                    };
                    // 立即完成 CAL / RSTCAL 校准，防止 HAL 轮询死等
                    self.cr2 = val & !((1 << 2) | (1 << 3) | swstart_bit | jswstart_bit);
                    let adon = (val & 1) != 0;
                    let swstart = (val & swstart_bit) != 0;
                    let jswstart = (val & jswstart_bit) != 0;
                    let trigger = if self.variant == Stm32Variant::F4 {
                        adon && swstart
                    } else {
                        adon && (swstart || prev_adon)
                    };
                    if trigger {
                        self.start_regular_conversion_at(now, nvic);
                    }
                    if adon && jswstart {
                        self.start_injected_conversion(nvic);
                    }
                }
                0x0C => self.smpr1 = val,
                0x10 => self.smpr2 = val,
                0x14 => self.jofr[0] = val & 0x0FFF,
                0x18 => self.jofr[1] = val & 0x0FFF,
                0x1C => self.jofr[2] = val & 0x0FFF,
                0x20 => self.jofr[3] = val & 0x0FFF,
                0x24 => self.htr = val & 0x0FFF,
                0x28 => self.ltr = val & 0x0FFF,
                0x2C => self.sqr1 = val,
                0x30 => self.sqr2 = val,
                0x34 => self.sqr3 = val,
                0x38 => self.jsqr = val,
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
                        let cc = self.conv_cycles(ch);
                        if cc > 0 {
                            self.sr &= !(1 << 2);
                            self.pending_conv = Some((ch, now.saturating_add(cc)));
                        } else {
                            self.dr = self.sample_channel(ch);
                            self.sr |= 1 << 2; // EOC
                            if (self.cr1 & (1 << 2)) != 0 {
                                nvic.pend(self.irq_num);
                            }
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
