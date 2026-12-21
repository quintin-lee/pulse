use std::collections::VecDeque;

use super::Nvic;

const STA_CMDREND: u32 = 1 << 6;
const STA_CMDSENT: u32 = 1 << 7;
const STA_DATAEND: u32 = 1 << 8;
const STA_DBCKEND: u32 = 1 << 10;
const STA_TXFIFOHE: u32 = 1 << 14;
const STA_RXFIFOHF: u32 = 1 << 15;
const STA_TXFIFOE: u32 = 1 << 18;
const STA_RXFIFOE: u32 = 1 << 19;
const STA_TXDAVL: u32 = 1 << 20;
const STA_RXDAVL: u32 = 1 << 21;
const STA_FIFO_DYNAMIC: u32 =
    STA_TXFIFOHE | STA_RXFIFOHF | STA_TXFIFOE | STA_RXFIFOE | STA_TXDAVL | STA_RXDAVL;

const DEFAULT_CARD_BYTES: usize = 64 * 1024;
const MAX_CARD_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SdioXfer {
    Read { lba: u32, total_bytes: usize },
    Write { lba: u32, total_bytes: usize },
}

/// STM32F1/F4 SDIO 控制器 + 内置虚拟 SDHC 卡
/// - F4: `0x4001_2C00..=0x4001_2CFF` (IRQ 49)
/// - F1: `0x4001_8000..=0x4001_80FF` (IRQ 49)
#[derive(Debug, Clone)]
pub struct Sdio {
    pub irq_num: u8,
    pub power: u32,
    pub clkcr: u32,
    pub arg: u32,
    pub cmd: u32,
    pub respcmd: u32,
    pub resp: [u32; 4],
    pub dtimer: u32,
    pub dlen: u32,
    pub dctrl: u32,
    pub dcount: u32,
    pub sta: u32,
    pub mask: u32,
    app_cmd: bool,
    block_len: u32,
    card: Vec<u8>,
    rx_fifo: VecDeque<u32>,
    tx_fifo: VecDeque<u32>,
    pending_xfer: Option<SdioXfer>,
}

impl Default for Sdio {
    fn default() -> Self {
        Self::new()
    }
}

impl Sdio {
    pub fn new() -> Self {
        Self {
            irq_num: 49,
            power: 0,
            clkcr: 0,
            arg: 0,
            cmd: 0,
            respcmd: 0,
            resp: [0; 4],
            dtimer: 0,
            dlen: 0,
            dctrl: 0,
            dcount: 0,
            sta: 0,
            mask: 0,
            app_cmd: false,
            block_len: 512,
            card: vec![0u8; DEFAULT_CARD_BYTES],
            rx_fifo: VecDeque::new(),
            tx_fifo: VecDeque::new(),
            pending_xfer: None,
        }
    }

    /// 软复位：重置控制器寄存器与 FIFO，但保留已插入的虚拟 SD 卡内容
    pub fn reset(&mut self) {
        self.power = 0;
        self.clkcr = 0;
        self.arg = 0;
        self.cmd = 0;
        self.respcmd = 0;
        self.resp = [0; 4];
        self.dtimer = 0;
        self.dlen = 0;
        self.dctrl = 0;
        self.dcount = 0;
        self.sta = 0;
        self.mask = 0;
        self.app_cmd = false;
        self.block_len = 512;
        self.rx_fifo.clear();
        self.tx_fifo.clear();
        self.pending_xfer = None;
    }

    pub fn attach_card_image(&mut self, data: Vec<u8>) {
        self.card = data;
    }

    pub fn card_bytes(&self) -> &[u8] {
        &self.card
    }

    pub fn capacity_bytes(&self) -> usize {
        self.card.len()
    }

    pub fn sector_count(&self) -> u32 {
        (self.card.len() / 512) as u32
    }

    /// 导入 SD 卡镜像：向上按 512B 扇区补齐并钳位至 [64KB, 16MB]
    pub fn load_image(&mut self, mut data: Vec<u8>) {
        if data.len() > MAX_CARD_BYTES {
            data.truncate(MAX_CARD_BYTES);
        }
        let padded = (data.len() + 511) & !511;
        let target = padded.clamp(DEFAULT_CARD_BYTES, MAX_CARD_BYTES);
        data.resize(target, 0);
        self.card = data;
    }

    /// 导出当前虚拟 SD 卡完整镜像字节
    pub fn export_image(&self) -> Vec<u8> {
        self.card.clone()
    }

    /// 当前是否需要 DMA2 搬运 SDIO FIFO（DTEN=1 && DMAEN=1）
    pub fn has_dma_demand(&self) -> bool {
        if (self.dctrl & 1) == 0 || (self.dctrl & (1 << 3)) == 0 {
            return false;
        }
        if (self.dctrl & (1 << 1)) != 0 {
            !self.rx_fifo.is_empty()
        } else {
            matches!(self.pending_xfer, Some(SdioXfer::Write { .. })) && self.dcount > 0
        }
    }

