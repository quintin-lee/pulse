use std::collections::BTreeSet;

use pulse_core::arch::{McuArch, McuProfile, PinLevel};
use pulse_core::debug_map::{DebugMap, SourceStepMode};
use pulse_core::events::{EventKind, EventV2, MAX_FRAME_EVENTS_V2};
use pulse_core::firmware::{FirmwareError, FirmwareImage};
use pulse_core::machine::{
    CallFrame, LocalVarValue, McuCore, RunStatus, WatchpointHit, WatchpointKind, WatchpointTable,
};
use pulse_core::semihost::SemihostState;
use pulse_core::wire::{TlvType, WireV2Builder};
use pulse_debug::elf::ElfImage;

use crate::disasm::disassemble_rv32_tsv;
use crate::exec::{step_instruction, trigger_irq_if_enabled};
use crate::periph::{Esp32C3Peripherals, ESP32C3_PIN_COUNT};
use crate::profiles::PROFILE_ESP32_C3;
use crate::regs::Rv32Regs;

const FLASH_BASE_IROM: u32 = 0x4200_0000;
const FLASH_BASE_DROM: u32 = 0x3C00_0000;
const FLASH_SIZE: usize = 1024 * 1024;
const SRAM_BASE_DRAM: u32 = 0x3FC8_0000;
const SRAM_BASE_IRAM: u32 = 0x4038_0000;
const SRAM_SIZE: usize = 400 * 1024;
const INITIAL_SP: u32 = SRAM_BASE_DRAM + SRAM_SIZE as u32 - 16;

pub struct Esp32C3Mcu {
    pub profile: &'static McuProfile,
    pub flash: Vec<u8>,
    pub sram: Vec<u8>,
    pub regs: Rv32Regs,
    pub periph: Esp32C3Peripherals,
    pub breakpoints: BTreeSet<u32>,
    pub watchpoints: WatchpointTable,
    pub total_cycles: u64,
    pub frame_start_cycles: u64,
    pub clock_hz: u32,
    pub halted: bool,
    pub faulted: Option<u32>,
    pub bkpt_hit_pending: bool,
    pub semihost: SemihostState,
    pub entry_pc: u32,
}

impl Default for Esp32C3Mcu {
    fn default() -> Self {
        Self::new()
    }
}

impl Esp32C3Mcu {
    pub fn new() -> Self {
        Self::with_profile(&PROFILE_ESP32_C3)
    }

    pub fn with_profile(profile: &'static McuProfile) -> Self {
        let mut regs = Rv32Regs::new();
        regs.pc = profile.flash_base;
        regs.set_reg(2, INITIAL_SP);
        Self {
            profile,
            flash: vec![0xFF; FLASH_SIZE],
            sram: vec![0; SRAM_SIZE],
            regs,
            periph: Esp32C3Peripherals::new(),
            breakpoints: BTreeSet::new(),
            watchpoints: WatchpointTable::new(),
            total_cycles: 0,
            frame_start_cycles: 0,
            clock_hz: profile.default_clock_hz,
            halted: false,
            faulted: None,
            bkpt_hit_pending: false,
            semihost: SemihostState::new(),
            entry_pc: profile.flash_base,
        }
    }

    /// 无 watchpoint 副作用的指令取指（16-bit 小端）
    #[inline]
    pub fn fetch_u16(&self, addr: u32) -> u16 {
        if let Some(off) = flash_offset(addr) {
            if off + 1 < self.flash.len() {
                return u16::from_le_bytes([self.flash[off], self.flash[off + 1]]);
            }
        }
        if let Some(off) = sram_offset(addr) {
            if off + 1 < self.sram.len() {
                return u16::from_le_bytes([self.sram[off], self.sram[off + 1]]);
            }
        }
        0
    }

    /// 无 watchpoint 副作用的指令取指（32-bit 小端）
    #[inline]
    pub fn fetch_u32(&self, addr: u32) -> u32 {
        let lo = self.fetch_u16(addr) as u32;
        let hi = self.fetch_u16(addr.wrapping_add(2)) as u32;
        lo | (hi << 16)
    }

