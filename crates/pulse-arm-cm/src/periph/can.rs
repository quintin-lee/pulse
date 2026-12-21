use std::collections::VecDeque;

use super::Nvic;

/// bxCAN 帧数据
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CanFrame {
    /// 与 TIxR/RIxR 格式一致（不含 bit 0 TXRQ）
    pub id_reg: u32,
    pub dlc: u8,
    pub fmi: u8,
    pub data_lo: u32,
    pub data_hi: u32,
}

#[derive(Debug, Clone, Copy, Default)]
struct TxMailbox {
    tir: u32,
    tdtr: u32,
    tdlr: u32,
    tdhr: u32,
}

/// STM32 bxCAN 控制器 (CAN1: 0x4000_6400..=0x4000_67FF, CAN2: 0x4000_6800..=0x4000_6BFF)
#[derive(Debug, Clone)]
pub struct CanController {
    pub tx_irq: u8,
    pub rx0_irq: u8,
    pub rx1_irq: u8,
    pub err_irq: u8,
    pub mcr: u32,
    pub msr: u32,
    pub tsr: u32,
    pub rf0r: u32,
    pub rf1r: u32,
    pub ier: u32,
    pub esr: u32,
    pub btr: u32,
    tx_mailboxes: [TxMailbox; 3],
    rx_fifo0: VecDeque<CanFrame>,
    rx_fifo1: VecDeque<CanFrame>,
    // Filter bank registers (0x200..=0x31C)
    pub fmr: u32,
    pub fm1r: u32,
    pub fs1r: u32,
    pub ffa1r: u32,
    pub fa1r: u32,
    pub filters: [[u32; 2]; 28],
}

impl CanController {
    pub fn new(tx_irq: u8, rx0_irq: u8, rx1_irq: u8) -> Self {
        Self {
            tx_irq,
            rx0_irq,
            rx1_irq,
            err_irq: rx1_irq.saturating_add(1),
            mcr: 0x0001_0002, // DBF | SLEEP
            msr: 0x0000_0C02, // RX | SAMP | SLAK
            tsr: 0x1C00_0000, // TME0 | TME1 | TME2
            rf0r: 0,
            rf1r: 0,
            ier: 0,
            esr: 0,
            btr: 0x0123_0000,
            tx_mailboxes: [TxMailbox::default(); 3],
            rx_fifo0: VecDeque::new(),
            rx_fifo1: VecDeque::new(),
            fmr: 0x2A1C_0E01, // FINIT | CAN2SB=14
            fm1r: 0,
            fs1r: 0,
            ffa1r: 0,
            fa1r: 0,
            filters: [[0; 2]; 28],
        }
    }

    pub fn reset(&mut self) {
        let (tx, rx0, rx1) = (self.tx_irq, self.rx0_irq, self.rx1_irq);
        *self = Self::new(tx, rx0, rx1);
    }

    #[inline]
    fn in_loopback(&self) -> bool {
        (self.btr & (1 << 30)) != 0
    }

    #[inline]
    fn in_silent(&self) -> bool {
        (self.btr & (1 << 31)) != 0
    }

    fn sync_rf_flags(&mut self) {
        let n0 = self.rx_fifo0.len().min(3) as u32;
        self.rf0r = (self.rf0r & !0x0B) | n0 | if n0 == 3 { 1 << 3 } else { 0 };
        let n1 = self.rx_fifo1.len().min(3) as u32;
        self.rf1r = (self.rf1r & !0x0B) | n1 | if n1 == 3 { 1 << 3 } else { 0 };
    }

    #[inline]
    pub fn can2_start_bank(&self) -> usize {
        ((self.fmr >> 8) & 0x3F).min(28) as usize
    }

    #[inline]
    pub fn tec(&self) -> u8 {
        ((self.esr >> 16) & 0xFF) as u8
    }

    #[inline]
    pub fn rec(&self) -> u8 {
        ((self.esr >> 24) & 0xFF) as u8
    }

    #[inline]
    pub fn is_bus_off(&self) -> bool {
        (self.esr & (1 << 2)) != 0
    }

