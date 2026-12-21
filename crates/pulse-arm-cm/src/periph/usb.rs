use std::collections::VecDeque;

use super::Nvic;

/// STM32F1 USB Full-Speed Device 控制器
/// - 寄存器: `0x4000_5C00..=0x4000_5CFF`
/// - PMA 共享缓冲区: `0x4000_6000..=0x4000_63FF` (512B，APB 按 32-bit 步进映射 16-bit 半字)
/// - 中断: IRQ 20 (`USB_LP_CAN1_RX0`) / IRQ 19 (`USB_HP_CAN1_TX`)
#[derive(Debug, Clone)]
pub struct UsbFsDev {
    pub epr: [u16; 8],
    pub cntr: u16,
    pub istr: u16,
    pub fnr: u16,
    pub daddr: u16,
    pub btable: u16,
    pub pma: [u8; 512],
    pub tx_packets: VecDeque<(u8, Vec<u8>)>,
}

impl Default for UsbFsDev {
    fn default() -> Self {
        Self::new()
    }
}

impl UsbFsDev {
    pub fn new() -> Self {
        Self {
            epr: [0; 8],
            cntr: 0x0003, // FRES | PDWN
            istr: 0,
            fnr: 0,
            daddr: 0,
            btable: 0,
            pma: [0; 512],
            tx_packets: VecDeque::new(),
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new();
    }

    #[inline]
    fn read_pma_u16(&self, byte_off: usize) -> u16 {
        let idx = byte_off & !1;
        if idx + 1 >= self.pma.len() {
            return 0;
        }
        u16::from_le_bytes([self.pma[idx], self.pma[idx + 1]])
    }

    #[inline]
    fn write_pma_u16(&mut self, byte_off: usize, val: u16) {
        let idx = byte_off & !1;
        if idx + 1 >= self.pma.len() {
            return;
        }
        let b = val.to_le_bytes();
        self.pma[idx] = b[0];
        self.pma[idx + 1] = b[1];
    }

    pub fn read_pma32(&self, off: u32) -> u32 {
        let idx = ((off >> 2) as usize) * 2;
        self.read_pma_u16(idx) as u32
    }

    pub fn write_pma32(&mut self, off: u32, val: u32) {
        let idx = ((off >> 2) as usize) * 2;
        self.write_pma_u16(idx, val as u16);
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00..=0x1C => self.epr[(off >> 2) as usize] as u32,
            0x40 => self.cntr as u32,
            0x44 => self.istr as u32,
            0x48 => self.fnr as u32,
            0x4C => self.daddr as u32,
            0x50 => self.btable as u32,
            _ => 0,
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32, nvic: &mut Nvic) {
        let v = val as u16;
        match off {
            0x00..=0x1C => {
                let ep = (off >> 2) as usize;
                let cur = self.epr[ep];
                // RW invariant bits: EA[3:0], EP_KIND[8], EP_TYPE[10:9]
                let rw_mask = 0x070Fu16;
                // Toggle bits: STAT_TX[5:4], DTOG_TX[6], STAT_RX[13:12], DTOG_RX[14]
                let tog_mask = 0x7070u16;
                // rc_w0 bits: CTR_TX[7], CTR_RX[15]
                let rc_w0_mask = 0x8080u16;

                let rw_part = v & rw_mask;
                let tog_part = (cur ^ v) & tog_mask;
                let rc_part = cur & (v | !rc_w0_mask) & rc_w0_mask;
                let setup_bit = cur & (1 << 11);
                let next = rw_part | tog_part | rc_part | setup_bit;

                let prev_stat_tx = (cur >> 4) & 0x03;
                let next_stat_tx = (next >> 4) & 0x03;
                self.epr[ep] = next;

                // STAT_TX transitions to VALID (0b11): commit packet from PMA TX descriptor
                if prev_stat_tx != 0x03 && next_stat_tx == 0x03 {
                    let bd = (self.btable as usize).saturating_add(ep * 8);
                    let addr_tx = self.read_pma_u16(bd) as usize;
                    let count_tx = (self.read_pma_u16(bd + 2) & 0x03FF) as usize;
                    let end = addr_tx.saturating_add(count_tx).min(self.pma.len());
                    let payload = if addr_tx < self.pma.len() {
                        self.pma[addr_tx..end].to_vec()
                    } else {
                        Vec::new()
                    };
                    self.tx_packets.push_back((ep as u8, payload));
                    // Set STAT_TX = NAK (0b10), set CTR_TX (bit 7)
                    self.epr[ep] = (self.epr[ep] & !0x0030) | 0x0020 | 0x0080;
                    self.istr = (self.istr & !0x001F) | 0x8000 | (ep as u16);
                    if (self.cntr & 0x8000) != 0 {
                        nvic.pend(20); // USB_LP
                    }
                }
            }
            0x40 => {
                let prev_fres = (self.cntr & 1) != 0;
                self.cntr = v;
                let next_fres = (v & 1) != 0;
                if prev_fres && !next_fres {
                    self.istr |= 1 << 10; // RESET
                    if (self.cntr & (1 << 10)) != 0 {
                        nvic.pend(20);
                    }
                }
            }
            0x44 => self.istr &= v | 0x001F,
            0x4C => self.daddr = v & 0x00FF,
            0x50 => self.btable = v & 0xFFF8,
            _ => {}
        }
    }

    /// 模拟主机向端点发送 OUT/SETUP 数据包并写入 PMA RX 缓冲区
    pub fn inject_rx(&mut self, ep: u8, setup: bool, data: &[u8], nvic: &mut Nvic) {
        let ep_idx = (ep as usize).min(7);
        let bd = (self.btable as usize).saturating_add(ep_idx * 8);
        let addr_rx = self.read_pma_u16(bd + 4) as usize;
        let max_len = self.pma.len().saturating_sub(addr_rx);
        let copy_len = data.len().min(max_len);
        if addr_rx < self.pma.len() {
            self.pma[addr_rx..addr_rx + copy_len].copy_from_slice(&data[..copy_len]);
        }
        let prev_count = self.read_pma_u16(bd + 6) & 0xFC00;
        self.write_pma_u16(bd + 6, prev_count | (copy_len as u16 & 0x03FF));

        // Set CTR_RX (bit 15), STAT_RX = NAK (0b10), optional SETUP (bit 11)
        let mut reg = (self.epr[ep_idx] & !0x3000) | 0x2000 | 0x8000;
        if setup {
            reg |= 1 << 11;
        } else {
            reg &= !(1 << 11);
        }
        self.epr[ep_idx] = reg;
        // ISTR: CTR (15) | DIR=OUT (4) | EP_ID
        self.istr = (self.istr & !0x001F) | 0x8010 | (ep_idx as u16);
        if (self.cntr & 0x8000) != 0 {
            nvic.pend(20);
        }
    }
}

#[derive(Debug, Clone, Default)]
struct OtgInEp {
    ctl: u32,
    int: u32,
    tsiz: u32,
    pub dma: u32,
    tx_buf: Vec<u8>,
}

#[derive(Debug, Clone, Copy, Default)]
struct OtgOutEp {
    ctl: u32,
    int: u32,
    tsiz: u32,
    pub dma: u32,
}

#[derive(Debug, Clone, Copy, Default)]
struct OtgHostChannel {
    hcchar: u32,
    hcsplt: u32,
    hcint: u32,
    hcintmsk: u32,
    hctsiz: u32,
    hcdma: u32,
}

/// STM32F4 USB OTG FS / HS 控制器
/// - `USB_OTG_FS`: `0x5000_0000..=0x5003_FFFF` (IRQ 67)
/// - `USB_OTG_HS`: `0x4004_0000..=0x4007_FFFF` (IRQ 77)
#[derive(Debug, Clone)]
pub struct UsbOtg {
    pub irq_num: u8,
    pub gotgctl: u32,
    pub gotgint: u32,
    pub gahbcfg: u32,
    pub gusbcfg: u32,
    pub grstctl: u32,
    pub gintsts: u32,
    pub gintmsk: u32,
    pub grxfsiz: u32,
    pub dieptxf0: u32,
    pub gccfg: u32,
    pub cid: u32,
    pub dieptxf: [u32; 5],
    pub hcfg: u32,
    pub hfir: u32,
    pub hfnum: u32,
    pub haintmsk: u32,
    pub hprt: u32,
    pub dcfg: u32,
    pub dctl: u32,
    pub dsts: u32,
    pub diepmsk: u32,
    pub doepmsk: u32,
    pub daintmsk: u32,
    pub diepempmsk: u32,
    pub pcgcctl: u32,
    hc: [OtgHostChannel; 8],
    in_eps: [OtgInEp; 6],
    out_eps: [OtgOutEp; 6],
    rx_status: VecDeque<u32>,
    rx_fifo: VecDeque<u32>,
    pub tx_packets: VecDeque<(u8, Vec<u8>)>,
}

impl UsbOtg {
    pub fn new(irq_num: u8) -> Self {
        Self {
            irq_num,
            gotgctl: 0x0001_0000,
            gotgint: 0,
            gahbcfg: 0,
            gusbcfg: 0x0000_1408,
            grstctl: 0x8000_0000, // AHBIDL = 1
            gintsts: 0x0400_0020,
            gintmsk: 0,
            grxfsiz: 0x0000_0200,
            dieptxf0: 0x0200_0200,
            gccfg: 0,
            cid: 0x0000_1200,
            dieptxf: [0x0200_0400; 5],
            hcfg: 0,
            hfir: 0xEA60,
            hfnum: 0,
            haintmsk: 0,
            hprt: 0,
            dcfg: 0x0220_0000,
            dctl: 0,
            dsts: 0x0000_0010,
            diepmsk: 0,
            doepmsk: 0,
            daintmsk: 0,
            diepempmsk: 0,
            pcgcctl: 0,
            hc: [OtgHostChannel::default(); 8],
            in_eps: core::array::from_fn(|_| OtgInEp::default()),
            out_eps: [OtgOutEp::default(); 6],
            rx_status: VecDeque::new(),
            rx_fifo: VecDeque::new(),
            tx_packets: VecDeque::new(),
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new(self.irq_num);
    }

    fn compute_daint(&self) -> u32 {
        let mut d = 0u32;
        for i in 0..6 {
            if self.in_eps[i].int != 0 {
                d |= 1 << i;
            }
            if self.out_eps[i].int != 0 {
                d |= 1 << (16 + i);
            }
        }
        d
    }

    fn compute_haint(&self) -> u32 {
        let mut h = 0u32;
        for (i, ch) in self.hc.iter().enumerate() {
            if ch.hcint != 0 {
                h |= 1 << i;
            }
        }
        h
    }

    fn update_irq(&self, nvic: &mut Nvic) {
        if (self.gahbcfg & 1) != 0 && (self.gintsts & self.gintmsk) != 0 {
            nvic.pend(self.irq_num);
        }
    }

    fn complete_in_ep(&mut self, ep: usize, nvic: &mut Nvic) {
        let pkt = core::mem::take(&mut self.in_eps[ep].tx_buf);
        self.tx_packets.push_back((ep as u8, pkt));
        self.in_eps[ep].ctl &= !(1 << 31); // clear EPENA
        self.in_eps[ep].int |= 1; // XFRC
        self.gintsts |= 1 << 18; // IEPINT
        self.update_irq(nvic);
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x000 => self.gotgctl,
            0x004 => self.gotgint,
            0x008 => self.gahbcfg,
            0x00C => self.gusbcfg,
            0x010 => self.grstctl | 0x8000_0000,
            0x014 => self.gintsts,
            0x018 => self.gintmsk,
            0x01C | 0x020 => self.rx_status.front().copied().unwrap_or(0),
            0x024 => self.grxfsiz,
            0x028 => self.dieptxf0,
            0x038 => self.gccfg,
            0x03C => self.cid,
            0x104..=0x114 => self.dieptxf[((off - 0x104) >> 2) as usize],
            0x400 => self.hcfg,
            0x404 => self.hfir,
            0x408 => self.hfnum,
            0x410 => 0x0008_0100, // HPTXSTS: 8 request queue spaces, 256 words free
            0x414 => self.compute_haint(),
            0x418 => self.haintmsk,
            0x440 => self.hprt,
            0x500..=0x5FF => {
                let ch = ((off - 0x500) >> 5) as usize;
                let reg = (off - 0x500) & 0x1F;
                if ch >= 8 {
                    return 0;
                }
                match reg {
                    0x00 => self.hc[ch].hcchar,
                    0x04 => self.hc[ch].hcsplt,
                    0x08 => self.hc[ch].hcint,
                    0x0C => self.hc[ch].hcintmsk,
                    0x10 => self.hc[ch].hctsiz,
                    0x14 => self.hc[ch].hcdma,
                    _ => 0,
                }
            }
            0x800 => self.dcfg,
            0x804 => self.dctl,
            0x808 => self.dsts,
            0x810 => self.diepmsk,
            0x814 => self.doepmsk,
            0x818 => self.compute_daint(),
            0x81C => self.daintmsk,
            0x834 => self.diepempmsk,
            0x900..=0x9BF => {
                let ep = ((off - 0x900) >> 5) as usize;
                let reg = (off - 0x900) & 0x1F;
                if ep >= 6 {
                    return 0;
                }
                match reg {
                    0x00 => self.in_eps[ep].ctl,
                    0x08 => self.in_eps[ep].int,
                    0x10 => self.in_eps[ep].tsiz,
                    0x14 => self.in_eps[ep].dma,
                    0x18 => 0x0000_0080, // DTXFSTS: 128 free words
                    _ => 0,
                }
            }
            0xB00..=0xBBF => {
                let ep = ((off - 0xB00) >> 5) as usize;
                let reg = (off - 0xB00) & 0x1F;
                if ep >= 6 {
                    return 0;
                }
                match reg {
                    0x00 => self.out_eps[ep].ctl,
                    0x08 => self.out_eps[ep].int,
                    0x10 => self.out_eps[ep].tsiz,
                    0x14 => self.out_eps[ep].dma,
                    _ => 0,
                }
            }
            0xE00 => self.pcgcctl,
            0x1000..=0x6FFF => self.rx_fifo.front().copied().unwrap_or(0),
            _ => 0,
        }
    }

