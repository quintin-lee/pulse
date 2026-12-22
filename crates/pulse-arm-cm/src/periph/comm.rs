use std::collections::VecDeque;

use pulse_core::events::{EventKind, EventV2Buffer};
use pulse_core::i2c_bus::I2cSlaveBus;

use super::{Nvic, Stm32Variant};

#[derive(Debug, Clone, Copy)]
enum PendingI2cOp {
    Start {
        done_cycle: u64,
    },
    Addr7 {
        byte: u8,
        done_cycle: u64,
    },
    TxByte {
        byte: u8,
        mark: u32,
        done_cycle: u64,
    },
}

#[derive(Debug, Clone, Copy)]
struct PendingSpiXfer {
    tx_word: u16,
    rx_word: u16,
    is_16bit: bool,
    crcen: bool,
    crcnext: bool,
    done_cycle: u64,
}

/// 双向 I2C 控制器（支持 STM32F0 CR2/ISR/RXDR/TXDR/TIMINGR 与 STM32F1/F4 CR1/OAR/DR/SR1/SR2/CCR/TRISE，
/// 同步推送 EventKind::I2cTx 并直连虚拟 I2C 从机总线）
#[derive(Debug)]
pub struct I2c1 {
    pub variant: Stm32Variant,
    pub channel: u8,
    pub irq_num: u8,
    pub err_irq_num: u8,
    pub cr1: u32,
    pub cr2: u32,
    pub oar1: u32,
    pub oar2: u32,
    pub ccr: u32,
    pub trise: u32,
    pub timingr: u32,
    pub sr1: u32,
    pub sr2: u32,
    pub f0_isr: u32,
    sr1_read_armed: bool,
    addr10_pending: bool,
    pub strict_ack: bool,
    pub pec: u8,
    pub target_addr: u16,
    last_dr_byte: Option<u8>,
    tx_start: bool,
    busy: bool,
    pub read_mode: bool,
    pub rx_fifo: VecDeque<u8>,
    pub bus: I2cSlaveBus,
    pub cycle_accurate: bool,
    pub bus_div: u32,
    pending_op: Option<PendingI2cOp>,
}

pub type I2c = I2c1;

impl I2c1 {
    pub fn new(variant: Stm32Variant) -> Self {
        let irq = if variant == Stm32Variant::F0 { 23 } else { 31 };
        Self::new_channel(variant, 1, irq)
    }