    fn update_esr_flags(&mut self, tec: u8, rec: u8, bus_off: bool, lec: u8, nvic: &mut Nvic) {
        let ewgf = tec >= 96 || rec >= 96;
        let epvf = tec >= 128 || rec >= 128;
        let boff = bus_off || self.is_bus_off();
        self.esr = ((rec as u32) << 24)
            | ((tec as u32) << 16)
            | (((lec as u32) & 0x07) << 4)
            | if boff { 1 << 2 } else { 0 }
            | if epvf { 1 << 1 } else { 0 }
            | if ewgf { 1 << 0 } else { 0 };
        let err_cond = ((self.ier & (1 << 8)) != 0 && ewgf)
            || ((self.ier & (1 << 9)) != 0 && epvf)
            || ((self.ier & (1 << 10)) != 0 && boff)
            || ((self.ier & (1 << 11)) != 0 && lec != 0);
        if (self.ier & (1 << 15)) != 0 && err_cond {
            self.msr |= 1 << 2; // ERRI
            nvic.pend(self.err_irq);
        }
    }

    pub fn record_tx_error(&mut self, delta: u16, lec: u8, nvic: &mut Nvic) {
        let next = self.tec() as u16 + delta;
        let boff = next >= 256;
        let tec = next.min(255) as u8;
        self.update_esr_flags(tec, self.rec(), boff, lec, nvic);
    }

    pub fn record_rx_error(&mut self, delta: u8, lec: u8, nvic: &mut Nvic) {
        let rec = self.rec().saturating_add(delta);
        self.update_esr_flags(self.tec(), rec, false, lec, nvic);
    }

    pub fn recover_bus_off(&mut self) {
        self.esr = 0;
        self.msr &= !(1 << 2);
    }

    pub fn match_filter_range(&self, id_reg: u32, start: usize, end: usize) -> Option<(u8, bool)> {
        let mut fmi = 0u8;
        for bank in start.min(28)..end.min(28) {
            let bit = 1u32 << bank;
            if (self.fa1r & bit) == 0 {
                continue;
            }
            let is_list = (self.fm1r & bit) != 0;
            let is_32bit = (self.fs1r & bit) != 0;
            let to_fifo1 = (self.ffa1r & bit) != 0;
            let [fr1, fr2] = self.filters[bank];
            if is_32bit {
                if is_list {
                    if id_reg == fr1 || id_reg == fr2 {
                        return Some((fmi, to_fifo1));
                    }
                    fmi = fmi.wrapping_add(2);
                } else {
                    if (id_reg & fr2) == (fr1 & fr2) {
                        return Some((fmi, to_fifo1));
                    }
                    fmi = fmi.wrapping_add(1);
                }
            } else {
                // 16-bit scale compares the upper 16 bits of RIxR (STID + RTR + IDE + EXID[17:15])
                let id16 = (id_reg >> 16) as u16;
                if is_list {
                    for word in [fr1, fr2] {
                        if id16 == (word as u16) || id16 == ((word >> 16) as u16) {
                            return Some((fmi, to_fifo1));
                        }
                        fmi = fmi.wrapping_add(2);
                    }
                } else {
                    for word in [fr1, fr2] {
                        let id = word as u16;
                        let mask = (word >> 16) as u16;
                        if (id16 & mask) == (id & mask) {
                            return Some((fmi, to_fifo1));
                        }
                        fmi = fmi.wrapping_add(1);
                    }
                }
            }
        }
        None
    }

    fn match_filter(&self, id_reg: u32) -> Option<(u8, bool)> {
        self.match_filter_range(id_reg, 0, 28)
    }