    pub fn read32(&mut self, off: u32) -> u32 {
        match off {
            0x020 => {
                let w = self.rx_status.pop_front().unwrap_or(0);
                if self.rx_status.is_empty() && self.rx_fifo.is_empty() {
                    self.gintsts &= !(1 << 4); // RXFLVL
                }
                w
            }
            0x1000..=0x6FFF => {
                let w = self.rx_fifo.pop_front().unwrap_or(0);
                if self.rx_fifo.is_empty() && self.rx_status.is_empty() {
                    self.gintsts &= !(1 << 4); // RXFLVL
                }
                w
            }
            _ => self.peek32(off),
        }
    }

    pub fn write32(&mut self, off: u32, val: u32, nvic: &mut Nvic) {
        match off {
            0x000 => self.gotgctl = val,
            0x004 => self.gotgint &= !val,
            0x008 => {
                self.gahbcfg = val;
                self.update_irq(nvic);
            }
            0x00C => self.gusbcfg = val,
            0x010 => {
                if (val & (1 << 4)) != 0 {
                    // RXFFLSH
                    self.rx_fifo.clear();
                    self.rx_status.clear();
                    self.gintsts &= !(1 << 4);
                }
                if (val & (1 << 5)) != 0 {
                    // TXFFLSH
                    for ep in &mut self.in_eps {
                        ep.tx_buf.clear();
                    }
                }
                // CSRST, RXFFLSH, TXFFLSH auto-clear; AHBIDL stays 1
                self.grstctl = (val & !0x31) | 0x8000_0000;
            }
            0x014 => self.gintsts &= !val, // W1C
            0x018 => {
                self.gintmsk = val;
                self.update_irq(nvic);
            }
            0x024 => self.grxfsiz = val,
            0x028 => self.dieptxf0 = val,
            0x038 => self.gccfg = val,
            0x104..=0x114 => self.dieptxf[((off - 0x104) >> 2) as usize] = val,
            0x400 => self.hcfg = val,
            0x404 => self.hfir = val,
            0x418 => self.haintmsk = val,
            0x440 => {
                // W1C: PCDET (bit 1), PENCHNG (bit 3), POCCHNG (bit 5)
                let w1c = val & ((1 << 1) | (1 << 3) | (1 << 5));
                self.hprt &= !w1c;
                let prev_prst = (self.hprt & (1 << 8)) != 0;
                let next_prst = (val & (1 << 8)) != 0;
                let rw_mask = (1 << 8) | (1 << 12) | (0x0F << 13); // PRST | PPWR | PTCTL
                self.hprt = (self.hprt & !rw_mask) | (val & rw_mask);
                // PRST enables connected port (and PENA persists when PRST is cleared)
                if next_prst && !prev_prst && (self.hprt & 1) != 0 {
                    self.hprt |= (1 << 2) | (1 << 3); // PENA | PENCHNG
                    self.gintsts |= 1 << 24; // HPRTINT
                    self.update_irq(nvic);
                }
            }
            0x500..=0x5FF => {
                let ch = ((off - 0x500) >> 5) as usize;
                let reg = (off - 0x500) & 0x1F;
                if ch >= 8 {
                    return;
                }
                match reg {
                    0x00 => {
                        self.hc[ch].hcchar = val;
                        if (val & (1 << 31)) != 0 {
                            // Auto-clear CHENA, complete transfer immediately
                            self.hc[ch].hcchar &= !(1 << 31);
                            self.hc[ch].hcint |= (1 << 0) | (1 << 1); // XFRC | CHH
                            self.gintsts |= 1 << 25; // HCINT
                            self.update_irq(nvic);
                        }
                    }
                    0x04 => self.hc[ch].hcsplt = val,
                    0x08 => {
                        self.hc[ch].hcint &= !val;
                        if self.compute_haint() == 0 {
                            self.gintsts &= !(1 << 25); // HCINT
                        }
                    }
                    0x0C => self.hc[ch].hcintmsk = val,
                    0x10 => self.hc[ch].hctsiz = val,
                    0x14 => self.hc[ch].hcdma = val,
                    _ => {}
                }
            }
            0x800 => self.dcfg = val,
            0x804 => self.dctl = val,
            0x810 => self.diepmsk = val,
            0x814 => self.doepmsk = val,
            0x81C => self.daintmsk = val,
            0x834 => self.diepempmsk = val,
            0x900..=0x9BF => {
                let ep = ((off - 0x900) >> 5) as usize;
                let reg = (off - 0x900) & 0x1F;
                if ep >= 6 {
                    return;
                }
                match reg {
                    0x00 => {
                        self.in_eps[ep].ctl = val;
                        if (val & (1 << 31)) != 0 {
                            self.in_eps[ep].tx_buf.clear();
                            if (self.in_eps[ep].tsiz & 0x7_FFFF) == 0 {
                                // ZLP completes immediately
                                self.complete_in_ep(ep, nvic);
                            }
                        }
                    }
                    0x08 => self.in_eps[ep].int &= !val,
                    0x10 => self.in_eps[ep].tsiz = val,
                    0x14 => self.in_eps[ep].dma = val,
                    _ => {}
                }
            }
            0xB00..=0xBBF => {
                let ep = ((off - 0xB00) >> 5) as usize;
                let reg = (off - 0xB00) & 0x1F;
                if ep >= 6 {
                    return;
                }
                match reg {
                    0x00 => self.out_eps[ep].ctl = val,
                    0x08 => self.out_eps[ep].int &= !val,
                    0x10 => self.out_eps[ep].tsiz = val,
                    0x14 => self.out_eps[ep].dma = val,
                    _ => {}
                }
            }
            0xE00 => self.pcgcctl = val,
            0x1000..=0x6FFF => {
                let ep = ((off - 0x1000) >> 12) as usize;
                if ep >= 6 {
                    return;
                }
                let xfrsiz = (self.in_eps[ep].tsiz & 0x7_FFFF) as usize;
                let bytes = val.to_le_bytes();
                if xfrsiz == 0 {
                    self.in_eps[ep].tx_buf.extend_from_slice(&bytes);
                    self.complete_in_ep(ep, nvic);
                } else {
                    for b in bytes {
                        if self.in_eps[ep].tx_buf.len() < xfrsiz {
                            self.in_eps[ep].tx_buf.push(b);
                        }
                    }
                    if self.in_eps[ep].tx_buf.len() >= xfrsiz {
                        self.complete_in_ep(ep, nvic);
                    }
                }
            }
            _ => {}
        }
    }