    /// 无 watchpoint / MMIO 副作用的字节读取（供 semihosting 等调试通道使用）
    pub fn peek_bytes(&self, addr: u32, len: u32) -> Vec<u8> {
        let n = (len as usize).min(65536);
        let mut out = Vec::with_capacity(n);
        for i in 0..n {
            let a = addr.wrapping_add(i as u32);
            let byte = if let Some(off) = flash_offset(a) {
                self.flash[off]
            } else if let Some(off) = sram_offset(a) {
                self.sram[off]
            } else if a >= 0x6000_0000 {
                ((self.periph.peek32(a & !3) >> ((a & 3) * 8)) & 0xFF) as u8
            } else {
                0
            };
            out.push(byte);
        }
        out
    }

    #[inline(always)]
    fn push_debug_event(&mut self, kind: EventKind, value: u32) {
        let off = self.total_cycles.saturating_sub(self.frame_start_cycles) as u32;
        self.periph.events.push(EventV2 {
            cycle_offset: off,
            kind,
            channel: 0,
            pin_or_sub: 0,
            value,
        });
    }

    #[inline]
    pub fn bus_read8(&mut self, addr: u32) -> u8 {
        self.watchpoints.check(addr, 1, false);
        if let Some(off) = flash_offset(addr) {
            return self.flash.get(off).copied().unwrap_or(0xFF);
        }
        if let Some(off) = sram_offset(addr) {
            return self.sram.get(off).copied().unwrap_or(0);
        }
        if (0x6000_0000..0x6010_0000).contains(&addr) {
            let word = self.periph.read32(addr & !3, self.total_cycles);
            return (word >> ((addr & 3) * 8)) as u8;
        }
        0
    }

    #[inline]
    pub fn bus_read16(&mut self, addr: u32) -> u16 {
        self.watchpoints.check(addr, 2, false);
        if let Some(off) = flash_offset(addr) {
            if off + 1 < self.flash.len() {
                return u16::from_le_bytes([self.flash[off], self.flash[off + 1]]);
            }
        }
        if let Some(off) = sram_offset(addr) {
            if off + 1 < self.sram.len() {
                return u16::from_le_bytes([self.sram[off], self.sram[off + 1]]);
            }
        }
        let b0 = self.bus_read8(addr) as u16;
        let b1 = self.bus_read8(addr.wrapping_add(1)) as u16;
        b0 | (b1 << 8)
    }

