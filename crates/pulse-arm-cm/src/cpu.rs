use std::collections::HashSet;

use pulse_core::arch::{McuArch, McuProfile, PinLevel};
use pulse_core::debug_map::{DebugMap, LocalVarLocation, SourceStepMode};
use pulse_core::events::{EventKind, EventV2Buffer};
use pulse_core::firmware::{load_intel_hex_into_region, FirmwareError, FirmwareImage};
use pulse_core::machine::{
    CallFrame, LocalVarValue, McuCore, RunStatus, WatchpointHit, WatchpointKind,
};
use pulse_core::scheduler::EventScheduler;
use pulse_core::wire::{TlvType, WireV2Builder};
use pulse_debug::ElfImage;

use crate::disasm::disasm_thumb_tsv;
use crate::periph::{Stm32Peripherals, Stm32Variant};
use crate::profiles::PROFILE_STM32F030;
use crate::regs::{ArmRegs, XPSR_T};
use crate::thumb::{check_and_enter_exception, step_thumb};

const CCM_BASE: u32 = 0x1000_0000;

pub struct ArmCmMcu {
    pub profile: &'static McuProfile,
    pub regs: ArmRegs,
    pub flash: Vec<u8>,
    pub sram: Vec<u8>,
    pub ccm: Vec<u8>,
    pub periph: Stm32Peripherals,
    pub total_cycles: u64,
    pub frame_start_cycle: u64,
    pub clock_hz: u32,
    pub scheduler: EventScheduler,
    pub breakpoints: HashSet<u32>,
    pub bp_count: usize,
    pub watchpoints: Vec<(u32, u32, WatchpointKind)>,
    pub watchpoint_hit: Option<WatchpointHit>,
    pub events: EventV2Buffer,
    pub sleeping: bool,
    pub faulted: Option<u32>,
    pub bkpt_hit_pending: bool,
}

impl ArmCmMcu {
    pub fn new() -> Self {
        Self::with_profile(&PROFILE_STM32F030)
    }

    pub fn with_profile(profile: &'static McuProfile) -> Self {
        let variant = match profile.family {
            "STM32F4" => Stm32Variant::F4,
            "STM32F1" => Stm32Variant::F1,
            _ => Stm32Variant::F0,
        };
        let ccm_size = if variant == Stm32Variant::F4 {
            profile.xram_size
        } else {
            0
        };
        let mut mcu = Self {
            profile,
            regs: ArmRegs::new(),
            flash: vec![0xFF; profile.rom_size],
            sram: vec![0; profile.iram_size],
            ccm: vec![0; ccm_size],
            periph: Stm32Peripherals::new(profile.default_clock_hz, profile.flash_base, variant),
            total_cycles: 0,
            frame_start_cycle: 0,
            clock_hz: profile.default_clock_hz,
            scheduler: EventScheduler::new(),
            breakpoints: HashSet::new(),
            bp_count: 0,
            watchpoints: Vec::new(),
            watchpoint_hit: None,
            events: EventV2Buffer::new(),
            sleeping: false,
            faulted: None,
            bkpt_hit_pending: false,
        };
        mcu.reset();
        mcu
    }

    #[inline(always)]
    fn cycle_offset(&self) -> u32 {
        self.total_cycles.saturating_sub(self.frame_start_cycle) as u32
    }

    pub fn reset(&mut self) {
        self.sram.fill(0);
        self.ccm.fill(0);
        self.periph.reset(self.clock_hz, self.profile.flash_base);
        self.total_cycles = 0;
        self.frame_start_cycle = 0;
        self.scheduler.clear();
        self.events.clear();
        self.sleeping = false;
        self.faulted = None;
        self.bkpt_hit_pending = false;

        let base = self.profile.flash_base;
        let msp = self.bus_read32(base) & !0x03;
        let reset_pc = self.bus_read32(base.wrapping_add(4)) & !1;
        self.regs = ArmRegs::new();
        self.regs.msp = msp;
        self.regs.r[13] = msp;
        self.regs.r[14] = 0xFFFF_FFFF;
        self.regs.r[15] = reset_pc;
        self.regs.xpsr = XPSR_T;
        self.watchpoint_hit = None;
    }

    #[inline(always)]
    fn check_watchpoint(&mut self, addr: u32, size: u32, is_write: bool) {
        if self.watchpoints.is_empty() || self.watchpoint_hit.is_some() {
            return;
        }
        let acc_end = addr.saturating_add(size.max(1));
        for &(wp_addr, wp_len, wp_kind) in &self.watchpoints {
            let matches_kind = matches!(
                (wp_kind, is_write),
                (WatchpointKind::Write, true)
                    | (WatchpointKind::Read, false)
                    | (WatchpointKind::Access, _)
            );
            if !matches_kind {
                continue;
            }
            let wp_end = wp_addr.saturating_add(wp_len.max(1));
            if addr < wp_end && wp_addr < acc_end {
                self.watchpoint_hit = Some(WatchpointHit {
                    kind: wp_kind,
                    addr: wp_addr,
                });
                return;
            }
        }
    }

