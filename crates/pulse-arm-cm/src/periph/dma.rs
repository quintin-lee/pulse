use super::{Nvic, Stm32Variant};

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
    pub is_dma2: bool,
    pub isr: u32,
    pub channels: [DmaChannel; 7],
    pending_channel: Option<usize>,
}

impl Dma1 {
    pub fn new(variant: Stm32Variant) -> Self {
        Self {
            variant,
            is_dma2: false,
            isr: 0,
            channels: [DmaChannel::default(); 7],
            pending_channel: None,
        }
    }

    pub fn new_f1_dma2() -> Self {
        Self {
            variant: Stm32Variant::F1,
            is_dma2: true,
            isr: 0,
            channels: [DmaChannel::default(); 7],
            pending_channel: None,
        }
    }

    pub fn reset(&mut self) {
        let is_dma2 = self.is_dma2;
        *self = Self::new(self.variant);
        self.is_dma2 = is_dma2;
    }

    #[inline]
    pub fn channel_count(&self) -> usize {
        if self.is_dma2 {
            5
        } else if self.variant == Stm32Variant::F1 {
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
            let irq = if self.is_dma2 {
                match ch {
                    0 => 56,
                    1 => 57,
                    2 => 58,
                    _ => 59,
                }
            } else {
                match self.variant {
                    Stm32Variant::F1 | Stm32Variant::F4 => 11 + ch as u8,
                    Stm32Variant::F0 => match ch {
                        0 => 9,
                        1 | 2 => 10,
                        _ => 11,
                    },
                }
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
        let circ = (self.streams[st].cr & (1 << 8)) != 0;
        let dbm = (self.streams[st].cr & (1 << 18)) != 0;
        // 硬件在单次传输完成后清零 EN 位（CIRC 或 DBM 模式下保持使能）
        if !circ && !dbm {
            self.streams[st].cr &= !1;
        }
        // DBM 模式下每次传输完成翻转 CT (bit 19)
        if dbm {
            self.streams[st].cr ^= 1 << 19;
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
