use std::collections::HashSet;

use pulse_core::arch::{McuArch, McuProfile, PinLevel};
use pulse_core::debug_map::{DebugMap, SourceStepMode};
use pulse_core::events::{EventKind, EventV2Buffer};
use pulse_core::firmware::{load_intel_hex_into_region, FirmwareError, FirmwareImage};
use pulse_core::machine::{
    CallFrame, LocalVarValue, McuCore, RunStatus, WatchpointHit, WatchpointKind, WatchpointTable,
};
use pulse_core::scheduler::EventScheduler;
use pulse_core::semihost::SemihostState;
use pulse_core::wire::{TlvType, WireV2Builder};
use pulse_debug::ElfImage;

use crate::disasm::disasm_thumb_tsv;
use crate::periph::{Stm32Peripherals, Stm32Variant};
use crate::profiles::PROFILE_STM32F030;
use crate::regs::{ArmRegs, XPSR_T};
use crate::thumb::{check_and_enter_exception, step_thumb};

const CCM_BASE: u32 = 0x1000_0000;
const AXI_SRAM_BASE: u32 = 0x2400_0000;
const ITCM_BASE: u32 = 0x0000_0000;
const BKPSRAM_BASE: u32 = 0x4002_4000;

pub struct ArmCmMcu {
    pub profile: &'static McuProfile,
    pub regs: ArmRegs,
    pub flash: Vec<u8>,
    pub sram: Vec<u8>,
    pub ccm: Vec<u8>,
    pub axi_sram: Vec<u8>,
    pub itcm: Vec<u8>,
    pub bkpsram: Vec<u8>,
    pub periph: Stm32Peripherals,
    pub total_cycles: u64,
    pub frame_start_cycle: u64,
    pub clock_hz: u32,
    pub scheduler: EventScheduler,
    pub breakpoints: HashSet<u32>,
    pub bp_count: usize,
    pub watchpoints: WatchpointTable,
    pub events: EventV2Buffer,
    pub sleeping: bool,
    pub power_mode: crate::periph::LowPowerMode,
    pub faulted: Option<u32>,
    pub bkpt_hit_pending: bool,
    pub semihost: SemihostState,
    pub exclusive_active: bool,
    pub active_exceptions: Vec<u16>,
    pub(crate) bypass_mpu: bool,
    pub(crate) in_streaming_dma: bool,
    pub(crate) pending_mem_fault: Option<(u32, u8)>,
}

impl ArmCmMcu {
    pub fn new() -> Self {
        Self::with_profile(&PROFILE_STM32F030)
    }

