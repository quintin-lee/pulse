use std::collections::VecDeque;

use super::Nvic;

/// STM32F407 以太网 MAC + 虚拟 PHY（LAN8720A/DP83848 兼容）
/// - 地址: `0x4002_8000..=0x4002_93FF` (IRQ 61)
#[derive(Debug, Clone)]
pub struct EthMac {
    pub irq_num: u8,
    // MAC registers
    pub maccr: u32,
    pub macffr: u32,
    pub machthr: u32,
    pub machtlr: u32,
    pub macmiiar: u32,
    pub macmiidr: u32,
    pub macfcr: u32,
    pub macvlantr: u32,
    pub macsr: u32,
    pub macimr: u32,
    pub maca_hr: [u32; 4],
    pub maca_lr: [u32; 4],
    // IEEE 1588 PTP registers (0x0700..=0x0728)
    pub ptptscr: u32,
    pub ptpssir: u32,
    pub ptptshr: u32,
    pub ptptslr: u32,
    pub ptptshur: u32,
    pub ptptslur: u32,
    pub ptptsar: u32,
    pub ptptthr: u32,
    pub ptpttlr: u32,
    pub ptptssr: u32,
    pub phy_regs: [u16; 32],
    // DMA registers
    pub dmabmr: u32,
    pub dmardlar: u32,
    pub dmatdlar: u32,
    pub dmasr: u32,
    pub dmaomr: u32,
    pub dmaier: u32,
    pub dmachtdr: u32,
    pub dmachrdr: u32,
    pub dmachtbar: u32,
    pub dmachrbar: u32,
    pub tx_poll_pending: bool,
    pub rx_poll_pending: bool,
    pub tx_frames: VecDeque<Vec<u8>>,
    pub rx_queue: VecDeque<Vec<u8>>,
}

impl Default for EthMac {
    fn default() -> Self {
        Self::new()
    }
}

impl EthMac {
    fn default_phy() -> [u16; 32] {
        let mut regs = [0u16; 32];
        regs[0] = 0x3140; // PHY_BSCR (PHY Control)：全双工+自协商+100M（ST HAL 约定值）
        regs[1] = 0x782D; // PHY_BMR (BMSR)：链路 up、100FD 能力
        regs[2] = 0x88E1; // PHYID1：Marvell 88E1112（ST HAL ReadPHYID 读 reg2/3）
        regs[3] = 0x5112; // PHYID2
        regs[4] = 0x01E1; // PHY_ANAR：100FD/100HD/10FD/10HD + 自协商选择
        regs[5] = 0x0330; // PHY_ANLPAR：虚拟远端能力（同型 88E1112）
        regs[6] = 0x0001; // PHY_ANER：自协商完成
                          // reg 7..=31 保留 0
        regs
    }

