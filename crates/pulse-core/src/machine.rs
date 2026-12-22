use crate::arch::{McuProfile, PinLevel};
use crate::bus::{BusPeripheral, BusSystem};
use crate::debug_map::{DebugMap, SourceLoc, SourceStepMode};
use crate::display::{SpiTftBinding, TftDirtyRect};
use crate::ext_bus::{
    BlockStorageBackend, CameraSource, CanNode, EthBackend, PinDevice32, SpiSlave, UartDevice,
    UsbHostBackend,
};
use crate::firmware::{FirmwareError, FirmwareImage, HexError};
use crate::i2c_bus::I2cSlave;
use crate::plugin::PluginSlotSummary;

/// 运行结果状态
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunStatus {
    BudgetReached,
    BreakpointHit(u32),
    Fault(u32),
    Halted,
    SemihostExit(i32),
}

/// 硬件数据观察点类型（对应 GDB RSP Z2/Z3/Z4）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WatchpointKind {
    Write,
    Read,
    Access,
}

/// 命中的数据观察点信息
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WatchpointHit {
    pub kind: WatchpointKind,
    pub addr: u32,
}

/// 跨架构复用的硬件数据观察点表与命中槽（供 ARM Cortex-M / RISC-V 内核共享）
#[derive(Debug, Default, Clone)]
pub struct WatchpointTable {
    entries: Vec<(u32, u32, WatchpointKind)>,
    hit: Option<WatchpointHit>,
}

impl WatchpointTable {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn clear_hit(&mut self) {
        self.hit = None;
    }

    pub fn set(&mut self, addr: u32, len: u32, kind: WatchpointKind, enabled: bool) -> bool {
        let wp = (addr, len.max(1), kind);
        if enabled {
            if !self.entries.contains(&wp) {
                self.entries.push(wp);
            }
        } else {
            self.entries.retain(|x| *x != wp);
        }
        true
    }

    #[inline(always)]
    pub fn check(&mut self, addr: u32, size: u32, is_write: bool) {
        if self.entries.is_empty() || self.hit.is_some() {
            return;
        }
        let acc_end = addr.saturating_add(size.max(1));
        for &(wp_addr, wp_len, wp_kind) in &self.entries {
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
                self.hit = Some(WatchpointHit {
                    kind: wp_kind,
                    addr: wp_addr,
                });
                return;
            }
        }
    }

    #[inline(always)]
    pub fn has_hit(&self) -> bool {
        self.hit.is_some()
    }

    pub fn take_hit(&mut self) -> Option<WatchpointHit> {
        self.hit.take()
    }
}

/// 调用栈帧（供前后端 Call Stack 视图与帧切换使用）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CallFrame {
    pub pc: u32,
    pub sp: u32,
    pub func: String,
    pub offset: u32,
    pub file: String,
    pub line: u32,
}

/// 局部变量 / 形参实时求值结果
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalVarValue {
    pub name: String,
    pub location: String,
    pub size: u8,
    pub value: Option<u32>,
    pub is_param: bool,
}

impl RunStatus {
    pub const fn as_status_byte(&self) -> u8 {
        match self {
            RunStatus::BudgetReached => 0,
            RunStatus::BreakpointHit(_) => 1,
            RunStatus::Fault(_) => 2,
            RunStatus::Halted => 3,
            RunStatus::SemihostExit(_) => 4,
        }
    }
}

