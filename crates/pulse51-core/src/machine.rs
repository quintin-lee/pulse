use crate::bus::BusSystem;
use crate::cpu::{Mcu, RunStatus};
use crate::debug_map::{DebugMap, MemSpace, SourceLoc, SourceStepMode};
use crate::disasm::disasm_window_tsv_for_profile;
use crate::loader::HexError;
use crate::mcu_profile::{
    default_mcu_profile, find_mcu_profile, profiles_json, McuArch, McuProfile,
};
use crate::wire::pack_frame;

/// 架构无关的 MCU 内核抽象（WASM / Tauri / CLI 仅与本 trait 或 Simulator 交互）。
/// 后续扩展 AVR / STM8 / RISC-V 等新架构时，只需实现本 trait 并在 `create_mcu_core` 注册。
pub trait McuCore: Send {
    fn profile(&self) -> &'static McuProfile;
    fn reset(&mut self);
    fn load_hex(&mut self, hex: &str) -> Result<usize, HexError>;
    fn pc(&self) -> u16;
    fn total_cycles(&self) -> u64;
    fn begin_step_frame(&mut self);
    fn step(&mut self) -> u8;
    fn run_cycles(&mut self, budget: u64) -> RunStatus;
    fn step_source(&mut self, dbg: &DebugMap, mode: SourceStepMode, max_ins: usize) -> RunStatus;
    fn set_breakpoint(&mut self, addr: u16, enabled: bool);
    fn has_breakpoint(&self, addr: u16) -> bool;
    fn set_port_external_in(&mut self, port: u8, value: u8);
    fn set_port_keypad_mask(&mut self, port: u8, mask: u16);
    fn uart_inject_rx(&mut self, byte: u8) -> bool;
    fn read_memory(&self, space: u8, addr: u16, len: u16) -> Vec<u8>;
    fn write_register_or_mem(&mut self, space: u8, addr: u16, value: u16);
    fn disassemble_tsv(&self, start_pc: u16, count: usize) -> String;
    fn pack_frame(&mut self, last_status: u8) -> Vec<u8>;
    /// 晶振频率（Hz），供外部总线器件微秒时序换算
    fn set_clock_hz(&mut self, hz: u32);
    fn set_bus_devices(&mut self, spec: &str);
    fn set_bus_device_param(&mut self, index: usize, key: &str, value: f64);
    fn bus_device_state(&mut self, index: usize) -> String;
    fn take_bus(&mut self) -> Option<Box<BusSystem>>;
    fn install_bus(&mut self, bus: Option<Box<BusSystem>>);
}

impl McuCore for Mcu {
    fn profile(&self) -> &'static McuProfile {
        self.profile
    }

    fn reset(&mut self) {
        Mcu::reset(self);
    }

    fn load_hex(&mut self, hex: &str) -> Result<usize, HexError> {
        Mcu::load_hex(self, hex)
    }

    fn pc(&self) -> u16 {
        self.pc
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

    fn set_breakpoint(&mut self, addr: u16, enabled: bool) {
        Mcu::set_breakpoint(self, addr, enabled);
    }

    fn has_breakpoint(&self, addr: u16) -> bool {
        Mcu::has_breakpoint(self, addr)
    }

    fn set_port_external_in(&mut self, port: u8, value: u8) {
        Mcu::set_port_external_in(self, port, value);
    }

    fn set_port_keypad_mask(&mut self, port: u8, mask: u16) {
        Mcu::set_port_keypad_mask(self, port, mask);
    }

    fn uart_inject_rx(&mut self, byte: u8) -> bool {
        Mcu::uart_inject_rx(self, byte)
    }

    fn read_memory(&self, space: u8, addr: u16, len: u16) -> Vec<u8> {
        let addr = addr as usize;
        let len = len as usize;
        match space {
            0 => self.rom[addr..addr.saturating_add(len.min(65536 - addr))].to_vec(),
            1 => self.xram[addr..addr.saturating_add(len.min(65536 - addr))].to_vec(),
            _ => Vec::new(),
        }
    }

    fn write_register_or_mem(&mut self, space: u8, addr: u16, value: u16) {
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
            3 => self.pc = value,
            _ => {}
        }
    }

    fn disassemble_tsv(&self, start_pc: u16, count: usize) -> String {
        disasm_window_tsv_for_profile(&self.rom, start_pc, count, self.profile)
    }

    fn pack_frame(&mut self, last_status: u8) -> Vec<u8> {
        pack_frame(self, last_status)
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

    fn take_bus(&mut self) -> Option<Box<BusSystem>> {
        Mcu::take_bus(self)
    }

    fn install_bus(&mut self, bus: Option<Box<BusSystem>>) {
        Mcu::install_bus(self, bus);
    }
}