    #[inline]
    pub fn bus_read32(&mut self, addr: u32) -> u32 {
        self.watchpoints.check(addr, 4, false);
        if let Some(off) = flash_offset(addr) {
            if off + 3 < self.flash.len() {
                return u32::from_le_bytes([
                    self.flash[off],
                    self.flash[off + 1],
                    self.flash[off + 2],
                    self.flash[off + 3],
                ]);
            }
        }
        if let Some(off) = sram_offset(addr) {
            if off + 3 < self.sram.len() {
                return u32::from_le_bytes([
                    self.sram[off],
                    self.sram[off + 1],
                    self.sram[off + 2],
                    self.sram[off + 3],
                ]);
            }
        }
        if (0x6000_0000..0x6010_0000).contains(&addr) {
            return self.periph.read32(addr & !3, self.total_cycles);
        }
        let b0 = self.bus_read8(addr) as u32;
        let b1 = self.bus_read8(addr.wrapping_add(1)) as u32;
        let b2 = self.bus_read8(addr.wrapping_add(2)) as u32;
        let b3 = self.bus_read8(addr.wrapping_add(3)) as u32;
        b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)
    }

    #[inline]
    pub fn bus_write8(&mut self, addr: u32, val: u8) {
        self.watchpoints.check(addr, 1, true);
        if let Some(off) = sram_offset(addr) {
            if let Some(slot) = self.sram.get_mut(off) {
                *slot = val;
            }
            return;
        }
        if (0x6000_0000..0x6010_0000).contains(&addr) {
            let aligned = addr & !3;
            let shift = (addr & 3) * 8;
            let old = self.periph.read32(aligned, self.total_cycles);
            let next = (old & !(0xFF << shift)) | ((val as u32) << shift);
            self.periph
                .write32(aligned, next, self.total_cycles, self.frame_start_cycles);
        }
    }

    #[inline]
    pub fn bus_write16(&mut self, addr: u32, val: u16) {
        self.watchpoints.check(addr, 2, true);
        if let Some(off) = sram_offset(addr) {
            if off + 1 < self.sram.len() {
                let bytes = val.to_le_bytes();
                self.sram[off] = bytes[0];
                self.sram[off + 1] = bytes[1];
            }
            return;
        }
        self.bus_write8(addr, val as u8);
        self.bus_write8(addr.wrapping_add(1), (val >> 8) as u8);
    }

    #[inline]
    pub fn bus_write32(&mut self, addr: u32, val: u32) {
        self.watchpoints.check(addr, 4, true);
        if let Some(off) = sram_offset(addr) {
            if off + 3 < self.sram.len() {
                let bytes = val.to_le_bytes();
                self.sram[off..off + 4].copy_from_slice(&bytes);
            }
            return;
        }
        if (0x6000_0000..0x6010_0000).contains(&addr) {
            self.periph
                .write32(addr & !3, val, self.total_cycles, self.frame_start_cycles);
            if let Some(desc_addr) = self.periph.take_gdma_tx_pending() {
                self.execute_gdma_tx(desc_addr);
            }
        }
    }

    /// 遍历 ESP32-C3 GDMA 3-word `lldesc_t` 描述符链表并将缓冲数据推送至 GPSPI2
    fn execute_gdma_tx(&mut self, mut desc_addr: u32) {
        let mut payload = Vec::new();
        for _ in 0..64 {
            if desc_addr == 0 {
                break;
            }
            let w0 = self.bus_read32(desc_addr);
            let buf_addr = self.bus_read32(desc_addr.wrapping_add(4));
            let next_addr = self.bus_read32(desc_addr.wrapping_add(8));
            let len = (((w0 >> 12) & 0x0FFF) as usize).min(4096);
            for i in 0..len {
                payload.push(self.bus_read8(buf_addr.wrapping_add(i as u32)));
            }
            let eof = (w0 & (1 << 30)) != 0;
            if eof || next_addr == 0 {
                break;
            }
            desc_addr = next_addr;
        }
        if !payload.is_empty() {
            let cyc_off = self.total_cycles.saturating_sub(self.frame_start_cycles) as u32;
            self.periph.push_spi2_dma_bytes(&payload, cyc_off);
        }
    }

    pub fn wfi_skip_cycles(&mut self, frame_end: u64) {
        let target = self
            .periph
            .scheduler
            .wfi_skip_target(self.total_cycles, frame_end);
        self.total_cycles = target;
    }

    fn write_segment_at(&mut self, addr: u32, data: &[u8]) -> usize {
        let mut written = 0;
        if let Some(off) = flash_offset(addr) {
            let max = self.flash.len().saturating_sub(off);
            let n = data.len().min(max);
            self.flash[off..off + n].copy_from_slice(&data[..n]);
            written += n;
        } else if let Some(off) = sram_offset(addr) {
            let max = self.sram.len().saturating_sub(off);
            let n = data.len().min(max);
            self.sram[off..off + n].copy_from_slice(&data[..n]);
            written += n;
        }
        written
    }

    fn load_esp_image(&mut self, raw: &[u8]) -> Result<usize, FirmwareError> {
        let base_off = if raw.first().copied() == Some(0xE9) {
            0
        } else if raw.get(0x10000).copied() == Some(0xE9) {
            0x10000
        } else {
            return Err(FirmwareError::InvalidFormat(
                "未找到 ESP32-C3 0xE9 镜像头".to_string(),
            ));
        };
        let img = &raw[base_off..];
        if img.len() < 24 {
            return Err(FirmwareError::InvalidFormat("ESP 镜像头过短".to_string()));
        }
        let seg_count = img[1] as usize;
        let entry = u32::from_le_bytes([img[4], img[5], img[6], img[7]]);
        let mut cursor = 24usize;
        let mut total = 0usize;
        for _ in 0..seg_count {
            if cursor + 8 > img.len() {
                break;
            }
            let load_addr = u32::from_le_bytes([
                img[cursor],
                img[cursor + 1],
                img[cursor + 2],
                img[cursor + 3],
            ]);
            let seg_len = u32::from_le_bytes([
                img[cursor + 4],
                img[cursor + 5],
                img[cursor + 6],
                img[cursor + 7],
            ]) as usize;
            cursor += 8;
            let end = cursor.saturating_add(seg_len).min(img.len());
            total += self.write_segment_at(load_addr, &img[cursor..end]);
            cursor = end;
        }
        self.entry_pc = entry;
        self.reset();
        Ok(total)
    }
}

