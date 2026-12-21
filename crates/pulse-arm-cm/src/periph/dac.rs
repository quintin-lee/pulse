/// 双通道 12-bit DAC (0x4000_7400..=0x4000_74FF，STM32F1/F4)
#[derive(Debug, Clone)]
pub struct Dac {
    pub cr: u32,
    pub dhr: [u16; 2],
    pub dor: [u16; 2],
    pub sr: u32,
}

impl Default for Dac {
    fn default() -> Self {
        Self::new()
    }
}

impl Dac {
    pub fn new() -> Self {
        Self {
            cr: 0,
            dhr: [0; 2],
            dor: [0; 2],
            sr: 0,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new();
    }

    #[inline]
    fn ch_enabled(&self, ch: usize) -> bool {
        let shift = ch * 16;
        (self.cr & (1 << shift)) != 0
    }

    #[inline]
    fn ch_trig_enabled(&self, ch: usize) -> bool {
        let shift = ch * 16;
        (self.cr & (1 << (shift + 2))) != 0
    }

    #[inline]
    fn ch_is_sw_trig(&self, ch: usize) -> bool {
        let shift = ch * 16;
        ((self.cr >> (shift + 3)) & 0x07) == 0x07
    }

    #[inline]
    fn maybe_latch(&mut self, ch: usize) {
        if self.ch_enabled(ch) && !self.ch_trig_enabled(ch) {
            self.dor[ch] = self.dhr[ch] & 0x0FFF;
        }
    }

    /// 返回指定通道当前模拟输出电压 (mV)；若通道未使能则返回 `None`。
    pub fn channel_mv(&self, ch: usize) -> Option<u16> {
        if ch >= 2 || !self.ch_enabled(ch) {
            return None;
        }
        Some(((self.dor[ch] as u32 * 3300) / 4095) as u16)
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.cr,
            0x08 => self.dhr[0] as u32,
            0x0C => (self.dhr[0] as u32) << 4,
            0x10 => (self.dhr[0] as u32) & 0xFF,
            0x14 => self.dhr[1] as u32,
            0x18 => (self.dhr[1] as u32) << 4,
            0x1C => (self.dhr[1] as u32) & 0xFF,
            0x20 => (self.dhr[0] as u32) | ((self.dhr[1] as u32) << 16),
            0x24 => ((self.dhr[0] as u32) << 4) | (((self.dhr[1] as u32) << 4) << 16),
            0x28 => ((self.dhr[0] as u32) & 0xFF) | (((self.dhr[1] as u32) & 0xFF) << 8),
            0x2C => self.dor[0] as u32,
            0x30 => self.dor[1] as u32,
            0x34 => self.sr,
            _ => 0,
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        self.peek32(off)
    }

    /// 写入寄存器，返回是否更新了任一通道的输出 `DOR`（供调用方同步至 ADC 回环）。
    pub fn write32(&mut self, off: u32, val: u32) -> bool {
        let prev_dor = self.dor;
        let prev_en = (self.ch_enabled(0), self.ch_enabled(1));
        match off {
            0x00 => {
                self.cr = val;
                self.maybe_latch(0);
                self.maybe_latch(1);
            }
            0x04 => {
                // SWTRIGR (write-only)
                for ch in 0..2 {
                    if (val & (1 << ch)) != 0
                        && self.ch_enabled(ch)
                        && self.ch_trig_enabled(ch)
                        && self.ch_is_sw_trig(ch)
                    {
                        self.dor[ch] = self.dhr[ch] & 0x0FFF;
                    }
                }
            }
            0x08 => {
                self.dhr[0] = (val & 0x0FFF) as u16;
                self.maybe_latch(0);
            }
            0x0C => {
                self.dhr[0] = ((val >> 4) & 0x0FFF) as u16;
                self.maybe_latch(0);
            }
            0x10 => {
                self.dhr[0] = (val & 0xFF) as u16;
                self.maybe_latch(0);
            }
            0x14 => {
                self.dhr[1] = (val & 0x0FFF) as u16;
                self.maybe_latch(1);
            }
            0x18 => {
                self.dhr[1] = ((val >> 4) & 0x0FFF) as u16;
                self.maybe_latch(1);
            }
            0x1C => {
                self.dhr[1] = (val & 0xFF) as u16;
                self.maybe_latch(1);
            }
            0x20 => {
                self.dhr[0] = (val & 0x0FFF) as u16;
                self.dhr[1] = ((val >> 16) & 0x0FFF) as u16;
                self.maybe_latch(0);
                self.maybe_latch(1);
            }
            0x24 => {
                self.dhr[0] = ((val >> 4) & 0x0FFF) as u16;
                self.dhr[1] = ((val >> 20) & 0x0FFF) as u16;
                self.maybe_latch(0);
                self.maybe_latch(1);
            }
            0x28 => {
                self.dhr[0] = (val & 0xFF) as u16;
                self.dhr[1] = ((val >> 8) & 0xFF) as u16;
                self.maybe_latch(0);
                self.maybe_latch(1);
            }
            0x34 => {
                // DMAUDR1 (13), DMAUDR2 (29) W1C
                self.sr &= !(val & 0x2000_2000);
            }
            _ => {}
        }
        prev_dor != self.dor || prev_en != (self.ch_enabled(0), self.ch_enabled(1))
    }
}
