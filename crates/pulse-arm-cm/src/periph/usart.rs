use std::collections::VecDeque;

use pulse_core::events::{EventKind, EventV2Buffer};

use super::{Nvic, Stm32Variant};

/// STM32F0 (`CR1/ISR/RDR/TDR`) & STM32F1 (`SR/DR/BRR/CR1`) USART
#[derive(Debug, Clone)]
pub struct Usart {
    pub channel: u8,
    pub irq_num: u8,
    pub variant: Stm32Variant,
    pub cr1: u32,
    pub cr2: u32,
    pub cr3: u32,
    pub brr: u32,
    pub gtpr: u32,
    pub isr: u32,
    pub rx_fifo: VecDeque<u16>,
    sr_read_armed: bool,
    pub cts_high: bool,
    pub pending_tx: VecDeque<u16>,
    pub cycle_accurate: bool,
    pub pclk_hz: u32,
    pub hclk_hz: u32,
    tx_shift: Option<(u16, u64)>,
    tx_hold: Option<u16>,
    idle_deadline: Option<u64>,
}

impl Usart {
    pub fn new(channel: u8, irq_num: u8, variant: Stm32Variant) -> Self {
        Self {
            channel,
            irq_num,
            variant,
            cr1: 0,
            cr2: 0,
            cr3: 0,
            brr: 0,
            gtpr: 0,
            isr: (1 << 7) | (1 << 6) | (1 << 21) | (1 << 22),
            rx_fifo: VecDeque::new(),
            sr_read_armed: false,
            cts_high: false,
            pending_tx: VecDeque::new(),
            cycle_accurate: false,
            pclk_hz: 16_000_000,
            hclk_hz: 16_000_000,
            tx_shift: None,
            tx_hold: None,
            idle_deadline: None,
        }
    }

    pub fn reset(&mut self) {
        let ca = self.cycle_accurate;
        let pclk = self.pclk_hz;
        let hclk = self.hclk_hz;
        *self = Self::new(self.channel, self.irq_num, self.variant);
        self.cycle_accurate = ca;
        self.pclk_hz = pclk;
        self.hclk_hz = hclk;
    }

    pub fn set_clocks(&mut self, pclk_hz: u32, hclk_hz: u32) {
        self.pclk_hz = pclk_hz.max(1);
        self.hclk_hz = hclk_hz.max(1);
    }

    /// 单帧传输所需 HCLK 周期数（cycle_accurate=false 或 BRR=0 返回 0，退化为即时模式）
    pub fn frame_cycles(&self) -> u64 {
        if !self.cycle_accurate {
            return 0;
        }
        let baud = self.baud_rate(self.pclk_hz);
        if baud == 0 {
            return 0;
        }
        let data_bits = if (self.cr1 & (1 << 12)) != 0 {
            9u64
        } else {
            8u64
        };
        let stop_bits = if ((self.cr2 >> 12) & 0x03) == 2 {
            2u64
        } else {
            1u64
        };
        let total_bits = 1u64 + data_bits + stop_bits;
        ((total_bits * (self.hclk_hz.max(1) as u64)) / (baud as u64)).max(1)
    }

    pub fn next_deadline(&self) -> u64 {
        let tx = self.tx_shift.map_or(u64::MAX, |(_, d)| d);
        let id = self.idle_deadline.unwrap_or(u64::MAX);
        tx.min(id)
    }

    pub fn sync(
        &mut self,
        now: u64,
        nvic: &mut Nvic,
        mut events: Option<(&mut EventV2Buffer, u64)>,
    ) {
        while let Some((word, done)) = self.tx_shift {
            if done > now {
                break;
            }
            self.tx_shift = None;
            if let Some((ref mut ev, frame_start)) = events {
                ev.push(
                    done.saturating_sub(frame_start) as u32,
                    EventKind::UartTx,
                    self.channel,
                    0,
                    word as u32,
                );
            }
            if let Some(next) = self.tx_hold.take() {
                let fc = self.frame_cycles().max(1);
                self.tx_shift = Some((next, done.saturating_add(fc)));
                self.isr |= 1 << 7; // TXE
                if (self.cr1 & (1 << 7)) != 0 {
                    nvic.pend(self.irq_num);
                }
            } else {
                self.isr |= (1 << 7) | (1 << 6); // TXE | TC
                if (self.cr1 & ((1 << 7) | (1 << 6))) != 0 {
                    nvic.pend(self.irq_num);
                }
            }
        }
        if let Some(id) = self.idle_deadline {
            if id <= now {
                self.idle_deadline = None;
                self.trigger_idle(nvic);
            }
        }
    }

