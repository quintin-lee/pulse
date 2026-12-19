use crate::debug_map::{DebugMap, MemSpace, SourceLoc, SourceStepMode};
use crate::loader::{FirmwareError, FirmwareImage, HexError};
use crate::mcu_profile::{
    default_mcu_profile, find_mcu_profile, profiles_json, McuArch, McuProfile, PinLevel,
};
use pulse_arm_cm::ArmCmMcu;
use pulse_mcs51::Mcu;
use pulse_riscv::Esp32C3Mcu;

pub use pulse_core::machine::{McuCore, RunStatus, SimSession, WatchpointHit, WatchpointKind};

#[derive(Clone)]
enum StoredFirmware {
    IntelHex(String),
    RawBin { data: Vec<u8>, base_addr: u32 },
    Elf(Vec<u8>),
    EspFlashImage(Vec<u8>),
}

impl StoredFirmware {
    fn from_image(image: FirmwareImage<'_>) -> Self {
        match image {
            FirmwareImage::IntelHex(s) => Self::IntelHex(s.to_string()),
            FirmwareImage::RawBin { data, base_addr } => Self::RawBin {
                data: data.to_vec(),
                base_addr,
            },
            FirmwareImage::Elf(b) => Self::Elf(b.to_vec()),
            FirmwareImage::EspFlashImage(b) => Self::EspFlashImage(b.to_vec()),
        }
    }

    fn as_image(&self) -> FirmwareImage<'_> {
        match self {
            Self::IntelHex(s) => FirmwareImage::IntelHex(s.as_str()),
            Self::RawBin { data, base_addr } => FirmwareImage::RawBin {
                data: data.as_slice(),
                base_addr: *base_addr,
            },
            Self::Elf(b) => FirmwareImage::Elf(b.as_slice()),
            Self::EspFlashImage(b) => FirmwareImage::EspFlashImage(b.as_slice()),
        }
    }
}

/// 根据 MCU 型号档案实例化对应的架构内核
pub fn create_mcu_core(profile: &'static McuProfile) -> Result<Box<dyn McuCore + Send>, String> {
    match profile.arch {
        McuArch::Mcs51 => Ok(Box::new(Mcu::with_profile(profile))),
        McuArch::ArmCortexM => Ok(Box::new(ArmCmMcu::with_profile(profile))),
        McuArch::Riscv32 => Ok(Box::new(Esp32C3Mcu::with_profile(profile))),
        other => Err(format!(
            "当前阶段尚未启用架构 {} 的纯 Rust 内核（将在后续 Milestone 接入）",
            other.as_str()
        )),
    }
}

/// 统一仿真门面：收口 MCU 实例生命周期、固件保留重加载与源码调试状态，
/// 让 WASM 和 Tauri 后端彻底从具体 MCU 实现细节解耦。
pub struct Simulator {
    core: Box<dyn McuCore + Send>,
    last_status: u8,
    debug_map: DebugMap,
    rom_bytes: usize,
    last_firmware: Option<StoredFirmware>,
    /// 前端显式设置的晶振频率（切换型号时沿用）
    clock_hz: Option<u32>,
}

impl Simulator {
    pub fn new() -> Self {
        Self::with_profile(default_mcu_profile())
    }