    pub fn bus_read8(&mut self, addr: u32) -> u8 {
        self.check_watchpoint(addr, 1, false);
        let f_start = self.profile.flash_base;
        let f_end = f_start.saturating_add(self.flash.len() as u32);
        if addr >= f_start && addr < f_end {
            return self.flash[(addr - f_start) as usize];
        }
        // Flash aliased at 0x0000_0000 when boot from Main Flash
        if addr < (self.flash.len() as u32) {
            return self.flash[addr as usize];
        }
        if !self.ccm.is_empty()
            && addr >= CCM_BASE
            && addr < CCM_BASE.saturating_add(self.ccm.len() as u32)
        {
            return self.ccm[(addr - CCM_BASE) as usize];
        }
        let r_start = self.profile.ram_base;
        let r_end = r_start.saturating_add(self.sram.len() as u32);
        if addr >= r_start && addr < r_end {
            return self.sram[(addr - r_start) as usize];
        }
        if addr >= 0x4000_0000 {
            let word = self.periph.read32(addr & !3, self.total_cycles);
            return ((word >> ((addr & 3) * 8)) & 0xFF) as u8;
        }
        0
    }

    pub fn bus_read16(&mut self, addr: u32) -> u16 {
        let aligned = addr & !1;
        let lo = self.bus_read8(aligned) as u16;
        let hi = self.bus_read8(aligned.wrapping_add(1)) as u16;
        lo | (hi << 8)
    }

    pub fn bus_read32(&mut self, addr: u32) -> u32 {
        self.check_watchpoint(addr, 4, false);
        let aligned = addr & !3;
        let f_start = self.profile.flash_base;
        let f_end = f_start.saturating_add(self.flash.len() as u32);
        if aligned >= f_start && aligned.saturating_add(3) < f_end {
            let i = (aligned - f_start) as usize;
            return u32::from_le_bytes([
                self.flash[i],
                self.flash[i + 1],
                self.flash[i + 2],
                self.flash[i + 3],
            ]);
        }
        if aligned.saturating_add(3) < self.flash.len() as u32 {
            let i = aligned as usize;
            return u32::from_le_bytes([
                self.flash[i],
                self.flash[i + 1],
                self.flash[i + 2],
                self.flash[i + 3],
            ]);
        }
        if !self.ccm.is_empty()
            && aligned >= CCM_BASE
            && aligned.saturating_add(3) < CCM_BASE.saturating_add(self.ccm.len() as u32)
        {
            let i = (aligned - CCM_BASE) as usize;
            return u32::from_le_bytes([
                self.ccm[i],
                self.ccm[i + 1],
                self.ccm[i + 2],
                self.ccm[i + 3],
            ]);
        }
        let r_start = self.profile.ram_base;
        let r_end = r_start.saturating_add(self.sram.len() as u32);
        if aligned >= r_start && aligned.saturating_add(3) < r_end {
            let i = (aligned - r_start) as usize;
            return u32::from_le_bytes([
                self.sram[i],
                self.sram[i + 1],
                self.sram[i + 2],
                self.sram[i + 3],
            ]);
        }
        if aligned >= 0x4000_0000 {
            return self.periph.read32(aligned, self.total_cycles);
        }
        0
    }

    #[inline(always)]
    fn is_ram_addr(&self, addr: u32) -> bool {
        let r_start = self.profile.ram_base;
        let r_end = r_start.saturating_add(self.sram.len() as u32);
        if addr >= r_start && addr < r_end {
            return true;
        }
        !self.ccm.is_empty()
            && addr >= CCM_BASE
            && addr < CCM_BASE.saturating_add(self.ccm.len() as u32)
    }

    #[inline(always)]
    fn read_ram_u32(&self, addr: u32) -> Option<u32> {
        let aligned = addr & !3;
        if !self.is_ram_addr(aligned) || !self.is_ram_addr(aligned.saturating_add(3)) {
            return None;
        }
        Some(u32::from_le_bytes([
            self.peek8(aligned),
            self.peek8(aligned.wrapping_add(1)),
            self.peek8(aligned.wrapping_add(2)),
            self.peek8(aligned.wrapping_add(3)),
        ]))
    }

    /// 无副作用读取（供内存面板/反汇编使用）
    pub fn peek8(&self, addr: u32) -> u8 {
        let f_start = self.profile.flash_base;
        let f_end = f_start.saturating_add(self.flash.len() as u32);
        if addr >= f_start && addr < f_end {
            return self.flash[(addr - f_start) as usize];
        }
        if addr < self.flash.len() as u32 {
            return self.flash[addr as usize];
        }
        if !self.ccm.is_empty()
            && addr >= CCM_BASE
            && addr < CCM_BASE.saturating_add(self.ccm.len() as u32)
        {
            return self.ccm[(addr - CCM_BASE) as usize];
        }
        let r_start = self.profile.ram_base;
        let r_end = r_start.saturating_add(self.sram.len() as u32);
        if addr >= r_start && addr < r_end {
            return self.sram[(addr - r_start) as usize];
        }
        if addr >= 0x4000_0000 {
            let word = self.periph.peek32(addr & !3);
            return ((word >> ((addr & 3) * 8)) & 0xFF) as u8;
        }
        0
    }