    #[inline(always)]
    pub fn dmar_enabled(&self) -> bool {
        (self.cr3 & (1 << 6)) != 0
    }

    #[inline(always)]
    pub fn dmat_enabled(&self) -> bool {
        (self.cr3 & (1 << 7)) != 0
    }

    pub fn inject_rx(&mut self, byte: u8, nvic: &mut Nvic) -> bool {
        self.inject_rx9(byte as u16, nvic)
    }

    pub fn inject_rx9(&mut self, word: u16, nvic: &mut Nvic) -> bool {
        if self.rx_fifo.len() >= 64 {
            self.isr |= 1 << 3; // ORE
            if (self.cr3 & 1) != 0 || (self.cr1 & (1 << 5)) != 0 {
                nvic.pend(self.irq_num);
            }
            return false;
        }
        let data = if (self.cr1 & (1 << 12)) != 0 {
            word & 0x01FF
        } else {
            word & 0x00FF
        };
        self.rx_fifo.push_back(data);
        self.isr |= 1 << 5; // RXNE
        if (self.cr1 & (1 << 5)) != 0 {
            nvic.pend(self.irq_num);
        }
        true
    }

    pub fn inject_rx9_at(&mut self, word: u16, now: u64, nvic: &mut Nvic) -> bool {
        let ok = self.inject_rx9(word, nvic);
        if ok {
            let fc = self.frame_cycles();
            if fc > 0 {
                self.idle_deadline = Some(now.saturating_add(fc));
            }
        }
        ok
    }

    pub fn trigger_idle(&mut self, nvic: &mut Nvic) {
        self.isr |= 1 << 4; // IDLE
        if (self.cr1 & (1 << 4)) != 0 {
            nvic.pend(self.irq_num);
        }
    }

    pub fn inject_rx_error(&mut self, err_mask: u32, nvic: &mut Nvic) {
        let m = err_mask & 0x0F; // PE=1, FE=2, NE=4, ORE=8
        self.isr |= m;
        let pe_irq = (m & 1) != 0 && (self.cr1 & (1 << 8)) != 0;
        let err_irq = (m & 0x0E) != 0 && (self.cr3 & 1) != 0;
        if pe_irq || err_irq {
            nvic.pend(self.irq_num);
        }
    }

    pub fn set_cts(
        &mut self,
        high: bool,
        nvic: &mut Nvic,
        events: &mut EventV2Buffer,
        cycle_offset: u32,
    ) {
        if self.cts_high != high {
            self.isr |= 1 << 9; // CTS / CTSIF
            if (self.cr3 & (1 << 10)) != 0 {
                nvic.pend(self.irq_num);
            }
        }
        self.cts_high = high;
        if self.variant == Stm32Variant::F0 {
            if high {
                self.isr |= 1 << 10;
            } else {
                self.isr &= !(1 << 10);
            }
        }
        if !high {
            while let Some(word) = self.pending_tx.pop_front() {
                self.emit_tx_word(word, nvic, events, cycle_offset);
            }
        }
    }

    pub fn baud_rate(&self, pclk_hz: u32) -> u32 {
        if self.brr == 0 {
            return 0;
        }
        if (self.cr1 & (1 << 15)) != 0 {
            let div = ((self.brr & 0xFFF0) >> 1) | (self.brr & 0x07);
            pclk_hz.saturating_mul(2) / div.max(1)
        } else {
            pclk_hz / self.brr.max(1)
        }
    }

    fn pop_rx(&mut self) -> u32 {
        let w = self.rx_fifo.pop_front().unwrap_or(0);
        if self.rx_fifo.is_empty() {
            self.isr &= !(1 << 5);
        }
        if self.sr_read_armed {
            self.isr &= !0x1F; // clear IDLE | ORE | NE | FE | PE
            self.sr_read_armed = false;
        }
        w as u32
    }

    fn emit_tx_word(
        &mut self,
        word: u16,
        nvic: &mut Nvic,
        events: &mut EventV2Buffer,
        cycle_offset: u32,
    ) {
        events.push(
            cycle_offset,
            EventKind::UartTx,
            self.channel,
            0,
            word as u32,
        );
        self.isr |= (1 << 7) | (1 << 6);
        if (self.cr1 & ((1 << 7) | (1 << 6))) != 0 {
            nvic.pend(self.irq_num);
        }
    }