    pub fn with_profile(profile: &'static McuProfile) -> Self {
        let variant = match profile.family {
            "STM32F4" => Stm32Variant::F4,
            "STM32F1" => Stm32Variant::F1,
            "STM32C0" => Stm32Variant::C0,
            "STM32G0" => Stm32Variant::G0,
            "STM32L4" => Stm32Variant::L4,
            "STM32H7" => Stm32Variant::H7,
            "STM32WB" => Stm32Variant::Wb,
            _ => Stm32Variant::F0,
        };
        let ccm_size = if matches!(variant, Stm32Variant::F4 | Stm32Variant::L4) {
            profile.xram_size
        } else {
            0
        };
        let axi_sram_size = if variant == Stm32Variant::H7 {
            profile.xram_size
        } else {
            0
        };
        let itcm_size = if variant == Stm32Variant::H7 {
            64 * 1024
        } else {
            0
        };
        let bkpsram_size = if variant == Stm32Variant::F4 { 4096 } else { 0 };
        let has_fsmc =
            (variant == Stm32Variant::F4 && profile.xram_size > 0) || profile.has_external_bus;
        let high_density = variant == Stm32Variant::F1 && profile.rom_size >= 256 * 1024;
        let caps = match profile.features {
            pulse_core::arch::ArchFeatures::ArmCm(f) => f.caps,
            _ => 0,
        };
        let mut mcu = Self {
            profile,
            regs: ArmRegs::new(),
            flash: vec![0xFF; profile.rom_size],
            sram: vec![0; profile.iram_size],
            ccm: vec![0; ccm_size],
            axi_sram: vec![0; axi_sram_size],
            itcm: vec![0; itcm_size],
            bkpsram: vec![0; bkpsram_size],
            periph: Stm32Peripherals::new_with_config(
                profile.default_clock_hz,
                profile.flash_base,
                variant,
                profile.port_count as usize,
                has_fsmc,
                high_density,
                caps,
            ),
            total_cycles: 0,
            frame_start_cycle: 0,
            clock_hz: profile.default_clock_hz,
            scheduler: EventScheduler::new(),
            breakpoints: HashSet::new(),
            bp_count: 0,
            watchpoints: WatchpointTable::new(),
            events: EventV2Buffer::new(),
            sleeping: false,
            power_mode: crate::periph::LowPowerMode::Active,
            faulted: None,
            bkpt_hit_pending: false,
            semihost: SemihostState::new(),
            exclusive_active: false,
            active_exceptions: Vec::new(),
            bypass_mpu: false,
            in_streaming_dma: false,
            pending_mem_fault: None,
        };
        mcu.periph.dbgmcu.custom_idcode = match profile.id {
            "stm32f401ccu6" => Some(0x1000_6423),
            "stm32f411ceu6" => Some(0x1000_6431),
            _ => None,
        };
        mcu.periph.cssi_irq = match (variant, profile.id) {
            (Stm32Variant::F4, "stm32f401ccu6") | (Stm32Variant::F4, "stm32f411ceu6") => Some(2),
            _ => None,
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
        self.axi_sram.fill(0);
        self.itcm.fill(0);
        self.periph.reset(self.clock_hz, self.profile.flash_base);
        self.total_cycles = 0;
        self.frame_start_cycle = 0;
        self.scheduler.clear();
        self.events.clear();
        self.sleeping = false;
        self.power_mode = crate::periph::LowPowerMode::Active;
        self.faulted = None;
        self.bkpt_hit_pending = false;
        self.semihost.reset_run_state();
        self.exclusive_active = false;
        self.active_exceptions.clear();
        self.bypass_mpu = false;
        self.pending_mem_fault = None;

        let base = self.profile.flash_base;
        let prev_bypass = self.bypass_mpu;
        self.bypass_mpu = true;
        let msp = self.bus_read32(base) & !0x03;
        let reset_pc = self.bus_read32(base.wrapping_add(4)) & !1;
        self.bypass_mpu = prev_bypass;
        self.regs = ArmRegs::new();
        self.regs.msp = msp;
        self.regs.r[13] = msp;
        self.regs.r[14] = 0xFFFF_FFFF;
        self.regs.r[15] = reset_pc;
        self.regs.xpsr = XPSR_T;
        self.watchpoints.clear_hit();
    }

    #[inline]
    fn decode_bitband(&self, addr: u32) -> Option<(bool, u32, u32)> {
        if self.periph.variant.is_cortex_m0_class() {
            return None;
        }
        if (0x2200_0000..=0x23FF_FFFF).contains(&addr) {
            let off = addr - 0x2200_0000;
            Some((false, 0x2000_0000 + (off >> 5), (off >> 2) & 7))
        } else if (0x4200_0000..=0x43FF_FFFF).contains(&addr) {
            let off = addr - 0x4200_0000;
            Some((true, 0x4000_0000 + (off >> 5), (off >> 2) & 7))
        } else {
            None
        }
    }

    fn bitband_read(&mut self, addr: u32, width: u32) -> Option<u32> {
        let aligned = if width == 4 { addr & !3 } else { addr };
        let (is_periph, target_byte, bit) = self.decode_bitband(aligned)?;
        if (aligned & 3) != 0 {
            return Some(0);
        }
        if is_periph {
            let word_addr = target_byte & !3;
            let word_bit = ((target_byte & 3) * 8) + bit;
            let v = (self.periph.read32(word_addr, self.total_cycles) >> word_bit) & 1;
            Some(v)
        } else if target_byte >= self.profile.ram_base {
            let idx = (target_byte - self.profile.ram_base) as usize;
            if idx < self.sram.len() {
                Some(((self.sram[idx] >> bit) & 1) as u32)
            } else {
                Some(0)
            }
        } else {
            Some(0)
        }
    }

    fn bitband_peek8(&self, addr: u32) -> Option<u8> {
        let (is_periph, target_byte, bit) = self.decode_bitband(addr)?;
        if (addr & 3) != 0 {
            return Some(0);
        }
        if is_periph {
            let word_addr = target_byte & !3;
            let word_bit = ((target_byte & 3) * 8) + bit;
            Some(((self.periph.peek32(word_addr) >> word_bit) & 1) as u8)
        } else if target_byte >= self.profile.ram_base {
            let idx = (target_byte - self.profile.ram_base) as usize;
            if idx < self.sram.len() {
                Some((self.sram[idx] >> bit) & 1)
            } else {
                Some(0)
            }
        } else {
            Some(0)
        }
    }

    fn bitband_write(&mut self, addr: u32, val: u32, width: u32) -> bool {
        let aligned = if width == 4 { addr & !3 } else { addr };
        let Some((is_periph, target_byte, bit)) = self.decode_bitband(aligned) else {
            return false;
        };
        if (aligned & 3) != 0 {
            return true;
        }
        let set_bit = (val & 1) != 0;
        if is_periph {
            let word_addr = target_byte & !3;
            let word_bit = ((target_byte & 3) * 8) + bit;
            let cur = self.periph.peek32(word_addr);
            let mask = 1u32 << word_bit;
            let next = if set_bit { cur | mask } else { cur & !mask };
            let off = self.cycle_offset();
            self.periph
                .write32(word_addr, next, self.total_cycles, &mut self.events, off);
            self.after_mmio_write();
        } else if target_byte >= self.profile.ram_base {
            let idx = (target_byte - self.profile.ram_base) as usize;
            if idx < self.sram.len() {
                let mask = 1u8 << bit;
                if set_bit {
                    self.sram[idx] |= mask;
                } else {
                    self.sram[idx] &= !mask;
                }
            }
        }
        true
    }

    #[inline(always)]
    pub(crate) fn check_mpu(&mut self, addr: u32, is_write: bool, is_fetch: bool) -> bool {
        if self.bypass_mpu || !self.periph.mpu.is_enabled() {
            return true;
        }
        let cur_exc = self.regs.current_exception();
        let in_hf_nmi = cur_exc == 2 || cur_exc == 3;
        match self.periph.mpu.check_access(
            addr,
            is_write,
            is_fetch,
            self.regs.is_privileged(),
            in_hf_nmi,
        ) {
            Ok(()) => true,
            Err(mmfsr) => {
                self.periph.scb.cfsr |= mmfsr as u32;
                self.periph.scb.mmfar = addr;
                if self.pending_mem_fault.is_none() {
                    self.pending_mem_fault = Some((addr, mmfsr));
                }
                false
            }
        }
    }

    pub fn bus_read8(&mut self, addr: u32) -> u8 {
        self.watchpoints.check(addr, 1, false);
        if !self.check_mpu(addr, false, false) {
            return 0;
        }
        if let Some(v) = self.bitband_read(addr, 1) {
            return v as u8;
        }
        let f_start = self.profile.flash_base;
        let f_end = f_start.saturating_add(self.flash.len() as u32);
        if addr >= f_start && addr < f_end {
            return self.flash[(addr - f_start) as usize];
        }
        // H7 ITCM @ 0x0000_0000 (intercept before flash alias)
        if !self.itcm.is_empty() && addr < self.itcm.len() as u32 {
            return self.itcm[(addr - ITCM_BASE) as usize];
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
        if !self.axi_sram.is_empty()
            && addr >= AXI_SRAM_BASE
            && addr < AXI_SRAM_BASE.saturating_add(self.axi_sram.len() as u32)
        {
            return self.axi_sram[(addr - AXI_SRAM_BASE) as usize];
        }
        let r_start = self.profile.ram_base;
        let r_end = r_start.saturating_add(self.sram.len() as u32);
        if addr >= r_start && addr < r_end {
            return self.sram[(addr - r_start) as usize];
        }
        if let Some(b) = crate::periph::read_sys_rom8(self.periph.variant, self.flash.len(), addr) {
            return b;
        }
        if !self.bkpsram.is_empty()
            && addr >= BKPSRAM_BASE
            && addr < BKPSRAM_BASE.saturating_add(self.bkpsram.len() as u32)
        {
            return self.bkpsram[(addr - BKPSRAM_BASE) as usize];
        }
        if self.periph.has_fsmc && (0x6000_0000..=0x6BFF_FFFF).contains(&addr) {
            return self.periph.fsmc.read_sram8(addr);
        }
        if self.periph.has_fsmc && (0x7000_0000..=0x8FFF_FFFF).contains(&addr) {
            return self.periph.fsmc.nand_read8(addr);
        }
        if addr >= 0x4000_0000 {
            let word = self.periph.read32(addr & !3, self.total_cycles);
            return ((word >> ((addr & 3) * 8)) & 0xFF) as u8;
        }
        0
    }

    pub fn bus_read16(&mut self, addr: u32) -> u16 {
        if !self.check_mpu(addr, false, false) {
            return 0;
        }
        if let Some(v) = self.bitband_read(addr, 2) {
            return v as u16;
        }
        if !self.bkpsram.is_empty()
            && addr >= BKPSRAM_BASE
            && addr.saturating_add(1) < BKPSRAM_BASE.saturating_add(self.bkpsram.len() as u32)
        {
            let i = (addr - BKPSRAM_BASE) as usize;
            return u16::from_le_bytes([self.bkpsram[i], self.bkpsram[i + 1]]);
        }
        if addr >= 0x4000_0000 && !(0x6000_0000..=0x6BFF_FFFF).contains(&addr) {
            let aligned = addr & !1;
            let lo = self.bus_read8(aligned) as u16;
            let hi = self.bus_read8(aligned.wrapping_add(1)) as u16;
            return lo | (hi << 8);
        }
        let lo = self.bus_read8(addr) as u16;
        let hi = self.bus_read8(addr.wrapping_add(1)) as u16;
        lo | (hi << 8)
    }

    pub fn bus_read32(&mut self, addr: u32) -> u32 {
        self.watchpoints.check(addr, 4, false);
        if !self.check_mpu(addr, false, false) {
            return 0;
        }
        if let Some(v) = self.bitband_read(addr, 4) {
            return v;
        }
        let f_start = self.profile.flash_base;
        let f_end = f_start.saturating_add(self.flash.len() as u32);
        if addr >= f_start && addr.saturating_add(3) < f_end {
            let i = (addr - f_start) as usize;
            return u32::from_le_bytes([
                self.flash[i],
                self.flash[i + 1],
                self.flash[i + 2],
                self.flash[i + 3],
            ]);
        }
        if !self.itcm.is_empty() && addr.saturating_add(3) < self.itcm.len() as u32 {
            let i = (addr - ITCM_BASE) as usize;
            return u32::from_le_bytes([
                self.itcm[i],
                self.itcm[i + 1],
                self.itcm[i + 2],
                self.itcm[i + 3],
            ]);
        }
        if addr.saturating_add(3) < self.flash.len() as u32 {
            let i = addr as usize;
            return u32::from_le_bytes([
                self.flash[i],
                self.flash[i + 1],
                self.flash[i + 2],
                self.flash[i + 3],
            ]);
        }
        if !self.ccm.is_empty()
            && addr >= CCM_BASE
            && addr.saturating_add(3) < CCM_BASE.saturating_add(self.ccm.len() as u32)
        {
            let i = (addr - CCM_BASE) as usize;
            return u32::from_le_bytes([
                self.ccm[i],
                self.ccm[i + 1],
                self.ccm[i + 2],
                self.ccm[i + 3],
            ]);
        }
        if !self.axi_sram.is_empty()
            && addr >= AXI_SRAM_BASE
            && addr.saturating_add(3) < AXI_SRAM_BASE.saturating_add(self.axi_sram.len() as u32)
        {
            let i = (addr - AXI_SRAM_BASE) as usize;
            return u32::from_le_bytes([
                self.axi_sram[i],
                self.axi_sram[i + 1],
                self.axi_sram[i + 2],
                self.axi_sram[i + 3],
            ]);
        }
        let r_start = self.profile.ram_base;
        let r_end = r_start.saturating_add(self.sram.len() as u32);
        if addr >= r_start && addr.saturating_add(3) < r_end {
            let i = (addr - r_start) as usize;
            return u32::from_le_bytes([
                self.sram[i],
                self.sram[i + 1],
                self.sram[i + 2],
                self.sram[i + 3],
            ]);
        }
        if let Some(b0) = crate::periph::read_sys_rom8(self.periph.variant, self.flash.len(), addr)
        {
            let v = self.periph.variant;
            let len = self.flash.len();
            let b1 = crate::periph::read_sys_rom8(v, len, addr.wrapping_add(1)).unwrap_or(0);
            let b2 = crate::periph::read_sys_rom8(v, len, addr.wrapping_add(2)).unwrap_or(0);
            let b3 = crate::periph::read_sys_rom8(v, len, addr.wrapping_add(3)).unwrap_or(0);
            return u32::from_le_bytes([b0, b1, b2, b3]);
        }
        if !self.bkpsram.is_empty()
            && addr >= BKPSRAM_BASE
            && addr.saturating_add(3) < BKPSRAM_BASE.saturating_add(self.bkpsram.len() as u32)
        {
            let i = (addr - BKPSRAM_BASE) as usize;
            return u32::from_le_bytes([
                self.bkpsram[i],
                self.bkpsram[i + 1],
                self.bkpsram[i + 2],
                self.bkpsram[i + 3],
            ]);
        }
        if self.periph.has_fsmc && addr >= 0x6000_0000 && addr.saturating_add(3) <= 0x6BFF_FFFF {
            return u32::from_le_bytes([
                self.periph.fsmc.read_sram8(addr),
                self.periph.fsmc.read_sram8(addr.wrapping_add(1)),
                self.periph.fsmc.read_sram8(addr.wrapping_add(2)),
                self.periph.fsmc.read_sram8(addr.wrapping_add(3)),
            ]);
        }
        if self.periph.has_fsmc && addr >= 0x7000_0000 && addr.saturating_add(3) <= 0x8FFF_FFFF {
            return u32::from_le_bytes([
                self.periph.fsmc.nand_read8(addr),
                self.periph.fsmc.nand_read8(addr.wrapping_add(1)),
                self.periph.fsmc.nand_read8(addr.wrapping_add(2)),
                self.periph.fsmc.nand_read8(addr.wrapping_add(3)),
            ]);
        }
        if addr >= 0x4000_0000 {
            return self.periph.read32(addr & !3, self.total_cycles);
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
        if !self.itcm.is_empty() && addr < self.itcm.len() as u32 {
            return true;
        }
        if !self.axi_sram.is_empty()
            && addr >= AXI_SRAM_BASE
            && addr < AXI_SRAM_BASE.saturating_add(self.axi_sram.len() as u32)
        {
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
        if let Some(v) = self.bitband_peek8(addr) {
            return v;
        }
        let f_start = self.profile.flash_base;
        let f_end = f_start.saturating_add(self.flash.len() as u32);
        if addr >= f_start && addr < f_end {
            return self.flash[(addr - f_start) as usize];
        }
        if !self.itcm.is_empty() && addr < self.itcm.len() as u32 {
            return self.itcm[(addr - ITCM_BASE) as usize];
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
        if !self.axi_sram.is_empty()
            && addr >= AXI_SRAM_BASE
            && addr < AXI_SRAM_BASE.saturating_add(self.axi_sram.len() as u32)
        {
            return self.axi_sram[(addr - AXI_SRAM_BASE) as usize];
        }
        let r_start = self.profile.ram_base;
        let r_end = r_start.saturating_add(self.sram.len() as u32);
        if addr >= r_start && addr < r_end {
            return self.sram[(addr - r_start) as usize];
        }
        if let Some(b) = crate::periph::read_sys_rom8(self.periph.variant, self.flash.len(), addr) {
            return b;
        }
        if !self.bkpsram.is_empty()
            && addr >= BKPSRAM_BASE
            && addr < BKPSRAM_BASE.saturating_add(self.bkpsram.len() as u32)
        {
            return self.bkpsram[(addr - BKPSRAM_BASE) as usize];
        }
        if self.periph.has_fsmc && (0x6000_0000..=0x6BFF_FFFF).contains(&addr) {
            return self.periph.fsmc.read_sram8(addr);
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

    fn f4_sector_range(sector: u8) -> Option<(usize, usize)> {
        match sector {
            0 => Some((0x00000, 16 * 1024)),
            1 => Some((0x04000, 16 * 1024)),
            2 => Some((0x08000, 16 * 1024)),
            3 => Some((0x0C000, 16 * 1024)),
            4 => Some((0x10000, 64 * 1024)),
            5..=11 => Some((0x20000 + (sector as usize - 5) * 128 * 1024, 128 * 1024)),
            _ => None,
        }
    }

    fn execute_flash_op(&mut self, op: crate::periph::FlashOp) {
        match op {
            crate::periph::FlashOp::MassErase => self.flash.fill(0xFF),
            crate::periph::FlashOp::PageErase(ar) => {
                let page_size =
                    if self.periph.variant == Stm32Variant::F1 && self.flash.len() >= 256 * 1024 {
                        2048
                    } else {
                        1024
                    };
                if ar >= self.profile.flash_base {
                    let off = ((ar - self.profile.flash_base) as usize) & !(page_size - 1);
                    if off < self.flash.len() {
                        let end = (off + page_size).min(self.flash.len());
                        self.flash[off..end].fill(0xFF);
                    }
                }
            }
            crate::periph::FlashOp::SectorErase(s) => {
                if let Some((start, len)) = Self::f4_sector_range(s) {
                    if start < self.flash.len() {
                        let end = (start + len).min(self.flash.len());
                        self.flash[start..end].fill(0xFF);
                    }
                }
            }
        }
    }

    fn try_program_flash(&mut self, addr: u32, bytes: &[u8]) -> bool {
        let f_start = self.profile.flash_base;
        let f_end = f_start.saturating_add(self.flash.len() as u32);
        let Some(end) = addr.checked_add(bytes.len() as u32) else {
            return false;
        };
        if addr < f_start || end > f_end {
            return false;
        }
        if !self.periph.flash.is_pg_active() {
            return true;
        }
        let off = (addr - f_start) as usize;
        if self.periph.variant == Stm32Variant::F4 {
            let psize = self.periph.flash.psize_bytes();
            if bytes.len() != psize || (addr & (bytes.len() as u32 - 1)) != 0 {
                self.periph
                    .flash
                    .set_prog_error(&mut self.periph.nvic, true);
                return true;
            }
            for (i, &b) in bytes.iter().enumerate() {
                if (self.flash[off + i] & b) != b {
                    self.periph
                        .flash
                        .set_prog_error(&mut self.periph.nvic, false);
                    return true;
                }
            }
            for (i, &b) in bytes.iter().enumerate() {
                self.flash[off + i] &= b;
            }
            self.periph.flash.set_eop(&mut self.periph.nvic);
        } else {
            if !(bytes.len() == 2 || bytes.len() == 4) || (addr & 1) != 0 {
                self.periph
                    .flash
                    .set_prog_error(&mut self.periph.nvic, false);
                return true;
            }
            for chunk in (0..bytes.len()).step_by(2) {
                let cur_hw =
                    u16::from_le_bytes([self.flash[off + chunk], self.flash[off + chunk + 1]]);
                let new_hw = u16::from_le_bytes([bytes[chunk], bytes[chunk + 1]]);
                if (cur_hw & new_hw) != new_hw {
                    self.periph
                        .flash
                        .set_prog_error(&mut self.periph.nvic, false);
                    return true;
                }
            }
            for (i, &b) in bytes.iter().enumerate() {
                self.flash[off + i] &= b;
            }
            self.periph.flash.set_eop(&mut self.periph.nvic);
        }
        true
    }

    pub fn bus_write8(&mut self, addr: u32, val: u8) {
        self.watchpoints.check(addr, 1, true);
        if !self.check_mpu(addr, true, false) {
            return;
        }
        if self.bitband_write(addr, val as u32, 1) {
            return;
        }
        if self.try_program_flash(addr, &[val]) {
            return;
        }
        if !self.itcm.is_empty() && addr < self.itcm.len() as u32 {
            self.itcm[(addr - ITCM_BASE) as usize] = val;
            return;
        }
        if !self.ccm.is_empty()
            && addr >= CCM_BASE
            && addr < CCM_BASE.saturating_add(self.ccm.len() as u32)
        {
            self.ccm[(addr - CCM_BASE) as usize] = val;
            return;
        }
        if !self.axi_sram.is_empty()
            && addr >= AXI_SRAM_BASE
            && addr < AXI_SRAM_BASE.saturating_add(self.axi_sram.len() as u32)
        {
            self.axi_sram[(addr - AXI_SRAM_BASE) as usize] = val;
            return;
        }
        let r_start = self.profile.ram_base;
        let r_end = r_start.saturating_add(self.sram.len() as u32);
        if addr >= r_start && addr < r_end {
            self.sram[(addr - r_start) as usize] = val;
            return;
        }
        if !self.bkpsram.is_empty()
            && addr >= BKPSRAM_BASE
            && addr < BKPSRAM_BASE.saturating_add(self.bkpsram.len() as u32)
        {
            self.bkpsram[(addr - BKPSRAM_BASE) as usize] = val;
            return;
        }
        if self.periph.has_fsmc && (0x6000_0000..=0x6BFF_FFFF).contains(&addr) {
            self.periph.fsmc.write_sram8(addr, val);
            return;
        }
        if self.periph.has_fsmc && (0x7000_0000..=0x8FFF_FFFF).contains(&addr) {
            self.periph.fsmc.nand_write8(addr, val);
            return;
        }
        if addr >= 0x4000_0000 {
            let aligned = addr & !3;
            let shift = (addr & 3) * 8;
            let cur = self.periph.peek32(aligned);
            let next = (cur & !(0xFF << shift)) | ((val as u32) << shift);
            let off = self.cycle_offset();
            self.periph
                .write32(aligned, next, self.total_cycles, &mut self.events, off);
            self.after_mmio_write();
        }
    }

    pub fn bus_write16(&mut self, addr: u32, val: u16) {
        self.watchpoints.check(addr, 2, true);
        if !self.check_mpu(addr, true, false) {
            return;
        }
        if self.bitband_write(addr, val as u32, 2) {
            return;
        }
        if self.try_program_flash(addr, &val.to_le_bytes()) {
            return;
        }
        if !self.bkpsram.is_empty()
            && addr >= BKPSRAM_BASE
            && addr.saturating_add(1) < BKPSRAM_BASE.saturating_add(self.bkpsram.len() as u32)
        {
            let i = (addr - BKPSRAM_BASE) as usize;
            self.bkpsram[i..i + 2].copy_from_slice(&val.to_le_bytes());
            return;
        }
        if self.periph.has_fsmc && addr >= 0x6000_0000 && addr.saturating_add(1) <= 0x6BFF_FFFF {
            let b = val.to_le_bytes();
            self.periph.fsmc.write_sram8(addr, b[0]);
            self.periph.fsmc.write_sram8(addr.wrapping_add(1), b[1]);
            return;
        }
        if self.periph.has_fsmc && addr >= 0x7000_0000 && addr.saturating_add(1) <= 0x8FFF_FFFF {
            let b = val.to_le_bytes();
            self.periph.fsmc.nand_write8(addr, b[0]);
            self.periph.fsmc.nand_write8(addr.wrapping_add(1), b[1]);
            return;
        }
        if (0x6C00_0000..=0x6FFF_FFFF).contains(&addr) && self.periph.has_fsmc {
            self.periph.write_fsmc_tft16(addr & !1, val);
            return;
        }
        if !self.itcm.is_empty() && addr.saturating_add(1) < self.itcm.len() as u32 {
            let i = (addr - ITCM_BASE) as usize;
            let b = val.to_le_bytes();
            self.itcm[i] = b[0];
            self.itcm[i + 1] = b[1];
            return;
        }
        if !self.ccm.is_empty()
            && addr >= CCM_BASE
            && addr.saturating_add(1) < CCM_BASE.saturating_add(self.ccm.len() as u32)
        {
            let i = (addr - CCM_BASE) as usize;
            let b = val.to_le_bytes();
            self.ccm[i] = b[0];
            self.ccm[i + 1] = b[1];
            return;
        }
        if !self.axi_sram.is_empty()
            && addr >= AXI_SRAM_BASE
            && addr.saturating_add(1) < AXI_SRAM_BASE.saturating_add(self.axi_sram.len() as u32)
        {
            let i = (addr - AXI_SRAM_BASE) as usize;
            let b = val.to_le_bytes();
            self.axi_sram[i] = b[0];
            self.axi_sram[i + 1] = b[1];
            return;
        }
        let r_start = self.profile.ram_base;
        let r_end = r_start.saturating_add(self.sram.len() as u32);
        if addr >= r_start && addr.saturating_add(1) < r_end {
            let i = (addr - r_start) as usize;
            let b = val.to_le_bytes();
            self.sram[i] = b[0];
            self.sram[i + 1] = b[1];
            return;
        }
        if addr >= 0x4000_0000 {
            let a = addr & !1;
            let aligned = a & !3;
            let shift = (a & 2) * 8;
            let cur = self.periph.peek32(aligned);
            let next = (cur & !(0xFFFF << shift)) | ((val as u32) << shift);
            let off = self.cycle_offset();
            self.periph
                .write32(aligned, next, self.total_cycles, &mut self.events, off);
            self.after_mmio_write();
        }
    }

    pub fn bus_write32(&mut self, addr: u32, val: u32) {
        self.watchpoints.check(addr, 4, true);
        if !self.check_mpu(addr, true, false) {
            return;
        }
        if self.bitband_write(addr, val, 4) {
            return;
        }
        if self.try_program_flash(addr, &val.to_le_bytes()) {
            return;
        }
        if !self.itcm.is_empty() && addr.saturating_add(3) < self.itcm.len() as u32 {
            let i = (addr - ITCM_BASE) as usize;
            self.itcm[i..i + 4].copy_from_slice(&val.to_le_bytes());
            return;
        }
        if !self.ccm.is_empty()
            && addr >= CCM_BASE
            && addr.saturating_add(3) < CCM_BASE.saturating_add(self.ccm.len() as u32)
        {
            let i = (addr - CCM_BASE) as usize;
            self.ccm[i..i + 4].copy_from_slice(&val.to_le_bytes());
            return;
        }
        if !self.axi_sram.is_empty()
            && addr >= AXI_SRAM_BASE
            && addr.saturating_add(3) < AXI_SRAM_BASE.saturating_add(self.axi_sram.len() as u32)
        {
            let i = (addr - AXI_SRAM_BASE) as usize;
            self.axi_sram[i..i + 4].copy_from_slice(&val.to_le_bytes());
            return;
        }
        let r_start = self.profile.ram_base;
        let r_end = r_start.saturating_add(self.sram.len() as u32);
        if addr >= r_start && addr.saturating_add(3) < r_end {
            let i = (addr - r_start) as usize;
            self.sram[i..i + 4].copy_from_slice(&val.to_le_bytes());
            return;
        }
        if !self.bkpsram.is_empty()
            && addr >= BKPSRAM_BASE
            && addr.saturating_add(3) < BKPSRAM_BASE.saturating_add(self.bkpsram.len() as u32)
        {
            let i = (addr - BKPSRAM_BASE) as usize;
            self.bkpsram[i..i + 4].copy_from_slice(&val.to_le_bytes());
            return;
        }
        if self.periph.has_fsmc && addr >= 0x6000_0000 && addr.saturating_add(3) <= 0x6BFF_FFFF {
            let b = val.to_le_bytes();
            for (i, &byte) in b.iter().enumerate() {
                self.periph
                    .fsmc
                    .write_sram8(addr.wrapping_add(i as u32), byte);
            }
            return;
        }
        if self.periph.has_fsmc && addr >= 0x7000_0000 && addr.saturating_add(3) <= 0x8FFF_FFFF {
            let b = val.to_le_bytes();
            for (i, &byte) in b.iter().enumerate() {
                self.periph
                    .fsmc
                    .nand_write8(addr.wrapping_add(i as u32), byte);
            }
            return;
        }
        if addr >= 0x4000_0000 {
            let aligned = addr & !3;
            let off = self.cycle_offset();
            self.periph
                .write32(aligned, val, self.total_cycles, &mut self.events, off);
            self.after_mmio_write();
        }
    }

    fn after_mmio_write(&mut self) {
        if self.periph.scb.sysreset_requested {
            self.periph.scb.sysreset_requested = false;
            self.reset();
            return;
        }
        if self.periph.wwdg.take_reset_requested() {
            self.reset();
            return;
        }
        if let Some(op) = self.periph.flash.take_pending_op() {
            self.execute_flash_op(op);
        }
        if self.periph.rcc.take_clock_dirty() {
            let tree = self.periph.rcc.clock_tree();
            self.clock_hz = tree.hclk_hz;
            self.periph.iwdg.set_clock_hz(tree.hclk_hz);
            self.periph.rtc.set_clock_hz(tree.hclk_hz);
            self.periph.systick.calib = (tree.hclk_hz / 100).min(0x00FF_FFFF);
            self.periph.update_timer_clock_divs(self.total_cycles);
        }
        let dma_accurate = self.periph.dma_cycle_accurate;
        while let Some(ch) = self.periph.dma1.take_pending_channel() {
            let chan = self.periph.dma1.channels[ch];
            let is_m2m = (chan.ccr & (1 << 14)) != 0;
            let dir_m2p = (chan.ccr & (1 << 4)) != 0;
            if !is_m2m && self.periph.is_hw_paced_dma_target(chan.cpar, dir_m2p) {
                self.periph.dma1.channels[ch].hw_paced = true;
            } else if dma_accurate {
                // 周期精确：首元素在 DMA_ELEM_CYCLES 后搬运
                self.periph.dma1.arm_accurate_channel(ch, self.total_cycles);
            } else {
                self.execute_f1_dma_channel(ch, false);
            }
        }
        while let Some(ch) = self.periph.dma2_f1.take_pending_channel() {
            let chan = self.periph.dma2_f1.channels[ch];
            let is_m2m = (chan.ccr & (1 << 14)) != 0;
            let dir_m2p = (chan.ccr & (1 << 4)) != 0;
            if !is_m2m && self.periph.is_hw_paced_dma_target(chan.cpar, dir_m2p) {
                self.periph.dma2_f1.channels[ch].hw_paced = true;
            } else if dma_accurate {
                self.periph
                    .dma2_f1
                    .arm_accurate_channel(ch, self.total_cycles);
            } else {
                self.execute_f1_dma_channel(ch, true);
            }
        }
        while let Some(st) = self.periph.dma1_f4.take_pending_stream() {
            let s = self.periph.dma1_f4.streams[st];
            let dir = (s.cr >> 6) & 0x03;
            if dir != 2 && self.periph.is_hw_paced_dma_target(s.par, dir == 1) {
                self.periph.dma1_f4.streams[st].hw_paced = true;
            } else if dma_accurate {
                self.periph
                    .dma1_f4
                    .arm_accurate_stream(st, self.total_cycles);
            } else {
                self.execute_dma_stream(st, true);
            }
        }
        while let Some(st) = self.periph.dma2.take_pending_stream() {
            let s = self.periph.dma2.streams[st];
            let dir = (s.cr >> 6) & 0x03;
            if dir != 2 && self.periph.is_hw_paced_dma_target(s.par, dir == 1) {
                self.periph.dma2.streams[st].hw_paced = true;
            } else if dma_accurate {
                self.periph.dma2.arm_accurate_stream(st, self.total_cycles);
            } else {
                self.execute_dma_stream(st, false);
            }
        }
        let dma_reqs = self.periph.take_dma_requests();
        for req in dma_reqs {
            self.trigger_dma_request(req);
        }
        if self.periph.eth.take_tx_poll_pending() {
            self.process_eth_tx_ring();
        }
        if self.periph.eth.take_rx_poll_pending() {
            self.process_eth_rx_ring();
        }
        self.service_streaming_dma();
        self.refresh_scheduler();
    }

    fn service_streaming_dma(&mut self) {
        if self.in_streaming_dma {
            return;
        }
        self.in_streaming_dma = true;
        for _ in 0..2048 {
            if !self.periph.sdio.has_dma_demand() {
                break;
            }
            if !self.trigger_dma_request(crate::periph::DmaRequest::Sdio) {
                break;
            }
        }
        for _ in 0..2048 {
            if !self.periph.dcmi.has_dma_demand() {
                break;
            }
            if !self.trigger_dma_request(crate::periph::DmaRequest::Dcmi) {
                break;
            }
        }
        self.in_streaming_dma = false;
    }

    pub fn dcmi_inject_frame(&mut self, words: &[u32]) {
        self.periph.dcmi.inject_frame(words, &mut self.periph.nvic);
        self.service_streaming_dma();
    }

    pub fn dcmi_inject_rgb565(&mut self, width: u16, height: u16, pixels: &[u16]) {
        self.periph
            .dcmi
            .inject_image_rgb565(width, height, pixels, &mut self.periph.nvic);
        self.service_streaming_dma();
    }

    pub fn attach_eth_backend(&mut self, backend: Box<dyn pulse_core::ext_bus::EthBackend>) {
        self.periph.eth_backend = Some(backend);
        self.refresh_scheduler();
    }

    pub fn attach_block_storage(
        &mut self,
        storage: Box<dyn pulse_core::ext_bus::BlockStorageBackend>,
    ) {
        self.periph.sdio.attach_backend(storage);
    }

    pub fn attach_usb_host(&mut self, host: Box<dyn pulse_core::ext_bus::UsbHostBackend>) {
        self.periph.usb_host_backend = Some(host);
        self.refresh_scheduler();
    }

    pub fn attach_camera_source(&mut self, camera: Box<dyn pulse_core::ext_bus::CameraSource>) {
        self.periph.dcmi.attach_camera(camera);
    }

    fn process_eth_tx_ring(&mut self) {
        if (self.periph.eth.dmaomr & (1 << 13)) == 0 || (self.periph.eth.maccr & (1 << 3)) == 0 {
            return;
        }
        let prev_bypass = self.bypass_mpu;
        self.bypass_mpu = true;
        let base = self.periph.eth.dmatdlar;
        let mut cur = if self.periph.eth.dmachtdr != 0 {
            self.periph.eth.dmachtdr
        } else {
            base
        };
        let mut sent_any = false;
        for _ in 0..64 {
            if cur == 0 {
                break;
            }
            let tdes0 = self.bus_read32(cur);
            if (tdes0 & (1 << 31)) == 0 {
                break;
            }
            let tdes1 = self.bus_read32(cur.wrapping_add(4));
            let tdes2 = self.bus_read32(cur.wrapping_add(8));
            let tdes3 = self.bus_read32(cur.wrapping_add(12));
            let len = (tdes1 & 0x1FFF).min(2048) as usize;
            let mut frame = Vec::with_capacity(len);
            for i in 0..len {
                frame.push(self.bus_read8(tdes2.wrapping_add(i as u32)));
            }
            let cic = (tdes0 >> 22) & 0x03;
            if cic != 0 {
                crate::periph::EthMac::apply_tx_checksum_offload(&mut frame, cic);
            }
            self.bus_write32(cur, tdes0 & !(1 << 31)); // clear OWN
            self.periph.eth.dmachtbar = tdes2;
            let loopback = (self.periph.eth.maccr & (1 << 12)) != 0;
            if loopback {
                self.periph.eth.rx_queue.push_back(frame.clone());
                self.periph.eth.rx_poll_pending = true;
            } else if let Some(b) = self.periph.eth_backend.as_mut() {
                b.send_frame(&frame);
                while let Some(rx) = b.poll_rx_frame() {
                    self.periph.eth.inject_rx_frame(rx);
                }
            }
            self.periph.eth.tx_frames.push_back(frame);
            sent_any = true;
            cur = if (tdes0 & (1 << 20)) != 0 {
                tdes3 // TCH: chained descriptor
            } else if (tdes0 & (1 << 21)) != 0 {
                base // TER: end of ring
            } else {
                cur.wrapping_add(16)
            };
        }
        self.periph.eth.dmachtdr = cur;
        if sent_any {
            self.periph.eth.dmasr |= (1 << 0) | (1 << 16); // TS | NIS
            self.periph.eth.update_irq(&mut self.periph.nvic);
        }
        self.bypass_mpu = prev_bypass;
    }

    fn process_eth_rx_ring(&mut self) {
        if (self.periph.eth.dmaomr & (1 << 1)) == 0 || (self.periph.eth.maccr & (1 << 2)) == 0 {
            return;
        }
        let prev_bypass = self.bypass_mpu;
        self.bypass_mpu = true;
        let base = self.periph.eth.dmardlar;
        let mut cur = if self.periph.eth.dmachrdr != 0 {
            self.periph.eth.dmachrdr
        } else {
            base
        };
        let mut recv_any = false;
        for _ in 0..64 {
            let Some(frame) = self.periph.eth.rx_queue.pop_front() else {
                break;
            };
            if !self.periph.eth.frame_passes_filter(&frame) {
                continue;
            }
            if cur == 0 {
                self.periph.eth.rx_queue.push_front(frame);
                break;
            }
            let rdes0 = self.bus_read32(cur);
            if (rdes0 & (1 << 31)) == 0 {
                self.periph.eth.rx_queue.push_front(frame);
                break;
            }
            let rdes1 = self.bus_read32(cur.wrapping_add(4));
            let rdes2 = self.bus_read32(cur.wrapping_add(8));
            let rdes3 = self.bus_read32(cur.wrapping_add(12));
            let cap = (rdes1 & 0x1FFF) as usize;
            let copy_len = frame.len().min(cap);
            for (i, &b) in frame[..copy_len].iter().enumerate() {
                self.bus_write8(rdes2.wrapping_add(i as u32), b);
            }
            // Frame length [29:16], FS (9), LS (8), OWN cleared (31)
            let new_rdes0 = ((copy_len as u32 & 0x3FFF) << 16) | (1 << 9) | (1 << 8);
            self.bus_write32(cur, new_rdes0);
            self.periph.eth.dmachrbar = rdes2;
            recv_any = true;
            cur = if (rdes1 & (1 << 14)) != 0 {
                rdes3 // RCH: chained descriptor
            } else if (rdes1 & (1 << 15)) != 0 {
                base // RER: end of ring
            } else {
                cur.wrapping_add(16)
            };
        }
        self.periph.eth.dmachrdr = cur;
        if recv_any {
            self.periph.eth.dmasr |= (1 << 6) | (1 << 16); // RS | NIS
            self.periph.eth.update_irq(&mut self.periph.nvic);
        }
        self.bypass_mpu = prev_bypass;
    }

    pub fn trigger_dma_request(&mut self, req: crate::periph::DmaRequest) -> bool {
        if self.periph.variant.uses_f4_dma() {
            if let Some(st) = self.periph.dma1_f4.find_matching_stream(req) {
                self.step_dma_stream_once(st, true);
                return true;
            }
            if let Some(st) = self.periph.dma2.find_matching_stream(req) {
                self.step_dma_stream_once(st, false);
                return true;
            }
            return false;
        }
        if let Some(ch) = self.periph.dma1.route_request(req) {
            self.step_f1_dma_once(ch, false);
            return true;
        }
        if self.periph.variant == Stm32Variant::F1 && self.periph.has_fsmc {
            if let Some(ch) = self.periph.dma2_f1.route_request(req) {
                self.step_f1_dma_once(ch, true);
                return true;
            }
        }
        false
    }

    fn step_f1_dma_once(&mut self, ch: usize, is_dma2: bool) {
        let prev_bypass = self.bypass_mpu;
        self.bypass_mpu = true;
        let chan = if is_dma2 {
            self.periph.dma2_f1.channels[ch]
        } else {
            self.periph.dma1.channels[ch]
        };
        let ccr = chan.ccr;
        let mut cpar = chan.cur_par;
        let mut cmar = chan.cur_mar;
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
        let dma = if is_dma2 {
            &mut self.periph.dma2_f1
        } else {
            &mut self.periph.dma1
        };
        dma.channels[ch].cur_par = cpar;
        dma.channels[ch].cur_mar = cmar;
        dma.channels[ch].cndtr = dma.channels[ch].cndtr.saturating_sub(1);
        let ndtr = dma.channels[ch].cndtr;
        let init = dma.channels[ch].initial_ndtr;
        if init >= 2 && ndtr == init / 2 {
            dma.notify_half_transfer(ch, &mut self.periph.nvic);
        }
        if ndtr == 0 {
            dma.notify_transfer_complete(ch, &mut self.periph.nvic);
        }
        self.bypass_mpu = prev_bypass;
    }

    fn step_dma_stream_once(&mut self, st: usize, is_dma1: bool) -> bool {
        let prev_bypass = self.bypass_mpu;
        self.bypass_mpu = true;
        let stream = if is_dma1 {
            self.periph.dma1_f4.streams[st]
        } else {
            self.periph.dma2.streams[st]
        };
        let cr = stream.cr;
        let mut par = stream.cur_par;
        let mut mar = stream.cur_mar;
        let dir = (cr >> 6) & 0x03;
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
        if dir == 1 {
            let v = match msize {
                4 => self.bus_read32(mar),
                2 => self.bus_read16(mar) as u32,
                _ => self.bus_read8(mar) as u32,
            };
            match psize {
                4 => self.bus_write32(par, v),
                2 => self.bus_write16(par, v as u16),
                _ => self.bus_write8(par, v as u8),
            }
        } else {
            let v = match psize {
                4 => self.bus_read32(par),
                2 => self.bus_read16(par) as u32,
                _ => self.bus_read8(par) as u32,
            };
            match msize {
                4 => self.bus_write32(mar, v),
                2 => self.bus_write16(mar, v as u16),
                _ => self.bus_write8(mar, v as u8),
            }
        }
        if pinc {
            par = par.wrapping_add(psize);
        }
        if minc {
            mar = mar.wrapping_add(msize);
        }
        let dma = if is_dma1 {
            &mut self.periph.dma1_f4
        } else {
            &mut self.periph.dma2
        };
        dma.streams[st].cur_par = par;
        dma.streams[st].cur_mar = mar;
        dma.streams[st].ndtr = dma.streams[st].ndtr.saturating_sub(1);
        let ndtr = dma.streams[st].ndtr;
        let init = dma.streams[st].initial_ndtr;
        if init >= 2 && ndtr == init / 2 {
            dma.notify_half_transfer(st, &mut self.periph.nvic);
        }
        if ndtr == 0 {
            dma.notify_transfer_complete(st, &mut self.periph.nvic);
        }
        self.bypass_mpu = prev_bypass;
        ndtr == 0
    }

    pub fn usart_inject_rx(&mut self, idx: usize, byte: u8) -> bool {
        if idx >= self.periph.usart.len() {
            return false;
        }
        let ok = self.periph.usart[idx].inject_rx(byte, &mut self.periph.nvic);
        if ok && self.periph.usart[idx].dmar_enabled() {
            self.trigger_dma_request(crate::periph::DmaRequest::UsartRx(idx as u8));
        }
        ok
    }

    fn execute_f1_dma_channel(&mut self, ch: usize, is_dma2: bool) {
        let prev_bypass = self.bypass_mpu;
        self.bypass_mpu = true;
        let chan = if is_dma2 {
            self.periph.dma2_f1.channels[ch]
        } else {
            self.periph.dma1.channels[ch]
        };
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
        let dma = if is_dma2 {
            &mut self.periph.dma2_f1
        } else {
            &mut self.periph.dma1
        };
        if (ccr & (1 << 5)) == 0 {
            dma.channels[ch].cndtr = 0;
        }
        dma.complete_channel(ch, &mut self.periph.nvic);
        self.bypass_mpu = prev_bypass;
    }

    fn execute_dma_stream(&mut self, st: usize, is_dma1: bool) {
        if is_dma1 {
            self.periph.dma1_f4.p2p_last_hops = 0;
            self.periph.dma1_f4.p2p_cycle_aborted = false;
        }
        self.execute_dma_stream_chained(st, is_dma1, 0, 0);
    }

    /// 周期级 DMA 推进：处理已到期的 F1 通道 / F4 流，每元素消耗 `DMA_ELEM_CYCLES`。
    /// 由 `step()` 的调度到期点（以及 WFI/WFE 快进落点）调用。
    fn service_accurate_dma(&mut self, now: u64) {
        if !self.periph.dma_cycle_accurate {
            return;
        }
        let prev_bypass = self.bypass_mpu;
        self.bypass_mpu = true;

        // 1. 到期的 P2P 链式握手：自动启动目标流（等价于硬件对目标流 EN 0→1）
        let due_handoffs = self.periph.dma1_f4.take_due_p2p_handoffs(now);
        for h in due_handoffs {
            if self.periph.dma1_f4.auto_start_stream(h.to) {
                let deadline = now.saturating_add(crate::periph::DMA_ELEM_CYCLES);
                self.periph.dma1_f4.schedule_accurate_stream(h.to, deadline);
            }
        }

        for is_second in [false, true] {
            let count = if is_second {
                self.periph.dma2_f1.channel_count()
            } else {
                self.periph.dma1.channel_count()
            };
            for ch in 0..count {
                let due = if is_second {
                    self.periph.dma2_f1.channels[ch].accurate_next
                } else {
                    self.periph.dma1.channels[ch].accurate_next
                };
                if !matches!(due, Some(d) if d <= now) {
                    continue;
                }
                if is_second {
                    self.periph.dma2_f1.channels[ch].accurate_next = None;
                } else {
                    self.periph.dma1.channels[ch].accurate_next = None;
                }
                let c = if is_second {
                    self.periph.dma2_f1.channels[ch]
                } else {
                    self.periph.dma1.channels[ch]
                };
                if (c.ccr & 1) == 0 || c.cndtr == 0 || c.hw_paced {
                    continue;
                }
                self.step_f1_dma_once(ch, is_second);
                let c = if is_second {
                    self.periph.dma2_f1.channels[ch]
                } else {
                    self.periph.dma1.channels[ch]
                };
                if (c.ccr & 1) != 0 && c.cndtr > 0 && !c.hw_paced {
                    let deadline = now.saturating_add(crate::periph::DMA_ELEM_CYCLES);
                    if is_second {
                        self.periph.dma2_f1.schedule_accurate_channel(ch, deadline);
                    } else {
                        self.periph.dma1.schedule_accurate_channel(ch, deadline);
                    }
                }
            }
        }

        for is_dma1 in [true, false] {
            for st in 0..8usize {
                let due = if is_dma1 {
                    self.periph.dma1_f4.streams[st].accurate_next
                } else {
                    self.periph.dma2.streams[st].accurate_next
                };
                if !matches!(due, Some(d) if d <= now) {
                    continue;
                }
                if is_dma1 {
                    self.periph.dma1_f4.streams[st].accurate_next = None;
                } else {
                    self.periph.dma2.streams[st].accurate_next = None;
                }
                let s = if is_dma1 {
                    self.periph.dma1_f4.streams[st]
                } else {
                    self.periph.dma2.streams[st]
                };
                if (s.cr & 1) == 0 || s.ndtr == 0 || s.hw_paced {
                    continue;
                }
                let completed = self.step_dma_stream_once(st, is_dma1);
                if completed && is_dma1 {
                    self.p2p_schedule_handoff(st, now);
                }
                let s = if is_dma1 {
                    self.periph.dma1_f4.streams[st]
                } else {
                    self.periph.dma2.streams[st]
                };
                if (s.cr & 1) != 0 && s.ndtr > 0 && !s.hw_paced {
                    let deadline = now.saturating_add(crate::periph::DMA_ELEM_CYCLES);
                    if is_dma1 {
                        self.periph.dma1_f4.schedule_accurate_stream(st, deadline);
                    } else {
                        self.periph.dma2.schedule_accurate_stream(st, deadline);
                    }
                }
            }
        }
        self.bypass_mpu = prev_bypass;
    }

    /// 周期精确模式 P2P 链式：源流 TC 后经 `DMA_P2P_HANDOFF_CYCLES` 启动目标流
    /// （而非同步递归）；防环/跳数上限语义与即时模式一致。
    fn p2p_schedule_handoff(&mut self, st: usize, now: u64) {
        if self.periph.caps & crate::periph::caps::CAP_P2P == 0 {
            return;
        }
        let (visited_mask, hops) = self.periph.dma1_f4.take_p2p_chain_state(st);
        let visited = visited_mask | (1u8 << (st & 7));
        let Some(link) = self.periph.dma1_f4.p2p_link_info(st) else {
            return;
        };
        if (visited & (1u8 << link.target)) != 0 || hops >= 7 {
            self.periph.dma1_f4.p2p_cycle_aborted = true;
            return;
        }
        if self.periph.dma1_f4.streams[link.target].ndtr == 0 {
            return;
        }
        self.periph.dma1_f4.p2p_last_hops = hops + 1;
        if link.quiet {
            self.periph.dma1_f4.set_p2p_quiet(link.target, true);
        } else {
            self.periph.dma1_f4.set_p2p_quiet(link.target, false);
        }
        self.periph
            .dma1_f4
            .set_p2p_chain_state(link.target, visited, hops + 1);
        let deadline = now.saturating_add(crate::periph::DMA_P2P_HANDOFF_CYCLES);
        self.periph
            .dma1_f4
            .enqueue_p2p_handoff(st, link.target, deadline);
    }

    fn execute_dma_stream_chained(&mut self, st: usize, is_dma1: bool, visited_mask: u8, hops: u8) {
        let prev_bypass = self.bypass_mpu;
        self.bypass_mpu = true;
        let stream = if is_dma1 {
            self.periph.dma1_f4.streams[st]
        } else {
            self.periph.dma2.streams[st]
        };
        let cr = stream.cr;
        let count = stream.ndtr.min(65535);
        let mut par = stream.par;
        let dbm = (cr & (1 << 18)) != 0;
        let ct = (cr & (1 << 19)) != 0;
        let mut mar = if dbm && ct { stream.m1ar } else { stream.m0ar };
        let dir = (cr >> 6) & 0x03; // 00=P2M, 01=M2P, 10=M2M (par->mar)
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
                // Mem (mar) -> Periph (par)
                let v = match msize {
                    4 => self.bus_read32(mar),
                    2 => self.bus_read16(mar) as u32,
                    _ => self.bus_read8(mar) as u32,
                };
                match psize {
                    4 => self.bus_write32(par, v),
                    2 => self.bus_write16(par, v as u16),
                    _ => self.bus_write8(par, v as u8),
                }
            } else {
                // P2M (00) or M2M (10): par -> mar
                let v = match psize {
                    4 => self.bus_read32(par),
                    2 => self.bus_read16(par) as u32,
                    _ => self.bus_read8(par) as u32,
                };
                match msize {
                    4 => self.bus_write32(mar, v),
                    2 => self.bus_write16(mar, v as u16),
                    _ => self.bus_write8(mar, v as u8),
                }
            }
            if pinc {
                par = par.wrapping_add(psize);
            }
            if minc {
                mar = mar.wrapping_add(msize);
            }
        }
        let visited = visited_mask | (1u8 << (st & 7));
        let p2p_allowed = is_dma1 && (self.periph.caps & crate::periph::caps::CAP_P2P != 0);
        let dma = if is_dma1 {
            &mut self.periph.dma1_f4
        } else {
            &mut self.periph.dma2
        };
        if (cr & (1 << 8)) == 0 && !dbm {
            dma.streams[st].ndtr = 0;
        }
        dma.complete_stream(st, &mut self.periph.nvic);
        // P2P：流 i TC → 自动启动链接的目标流 t（多跳 DAG，最长 8 流，visited 掩码防环）
        let p2p_next = if p2p_allowed {
            match dma.p2p_link_info(st) {
                Some(link) => {
                    if (visited & (1u8 << link.target)) != 0 || hops >= 7 {
                        dma.p2p_cycle_aborted = true;
                        None
                    } else if dma.streams[link.target].ndtr > 0 {
                        dma.p2p_last_hops = hops + 1;
                        Some(link)
                    } else {
                        None
                    }
                }
                None => None,
            }
        } else {
            None
        };
        if let Some(link) = p2p_next {
            self.periph.dma1_f4.set_p2p_quiet(link.target, link.quiet);
            self.execute_dma_stream_chained(link.target, true, visited, hops + 1);
        }
        self.bypass_mpu = prev_bypass;
    }

    /// 仿真 HSE 时钟丢失（CSS 唯一触发路径；测试与调试 UI 可调用）。
    ///
    /// 行为：清 HSEON/HSERDY/HSEBYP；若 CSSM≠0 锁存 CSSD（F1 同置 NSSI）；
    /// CFGR.SWS 回退 HSI 并重推时钟树；F401/F411 pending CSSI（IRQ2），
    /// F407（slot2=TSC）与 F1 仅锁存不 pending。
    pub fn simulate_hse_loss(&mut self) {
        use crate::periph::rcc::{CR_CSSD, CR_CSSM, CR_HSEBYP, CR_HSEON, CR_HSERDY, CR_NSSI};
        let variant = self.periph.variant;
        // 1. 清 HSE 相关位
        self.periph.rcc.cr &= !(CR_HSEON | CR_HSERDY | CR_HSEBYP);
        // 2. CSS 事件：CSSM≠0 → 锁存 CSSD（F1 同置 NSSI）+ CSSI pending（仅 F401/F411）
        if self.periph.rcc.cr & CR_CSSM != 0 {
            self.periph.rcc.cr |= CR_CSSD;
            if variant == Stm32Variant::F1 {
                self.periph.rcc.cr |= CR_NSSI;
            }
            if let Some(irq) = self.periph.cssi_irq {
                self.periph.nvic.pend(irq);
            }
        }
        // 3. 回退 HSI（SWS=0），保留 HPRE/PPRE 等其余位，重推时钟树
        let cfgr_off = if variant.uses_f4_rcc_layout() {
            0x08
        } else {
            0x04
        };
        let cur = self.periph.rcc.read32(cfgr_off);
        self.periph.rcc.write32(cfgr_off, cur & !0x03);
        let tree = self.periph.rcc.clock_tree();
        self.clock_hz = tree.hclk_hz;
        self.periph.iwdg.set_clock_hz(tree.hclk_hz);
        self.periph.rtc.set_clock_hz(tree.hclk_hz);
        self.periph.systick.calib = (tree.hclk_hz / 100).min(0x00FF_FFFF);
        self.periph.update_timer_clock_divs(self.total_cycles);
    }

    /// 启用/关闭 USART/SPI/I2C/ADC 周期级时序（默认 false 保持即时收发/转换兼容）
    pub fn set_cycle_accurate_timing(&mut self, enabled: bool) {
        self.periph.set_cycle_accurate_timing(enabled);
        self.refresh_scheduler();
    }

    /// 启用/关闭 DMA 周期级时序（逐元素按总线周期推进，默认 false 保持整段即时搬运）
    pub fn set_dma_cycle_accurate_timing(&mut self, enabled: bool) {
        self.periph.set_dma_cycle_accurate_timing(enabled);
        self.refresh_scheduler();
    }

    pub fn dma_cycle_accurate_timing(&self) -> bool {
        self.periph.dma_cycle_accurate
    }

    pub fn enter_sleep(&mut self) {
        self.periph.sync_all_with_events(
            self.total_cycles,
            &mut self.events,
            self.frame_start_cycle,
        );
        let sleepdeep = (self.periph.scb.scr & (1 << 2)) != 0;
        self.power_mode = if !sleepdeep {
            crate::periph::LowPowerMode::Sleep
        } else if self.periph.pwr.pdds_enabled() {
            crate::periph::LowPowerMode::Standby
        } else {
            crate::periph::LowPowerMode::Stop
        };
        self.sleeping = true;
        self.refresh_scheduler();
    }

    pub fn wake_from_stop(&mut self) {
        self.periph.resync_clocks_after_stop(self.total_cycles);
        self.power_mode = crate::periph::LowPowerMode::Active;
        self.sleeping = false;
        self.refresh_scheduler();
    }

    pub fn wake_from_standby(&mut self) {
        self.reset();
        self.periph.pwr.set_standby_flag();
        self.periph.pwr.set_wakeup_flag();
    }

    #[inline(always)]
    fn refresh_scheduler(&mut self) {
        let next = if matches!(
            self.power_mode,
            crate::periph::LowPowerMode::Stop | crate::periph::LowPowerMode::Standby
        ) {
            self.periph.next_low_power_deadline(self.total_cycles)
        } else {
            self.periph.next_deadline(self.total_cycles)
        };
        self.scheduler.reset_to(next);
    }

    pub(crate) fn write_loaded_region(
        &mut self,
        base: u32,
        data: &[u8],
    ) -> Result<(), FirmwareError> {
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
        if !self.itcm.is_empty() && end <= self.itcm.len() as u32 {
            let off = (base - ITCM_BASE) as usize;
            self.itcm[off..off + data.len()].copy_from_slice(data);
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
        if !self.axi_sram.is_empty()
            && base >= AXI_SRAM_BASE
            && end <= AXI_SRAM_BASE.saturating_add(self.axi_sram.len() as u32)
        {
            let off = (base - AXI_SRAM_BASE) as usize;
            self.axi_sram[off..off + data.len()].copy_from_slice(data);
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
                let prev_bypass = self.bypass_mpu;
                self.bypass_mpu = true;
                let msp = self.bus_read32(base) & !0x03;
                let pc = self.bus_read32(base.wrapping_add(4)) & !1;
                self.bypass_mpu = prev_bypass;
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
                    let prev_bypass = self.bypass_mpu;
                    self.bypass_mpu = true;
                    let msp = self.bus_read32(fbase) & !0x03;
                    let reset_pc = self.bus_read32(fbase.wrapping_add(4)) & !1;
                    self.bypass_mpu = prev_bypass;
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
        if self.power_mode == crate::periph::LowPowerMode::Standby {
            self.total_cycles += 1;
            if self.scheduler.is_due(self.total_cycles) {
                self.periph.sync_low_power(self.total_cycles);
                if self.periph.iwdg.take_reset_requested() {
                    self.reset();
                    return 1;
                }
                if self.periph.nvic.is_pending(self.periph.rtc.irq_num)
                    || self.periph.nvic.is_pending(self.periph.rtc.wkup_irq_num())
                {
                    self.wake_from_standby();
                    return 1;
                }
                self.refresh_scheduler();
            }
            return 1;
        }
        if self.power_mode == crate::periph::LowPowerMode::Stop {
            self.total_cycles += 1;
            if self.scheduler.is_due(self.total_cycles) {
                self.periph.sync_low_power(self.total_cycles);
                if self.periph.iwdg.take_reset_requested() {
                    self.reset();
                    return 1;
                }
                self.refresh_scheduler();
            }
            if self.periph.has_stop_wakeup() {
                self.wake_from_stop();
                let _ = check_and_enter_exception(self);
            }
            return 1;
        }
        let cycles = if self.sleeping { 1 } else { step_thumb(self) };
        self.total_cycles += cycles as u64;
        if self.scheduler.is_due(self.total_cycles) {
            self.service_accurate_dma(self.total_cycles);
            self.periph.sync_all_with_events(
                self.total_cycles,
                &mut self.events,
                self.frame_start_cycle,
            );
            if self.periph.eth.take_rx_poll_pending() {
                self.process_eth_rx_ring();
            }
            if self.periph.iwdg.take_reset_requested() || self.periph.wwdg.take_reset_requested() {
                self.reset();
                return cycles;
            }
            let dma_reqs = self.periph.take_dma_requests();
            for req in dma_reqs {
                self.trigger_dma_request(req);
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
                let deep = matches!(
                    self.power_mode,
                    crate::periph::LowPowerMode::Stop | crate::periph::LowPowerMode::Standby
                );
                if deep {
                    self.periph.sync_low_power(self.total_cycles);
                    self.refresh_scheduler();
                    if self.power_mode == crate::periph::LowPowerMode::Standby {
                        if self.periph.nvic.is_pending(self.periph.rtc.irq_num)
                            || self.periph.nvic.is_pending(self.periph.rtc.wkup_irq_num())
                        {
                            self.wake_from_standby();
                            continue;
                        }
                    } else if self.periph.has_stop_wakeup() {
                        self.wake_from_stop();
                        let _ = check_and_enter_exception(self);
                        continue;
                    }
                    let next_wake = self.scheduler.wfi_skip_target(self.total_cycles, target);
                    if next_wake > self.total_cycles {
                        self.total_cycles = next_wake;
                        self.periph.sync_low_power(self.total_cycles);
                        if self.periph.iwdg.take_reset_requested() {
                            self.reset();
                            continue;
                        }
                        if self.power_mode == crate::periph::LowPowerMode::Standby {
                            if self.periph.nvic.is_pending(self.periph.rtc.irq_num)
                                || self.periph.nvic.is_pending(self.periph.rtc.wkup_irq_num())
                            {
                                self.wake_from_standby();
                            }
                        } else if self.periph.has_stop_wakeup() {
                            self.wake_from_stop();
                            let _ = check_and_enter_exception(self);
                        }
                        self.refresh_scheduler();
                        continue;
                    } else {
                        self.total_cycles = target;
                        break;
                    }
                }
                self.service_accurate_dma(self.total_cycles);
                self.periph.sync_all_with_events(
                    self.total_cycles,
                    &mut self.events,
                    self.frame_start_cycle,
                );
                self.refresh_scheduler();
                if check_and_enter_exception(self) {
                    continue;
                }
                let next_wake = self.scheduler.wfi_skip_target(self.total_cycles, target);
                if next_wake > self.total_cycles {
                    self.total_cycles = next_wake;
                    self.service_accurate_dma(self.total_cycles);
                    self.periph.sync_all_with_events(
                        self.total_cycles,
                        &mut self.events,
                        self.frame_start_cycle,
                    );
                    if self.periph.eth.take_rx_poll_pending() {
                        self.process_eth_rx_ring();
                    }
                    if self.periph.iwdg.take_reset_requested()
                        || self.periph.wwdg.take_reset_requested()
                    {
                        self.reset();
                        continue;
                    }
                    let dma_reqs = self.periph.take_dma_requests();
                    for req in dma_reqs {
                        self.trigger_dma_request(req);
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

            if let Some(code) = self.semihost.exit_code {
                return RunStatus::SemihostExit(code);
            }
            if self.watchpoints.has_hit() {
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
            if let Some(code) = self.semihost.exit_code {
                return RunStatus::SemihostExit(code);
            }
            if self.watchpoints.has_hit() {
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
            if self.watchpoints.has_hit() {
                let pc = self.regs.pc();
                self.events
                    .push(self.cycle_offset(), EventKind::BreakpointHit, 0, 0, pc);
                return RunStatus::BreakpointHit(pc);
            }
            if let Some(addr) = self.faulted {
                return RunStatus::Fault(addr);
            }
            if let Some(code) = self.semihost.exit_code {
                return RunStatus::SemihostExit(code);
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
        self.watchpoints.set(addr, len, kind, enabled)
    }

    fn take_watchpoint_hit(&mut self) -> Option<WatchpointHit> {
        self.watchpoints.take_hit()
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
            let old_pa0 = if bank == 0 && bit == 0 {
                self.periph
                    .gpio
                    .first()
                    .map(|g| (g.compute_pins() & 1) != 0)
                    .unwrap_or(false)
            } else {
                false
            };
            self.periph
                .set_pin_input(bank, bit, level, &mut self.events, off);
            if self.power_mode == crate::periph::LowPowerMode::Standby
                && bank == 0
                && bit == 0
                && !old_pa0
                && matches!(level, PinLevel::High)
                && self.periph.pwr.ewup_enabled()
            {
                self.wake_from_standby();
                return;
            }
            if self.power_mode == crate::periph::LowPowerMode::Stop && self.periph.has_stop_wakeup()
            {
                self.wake_from_stop();
            }
        }
    }

    fn set_pin_input(&mut self, pin_id: u16, level: PinLevel) {
        let bank = (pin_id / 16) as usize;
        let bit = (pin_id % 16) as u8;
        let off = self.cycle_offset();
        let old_high = if bank == 0 && bit == 0 {
            self.periph
                .gpio
                .first()
                .map(|g| (g.compute_pins() & 1) != 0)
                .unwrap_or(false)
        } else {
            false
        };
        self.periph
            .set_pin_input(bank, bit, level, &mut self.events, off);
        if self.power_mode == crate::periph::LowPowerMode::Standby && bank == 0 && bit == 0 {
            let new_high = self
                .periph
                .gpio
                .first()
                .map(|g| (g.compute_pins() & 1) != 0)
                .unwrap_or(false);
            if !old_high && new_high && self.periph.pwr.ewup_enabled() {
                self.wake_from_standby();
                return;
            }
        }
        if self.power_mode == crate::periph::LowPowerMode::Stop && self.periph.has_stop_wakeup() {
            self.wake_from_stop();
        }
    }

    fn uart_inject_rx(&mut self, byte: u8) -> bool {
        self.usart_inject_rx(0, byte)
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
                32..=63 if self.periph.scb.variant.has_fpu() => {
                    self.regs.s[(addr - 32) as usize] = value;
                }
                64 if self.periph.scb.variant.has_fpu() => {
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
        let mut frames = vec![dbg.make_call_frame(self.regs.pc(), sp)];
        if cap <= 1 {
            return frames;
        }

        let lr_raw = self.regs.reg(14);
        if lr_raw != 0 && lr_raw < 0xFFFF_FFF0 {
            let lr_pc = lr_raw & !1;
            let probe = lr_pc.saturating_sub(2);
            if !dbg.has_funcs() || dbg.has_func_containing(probe) {
                frames.push(dbg.make_call_frame(probe, sp));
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
                        frames.push(dbg.make_call_frame(probe, scan.saturating_add(4)));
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

        dbg.eval_locals_32(&frame.func, frame.sp, 'r', read_sram_le, |r| {
            if frame_idx == 0 && (r as usize) < 16 {
                Some(self.regs.reg(r as usize))
            } else {
                None
            }
        })
    }

    fn pack_frame(&mut self, last_status: u8) -> Vec<u8> {
        self.periph.sync_all_with_events(
            self.total_cycles,
            &mut self.events,
            self.frame_start_cycle,
        );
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
        if self.periph.scb.variant.has_fpu() {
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

    fn set_bus_devices(&mut self, spec: &str) {
        self.periph.i2c1.bus.replace_plugins_from_spec(spec);
    }

    fn set_bus_device_param(&mut self, _index: usize, key: &str, value: f64) {
        self.periph.i2c1.bus.set_device_param(key, value);
    }

    fn bus_device_state(&mut self, _index: usize) -> String {
        self.periph.i2c1.bus.state_summary()
    }

    fn attach_i2c_slave(
        &mut self,
        slave: Box<dyn pulse_core::i2c_bus::I2cSlave>,
    ) -> Result<usize, String> {
        Ok(self.periph.i2c1.bus.attach_slave(slave))
    }

    fn attach_spi_slave(
        &mut self,
        slave: Box<dyn pulse_core::ext_bus::SpiSlave>,
    ) -> Result<usize, String> {
        let idx = self.periph.spi_plugins.len();
        self.periph.spi_plugins.push(slave);
        Ok(idx)
    }

    fn attach_uart_device(
        &mut self,
        dev: Box<dyn pulse_core::ext_bus::UartDevice>,
    ) -> Result<usize, String> {
        let idx = self.periph.uart_plugins.len();
        self.periph.uart_plugins.push(dev);
        Ok(idx)
    }

    fn attach_can_node(
        &mut self,
        node: Box<dyn pulse_core::ext_bus::CanNode>,
    ) -> Result<usize, String> {
        let idx = self.periph.can_plugins.len();
        self.periph.can_plugins.push(node);
        Ok(idx)
    }

    fn attach_pin_device32(
        &mut self,
        dev: Box<dyn pulse_core::ext_bus::PinDevice32>,
    ) -> Result<usize, String> {
        let idx = self.periph.pin32_plugins.len();
        self.periph.pin32_plugins.push(dev);
        Ok(idx)
    }

    fn attach_eth_backend(
        &mut self,
        backend: Box<dyn pulse_core::ext_bus::EthBackend>,
    ) -> Result<(), String> {
        ArmCmMcu::attach_eth_backend(self, backend);
        Ok(())
    }

    fn attach_block_storage(
        &mut self,
        storage: Box<dyn pulse_core::ext_bus::BlockStorageBackend>,
    ) -> Result<(), String> {
        ArmCmMcu::attach_block_storage(self, storage);
        Ok(())
    }

    fn attach_usb_host(
        &mut self,
        host: Box<dyn pulse_core::ext_bus::UsbHostBackend>,
    ) -> Result<(), String> {
        ArmCmMcu::attach_usb_host(self, host);
        Ok(())
    }

    fn attach_camera_source(
        &mut self,
        camera: Box<dyn pulse_core::ext_bus::CameraSource>,
    ) -> Result<(), String> {
        ArmCmMcu::attach_camera_source(self, camera);
        Ok(())
    }

    fn set_cycle_accurate_timing(&mut self, enabled: bool) {
        ArmCmMcu::set_cycle_accurate_timing(self, enabled);
    }

    fn cycle_accurate_timing(&self) -> bool {
        self.periph.cycle_accurate_timing
    }

    fn detach_eth_backend(&mut self) {
        self.periph.eth_backend = None;
        self.refresh_scheduler();
    }

    fn detach_block_storage(&mut self) {
        self.periph.sdio.detach_backend();
    }

    fn detach_usb_host(&mut self) {
        self.periph.usb_host_backend = None;
        self.refresh_scheduler();
    }

    fn detach_camera_source(&mut self) {
        self.periph.dcmi.detach_camera();
    }

    fn export_sd_image(&self) -> Option<Vec<u8>> {
        Some(self.periph.sdio.export_image_bytes())
    }

    fn usb_host_write(&mut self, data: &[u8]) {
        if let Some(u) = self.periph.usb_host_backend.as_mut() {
            u.host_write(data);
        }
    }

    fn usb_host_take_rx(&mut self) -> Vec<u8> {
        self.periph
            .usb_host_backend
            .as_mut()
            .map(|u| u.take_host_rx())
            .unwrap_or_default()
    }

    fn dcmi_trigger_capture(&mut self) -> bool {
        self.periph.dcmi.capture_from_camera(&mut self.periph.nvic)
    }

    fn dcmi_preview_frame(&self) -> Vec<u8> {
        self.periph.dcmi.preview_rgba_frame()
    }

    fn clear_plugins(&mut self) {
        self.periph.i2c1.bus.clear_plugins();
        self.periph.spi_plugins.clear();
        self.periph.uart_plugins.clear();
        self.periph.can_plugins.clear();
        self.periph.pin32_plugins.clear();
        self.periph.eth_backend = None;
        self.periph.sdio.detach_backend();
        self.periph.usb_host_backend = None;
        self.periph.dcmi.detach_camera();
    }

    fn loaded_plugins(&self) -> Vec<pulse_core::plugin::PluginSlotSummary> {
        let mut out: Vec<_> = self
            .periph
            .i2c1
            .bus
            .plugin_summaries()
            .into_iter()
            .map(|(name, addr)| pulse_core::plugin::PluginSlotSummary {
                id: name,
                kind: "i2c".into(),
                transport: "runtime".into(),
                detail: format!("addr=0x{addr:02X}"),
            })
            .collect();
        for s in &self.periph.spi_plugins {
            out.push(pulse_core::plugin::PluginSlotSummary {
                id: s.name().to_string(),
                kind: "spi".into(),
                transport: "runtime".into(),
                detail: format!("ch={}", s.channel()),
            });
        }
        for u in &self.periph.uart_plugins {
            out.push(pulse_core::plugin::PluginSlotSummary {
                id: u.name().to_string(),
                kind: "uart".into(),
                transport: "runtime".into(),
                detail: format!("ch={}", u.channel()),
            });
        }
        for c in &self.periph.can_plugins {
            out.push(pulse_core::plugin::PluginSlotSummary {
                id: c.name().to_string(),
                kind: "can".into(),
                transport: "runtime".into(),
                detail: c.state_summary(),
            });
        }
        for p in &self.periph.pin32_plugins {
            out.push(pulse_core::plugin::PluginSlotSummary {
                id: p.name().to_string(),
                kind: "pin32".into(),
                transport: "runtime".into(),
                detail: p.state_summary(),
            });
        }
        if let Some(b) = &self.periph.eth_backend {
            out.push(pulse_core::plugin::PluginSlotSummary {
                id: b.name().to_string(),
                kind: "eth".into(),
                transport: "runtime".into(),
                detail: b.state_summary(),
            });
        }
        if let Some(name) = self.periph.sdio.backend_name() {
            out.push(pulse_core::plugin::PluginSlotSummary {
                id: name.to_string(),
                kind: "sdio".into(),
                transport: "runtime".into(),
                detail: self.periph.sdio.backend_summary(),
            });
        }
        if let Some(u) = &self.periph.usb_host_backend {
            out.push(pulse_core::plugin::PluginSlotSummary {
                id: u.name().to_string(),
                kind: "usb".into(),
                transport: "runtime".into(),
                detail: u.state_summary(),
            });
        }
        if let Some(name) = self.periph.dcmi.camera_name() {
            out.push(pulse_core::plugin::PluginSlotSummary {
                id: name.to_string(),
                kind: "dcmi".into(),
                transport: "runtime".into(),
                detail: self.periph.dcmi.camera_summary(),
            });
        }
        out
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

    fn set_semihosting(&mut self, enabled: bool) {
        self.semihost.enabled = enabled;
        if enabled {
            self.semihost.clock_start_cycles = self.total_cycles;
        }
    }

    fn take_semihost_output(&mut self) -> Vec<u8> {
        self.semihost.take_output()
    }

    fn semihost_exit_code(&self) -> Option<i32> {
        self.semihost.exit_code
    }
}
