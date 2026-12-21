use std::collections::BTreeMap;

use super::Stm32Variant;

/// STM32 低功耗运行模式（由 `SCB.SCR.SLEEPDEEP` + `PWR.CR.PDDS` + `WFI/WFE` 决定）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum LowPowerMode {
    #[default]
    Active,
    Sleep,
    Stop,
    Standby,
}

/// PWR 电源控制外设 (0x4000_7000..=0x4000_70FF，F0/F1/F4)
#[derive(Debug, Clone)]
pub struct Pwr {
    pub variant: Stm32Variant,
    pub cr: u32,
    pub csr: u32,
}

impl Pwr {
    pub fn new(variant: Stm32Variant) -> Self {
        let is_f4 = variant == Stm32Variant::F4;
        Self {
            variant,
            cr: if is_f4 { 0x0000_4000 } else { 0 }, // F4: VOS=1
            csr: if is_f4 { 0x0000_4000 } else { 0 }, // F4: VOSRDY=1
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new(self.variant);
    }

    #[inline]
    pub fn dbp_enabled(&self) -> bool {
        (self.cr & (1 << 8)) != 0
    }

    #[inline]
    pub fn pdds_enabled(&self) -> bool {
        (self.cr & (1 << 1)) != 0
    }

    #[inline]
    pub fn ewup_enabled(&self) -> bool {
        (self.csr & (1 << 8)) != 0
    }

    pub fn set_wakeup_flag(&mut self) {
        self.csr |= 1; // WUF
    }

    pub fn set_standby_flag(&mut self) {
        self.csr |= 1 << 1; // SBF
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.cr,
            0x04 => self.csr,
            _ => 0,
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32) {
        match off {
            0x00 => {
                // CWUF (bit 2) clears CSR.WUF (bit 0); CSBF (bit 3) clears CSR.SBF (bit 1)
                if (val & (1 << 2)) != 0 {
                    self.csr &= !1;
                }
                if (val & (1 << 3)) != 0 {
                    self.csr &= !(1 << 1);
                }
                // CWUF / CSBF are write-only trigger bits
                self.cr = val & !0x0C;
                if self.variant == Stm32Variant::F4 {
                    // VOS (bits 15:14): VOSRDY (CSR bit 14) stays ready when non-zero
                    if (self.cr & 0xC000) != 0 {
                        self.csr |= 1 << 14;
                    } else {
                        self.csr &= !(1 << 14);
                    }
                }
            }
            0x04 => {
                // WUF (0), SBF (1), PVDO (2), BRR (3), VOSRDY (14) are read-only
                let ro_mask = if self.variant == Stm32Variant::F4 {
                    0x0000_400F
                } else {
                    0x0000_0007
                };
                self.csr = (self.csr & ro_mask) | (val & !ro_mask);
                if self.variant == Stm32Variant::F4 {
                    // BRE (bit 9) mirrors BRR (bit 3)
                    if (val & (1 << 9)) != 0 {
                        self.csr |= 1 << 3;
                    } else {
                        self.csr &= !(1 << 3);
                    }
                }
            }
            _ => {}
        }
    }
}

/// STM32F1 备份寄存器 BKP (0x4000_6C00..=0x4000_6CFF)
///
/// `dr` 在软复位 (`reset()`) 下保持内容，模拟 VBAT 备份域掉电保持。
#[derive(Debug, Clone)]
pub struct Bkp {
    pub dr: [u16; 42],
    pub rtccr: u16,
    pub cr: u16,
    pub csr: u16,
}

impl Default for Bkp {
    fn default() -> Self {
        Self::new()
    }
}

impl Bkp {
    pub fn new() -> Self {
        Self {
            dr: [0; 42],
            rtccr: 0,
            cr: 0,
            csr: 0,
        }
    }

    pub fn reset(&mut self) {
        // 备份域数据寄存器 DR1..DR42 在软复位时保留
        self.rtccr = 0;
        self.cr = 0;
        self.csr = 0;
    }