    pub fn peek16(&self, addr: u32) -> u16 {
        let a = addr & !1;
        (self.peek8(a) as u16) | ((self.peek8(a.wrapping_add(1)) as u16) << 8)
    }

    /// 无 watchpoint 副作用的指令取指（16-bit 小端）
    #[inline(always)]
    pub fn fetch_u16(&self, addr: u32) -> u16 {
        self.peek16(addr)
    }

    pub fn bus_write8(&mut self, addr: u32, val: u8) {
        self.check_watchpoint(addr, 1, true);
        if !self.ccm.is_empty()
            && addr >= CCM_BASE
            && addr < CCM_BASE.saturating_add(self.ccm.len() as u32)
        {
            self.ccm[(addr - CCM_BASE) as usize] = val;
            return;
        }
        let r_start = self.profile.ram_base;
        let r_end = r_start.saturating_add(self.sram.len() as u32);
        if addr >= r_start && addr < r_end {
            self.sram[(addr - r_start) as usize] = val;
            return;
        }
        if addr >= 0x4000_0000 {
            let aligned = addr & !3;
            let shift = (addr & 3) * 8;
            let cur = self.periph.read32(aligned, self.total_cycles);
            let next = (cur & !(0xFF << shift)) | ((val as u32) << shift);
            let off = self.cycle_offset();
            self.periph
                .write32(aligned, next, self.total_cycles, &mut self.events, off);
            self.refresh_scheduler();
        }
    }

    pub fn bus_write16(&mut self, addr: u32, val: u16) {
        let a = addr & !1;
        self.check_watchpoint(a, 2, true);
        if (0x6C00_0000..=0x6FFF_FFFF).contains(&a)
            && self.periph.variant == crate::periph::Stm32Variant::F4
        {
            self.periph.write_fsmc_tft16(a, val);
            return;
        }
        if !self.ccm.is_empty()
            && a >= CCM_BASE
            && a.saturating_add(1) < CCM_BASE.saturating_add(self.ccm.len() as u32)
        {
            let i = (a - CCM_BASE) as usize;
            let b = val.to_le_bytes();
            self.ccm[i] = b[0];
            self.ccm[i + 1] = b[1];
            return;
        }
        let r_start = self.profile.ram_base;
        let r_end = r_start.saturating_add(self.sram.len() as u32);
        if a >= r_start && a.saturating_add(1) < r_end {
            let i = (a - r_start) as usize;
            let b = val.to_le_bytes();
            self.sram[i] = b[0];
            self.sram[i + 1] = b[1];
            return;
        }
        if a >= 0x4000_0000 {
            let aligned = a & !3;
            let shift = (a & 2) * 8;
            let cur = self.periph.read32(aligned, self.total_cycles);
            let next = (cur & !(0xFFFF << shift)) | ((val as u32) << shift);
            let off = self.cycle_offset();
            self.periph
                .write32(aligned, next, self.total_cycles, &mut self.events, off);
            self.refresh_scheduler();
        }
    }

    pub fn bus_write32(&mut self, addr: u32, val: u32) {
        let aligned = addr & !3;
        self.check_watchpoint(aligned, 4, true);
        if !self.ccm.is_empty()
            && aligned >= CCM_BASE
            && aligned.saturating_add(3) < CCM_BASE.saturating_add(self.ccm.len() as u32)
        {
            let i = (aligned - CCM_BASE) as usize;
            self.ccm[i..i + 4].copy_from_slice(&val.to_le_bytes());
            return;
        }
        let r_start = self.profile.ram_base;
        let r_end = r_start.saturating_add(self.sram.len() as u32);
        if aligned >= r_start && aligned.saturating_add(3) < r_end {
            let i = (aligned - r_start) as usize;
            self.sram[i..i + 4].copy_from_slice(&val.to_le_bytes());
            return;
        }
        if aligned >= 0x4000_0000 {
            let off = self.cycle_offset();
            self.periph
                .write32(aligned, val, self.total_cycles, &mut self.events, off);
            if self.periph.scb.sysreset_requested {
                self.periph.scb.sysreset_requested = false;
                self.reset();
                return;
            }
            while let Some(ch) = self.periph.dma1.take_pending_channel() {
                self.execute_dma1_channel(ch);
            }
            while let Some(st) = self.periph.dma2.take_pending_stream() {
                self.execute_dma2_stream(st);
            }
            self.refresh_scheduler();
        }
    }