    /// 模拟主机向 OUT 端点注入数据包（写入 GRXSTS + RX FIFO 并触发中断）
    pub fn inject_rx_packet(&mut self, ep: u8, pktsts: u8, data: &[u8], nvic: &mut Nvic) {
        let ep_idx = (ep as usize).min(5);
        let grxsts = (ep_idx as u32 & 0x0F)
            | (((data.len() as u32) & 0x07FF) << 4)
            | (((pktsts as u32) & 0x0F) << 17);
        self.rx_status.push_back(grxsts);
        for chunk in data.chunks(4) {
            let mut b = [0u8; 4];
            b[..chunk.len()].copy_from_slice(chunk);
            self.rx_fifo.push_back(u32::from_le_bytes(b));
        }
        self.gintsts |= (1 << 4) | (1 << 19); // RXFLVL | OEPINT
        if pktsts == 6 {
            self.out_eps[ep_idx].int |= 1 << 3; // STUP
        } else {
            self.out_eps[ep_idx].int |= 1; // XFRC
        }
        self.update_irq(nvic);
    }

    /// 模拟 Host 模式下连接外部 USB 设备（speed: 0=HS, 1=FS, 2=LS）
    pub fn connect_host_device(&mut self, speed: u8, nvic: &mut Nvic) {
        self.hprt = (self.hprt & !(0x03 << 17))
            | (((speed as u32) & 0x03) << 17)
            | (1 << 0) // PCSTS
            | (1 << 1); // PCDET
        self.gintsts |= (1 << 0) | (1 << 24); // CMOD=Host | HPRTINT
        self.update_irq(nvic);
    }