/// 架构无关的 32 位 MCU 内核抽象。
/// 8051 / ARM Cortex-M / RISC-V RV32IMC 等自研仿真内核均实现本 trait。
pub trait McuCore: Send {
    fn profile(&self) -> &'static McuProfile;
    fn reset(&mut self);
    fn load_firmware(&mut self, image: FirmwareImage<'_>) -> Result<usize, FirmwareError>;

    fn load_hex(&mut self, hex: &str) -> Result<usize, HexError> {
        match self.load_firmware(FirmwareImage::IntelHex(hex)) {
            Ok(n) => Ok(n),
            Err(FirmwareError::Hex(e)) => Err(e),
            Err(_) => Err(HexError::InvalidFormat(1)),
        }
    }

    fn pc(&self) -> u32;
    fn total_cycles(&self) -> u64;
    fn begin_step_frame(&mut self);
    fn step(&mut self) -> u8;
    fn run_cycles(&mut self, budget: u64) -> RunStatus;
    fn step_source(&mut self, dbg: &DebugMap, mode: SourceStepMode, max_ins: usize) -> RunStatus;
    fn set_breakpoint(&mut self, addr: u32, enabled: bool);
    fn has_breakpoint(&self, addr: u32) -> bool;
    fn set_watchpoint(
        &mut self,
        _addr: u32,
        _len: u32,
        _kind: WatchpointKind,
        _enabled: bool,
    ) -> bool {
        false
    }
    fn take_watchpoint_hit(&mut self) -> Option<WatchpointHit> {
        None
    }

    /// 兼容 8051 端口式外部电平输入；32 位核可使用 `set_pin_input`
    fn set_port_external_in(&mut self, _port: u8, _value: u8) {}
    fn set_port_keypad_mask(&mut self, _port: u8, _mask: u16) {}

    /// 通用单引脚电平/模拟电压输入（适用于 8051 P0..P3 / STM32 PA..PE / ESP32 GPIO0..48）
    fn set_pin_input(&mut self, _pin_id: u16, _level: PinLevel) {}

    fn uart_inject_rx(&mut self, byte: u8) -> bool;
    fn read_memory(&self, space: u8, addr: u32, len: u32) -> Vec<u8>;
    fn write_register_or_mem(&mut self, space: u8, addr: u32, value: u32);
    fn disassemble_tsv(&self, start_pc: u32, count: usize) -> String;

    /// 解析当前调用栈（默认返回仅包含当前 PC 的顶帧）
    fn call_stack(&self, dbg: &DebugMap, _max_depth: usize) -> Vec<CallFrame> {
        vec![dbg.make_call_frame(self.pc(), 0)]
    }

    /// 读取指定调用帧所属函数的局部变量实时值
    fn frame_locals(&self, _dbg: &DebugMap, _frame_idx: usize) -> Vec<LocalVarValue> {
        Vec::new()
    }

    /// 导出前端统一二进制帧（全架构均为 Wire v2 `"P2"`）
    fn pack_frame(&mut self, last_status: u8) -> Vec<u8>;

    /// 晶振/主频（Hz），供外设微秒时序换算
    fn set_clock_hz(&mut self, hz: u32);
    fn set_bus_devices(&mut self, _spec: &str) {}
    fn set_bus_device_param(&mut self, _index: usize, _key: &str, _value: f64) {}
    fn bus_device_state(&mut self, _index: usize) -> String {
        String::new()
    }
    fn take_bus(&mut self) -> Option<Box<BusSystem>> {
        None
    }
    fn install_bus(&mut self, _bus: Option<Box<BusSystem>>) {}

    /// 运行时挂载引脚级开漏总线外设插件（默认仅 MCS-51 内核支持）
    fn attach_bus_peripheral(&mut self, _dev: Box<dyn BusPeripheral>) -> Result<usize, String> {
        Err(format!(
            "当前架构 {} 不支持引脚级总线外设插件",
            self.profile().arch.as_str()
        ))
    }

    /// 运行时挂载硬件 I2C 从机插件（默认 ARM Cortex-M / RISC-V 内核支持）
    fn attach_i2c_slave(&mut self, _slave: Box<dyn I2cSlave>) -> Result<usize, String> {
        Err(format!(
            "当前架构 {} 不支持硬件 I2C 从机插件",
            self.profile().arch.as_str()
        ))
    }

    /// 运行时挂载硬件 SPI 从机插件（ABI v2）
    fn attach_spi_slave(&mut self, _slave: Box<dyn SpiSlave>) -> Result<usize, String> {
        Err(format!(
            "当前架构 {} 不支持硬件 SPI 从机插件",
            self.profile().arch.as_str()
        ))
    }

    /// 运行时挂载硬件 UART 外设插件（ABI v2）
    fn attach_uart_device(&mut self, _dev: Box<dyn UartDevice>) -> Result<usize, String> {
        Err(format!(
            "当前架构 {} 不支持硬件 UART 外设插件",
            self.profile().arch.as_str()
        ))
    }

    /// 运行时挂载虚拟 CAN 节点插件（ABI v2）
    fn attach_can_node(&mut self, _node: Box<dyn CanNode>) -> Result<usize, String> {
        Err(format!(
            "当前架构 {} 不支持 CAN 节点插件",
            self.profile().arch.as_str()
        ))
    }

    /// 运行时挂载 32 位通用引脚外设插件（ABI v2）
    fn attach_pin_device32(&mut self, _dev: Box<dyn PinDevice32>) -> Result<usize, String> {
        Err(format!(
            "当前架构 {} 不支持 32 位引脚外设插件",
            self.profile().arch.as_str()
        ))
    }

    /// 运行时挂载以太网 L2 帧后端（虚拟 LAN 应答器 / UDP 桥接）
    fn attach_eth_backend(&mut self, _backend: Box<dyn EthBackend>) -> Result<(), String> {
        Err(format!(
            "当前架构 {} 不支持以太网后端插件",
            self.profile().arch.as_str()
        ))
    }

    /// 运行时挂载 SDIO 块存储后端（持久化磁盘镜像等）
    fn attach_block_storage(
        &mut self,
        _storage: Box<dyn BlockStorageBackend>,
    ) -> Result<(), String> {
        Err(format!(
            "当前架构 {} 不支持 SDIO 块存储后端",
            self.profile().arch.as_str()
        ))
    }

    /// 运行时挂载虚拟 USB 主机后端（自动枚举 / CDC-ACM / HID / MSC BOT）
    fn attach_usb_host(&mut self, _host: Box<dyn UsbHostBackend>) -> Result<(), String> {
        Err(format!(
            "当前架构 {} 不支持 USB 主机后端",
            self.profile().arch.as_str()
        ))
    }

    /// 运行时挂载 DCMI 数字摄像头图像源（RGB565）
    fn attach_camera_source(&mut self, _camera: Box<dyn CameraSource>) -> Result<(), String> {
        Err(format!(
            "当前架构 {} 不支持 DCMI 摄像头图像源",
            self.profile().arch.as_str()
        ))
    }

    fn set_cycle_accurate_timing(&mut self, _enabled: bool) {}
    fn cycle_accurate_timing(&self) -> bool {
        false
    }
    fn detach_eth_backend(&mut self) {}
    fn detach_block_storage(&mut self) {}
    fn detach_usb_host(&mut self) {}
    fn detach_camera_source(&mut self) {}
    fn export_sd_image(&self) -> Option<Vec<u8>> {
        None
    }
    fn usb_host_write(&mut self, _data: &[u8]) {}
    fn usb_host_take_rx(&mut self) -> Vec<u8> {
        Vec::new()
    }
    fn dcmi_trigger_capture(&mut self) -> bool {
        false
    }
    /// 返回 `[w: u16 LE, h: u16 LE] + RGBA8888` 预览帧字节；无图像返回空数组
    fn dcmi_preview_frame(&self) -> Vec<u8> {
        Vec::new()
    }

    /// 清空所有通过插件机制动态挂载的外设
    fn clear_plugins(&mut self) {}

    /// 返回当前已挂载插件摘要列表
    fn loaded_plugins(&self) -> Vec<PluginSlotSummary> {
        Vec::new()
    }

    fn attach_tft(&mut self, _binding: SpiTftBinding) {}
    fn detach_tft(&mut self) {}
    fn tft_info(&self) -> Option<(u16, u16, bool)> {
        None
    }
    fn take_tft_dirty_rgba(&mut self) -> Option<(TftDirtyRect, Vec<u8>)> {
        None
    }
    fn tft_render_rgba(&self) -> Option<Vec<u8>> {
        None
    }

    fn set_semihosting(&mut self, _enabled: bool) {}
    fn take_semihost_output(&mut self) -> Vec<u8> {
        Vec::new()
    }
    fn semihost_exit_code(&self) -> Option<i32> {
        None
    }
}

/// 统一仿真会话门面（同时抽象同步纯 Rust `Simulator` 与桌面端异步 `QemuSession`）
pub trait SimSession: Send {
    fn profile(&self) -> &'static McuProfile;
    fn profile_json(&self) -> String;
    fn select_mcu(&mut self, model_id: &str) -> Result<&'static McuProfile, String>;
    fn load_firmware(&mut self, image: FirmwareImage<'_>) -> Result<usize, FirmwareError>;
    fn load_hex(&mut self, hex: &str) -> Result<usize, HexError> {
        match self.load_firmware(FirmwareImage::IntelHex(hex)) {
            Ok(n) => Ok(n),
            Err(FirmwareError::Hex(e)) => Err(e),
            Err(_) => Err(HexError::InvalidFormat(1)),
        }
    }
    fn reset(&mut self);
    fn step(&mut self) -> u8;
    fn run_frame(&mut self, budget: u64) -> u8;
    fn step_source(&mut self, mode: SourceStepMode, max_ins: usize) -> u8;
    fn take_frame(&mut self) -> Vec<u8>;
    /// 无副作用读取当前帧快照（不排空异步会话的待消费事件）
    fn peek_frame(&mut self) -> Vec<u8> {
        self.take_frame()
    }
    fn read_memory(&self, space: u8, addr: u32, len: u32) -> Vec<u8>;
    fn write_register_or_mem(&mut self, space: u8, addr: u32, value: u32);
    fn disassemble(&self, start_pc: u32, count: usize) -> String;
    fn load_cdb(&mut self, cdb: &str);
    fn clear_debug_map(&mut self);
    fn debug_map(&self) -> &DebugMap;
    fn debug_map_mut(&mut self) -> &mut DebugMap;
    fn lookup_pc(&self, pc: u32) -> Option<&SourceLoc>;
    fn toggle_source_breakpoint(&mut self, file: &str, line: u32, enabled: bool) -> Option<u32>;
    fn get_globals_tsv(&self) -> String;
    /// 返回调用栈 TSV：`pc_hex\tsp_hex\tfunc\toffset\tfile\tline`
    fn get_call_stack_tsv(&self) -> String {
        String::new()
    }
    /// 返回指定帧局部变量 TSV：`name\tlocation\tsize\tvalue_hex_or_empty\tis_param`
    fn get_frame_locals_tsv(&self, _frame_idx: usize) -> String {
        String::new()
    }
    fn set_breakpoint(&mut self, addr: u32, enabled: bool);
    fn set_watchpoint(
        &mut self,
        _addr: u32,
        _len: u32,
        _kind: WatchpointKind,
        _enabled: bool,
    ) -> bool {
        false
    }
    fn take_watchpoint_hit(&mut self) -> Option<WatchpointHit> {
        None
    }
    fn set_port_external_in(&mut self, _port: u8, _value: u8) {}
    fn set_port_keypad_mask(&mut self, _port: u8, _mask: u16) {}
    fn set_pin_input(&mut self, pin_id: u16, level: PinLevel);
    fn uart_rx_bytes(&mut self, bytes: &[u8]) -> usize;
    fn rom_bytes(&self) -> usize;
    fn pc(&self) -> u32;
    fn total_cycles(&self) -> u64;
    fn last_status(&self) -> u8;
    fn set_clock_hz(&mut self, hz: u32);
    fn set_bus_devices(&mut self, spec: &str);
    fn set_bus_device_param(&mut self, index: usize, key: &str, value: f64);
    fn bus_device_state(&mut self, index: usize) -> String;

    fn load_declarative_plugin(&mut self, _manifest_json: &str) -> Result<String, String> {
        Err("当前会话不支持声明式外设插件".into())
    }
    fn load_native_plugin(&mut self, _path: &str, _spec: &str) -> Result<String, String> {
        Err("当前会话不支持原生动态库外设插件".into())
    }
    fn list_loaded_plugins_json(&self) -> String {
        "[]".into()
    }
    fn clear_plugins(&mut self) {}

    fn is_async_session(&self) -> bool {
        false
    }

    /// 暂停异步会话（如 QEMU），原生同步会话默认为空操作
    fn pause(&mut self) {}

    /// 绑定 SPI 彩色 TFT 显示屏（ST7789/ILI9341/ST7735/GC9A01）
    fn attach_tft(&mut self, _binding: SpiTftBinding) {}

    /// 解绑当前 TFT 显示屏
    fn detach_tft(&mut self) {}

    /// 返回当前 TFT 几何信息 `(width, height, round)`
    fn tft_info(&self) -> Option<(u16, u16, bool)> {
        None
    }

    /// 取出并清除当前 TFT 脏矩形 RGBA8888 像素数据
    fn take_tft_dirty_rgba(&mut self) -> Option<(TftDirtyRect, Vec<u8>)> {
        None
    }

    /// 渲染当前 TFT 全屏 RGBA8888 像素数据
    fn tft_render_rgba(&self) -> Option<Vec<u8>> {
        None
    }

    fn set_semihosting(&mut self, _enabled: bool) {}
    fn take_semihost_output(&mut self) -> Vec<u8> {
        Vec::new()
    }
    fn semihost_exit_code(&self) -> Option<i32> {
        None
    }

    fn set_cycle_accurate_timing(&mut self, _enabled: bool) {}
    fn cycle_accurate_timing(&self) -> bool {
        false
    }
    fn configure_eth_lan(&mut self, _enabled: bool) -> Result<String, String> {
        Err("当前会话不支持以太网虚拟 LAN".into())
    }
    fn configure_sd_image(&mut self, _data: Option<Vec<u8>>) -> Result<String, String> {
        Err("当前会话不支持 SDIO 镜像挂载".into())
    }
    fn export_sd_image(&self) -> Option<Vec<u8>> {
        None
    }
    fn configure_usb_host(&mut self, _mode: &str) -> Result<String, String> {
        Err("当前会话不支持虚拟 USB 主机".into())
    }
    fn usb_host_write(&mut self, _data: &[u8]) {}
    fn usb_host_take_rx(&mut self) -> Vec<u8> {
        Vec::new()
    }
    fn configure_camera_bars(
        &mut self,
        _width: u16,
        _height: u16,
        _sensor: &str,
    ) -> Result<String, String> {
        Err("当前会话不支持 DCMI 摄像头".into())
    }
    fn configure_camera_ppm(&mut self, _ppm_bytes: &[u8], _sensor: &str) -> Result<String, String> {
        Err("当前会话不支持 DCMI 摄像头".into())
    }
    fn detach_camera(&mut self) {}
    fn dcmi_trigger_capture(&mut self) -> bool {
        false
    }
    fn dcmi_preview_frame(&self) -> Vec<u8> {
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn watchpoint_table_matches_kind_and_overlap() {
        let mut wps = WatchpointTable::new();
        assert!(wps.set(0x2000_0010, 4, WatchpointKind::Write, true));
        wps.check(0x2000_0010, 4, false);
        assert!(!wps.has_hit());

        // Partial overlap at high byte triggers write watchpoint
        wps.check(0x2000_0013, 2, true);
        assert!(wps.has_hit());
        assert_eq!(
            wps.take_hit(),
            Some(WatchpointHit {
                kind: WatchpointKind::Write,
                addr: 0x2000_0010
            })
        );
        assert!(!wps.has_hit());

        // Read & Access watchpoints, plus clear_hit and removal
        assert!(wps.set(0x2000_0020, 0, WatchpointKind::Access, true));
        wps.check(0x2000_0020, 1, false);
        assert!(wps.has_hit());
        wps.clear_hit();
        assert!(!wps.has_hit());
        assert!(wps.set(0x2000_0020, 1, WatchpointKind::Access, false));
        wps.check(0x2000_0020, 1, false);
        assert!(!wps.has_hit());
    }
}