    fn compute_sta(&self) -> u32 {
        let mut s = self.sta & !STA_FIFO_DYNAMIC;
        if self.tx_fifo.is_empty() {
            s |= STA_TXFIFOE | STA_TXFIFOHE;
        } else {
            s |= STA_TXDAVL;
            if self.tx_fifo.len() <= 8 {
                s |= STA_TXFIFOHE;
            }
        }
        if self.rx_fifo.is_empty() {
            s |= STA_RXFIFOE;
        } else {
            s |= STA_RXDAVL;
            if self.rx_fifo.len() >= 8 {
                s |= STA_RXFIFOHF;
            }
        }
        s
    }

    fn update_irq(&self, nvic: &mut Nvic) {
        if (self.compute_sta() & self.mask) != 0 {
            nvic.pend(self.irq_num);
        }
    }

    fn current_xfer_len(&self) -> usize {
        if self.dlen > 0 {
            self.dlen as usize
        } else {
            self.block_len as usize
        }
    }

    fn start_read_if_ready(&mut self) {
        let Some(SdioXfer::Read { lba, total_bytes }) = self.pending_xfer else {
            return;
        };
        if (self.dctrl & 1) == 0 {
            return;
        }
        let len = total_bytes.max(self.current_xfer_len()).max(4);
        let aligned_len = (len + 3) & !3;
        let offset = (lba as usize).saturating_mul(self.block_len as usize);
        self.rx_fifo.clear();
        for pos in (0..aligned_len).step_by(4) {
            let mut b = [0u8; 4];
            for (k, slot) in b.iter_mut().enumerate() {
                if pos + k < len {
                    *slot = self.card.get(offset + pos + k).copied().unwrap_or(0);
                }
            }
            self.rx_fifo.push_back(u32::from_le_bytes(b));
        }
        self.dcount = len as u32;
        self.pending_xfer = None;
    }

    fn arm_write_if_ready(&mut self) {
        if (self.dctrl & 1) == 0 {
            return;
        }
        let xfer_len = self.current_xfer_len();
        if let Some(SdioXfer::Write {
            ref mut total_bytes,
            ..
        }) = self.pending_xfer
        {
            let len = (*total_bytes).max(xfer_len);
            *total_bytes = len;
            self.dcount = len as u32;
            self.tx_fifo.clear();
        }
    }

    fn commit_write_if_done(&mut self, nvic: &mut Nvic) {
        let Some(SdioXfer::Write { lba, total_bytes }) = self.pending_xfer else {
            return;
        };
        let target_len = if total_bytes > 0 {
            total_bytes
        } else {
            self.current_xfer_len()
        };
        if self.tx_fifo.len() * 4 < target_len {
            return;
        }
        let offset = (lba as usize).saturating_mul(self.block_len as usize);
        let end = offset.saturating_add(target_len);
        if end > self.card.len() && end <= MAX_CARD_BYTES {
            self.card.resize(end, 0);
        }
        let mut written = 0usize;
        while let Some(word) = self.tx_fifo.pop_front() {
            let bytes = word.to_le_bytes();
            for b in bytes {
                if written < target_len && offset + written < self.card.len() {
                    self.card[offset + written] = b;
                }
                written += 1;
            }
        }
        self.dcount = 0;
        self.dctrl &= !1;
        self.pending_xfer = None;
        self.sta |= STA_DATAEND | STA_DBCKEND;
        self.update_irq(nvic);
    }

