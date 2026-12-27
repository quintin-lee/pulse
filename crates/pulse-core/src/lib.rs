pub mod arch;
pub mod at24c02;
pub mod bus;
pub mod camera;
pub mod debug_map;
pub mod display;
pub mod eth_lan;
pub mod events;
pub mod ext_bus;
pub mod firmware;
pub mod gdb_rsp;
pub mod i2c_bus;
pub mod machine;
pub mod plugin;
pub mod replay;
pub mod rtt;
pub mod scheduler;
pub mod semihost;
pub mod usb_host;
pub mod wire;

pub use arch::{
    ArchFeatures, ArmCmFeatures, ClockMode, Mcs51Features, McuArch, McuProfile, PinLevel,
    Riscv32Features, RuntimeEngine, SfrDesc, XtensaFeatures, BASE_8051_SFRS,
};
pub use at24c02::At24c02Core;
pub use bus::{BusDevice, BusPeripheral, BusSystem, PinRef};
pub use camera::{
    parse_ppm_p6_to_rgb565, CameraSensorModel, ColorBarCamera, SccbCameraSlave, StaticRgb565Camera,
};
pub use debug_map::{DebugMap, FuncSymbol, GlobalVar, MemSpace, SourceLoc, SourceStepMode};
pub use display::{MipiDcsDisplay, SpiTftBinding, TftConfig, TftController, TftDirtyRect};
pub use eth_lan::VirtualLanResponder;
pub use events::{EventKind, EventV2, EventV2Buffer};
pub use ext_bus::{
    BlockStorageBackend, CameraSource, CanBusFrame, CanNode, DeclarativeCanNode,
    DeclarativeSpiSlave, DeclarativeUartDevice, EthBackend, PinDevice32, SpiSlave, UartDevice,
    UsbHostBackend, UsbHostPacket,
};
pub use firmware::{
    load_intel_hex, load_intel_hex_into_region, FirmwareError, FirmwareImage, HexError,
};
pub use i2c_bus::{At24c02Slave, Cst816sSlave, I2cSlave, I2cSlaveBus, Lm75Slave};
pub use machine::{McuCore, RunStatus, SimSession, WatchpointHit, WatchpointKind, WatchpointTable};
pub use plugin::{
    parse_declarative_plugin_json, DeclarativeI2cSlave, DeclarativePinDevice, DeclarativePlugin,
    PluginSlotSummary,
};
pub use rtt::RttMonitor;
pub use scheduler::EventScheduler;
pub use semihost::{handle_semihost_call, SemihostState};
pub use usb_host::{UsbEnumStage, UsbHostClass, VirtualUsbHost};
pub use wire::{decode_wire_v2, is_wire_v2, TlvType, WireV2Builder, WireV2Decoded, WireV2Header};
