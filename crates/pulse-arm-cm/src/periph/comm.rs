use std::collections::VecDeque;

use pulse_core::events::{EventKind, EventV2Buffer};
use pulse_core::i2c_bus::I2cSlaveBus;

use super::{Nvic, Stm32Variant};

/// 双向 I2C 控制器（支持 STM32F0 CR2/ISR/RXDR/TXDR/TIMINGR 与 STM32F1/F4 CR1/OAR/DR/SR1/SR2/CCR/TRISE，
/// 同步推送 EventKind::I2cTx 并直连虚拟 I2C 从机总线）
#[derive(Debug)]
pub struct I2c1 {
    pub variant: Stm32Variant,
    pub channel: u8,
    pub irq_num: u8,
    pub cr1: u32,
    pub cr2: u32,
    pub oar1: u32,
    pub oar2: u32,
    pub ccr: u32,
    pub trise: u32,
    pub timingr: u32,
    pub target_addr: u16,
    last_dr_byte: Option<u8>,
    tx_start: bool,
    busy: bool,
    pub read_mode: bool,
    pub rx_fifo: VecDeque<u8>,
    pub bus: I2cSlaveBus,
}

pub type I2c = I2c1;

impl I2c1 {
    pub fn new(variant: Stm32Variant) -> Self {
        let irq = if variant == Stm32Variant::F0 { 23 } else { 31 };
        Self::new_channel(variant, 1, irq)
    }

    pub fn new_channel(variant: Stm32Variant, channel: u8, irq_num: u8) -> Self {
        Self {
            variant,
            channel,
            irq_num,
            cr1: 0,
            cr2: 0,
            oar1: 0,
            oar2: 0,
            ccr: 0,
            trise: 0x0002,
            timingr: 0,
            target_addr: 0x3C,
            last_dr_byte: None,
            tx_start: false,
            busy: false,
            read_mode: false,
            rx_fifo: VecDeque::new(),
            bus: I2cSlaveBus::default(),
        }
    }