    /// 虚拟主机枚举器：发送 8 字节 SETUP 包到 EP0
    pub fn host_send_setup(&mut self, setup: &[u8; 8], nvic: &mut Nvic) {
        self.inject_rx_packet(0, 6, setup, nvic);
    }

    /// 虚拟主机枚举器：发送 GET_DESCRIPTOR(DEVICE) 请求
    pub fn host_get_device_descriptor(&mut self, len: u16, nvic: &mut Nvic) {
        let setup = [
            0x80,
            0x06,
            0x00,
            0x01,
            0x00,
            0x00,
            (len & 0xFF) as u8,
            (len >> 8) as u8,
        ];
        self.host_send_setup(&setup, nvic);
    }

    /// 虚拟主机枚举器：发送 SET_ADDRESS 请求
    pub fn host_set_address(&mut self, addr: u8, nvic: &mut Nvic) {
        let setup = [0x00, 0x05, addr, 0x00, 0x00, 0x00, 0x00, 0x00];
        self.host_send_setup(&setup, nvic);
    }

    /// 虚拟主机枚举器：发送 SET_CONFIGURATION 请求
    pub fn host_set_configuration(&mut self, config: u8, nvic: &mut Nvic) {
        let setup = [0x00, 0x09, config, 0x00, 0x00, 0x00, 0x00, 0x00];
        self.host_send_setup(&setup, nvic);
    }

    /// 虚拟主机枚举器：向指定 CDC/OUT 端点发送数据包
    pub fn host_send_cdc_rx(&mut self, ep: u8, data: &[u8], nvic: &mut Nvic) {
        self.inject_rx_packet(ep, 2, data, nvic);
    }

    /// 虚拟主机枚举器：弹出设备 IN 端点发出的数据包
    pub fn host_pop_tx_packet(&mut self) -> Option<(u8, Vec<u8>)> {
        self.tx_packets.pop_front()
    }
}
