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
    pub rx_fifo: VecDeque<u8>,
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
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new(self.channel, self.irq_num, self.variant);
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
        if self.rx_fifo.len() >= 64 {
            return false;
        }
        self.rx_fifo.push_back(byte);
        self.isr |= 1 << 5; // RXNE
        if (self.cr1 & (1 << 5)) != 0 {
            nvic.pend(self.irq_num);
        }
        true
    }

    fn pop_rx(&mut self) -> u32 {
        let b = self.rx_fifo.pop_front().unwrap_or(0);
        if self.rx_fifo.is_empty() {
            self.isr &= !(1 << 5);
        }
        b as u32
    }

    fn push_tx(
        &mut self,
        val: u32,
        nvic: &mut Nvic,
        events: &mut EventV2Buffer,
        cycle_offset: u32,
    ) {
        let byte = (val & 0xFF) as u8;
        events.push(
            cycle_offset,
            EventKind::UartTx,
            self.channel,
            0,
            byte as u32,
        );
        self.isr |= (1 << 7) | (1 << 6);
        if (self.cr1 & ((1 << 7) | (1 << 6))) != 0 {
            nvic.pend(self.irq_num);
        }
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
                0x00 => self.isr & 0x3FF, // SR
                0x04 => self.pop_rx(),    // DR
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
                    if (val & (1 << 6)) != 0 {
                        self.isr &= !(1 << 6);
                    }
                    self.isr &= !(val & 0x0F);
                }
                0x28 => self.push_tx(val, nvic, events, cycle_offset),
                _ => {}
            },
            Stm32Variant::F1 | Stm32Variant::F4 => match off {
                0x00 => {
                    // SR: rc_w0 on TC (bit6) / RXNE (bit5)
                    self.isr = (self.isr & !0x60) | (self.isr & val & 0x60);
                }
                0x04 => self.push_tx(val, nvic, events, cycle_offset), // DR write -> TX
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
