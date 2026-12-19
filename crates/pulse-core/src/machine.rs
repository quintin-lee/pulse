use crate::arch::{McuProfile, PinLevel};
use crate::bus::BusSystem;
use crate::debug_map::{DebugMap, SourceLoc, SourceStepMode};
use crate::firmware::{FirmwareError, FirmwareImage, HexError};

/// 运行结果状态
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunStatus {
    BudgetReached,
    BreakpointHit(u32),
    Fault(u32),
    Halted,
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

impl RunStatus {
    pub const fn as_status_byte(&self) -> u8 {
        match self {
            RunStatus::BudgetReached => 0,
            RunStatus::BreakpointHit(_) => 1,
            RunStatus::Fault(_) => 2,
            RunStatus::Halted => 3,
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
    fn set_port_external_in(&mut self, port: u8, value: u8);
    fn set_port_keypad_mask(&mut self, port: u8, mask: u16);

    /// 通用单引脚电平/模拟电压输入（适用于 8051 P0..P3 / STM32 PA..PE / ESP32 GPIO0..48）
    fn set_pin_input(&mut self, _pin_id: u16, _level: PinLevel) {}

    fn uart_inject_rx(&mut self, byte: u8) -> bool;
    fn read_memory(&self, space: u8, addr: u32, len: u32) -> Vec<u8>;
    fn write_register_or_mem(&mut self, space: u8, addr: u32, value: u32);
    fn disassemble_tsv(&self, start_pc: u32, count: usize) -> String;

    /// 导出 Wire v2 二进制帧
    fn pack_frame_v2(&mut self, last_status: u8) -> Vec<u8>;

    /// 导出前端兼容帧（8051 默认保持 Wire v1 404B，其余架构返回 Wire v2）
    fn pack_frame(&mut self, last_status: u8) -> Vec<u8> {
        self.pack_frame_v2(last_status)
    }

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
}

/// 统一仿真会话门面（同时抽象同步纯 Rust `Simulator` 与桌面端异步 `QemuSession`）
pub trait SimSession: Send {
    fn profile(&self) -> &'static McuProfile;
    fn profile_json(&self) -> String;
    fn select_mcu(&mut self, model_id: &str) -> Result<&'static McuProfile, String>;
    fn load_firmware(&mut self, image: FirmwareImage<'_>) -> Result<usize, FirmwareError>;
    fn load_hex(&mut self, hex: &str) -> Result<usize, HexError>;
    fn reset(&mut self);
    fn step(&mut self) -> u8;
    fn run_frame(&mut self, budget: u64) -> u8;
    fn step_source(&mut self, mode: SourceStepMode, max_ins: usize) -> u8;
    fn take_frame(&mut self) -> Vec<u8>;
    fn take_frame_v2(&mut self) -> Vec<u8>;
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
    fn set_port_external_in(&mut self, port: u8, value: u8);
    fn set_port_keypad_mask(&mut self, port: u8, mask: u16);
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

    fn is_async_session(&self) -> bool {
        false
    }
}