    #[inline]
    fn dr_index(off: u32) -> Option<usize> {
        match off {
            0x04..=0x28 if (off & 3) == 0 => Some(((off - 0x04) >> 2) as usize),
            0x40..=0xBC if (off & 3) == 0 => Some(10 + ((off - 0x40) >> 2) as usize),
            _ => None,
        }
    }

    pub fn peek32(&self, off: u32) -> u32 {
        if let Some(i) = Self::dr_index(off) {
            return self.dr[i] as u32;
        }
        match off {
            0x2C => self.rtccr as u32,
            0x30 => self.cr as u32,
            0x34 => self.csr as u32,
            _ => 0,
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32) {
        if let Some(i) = Self::dr_index(off) {
            self.dr[i] = val as u16;
            return;
        }
        match off {
            0x2C => self.rtccr = (val & 0x03FF) as u16,
            0x30 => self.cr = (val & 0x0003) as u16,
            0x34 => {
                // CTE (bit 0) clears TEF (bit 8); CTI (bit 1) clears TIF (bit 9)
                let mut csr = (self.csr & 0x0300) | ((val as u16) & 0x0004);
                if (val & 1) != 0 {
                    csr &= !(1 << 8);
                }
                if (val & 2) != 0 {
                    csr &= !(1 << 9);
                }
                self.csr = csr;
            }
            _ => {}
        }
    }
}

/// 待执行的 FLASH 擦除操作（由 `ArmCmMcu::after_mmio_write` 消费并作用于 `flash` 数组）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FlashOp {
    PageErase(u32),
    SectorErase(u8),
    MassErase,
}

/// STM32 FLASH 控制接口 (F0/F1: 0x4002_2000, F4: 0x4002_3C00)
#[derive(Debug, Clone)]
pub struct FlashCtrl {
    pub variant: Stm32Variant,
    pub acr: u32,
    pub sr: u32,
    pub cr: u32,
    pub ar: u32,
    pub optcr: u32,
    key_stage: u8,
    opt_key_stage: u8,
    pub opt_unlocked: bool,
    pending_op: Option<FlashOp>,
}

impl FlashCtrl {
    pub fn new(variant: Stm32Variant) -> Self {
        let is_f4 = variant == Stm32Variant::F4;
        Self {
            variant,
            acr: 0,
            sr: 0,
            cr: if is_f4 { 1 << 31 } else { 1 << 7 }, // LOCK defaults to 1
            ar: 0,
            optcr: if is_f4 { 0x0FFF_AAED } else { 0 },
            key_stage: 0,
            opt_key_stage: 0,
            opt_unlocked: false,
            pending_op: None,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new(self.variant);
    }

    #[inline]
    pub fn is_locked(&self) -> bool {
        if self.variant == Stm32Variant::F4 {
            (self.cr & (1 << 31)) != 0
        } else {
            (self.cr & (1 << 7)) != 0
        }
    }

    pub fn take_pending_op(&mut self) -> Option<FlashOp> {
        self.pending_op.take()
    }

    #[inline]
    pub fn is_pg_active(&self) -> bool {
        !self.is_locked() && (self.cr & 1) != 0
    }

    #[inline]
    pub fn psize_bytes(&self) -> usize {
        match (self.cr >> 8) & 0x03 {
            0 => 1,
            1 => 2,
            2 => 4,
            _ => 8,
        }
    }

    #[inline]
    pub fn irq_num(&self) -> u8 {
        if self.variant == Stm32Variant::F0 {
            3
        } else {
            4
        }
    }

    #[inline]
    pub fn eopie_enabled(&self) -> bool {
        if self.variant == Stm32Variant::F4 {
            (self.cr & (1 << 24)) != 0
        } else {
            (self.cr & (1 << 12)) != 0
        }
    }

    #[inline]
    pub fn errie_enabled(&self) -> bool {
        if self.variant == Stm32Variant::F4 {
            (self.cr & (1 << 25)) != 0
        } else {
            (self.cr & (1 << 10)) != 0
        }
    }

    pub fn set_eop(&mut self, nvic: &mut super::Nvic) {
        if self.variant == Stm32Variant::F4 {
            self.sr |= 1;
        } else {
            self.sr |= 1 << 5;
        }
        if self.eopie_enabled() {
            nvic.pend(self.irq_num());
        }
    }

    pub fn set_prog_error(&mut self, nvic: &mut super::Nvic, is_parallelism_err: bool) {
        if self.variant == Stm32Variant::F4 {
            self.sr |= if is_parallelism_err { 1 << 6 } else { 1 << 7 }; // PGPERR / PGSERR
        } else {
            self.sr |= 1 << 2; // PGERR
        }
        if self.errie_enabled() {
            nvic.pend(self.irq_num());
        }
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.acr,
            0x0C => self.sr,
            0x10 => self.cr,
            0x14 => {
                if self.variant == Stm32Variant::F4 {
                    self.optcr
                } else {
                    self.ar
                }
            }
            _ => 0,
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32, nvic: &mut super::Nvic) {
        match off {
            0x00 => self.acr = val,
            0x04 => {
                // KEYR unlock sequence: 0x4567_0123 -> 0xCDEF_89AB
                if self.key_stage == 0 && val == 0x4567_0123 {
                    self.key_stage = 1;
                } else if self.key_stage == 1 && val == 0xCDEF_89AB {
                    self.key_stage = 0;
                    if self.variant == Stm32Variant::F4 {
                        self.cr &= !(1 << 31);
                    } else {
                        self.cr &= !(1 << 7);
                    }
                } else {
                    self.key_stage = 0;
                }
            }
            0x08 => {
                // OPTKEYR unlock sequence: 0x0819_2A3B -> 0x4C5D_6E7F
                if self.opt_key_stage == 0 && val == 0x0819_2A3B {
                    self.opt_key_stage = 1;
                } else if self.opt_key_stage == 1 && val == 0x4C5D_6E7F {
                    self.opt_key_stage = 0;
                    self.opt_unlocked = true;
                } else {
                    self.opt_key_stage = 0;
                }
            }
            0x0C => {
                // W1C on EOP and error bits; BSY always reads 0
                let w1c = if self.variant == Stm32Variant::F4 {
                    0x0000_01F3
                } else {
                    0x0000_0034
                };
                self.sr &= !(val & w1c);
            }
            0x10 => {
                if self.variant == Stm32Variant::F4 {
                    let was_locked = (self.cr & (1 << 31)) != 0;
                    if was_locked {
                        return;
                    }
                    let start = (val & (1 << 16)) != 0;
                    self.cr = val & !(1 << 16);
                    if start {
                        if (val & (1 << 1)) != 0 {
                            self.pending_op = Some(FlashOp::SectorErase(((val >> 3) & 0x0F) as u8));
                        } else if (val & (1 << 2)) != 0 {
                            self.pending_op = Some(FlashOp::MassErase);
                        }
                        self.set_eop(nvic);
                    }
                } else {
                    let was_locked = (self.cr & (1 << 7)) != 0;
                    if was_locked {
                        return;
                    }
                    let start = (val & (1 << 6)) != 0;
                    self.cr = val & !(1 << 6);
                    if start {
                        if (val & (1 << 1)) != 0 {
                            self.pending_op = Some(FlashOp::PageErase(self.ar));
                        } else if (val & (1 << 2)) != 0 {
                            self.pending_op = Some(FlashOp::MassErase);
                        }
                        self.set_eop(nvic);
                    }
                }
            }
            0x14 => {
                if self.variant == Stm32Variant::F4 {
                    if self.opt_unlocked {
                        self.optcr = val;
                        if (val & 1) != 0 {
                            self.opt_unlocked = false; // OPTLOCK
                        }
                    }
                } else if !self.is_locked() {
                    self.ar = val;
                }
            }
            _ => {}
        }
    }
}

/// STM32 FSMC Bank1/2/3/4 控制寄存器 (0xA000_0000..=0xA000_01FF)
/// + 按需分页外扩 SRAM (0x6000_0000..=0x6BFF_FFFF) + Bank2/3 虚拟 NAND Flash (0x7000_0000..=0x8FFF_FFFF)
const FSMC_PAGE_SIZE: usize = 4096;
const FSMC_MAX_PAGES: usize = 4096; // 16MB cap
const NAND_PAGE_SIZE: usize = 2048;
const NAND_MAX_PAGES: usize = 1024; // 2MB cap per bank

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum NandMode {
    #[default]
    Idle,
    ReadId,
    ReadStatus,
    ReadPage,
    ProgramPage,
    EraseBlock,
}

#[derive(Debug, Clone)]
struct NandChip {
    mode: NandMode,
    pending_cmd: u8,
    addr_buf: Vec<u8>,
    page_buf: Box<[u8; NAND_PAGE_SIZE]>,
    col_pos: usize,
    id_pos: usize,
    pages: BTreeMap<u32, Box<[u8; NAND_PAGE_SIZE]>>,
}

impl Default for NandChip {
    fn default() -> Self {
        Self::new()
    }
}

impl NandChip {
    fn new() -> Self {
        Self {
            mode: NandMode::Idle,
            pending_cmd: 0,
            addr_buf: Vec::new(),
            page_buf: Box::new([0xFF; NAND_PAGE_SIZE]),
            col_pos: 0,
            id_pos: 0,
            pages: BTreeMap::new(),
        }
    }

