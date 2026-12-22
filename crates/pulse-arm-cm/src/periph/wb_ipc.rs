//! STM32WB 双核 IPC 外设：HSEM 硬件信号量与 IPCC 核间邮箱（含虚拟 CPU2 BLE 协处理器应答桩）。
//!
//! - `HSEM`: `0x5800_1400..=0x5800_15FF` (IRQ 46)
//! - `IPCC`: `0x5800_0C00..=0x5800_0CFF` (RX IRQ 44, TX IRQ 45)

use super::Nvic;

/// STM32WB 32 通道硬件信号量 HSEM
#[derive(Debug, Clone)]
pub struct Hsem {
    pub irq_num: u8,
    pub locks: [u32; 32],
    pub c1ier: u32,
    pub c1isr: u32,
    pub cr: u32,
    pub keyr: u32,
}

impl Default for Hsem {
    fn default() -> Self {
        Self::new(46)
    }
}

impl Hsem {
    pub const CPU1_CORE_ID: u32 = 4;

    pub fn new(irq_num: u8) -> Self {
        Self {
            irq_num,
            locks: [0; 32],
            c1ier: 0,
            c1isr: 0,
            cr: 0,
            keyr: 0,
        }
    }

    pub fn reset(&mut self) {
        let irq = self.irq_num;
        *self = Self::new(irq);
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00..=0x7C if (off & 3) == 0 => self.locks[(off >> 2) as usize],
            0x80..=0xFC if (off & 3) == 0 => self.locks[((off - 0x80) >> 2) as usize],
            0x100 => self.c1ier,
            0x108 => self.c1isr,
            0x10C => self.c1isr & self.c1ier, // C1MISR
            0x140 => self.cr,
            0x144 => self.keyr,
            _ => 0,
        }
    }

    /// 1 步快速加锁（RLR 读取）
    pub fn read32(&mut self, off: u32) -> u32 {
        if (0x80..=0xFC).contains(&off) && (off & 3) == 0 {
            let idx = ((off - 0x80) >> 2) as usize;
            if (self.locks[idx] & (1 << 31)) == 0 {
                self.locks[idx] = (1 << 31) | (Self::CPU1_CORE_ID << 8);
            }
            return self.locks[idx];
        }
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32, nvic: &mut Nvic) {
        match off {
            0x00..=0x7C if (off & 3) == 0 => {
                let idx = (off >> 2) as usize;
                let cur = self.locks[idx];
                if (val & (1 << 31)) != 0 {
                    // 2 步加锁
                    if (cur & (1 << 31)) == 0 {
                        self.locks[idx] = val & 0x8000_0FFF;
                    }
                } else {
                    // 解锁（匹配 COREID 与 PROCID）
                    let mask = 0x0FFF;
                    if (cur & (1 << 31)) != 0 && (cur & mask) == (val & mask) {
                        self.locks[idx] = 0;
                        let bit = 1u32 << idx;
                        self.c1isr |= bit;
                        if (self.c1ier & bit) != 0 {
                            nvic.pend(self.irq_num);
                        }
                    }
                }
            }
            0x100 => {
                self.c1ier = val;
                if (self.c1isr & self.c1ier) != 0 {
                    nvic.pend(self.irq_num);
                }
            }
            0x104 => self.c1isr &= !val, // C1ICR W1C
            0x140 => {
                if (val >> 16) == (self.keyr >> 16) {
                    self.cr = val;
                    let core = (val >> 8) & 0x0F;
                    for (idx, lock) in self.locks.iter_mut().enumerate() {
                        if (*lock & (1 << 31)) != 0 && ((*lock >> 8) & 0x0F) == core {
                            *lock = 0;
                            self.c1isr |= 1u32 << idx;
                        }
                    }
                    if (self.c1isr & self.c1ier) != 0 {
                        nvic.pend(self.irq_num);
                    }
                }
            }
            0x144 => self.keyr = val,
            _ => {}
        }
    }
}

/// STM32WB 6 通道核间通信控制器 IPCC（含虚拟 CPU2 BLE 协处理器应答桩）
#[derive(Debug, Clone)]
pub struct Ipcc {
    pub rx_irq_num: u8,
    pub tx_irq_num: u8,
    pub c1cr: u32,
    pub c1mr: u32,
    pub c1toc2sr: u32,
    pub c2toc1sr: u32,
    pub auto_ack_cpu2: bool,
    pub last_cpu1_tx_mask: u32,
}

impl Default for Ipcc {
    fn default() -> Self {
        Self::new(44, 45)
    }
}

impl Ipcc {
    pub fn new(rx_irq_num: u8, tx_irq_num: u8) -> Self {
        Self {
            rx_irq_num,
            tx_irq_num,
            c1cr: 0,
            c1mr: 0x003F_003F,
            c1toc2sr: 0,
            c2toc1sr: 0,
            auto_ack_cpu2: true,
            last_cpu1_tx_mask: 0,
        }
    }

    pub fn reset(&mut self) {
        let (rx, tx, auto) = (self.rx_irq_num, self.tx_irq_num, self.auto_ack_cpu2);
        *self = Self::new(rx, tx);
        self.auto_ack_cpu2 = auto;
    }

    fn update_irqs(&self, nvic: &mut Nvic) {
        // RX occupied interrupt (C2TOC1SR bits[5:0] unmasked when C1MR bit == 0)
        if (self.c1cr & 1) != 0 {
            let rx_unmasked = (!self.c1mr) & 0x3F;
            if (self.c2toc1sr & rx_unmasked) != 0 {
                nvic.pend(self.rx_irq_num);
            }
        }
        // TX free interrupt (C1TOC2SR bits[5:0] == 0 and unmasked when C1MR bit[21:16] == 0)
        if (self.c1cr & (1 << 16)) != 0 {
            let tx_unmasked = (!(self.c1mr >> 16)) & 0x3F;
            if ((!self.c1toc2sr) & tx_unmasked) != 0 {
                nvic.pend(self.tx_irq_num);
            }
        }
    }

    /// 测试/宿主钩子：模拟 CPU2 向 CPU1 投递通道 `ch`（0..6）消息
    pub fn inject_cpu2_rx(&mut self, ch: usize, nvic: &mut Nvic) {
        if ch < 6 {
            self.c2toc1sr |= 1u32 << ch;
            self.update_irqs(nvic);
        }
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.c1cr,
            0x04 => self.c1mr,
            0x0C => self.c1toc2sr,
            0x10 | 0x1C => self.c2toc1sr,
            _ => 0,
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32, nvic: &mut Nvic) {
        match off {
            0x00 => {
                self.c1cr = val;
                self.update_irqs(nvic);
            }
            0x04 => {
                self.c1mr = val;
                self.update_irqs(nvic);
            }
            0x08 => {
                // C1SCR: bits[5:0] clear C2TOC1SR (RX ack); bits[21:16] set C1TOC2SR (TX trigger)
                let clr = val & 0x3F;
                let set = (val >> 16) & 0x3F;
                self.c2toc1sr &= !clr;
                self.c1toc2sr |= set;
                if set != 0 {
                    self.last_cpu1_tx_mask = set;
                    if self.auto_ack_cpu2 {
                        // 虚拟 CPU2 BLE 协处理器立即消费并回执
                        self.c1toc2sr &= !set;
                        self.c2toc1sr |= set;
                    }
                }
                self.update_irqs(nvic);
            }
            _ => {}
        }
    }
}