    pub fn new_channel(variant: Stm32Variant, channel: u8, irq_num: u8) -> Self {
        let err_irq_num = if variant == Stm32Variant::F0 {
            irq_num
        } else {
            match channel {
                1 => 32,
                2 => 34,
                _ => 73,
            }
        };
        Self {
            variant,
            channel,
            irq_num,
            err_irq_num,
            cr1: 0,
            cr2: 0,
            oar1: 0,
            oar2: 0,
            ccr: 0,
            trise: 0x0002,
            timingr: 0,
            sr1: 0,
            sr2: 0,
            f0_isr: (1 << 0) | (1 << 1) | (1 << 6),
            sr1_read_armed: false,
            addr10_pending: false,
            strict_ack: false,
            pec: 0,
            target_addr: 0x3C,
            last_dr_byte: None,
            tx_start: false,
            busy: false,
            read_mode: false,
            rx_fifo: VecDeque::new(),
            bus: I2cSlaveBus::default(),
            cycle_accurate: false,
            bus_div: 1,
            pending_op: None,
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
        self.sr1 = 0;
        self.sr2 = 0;
        self.f0_isr = (1 << 0) | (1 << 1) | (1 << 6);
        self.sr1_read_armed = false;
        self.addr10_pending = false;
        self.pec = 0;
        self.target_addr = 0x3C;
        self.last_dr_byte = None;
        self.tx_start = false;
        self.busy = false;
        self.read_mode = false;
        self.rx_fifo.clear();
        self.pending_op = None;
        self.bus.reset_protocol();
    }

    /// 单个 SCL 时钟周期对应的 HCLK 周期数（cycle_accurate=false 或 CCR/TIMINGR=0 返回 0，退化为即时模式）
    pub fn scl_cycles(&self) -> u64 {
        if !self.cycle_accurate {
            return 0;
        }
        match self.variant {
            Stm32Variant::F1 | Stm32Variant::F4 => {
                let ccr = (self.ccr & 0x0FFF) as u64;
                if ccr == 0 {
                    return 0;
                }
                (ccr * 2 * self.bus_div.max(1) as u64).max(1)
            }
            Stm32Variant::F0 => {
                if self.timingr == 0 {
                    return 0;
                }
                let presc = (((self.timingr >> 28) & 0xF) + 1) as u64;
                let scll = ((self.timingr & 0xFF) + 1) as u64;
                let sclh = (((self.timingr >> 8) & 0xFF) + 1) as u64;
                (presc * (scll + sclh) * self.bus_div.max(1) as u64).max(1)
            }
        }
    }

    pub fn next_deadline(&self) -> u64 {
        match self.pending_op {
            Some(PendingI2cOp::Start { done_cycle })
            | Some(PendingI2cOp::Addr7 { done_cycle, .. })
            | Some(PendingI2cOp::TxByte { done_cycle, .. }) => done_cycle,
            None => u64::MAX,
        }
    }

    pub fn sync(
        &mut self,
        now: u64,
        nvic: &mut Nvic,
        mut events: Option<(&mut EventV2Buffer, u64)>,
    ) {
        let Some(op) = self.pending_op else {
            return;
        };
        let done = match op {
            PendingI2cOp::Start { done_cycle }
            | PendingI2cOp::Addr7 { done_cycle, .. }
            | PendingI2cOp::TxByte { done_cycle, .. } => done_cycle,
        };
        if done > now {
            return;
        }
        self.pending_op = None;
        match op {
            PendingI2cOp::Start { .. } => {
                self.sr1 = 1; // EV5: SB
                self.sr2 = 0x03; // MSL | BUSY
                if (self.cr2 & (1 << 9)) != 0 {
                    nvic.pend(self.irq_num);
                }
            }
            PendingI2cOp::Addr7 { byte, .. } => {
                let addr7 = (byte >> 1) as u16;
                if self.strict_ack && !self.bus.has_slave(addr7) {
                    self.sr1 |= 1 << 10; // AF
                    if (self.cr2 & (1 << 8)) != 0 {
                        nvic.pend(self.err_irq_num);
                    }
                    return;
                }
                if addr7 != 0 {
                    self.target_addr = addr7;
                }
                if (self.cr1 & (1 << 5)) != 0 {
                    self.pec = Self::crc8_smbus(self.pec, byte);
                }
                self.last_dr_byte = Some(byte);
                self.sr1 |= 1 << 1; // EV6: ADDR
                if (byte & 1) != 0 {
                    self.read_mode = true;
                    self.tx_start = false;
                    self.sr2 &= !(1 << 2); // TRA=0
                    self.sr1 |= 1 << 6; // RXNE
                    self.rx_fifo.clear();
                    self.bus.begin_read(self.target_addr);
                    let first = self.bus.read_byte(self.target_addr);
                    self.rx_fifo.push_back(first);
                } else {
                    self.read_mode = false;
                    self.sr2 |= 1 << 2; // TRA=1
                    self.sr1 |= 1 << 7; // TXE
                    self.bus.begin_write(self.target_addr);
                }
                if (self.cr2 & (1 << 9)) != 0 {
                    nvic.pend(self.irq_num);
                }
            }
            PendingI2cOp::TxByte { byte, mark, .. } => {
                self.bus.write_byte(self.target_addr, byte);
                if let Some((ref mut ev, frame_start)) = events {
                    ev.push(
                        done.saturating_sub(frame_start) as u32,
                        EventKind::I2cTx,
                        self.channel,
                        self.target_addr,
                        (byte as u32) | mark,
                    );
                }
                if self.variant == Stm32Variant::F0 {
                    self.f0_isr |= (1 << 0) | (1 << 1) | (1 << 6); // TXE | TXIS | TC
                    if (self.cr1 & (1 << 1)) != 0 {
                        nvic.pend(self.irq_num);
                    }
                } else {
                    self.sr1 |= (1 << 7) | (1 << 2); // EV8/EV8_2: TXE | BTF
                    if (self.cr2 & ((1 << 9) | (1 << 10))) != 0 {
                        nvic.pend(self.irq_num);
                    }
                }
            }
        }
    }

    fn crc8_smbus(mut crc: u8, byte: u8) -> u8 {
        crc ^= byte;
        for _ in 0..8 {
            crc = if (crc & 0x80) != 0 {
                (crc << 1) ^ 0x07
            } else {
                crc << 1
            };
        }
        crc
    }

    pub fn inject_slave_rx(&mut self, addr7: u8, bytes: &[u8], nvic: &mut Nvic) -> bool {
        let a = addr7 & 0x7F;
        let match1 = ((self.oar1 >> 1) & 0x7F) as u8 == a;
        let match2 = (self.oar2 & 1) != 0 && ((self.oar2 >> 1) & 0x7F) as u8 == a;
        if !match1 && !match2 {
            return false;
        }
        for &b in bytes {
            if self.rx_fifo.len() < 64 {
                self.rx_fifo.push_back(b);
            }
        }
        self.sr1 |= (1 << 1) | (1 << 6) | (1 << 4); // ADDR | RXNE | STOPF
        self.sr2 = 0x02; // BUSY, MSL=0
        if (self.cr2 & (1 << 9)) != 0 {
            nvic.pend(self.irq_num);
        }
        true
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match (self.variant, off) {
            (Stm32Variant::F0, 0x00) => self.cr1,
            (Stm32Variant::F0, 0x04) => self.cr2,
            (Stm32Variant::F0, 0x08) => self.oar1,
            (Stm32Variant::F0, 0x0C) => self.oar2,
            (Stm32Variant::F0, 0x10) => self.timingr,
            (Stm32Variant::F0, 0x18) => {
                let rxne = if !self.rx_fifo.is_empty() { 1 << 2 } else { 0 };
                self.f0_isr | rxne
            }
            (Stm32Variant::F0, 0x24) => self.rx_fifo.front().copied().unwrap_or(0) as u32,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x00) => self.cr1,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x04) => self.cr2,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x08) => self.oar1,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x0C) => self.oar2,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x10) => {
                self.rx_fifo.front().copied().unwrap_or(0) as u32
            }
            (Stm32Variant::F1 | Stm32Variant::F4, 0x14) => self.sr1,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x18) => {
                (self.sr2 & 0xFF) | ((self.pec as u32) << 8)
            }
            (Stm32Variant::F1 | Stm32Variant::F4, 0x1C) => self.ccr,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x20) => self.trise,
            _ => 0,
        }
    }

    pub fn read32(&mut self, off: u32) -> u32 {
        match (self.variant, off) {
            (Stm32Variant::F0, 0x24) => {
                if let Some(b) = self.rx_fifo.pop_front() {
                    b as u32
                } else if self.read_mode {
                    self.bus.read_byte(self.target_addr) as u32
                } else {
                    0
                }
            }
            (Stm32Variant::F1 | Stm32Variant::F4, 0x10) => {
                let b = if let Some(b) = self.rx_fifo.pop_front() {
                    b
                } else if self.read_mode {
                    self.bus.read_byte(self.target_addr)
                } else {
                    0
                };
                if (self.cr1 & (1 << 5)) != 0 {
                    self.pec = Self::crc8_smbus(self.pec, b);
                }
                if self.rx_fifo.is_empty() && !self.read_mode {
                    self.sr1 &= !(1 << 6); // RXNE
                }
                b as u32
            }
            (Stm32Variant::F1 | Stm32Variant::F4, 0x14) => {
                self.sr1_read_armed = true;
                self.sr1
            }
            (Stm32Variant::F1 | Stm32Variant::F4, 0x18) => {
                if self.sr1_read_armed {
                    self.sr1 &= !(1 << 1); // reading SR1 then SR2 clears ADDR
                    self.sr1_read_armed = false;
                }
                (self.sr2 & 0xFF) | ((self.pec as u32) << 8)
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
        self.write32_with_irq_at(off, val, 0, nvic, events, cycle_offset);
    }

    pub fn write32_with_irq_at(
        &mut self,
        off: u32,
        val: u32,
        now: u64,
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
                    if self.strict_ack && !self.bus.has_slave(self.target_addr) {
                        self.f0_isr |= 1 << 4; // NACKF
                        if (self.cr1 & (1 << 4)) != 0 {
                            nvic.pend(self.irq_num);
                        }
                    } else if rd_wrn {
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
            (Stm32Variant::F0, 0x1C) => self.f0_isr &= !val, // ICR W1C
            (Stm32Variant::F0, 0x28) => {
                let mark = if self.tx_start {
                    self.tx_start = false;
                    0x100
                } else {
                    0
                };
                let b = (val & 0xFF) as u8;
                let sc = self.scl_cycles();
                if sc > 0 {
                    self.f0_isr &= !((1 << 1) | (1 << 6)); // clear TXIS | TC
                    self.pending_op = Some(PendingI2cOp::TxByte {
                        byte: b,
                        mark,
                        done_cycle: now.saturating_add(9 * sc),
                    });
                    return;
                }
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
                self.cr1 = val & !((1 << 9) | (1 << 12));
                if (val & (1 << 12)) != 0 && (val & (1 << 5)) != 0 {
                    let pec = self.pec;
                    self.bus.write_byte(self.target_addr, pec);
                    events.push(
                        cycle_offset,
                        EventKind::I2cTx,
                        self.channel,
                        self.target_addr,
                        pec as u32,
                    );
                    self.pec = 0;
                }
                if (val & (1 << 9)) != 0 {
                    self.last_dr_byte = None;
                    self.addr10_pending = false;
                    self.read_mode = false;
                    self.busy = false;
                    self.pending_op = None;
                    self.sr1 &= !0x00CF;
                    self.sr2 &= !0x0007;
                }
                if (val & (1 << 8)) != 0 {
                    self.last_dr_byte = None;
                    self.addr10_pending = false;
                    self.tx_start = true;
                    self.read_mode = false;
                    self.busy = true;
                    self.pec = 0;
                    let sc = self.scl_cycles();
                    if sc > 0 {
                        self.sr1 &= !1; // SB pending until 1 SCL cycle
                        self.sr2 = 0x03; // MSL | BUSY
                        self.pending_op = Some(PendingI2cOp::Start {
                            done_cycle: now.saturating_add(sc),
                        });
                    } else {
                        self.sr1 = 1; // EV5: SB
                        self.sr2 = 0x03; // MSL | BUSY
                        if (self.cr2 & (1 << 9)) != 0 {
                            nvic.pend(self.irq_num);
                        }
                    }
                }
            }
            (Stm32Variant::F1 | Stm32Variant::F4, 0x04) => self.cr2 = val,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x08) => self.oar1 = val,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x0C) => self.oar2 = val,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x10) => {
                let b = (val & 0xFF) as u8;
                if self.addr10_pending {
                    self.target_addr |= b as u16;
                    self.addr10_pending = false;
                    self.last_dr_byte = Some(b);
                    self.sr1 = (self.sr1 & !(1 << 3)) | (1 << 1) | (1 << 7); // clear ADD10, set ADDR | TXE
                    self.sr2 |= 1 << 2; // TRA
                    self.bus.begin_write(self.target_addr);
                    if (self.cr2 & (1 << 9)) != 0 {
                        nvic.pend(self.irq_num);
                    }
                    return;
                }
                // F1/F4 在写 DR 地址帧时捕获目标地址与读写方向，随后硬件清零 CR1.START (bit 8) 与 SB
                if self.last_dr_byte.is_none() && (self.cr1 & (1 << 8)) != 0 {
                    self.cr1 &= !(1 << 8);
                    self.sr1 &= !1; // clear SB
                    if (b & 0xF8) == 0xF0 && (b & 1) == 0 {
                        self.target_addr = (((b >> 1) & 3) as u16) << 8;
                        self.addr10_pending = true;
                        self.sr1 |= 1 << 3; // ADD10
                        if (self.cr2 & (1 << 9)) != 0 {
                            nvic.pend(self.irq_num);
                        }
                        return;
                    }
                    let sc = self.scl_cycles();
                    if sc > 0 {
                        self.sr1 &= !(1 << 1); // ADDR pending until 9 SCL cycles
                        self.pending_op = Some(PendingI2cOp::Addr7 {
                            byte: b,
                            done_cycle: now.saturating_add(9 * sc),
                        });
                        return;
                    }
                    let addr7 = (b >> 1) as u16;
                    if self.strict_ack && !self.bus.has_slave(addr7) {
                        self.sr1 |= 1 << 10; // AF
                        if (self.cr2 & (1 << 8)) != 0 {
                            nvic.pend(self.err_irq_num);
                        }
                        return;
                    }
                    if addr7 != 0 {
                        self.target_addr = addr7;
                    }
                    if (self.cr1 & (1 << 5)) != 0 {
                        self.pec = Self::crc8_smbus(self.pec, b);
                    }
                    self.last_dr_byte = Some(b);
                    self.sr1 |= 1 << 1; // EV6: ADDR
                    if (b & 1) != 0 {
                        self.read_mode = true;
                        self.tx_start = false;
                        self.sr2 &= !(1 << 2); // TRA=0
                        self.sr1 |= 1 << 6; // RXNE
                        self.rx_fifo.clear();
                        self.bus.begin_read(self.target_addr);
                        let first = self.bus.read_byte(self.target_addr);
                        self.rx_fifo.push_back(first);
                    } else {
                        self.read_mode = false;
                        self.sr2 |= 1 << 2; // TRA=1
                        self.sr1 |= 1 << 7; // TXE
                        self.bus.begin_write(self.target_addr);
                    }
                    if (self.cr2 & (1 << 9)) != 0 {
                        nvic.pend(self.irq_num);
                    }
                } else {
                    if (self.cr1 & (1 << 5)) != 0 {
                        self.pec = Self::crc8_smbus(self.pec, b);
                    }
                    let mark = if self.tx_start {
                        self.tx_start = false;
                        0x100
                    } else {
                        0
                    };
                    let sc = self.scl_cycles();
                    if sc > 0 {
                        self.sr1 &= !((1 << 7) | (1 << 2)); // clear TXE | BTF while shifting
                        self.pending_op = Some(PendingI2cOp::TxByte {
                            byte: b,
                            mark,
                            done_cycle: now.saturating_add(9 * sc),
                        });
                        return;
                    }
                    self.bus.write_byte(self.target_addr, b);
                    events.push(
                        cycle_offset,
                        EventKind::I2cTx,
                        self.channel,
                        self.target_addr,
                        (b as u32) | mark,
                    );
                    self.sr1 |= (1 << 7) | (1 << 2); // EV8/EV8_2: TXE | BTF
                    if (self.cr2 & ((1 << 9) | (1 << 10))) != 0 {
                        nvic.pend(self.irq_num);
                    }
                }
            }
            (Stm32Variant::F1 | Stm32Variant::F4, 0x14) => {
                // SR1 error bits (8..=12) are rc_w0
                self.sr1 &= val | !0x1F00;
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
    pub tx_data: u16,
    pub crcpr: u32,
    pub rxcrcr: u32,
    pub txcrcr: u32,
    pub i2scfgr: u32,
    pub i2spr: u32,
    pub rx_fifo: VecDeque<u8>,
    pub i2s_tx_samples: VecDeque<i16>,
    pub i2s_rx_samples: VecDeque<i16>,
    chside: bool,
    pub cycle_accurate: bool,
    pub bus_div: u32,
    pending_xfer: Option<PendingSpiXfer>,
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
            tx_data: 0,
            crcpr: 0x0007,
            rxcrcr: 0,
            txcrcr: 0,
            i2scfgr: 0,
            i2spr: 0x0002,
            rx_fifo: VecDeque::new(),
            i2s_tx_samples: VecDeque::new(),
            i2s_rx_samples: VecDeque::new(),
            chside: false,
            cycle_accurate: false,
            bus_div: 1,
            pending_xfer: None,
        }
    }

    pub fn reset(&mut self) {
        self.cr1 = 0;
        self.cr2 = 0;
        self.sr = 0x0002;
        self.rx_data = 0x00FF;
        self.tx_data = 0;
        self.crcpr = 0x0007;
        self.rxcrcr = 0;
        self.txcrcr = 0;
        self.i2scfgr = 0;
        self.i2spr = 0x0002;
        self.rx_fifo.clear();
        self.i2s_tx_samples.clear();
        self.i2s_rx_samples.clear();
        self.chside = false;
        self.pending_xfer = None;
    }

    /// SPI 单帧移位所需 HCLK 周期数（cycle_accurate=false 返回 0，退化为即时模式）
    pub fn xfer_cycles(&self) -> u64 {
        if !self.cycle_accurate {
            return 0;
        }
        let br = (self.cr1 >> 3) & 0x07;
        let bits = if (self.cr1 & (1 << 11)) != 0 {
            16u64
        } else {
            8u64
        };
        bits * (2u64 << br) * (self.bus_div.max(1) as u64)
    }

    pub fn set_pending_rx_override(&mut self, rx: u16) {
        if let Some(ref mut x) = self.pending_xfer {
            x.rx_word = rx;
        } else {
            self.rx_data = rx;
            self.sr |= 0x0001;
        }
    }

    pub fn next_deadline(&self) -> u64 {
        self.pending_xfer.map_or(u64::MAX, |x| x.done_cycle)
    }

    pub fn sync(
        &mut self,
        now: u64,
        nvic: &mut Nvic,
        mut events: Option<(&mut EventV2Buffer, u64)>,
    ) {
        let Some(x) = self.pending_xfer else {
            return;
        };
        if x.done_cycle > now {
            return;
        }
        self.pending_xfer = None;
        if let Some((ref mut ev, frame_start)) = events {
            ev.push(
                x.done_cycle.saturating_sub(frame_start) as u32,
                EventKind::SpiXfer,
                self.channel,
                0,
                x.tx_word as u32,
            );
        }
        self.rx_data = x.rx_word;
        if x.crcen {
            if x.crcnext {
                if x.rx_word != (self.rxcrcr as u16) {
                    self.sr |= 1 << 4; // CRCERR
                    if (self.cr2 & (1 << 5)) != 0 {
                        nvic.pend(self.irq);
                    }
                }
            } else {
                self.txcrcr = Self::spi_crc_step(
                    self.txcrcr as u16,
                    x.tx_word,
                    self.crcpr as u16,
                    x.is_16bit,
                ) as u32;
                self.rxcrcr = Self::spi_crc_step(
                    self.rxcrcr as u16,
                    x.rx_word,
                    self.crcpr as u16,
                    x.is_16bit,
                ) as u32;
            }
        }
        self.sr = (self.sr & !(1 << 7)) | 0x0003; // clear BSY, set RXNE | TXE
        if (self.cr2 & ((1 << 6) | (1 << 7))) != 0 {
            nvic.pend(self.irq);
        }
    }

    #[inline(always)]
    fn is_i2s_active(&self) -> bool {
        (self.i2scfgr & ((1 << 11) | (1 << 10))) == ((1 << 11) | (1 << 10))
    }

    fn spi_crc_step(mut crc: u16, data: u16, poly: u16, is_16bit: bool) -> u16 {
        if is_16bit {
            crc ^= data;
            for _ in 0..16 {
                crc = if (crc & 0x8000) != 0 {
                    (crc << 1) ^ poly
                } else {
                    crc << 1
                };
            }
            crc
        } else {
            let mut c = (crc as u8) ^ (data as u8);
            let p = poly as u8;
            for _ in 0..8 {
                c = if (c & 0x80) != 0 {
                    (c << 1) ^ p
                } else {
                    c << 1
                };
            }
            c as u16
        }
    }

    pub fn slave_transfer(&mut self, master_word: u16, nvic: &mut Nvic) -> u16 {
        let out = self.tx_data;
        self.rx_data = master_word;
        if (self.cr1 & (1 << 13)) != 0 {
            let is_16bit = (self.cr1 & (1 << 11)) != 0;
            self.txcrcr =
                Self::spi_crc_step(self.txcrcr as u16, out, self.crcpr as u16, is_16bit) as u32;
            self.rxcrcr =
                Self::spi_crc_step(self.rxcrcr as u16, master_word, self.crcpr as u16, is_16bit)
                    as u32;
        }
        self.sr |= 0x0003; // RXNE | TXE
        if (self.cr2 & ((1 << 6) | (1 << 7))) != 0 {
            nvic.pend(self.irq);
        }
        out
    }

    pub fn take_i2s_tx_samples(&mut self) -> Vec<i16> {
        self.i2s_tx_samples.drain(..).collect()
    }

    pub fn inject_i2s_rx(&mut self, samples: &[i16], nvic: &mut Nvic) {
        for &s in samples {
            if self.i2s_rx_samples.len() < 4096 {
                self.i2s_rx_samples.push_back(s);
            }
        }
        if !self.i2s_rx_samples.is_empty() {
            self.sr |= 1; // RXNE
            if (self.cr2 & (1 << 6)) != 0 {
                nvic.pend(self.irq);
            }
        }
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
                if self.is_i2s_active() {
                    let s = self.i2s_rx_samples.pop_front().unwrap_or(0);
                    if self.i2s_rx_samples.is_empty() {
                        self.sr &= !1;
                    }
                    self.chside = !self.chside;
                    if self.chside {
                        self.sr |= 1 << 2;
                    } else {
                        self.sr &= !(1 << 2);
                    }
                    return (s as u16) as u32;
                }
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
        match off {
            0x00 => {
                if (self.cr1 & (1 << 13)) != 0 && (val & (1 << 13)) == 0 {
                    self.rxcrcr = 0;
                    self.txcrcr = 0;
                }
                self.cr1 = val;
            }
            0x04 => self.cr2 = val,
            0x08 => {
                // CRCERR (bit 4) is rc_w0
                self.sr = (self.sr & !(1 << 4)) | (self.sr & val & (1 << 4));
            }
            0x0C => {
                if self.is_i2s_active() {
                    if self.i2s_tx_samples.len() < 4096 {
                        self.i2s_tx_samples.push_back((val & 0xFFFF) as i16);
                    }
                    self.chside = !self.chside;
                    if self.chside {
                        self.sr |= 1 << 2;
                    } else {
                        self.sr &= !(1 << 2);
                    }
                    self.sr |= 1 << 1; // TXE
                    if (self.cr2 & (1 << 7)) != 0 {
                        nvic.pend(self.irq);
                    }
                    return;
                }
                // Slave mode preload: only when explicitly enabled (SPE=1) and MSTR=0
                if (self.cr1 & (1 << 6)) != 0 && (self.cr1 & (1 << 2)) == 0 {
                    self.tx_data = (val & 0xFFFF) as u16;
                    self.sr &= !(1 << 1); // TXE cleared until master clocks out
                    return;
                }
                let crcen = (self.cr1 & (1 << 13)) != 0;
                let crcnext = (self.cr1 & (1 << 12)) != 0;
                let is_16bit = (self.cr1 & (1 << 11)) != 0;
                let tx_word = if crcen && crcnext {
                    self.cr1 &= !(1 << 12);
                    self.txcrcr as u16
                } else {
                    (val & 0xFFFF) as u16
                };
                let rx_word = if is_16bit {
                    let hi = self.rx_fifo.pop_front().map(u16::from).unwrap_or(0xFF);
                    let lo = self.rx_fifo.pop_front().map(u16::from).unwrap_or(0xFF);
                    if self.rx_fifo.is_empty() && hi == 0xFF && lo == 0xFF {
                        0xFF
                    } else {
                        (hi << 8) | lo
                    }
                } else {
                    self.rx_fifo.pop_front().map(u16::from).unwrap_or(0xFF)
                };
                let xc = self.xfer_cycles();
                if xc > 0 {
                    self.sr = (self.sr & !0x0003) | (1 << 7); // clear RXNE|TXE, set BSY
                    self.pending_xfer = Some(PendingSpiXfer {
                        tx_word,
                        rx_word,
                        is_16bit,
                        crcen,
                        crcnext,
                        done_cycle: now.saturating_add(xc),
                    });
                    return;
                }
                events.push(
                    cycle_offset,
                    EventKind::SpiXfer,
                    self.channel,
                    0,
                    tx_word as u32,
                );
                self.rx_data = rx_word;
                if crcen {
                    if crcnext {
                        if rx_word != (self.rxcrcr as u16) {
                            self.sr |= 1 << 4; // CRCERR
                            if (self.cr2 & (1 << 5)) != 0 {
                                nvic.pend(self.irq);
                            }
                        }
                    } else {
                        self.txcrcr = Self::spi_crc_step(
                            self.txcrcr as u16,
                            tx_word,
                            self.crcpr as u16,
                            is_16bit,
                        ) as u32;
                        self.rxcrcr = Self::spi_crc_step(
                            self.rxcrcr as u16,
                            rx_word,
                            self.crcpr as u16,
                            is_16bit,
                        ) as u32;
                    }
                }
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