    fn exec_cmd(&mut self, cmd_reg: u32, nvic: &mut Nvic) {
        let idx = cmd_reg & 0x3F;
        let wait_resp = (cmd_reg >> 6) & 0x03;
        self.respcmd = idx;

        if self.app_cmd {
            self.app_cmd = false;
            match idx {
                41 => self.resp[0] = 0xC0FF_8000, // Ready + SDHC CCS=1
                6 | 51 => self.resp[0] = 0x0000_0920,
                _ => self.resp[0] = 0x0000_0920,
            }
            self.sta |= STA_CMDREND;
            self.update_irq(nvic);
            return;
        }

        match idx {
            0 => {
                self.app_cmd = false;
                self.pending_xfer = None;
                self.rx_fifo.clear();
                self.tx_fifo.clear();
                self.sta |= STA_CMDSENT;
            }
            2 => {
                // Synthetic 128-bit CID ("PLUSD")
                self.resp = [0x0050_4C55, 0x5344_3031, 0x1000_0001, 0x0000_0001];
                self.sta |= STA_CMDREND;
            }
            3 => {
                self.resp[0] = 0x0001_0000; // RCA = 1
                self.sta |= STA_CMDREND;
            }
            7 => {
                self.resp[0] = 0x0000_0700;
                self.sta |= STA_CMDREND;
            }
            8 => {
                self.resp[0] = self.arg & 0x0FFF; // Echo check pattern (e.g. 0x1AA)
                self.sta |= STA_CMDREND;
            }
            9 => {
                // CSD v2.0 encoding capacity in 512KB units
                let c_size = (self.card.len() / (512 * 1024)).saturating_sub(1) as u32;
                self.resp = [
                    0x400E_0032,
                    0x5B59_0000 | ((c_size >> 16) & 0x3F),
                    ((c_size & 0xFFFF) << 16) | 0x7F80,
                    0x0A40_0001,
                ];
                self.sta |= STA_CMDREND;
            }
            12 => {
                self.pending_xfer = None;
                self.rx_fifo.clear();
                self.tx_fifo.clear();
                self.dctrl &= !1;
                self.resp[0] = 0x0000_0900;
                self.sta |= STA_CMDREND;
            }
            13 => {
                self.resp[0] = 0x0000_0900; // READY_FOR_DATA | TRAN
                self.sta |= STA_CMDREND;
            }
            16 => {
                self.block_len = self.arg.clamp(1, 2048);
                self.resp[0] = 0x0000_0900;
                self.sta |= STA_CMDREND;
            }
            17 | 18 => {
                let len = self.current_xfer_len();
                self.pending_xfer = Some(SdioXfer::Read {
                    lba: self.arg,
                    total_bytes: len,
                });
                self.resp[0] = 0x0000_0900;
                self.sta |= STA_CMDREND;
                self.start_read_if_ready();
            }
            24 | 25 => {
                let len = self.current_xfer_len();
                self.pending_xfer = Some(SdioXfer::Write {
                    lba: self.arg,
                    total_bytes: len,
                });
                self.resp[0] = 0x0000_0900;
                self.sta |= STA_CMDREND;
                self.arm_write_if_ready();
            }
            55 => {
                self.app_cmd = true;
                self.resp[0] = 0x0000_0120;
                self.sta |= STA_CMDREND;
            }
            _ => {
                self.resp[0] = 0x0000_0900;
                if wait_resp != 0 {
                    self.sta |= STA_CMDREND;
                } else {
                    self.sta |= STA_CMDSENT;
                }
            }
        }
        self.update_irq(nvic);
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.power,
            0x04 => self.clkcr,
            0x08 => self.arg,
            0x0C => self.cmd,
            0x10 => self.respcmd,
            0x14 => self.resp[0],
            0x18 => self.resp[1],
            0x1C => self.resp[2],
            0x20 => self.resp[3],
            0x24 => self.dtimer,
            0x28 => self.dlen,
            0x2C => self.dctrl,
            0x30 => self.dcount,
            0x34 => self.compute_sta(),
            0x3C => self.mask,
            0x48 => self.rx_fifo.len() as u32,
            0x80 => self.rx_fifo.front().copied().unwrap_or(0),
            _ => 0,
        }
    }

    pub fn read32(&mut self, off: u32, nvic: &mut Nvic) -> u32 {
        if off == 0x80 {
            let word = self.rx_fifo.pop_front().unwrap_or(0);
            self.dcount = self.dcount.saturating_sub(4);
            if self.rx_fifo.is_empty() && (self.dctrl & 1) != 0 {
                self.dcount = 0;
                self.dctrl &= !1;
                self.sta |= STA_DATAEND | STA_DBCKEND;
                self.update_irq(nvic);
            }
            return word;
        }
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32, nvic: &mut Nvic) {
        match off {
            0x00 => self.power = val & 0x03,
            0x04 => self.clkcr = val & 0x7FFF,
            0x08 => self.arg = val,
            0x0C => {
                self.cmd = val;
                if (val & (1 << 10)) != 0 {
                    // CPSMEN
                    self.exec_cmd(val, nvic);
                }
            }
            0x24 => self.dtimer = val,
            0x28 => self.dlen = val & 0x01FF_FFFF,
            0x2C => {
                self.dctrl = val;
                if (val & 1) != 0 {
                    // DTEN
                    if matches!(self.pending_xfer, Some(SdioXfer::Read { .. })) {
                        self.start_read_if_ready();
                    } else if matches!(self.pending_xfer, Some(SdioXfer::Write { .. })) {
                        self.arm_write_if_ready();
                    }
                    self.update_irq(nvic);
                }
            }
            0x38 => self.sta &= !val, // ICR
            0x3C => {
                self.mask = val;
                self.update_irq(nvic);
            }
            0x80 => {
                self.tx_fifo.push_back(val);
                self.dcount = self.dcount.saturating_sub(4);
                self.commit_write_if_done(nvic);
            }
            _ => {}
        }
    }
}