    fn push_rx_frame(
        &mut self,
        mut frame: CanFrame,
        fmi: u8,
        to_fifo1: bool,
        nvic: &mut Nvic,
    ) -> bool {
        frame.fmi = fmi;
        if to_fifo1 {
            if self.rx_fifo1.len() >= 3 {
                self.rf1r |= 1 << 4; // FOVR1
                if (self.ier & (1 << 6)) != 0 {
                    nvic.pend(self.rx1_irq);
                }
                return false;
            }
            self.rx_fifo1.push_back(frame);
            self.sync_rf_flags();
            if (self.ier & (1 << 4)) != 0 {
                nvic.pend(self.rx1_irq);
            }
        } else {
            if self.rx_fifo0.len() >= 3 {
                self.rf0r |= 1 << 4; // FOVR0
                if (self.ier & (1 << 3)) != 0 {
                    nvic.pend(self.rx0_irq);
                }
                return false;
            }
            self.rx_fifo0.push_back(frame);
            self.sync_rf_flags();
            if (self.ier & (1 << 1)) != 0 {
                nvic.pend(self.rx0_irq);
            }
        }
        true
    }

    pub fn receive_frame_with_shared_filters(
        &mut self,
        frame: CanFrame,
        shared_owner: Option<&CanController>,
        nvic: &mut Nvic,
    ) -> bool {
        let matched = if let Some(owner) = shared_owner {
            let sb = owner.can2_start_bank();
            if sb > 0 && (owner.fa1r >> sb) != 0 {
                owner.match_filter_range(frame.id_reg, sb, 28)
            } else {
                self.match_filter_range(frame.id_reg, 0, 28)
            }
        } else {
            let sb = self.can2_start_bank();
            if sb > 0 {
                self.match_filter_range(frame.id_reg, 0, sb)
            } else {
                self.match_filter(frame.id_reg)
            }
        };
        let Some((fmi, to_fifo1)) = matched else {
            return false;
        };
        self.push_rx_frame(frame, fmi, to_fifo1, nvic)
    }

    pub fn receive_frame(&mut self, frame: CanFrame, nvic: &mut Nvic) -> bool {
        self.receive_frame_with_shared_filters(frame, None, nvic)
    }

    fn read_rx_mailbox(&self, fifo: &VecDeque<CanFrame>, reg: u32) -> u32 {
        let Some(frame) = fifo.front() else {
            return 0;
        };
        match reg {
            0x00 => frame.id_reg,
            0x04 => ((frame.fmi as u32) << 8) | (frame.dlc as u32 & 0x0F),
            0x08 => frame.data_lo,
            0x0C => frame.data_hi,
            _ => 0,
        }
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.mcr,
            0x04 => self.msr,
            0x08 => self.tsr,
            0x0C => self.rf0r,
            0x10 => self.rf1r,
            0x14 => self.ier,
            0x18 => self.esr,
            0x1C => self.btr,
            0x180..=0x1AC => {
                let rel = off - 0x180;
                let mb = (rel >> 4) as usize;
                let reg = rel & 0x0C;
                match reg {
                    0x00 => self.tx_mailboxes[mb].tir,
                    0x04 => self.tx_mailboxes[mb].tdtr,
                    0x08 => self.tx_mailboxes[mb].tdlr,
                    0x0C => self.tx_mailboxes[mb].tdhr,
                    _ => 0,
                }
            }
            0x1B0..=0x1BC => self.read_rx_mailbox(&self.rx_fifo0, off - 0x1B0),
            0x1C0..=0x1CC => self.read_rx_mailbox(&self.rx_fifo1, off - 0x1C0),
            0x200 => self.fmr,
            0x204 => self.fm1r,
            0x20C => self.fs1r,
            0x214 => self.ffa1r,
            0x21C => self.fa1r,
            0x240..=0x31C if (off & 3) == 0 => {
                let rel = off - 0x240;
                let bank = (rel >> 3) as usize;
                let word = ((rel >> 2) & 1) as usize;
                self.filters[bank][word]
            }
            _ => 0,
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        self.peek32(off)
    }

