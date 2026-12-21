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
        regs[0] = 0x3100; // BMCR: Auto-Neg enabled, 100Mbps, Full-duplex
        regs[1] = 0x782D; // BMSR: Link up, Auto-Neg complete
        regs[2] = 0x0007; // PHYIDR1
        regs[3] = 0xC0F1; // PHYIDR2
        regs[4] = 0x01E1; // ANAR
        regs[5] = 0x45E1; // ANLPAR
        regs[31] = 0x1018; // PHY Special Control/Status: 100Mbps FD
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