    pub fn reset(&mut self) {
        self.cr1 = 0;
        self.cr2 = 0;
        self.oar1 = 0;
        self.oar2 = 0;
        self.ccr = 0;
        self.trise = 0x0002;
        self.timingr = 0;
        self.target_addr = 0x3C;
        self.last_dr_byte = None;
        self.tx_start = false;
        self.busy = false;
        self.read_mode = false;
        self.rx_fifo.clear();
        self.bus.reset_protocol();
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match (self.variant, off) {
            (Stm32Variant::F0, 0x00) => self.cr1,
            (Stm32Variant::F0, 0x04) => self.cr2,
            (Stm32Variant::F0, 0x08) => self.oar1,
            (Stm32Variant::F0, 0x0C) => self.oar2,
            (Stm32Variant::F0, 0x10) => self.timingr,
            // TXE (0) | TXIS (1) | RXNE (2) | TC (6)
            (Stm32Variant::F0, 0x18) => {
                let rxne = if !self.rx_fifo.is_empty() { 1 << 2 } else { 0 };
                (1 << 0) | (1 << 1) | (1 << 6) | rxne
            }
            (Stm32Variant::F0, 0x24) => self.rx_fifo.front().copied().unwrap_or(0) as u32,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x00) => self.cr1,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x04) => self.cr2,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x08) => self.oar1,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x0C) => self.oar2,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x10) => {
                self.rx_fifo.front().copied().unwrap_or(0) as u32
            }
            // SB (0) | ADDR (1) | BTF (2) | RXNE (6) | TXE (7)
            (Stm32Variant::F1 | Stm32Variant::F4, 0x14) => {
                let rxne = if !self.rx_fifo.is_empty() || self.read_mode {
                    1 << 6
                } else {
                    0
                };
                0x87 | rxne
            }
            (Stm32Variant::F1 | Stm32Variant::F4, 0x18) if self.busy => 0x03, // MSL | BUSY
            (Stm32Variant::F1 | Stm32Variant::F4, 0x1C) => self.ccr,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x20) => self.trise,
            _ => 0,
        }
    }

    pub fn read32(&mut self, off: u32) -> u32 {
        match (self.variant, off) {
            (Stm32Variant::F0, 0x24) | (Stm32Variant::F1 | Stm32Variant::F4, 0x10) => {
                if let Some(b) = self.rx_fifo.pop_front() {
                    b as u32
                } else if self.read_mode {
                    self.bus.read_byte(self.target_addr) as u32
                } else {
                    0
                }
            }
            _ => self.peek32(off),
        }
    }

    pub fn write32(&mut self, off: u32, val: u32, events: &mut EventV2Buffer, cycle_offset: u32) {
        let mut dummy_nvic = Nvic::new();
        self.write32_with_irq(off, val, &mut dummy_nvic, events, cycle_offset);
    }

    pub fn write32_with_irq(
        &mut self,
        off: u32,
        val: u32,
        nvic: &mut Nvic,
        events: &mut EventV2Buffer,
        cycle_offset: u32,
    ) {
        match (self.variant, off) {
            (Stm32Variant::F0, 0x00) => self.cr1 = val,
            (Stm32Variant::F0, 0x04) => {
                self.cr2 = val;
                let addr7 = ((val >> 1) & 0x7F) as u16;
                if addr7 != 0 {
                    self.target_addr = addr7;
                }
                if (val & (1 << 13)) != 0 {
                    let rd_wrn = (val & (1 << 10)) != 0;
                    if rd_wrn {
                        let nbytes = ((val >> 16) & 0xFF).clamp(1, 64) as usize;
                        self.read_mode = true;
                        self.tx_start = false;
                        self.rx_fifo.clear();
                        self.bus.begin_read(self.target_addr);
                        for _ in 0..nbytes {
                            let b = self.bus.read_byte(self.target_addr);
                            self.rx_fifo.push_back(b);
                        }
                        if (self.cr1 & (1 << 2)) != 0 {
                            nvic.pend(self.irq_num);
                        }
                    } else {
                        self.read_mode = false;
                        self.tx_start = true;
                        self.bus.begin_write(self.target_addr);
                        if (self.cr1 & (1 << 1)) != 0 {
                            nvic.pend(self.irq_num);
                        }
                    }
                }
            }
            (Stm32Variant::F0, 0x08) => self.oar1 = val,
            (Stm32Variant::F0, 0x0C) => self.oar2 = val,
            (Stm32Variant::F0, 0x10) => self.timingr = val,
            (Stm32Variant::F0, 0x1C) => {} // ICR W1C
            (Stm32Variant::F0, 0x28) => {
                let mark = if self.tx_start {
                    self.tx_start = false;
                    0x100
                } else {
                    0
                };
                let b = (val & 0xFF) as u8;
                self.bus.write_byte(self.target_addr, b);
                events.push(
                    cycle_offset,
                    EventKind::I2cTx,
                    self.channel,
                    self.target_addr,
                    (b as u32) | mark,
                );
                if (self.cr1 & (1 << 1)) != 0 {
                    nvic.pend(self.irq_num);
                }
            }
            (Stm32Variant::F1 | Stm32Variant::F4, 0x00) => {
                // 真实 STM32 硬件在发出 STOP 后自动清零 CR1.STOP (bit 9)，避免后续 `CR1 |= START` 误带 STOP
                self.cr1 = val & !(1 << 9);
                if (val & (1 << 9)) != 0 {
                    self.last_dr_byte = None;
                    self.read_mode = false;
                    self.busy = false;
                }
                if (val & (1 << 8)) != 0 {
                    self.last_dr_byte = None;
                    self.tx_start = true;
                    self.read_mode = false;
                    self.busy = true;
                    if (self.cr2 & (1 << 9)) != 0 {
                        nvic.pend(self.irq_num);
                    }
                }
            }
            (Stm32Variant::F1 | Stm32Variant::F4, 0x04) => self.cr2 = val,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x08) => self.oar1 = val,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x0C) => self.oar2 = val,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x10) => {
                let b = (val & 0xFF) as u8;
                // F1 在写 DR 地址帧时先捕获 7-bit 目标地址与读写方向，随后硬件清零 CR1.START (bit 8)
                if self.last_dr_byte.is_none() && (self.cr1 & (1 << 8)) != 0 {
                    self.cr1 &= !(1 << 8);
                    let addr7 = (b >> 1) as u16;
                    if addr7 != 0 {
                        self.target_addr = addr7;
                    }
                    self.last_dr_byte = Some(b);
                    if (b & 1) != 0 {
                        self.read_mode = true;
                        self.tx_start = false;
                        self.rx_fifo.clear();
                        self.bus.begin_read(self.target_addr);
                        let first = self.bus.read_byte(self.target_addr);
                        self.rx_fifo.push_back(first);
                    } else {
                        self.read_mode = false;
                        self.bus.begin_write(self.target_addr);
                    }
                } else {
                    let mark = if self.tx_start {
                        self.tx_start = false;
                        0x100
                    } else {
                        0
                    };
                    self.bus.write_byte(self.target_addr, b);
                    events.push(
                        cycle_offset,
                        EventKind::I2cTx,
                        self.channel,
                        self.target_addr,
                        (b as u32) | mark,
                    );
                }
                if (self.cr2 & (1 << 9)) != 0 {
                    nvic.pend(self.irq_num);
                }
            }
            (Stm32Variant::F1 | Stm32Variant::F4, 0x1C) => self.ccr = val,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x20) => self.trise = val,
            _ => {}
        }
    }
}