    /// 写入寄存器；若触发了非静默模式的外部发送帧，返回 `Some(CanFrame)` 供总线投递到对端 CAN。
    pub fn write32(&mut self, off: u32, val: u32, nvic: &mut Nvic) -> Option<CanFrame> {
        match off {
            0x00 => {
                if (val & (1 << 15)) != 0 {
                    self.reset();
                    return None;
                }
                self.mcr = val & 0x0001_00FD;
                if (val & 1) != 0 {
                    self.msr |= 1; // INAK
                } else {
                    self.msr &= !1;
                }
                if (val & 2) != 0 {
                    self.msr |= 2; // SLAK
                } else {
                    self.msr &= !2;
                }
            }
            0x04 => {
                // SLAKI (4), WKUI (3), ERRI (2) W1C
                self.msr &= !(val & 0x1C);
            }
            0x08 => {
                // W1C RQCP0/1/2 (bits 0, 8, 16) clears mailbox status group
                for mb in 0..3 {
                    let base = mb * 8;
                    if (val & (1 << base)) != 0 {
                        self.tsr &= !(0x0F << base);
                    }
                }
            }
            0x0C => {
                if (val & (1 << 5)) != 0 {
                    self.rx_fifo0.pop_front();
                }
                if (val & (1 << 3)) != 0 {
                    self.rf0r &= !(1 << 3);
                }
                if (val & (1 << 4)) != 0 {
                    self.rf0r &= !(1 << 4);
                }
                self.sync_rf_flags();
            }
            0x10 => {
                if (val & (1 << 5)) != 0 {
                    self.rx_fifo1.pop_front();
                }
                if (val & (1 << 3)) != 0 {
                    self.rf1r &= !(1 << 3);
                }
                if (val & (1 << 4)) != 0 {
                    self.rf1r &= !(1 << 4);
                }
                self.sync_rf_flags();
            }
            0x14 => self.ier = val,
            0x18 => self.esr = (self.esr & !0x70) | (val & 0x70), // LEC writable
            0x1C => self.btr = val,
            0x180..=0x1AC => {
                let rel = off - 0x180;
                let mb = (rel >> 4) as usize;
                let reg = rel & 0x0C;
                match reg {
                    0x00 => {
                        self.tx_mailboxes[mb].tir = val & !1;
                        if (val & 1) != 0 {
                            if self.is_bus_off() {
                                if (self.mcr & (1 << 6)) != 0 {
                                    // ABOM: automatic bus-off recovery
                                    self.recover_bus_off();
                                } else {
                                    let rqcp_bit = 1u32 << (mb * 8);
                                    let terr_bit = 1u32 << (mb * 8 + 3);
                                    let tme_bit = 1u32 << (26 + mb);
                                    self.tsr |= rqcp_bit | terr_bit | tme_bit;
                                    if (self.ier & 1) != 0 {
                                        nvic.pend(self.tx_irq);
                                    }
                                    return None;
                                }
                            }
                            let frame = CanFrame {
                                id_reg: val & !1,
                                dlc: (self.tx_mailboxes[mb].tdtr & 0x0F) as u8,
                                fmi: 0,
                                data_lo: self.tx_mailboxes[mb].tdlr,
                                data_hi: self.tx_mailboxes[mb].tdhr,
                            };
                            let rqcp_bit = 1u32 << (mb * 8);
                            let txok_bit = 1u32 << (mb * 8 + 1);
                            let tme_bit = 1u32 << (26 + mb);
                            self.tsr |= rqcp_bit | txok_bit | tme_bit;
                            if (self.ier & 1) != 0 {
                                nvic.pend(self.tx_irq);
                            }
                            if self.in_loopback() {
                                let _ = self.receive_frame(frame, nvic);
                            }
                            if !self.in_silent() {
                                return Some(frame);
                            }
                        }
                    }
                    0x04 => self.tx_mailboxes[mb].tdtr = val,
                    0x08 => self.tx_mailboxes[mb].tdlr = val,
                    0x0C => self.tx_mailboxes[mb].tdhr = val,
                    _ => {}
                }
            }
            0x200 => self.fmr = val,
            0x204 => self.fm1r = val,
            0x20C => self.fs1r = val,
            0x214 => self.ffa1r = val,
            0x21C => self.fa1r = val,
            0x240..=0x31C if (off & 3) == 0 => {
                let rel = off - 0x240;
                let bank = (rel >> 3) as usize;
                let word = ((rel >> 2) & 1) as usize;
                self.filters[bank][word] = val;
            }
            _ => {}
        }
        None
    }
}
