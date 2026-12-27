use crate::debug_map::{DebugMap, SourceLoc, SourceStepMode};
use crate::loader::{FirmwareError, FirmwareImage, HexError};
use crate::mcu_profile::{
    default_mcu_profile, find_mcu_profile, profiles_json, McuArch, McuProfile, PinLevel,
};
use pulse_arm_cm::ArmCmMcu;
use pulse_mcs51::Mcu;
use pulse_riscv::Esp32C3Mcu;

pub use pulse_core::machine::{
    McuCore, RunStatus, SimSession, WatchpointHit, WatchpointKind, WatchpointTable,
};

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
            "架构 {} 不提供纯 Rust 内核（桌面端请通过 QEMU 运行时启动）",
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
        // 默认档案固定为纯 Rust 内核的 STC89C52RC，此 expect 是编译期常量级不变量，
        // 面向用户输入的档案选择一律走 try_with_profile 传播错误
        Self::try_with_profile(default_mcu_profile()).expect("内置默认架构初始化失败")
    }

    /// 按档案实例化仿真器；档案指向无纯 Rust 内核的架构（如经典 ESP32/ESP32-S3
    /// 需桌面端 QEMU 运行时）时返回错误而非 panic。
    pub fn try_with_profile(profile: &'static McuProfile) -> Result<Self, String> {
        let core = create_mcu_core(profile)?;
        Ok(Self {
            core,
            last_status: 0,
            debug_map: DebugMap::default(),
            rom_bytes: 0,
            last_firmware: None,
            clock_hz: None,
        })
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
            self.clock_hz = None;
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
        self.clear_debug_map();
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

    pub fn debug_info_json(&self) -> String {
        self.debug_map.to_debug_info_json()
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
        self.debug_map.globals_tsv()
    }

    pub fn get_call_stack_tsv(&self) -> String {
        let mut out = String::new();
        for f in self.core.call_stack(&self.debug_map, 16) {
            out.push_str(&format!(
                "{:08X}\t{:08X}\t{}\t{}\t{}\t{}\n",
                f.pc, f.sp, f.func, f.offset, f.file, f.line
            ));
        }
        out
    }

    pub fn get_frame_locals_tsv(&self, frame_idx: usize) -> String {
        let mut out = String::new();
        for v in self.core.frame_locals(&self.debug_map, frame_idx) {
            let val_hex = v.value.map(|x| format!("{:X}", x)).unwrap_or_default();
            out.push_str(&format!(
                "{}\t{}\t{}\t{}\t{}\n",
                v.name,
                v.location,
                v.size,
                val_hex,
                if v.is_param { 1 } else { 0 }
            ));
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

    /// 运行时挂载引脚级总线外设插件
    pub fn attach_bus_peripheral(
        &mut self,
        dev: Box<dyn pulse_core::bus::BusPeripheral>,
    ) -> Result<usize, String> {
        self.core.attach_bus_peripheral(dev)
    }

    /// 运行时挂载硬件 I2C 从机外设插件
    pub fn attach_i2c_slave(
        &mut self,
        slave: Box<dyn pulse_core::i2c_bus::I2cSlave>,
    ) -> Result<usize, String> {
        self.core.attach_i2c_slave(slave)
    }

    /// 从 JSON 清单动态加载声明式外设插件（全端可用，含 Web WASM）
    pub fn load_declarative_plugin(&mut self, manifest_json: &str) -> Result<String, String> {
        let parsed = pulse_core::plugin::parse_declarative_plugin_json(manifest_json)?;
        match parsed {
            pulse_core::plugin::DeclarativePlugin::I2c(dev) => {
                let id = dev.name.clone();
                let addr = dev.addr7;
                let idx = self.core.attach_i2c_slave(dev)?;
                Ok(pulse_core::plugin::PluginSlotSummary {
                    id,
                    kind: "i2c".into(),
                    transport: "declarative".into(),
                    detail: format!("slot={idx},addr=0x{addr:02X}"),
                }
                .to_json())
            }
            pulse_core::plugin::DeclarativePlugin::Pin(dev) => {
                let id = dev.name.clone();
                let idx = self.core.attach_bus_peripheral(Box::new(dev))?;
                Ok(pulse_core::plugin::PluginSlotSummary {
                    id,
                    kind: "bus".into(),
                    transport: "declarative".into(),
                    detail: format!("slot={idx}"),
                }
                .to_json())
            }
            pulse_core::plugin::DeclarativePlugin::Spi(dev) => {
                let id = dev.name.clone();
                let ch = dev.channel;
                let idx = self.core.attach_spi_slave(dev)?;
                Ok(pulse_core::plugin::PluginSlotSummary {
                    id,
                    kind: "spi".into(),
                    transport: "declarative".into(),
                    detail: format!("slot={idx},ch={ch}"),
                }
                .to_json())
            }
            pulse_core::plugin::DeclarativePlugin::Uart(dev) => {
                let id = dev.name.clone();
                let ch = dev.channel;
                let idx = self.core.attach_uart_device(dev)?;
                Ok(pulse_core::plugin::PluginSlotSummary {
                    id,
                    kind: "uart".into(),
                    transport: "declarative".into(),
                    detail: format!("slot={idx},ch={ch}"),
                }
                .to_json())
            }
            pulse_core::plugin::DeclarativePlugin::Can(node) => {
                let id = node.name.clone();
                let idx = self.core.attach_can_node(node)?;
                Ok(pulse_core::plugin::PluginSlotSummary {
                    id,
                    kind: "can".into(),
                    transport: "declarative".into(),
                    detail: format!("slot={idx}"),
                }
                .to_json())
            }
        }
    }

    pub fn attach_spi_slave(
        &mut self,
        slave: Box<dyn pulse_core::ext_bus::SpiSlave>,
    ) -> Result<usize, String> {
        self.core.attach_spi_slave(slave)
    }

    pub fn attach_uart_device(
        &mut self,
        dev: Box<dyn pulse_core::ext_bus::UartDevice>,
    ) -> Result<usize, String> {
        self.core.attach_uart_device(dev)
    }

    pub fn attach_can_node(
        &mut self,
        node: Box<dyn pulse_core::ext_bus::CanNode>,
    ) -> Result<usize, String> {
        self.core.attach_can_node(node)
    }

    pub fn attach_pin_device32(
        &mut self,
        dev: Box<dyn pulse_core::ext_bus::PinDevice32>,
    ) -> Result<usize, String> {
        self.core.attach_pin_device32(dev)
    }

    pub fn attach_eth_backend(
        &mut self,
        backend: Box<dyn pulse_core::ext_bus::EthBackend>,
    ) -> Result<(), String> {
        self.core.attach_eth_backend(backend)
    }

    pub fn attach_block_storage(
        &mut self,
        storage: Box<dyn pulse_core::ext_bus::BlockStorageBackend>,
    ) -> Result<(), String> {
        self.core.attach_block_storage(storage)
    }

    pub fn attach_usb_host(
        &mut self,
        host: Box<dyn pulse_core::ext_bus::UsbHostBackend>,
    ) -> Result<(), String> {
        self.core.attach_usb_host(host)
    }

    pub fn attach_camera_source(
        &mut self,
        camera: Box<dyn pulse_core::ext_bus::CameraSource>,
    ) -> Result<(), String> {
        self.core.attach_camera_source(camera)
    }

    /// 从原生动态库（`.so` / `.dylib` / `.dll`）运行时加载 C-ABI v1/v2 外设插件
    pub fn load_native_plugin(&mut self, path: &str, spec: &str) -> Result<String, String> {
        let loaded =
            crate::plugin_loader::load_native_plugin_from_path(std::path::Path::new(path), spec)?;
        match loaded {
            crate::plugin_loader::LoadedNativePlugin::Bus { name, device } => {
                let idx = self.core.attach_bus_peripheral(device)?;
                Ok(pulse_core::plugin::PluginSlotSummary {
                    id: name,
                    kind: "bus".into(),
                    transport: "native".into(),
                    detail: format!("slot={idx}"),
                }
                .to_json())
            }
            crate::plugin_loader::LoadedNativePlugin::I2c { name, slave } => {
                let addr = slave.addr7();
                let idx = self.core.attach_i2c_slave(slave)?;
                Ok(pulse_core::plugin::PluginSlotSummary {
                    id: name,
                    kind: "i2c".into(),
                    transport: "native".into(),
                    detail: format!("slot={idx},addr=0x{addr:02X}"),
                }
                .to_json())
            }
            crate::plugin_loader::LoadedNativePlugin::Spi { name, slave } => {
                let ch = slave.channel();
                let idx = self.core.attach_spi_slave(slave)?;
                Ok(pulse_core::plugin::PluginSlotSummary {
                    id: name,
                    kind: "spi".into(),
                    transport: "native".into(),
                    detail: format!("slot={idx},ch={ch}"),
                }
                .to_json())
            }
            crate::plugin_loader::LoadedNativePlugin::Uart { name, device } => {
                let ch = device.channel();
                let idx = self.core.attach_uart_device(device)?;
                Ok(pulse_core::plugin::PluginSlotSummary {
                    id: name,
                    kind: "uart".into(),
                    transport: "native".into(),
                    detail: format!("slot={idx},ch={ch}"),
                }
                .to_json())
            }
            crate::plugin_loader::LoadedNativePlugin::Can { name, node } => {
                let idx = self.core.attach_can_node(node)?;
                Ok(pulse_core::plugin::PluginSlotSummary {
                    id: name,
                    kind: "can".into(),
                    transport: "native".into(),
                    detail: format!("slot={idx}"),
                }
                .to_json())
            }
            crate::plugin_loader::LoadedNativePlugin::Pin32 { name, device } => {
                let idx = self.core.attach_pin_device32(device)?;
                Ok(pulse_core::plugin::PluginSlotSummary {
                    id: name,
                    kind: "pin32".into(),
                    transport: "native".into(),
                    detail: format!("slot={idx}"),
                }
                .to_json())
            }
        }
    }

    /// 列出当前已挂载的外设插件 JSON 数组
    pub fn list_loaded_plugins_json(&self) -> String {
        pulse_core::plugin::plugin_summaries_to_json(&self.core.loaded_plugins())
    }

    /// 清空全部动态挂载的外设插件
    pub fn clear_plugins(&mut self) {
        self.core.clear_plugins();
    }

    /// 绑定 SPI 彩色 TFT 显示屏（ST7789 / ILI9341 / ST7735 / GC9A01）
    pub fn attach_tft(&mut self, binding: pulse_core::display::SpiTftBinding) {
        self.core.attach_tft(binding);
    }

    /// 解绑当前 TFT 显示屏
    pub fn detach_tft(&mut self) {
        self.core.detach_tft();
    }

    /// 返回当前 TFT 几何信息 `(width, height, round)`
    pub fn tft_info(&self) -> Option<(u16, u16, bool)> {
        self.core.tft_info()
    }

    /// 取出并清除当前 TFT 脏矩形 RGBA8888 像素数据
    pub fn take_tft_dirty_rgba(&mut self) -> Option<(pulse_core::display::TftDirtyRect, Vec<u8>)> {
        self.core.take_tft_dirty_rgba()
    }

    /// 渲染当前 TFT 全屏 RGBA8888 像素数据
    pub fn tft_render_rgba(&self) -> Option<Vec<u8>> {
        self.core.tft_render_rgba()
    }

    pub fn set_semihosting(&mut self, enabled: bool) {
        self.core.set_semihosting(enabled);
    }

    pub fn take_semihost_output(&mut self) -> Vec<u8> {
        self.core.take_semihost_output()
    }

    pub fn semihost_exit_code(&self) -> Option<i32> {
        self.core.semihost_exit_code()
    }

    pub fn set_cycle_accurate_timing(&mut self, enabled: bool) {
        self.core.set_cycle_accurate_timing(enabled);
    }

    pub fn cycle_accurate_timing(&self) -> bool {
        self.core.cycle_accurate_timing()
    }

    pub fn configure_eth_lan(&mut self, enabled: bool) -> Result<String, String> {
        if enabled {
            self.core.attach_eth_backend(Box::new(
                pulse_core::eth_lan::VirtualLanResponder::new_default(),
            ))?;
            Ok("virtual-lan:192.168.1.1".to_string())
        } else {
            self.core.detach_eth_backend();
            Ok("off".to_string())
        }
    }

    pub fn configure_sd_image(&mut self, data: Option<Vec<u8>>) -> Result<String, String> {
        match data {
            None => {
                self.core.detach_block_storage();
                Ok("off".to_string())
            }
            Some(bytes) => {
                let st = if bytes.is_empty() {
                    pulse_core::ext_bus::MemBlockStorage::new_blank("mem-sdhc", 1024 * 1024)
                } else {
                    pulse_core::ext_bus::MemBlockStorage::from_bytes("mem-sdhc", bytes)
                };
                let summary = pulse_core::ext_bus::BlockStorageBackend::state_summary(&st);
                self.core.attach_block_storage(Box::new(st))?;
                Ok(summary)
            }
        }
    }

    pub fn export_sd_image(&self) -> Option<Vec<u8>> {
        self.core.export_sd_image()
    }

    pub fn configure_usb_host(&mut self, mode: &str) -> Result<String, String> {
        match mode.trim().to_ascii_lowercase().as_str() {
            "off" | "" => {
                self.core.detach_usb_host();
                Ok("off".to_string())
            }
            "cdc" => {
                self.core.attach_usb_host(Box::new(
                    pulse_core::usb_host::VirtualUsbHost::new_cdc_acm(1, 1, true),
                ))?;
                Ok("cdc".to_string())
            }
            "hid" => {
                self.core.attach_usb_host(Box::new(
                    pulse_core::usb_host::VirtualUsbHost::new_hid(1, 1),
                ))?;
                Ok("hid".to_string())
            }
            "msc" => {
                self.core.attach_usb_host(Box::new(
                    pulse_core::usb_host::VirtualUsbHost::new_msc_bot(1, 1),
                ))?;
                Ok("msc".to_string())
            }
            other => Err(format!(
                "未知 USB 主机模式 '{other}'（支持 off/cdc/hid/msc）"
            )),
        }
    }

    pub fn usb_host_write(&mut self, data: &[u8]) {
        self.core.usb_host_write(data);
    }

    pub fn usb_host_take_rx(&mut self) -> Vec<u8> {
        self.core.usb_host_take_rx()
    }

    fn attach_optional_camera_sensor(&mut self, sensor: &str) -> Result<(), String> {
        match sensor.trim().to_ascii_lowercase().as_str() {
            "" | "none" | "off" => Ok(()),
            "ov2640" => {
                self.core.attach_i2c_slave(Box::new(
                    pulse_core::camera::SccbCameraSlave::new_ov2640(),
                ))?;
                Ok(())
            }
            "ov7670" => {
                self.core.attach_i2c_slave(Box::new(
                    pulse_core::camera::SccbCameraSlave::new_ov7670(),
                ))?;
                Ok(())
            }
            other => Err(format!(
                "未知摄像头传感器 '{other}'（支持 none/ov2640/ov7670）"
            )),
        }
    }

    pub fn configure_camera_bars(
        &mut self,
        width: u16,
        height: u16,
        sensor: &str,
    ) -> Result<String, String> {
        let cam = pulse_core::camera::ColorBarCamera::new(width, height);
        self.core.attach_camera_source(Box::new(cam))?;
        self.attach_optional_camera_sensor(sensor)?;
        Ok(format!(
            "bars:{}x{}",
            width.clamp(8, 2048),
            height.clamp(1, 2048)
        ))
    }

    pub fn configure_camera_ppm(
        &mut self,
        ppm_bytes: &[u8],
        sensor: &str,
    ) -> Result<String, String> {
        let (w, h, pixels) = pulse_core::camera::parse_ppm_p6_to_rgb565(ppm_bytes)?;
        let cam = pulse_core::camera::StaticRgb565Camera::new("ppm-camera", w, h, pixels);
        self.core.attach_camera_source(Box::new(cam))?;
        self.attach_optional_camera_sensor(sensor)?;
        Ok(format!("ppm:{w}x{h}"))
    }

    pub fn detach_camera(&mut self) {
        self.core.detach_camera_source();
    }

    pub fn dcmi_trigger_capture(&mut self) -> bool {
        self.core.dcmi_trigger_capture()
    }

    pub fn dcmi_preview_frame(&self) -> Vec<u8> {
        self.core.dcmi_preview_frame()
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

    fn get_call_stack_tsv(&self) -> String {
        Simulator::get_call_stack_tsv(self)
    }

    fn get_frame_locals_tsv(&self, frame_idx: usize) -> String {
        Simulator::get_frame_locals_tsv(self, frame_idx)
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

    fn load_declarative_plugin(&mut self, manifest_json: &str) -> Result<String, String> {
        Simulator::load_declarative_plugin(self, manifest_json)
    }

    fn load_native_plugin(&mut self, path: &str, spec: &str) -> Result<String, String> {
        Simulator::load_native_plugin(self, path, spec)
    }

    fn list_loaded_plugins_json(&self) -> String {
        Simulator::list_loaded_plugins_json(self)
    }

    fn clear_plugins(&mut self) {
        Simulator::clear_plugins(self);
    }

    fn attach_tft(&mut self, binding: pulse_core::display::SpiTftBinding) {
        Simulator::attach_tft(self, binding);
    }

    fn detach_tft(&mut self) {
        Simulator::detach_tft(self);
    }

    fn tft_info(&self) -> Option<(u16, u16, bool)> {
        Simulator::tft_info(self)
    }

    fn take_tft_dirty_rgba(&mut self) -> Option<(pulse_core::display::TftDirtyRect, Vec<u8>)> {
        Simulator::take_tft_dirty_rgba(self)
    }

    fn tft_render_rgba(&self) -> Option<Vec<u8>> {
        Simulator::tft_render_rgba(self)
    }

    fn set_semihosting(&mut self, enabled: bool) {
        Simulator::set_semihosting(self, enabled);
    }

    fn take_semihost_output(&mut self) -> Vec<u8> {
        Simulator::take_semihost_output(self)
    }

    fn semihost_exit_code(&self) -> Option<i32> {
        Simulator::semihost_exit_code(self)
    }

    fn set_cycle_accurate_timing(&mut self, enabled: bool) {
        Simulator::set_cycle_accurate_timing(self, enabled);
    }

    fn cycle_accurate_timing(&self) -> bool {
        Simulator::cycle_accurate_timing(self)
    }

    fn configure_eth_lan(&mut self, enabled: bool) -> Result<String, String> {
        Simulator::configure_eth_lan(self, enabled)
    }

    fn configure_sd_image(&mut self, data: Option<Vec<u8>>) -> Result<String, String> {
        Simulator::configure_sd_image(self, data)
    }

    fn export_sd_image(&self) -> Option<Vec<u8>> {
        Simulator::export_sd_image(self)
    }

    fn configure_usb_host(&mut self, mode: &str) -> Result<String, String> {
        Simulator::configure_usb_host(self, mode)
    }

    fn usb_host_write(&mut self, data: &[u8]) {
        Simulator::usb_host_write(self, data);
    }

    fn usb_host_take_rx(&mut self) -> Vec<u8> {
        Simulator::usb_host_take_rx(self)
    }

    fn configure_camera_bars(
        &mut self,
        width: u16,
        height: u16,
        sensor: &str,
    ) -> Result<String, String> {
        Simulator::configure_camera_bars(self, width, height, sensor)
    }

    fn configure_camera_ppm(&mut self, ppm_bytes: &[u8], sensor: &str) -> Result<String, String> {
        Simulator::configure_camera_ppm(self, ppm_bytes, sensor)
    }

    fn detach_camera(&mut self) {
        Simulator::detach_camera(self);
    }

    fn dcmi_trigger_capture(&mut self) -> bool {
        Simulator::dcmi_trigger_capture(self)
    }

    fn dcmi_preview_frame(&self) -> Vec<u8> {
        Simulator::dcmi_preview_frame(self)
    }
}

impl Default for Simulator {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::debug_map::{LocalVar, LocalVarLocation};

    #[test]
    fn mcs51_call_stack_and_locals_roundtrip() {
        let mut sim = Simulator::new();
        // Fake 8051 stack: main (0x0040..0x005F) called worker (0x0080..0x00AF), return addr 0x0048 pushed (PCL=0x48, PCH=0x00)
        sim.write_register_or_mem(1, 0x81, 0x09); // SP = 0x09
        sim.write_register_or_mem(0, 0x08, 0x48); // PCL
        sim.write_register_or_mem(0, 0x09, 0x00); // PCH
        sim.write_register_or_mem(3, 0, 0x0084); // PC inside worker
                                                 // r6=0x34, r7=0x12 (bank 0)
        sim.write_register_or_mem(0, 0x06, 0x34);
        sim.write_register_or_mem(0, 0x07, 0x12);
        // direct local in IRAM 0x22 = 0xAB
        sim.write_register_or_mem(0, 0x22, 0xAB);

        let cdb = "\
L:G$main$0_0$0:40
L:XG$main$0_0$0:5F
L:G$worker$0_0$0:80
L:XG$worker$0_0$0:AF
L:C$demo.c$12$0_0$1:48
L:C$demo.c$24$0_0$1:84
S:Ldemo.worker$cnt$1_0$1({2}SI:U),R,0,0,[r6,r7]
S:Ldemo.worker$tmp$1_0$2({1}SC:U),E,0,0
L:Ldemo.worker$tmp$1_0$2:22
";
        sim.load_cdb(cdb);
        let stack = sim.get_call_stack_tsv();
        let rows: Vec<&str> = stack.lines().collect();
        assert_eq!(rows.len(), 2);
        assert!(rows[0].contains("\tworker\t4\tdemo.c\t24"));
        assert!(rows[1].contains("\tmain\t8\tdemo.c\t12"));

        let locals = sim.get_frame_locals_tsv(0);
        assert!(locals.contains("cnt\treg:[r6,r7]\t2\t1234\t0"));
        assert!(locals.contains("tmp\tiram:0x22\t1\tAB\t0"));
    }

    #[test]
    fn arm_and_riscv_call_stack_and_locals() {
        // ARM Cortex-M
        let mut arm = Simulator::new();
        arm.select_mcu("stm32f103c8t6").unwrap();
        arm.write_register_or_mem(0, 13, 0x2000_4FF0); // SP
        arm.write_register_or_mem(0, 14, 0x0800_0113); // LR -> 0x0800_0110 (Thumb)
        arm.write_register_or_mem(0, 0, 0xCAFE); // r0
        arm.write_register_or_mem(3, 0, 0x0800_0208); // PC
                                                      // stack slot fp-4 = 0x1234
        let fb_addr = 0x2000_4FF0u32 - 4;
        arm.write_register_or_mem(2, fb_addr, 0x34);
        arm.write_register_or_mem(2, fb_addr + 1, 0x12);
        {
            let dm = arm.debug_map_mut();
            dm.add_func_symbol("main", 0x0800_0100, 0x0800_0140);
            dm.add_func_symbol("callee", 0x0800_0200, 0x0800_0240);
            dm.add_local(LocalVar {
                name: "x".into(),
                func: "callee".into(),
                location: LocalVarLocation::Reg32(0),
                size: 4,
                is_param: true,
            });
            dm.add_local(LocalVar {
                name: "sum".into(),
                func: "callee".into(),
                location: LocalVarLocation::FbReg(-4),
                size: 2,
                is_param: false,
            });
            dm.finalize();
        }
        let arm_stack = arm.get_call_stack_tsv();
        assert!(arm_stack.contains("\tcallee\t8\t"));
        assert!(arm_stack.contains("\tmain\t16\t"));
        let arm_locals = arm.get_frame_locals_tsv(0);
        assert!(arm_locals.contains("x\tr0\t4\tCAFE\t1"));
        assert!(arm_locals.contains("sum\tfp-4\t2\t1234\t0"));

        // RISC-V RV32IMC
        let mut rv = Simulator::new();
        rv.select_mcu("esp32-c3").unwrap();
        let fp = 0x3FC8_2000u32;
        rv.write_register_or_mem(0, 2, fp - 16); // sp
        rv.write_register_or_mem(0, 8, fp); // s0/fp
        rv.write_register_or_mem(0, 1, 0x4200_0114); // ra -> 0x4200_0112
        rv.write_register_or_mem(0, 10, 0x55AA); // a0 (x10)
        rv.write_register_or_mem(3, 0, 0x4200_0204); // pc
        {
            let dm = rv.debug_map_mut();
            dm.add_func_symbol("app_main", 0x4200_0100, 0x4200_0180);
            dm.add_func_symbol("helper", 0x4200_0200, 0x4200_0280);
            dm.add_local(LocalVar {
                name: "arg0".into(),
                func: "helper".into(),
                location: LocalVarLocation::Reg32(10),
                size: 4,
                is_param: true,
            });
            dm.finalize();
        }
        let rv_stack = rv.get_call_stack_tsv();
        assert!(rv_stack.contains("\thelper\t4\t"));
        assert!(rv_stack.contains("\tapp_main\t18\t"));
        let rv_locals = rv.get_frame_locals_tsv(0);
        assert!(rv_locals.contains("arg0\tx10\t4\t55AA\t1"));
    }

    #[test]
    fn select_mcu_resets_clock_cross_arch_and_load_firmware_clears_debug_map() {
        let mut sim = Simulator::new();
        sim.set_clock_hz(11_059_200);
        sim.debug_map_mut()
            .add_func_symbol("old_sym", 0x0010, 0x0020);
        assert!(!sim.debug_map().is_empty());

        // Non-ELF load clears stale debug map
        sim.load_hex(":00000001FF\n").unwrap();
        assert!(sim.debug_map().is_empty());

        // Cross-arch switch clears old 8051 clock override
        sim.select_mcu("stm32f407zet6").unwrap();
        assert_eq!(sim.clock_hz, None);
    }

    #[test]
    fn prebuilt_tft_example_binaries_render_expected_pixels() {
        use pulse_core::display::{SpiTftBinding, TftController};

        let fw_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .expect("repo root")
            .join("examples/firmware");

        let px = |rgba: &[u8], w: usize, x: usize, y: usize| -> [u8; 4] {
            let o = (y * w + x) * 4;
            [rgba[o], rgba[o + 1], rgba[o + 2], rgba[o + 3]]
        };

        // 1. STM32F103 + ST7789 8-color bars
        {
            let bin = std::fs::read(fw_dir.join("stm32_st7789_bars.bin")).unwrap();
            let mut sim = Simulator::new();
            sim.select_mcu("stm32f103c8t6").unwrap();
            sim.load_firmware(FirmwareImage::RawBin {
                data: &bin,
                base_addr: 0x0800_0000,
            })
            .unwrap();
            sim.attach_tft(SpiTftBinding::new(
                1,
                Some(4),
                3,
                Some(2),
                Some(1),
                TftController::St7789.default_config(),
            ));
            sim.run_frame(8_000_000);
            let rgba = sim.tft_render_rgba().unwrap();
            assert_eq!(px(&rgba, 240, 15, 120), [255, 0, 0, 255]);
            assert_eq!(px(&rgba, 240, 105, 120), [0, 255, 0, 255]);
            assert_eq!(px(&rgba, 240, 165, 120), [0, 0, 255, 255]);
        }

        // 2. STM32F407 + ILI9341 FSMC
        {
            let bin = std::fs::read(fw_dir.join("stm32f407_ili9341_fsmc.bin")).unwrap();
            let mut sim = Simulator::new();
            sim.select_mcu("stm32f407zet6").unwrap();
            sim.load_firmware(FirmwareImage::RawBin {
                data: &bin,
                base_addr: 0x0800_0000,
            })
            .unwrap();
            sim.attach_tft(SpiTftBinding::new(
                0,
                None,
                0,
                None,
                None,
                TftController::Ili9341.default_config(),
            ));
            sim.run_frame(8_000_000);
            let rgba = sim.tft_render_rgba().unwrap();
            assert_eq!(px(&rgba, 240, 30, 70), [255, 0, 0, 255]);
            assert_eq!(px(&rgba, 240, 140, 70), [0, 255, 0, 255]);
        }

        // 3. STM32F030 + ST7735 gradient
        {
            let bin = std::fs::read(fw_dir.join("stm32f0_st7735_gradient.bin")).unwrap();
            let mut sim = Simulator::new();
            sim.select_mcu("stm32f030").unwrap();
            sim.load_firmware(FirmwareImage::RawBin {
                data: &bin,
                base_addr: 0x0800_0000,
            })
            .unwrap();
            sim.attach_tft(SpiTftBinding::new(
                1,
                Some(4),
                3,
                Some(2),
                None,
                TftController::St7735.default_config(),
            ));
            sim.run_frame(8_000_000);
            let rgba = sim.tft_render_rgba().unwrap();
            assert_eq!(px(&rgba, 128, 0, 0), [0, 0, 255, 255]);
            assert_eq!(px(&rgba, 128, 127, 159), [255, 255, 0, 255]);
        }

        // 4. ESP32-C3 + GC9A01 round dial (attach TFT BEFORE load_firmware to match UI order)
        {
            let bin = std::fs::read(fw_dir.join("esp32c3_gc9a01_dial.bin")).unwrap();
            let mut sim = Simulator::new();
            sim.select_mcu("esp32-c3").unwrap();
            sim.attach_tft(SpiTftBinding::new(
                2,
                Some(10),
                2,
                None,
                None,
                TftController::Gc9a01.default_config(),
            ));
            sim.load_firmware(FirmwareImage::RawBin {
                data: &bin,
                base_addr: 0x4200_0000,
            })
            .unwrap();
            sim.run_frame(8_000_000);
            let rgba = sim.tft_render_rgba().unwrap();
            // Corner clipped transparent
            assert_eq!(px(&rgba, 240, 0, 0)[3], 0);
            // Center amber hub (0xFD20 -> R=255, G=165, B=0)
            let center = px(&rgba, 240, 120, 120);
            assert_eq!(center[0], 255);
            assert!(center[1] > 150 && center[1] < 180);
            assert_eq!(center[2], 0);
            assert_eq!(center[3], 255);
            // Cyan ring at r=100 (x=220, y=120) -> 0x07FF (0, 255, 255)
            assert_eq!(px(&rgba, 240, 220, 120), [0, 255, 255, 255]);
        }
    }

    #[test]
    fn attached_tft_survives_reset_across_all_native_mcus() {
        use pulse_core::display::{SpiTftBinding, TftController};

        for mcu in ["stm32f030", "stm32f103c8t6", "stm32f407zet6", "esp32-c3"] {
            let mut sim = Simulator::new();
            sim.select_mcu(mcu).unwrap();
            sim.attach_tft(SpiTftBinding::new(
                1,
                Some(4),
                3,
                Some(2),
                None,
                TftController::St7789.default_config(),
            ));
            assert!(
                sim.tft_render_rgba().is_some(),
                "{mcu}: TFT must be attached before reset"
            );
            sim.reset();
            assert!(
                sim.tft_render_rgba().is_some(),
                "{mcu}: TFT must remain attached after reset()"
            );
        }
    }

    #[test]
    fn stm32f1_touch_paint_firmware_draws_on_tft_when_touched() {
        use pulse_core::display::{SpiTftBinding, TftController};

        let bin_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../examples/firmware/stm32f1_st7789_touch_paint.bin");
        let bin = std::fs::read(&bin_path).expect("touch paint firmware exists");

        let mut sim = Simulator::new();
        sim.select_mcu("stm32f103c8t6").unwrap();
        sim.attach_tft(SpiTftBinding::new(
            1,
            Some(4),
            3,
            Some(2),
            Some(1),
            TftController::St7789.default_config(),
        ));
        sim.load_firmware(FirmwareImage::RawBin {
            base_addr: 0x0800_0000,
            data: &bin,
        })
        .unwrap();
        sim.reset();

        // 运行初始化绘制调色板与深灰画布
        sim.run_frame(2_000_000);
        let fb0 = sim.tft_render_rgba().unwrap();
        let px_off = (120 * 240 + 120) * 4;
        let bg_rgb = [fb0[px_off], fb0[px_off + 1], fb0[px_off + 2]];
        assert_ne!(bg_rgb, [0, 255, 255], "initial canvas should not be cyan");

        // 模拟按下 (120, 120)：默认青色 (0x07FF -> RGB 0,255,255)
        let press_120 = ((1u32) << 24) | (120u32 << 12) | 120u32;
        sim.set_bus_device_param(0, "touch_packed", press_120 as f64);
        sim.run_frame(1_000_000);
        sim.set_bus_device_param(0, "touch_packed", ((120u32 << 12) | 120u32) as f64);
        let fb1 = sim.tft_render_rgba().unwrap();
        assert_eq!(
            &fb1[px_off..px_off + 3],
            &[0, 255, 255],
            "touching (120,120) should paint cyan brush stroke"
        );

        // 模拟极速单击红色色块 (17, 14)（同一帧内按下立刻抬起，无间隔周期），验证 pending_tap 锁存生效
        sim.set_bus_device_param(
            0,
            "touch_packed",
            (((1u32) << 24) | (17u32 << 12) | 14u32) as f64,
        );
        sim.set_bus_device_param(0, "touch_packed", ((17u32 << 12) | 14u32) as f64);
        sim.run_frame(1_000_000);
        // 在画板 (140, 140) 画点，必须为纯红色 (255, 0, 0)
        sim.set_bus_device_param(
            0,
            "touch_packed",
            (((1u32) << 24) | (140u32 << 12) | 140u32) as f64,
        );
        sim.run_frame(1_000_000);
        sim.set_bus_device_param(0, "touch_packed", ((140u32 << 12) | 140u32) as f64);
        let fb_red = sim.tft_render_rgba().unwrap();
        let px140 = (140 * 240 + 140) * 4;
        assert_eq!(
            &fb_red[px140..px140 + 3],
            &[255, 0, 0],
            "fast tap on red swatch (17,14) must select pure red brush"
        );

        // 模拟极速单击绿色色块 (50, 14)，在画板 (160, 160) 画出纯绿色 (0, 255, 0)
        sim.set_bus_device_param(
            0,
            "touch_packed",
            (((1u32) << 24) | (50u32 << 12) | 14u32) as f64,
        );
        sim.set_bus_device_param(0, "touch_packed", ((50u32 << 12) | 14u32) as f64);
        sim.run_frame(1_000_000);
        sim.set_bus_device_param(
            0,
            "touch_packed",
            (((1u32) << 24) | (160u32 << 12) | 160u32) as f64,
        );
        sim.run_frame(1_000_000);
        let fb_green = sim.tft_render_rgba().unwrap();
        let px160 = (160 * 240 + 160) * 4;
        assert_eq!(
            &fb_green[px160..px160 + 3],
            &[0, 255, 0],
            "fast tap on green swatch (50,14) must select pure green brush"
        );

        // 点击右上角清屏区 (220, 10)，画布应恢复背景色
        let press_clear = ((1u32) << 24) | (220u32 << 12) | 10u32;
        sim.set_bus_device_param(0, "touch_packed", press_clear as f64);
        sim.run_frame(2_000_000);
        let fb2 = sim.tft_render_rgba().unwrap();
        assert_eq!(
            &fb2[px_off..px_off + 3],
            &bg_rgb,
            "touching clear button should restore canvas background"
        );
    }

    #[test]
    fn stm32f407_phase4_and_timing_ui_helpers_roundtrip() {
        let mut sim = Simulator::new();
        sim.select_mcu("stm32f407zet6").unwrap();

        assert!(!sim.cycle_accurate_timing());
        sim.set_cycle_accurate_timing(true);
        assert!(sim.cycle_accurate_timing());
        sim.set_cycle_accurate_timing(false);

        assert_eq!(
            sim.configure_eth_lan(true).unwrap(),
            "virtual-lan:192.168.1.1"
        );
        assert!(sim.list_loaded_plugins_json().contains("\"kind\":\"eth\""));
        assert_eq!(sim.configure_eth_lan(false).unwrap(), "off");

        let sd_summary = sim.configure_sd_image(Some(Vec::new())).unwrap();
        assert!(sd_summary.contains("size=1024KB"));
        let exported = sim.export_sd_image().unwrap();
        assert_eq!(exported.len(), 1024 * 1024);
        assert_eq!(sim.configure_sd_image(None).unwrap(), "off");

        assert_eq!(sim.configure_usb_host("cdc").unwrap(), "cdc");
        sim.usb_host_write(b"hi");
        assert!(sim.usb_host_take_rx().is_empty());
        assert_eq!(sim.configure_usb_host("off").unwrap(), "off");

        assert_eq!(
            sim.configure_camera_bars(16, 8, "ov2640").unwrap(),
            "bars:16x8"
        );
        assert!(sim.dcmi_trigger_capture());
        let frame = sim.dcmi_preview_frame();
        assert_eq!(frame.len(), 4 + 16 * 8 * 4);
        assert_eq!(u16::from_le_bytes([frame[0], frame[1]]), 16);
        assert_eq!(u16::from_le_bytes([frame[2], frame[3]]), 8);
        sim.detach_camera();
        assert!(sim.dcmi_preview_frame().is_empty());
    }
}