    fn reset(&mut self) {
        self.mode = NandMode::Idle;
        self.pending_cmd = 0;
        self.addr_buf.clear();
        self.page_buf.fill(0xFF);
        self.col_pos = 0;
        self.id_pos = 0;
    }

    fn decode_col_row(&self) -> (usize, u32) {
        let col = (self.addr_buf.first().copied().unwrap_or(0) as usize)
            | ((self.addr_buf.get(1).copied().unwrap_or(0) as usize) << 8);
        let row = (self.addr_buf.get(2).copied().unwrap_or(0) as u32)
            | ((self.addr_buf.get(3).copied().unwrap_or(0) as u32) << 8)
            | ((self.addr_buf.get(4).copied().unwrap_or(0) as u32) << 16);
        (col & (NAND_PAGE_SIZE - 1), row)
    }

    fn decode_row_only(&self) -> u32 {
        (self.addr_buf.first().copied().unwrap_or(0) as u32)
            | ((self.addr_buf.get(1).copied().unwrap_or(0) as u32) << 8)
            | ((self.addr_buf.get(2).copied().unwrap_or(0) as u32) << 16)
    }

    fn write_cmd(&mut self, cmd: u8) {
        match cmd {
            0xFF => self.reset(),
            0x90 => {
                self.mode = NandMode::ReadId;
                self.id_pos = 0;
                self.addr_buf.clear();
            }
            0x70 => self.mode = NandMode::ReadStatus,
            0x00 => {
                self.pending_cmd = 0x00;
                self.mode = NandMode::Idle;
                self.addr_buf.clear();
            }
            0x30 if self.pending_cmd == 0x00 => {
                let (col, row) = self.decode_col_row();
                if let Some(p) = self.pages.get(&row) {
                    self.page_buf.copy_from_slice(p.as_slice());
                } else {
                    self.page_buf.fill(0xFF);
                }
                self.col_pos = col;
                self.mode = NandMode::ReadPage;
                self.pending_cmd = 0;
            }
            0x80 => {
                self.pending_cmd = 0x80;
                self.mode = NandMode::ProgramPage;
                self.page_buf.fill(0xFF);
                self.addr_buf.clear();
                self.col_pos = 0;
            }
            0x10 if self.pending_cmd == 0x80 => {
                let (_, row) = self.decode_col_row();
                if let Some(p) = self.pages.get_mut(&row) {
                    for (dst, &src) in p.iter_mut().zip(self.page_buf.iter()) {
                        *dst &= src;
                    }
                } else if self.pages.len() < NAND_MAX_PAGES {
                    self.pages.insert(row, self.page_buf.clone());
                }
                self.mode = NandMode::Idle;
                self.pending_cmd = 0;
            }
            0x60 => {
                self.pending_cmd = 0x60;
                self.mode = NandMode::EraseBlock;
                self.addr_buf.clear();
            }
            0xD0 if self.pending_cmd == 0x60 => {
                let row = self.decode_row_only();
                let start = row & !63;
                for p in start..=(start | 63) {
                    self.pages.remove(&p);
                }
                self.mode = NandMode::Idle;
                self.pending_cmd = 0;
            }
            _ => {}
        }
    }