    pub fn new() -> Self {
        Self {
            irq_num: 61,
            maccr: 0,
            macffr: 0,
            machthr: 0,
            machtlr: 0,
            macmiiar: 0,
            macmiidr: 0,
            macfcr: 0,
            macvlantr: 0,
            macsr: 0,
            macimr: 0,
            maca_hr: [0x0000_FFFF; 4],
            maca_lr: [0xFFFF_FFFF; 4],
            ptptscr: 0x0000_2000,
            ptpssir: 0,
            ptptshr: 0,
            ptptslr: 0,
            ptptshur: 0,
            ptptslur: 0,
            ptptsar: 0,
            ptptthr: 0,
            ptpttlr: 0,
            ptptssr: 0,
            phy_regs: Self::default_phy(),
            dmabmr: 0x0002_0101,
            dmardlar: 0,
            dmatdlar: 0,
            dmasr: 0,
            dmaomr: 0,
            dmaier: 0,
            dmachtdr: 0,
            dmachrdr: 0,
            dmachtbar: 0,
            dmachrbar: 0,
            tx_poll_pending: false,
            rx_poll_pending: false,
            tx_frames: VecDeque::new(),
            rx_queue: VecDeque::new(),
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new();
    }

    fn reset_dma(&mut self) {
        self.dmabmr = 0x0002_0100; // SR auto-cleared
        self.dmardlar = 0;
        self.dmatdlar = 0;
        self.dmasr = 0;
        self.dmaomr = 0;
        self.dmaier = 0;
        self.dmachtdr = 0;
        self.dmachrdr = 0;
        self.dmachtbar = 0;
        self.dmachrbar = 0;
        self.tx_poll_pending = false;
        self.rx_poll_pending = false;
    }

    pub fn inject_rx_frame(&mut self, frame: Vec<u8>) {
        self.rx_queue.push_back(frame);
        self.rx_poll_pending = true;
    }

    pub fn take_tx_poll_pending(&mut self) -> bool {
        let p = self.tx_poll_pending;
        self.tx_poll_pending = false;
        p
    }

    pub fn take_rx_poll_pending(&mut self) -> bool {
        let p = self.rx_poll_pending;
        self.rx_poll_pending = false;
        p
    }

    pub fn update_irq(&self, nvic: &mut Nvic) {
        let active = self.dmasr & self.dmaier & 0x0001_FFFF;
        if active != 0 && ((self.dmaier & (1 << 16)) != 0 || (active & 0x0000_0041) != 0) {
            nvic.pend(self.irq_num);
        }
    }

    fn eth_crc32(bytes: &[u8]) -> u32 {
        let mut crc = 0xFFFF_FFFFu32;
        for &b in bytes {
            crc ^= b as u32;
            for _ in 0..8 {
                if (crc & 1) != 0 {
                    crc = (crc >> 1) ^ 0xEDB8_8320;
                } else {
                    crc >>= 1;
                }
            }
        }
        !crc
    }

    /// 计算 Synopsys/STM32 MAC 组播哈希表索引 (0..63)
    pub fn multicast_hash_index(mac: &[u8]) -> u8 {
        let crc = Self::eth_crc32(mac);
        ((crc & 0x3F) as u8).reverse_bits() >> 2
    }

    fn matches_mac_slot(lr: u32, hr: u32, dst: &[u8], use_mbc: bool) -> bool {
        let mac = [
            lr as u8,
            (lr >> 8) as u8,
            (lr >> 16) as u8,
            (lr >> 24) as u8,
            hr as u8,
            (hr >> 8) as u8,
        ];
        if use_mbc {
            let mbc = (hr >> 24) & 0x3F;
            (0..6).all(|b| (mbc & (1 << b)) != 0 || dst[b] == mac[b])
        } else {
            dst == mac
        }
    }

    /// 根据 MACFFR / MACCR.LM / MACA0..3 判断接收以太网帧是否通过硬件过滤
    pub fn frame_passes_filter(&self, frame: &[u8]) -> bool {
        if frame.len() < 6 {
            return false;
        }
        // Bypass: Receive All (RA), Promiscuous Mode (PM), Loopback (LM)
        if (self.macffr & ((1 << 31) | (1 << 0))) != 0 || (self.maccr & (1 << 12)) != 0 {
            return true;
        }
        // Bypass when MACA0 is left at unconfigured reset default (FF:FF:FF:FF:FF:FF)
        if (self.maca_hr[0] & 0xFFFF) == 0xFFFF && self.maca_lr[0] == 0xFFFF_FFFF {
            return true;
        }
        let dst = &frame[0..6];
        // Broadcast
        if dst == [0xFF; 6] {
            return (self.macffr & (1 << 5)) == 0; // BFD = 0 allows broadcast
        }
        // Multicast
        if (dst[0] & 1) != 0 {
            if (self.macffr & (1 << 4)) != 0 {
                return true; // PAM: Pass All Multicast
            }
            if (self.macffr & (1 << 2)) != 0 {
                // HM: Hash Multicast
                let idx = Self::multicast_hash_index(dst);
                let bit = 1u32 << (idx & 0x1F);
                return if idx >= 32 {
                    (self.machthr & bit) != 0
                } else {
                    (self.machtlr & bit) != 0
                };
            }
            return false;
        }
        // Unicast: MACA0 (always active) + MACA1..3 (AE bit 31)
        if Self::matches_mac_slot(self.maca_lr[0], self.maca_hr[0], dst, false) {
            return true;
        }
        for i in 1..4 {
            if (self.maca_hr[i] & (1 << 31)) != 0
                && Self::matches_mac_slot(self.maca_lr[i], self.maca_hr[i], dst, true)
            {
                return true;
            }
        }
        false
    }

    fn internet_checksum_sum(data: &[u8]) -> u32 {
        let mut sum = 0u32;
        let (chunks, rem) = data.as_chunks::<2>();
        for &c in chunks {
            sum += u16::from_be_bytes(c) as u32;
        }
        if let Some(&last) = rem.first() {
            sum += (last as u32) << 8;
        }
        sum
    }

    fn finish_checksum(mut sum: u32) -> u16 {
        while (sum >> 16) != 0 {
            sum = (sum & 0xFFFF) + (sum >> 16);
        }
        !(sum as u16)
    }

    /// TX 硬件校验和卸载（cic 来自 TDES0[23:22]：1=仅 IPv4 头，2/3=IPv4 + ICMP/TCP/UDP）
    pub fn apply_tx_checksum_offload(frame: &mut [u8], cic: u32) {
        if cic == 0 || frame.len() < 34 {
            return;
        }
        let mut l3 = 14usize;
        if frame[12] == 0x81 && frame[13] == 0x00 {
            if frame.len() < 38 {
                return;
            }
            l3 = 18;
        }
        if frame[l3 - 2] != 0x08 || frame[l3 - 1] != 0x00 {
            return;
        }
        if (frame[l3] >> 4) != 4 {
            return;
        }
        let ihl = ((frame[l3] & 0x0F) as usize) * 4;
        if ihl < 20 || frame.len() < l3 + ihl {
            return;
        }
        let total_len = u16::from_be_bytes([frame[l3 + 2], frame[l3 + 3]]) as usize;
        let ip_end = if total_len >= ihl {
            (l3 + total_len).min(frame.len())
        } else {
            frame.len()
        };

        // IPv4 header checksum
        frame[l3 + 10] = 0;
        frame[l3 + 11] = 0;
        let ip_ck = Self::finish_checksum(Self::internet_checksum_sum(&frame[l3..l3 + ihl]));
        let ip_bytes = ip_ck.to_be_bytes();
        frame[l3 + 10] = ip_bytes[0];
        frame[l3 + 11] = ip_bytes[1];

        if cic < 2 {
            return;
        }
        let proto = frame[l3 + 9];
        let l4 = l3 + ihl;
        let l4_len = ip_end.saturating_sub(l4);
        match proto {
            1 if l4_len >= 4 => {
                // ICMP
                frame[l4 + 2] = 0;
                frame[l4 + 3] = 0;
                let ck = Self::finish_checksum(Self::internet_checksum_sum(&frame[l4..ip_end]));
                let b = ck.to_be_bytes();
                frame[l4 + 2] = b[0];
                frame[l4 + 3] = b[1];
            }
            6 if l4_len >= 20 => {
                // TCP with IPv4 pseudo-header
                frame[l4 + 16] = 0;
                frame[l4 + 17] = 0;
                let mut sum = Self::internet_checksum_sum(&frame[l3 + 12..l3 + 20]); // src + dst
                sum += proto as u32;
                sum += l4_len as u32;
                sum += Self::internet_checksum_sum(&frame[l4..ip_end]);
                let ck = Self::finish_checksum(sum);
                let b = ck.to_be_bytes();
                frame[l4 + 16] = b[0];
                frame[l4 + 17] = b[1];
            }
            17 if l4_len >= 8 => {
                // UDP with IPv4 pseudo-header
                frame[l4 + 6] = 0;
                frame[l4 + 7] = 0;
                let mut sum = Self::internet_checksum_sum(&frame[l3 + 12..l3 + 20]); // src + dst
                sum += proto as u32;
                sum += l4_len as u32;
                sum += Self::internet_checksum_sum(&frame[l4..ip_end]);
                let mut ck = Self::finish_checksum(sum);
                if ck == 0 {
                    ck = 0xFFFF; // RFC 768
                }
                let b = ck.to_be_bytes();
                frame[l4 + 6] = b[0];
                frame[l4 + 7] = b[1];
            }
            _ => {}
        }
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x0000 => self.maccr,
            0x0004 => self.macffr,
            0x0008 => self.machthr,
            0x000C => self.machtlr,
            0x0010 => self.macmiiar,
            0x0014 => self.macmiidr,
            0x0018 => self.macfcr,
            0x001C => self.macvlantr,
            0x0038 => self.macsr,
            0x003C => self.macimr,
            0x0040 | 0x0048 | 0x0050 | 0x0058 => self.maca_hr[((off - 0x0040) >> 3) as usize],
            0x0044 | 0x004C | 0x0054 | 0x005C => self.maca_lr[((off - 0x0044) >> 3) as usize],
            0x0700 => self.ptptscr,
            0x0704 => self.ptpssir,
            0x0708 => self.ptptshr,
            0x070C => self.ptptslr,
            0x0710 => self.ptptshur,
            0x0714 => self.ptptslur,
            0x0718 => self.ptptsar,
            0x071C => self.ptptthr,
            0x0720 => self.ptpttlr,
            0x0728 => self.ptptssr,
            0x1000 => self.dmabmr,
            0x100C => self.dmardlar,
            0x1010 => self.dmatdlar,
            0x1014 => self.dmasr,
            0x1018 => self.dmaomr,
            0x101C => self.dmaier,
            0x1048 => self.dmachtdr,
            0x104C => self.dmachrdr,
            0x1050 => self.dmachtbar,
            0x1054 => self.dmachrbar,
            _ => 0,
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32, nvic: &mut Nvic) {
        match off {
            0x0000 => self.maccr = val,
            0x0004 => self.macffr = val,
            0x0008 => self.machthr = val,
            0x000C => self.machtlr = val,
            0x0010 => {
                if (val & 1) != 0 {
                    // MB set: execute MDIO read/write immediately
                    let reg = ((val >> 6) & 0x1F) as usize;
                    let is_write = (val & (1 << 1)) != 0;
                    if is_write {
                        self.phy_regs[reg] = self.macmiidr as u16;
                    } else {
                        self.macmiidr = self.phy_regs[reg] as u32;
                    }
                    self.macmiiar = val & !1; // auto-clear MB
                } else {
                    self.macmiiar = val;
                }
            }
            0x0014 => self.macmiidr = val & 0xFFFF,
            0x0018 => self.macfcr = val,
            0x001C => self.macvlantr = val & 0xFFFF,
            0x0038 => self.macsr &= !val,
            0x003C => self.macimr = val,
            0x0040 | 0x0048 | 0x0050 | 0x0058 => self.maca_hr[((off - 0x0040) >> 3) as usize] = val,
            0x0044 | 0x004C | 0x0054 | 0x005C => self.maca_lr[((off - 0x0044) >> 3) as usize] = val,
            0x0700 => {
                if (val & (1 << 2)) != 0 {
                    // TSSTI: initialize system time from update registers
                    self.ptptshr = self.ptptshur;
                    self.ptptslr = self.ptptslur & 0x7FFF_FFFF;
                }
                if (val & (1 << 3)) != 0 {
                    // TSSTU: add/subtract update registers
                    let max_ss: u64 = if (val & (1 << 9)) != 0 {
                        1_000_000_000
                    } else {
                        0x8000_0000
                    };
                    let add_sub = (self.ptptslur & (1 << 31)) != 0;
                    let d_sec = self.ptptshur;
                    let d_ss = (self.ptptslur & 0x7FFF_FFFF) as u64;
                    if add_sub {
                        let mut sec = self.ptptshr.wrapping_sub(d_sec);
                        let mut ss = self.ptptslr as i64 - d_ss as i64;
                        if ss < 0 {
                            sec = sec.wrapping_sub(1);
                            ss += max_ss as i64;
                        }
                        self.ptptshr = sec;
                        self.ptptslr = ss as u32;
                    } else {
                        let mut sec = self.ptptshr.wrapping_add(d_sec);
                        let mut ss = self.ptptslr as u64 + d_ss;
                        if ss >= max_ss {
                            sec = sec.wrapping_add(1);
                            ss -= max_ss;
                        }
                        self.ptptshr = sec;
                        self.ptptslr = ss as u32;
                    }
                }
                self.ptptscr = val & !((1 << 2) | (1 << 3)); // auto-clear TSSTI & TSSTU
            }
            0x0704 => self.ptpssir = val & 0xFF,
            0x0710 => self.ptptshur = val,
            0x0714 => self.ptptslur = val,
            0x0718 => self.ptptsar = val,
            0x071C => self.ptptthr = val,
            0x0720 => self.ptpttlr = val,
            0x0728 => self.ptptssr &= !val,
            0x1000 => {
                if (val & 1) != 0 {
                    self.reset_dma();
                } else {
                    self.dmabmr = val;
                }
            }
            0x1004 => self.tx_poll_pending = true, // DMATPDR
            0x1008 => self.rx_poll_pending = true, // DMARPDR
            0x100C => {
                self.dmardlar = val;
                self.dmachrdr = val;
            }
            0x1010 => {
                self.dmatdlar = val;
                self.dmachtdr = val;
            }
            0x1014 => self.dmasr &= !val, // W1C
            0x1018 => self.dmaomr = val,
            0x101C => {
                self.dmaier = val;
                self.update_irq(nvic);
            }
            _ => {}
        }
    }
}