    pub fn with_profile(profile: &'static McuProfile) -> Self {
        let core = create_mcu_core(profile).expect("内置默认架构初始化失败");
        Self {
            core,
            last_status: 0,
            debug_map: DebugMap::default(),
            rom_bytes: 0,
            last_firmware: None,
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
        if profile.runtime_engine == pulse_core::arch::RuntimeEngine::Qemu {
            return Err(format!(
                "[4001:UNSUPPORTED_IN_WEB] 型号 {} 需要桌面端 QEMU 运行时",
                profile.name
            ));
        }
        let prev_arch = self.core.profile().arch;
        let mut next = create_mcu_core(profile)?;
        if prev_arch == profile.arch {
            if let Some(fw) = self.last_firmware.as_ref() {
                self.rom_bytes = next
                    .load_firmware(fw.as_image())
                    .map_err(|e| format!("重载固件失败: {e}"))?;
            }
        } else {
            self.last_firmware = None;
            self.rom_bytes = 0;
            self.clear_debug_map();
        }
        if let Some(hz) = self.clock_hz {
            next.set_clock_hz(hz);
        }
        next.install_bus(self.core.take_bus());
        self.core = next;
        self.last_status = 0;
        Ok(profile)
    }

    pub fn load_firmware(&mut self, image: FirmwareImage<'_>) -> Result<usize, FirmwareError> {
        let n = self.core.load_firmware(image)?;
        self.last_firmware = Some(StoredFirmware::from_image(image));
        self.rom_bytes = n;
        self.last_status = 0;
        if let FirmwareImage::Elf(bytes) = image {
            if let Ok(map) = pulse_debug::parse_elf_debug_map(bytes) {
                if !map.is_empty() {
                    self.debug_map = map;
                }
            }
        }
        Ok(n)
    }

    pub fn load_hex(&mut self, hex: &str) -> Result<usize, HexError> {
        match self.load_firmware(FirmwareImage::IntelHex(hex)) {
            Ok(n) => Ok(n),
            Err(FirmwareError::Hex(e)) => Err(e),
            Err(_) => Err(HexError::InvalidFormat(1)),
        }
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
        self.last_status = self.core.run_cycles(budget).as_status_byte();
        self.last_status
    }

    pub fn step_source(&mut self, mode: SourceStepMode, max_ins: usize) -> u8 {
        self.last_status = self
            .core
            .step_source(&self.debug_map, mode, max_ins)
            .as_status_byte();
        self.last_status
    }

    pub fn take_frame(&mut self) -> Vec<u8> {
        self.core.pack_frame(self.last_status)
    }

    pub fn take_frame_v2(&mut self) -> Vec<u8> {
        self.core.pack_frame_v2(self.last_status)
    }

    pub fn read_memory(&self, space: u8, addr: u32, len: u32) -> Vec<u8> {
        self.core.read_memory(space, addr, len)
    }

    pub fn write_register_or_mem(&mut self, space: u8, addr: u32, value: u32) {
        self.core.write_register_or_mem(space, addr, value);
    }

    pub fn disassemble(&self, start_pc: u32, count: usize) -> String {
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

    pub fn lookup_pc(&self, pc: u32) -> Option<&SourceLoc> {
        self.debug_map.lookup_pc(pc)
    }

    pub fn toggle_source_breakpoint(
        &mut self,
        file: &str,
        line: u32,
        enabled: bool,
    ) -> Option<u32> {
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
                MemSpace::Sram => "sram",
                MemSpace::Flash => "flash",
                MemSpace::Mmio => "mmio",
            };
            out.push_str(&format!("{}\t{}\t{:04X}\t{}\n", g.name, sp, g.addr, g.size));
        }
        out
    }

    pub fn set_breakpoint(&mut self, addr: u32, enabled: bool) {
        self.core.set_breakpoint(addr, enabled);
    }

    pub fn set_watchpoint(
        &mut self,
        addr: u32,
        len: u32,
        kind: WatchpointKind,
        enabled: bool,
    ) -> bool {
        self.core.set_watchpoint(addr, len, kind, enabled)
    }

    pub fn take_watchpoint_hit(&mut self) -> Option<WatchpointHit> {
        self.core.take_watchpoint_hit()
    }

    pub fn set_port_external_in(&mut self, port: u8, value: u8) {
        self.core.set_port_external_in(port, value);
    }

    pub fn set_port_keypad_mask(&mut self, port: u8, mask: u16) {
        self.core.set_port_keypad_mask(port, mask);
    }