/// 根据 MCU 型号档案实例化对应的架构内核
pub fn create_mcu_core(profile: &'static McuProfile) -> Box<dyn McuCore + Send> {
    match profile.arch {
        McuArch::Mcs51 => Box::new(Mcu::with_profile(profile)),
    }
}

/// 统一仿真门面：收口 MCU 实例生命周期、固件保留重加载与源码调试状态，
/// 让 WASM 和 Tauri 后端彻底从具体 MCU 实现细节解耦。
pub struct Simulator {
    core: Box<dyn McuCore + Send>,
    last_status: u8,
    debug_map: DebugMap,
    rom_bytes: usize,
    last_hex: Option<String>,
    /// 前端显式设置的晶振频率（切换型号时沿用）
    clock_hz: Option<u32>,
}

impl Simulator {
    pub fn new() -> Self {
        Self::with_profile(default_mcu_profile())
    }

    pub fn with_profile(profile: &'static McuProfile) -> Self {
        Self {
            core: create_mcu_core(profile),
            last_status: 0,
            debug_map: DebugMap::default(),
            rom_bytes: 0,
            last_hex: None,
            clock_hz: None,
        }
    }

    pub fn profile(&self) -> &'static McuProfile {
        self.core.profile()
    }

    pub fn profile_json(&self) -> String {
        self.core.profile().to_json()
    }

    pub fn profiles_json() -> String {
        profiles_json()
    }

    /// 切换 MCU 型号：构建新内核并复位；若此前已加载过固件则自动重加载到新核。
    /// 已挂载的外部总线器件（含 EEPROM 内容 / RTC 时间）迁移到新内核，仅复位协议状态机。
    pub fn select_mcu(&mut self, model_id: &str) -> Result<&'static McuProfile, String> {
        let profile =
            find_mcu_profile(model_id).ok_or_else(|| format!("未知 MCU 型号: {model_id}"))?;
        let mut next = create_mcu_core(profile);
        if let Some(hex) = self.last_hex.as_deref() {
            self.rom_bytes = next
                .load_hex(hex)
                .map_err(|e| format!("重载固件失败: {e:?}"))?;
        }
        if let Some(hz) = self.clock_hz {
            next.set_clock_hz(hz);
        }
        next.install_bus(self.core.take_bus());
        self.core = next;
        self.last_status = 0;
        Ok(profile)
    }

    pub fn load_hex(&mut self, hex: &str) -> Result<usize, HexError> {
        let n = self.core.load_hex(hex)?;
        self.last_hex = Some(hex.to_string());
        self.rom_bytes = n;
        self.last_status = 0;
        Ok(n)
    }

    pub fn reset(&mut self) {
        self.core.reset();
        self.last_status = 0;
    }

    pub fn step(&mut self) -> u8 {
        self.core.begin_step_frame();
        self.last_status = 0;
        self.core.step()
    }

    pub fn run_frame(&mut self, budget: u64) -> u8 {
        self.last_status = match self.core.run_cycles(budget) {
            RunStatus::BudgetReached => 0,
            RunStatus::BreakpointHit(_) => 1,
        };
        self.last_status
    }

    pub fn step_source(&mut self, mode: SourceStepMode, max_ins: usize) -> u8 {
        self.last_status = match self.core.step_source(&self.debug_map, mode, max_ins) {
            RunStatus::BudgetReached => 0,
            RunStatus::BreakpointHit(_) => 1,
        };
        self.last_status
    }

    pub fn take_frame(&mut self) -> Vec<u8> {
        self.core.pack_frame(self.last_status)
    }

    pub fn read_memory(&self, space: u8, addr: u16, len: u16) -> Vec<u8> {
        self.core.read_memory(space, addr, len)
    }

    pub fn write_register_or_mem(&mut self, space: u8, addr: u16, value: u16) {
        self.core.write_register_or_mem(space, addr, value);
    }

    pub fn disassemble(&self, start_pc: u16, count: usize) -> String {
        self.core.disassemble_tsv(start_pc, count)
    }

    pub fn load_cdb(&mut self, cdb: &str) {
        self.debug_map = DebugMap::parse_cdb(cdb);
    }

    pub fn clear_debug_map(&mut self) {
        self.debug_map = DebugMap::default();
    }

    pub fn debug_map(&self) -> &DebugMap {
        &self.debug_map
    }

    pub fn debug_map_mut(&mut self) -> &mut DebugMap {
        &mut self.debug_map
    }

    pub fn lookup_pc(&self, pc: u16) -> Option<&SourceLoc> {
        self.debug_map.lookup_pc(pc)
    }

    pub fn toggle_source_breakpoint(
        &mut self,
        file: &str,
        line: u32,
        enabled: bool,
    ) -> Option<u16> {
        let addr = self.debug_map.addr_for_line(file, line)?;
        self.core.set_breakpoint(addr, enabled);
        Some(addr)
    }

    pub fn get_globals_tsv(&self) -> String {
        let mut out = String::new();
        for g in &self.debug_map.globals {
            let sp = match g.space {
                MemSpace::Iram => "iram",
                MemSpace::Xram => "xram",
                MemSpace::Code => "rom",
            };
            out.push_str(&format!("{}\t{}\t{:04X}\t{}\n", g.name, sp, g.addr, g.size));
        }
        out
    }

    pub fn set_breakpoint(&mut self, addr: u16, enabled: bool) {
        self.core.set_breakpoint(addr, enabled);
    }

    pub fn set_port_external_in(&mut self, port: u8, value: u8) {
        self.core.set_port_external_in(port, value);
    }

    pub fn set_port_keypad_mask(&mut self, port: u8, mask: u16) {
        self.core.set_port_keypad_mask(port, mask);
    }

    pub fn uart_rx_bytes(&mut self, bytes: &[u8]) -> usize {
        let mut accepted = 0;
        for &b in bytes {
            if self.core.uart_inject_rx(b) {
                accepted += 1;
            } else {
                break;
            }
        }
        accepted
    }

    pub fn rom_bytes(&self) -> usize {
        self.rom_bytes
    }

    pub fn pc(&self) -> u16 {
        self.core.pc()
    }

    pub fn total_cycles(&self) -> u64 {
        self.core.total_cycles()
    }

    pub fn last_status(&self) -> u8 {
        self.last_status
    }

    /// 设置晶振频率（Hz）：外部总线器件（DS18B20 时隙 / DS1302 走时）据此换算真实时间
    pub fn set_clock_hz(&mut self, hz: u32) {
        if hz == 0 {
            return;
        }
        self.clock_hz = Some(hz);
        self.core.set_clock_hz(hz);
    }

    /// 替换全部外部总线器件：换行分隔，行序即器件索引；空串 = 卸载。
    /// - `ds18b20 dq=P3.7`
    /// - `at24c02 scl=P2.1 sda=P2.0 addr=0`
    /// - `ds1302 rst=P3.5 sclk=P3.6 io=P3.4`
    pub fn set_bus_devices(&mut self, spec: &str) {
        self.core.set_bus_devices(spec);
    }

    /// 设置器件参数：ds18b20 `temp_mc` / ds1302 `epoch` / at24c02 `clear`
    pub fn set_bus_device_param(&mut self, index: usize, key: &str, value: f64) {
        self.core.set_bus_device_param(index, key, value);
    }

    /// 器件状态（分号分隔 key=value），索引无效返回空串
    pub fn bus_device_state(&mut self, index: usize) -> String {
        self.core.bus_device_state(index)
    }
}

impl Default for Simulator {
    fn default() -> Self {
        Self::new()
    }
}