    fn execute_dma1_channel(&mut self, ch: usize) {
        let chan = self.periph.dma1.channels[ch];
        let ccr = chan.ccr;
        let count = chan.cndtr.min(65535);
        let mut cpar = chan.cpar;
        let mut cmar = chan.cmar;
        let dir_mem_to_periph = (ccr & (1 << 4)) != 0;
        let pinc = (ccr & (1 << 6)) != 0;
        let minc = (ccr & (1 << 7)) != 0;
        let psize = match (ccr >> 8) & 3 {
            1 => 2u32,
            2 => 4,
            _ => 1,
        };
        let msize = match (ccr >> 10) & 3 {
            1 => 2u32,
            2 => 4,
            _ => 1,
        };

        for _ in 0..count {
            if dir_mem_to_periph {
                let v = match msize {
                    4 => self.bus_read32(cmar),
                    2 => self.bus_read16(cmar) as u32,
                    _ => self.bus_read8(cmar) as u32,
                };
                match psize {
                    4 => self.bus_write32(cpar, v),
                    2 => self.bus_write16(cpar, v as u16),
                    _ => self.bus_write8(cpar, v as u8),
                }
            } else {
                let v = match psize {
                    4 => self.bus_read32(cpar),
                    2 => self.bus_read16(cpar) as u32,
                    _ => self.bus_read8(cpar) as u32,
                };
                match msize {
                    4 => self.bus_write32(cmar, v),
                    2 => self.bus_write16(cmar, v as u16),
                    _ => self.bus_write8(cmar, v as u8),
                }
            }
            if pinc {
                cpar = cpar.wrapping_add(psize);
            }
            if minc {
                cmar = cmar.wrapping_add(msize);
            }
        }
        if (ccr & (1 << 5)) == 0 {
            self.periph.dma1.channels[ch].cndtr = 0;
        }
        self.periph.dma1.complete_channel(ch, &mut self.periph.nvic);
    }

    fn execute_dma2_stream(&mut self, st: usize) {
        let stream = self.periph.dma2.streams[st];
        let cr = stream.cr;
        let count = stream.ndtr.min(65535);
        let mut par = stream.par;
        let mut m0ar = stream.m0ar;
        let dir = (cr >> 6) & 0x03; // 00=P2M, 01=M2P, 10=M2M (par->m0ar)
        let pinc = (cr & (1 << 9)) != 0;
        let minc = (cr & (1 << 10)) != 0;
        let psize = match (cr >> 11) & 3 {
            1 => 2u32,
            2 => 4,
            _ => 1,
        };
        let msize = match (cr >> 13) & 3 {
            1 => 2u32,
            2 => 4,
            _ => 1,
        };
        for _ in 0..count {
            if dir == 1 {
                // Mem (m0ar) -> Periph (par)
                let v = match msize {
                    4 => self.bus_read32(m0ar),
                    2 => self.bus_read16(m0ar) as u32,
                    _ => self.bus_read8(m0ar) as u32,
                };
                match psize {
                    4 => self.bus_write32(par, v),
                    2 => self.bus_write16(par, v as u16),
                    _ => self.bus_write8(par, v as u8),
                }
            } else {
                // P2M (00) or M2M (10): par -> m0ar
                let v = match psize {
                    4 => self.bus_read32(par),
                    2 => self.bus_read16(par) as u32,
                    _ => self.bus_read8(par) as u32,
                };
                match msize {
                    4 => self.bus_write32(m0ar, v),
                    2 => self.bus_write16(m0ar, v as u16),
                    _ => self.bus_write8(m0ar, v as u8),
                }
            }
            if pinc {
                par = par.wrapping_add(psize);
            }
            if minc {
                m0ar = m0ar.wrapping_add(msize);
            }
        }
        if (cr & (1 << 8)) == 0 {
            self.periph.dma2.streams[st].ndtr = 0;
        }
        self.periph.dma2.complete_stream(st, &mut self.periph.nvic);
    }

    #[inline(always)]
    fn refresh_scheduler(&mut self) {
        let next = self.periph.next_deadline(self.total_cycles);
        self.scheduler.reset_to(next);
    }

    fn write_loaded_region(&mut self, base: u32, data: &[u8]) -> Result<(), FirmwareError> {
        let f_start = self.profile.flash_base;
        let f_end = f_start.saturating_add(self.flash.len() as u32);
        let Some(end) = base.checked_add(data.len() as u32) else {
            return Err(FirmwareError::AddressOverflow(base));
        };
        if base >= f_start && end <= f_end {
            let off = (base - f_start) as usize;
            self.flash[off..off + data.len()].copy_from_slice(data);
            return Ok(());
        }
        if !self.ccm.is_empty()
            && base >= CCM_BASE
            && end <= CCM_BASE.saturating_add(self.ccm.len() as u32)
        {
            let off = (base - CCM_BASE) as usize;
            self.ccm[off..off + data.len()].copy_from_slice(data);
            return Ok(());
        }
        let r_start = self.profile.ram_base;
        let r_end = r_start.saturating_add(self.sram.len() as u32);
        if base >= r_start && end <= r_end {
            let off = (base - r_start) as usize;
            self.sram[off..off + data.len()].copy_from_slice(data);
            return Ok(());
        }
        Err(FirmwareError::AddressOverflow(base))
    }
}