    pub fn set_pin_input(&mut self, pin_id: u16, level: PinLevel) {
        self.core.set_pin_input(pin_id, level);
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

    pub fn pc(&self) -> u32 {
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

impl SimSession for Simulator {
    fn profile(&self) -> &'static McuProfile {
        Simulator::profile(self)
    }

    fn profile_json(&self) -> String {
        Simulator::profile_json(self)
    }

    fn select_mcu(&mut self, model_id: &str) -> Result<&'static McuProfile, String> {
        Simulator::select_mcu(self, model_id)
    }

    fn load_firmware(&mut self, image: FirmwareImage<'_>) -> Result<usize, FirmwareError> {
        Simulator::load_firmware(self, image)
    }

    fn load_hex(&mut self, hex: &str) -> Result<usize, HexError> {
        Simulator::load_hex(self, hex)
    }

    fn reset(&mut self) {
        Simulator::reset(self);
    }

    fn step(&mut self) -> u8 {
        Simulator::step(self)
    }

    fn run_frame(&mut self, budget: u64) -> u8 {
        Simulator::run_frame(self, budget)
    }

    fn step_source(&mut self, mode: SourceStepMode, max_ins: usize) -> u8 {
        Simulator::step_source(self, mode, max_ins)
    }

    fn take_frame(&mut self) -> Vec<u8> {
        Simulator::take_frame(self)
    }

    fn take_frame_v2(&mut self) -> Vec<u8> {
        Simulator::take_frame_v2(self)
    }

    fn read_memory(&self, space: u8, addr: u32, len: u32) -> Vec<u8> {
        Simulator::read_memory(self, space, addr, len)
    }

    fn write_register_or_mem(&mut self, space: u8, addr: u32, value: u32) {
        Simulator::write_register_or_mem(self, space, addr, value);
    }

    fn disassemble(&self, start_pc: u32, count: usize) -> String {
        Simulator::disassemble(self, start_pc, count)
    }

    fn load_cdb(&mut self, cdb: &str) {
        Simulator::load_cdb(self, cdb);
    }

    fn clear_debug_map(&mut self) {
        Simulator::clear_debug_map(self);
    }

    fn debug_map(&self) -> &DebugMap {
        Simulator::debug_map(self)
    }

    fn debug_map_mut(&mut self) -> &mut DebugMap {
        Simulator::debug_map_mut(self)
    }

    fn lookup_pc(&self, pc: u32) -> Option<&SourceLoc> {
        Simulator::lookup_pc(self, pc)
    }

    fn toggle_source_breakpoint(&mut self, file: &str, line: u32, enabled: bool) -> Option<u32> {
        Simulator::toggle_source_breakpoint(self, file, line, enabled)
    }

    fn get_globals_tsv(&self) -> String {
        Simulator::get_globals_tsv(self)
    }

    fn set_breakpoint(&mut self, addr: u32, enabled: bool) {
        Simulator::set_breakpoint(self, addr, enabled);
    }

    fn set_watchpoint(&mut self, addr: u32, len: u32, kind: WatchpointKind, enabled: bool) -> bool {
        Simulator::set_watchpoint(self, addr, len, kind, enabled)
    }

    fn take_watchpoint_hit(&mut self) -> Option<WatchpointHit> {
        Simulator::take_watchpoint_hit(self)
    }

    fn set_port_external_in(&mut self, port: u8, value: u8) {
        Simulator::set_port_external_in(self, port, value);
    }

    fn set_port_keypad_mask(&mut self, port: u8, mask: u16) {
        Simulator::set_port_keypad_mask(self, port, mask);
    }

    fn set_pin_input(&mut self, pin_id: u16, level: PinLevel) {
        Simulator::set_pin_input(self, pin_id, level);
    }

    fn uart_rx_bytes(&mut self, bytes: &[u8]) -> usize {
        Simulator::uart_rx_bytes(self, bytes)
    }

    fn rom_bytes(&self) -> usize {
        Simulator::rom_bytes(self)
    }

    fn pc(&self) -> u32 {
        Simulator::pc(self)
    }

    fn total_cycles(&self) -> u64 {
        Simulator::total_cycles(self)
    }

    fn last_status(&self) -> u8 {
        Simulator::last_status(self)
    }

    fn set_clock_hz(&mut self, hz: u32) {
        Simulator::set_clock_hz(self, hz);
    }

    fn set_bus_devices(&mut self, spec: &str) {
        Simulator::set_bus_devices(self, spec);
    }

    fn set_bus_device_param(&mut self, index: usize, key: &str, value: f64) {
        Simulator::set_bus_device_param(self, index, key, value);
    }

    fn bus_device_state(&mut self, index: usize) -> String {
        Simulator::bus_device_state(self, index)
    }
}

impl Default for Simulator {
    fn default() -> Self {
        Self::new()
    }
}
