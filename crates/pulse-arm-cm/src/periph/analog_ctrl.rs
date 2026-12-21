use super::{Nvic, Stm32Variant};

/// EXTI 外部中断/事件控制器 (0x4001_0400..=0x4001_041F)
#[derive(Debug, Clone)]
pub struct Exti {
    pub variant: Stm32Variant,
    pub imr: u32,
    pub emr: u32,
    pub rtsr: u32,
    pub ftsr: u32,
    pub pr: u32,
}

impl Exti {
    pub fn new(variant: Stm32Variant) -> Self {
        Self {
            variant,
            imr: 0,
            emr: 0,
            rtsr: 0,
            ftsr: 0,
            pr: 0,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new(self.variant);
    }

    fn pend_line_irq(&self, line: u8, nvic: &mut Nvic) {
        match self.variant {
            Stm32Variant::F1 | Stm32Variant::F4 => match line {
                0..=4 => nvic.pend(6 + line),
                5..=9 => nvic.pend(23),
                10..=15 => nvic.pend(40),
                _ => {}
            },
            Stm32Variant::F0 => match line {
                0..=1 => nvic.pend(5),
                2..=3 => nvic.pend(6),
                4..=15 => nvic.pend(7),
                _ => {}
            },
        }
    }

    pub fn on_pin_change(
        &mut self,
        bank: u8,
        bit: u8,
        old_high: bool,
        new_high: bool,
        exticr: &[u32; 4],
        nvic: &mut Nvic,
    ) {
        if bit >= 16 || old_high == new_high {
            return;
        }
        let reg = exticr[(bit / 4) as usize];
        let selected_bank = ((reg >> ((bit % 4) * 4)) & 0x0F) as u8;
        if selected_bank != bank {
            return;
        }
        let m = 1u32 << bit;
        let rising = !old_high && new_high && (self.rtsr & m) != 0;
        let falling = old_high && !new_high && (self.ftsr & m) != 0;
        if rising || falling {
            self.pr |= m;
            if (self.imr & m) != 0 {
                self.pend_line_irq(bit, nvic);
            }
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.imr,
            0x04 => self.emr,
            0x08 => self.rtsr,
            0x0C => self.ftsr,
            0x10 => 0,
            0x14 => self.pr,
            _ => 0,
        }
    }

    pub fn write32(&mut self, off: u32, val: u32, nvic: &mut Nvic) {
        match off {
            0x00 => self.imr = val,
            0x04 => self.emr = val,
            0x08 => self.rtsr = val,
            0x0C => self.ftsr = val,
            0x10 => {
                // SWIER: 软件触发挂起（仅在 IMR 使能时触发）
                let trig = val & 0xFFFF;
                for bit in 0..16u8 {
                    let m = 1u32 << bit;
                    if (trig & m) != 0 && (self.imr & m) != 0 {
                        self.pr |= m;
                        self.pend_line_irq(bit, nvic);
                    }
                }
            }
            0x14 => self.pr &= !val,
            _ => {}
        }
    }
}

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

/// DMA1 单通道状态
#[derive(Debug, Clone, Copy, Default)]
pub struct DmaChannel {
    pub ccr: u32,
    pub cndtr: u32,
    pub cpar: u32,
    pub cmar: u32,
}

/// DMA1 控制器 (0x4002_0000..=0x4002_00FF，F0 为 5 通道 / F1 为 7 通道)
#[derive(Debug, Clone)]
pub struct Dma1 {
    pub variant: Stm32Variant,
    pub isr: u32,
    pub channels: [DmaChannel; 7],
    pending_channel: Option<usize>,
}

impl Dma1 {
    pub fn new(variant: Stm32Variant) -> Self {
        Self {
            variant,
            isr: 0,
            channels: [DmaChannel::default(); 7],
            pending_channel: None,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new(self.variant);
    }

    #[inline]
    pub fn channel_count(&self) -> usize {
        if self.variant == Stm32Variant::F1 {
            7
        } else {
            5
        }
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.isr,
            0x08..=0x90 => {
                let rel = off - 0x08;
                let ch = (rel / 0x14) as usize;
                let reg = rel % 0x14;
                if ch >= self.channel_count() {
                    return 0;
                }
                match reg {
                    0x00 => self.channels[ch].ccr,
                    0x04 => self.channels[ch].cndtr,
                    0x08 => self.channels[ch].cpar,
                    0x0C => self.channels[ch].cmar,
                    _ => 0,
                }
            }
            _ => 0,
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32) {
        match off {
            0x04 => self.isr &= !val,
            0x08..=0x90 => {
                let rel = off - 0x08;
                let ch = (rel / 0x14) as usize;
                let reg = rel % 0x14;
                if ch >= self.channel_count() {
                    return;
                }
                match reg {
                    0x00 => {
                        let prev_ccr = self.channels[ch].ccr;
                        self.channels[ch].ccr = val;
                        if (prev_ccr & 1) == 0 && (val & 1) != 0 && self.channels[ch].cndtr > 0 {
                            self.pending_channel = Some(ch);
                        }
                    }
                    0x04 => self.channels[ch].cndtr = val & 0xFFFF,
                    0x08 => self.channels[ch].cpar = val,
                    0x0C => self.channels[ch].cmar = val,
                    _ => {}
                }
            }
            _ => {}
        }
    }

    pub fn take_pending_channel(&mut self) -> Option<usize> {
        self.pending_channel.take()
    }

    pub fn complete_channel(&mut self, ch: usize, nvic: &mut Nvic) {
        if ch >= self.channel_count() {
            return;
        }
        self.isr |= 0x07u32 << (ch * 4);
        if (self.channels[ch].ccr & (1 << 1)) != 0 {
            let irq = match self.variant {
                Stm32Variant::F1 | Stm32Variant::F4 => 11 + ch as u8,
                Stm32Variant::F0 => match ch {
                    0 => 9,
                    1 | 2 => 10,
                    _ => 11,
                },
            };
            nvic.pend(irq);
        }
    }
}

/// STM32F4 DMA2 单流状态（Stream 0..7，偏移 0x10 + st * 0x18）
#[derive(Debug, Clone, Copy, Default)]
pub struct Dma2Stream {
    pub cr: u32,
    pub ndtr: u32,
    pub par: u32,
    pub m0ar: u32,
    pub m1ar: u32,
    pub fcr: u32,
}

/// STM32F407 DMA1/DMA2 控制器 (DMA1: 0x4002_6000, DMA2: 0x4002_6400，8 Stream)
#[derive(Debug, Clone)]
pub struct Dma2 {
    pub is_dma1: bool,
    pub lisr: u32,
    pub hisr: u32,
    pub streams: [Dma2Stream; 8],
    pending_stream: Option<usize>,
}

impl Default for Dma2 {
    fn default() -> Self {
        Self::new()
    }
}

impl Dma2 {
    pub fn new() -> Self {
        Self::new_with_kind(false)
    }