    fn write_addr(&mut self, val: u8) {
        if self.addr_buf.len() < 5 {
            self.addr_buf.push(val);
        }
        if self.mode == NandMode::ProgramPage {
            let (col, _) = self.decode_col_row();
            self.col_pos = col;
        }
    }

    fn write_data(&mut self, val: u8) {
        if self.mode == NandMode::ProgramPage && self.col_pos < NAND_PAGE_SIZE {
            self.page_buf[self.col_pos] = val;
            self.col_pos += 1;
        }
    }

    fn read_data(&mut self) -> u8 {
        match self.mode {
            NandMode::ReadId => {
                const ID: [u8; 4] = [0xEC, 0xF1, 0x00, 0x95];
                let b = ID[self.id_pos.min(ID.len() - 1)];
                self.id_pos = (self.id_pos + 1).min(ID.len() - 1);
                b
            }
            NandMode::ReadStatus => 0xE0,
            NandMode::ReadPage if self.col_pos < NAND_PAGE_SIZE => {
                let b = self.page_buf[self.col_pos];
                self.col_pos += 1;
                b
            }
            _ => 0xFF,
        }
    }
}

#[derive(Debug, Clone)]
pub struct FsmcCtrl {
    pub bcr: [u32; 4],
    pub btr: [u32; 4],
    pub bwtr: [u32; 4],
    pub pcr: [u32; 3],
    pub sr: [u32; 3],
    pub pmem: [u32; 3],
    pub patt: [u32; 3],
    pub pio4: u32,
    pub eccr: [u32; 2],
    pub tft_rs_mask: u32,
    sram_pages: BTreeMap<u32, Box<[u8; FSMC_PAGE_SIZE]>>,
    nand: [NandChip; 2],
}

impl Default for FsmcCtrl {
    fn default() -> Self {
        Self::new()
    }
}

impl FsmcCtrl {
    pub fn new() -> Self {
        Self {
            bcr: [0x0000_30DB, 0x0000_30D2, 0x0000_30D2, 0x0000_30D2],
            btr: [0x0FFF_FFFF; 4],
            bwtr: [0x0FFF_FFFF; 4],
            pcr: [0x0000_0018; 3],
            sr: [0x0000_0040; 3],
            pmem: [0xFCFC_FCFC; 3],
            patt: [0xFCFC_FCFC; 3],
            pio4: 0xFCFC_FCFC,
            eccr: [0; 2],
            tft_rs_mask: 0x80,
            sram_pages: BTreeMap::new(),
            nand: [NandChip::new(), NandChip::new()],
        }
    }

