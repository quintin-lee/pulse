pub mod cpu;
pub mod disasm;
pub mod interrupt;
pub mod memory;
pub mod opcodes;
pub mod profiles;
pub mod timers;
pub mod uart;
pub mod wire;

pub use cpu::Mcu;
pub use profiles::{find_mcs51_profile, MCS51_PROFILES};
pub use pulse_core::{
    bus, debug_map, events, firmware, DebugMap, EventKind, FirmwareError, FirmwareImage, McuCore,
    McuProfile, PinLevel, RunStatus, SourceStepMode,
};

use crate::disasm::disasm_window_tsv_for_profile;
use pulse_core::debug_map::LocalVarLocation;
use pulse_core::machine::{CallFrame, LocalVarValue};

impl McuCore for Mcu {
    fn profile(&self) -> &'static McuProfile {
        self.profile
    }

    fn reset(&mut self) {
        Mcu::reset(self);
    }

    fn load_firmware(&mut self, image: FirmwareImage<'_>) -> Result<usize, FirmwareError> {
        match image {
            FirmwareImage::IntelHex(hex) => Ok(Mcu::load_hex(self, hex)?),
            FirmwareImage::RawBin { data, base_addr } => {
                let start = base_addr as usize;
                let Some(end) = start.checked_add(data.len()) else {
                    return Err(FirmwareError::AddressOverflow(base_addr));
                };
                if end > self.rom.len() {
                    return Err(FirmwareError::AddressOverflow(end as u32));
                }
                self.rom.fill(0);
                self.rom[start..end].copy_from_slice(data);
                self.reset();
                Ok(data.len())
            }
            FirmwareImage::Elf(_) => Err(FirmwareError::UnsupportedFormat("ELF")),
            FirmwareImage::EspFlashImage(_) => {
                Err(FirmwareError::UnsupportedFormat("EspFlashImage"))
            }
        }
    }

    fn pc(&self) -> u32 {
        self.pc as u32
    }

    fn total_cycles(&self) -> u64 {
        self.total_cycles
    }

    fn begin_step_frame(&mut self) {
        self.events.clear();
        self.frame_start_cycle = self.total_cycles;
    }

    fn step(&mut self) -> u8 {
        Mcu::step(self)
    }

    fn run_cycles(&mut self, budget: u64) -> RunStatus {
        Mcu::run_cycles(self, budget)
    }

    fn step_source(&mut self, dbg: &DebugMap, mode: SourceStepMode, max_ins: usize) -> RunStatus {
        Mcu::step_source(self, dbg, mode, max_ins)
    }

    fn set_breakpoint(&mut self, addr: u32, enabled: bool) {
        if addr <= u16::MAX as u32 {
            Mcu::set_breakpoint(self, addr as u16, enabled);
        }
    }

    fn has_breakpoint(&self, addr: u32) -> bool {
        addr <= u16::MAX as u32 && Mcu::has_breakpoint(self, addr as u16)
    }

    fn set_watchpoint(
        &mut self,
        addr: u32,
        len: u32,
        kind: pulse_core::machine::WatchpointKind,
        enabled: bool,
    ) -> bool {
        Mcu::set_watchpoint(self, addr, len, kind, enabled)
    }

    fn take_watchpoint_hit(&mut self) -> Option<pulse_core::machine::WatchpointHit> {
        Mcu::take_watchpoint_hit(self)
    }

    fn set_port_external_in(&mut self, port: u8, value: u8) {
        Mcu::set_port_external_in(self, port, value);
    }

    fn set_port_keypad_mask(&mut self, port: u8, mask: u16) {
        Mcu::set_port_keypad_mask(self, port, mask);
    }

    fn set_pin_input(&mut self, pin_id: u16, level: PinLevel) {
        Mcu::set_pin_input(self, pin_id, level);
    }

    fn uart_inject_rx(&mut self, byte: u8) -> bool {
        Mcu::uart_inject_rx(self, byte)
    }

    fn read_memory(&self, space: u8, addr: u32, len: u32) -> Vec<u8> {
        let addr = addr as usize;
        let len = len as usize;
        match space {
            0 if addr < self.rom.len() => {
                self.rom[addr..addr.saturating_add(len.min(self.rom.len() - addr))].to_vec()
            }
            1 if addr < self.xram.len() => {
                self.xram[addr..addr.saturating_add(len.min(self.xram.len() - addr))].to_vec()
            }
            _ => Vec::new(),
        }
    }

    fn write_register_or_mem(&mut self, space: u8, addr: u32, value: u32) {
        match space {
            0 => {
                if (addr as usize) < self.iram.len() {
                    self.iram[addr as usize] = value as u8;
                }
            }
            1 => {
                if (0x80..0x100).contains(&addr) {
                    self.write_sfr(addr as u8, value as u8);
                }
            }
            2 => {
                if (addr as usize) < self.xram.len() {
                    self.xram[addr as usize] = value as u8;
                }
            }
            3 => self.pc = value as u16,
            _ => {}
        }
    }

    fn disassemble_tsv(&self, start_pc: u32, count: usize) -> String {
        if start_pc > u16::MAX as u32 {
            return String::new();
        }
        disasm_window_tsv_for_profile(&self.rom, start_pc as u16, count, self.profile)
    }

    fn call_stack(&self, dbg: &DebugMap, max_depth: usize) -> Vec<CallFrame> {
        let cap = max_depth.clamp(1, 32);
        let sp_cur = self.sfr[(memory::SP - 0x80) as usize] as u32;
        let mut frames = vec![dbg.make_call_frame(self.pc as u32, sp_cur)];
        if !dbg.has_funcs() || cap <= 1 {
            return frames;
        }

        // 8051 LCALL/ACALL 将 PCL 先压入低地址、PCH 后压入高地址（SP 指向 PCH）
        let mut cursor = sp_cur as i32;
        while cursor >= 0x09 && frames.len() < cap {
            let hi = self.iram[cursor as usize] as u32;
            let lo = self.iram[(cursor - 1) as usize] as u32;
            let ret_addr = (hi << 8) | lo;
            if ret_addr > 0
                && ret_addr <= u16::MAX as u32
                && dbg.has_func_containing(ret_addr.saturating_sub(1))
            {
                frames.push(dbg.make_call_frame(ret_addr, (cursor - 2) as u32));
                cursor -= 2;
            } else {
                cursor -= 1;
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
        let bank_base = (((self.sfr[(memory::PSW - 0x80) as usize] >> 3) & 0x03) as usize) * 8;
        let read_le = |slice: &[u8], addr: usize, size: u8| -> Option<u32> {
            if addr >= slice.len() {
                return None;
            }
            let n = (size.clamp(1, 4)) as usize;
            let mut val = 0u32;
            for i in 0..n {
                if addr + i >= slice.len() {
                    break;
                }
                val |= (slice[addr + i] as u32) << (i * 8);
            }
            Some(val)
        };

        let mut out = Vec::new();
        for v in dbg.locals_for_func(&frame.func) {
            let (loc_str, value) = match &v.location {
                LocalVarLocation::Direct(a) => (
                    format!("iram:0x{:02X}", a & 0xFF),
                    read_le(&self.iram, *a as usize, v.size),
                ),
                LocalVarLocation::Xram(a) => (
                    format!("xram:0x{:04X}", a & 0xFFFF),
                    read_le(&self.xram, *a as usize, v.size),
                ),
                LocalVarLocation::Regs(rs) => {
                    let label = rs
                        .iter()
                        .map(|r| format!("r{r}"))
                        .collect::<Vec<_>>()
                        .join(",");
                    let val = if frame_idx == 0 {
                        let mut acc = 0u32;
                        for (i, &r) in rs.iter().take(4).enumerate() {
                            if bank_base + (r as usize) < self.iram.len() {
                                acc |= (self.iram[bank_base + r as usize] as u32) << (i * 8);
                            }
                        }
                        Some(acc)
                    } else {
                        None
                    };
                    (format!("reg:[{label}]"), val)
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
        wire::pack_frame(self, last_status)
    }

    fn set_clock_hz(&mut self, hz: u32) {
        Mcu::set_clock_hz(self, hz);
    }

    fn set_bus_devices(&mut self, spec: &str) {
        Mcu::set_bus_devices(self, spec);
    }

    fn set_bus_device_param(&mut self, index: usize, key: &str, value: f64) {
        Mcu::set_bus_device_param(self, index, key, value);
    }

    fn bus_device_state(&mut self, index: usize) -> String {
        Mcu::bus_device_state(self, index)
    }

    fn take_bus(&mut self) -> Option<Box<bus::BusSystem>> {
        Mcu::take_bus(self)
    }

    fn install_bus(&mut self, bus: Option<Box<bus::BusSystem>>) {
        Mcu::install_bus(self, bus);
    }

    fn attach_bus_peripheral(&mut self, dev: Box<dyn bus::BusPeripheral>) -> Result<usize, String> {
        Ok(Mcu::attach_bus_peripheral(self, dev))
    }

    fn clear_plugins(&mut self) {
        Mcu::clear_plugins(self);
    }

    fn loaded_plugins(&self) -> Vec<pulse_core::plugin::PluginSlotSummary> {
        Mcu::loaded_plugins(self)
    }
}

#[cfg(test)]
mod tests;