impl Default for ArmCmMcu {
    fn default() -> Self {
        Self::new()
    }
}

impl McuCore for ArmCmMcu {
    fn profile(&self) -> &'static McuProfile {
        self.profile
    }

    fn reset(&mut self) {
        ArmCmMcu::reset(self);
    }

    fn load_firmware(&mut self, image: FirmwareImage<'_>) -> Result<usize, FirmwareError> {
        match image {
            FirmwareImage::Elf(bytes) => {
                let img = ElfImage::parse(bytes)?;
                img.machine.validate_for(McuArch::ArmCortexM)?;
                self.flash.fill(0xFF);
                self.reset();
                let mut total = 0usize;
                for seg in &img.segments {
                    if seg.data.is_empty() {
                        continue;
                    }
                    let target_addr = if seg.paddr != 0 { seg.paddr } else { seg.vaddr };
                    self.write_loaded_region(target_addr, seg.data)?;
                    total += seg.data.len();
                }
                // 重新从 Flash Vector Table 读取 MSP / PC，保留已装载的 RAM 数据后重设核心寄存器
                let base = self.profile.flash_base;
                let msp = self.bus_read32(base) & !0x03;
                let pc = self.bus_read32(base.wrapping_add(4)) & !1;
                self.regs = ArmRegs::new();
                self.regs.msp = msp;
                self.regs.r[13] = msp;
                self.regs.r[14] = 0xFFFF_FFFF;
                self.regs.r[15] = if pc != 0 && pc != 0xFFFF_FFFE {
                    pc
                } else {
                    img.entry & !1
                };
                self.regs.xpsr = XPSR_T;
                Ok(total)
            }
            FirmwareImage::IntelHex(hex) => {
                self.flash.fill(0xFF);
                let n = load_intel_hex_into_region(hex, self.profile.flash_base, &mut self.flash)?;
                self.reset();
                Ok(n)
            }
            FirmwareImage::RawBin { data, base_addr } => {
                let base = if base_addr == 0 {
                    self.profile.flash_base
                } else {
                    base_addr
                };
                self.flash.fill(0xFF);
                self.reset();
                self.write_loaded_region(base, data)?;
                if base == self.profile.flash_base {
                    let fbase = self.profile.flash_base;
                    let msp = self.bus_read32(fbase) & !0x03;
                    let reset_pc = self.bus_read32(fbase.wrapping_add(4)) & !1;
                    self.regs = ArmRegs::new();
                    self.regs.msp = msp;
                    self.regs.r[13] = msp;
                    self.regs.r[14] = 0xFFFF_FFFF;
                    self.regs.r[15] = reset_pc;
                    self.regs.xpsr = XPSR_T;
                }
                Ok(data.len())
            }
            FirmwareImage::EspFlashImage(_) => {
                Err(FirmwareError::UnsupportedFormat("EspFlashImage"))
            }
        }
    }

    fn pc(&self) -> u32 {
        self.regs.pc()
    }

    fn total_cycles(&self) -> u64 {
        self.total_cycles
    }

    fn begin_step_frame(&mut self) {
        self.events.clear();
        self.frame_start_cycle = self.total_cycles;
    }

    fn step(&mut self) -> u8 {
        if self.faulted.is_some() {
            return 1;
        }
        let cycles = if self.sleeping { 1 } else { step_thumb(self) };
        self.total_cycles += cycles as u64;
        if self.scheduler.is_due(self.total_cycles) {
            self.periph.sync_all(self.total_cycles);
            if self.periph.iwdg.take_reset_requested() {
                self.reset();
                return cycles;
            }
            self.refresh_scheduler();
        }
        let _ = check_and_enter_exception(self);
        cycles
    }

    fn run_cycles(&mut self, budget: u64) -> RunStatus {
        self.events.clear();
        self.frame_start_cycle = self.total_cycles;
        let target = self.total_cycles.saturating_add(budget);

        while self.total_cycles < target {
            if let Some(addr) = self.faulted {
                self.events
                    .push(self.cycle_offset(), EventKind::Fault, 0, 0, addr);
                return RunStatus::Fault(addr);
            }

            if self.sleeping {
                // WFI/WFE 周期快进至最近定时事件或帧末尾
                self.periph.sync_all(self.total_cycles);
                self.refresh_scheduler();
                if check_and_enter_exception(self) {
                    continue;
                }
                let next_wake = self.scheduler.wfi_skip_target(self.total_cycles, target);
                if next_wake > self.total_cycles {
                    self.total_cycles = next_wake;
                    self.periph.sync_all(self.total_cycles);
                    if self.periph.iwdg.take_reset_requested() {
                        self.reset();
                        continue;
                    }
                    self.refresh_scheduler();
                    let _ = check_and_enter_exception(self);
                    continue;
                } else {
                    self.total_cycles = target;
                    break;
                }
            }

            self.step();

            if self.watchpoint_hit.is_some() {
                let pc = self.regs.pc();
                self.events
                    .push(self.cycle_offset(), EventKind::BreakpointHit, 0, 0, pc);
                return RunStatus::BreakpointHit(pc);
            }
            if self.bkpt_hit_pending {
                self.bkpt_hit_pending = false;
                let pc = self.regs.pc();
                self.events
                    .push(self.cycle_offset(), EventKind::BreakpointHit, 0, 0, pc);
                return RunStatus::BreakpointHit(pc);
            }
            if let Some(addr) = self.faulted {
                self.events
                    .push(self.cycle_offset(), EventKind::Fault, 0, 0, addr);
                return RunStatus::Fault(addr);
            }
            if self.bp_count > 0 && self.has_breakpoint(self.regs.pc()) {
                let pc = self.regs.pc();
                self.events
                    .push(self.cycle_offset(), EventKind::BreakpointHit, 0, 0, pc);
                return RunStatus::BreakpointHit(pc);
            }
        }
        RunStatus::BudgetReached
    }

    fn step_source(&mut self, dbg: &DebugMap, mode: SourceStepMode, max_ins: usize) -> RunStatus {
        self.events.clear();
        self.frame_start_cycle = self.total_cycles;
        if !dbg.has_line_info() {
            self.step();
            if self.watchpoint_hit.is_some() {
                let pc = self.regs.pc();
                self.events
                    .push(self.cycle_offset(), EventKind::BreakpointHit, 0, 0, pc);
                return RunStatus::BreakpointHit(pc);
            }
            if self.bkpt_hit_pending {
                self.bkpt_hit_pending = false;
                return RunStatus::BreakpointHit(self.regs.pc());
            }
            return if self.bp_count > 0 && self.has_breakpoint(self.regs.pc()) {
                RunStatus::BreakpointHit(self.regs.pc())
            } else {
                RunStatus::BudgetReached
            };
        }

        let start_loc = dbg.lookup_pc(self.regs.pc()).cloned();
        let start_sp = self.regs.sp();
        let mode = if start_loc.is_none() {
            SourceStepMode::Into
        } else {
            mode
        };

        for _ in 0..max_ins {
            self.step();
            if self.watchpoint_hit.is_some() {
                let pc = self.regs.pc();
                self.events
                    .push(self.cycle_offset(), EventKind::BreakpointHit, 0, 0, pc);
                return RunStatus::BreakpointHit(pc);
            }
            if let Some(addr) = self.faulted {
                return RunStatus::Fault(addr);
            }
            if self.bkpt_hit_pending || (self.bp_count > 0 && self.has_breakpoint(self.regs.pc())) {
                self.bkpt_hit_pending = false;
                let pc = self.regs.pc();
                self.events
                    .push(self.cycle_offset(), EventKind::BreakpointHit, 0, 0, pc);
                return RunStatus::BreakpointHit(pc);
            }
            let cur_sp = self.regs.sp();
            let cur_loc = dbg.lookup_pc(self.regs.pc());
            let reached = match mode {
                SourceStepMode::Into => cur_loc.is_some() && cur_loc != start_loc.as_ref(),
                SourceStepMode::Over => {
                    cur_sp >= start_sp && cur_loc.is_some() && cur_loc != start_loc.as_ref()
                }
                SourceStepMode::Out => cur_sp > start_sp && cur_loc.is_some(),
            };
            if reached {
                return RunStatus::BudgetReached;
            }
        }
        RunStatus::BudgetReached
    }

    fn set_breakpoint(&mut self, addr: u32, enabled: bool) {
        let aligned = addr & !1;
        if enabled {
            if self.breakpoints.insert(aligned) {
                self.bp_count = self.breakpoints.len();
            }
        } else if self.breakpoints.remove(&aligned) {
            self.bp_count = self.breakpoints.len();
        }
    }

    fn has_breakpoint(&self, addr: u32) -> bool {
        self.breakpoints.contains(&(addr & !1))
    }

    fn set_watchpoint(&mut self, addr: u32, len: u32, kind: WatchpointKind, enabled: bool) -> bool {
        let wp = (addr, len.max(1), kind);
        if enabled {
            if !self.watchpoints.contains(&wp) {
                self.watchpoints.push(wp);
            }
        } else {
            self.watchpoints.retain(|x| *x != wp);
        }
        true
    }

    fn take_watchpoint_hit(&mut self) -> Option<WatchpointHit> {
        self.watchpoint_hit.take()
    }

    fn set_port_external_in(&mut self, port: u8, value: u8) {
        let bank = port as usize;
        let off = self.cycle_offset();
        for bit in 0..8u8 {
            let level = if (value & (1 << bit)) != 0 {
                PinLevel::High
            } else {
                PinLevel::Low
            };
            self.periph
                .set_pin_input(bank, bit, level, &mut self.events, off);
        }
    }

    fn set_pin_input(&mut self, pin_id: u16, level: PinLevel) {
        let bank = (pin_id / 16) as usize;
        let bit = (pin_id % 16) as u8;
        let off = self.cycle_offset();
        self.periph
            .set_pin_input(bank, bit, level, &mut self.events, off);
    }

    fn uart_inject_rx(&mut self, byte: u8) -> bool {
        self.periph.usart[0].inject_rx(byte, &mut self.periph.nvic)
    }

    fn read_memory(&self, space: u8, addr: u32, len: u32) -> Vec<u8> {
        let len = (len as usize).min(65536);
        let base_addr = match space {
            0 if addr < self.flash.len() as u32 => self.profile.flash_base.wrapping_add(addr),
            1 if addr < self.sram.len() as u32 => self.profile.ram_base.wrapping_add(addr),
            _ => addr,
        };
        (0..len)
            .map(|i| self.peek8(base_addr.wrapping_add(i as u32)))
            .collect()
    }

    fn write_register_or_mem(&mut self, space: u8, addr: u32, value: u32) {
        match space {
            0 => match addr {
                0..=15 => self.regs.set_reg(addr as usize, value),
                16 => self.regs.set_xpsr_preserving_t(value),
                17 => {
                    self.regs.msp = value & !0x03;
                    if !self.regs.using_psp() {
                        self.regs.r[13] = self.regs.msp;
                    }
                }
                18 => {
                    self.regs.psp = value & !0x03;
                    if self.regs.using_psp() {
                        self.regs.r[13] = self.regs.psp;
                    }
                }
                19 => self.regs.primask = value & 1,
                20 => self.regs.basepri = value & 0xF0,
                21 => self.regs.faultmask = value & 1,
                22 => {
                    self.regs.control = value & 0x07;
                    self.regs.r[13] = self.regs.sp();
                }
                32..=63 if self.periph.scb.variant == Stm32Variant::F4 => {
                    self.regs.s[(addr - 32) as usize] = value;
                }
                64 if self.periph.scb.variant == Stm32Variant::F4 => {
                    self.regs.fpscr = value;
                }
                _ => {}
            },
            2 => self.bus_write8(addr, value as u8),
            3 => self.regs.set_pc(value),
            _ => {}
        }
    }

    fn disassemble_tsv(&self, start_pc: u32, count: usize) -> String {
        disasm_thumb_tsv(start_pc, count, |addr| self.peek16(addr))
    }

    fn call_stack(&self, dbg: &DebugMap, max_depth: usize) -> Vec<CallFrame> {
        let cap = max_depth.clamp(1, 32);
        let sp = self.regs.reg(13);
        let make_frame = |pc: u32, frame_sp: u32| -> CallFrame {
            let (func, offset) = dbg
                .lookup_func(pc)
                .map(|(n, o)| (n.to_string(), o))
                .unwrap_or_default();
            let (file, line) = dbg
                .lookup_pc(pc)
                .map(|l| (l.file.clone(), l.line))
                .unwrap_or_default();
            CallFrame {
                pc,
                sp: frame_sp,
                func,
                offset,
                file,
                line,
            }
        };

        let mut frames = vec![make_frame(self.regs.pc(), sp)];
        if cap <= 1 {
            return frames;
        }

        let lr_raw = self.regs.reg(14);
        if lr_raw != 0 && lr_raw < 0xFFFF_FFF0 {
            let lr_pc = lr_raw & !1;
            let probe = lr_pc.saturating_sub(2);
            if !dbg.has_funcs() || dbg.has_func_containing(probe) {
                frames.push(make_frame(probe, sp));
            }
        }

        if dbg.has_funcs() && frames.len() < cap {
            let mut scan = sp & !3;
            let mut steps = 0usize;
            while steps < 128 && frames.len() < cap {
                let Some(word) = self.read_ram_u32(scan) else {
                    break;
                };
                if (word & 1) == 1 && word < 0xFFFF_FFF0 {
                    let probe = (word & !1).saturating_sub(2);
                    if dbg.has_func_containing(probe) && frames.last().map(|f| f.pc) != Some(probe)
                    {
                        frames.push(make_frame(probe, scan.saturating_add(4)));
                    }
                }
                scan = scan.saturating_add(4);
                steps += 1;
            }
        }
        frames
    }

    fn frame_locals(&self, dbg: &DebugMap, frame_idx: usize) -> Vec<LocalVarValue> {
        let frames = self.call_stack(dbg, frame_idx + 1);
        let Some(frame) = frames.get(frame_idx) else {
            return Vec::new();
        };
        if frame.func.is_empty() {
            return Vec::new();
        }
        let read_sram_le = |addr: u32, size: u8| -> Option<u32> {
            if !self.is_ram_addr(addr) {
                return None;
            }
            let n = size.clamp(1, 4) as usize;
            let mut val = 0u32;
            for i in 0..n {
                let a = addr.wrapping_add(i as u32);
                if !self.is_ram_addr(a) {
                    break;
                }
                val |= (self.peek8(a) as u32) << (i * 8);
            }
            Some(val)
        };

        let mut out = Vec::new();
        for v in dbg.locals_for_func(&frame.func) {
            let (loc_str, value) = match &v.location {
                LocalVarLocation::Sram(addr) => {
                    (format!("sram:0x{addr:08X}"), read_sram_le(*addr, v.size))
                }
                LocalVarLocation::FbReg(off) => {
                    let addr = (frame.sp as i64 + *off as i64) as u32;
                    (format!("fp{off:+}"), read_sram_le(addr, v.size))
                }
                LocalVarLocation::Reg32(r) => {
                    let val = if frame_idx == 0 && (*r as usize) < 16 {
                        Some(self.regs.reg(*r as usize))
                    } else {
                        None
                    };
                    (format!("r{r}"), val)
                }
                _ => continue,
            };
            out.push(LocalVarValue {
                name: v.name.clone(),
                location: loc_str,
                size: v.size,
                value,
                is_param: v.is_param,
            });
        }
        out
    }

    fn pack_frame(&mut self, last_status: u8) -> Vec<u8> {
        self.periph.sync_all(self.total_cycles);
        self.refresh_scheduler();

        let mut regs_payload = Vec::with_capacity(92);
        for i in 0..16 {
            regs_payload.extend_from_slice(&self.regs.reg(i).to_le_bytes());
        }
        regs_payload.extend_from_slice(&self.regs.xpsr.to_le_bytes());
        regs_payload.extend_from_slice(&self.regs.msp.to_le_bytes());
        regs_payload.extend_from_slice(&self.regs.psp.to_le_bytes());
        regs_payload.extend_from_slice(&self.regs.primask.to_le_bytes());
        regs_payload.extend_from_slice(&self.regs.basepri.to_le_bytes());
        regs_payload.extend_from_slice(&self.regs.faultmask.to_le_bytes());
        regs_payload.extend_from_slice(&self.regs.control.to_le_bytes());

        // 3 banks (48 pins) for F0/F1; 9 banks (144 pins) for F4
        let mut levels = Vec::with_capacity(self.periph.gpio.len() * 2);
        let mut dirs = Vec::with_capacity(self.periph.gpio.len() * 2);
        for bank in &self.periph.gpio {
            levels.extend_from_slice(&bank.compute_pins().to_le_bytes());
            dirs.extend_from_slice(&bank.dir_mask().to_le_bytes());
        }

        let mut builder = WireV2Builder::new(
            McuArch::ArmCortexM,
            self.regs.pc(),
            self.total_cycles,
            last_status,
            self.regs.current_exception() as u8,
            if self.events.dropped > 0 { 1 } else { 0 },
        );
        builder.push_tlv(TlvType::CoreRegsArmCm, &regs_payload);
        if self.periph.scb.variant == Stm32Variant::F4 {
            let mut fpu_payload = Vec::with_capacity(136);
            for s in self.regs.s {
                fpu_payload.extend_from_slice(&s.to_le_bytes());
            }
            fpu_payload.extend_from_slice(&self.regs.fpscr.to_le_bytes());
            fpu_payload.extend_from_slice(&self.periph.scb.fpccr.to_le_bytes());
            builder.push_tlv(TlvType::FpuRegsArmCm, &fpu_payload);
        }
        builder.push_gpio_snapshot(self.profile.pin_count, &levels, &dirs);
        builder.extend_events(self.events.as_slice());
        builder.finish()
    }

    fn set_clock_hz(&mut self, hz: u32) {
        if hz > 0 {
            self.clock_hz = hz;
            self.periph.iwdg.set_clock_hz(hz);
            self.periph.systick.calib = (hz / 100).min(0x00FF_FFFF);
        }
    }

    fn set_bus_device_param(&mut self, _index: usize, key: &str, value: f64) {
        self.periph.i2c1.bus.set_device_param(key, value);
    }

    fn bus_device_state(&mut self, _index: usize) -> String {
        self.periph.i2c1.bus.state_summary()
    }

    fn attach_tft(&mut self, binding: pulse_core::display::SpiTftBinding) {
        self.periph.tft = Some(binding);
    }

    fn detach_tft(&mut self) {
        self.periph.tft = None;
    }

    fn tft_info(&self) -> Option<(u16, u16, bool)> {
        self.periph.tft.as_ref().map(|t| {
            (
                t.display.width(),
                t.display.height(),
                t.display.config().round,
            )
        })
    }

    fn take_tft_dirty_rgba(&mut self) -> Option<(pulse_core::display::TftDirtyRect, Vec<u8>)> {
        self.periph.tft.as_mut()?.display.take_dirty_rgba()
    }

    fn tft_render_rgba(&self) -> Option<Vec<u8>> {
        Some(self.periph.tft.as_ref()?.display.render_rgba())
    }
}
