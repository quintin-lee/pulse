/// 双通道 12-bit DAC (0x4000_7400..=0x4000_74FF，STM32F1/F4)
#[derive(Debug, Clone)]
pub struct Dac {
    pub cr: u32,
    pub dhr: [u16; 2],
    pub dor: [u16; 2],
    pub sr: u32,
    lfsr: [u16; 2],
    tri_cnt: [u16; 2],
    tri_down: [bool; 2],
    dhr_fresh: [bool; 2],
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
            lfsr: [0x0AAA; 2],
            tri_cnt: [0; 2],
            tri_down: [false; 2],
            dhr_fresh: [true; 2],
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

    fn step_wave(&mut self, ch: usize) -> u16 {
        let shift = ch * 16;
        let wave = (self.cr >> (shift + 6)) & 0x03;
        let mamp = ((self.cr >> (shift + 8)) & 0x0F).min(11);
        let mask = (1u16 << (mamp + 1)).saturating_sub(1);
        match wave {
            1 => {
                // 12-bit Galois LFSR noise
                let l = self.lfsr[ch];
                let out = l & mask;
                let bit = (l ^ (l >> 1) ^ (l >> 4) ^ (l >> 6)) & 1;
                self.lfsr[ch] = ((l >> 1) | (bit << 11)) & 0x0FFF;
                out
            }
            2 => {
                // Triangle wave
                let out = self.tri_cnt[ch] & mask;
                if self.tri_down[ch] {
                    if self.tri_cnt[ch] == 0 {
                        self.tri_down[ch] = false;
                        self.tri_cnt[ch] = 1.min(mask);
                    } else {
                        self.tri_cnt[ch] -= 1;
                    }
                } else if self.tri_cnt[ch] >= mask {
                    self.tri_down[ch] = true;
                    self.tri_cnt[ch] = mask.saturating_sub(1);
                } else {
                    self.tri_cnt[ch] += 1;
                }
                out
            }
            _ => 0,
        }
    }

    pub fn trigger_channel(&mut self, ch: usize) -> (bool, bool) {
        if ch >= 2 || !self.ch_enabled(ch) {
            return (false, false);
        }
        let wave_offset = self.step_wave(ch);
        self.dor[ch] = self.dhr[ch].wrapping_add(wave_offset) & 0x0FFF;
        let dma_en = (self.cr & (1 << (ch * 16 + 12))) != 0;
        if dma_en {
            if !self.dhr_fresh[ch] {
                self.sr |= 1 << (ch * 16 + 13); // DMAUDRx
            }
            self.dhr_fresh[ch] = false;
        }
        (true, dma_en)
    }

    pub fn on_timer_trgo(&mut self, timer_ch: u8, nvic: &mut super::Nvic) -> (bool, [bool; 2]) {
        let mut changed = false;
        let mut dma_reqs = [false; 2];
        for (ch, req_slot) in dma_reqs.iter_mut().enumerate() {
            if !self.ch_enabled(ch) || !self.ch_trig_enabled(ch) {
                continue;
            }
            let tsel = (self.cr >> (ch * 16 + 3)) & 0x07;
            let matched = matches!(
                (tsel, timer_ch),
                (0, 6) | (1, 8) | (1, 3) | (2, 7) | (3, 5) | (4, 2) | (5, 4)
            );
            if matched {
                let (c, d) = self.trigger_channel(ch);
                changed |= c;
                *req_slot = d;
                if (self.sr & (1 << (ch * 16 + 13))) != 0 && (self.cr & (1 << (ch * 16 + 13))) != 0
                {
                    nvic.pend(54); // TIM6_DAC
                }
            }
        }
        (changed, dma_reqs)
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
                        let _ = self.trigger_channel(ch);
                    }
                }
            }
            0x08 => {
                self.dhr[0] = (val & 0x0FFF) as u16;
                self.dhr_fresh[0] = true;
                self.maybe_latch(0);
            }
            0x0C => {
                self.dhr[0] = ((val >> 4) & 0x0FFF) as u16;
                self.dhr_fresh[0] = true;
                self.maybe_latch(0);
            }
            0x10 => {
                self.dhr[0] = (val & 0xFF) as u16;
                self.dhr_fresh[0] = true;
                self.maybe_latch(0);
            }
            0x14 => {
                self.dhr[1] = (val & 0x0FFF) as u16;
                self.dhr_fresh[1] = true;
                self.maybe_latch(1);
            }
            0x18 => {
                self.dhr[1] = ((val >> 4) & 0x0FFF) as u16;
                self.dhr_fresh[1] = true;
                self.maybe_latch(1);
            }
            0x1C => {
                self.dhr[1] = (val & 0xFF) as u16;
                self.dhr_fresh[1] = true;
                self.maybe_latch(1);
            }
            0x20 => {
                self.dhr[0] = (val & 0x0FFF) as u16;
                self.dhr[1] = ((val >> 16) & 0x0FFF) as u16;
                self.dhr_fresh = [true, true];
                self.maybe_latch(0);
                self.maybe_latch(1);
            }
            0x24 => {
                self.dhr[0] = ((val >> 4) & 0x0FFF) as u16;
                self.dhr[1] = ((val >> 20) & 0x0FFF) as u16;
                self.dhr_fresh = [true, true];
                self.maybe_latch(0);
                self.maybe_latch(1);
            }
            0x28 => {
                self.dhr[0] = (val & 0xFF) as u16;
                self.dhr[1] = ((val >> 8) & 0xFF) as u16;
                self.dhr_fresh = [true, true];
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