#[inline]
fn flash_offset(addr: u32) -> Option<usize> {
    if (FLASH_BASE_IROM..FLASH_BASE_IROM + FLASH_SIZE as u32).contains(&addr) {
        Some((addr - FLASH_BASE_IROM) as usize)
    } else if (FLASH_BASE_DROM..FLASH_BASE_DROM + FLASH_SIZE as u32).contains(&addr) {
        Some((addr - FLASH_BASE_DROM) as usize)
    } else {
        None
    }
}

#[inline]
fn sram_offset(addr: u32) -> Option<usize> {
    if (SRAM_BASE_DRAM..SRAM_BASE_DRAM + SRAM_SIZE as u32).contains(&addr) {
        Some((addr - SRAM_BASE_DRAM) as usize)
    } else if (SRAM_BASE_IRAM..SRAM_BASE_IRAM + SRAM_SIZE as u32).contains(&addr) {
        Some((addr - SRAM_BASE_IRAM) as usize)
    } else {
        None
    }
}

impl McuCore for Esp32C3Mcu {
    fn profile(&self) -> &'static McuProfile {
        self.profile
    }

    fn reset(&mut self) {
        self.regs = Rv32Regs::new();
        self.regs.pc = self.entry_pc;
        self.regs.set_reg(2, INITIAL_SP);
        let mut preserved_i2c_bus = std::mem::take(&mut self.periph.i2c0_bus);
        preserved_i2c_bus.reset_protocol();
        let mut preserved_tft = self.periph.tft.take();
        if let Some(tft) = &mut preserved_tft {
            tft.display.reset();
        }
        let mut preserved_spi = std::mem::take(&mut self.periph.spi_plugins);
        for s in &mut preserved_spi {
            s.reset_protocol();
        }
        let mut preserved_uart = std::mem::take(&mut self.periph.uart_plugins);
        for u in &mut preserved_uart {
            u.reset_protocol();
        }
        let preserved_gpio_ext_in = self.periph.gpio_ext_in;
        let preserved_analog_mv = self.periph.analog_mv;
        self.periph = Esp32C3Peripherals::new();
        self.periph.i2c0_bus = preserved_i2c_bus;
        self.periph.tft = preserved_tft;
        self.periph.spi_plugins = preserved_spi;
        self.periph.uart_plugins = preserved_uart;
        self.periph.gpio_ext_in = preserved_gpio_ext_in;
        self.periph.analog_mv = preserved_analog_mv;
        self.total_cycles = 0;
        self.frame_start_cycles = 0;
        self.halted = false;
        self.faulted = None;
        self.bkpt_hit_pending = false;
        self.semihost.reset_run_state();
        self.watchpoints.clear_hit();
    }

    fn load_firmware(&mut self, image: FirmwareImage<'_>) -> Result<usize, FirmwareError> {
        self.flash.fill(0xFF);
        self.sram.fill(0);
        match image {
            FirmwareImage::Elf(bytes) => {
                let img = ElfImage::parse(bytes)?;
                img.machine.validate_for(McuArch::Riscv32)?;
                let mut total = 0usize;
                for seg in &img.segments {
                    let target =
                        if flash_offset(seg.paddr).is_some() || sram_offset(seg.paddr).is_some() {
                            seg.paddr
                        } else {
                            seg.vaddr
                        };
                    total += self.write_segment_at(target, seg.data);
                }
                self.entry_pc = img.entry;
                self.reset();
                Ok(total)
            }
            FirmwareImage::RawBin { data, base_addr } => {
                let target =
                    if flash_offset(base_addr).is_some() || sram_offset(base_addr).is_some() {
                        base_addr
                    } else {
                        self.profile.flash_base
                    };
                let n = self.write_segment_at(target, data);
                self.entry_pc = target;
                self.reset();
                Ok(n)
            }
            FirmwareImage::EspFlashImage(data) => self.load_esp_image(data),
            FirmwareImage::IntelHex(_) => Err(FirmwareError::InvalidFormat(
                "ESP32-C3 不支持 Intel HEX，请使用 ELF / BIN / 0xE9 镜像".to_string(),
            )),
        }
    }

    fn pc(&self) -> u32 {
        self.regs.pc
    }

    fn total_cycles(&self) -> u64 {
        self.total_cycles
    }

    fn begin_step_frame(&mut self) {
        self.periph.clear_events();
        self.frame_start_cycles = self.total_cycles;
    }

    fn step(&mut self) -> u8 {
        if self.halted || self.faulted.is_some() {
            return 1;
        }
        trigger_irq_if_enabled(self);
        let c = step_instruction(self, self.total_cycles.saturating_add(1)) as u64;
        self.total_cycles = self.total_cycles.saturating_add(c);
        self.periph
            .sync_to_cycle(self.total_cycles, self.frame_start_cycles);
        c.min(u8::MAX as u64) as u8
    }

    fn run_cycles(&mut self, budget: u64) -> RunStatus {
        self.periph.clear_events();
        self.frame_start_cycles = self.total_cycles;
        let end = self.total_cycles.saturating_add(budget);
        while self.total_cycles < end {
            if self.halted {
                return RunStatus::Halted;
            }
            if let Some(pc) = self.faulted {
                self.push_debug_event(EventKind::Fault, pc);
                return RunStatus::Fault(pc);
            }
            trigger_irq_if_enabled(self);
            let before = self.total_cycles;
            let c = step_instruction(self, end) as u64;
            if self.total_cycles == before {
                self.total_cycles = self.total_cycles.saturating_add(c);
            }
            self.periph
                .sync_to_cycle(self.total_cycles, self.frame_start_cycles);
            if let Some(code) = self.semihost.exit_code {
                return RunStatus::SemihostExit(code);
            }
            if self.watchpoints.has_hit() {
                let pc = self.regs.pc;
                self.push_debug_event(EventKind::BreakpointHit, pc);
                return RunStatus::BreakpointHit(pc);
            }
            if self.bkpt_hit_pending {
                self.bkpt_hit_pending = false;
                let pc = self.regs.pc;
                self.push_debug_event(EventKind::BreakpointHit, pc);
                return RunStatus::BreakpointHit(pc);
            }
            if let Some(pc) = self.faulted {
                self.push_debug_event(EventKind::Fault, pc);
                return RunStatus::Fault(pc);
            }
            if self.halted {
                let pc = self.regs.pc;
                self.push_debug_event(EventKind::BreakpointHit, pc);
                return RunStatus::BreakpointHit(pc);
            }
            if self.breakpoints.contains(&self.regs.pc) {
                let pc = self.regs.pc;
                self.push_debug_event(EventKind::BreakpointHit, pc);
                return RunStatus::BreakpointHit(pc);
            }
        }
        RunStatus::BudgetReached
    }

    fn step_source(&mut self, dbg: &DebugMap, mode: SourceStepMode, max_ins: usize) -> RunStatus {
        self.periph.clear_events();
        self.frame_start_cycles = self.total_cycles;
        if !dbg.has_line_info() {
            self.step();
            if let Some(code) = self.semihost.exit_code {
                return RunStatus::SemihostExit(code);
            }
            if let Some(pc) = self.faulted {
                self.push_debug_event(EventKind::Fault, pc);
                return RunStatus::Fault(pc);
            }
            if self.watchpoints.has_hit() || self.bkpt_hit_pending {
                self.bkpt_hit_pending = false;
                let pc = self.regs.pc;
                self.push_debug_event(EventKind::BreakpointHit, pc);
                return RunStatus::BreakpointHit(pc);
            }
            return if self.breakpoints.contains(&self.regs.pc) {
                let pc = self.regs.pc;
                self.push_debug_event(EventKind::BreakpointHit, pc);
                RunStatus::BreakpointHit(pc)
            } else {
                RunStatus::BudgetReached
            };
        }
        let start_loc = dbg.lookup_pc(self.regs.pc).cloned();
        let mut depth = 0i32;
        for i in 0..max_ins {
            if self.halted {
                return RunStatus::Halted;
            }
            if i > 0 && self.breakpoints.contains(&self.regs.pc) {
                let pc = self.regs.pc;
                self.push_debug_event(EventKind::BreakpointHit, pc);
                return RunStatus::BreakpointHit(pc);
            }
            let ins16 = self.fetch_u16(self.regs.pc);
            let is_call = if (ins16 & 3) != 3 {
                // C.JALR (1001 rs1 00000 10) or C.JAL (001 imm[11|4|9:8|10|6|7|3:1|5] 01)
                ((ins16 & 0xF07F) == 0x9002 && ((ins16 >> 7) & 0x1F) != 0)
                    || (ins16 & 0xE003) == 0x2001
            } else {
                let ins32 = self.fetch_u32(self.regs.pc);
                let op = ins32 & 0x7F;
                let rd = (ins32 >> 7) & 0x1F;
                (op == 0x6F || op == 0x67) && (rd == 1 || rd == 5)
            };
            let is_ret = ins16 == 0x8082 // C.JR ra
                || ((ins16 & 3) == 3 && self.fetch_u32(self.regs.pc) == 0x0000_8067); // JALR x0, ra, 0

            self.step();
            if let Some(code) = self.semihost.exit_code {
                return RunStatus::SemihostExit(code);
            }
            if self.watchpoints.has_hit() || self.bkpt_hit_pending {
                self.bkpt_hit_pending = false;
                let pc = self.regs.pc;
                self.push_debug_event(EventKind::BreakpointHit, pc);
                return RunStatus::BreakpointHit(pc);
            }
            if let Some(pc) = self.faulted {
                self.push_debug_event(EventKind::Fault, pc);
                return RunStatus::Fault(pc);
            }
            if is_call {
                depth += 1;
            } else if is_ret {
                depth -= 1;
                if mode == SourceStepMode::Out && depth < 0 {
                    break;
                }
            }
            if mode == SourceStepMode::Into || (mode == SourceStepMode::Over && depth <= 0) {
                let cur = dbg.lookup_pc(self.regs.pc);
                if cur.is_some() && cur != start_loc.as_ref() {
                    break;
                }
            }
        }
        RunStatus::BudgetReached
    }

    fn set_breakpoint(&mut self, addr: u32, enabled: bool) {
        if enabled {
            self.breakpoints.insert(addr);
        } else {
            self.breakpoints.remove(&addr);
        }
    }

    fn has_breakpoint(&self, addr: u32) -> bool {
        self.breakpoints.contains(&addr)
    }

    fn set_watchpoint(&mut self, addr: u32, len: u32, kind: WatchpointKind, enabled: bool) -> bool {
        self.watchpoints.set(addr, len, kind, enabled)
    }

    fn take_watchpoint_hit(&mut self) -> Option<WatchpointHit> {
        self.watchpoints.take_hit()
    }

    fn set_port_external_in(&mut self, port: u8, value: u8) {
        let base_pin = (port as u16) * 8;
        for bit in 0..8u16 {
            let pin_id = base_pin + bit;
            if (pin_id as usize) >= ESP32C3_PIN_COUNT {
                break;
            }
            let lvl = if ((value >> bit) & 1) != 0 {
                PinLevel::High
            } else {
                PinLevel::Low
            };
            self.periph.set_pin_input(pin_id, lvl);
        }
    }

    fn set_pin_input(&mut self, pin_id: u16, level: PinLevel) {
        self.periph.set_pin_input(pin_id, level);
    }

    fn uart_inject_rx(&mut self, byte: u8) -> bool {
        if self.periph.uart0_rx.len() >= 256 {
            return false;
        }
        self.periph.uart0_rx.push_back(byte);
        self.periph.uart0_int_raw |= 1;
        true
    }

    fn read_memory(&self, space: u8, addr: u32, len: u32) -> Vec<u8> {
        let n = (len as usize).min(65536);
        let mut out = Vec::with_capacity(n);
        if space == 0 {
            let base = if flash_offset(addr).is_some() {
                addr
            } else {
                self.profile.flash_base.saturating_add(addr)
            };
            if let Some(off) = flash_offset(base) {
                let end = off.saturating_add(n).min(self.flash.len());
                out.extend_from_slice(&self.flash[off..end]);
            }
        } else if space == 1 {
            let base = if sram_offset(addr).is_some() {
                addr
            } else {
                self.profile.ram_base.saturating_add(addr)
            };
            if let Some(off) = sram_offset(base) {
                let end = off.saturating_add(n).min(self.sram.len());
                out.extend_from_slice(&self.sram[off..end]);
            }
        } else if space == 2 {
            for i in 0..n {
                let a = addr.wrapping_add(i as u32);
                let byte = if let Some(off) = flash_offset(a) {
                    self.flash[off]
                } else if let Some(off) = sram_offset(a) {
                    self.sram[off]
                } else if a >= 0x6000_0000 {
                    ((self.periph.peek32(a & !3) >> ((a & 3) * 8)) & 0xFF) as u8
                } else {
                    0
                };
                out.push(byte);
            }
        }
        out
    }

    fn write_register_or_mem(&mut self, space: u8, addr: u32, value: u32) {
        match space {
            0 => self.regs.set_reg(addr as usize, value),
            1 => self.regs.write_csr(addr as u16, value),
            2 => {
                if let Some(off) = sram_offset(addr) {
                    if let Some(slot) = self.sram.get_mut(off) {
                        *slot = value as u8;
                    }
                } else if (0x6000_0000..0x6010_0000).contains(&addr) {
                    let aligned = addr & !3;
                    let shift = (addr & 3) * 8;
                    let old = self.periph.peek32(aligned);
                    let next = (old & !(0xFF << shift)) | (((value as u8) as u32) << shift);
                    self.periph
                        .write32(aligned, next, self.total_cycles, self.frame_start_cycles);
                }
            }
            3 => self.regs.pc = value & !1,
            _ => {}
        }
    }

    fn disassemble_tsv(&self, start_pc: u32, count: usize) -> String {
        let mut reader = |addr: u32| -> Option<u16> {
            if let Some(off) = flash_offset(addr) {
                if off + 1 < self.flash.len() {
                    return Some(u16::from_le_bytes([self.flash[off], self.flash[off + 1]]));
                }
            }
            if let Some(off) = sram_offset(addr) {
                if off + 1 < self.sram.len() {
                    return Some(u16::from_le_bytes([self.sram[off], self.sram[off + 1]]));
                }
            }
            None
        };
        disassemble_rv32_tsv(start_pc, count, &mut reader)
    }

    fn call_stack(&self, dbg: &DebugMap, max_depth: usize) -> Vec<CallFrame> {
        let cap = max_depth.clamp(1, 32);
        let sp = self.regs.reg(2);
        let mut frames = vec![dbg.make_call_frame(self.regs.pc, sp)];
        if cap <= 1 {
            return frames;
        }

        let ra = self.regs.reg(1) & !1;
        if ra != 0 {
            let probe = ra.saturating_sub(2);
            if !dbg.has_funcs() || dbg.has_func_containing(probe) {
                frames.push(dbg.make_call_frame(probe, sp));
            }
        }

        // 沿 RISC-V s0/fp (x8) 帧指针链回溯：[fp-4]=saved ra, [fp-8]=saved fp
        let mut fp = self.regs.reg(8);
        let read_sram_u32 = |addr: u32| -> Option<u32> {
            let off = sram_offset(addr)?;
            if off + 3 >= self.sram.len() {
                return None;
            }
            Some(u32::from_le_bytes([
                self.sram[off],
                self.sram[off + 1],
                self.sram[off + 2],
                self.sram[off + 3],
            ]))
        };
        while frames.len() < cap && (fp & 3) == 0 && fp >= SRAM_BASE_DRAM + 8 {
            let Some(saved_ra) = read_sram_u32(fp - 4) else {
                break;
            };
            let Some(saved_fp) = read_sram_u32(fp - 8) else {
                break;
            };
            let ret_pc = saved_ra & !1;
            if ret_pc == 0 {
                break;
            }
            let probe = ret_pc.saturating_sub(2);
            if (!dbg.has_funcs() || dbg.has_func_containing(probe))
                && frames.last().map(|f| f.pc) != Some(probe)
            {
                frames.push(dbg.make_call_frame(probe, fp));
            }
            if saved_fp <= fp {
                break;
            }
            fp = saved_fp;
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
            let off = sram_offset(addr)?;
            let n = size.clamp(1, 4) as usize;
            let mut val = 0u32;
            for i in 0..n {
                if off + i >= self.sram.len() {
                    break;
                }
                val |= (self.sram[off + i] as u32) << (i * 8);
            }
            Some(val)
        };
        let fp_base = if frame_idx == 0 {
            let fp = self.regs.reg(8);
            if sram_offset(fp).is_some() {
                fp
            } else {
                frame.sp
            }
        } else {
            frame.sp
        };

        dbg.eval_locals_32(&frame.func, fp_base, 'x', read_sram_le, |r| {
            if frame_idx == 0 && (r as usize) < 32 {
                Some(self.regs.reg(r as usize))
            } else {
                None
            }
        })
    }

    fn pack_frame(&mut self, last_status: u8) -> Vec<u8> {
        self.periph
            .sync_to_cycle(self.total_cycles, self.frame_start_cycles);
        let mut builder = WireV2Builder::new(
            self.profile.arch,
            self.regs.pc,
            self.total_cycles,
            last_status,
            self.periph.highest_pending_cpu_irq().unwrap_or(0),
            if self.periph.events_dropped > 0 { 1 } else { 0 },
        );
        builder.push_tlv(TlvType::CoreRegsRiscv32, &self.regs.encode_tlv_144());
        let levels = self.periph.gpio_levels_bytes();
        let dirs = self.periph.gpio_dirs_bytes();
        builder.push_gpio_snapshot(ESP32C3_PIN_COUNT as u16, &levels, &dirs);
        for &ev in self.periph.events.iter().take(MAX_FRAME_EVENTS_V2) {
            builder.push_event(ev);
        }
        builder.finish()
    }

    fn set_clock_hz(&mut self, hz: u32) {
        if hz > 0 {
            self.clock_hz = hz;
        }
    }

    fn set_bus_devices(&mut self, spec: &str) {
        self.periph.i2c0_bus.replace_plugins_from_spec(spec);
    }

    fn set_bus_device_param(&mut self, _index: usize, key: &str, value: f64) {
        self.periph.i2c0_bus.set_device_param(key, value);
    }

    fn bus_device_state(&mut self, _index: usize) -> String {
        self.periph.i2c0_bus.state_summary()
    }

    fn attach_i2c_slave(
        &mut self,
        slave: Box<dyn pulse_core::i2c_bus::I2cSlave>,
    ) -> Result<usize, String> {
        Ok(self.periph.i2c0_bus.attach_slave(slave))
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

    fn clear_plugins(&mut self) {
        self.periph.i2c0_bus.clear_plugins();
        self.periph.spi_plugins.clear();
        self.periph.uart_plugins.clear();
    }

    fn loaded_plugins(&self) -> Vec<pulse_core::plugin::PluginSlotSummary> {
        let mut out: Vec<_> = self
            .periph
            .i2c0_bus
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