/// SPI 主机控制器（含 CRC 与 I2S 配置寄存器）
#[derive(Debug, Clone)]
pub struct Spi {
    pub channel: u8,
    pub irq: u8,
    pub cr1: u32,
    pub cr2: u32,
    pub sr: u32,
    pub rx_data: u16,
    pub crcpr: u32,
    pub rxcrcr: u32,
    pub txcrcr: u32,
    pub i2scfgr: u32,
    pub i2spr: u32,
    pub rx_fifo: VecDeque<u8>,
}

impl Spi {
    pub fn new(channel: u8, irq: u8) -> Self {
        Self {
            channel,
            irq,
            cr1: 0,
            cr2: 0,
            sr: 0x0002, // TXE = 1
            rx_data: 0x00FF,
            crcpr: 0x0007,
            rxcrcr: 0,
            txcrcr: 0,
            i2scfgr: 0,
            i2spr: 0x0002,
            rx_fifo: VecDeque::new(),
        }
    }

    pub fn reset(&mut self) {
        self.cr1 = 0;
        self.cr2 = 0;
        self.sr = 0x0002;
        self.rx_data = 0x00FF;
        self.crcpr = 0x0007;
        self.rxcrcr = 0;
        self.txcrcr = 0;
        self.i2scfgr = 0;
        self.i2spr = 0x0002;
        self.rx_fifo.clear();
    }

    pub fn inject_rx(&mut self, byte: u8) {
        if self.rx_fifo.len() < 128 {
            self.rx_fifo.push_back(byte);
        }
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.cr1,
            0x04 => self.cr2,
            0x08 => self.sr,
            0x0C => self.rx_data as u32,
            0x10 => self.crcpr,
            0x14 => self.rxcrcr,
            0x18 => self.txcrcr,
            0x1C => self.i2scfgr,
            0x20 => self.i2spr,
            _ => 0,
        }
    }

    pub fn read32(&mut self, off: u32) -> u32 {
        match off {
            0x0C => {
                self.sr &= !1; // 读 DR 清除 RXNE
                self.rx_data as u32
            }
            _ => self.peek32(off),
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
        match off {
            0x00 => self.cr1 = val,
            0x04 => self.cr2 = val,
            0x0C => {
                events.push(
                    cycle_offset,
                    EventKind::SpiXfer,
                    self.channel,
                    0,
                    val & 0xFFFF,
                );
                self.rx_data = self.rx_fifo.pop_front().map(u16::from).unwrap_or(0xFF);
                self.sr |= 0x0003; // RXNE | TXE
                if (self.cr2 & ((1 << 6) | (1 << 7))) != 0 {
                    nvic.pend(self.irq);
                }
            }
            0x10 => self.crcpr = val & 0xFFFF,
            0x1C => self.i2scfgr = val,
            0x20 => self.i2spr = val,
            _ => {}
        }
    }
}