    pub fn reset(&mut self) {
        let rs_mask = self.tft_rs_mask;
        *self = Self::new();
        self.tft_rs_mask = rs_mask;
    }

    pub fn set_tft_rs_addr_line(&mut self, addr_line: u8, is_16bit: bool) {
        let shift = (addr_line as u32) + if is_16bit { 1 } else { 0 };
        self.tft_rs_mask = 1u32 << shift.min(25);
    }

    #[inline]
    fn ecc_update(&mut self, bank: usize, byte: u8) {
        if (self.pcr[bank] & (1 << 6)) != 0 {
            let e = self.eccr[bank];
            self.eccr[bank] = e.rotate_left(1) ^ (byte as u32) ^ ((byte.count_ones() & 1) << 16);
        }
    }

    pub fn nand_read8(&mut self, addr: u32) -> u8 {
        let bank = if addr < 0x8000_0000 { 0 } else { 1 };
        if (addr & 0x0003_0000) == 0 {
            let b = self.nand[bank].read_data();
            if self.nand[bank].mode == NandMode::ReadPage {
                self.ecc_update(bank, b);
            }
            b
        } else {
            0xFF
        }
    }

    pub fn nand_write8(&mut self, addr: u32, val: u8) {
        let bank = if addr < 0x8000_0000 { 0 } else { 1 };
        match addr & 0x0003_0000 {
            0x0001_0000 => self.nand[bank].write_cmd(val),
            0x0002_0000 => self.nand[bank].write_addr(val),
            0x0000_0000 => {
                let in_prog = self.nand[bank].mode == NandMode::ProgramPage;
                self.nand[bank].write_data(val);
                if in_prog {
                    self.ecc_update(bank, val);
                }
            }
            _ => {}
        }
    }