    pub fn new_dma1() -> Self {
        Self::new_with_kind(true)
    }

    pub fn new_with_kind(is_dma1: bool) -> Self {
        Self {
            is_dma1,
            lisr: 0,
            hisr: 0,
            streams: [Dma2Stream::default(); 8],
            pending_stream: None,
        }
    }

    pub fn reset(&mut self) {
        let is_dma1 = self.is_dma1;
        *self = Self::new_with_kind(is_dma1);
    }

    fn flag_shift(stream: usize) -> u32 {
        match stream & 3 {
            0 => 0,
            1 => 6,
            2 => 16,
            _ => 22,
        }
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.lisr,
            0x04 => self.hisr,
            0x10..=0xCC => {
                let rel = off - 0x10;
                let st = (rel / 0x18) as usize;
                let reg = rel % 0x18;
                if st >= 8 {
                    return 0;
                }
                match reg {
                    0x00 => self.streams[st].cr,
                    0x04 => self.streams[st].ndtr,
                    0x08 => self.streams[st].par,
                    0x0C => self.streams[st].m0ar,
                    0x10 => self.streams[st].m1ar,
                    0x14 => self.streams[st].fcr,
                    _ => 0,
                }
            }
            _ => 0,
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32) {
        match off {
            0x08 => self.lisr &= !val,
            0x0C => self.hisr &= !val,
            0x10..=0xCC => {
                let rel = off - 0x10;
                let st = (rel / 0x18) as usize;
                let reg = rel % 0x18;
                if st >= 8 {
                    return;
                }
                match reg {
                    0x00 => {
                        let prev = self.streams[st].cr;
                        self.streams[st].cr = val;
                        if (prev & 1) == 0 && (val & 1) != 0 && self.streams[st].ndtr > 0 {
                            self.pending_stream = Some(st);
                        }
                    }
                    0x04 => self.streams[st].ndtr = val & 0xFFFF,
                    0x08 => self.streams[st].par = val,
                    0x0C => self.streams[st].m0ar = val,
                    0x10 => self.streams[st].m1ar = val,
                    0x14 => self.streams[st].fcr = val,
                    _ => {}
                }
            }
            _ => {}
        }
    }

    pub fn take_pending_stream(&mut self) -> Option<usize> {
        self.pending_stream.take()
    }

    pub fn complete_stream(&mut self, st: usize, nvic: &mut Nvic) {
        if st >= 8 {
            return;
        }
        // TCIF (bit 5) | HTIF (bit 4) within stream's 6-bit group
        let mask = 0x30u32 << Self::flag_shift(st);
        if st < 4 {
            self.lisr |= mask;
        } else {
            self.hisr |= mask;
        }
        // 硬件在单次传输完成后清零 EN 位
        if (self.streams[st].cr & (1 << 8)) == 0 {
            self.streams[st].cr &= !1;
        }
        // TCIE (bit 4)
        if (self.streams[st].cr & (1 << 4)) != 0 {
            let irq = if self.is_dma1 {
                match st {
                    0..=6 => 11 + st as u8,
                    7 => 47,
                    _ => return,
                }
            } else {
                match st {
                    0..=4 => 56 + st as u8,
                    5..=7 => 68 + (st - 5) as u8,
                    _ => return,
                }
            };
            nvic.pend(irq);
        }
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