    fn push_tx_at(
        &mut self,
        val: u32,
        now: u64,
        nvic: &mut Nvic,
        events: &mut EventV2Buffer,
        cycle_offset: u32,
    ) {
        let word = if (self.cr1 & (1 << 12)) != 0 {
            (val & 0x01FF) as u16
        } else {
            (val & 0x00FF) as u16
        };
        if (self.cr3 & (1 << 9)) != 0 && self.cts_high {
            if self.pending_tx.len() < 64 {
                self.pending_tx.push_back(word);
            }
            self.isr &= !(1 << 6); // TC cleared while waiting for CTS
            return;
        }
        let fc = self.frame_cycles();
        if fc > 0 {
            self.isr &= !(1 << 6); // TC cleared until shift register drains
            if self.tx_shift.is_none() {
                self.tx_shift = Some((word, now.saturating_add(fc)));
                self.isr |= 1 << 7; // TXE stays set while holding register is free
                if (self.cr1 & (1 << 7)) != 0 {
                    nvic.pend(self.irq_num);
                }
            } else {
                self.tx_hold = Some(word);
                self.isr &= !(1 << 7); // TXE cleared while holding register is occupied
            }
            return;
        }
        self.emit_tx_word(word, nvic, events, cycle_offset);
    }

    pub fn peek32(&self, off: u32) -> u32 {
        let rx_front = self.rx_fifo.front().copied().unwrap_or(0) as u32;
        match self.variant {
            Stm32Variant::F0 => match off {
                0x00 => self.cr1,
                0x04 => self.cr2,
                0x08 => self.cr3,
                0x0C => self.brr,
                0x1C => self.isr,
                0x24 => rx_front,
                _ => 0,
            },
            Stm32Variant::F1 | Stm32Variant::F4 => match off {
                0x00 => self.isr & 0x3FF,
                0x04 => rx_front,
                0x08 => self.brr,
                0x0C => self.cr1,
                0x10 => self.cr2,
                0x14 => self.cr3,
                0x18 => self.gtpr,
                _ => 0,
            },
        }
    }

    pub fn read32(&mut self, off: u32) -> u32 {
        match self.variant {
            Stm32Variant::F0 => match off {
                0x00 => self.cr1,
                0x04 => self.cr2,
                0x08 => self.cr3,
                0x0C => self.brr,
                0x1C => self.isr,
                0x24 => self.pop_rx(),
                _ => 0,
            },
            Stm32Variant::F1 | Stm32Variant::F4 => match off {
                0x00 => {
                    self.sr_read_armed = true;
                    self.isr & 0x3FF // SR
                }
                0x04 => self.pop_rx(), // DR
                0x08 => self.brr,
                0x0C => self.cr1,
                0x10 => self.cr2,
                0x14 => self.cr3,
                0x18 => self.gtpr,
                _ => 0,
            },
        }
    }

    pub fn write32(
        &mut self,
        off: u32,
        val: u32,
        nvic: &mut Nvic,
        events: &mut EventV2Buffer,
        cycle_offset: u32,
    ) {
        self.write32_at(off, val, 0, nvic, events, cycle_offset);
    }

    pub fn write32_at(
        &mut self,
        off: u32,
        val: u32,
        now: u64,
        nvic: &mut Nvic,
        events: &mut EventV2Buffer,
        cycle_offset: u32,
    ) {
        match self.variant {
            Stm32Variant::F0 => match off {
                0x00 => {
                    self.cr1 = val;
                    if (val & (1 << 5)) != 0 && !self.rx_fifo.is_empty() {
                        nvic.pend(self.irq_num);
                    }
                    if (val & (1 << 7)) != 0 && (self.isr & (1 << 7)) != 0 {
                        nvic.pend(self.irq_num);
                    }
                }
                0x04 => self.cr2 = val,
                0x08 => self.cr3 = val,
                0x0C => self.brr = val & 0xFFFF,
                0x20 => {
                    self.isr &= !(val & 0x25F);
                }
                0x28 => self.push_tx_at(val, now, nvic, events, cycle_offset),
                _ => {}
            },
            Stm32Variant::F1 | Stm32Variant::F4 => match off {
                0x00 => {
                    // SR: rc_w0 on TC (bit6) / RXNE (bit5)
                    self.isr = (self.isr & !0x60) | (self.isr & val & 0x60);
                }
                0x04 => self.push_tx_at(val, now, nvic, events, cycle_offset), // DR write -> TX
                0x08 => self.brr = val & 0xFFFF,
                0x0C => {
                    self.cr1 = val;
                    if (val & (1 << 5)) != 0 && !self.rx_fifo.is_empty() {
                        nvic.pend(self.irq_num);
                    }
                    if (val & (1 << 7)) != 0 && (self.isr & (1 << 7)) != 0 {
                        nvic.pend(self.irq_num);
                    }
                }
                0x10 => self.cr2 = val,
                0x14 => self.cr3 = val,
                0x18 => self.gtpr = val,
                _ => {}
            },
        }
    }
}