    pub fn read_sram8(&self, addr: u32) -> u8 {
        let page = addr / FSMC_PAGE_SIZE as u32;
        let off = (addr % FSMC_PAGE_SIZE as u32) as usize;
        self.sram_pages.get(&page).map(|p| p[off]).unwrap_or(0)
    }

    pub fn write_sram8(&mut self, addr: u32, val: u8) {
        let page = addr / FSMC_PAGE_SIZE as u32;
        let off = (addr % FSMC_PAGE_SIZE as u32) as usize;
        if let Some(p) = self.sram_pages.get_mut(&page) {
            p[off] = val;
            return;
        }
        if val == 0 || self.sram_pages.len() >= FSMC_MAX_PAGES {
            return;
        }
        let mut buf = Box::new([0u8; FSMC_PAGE_SIZE]);
        buf[off] = val;
        self.sram_pages.insert(page, buf);
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00..=0x1C if (off & 3) == 0 => {
                let idx = (off >> 3) as usize;
                if (off & 4) == 0 {
                    self.bcr[idx]
                } else {
                    self.btr[idx]
                }
            }
            0x60 => self.pcr[0],
            0x64 => self.sr[0],
            0x68 => self.pmem[0],
            0x6C => self.patt[0],
            0x74 => self.eccr[0],
            0x80 => self.pcr[1],
            0x84 => self.sr[1],
            0x88 => self.pmem[1],
            0x8C => self.patt[1],
            0x94 => self.eccr[1],
            0xA0 => self.pcr[2],
            0xA4 => self.sr[2],
            0xA8 => self.pmem[2],
            0xAC => self.patt[2],
            0xB0 => self.pio4,
            0x104..=0x11C if (off & 7) == 4 => self.bwtr[((off - 0x104) >> 3) as usize],
            _ => 0,
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32) {
        match off {
            0x00..=0x1C if (off & 3) == 0 => {
                let idx = (off >> 3) as usize;
                if (off & 4) == 0 {
                    self.bcr[idx] = val;
                } else {
                    self.btr[idx] = val;
                }
            }
            0x60 => {
                self.pcr[0] = val;
                if (val & (1 << 6)) == 0 {
                    self.eccr[0] = 0;
                }
            }
            0x64 => self.sr[0] = (self.sr[0] & 0x40) | (val & 0x07),
            0x68 => self.pmem[0] = val,
            0x6C => self.patt[0] = val,
            0x80 => {
                self.pcr[1] = val;
                if (val & (1 << 6)) == 0 {
                    self.eccr[1] = 0;
                }
            }
            0x84 => self.sr[1] = (self.sr[1] & 0x40) | (val & 0x07),
            0x88 => self.pmem[1] = val,
            0x8C => self.patt[1] = val,
            0xA0 => self.pcr[2] = val,
            0xA4 => self.sr[2] = (self.sr[2] & 0x40) | (val & 0x07),
            0xA8 => self.pmem[2] = val,
            0xAC => self.patt[2] = val,
            0xB0 => self.pio4 = val,
            0x104..=0x11C if (off & 7) == 4 => {
                self.bwtr[((off - 0x104) >> 3) as usize] = val;
            }
            _ => {}
        }
    }
}
