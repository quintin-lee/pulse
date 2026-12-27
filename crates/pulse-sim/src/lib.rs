pub mod machine;
pub mod mcu_profile;
pub mod plugin_loader;
pub mod xtensa_profiles;

pub use pulse_core::bus;
pub use pulse_core::camera;
pub use pulse_core::debug_map;
pub use pulse_core::display;
pub use pulse_core::eth_lan;
pub use pulse_core::events;
pub use pulse_core::ext_bus;
pub use pulse_core::firmware as loader;
pub use pulse_core::gdb_rsp;
pub use pulse_core::i2c_bus;
pub use pulse_core::plugin;
pub use pulse_core::replay;
pub use pulse_core::rtt;
pub use pulse_core::scheduler;
pub use pulse_core::semihost;
pub use pulse_core::usb_host;
pub use pulse_core::wire as wire_v2;
pub use pulse_mcs51::{cpu, disasm, interrupt, memory, opcodes, timers, uart, wire};

pub use camera::{
    parse_ppm_p6_to_rgb565, CameraSensorModel, ColorBarCamera, SccbCameraSlave, StaticRgb565Camera,
};
pub use cpu::Mcu;
pub use debug_map::{DebugMap, FuncSymbol, GlobalVar, MemSpace, SourceLoc, SourceStepMode};
pub use display::{MipiDcsDisplay, SpiTftBinding, TftConfig, TftController, TftDirtyRect};
pub use eth_lan::VirtualLanResponder;
pub use events::{EventKind, EventV2};
pub use ext_bus::MemBlockStorage;
pub use loader::{FirmwareError, FirmwareImage, HexError};
pub use machine::{
    create_mcu_core, McuCore, RunStatus, SimSession, Simulator, WatchpointHit, WatchpointKind,
};
pub use mcu_profile::{
    find_mcu_profile, profiles_json, ArchFeatures, ArmCmFeatures, ClockMode, Mcs51Features,
    McuArch, McuProfile, PinLevel, Riscv32Features, RuntimeEngine, SfrDesc, XtensaFeatures,
    MCU_PROFILES,
};
pub use usb_host::{UsbEnumStage, UsbHostClass, VirtualUsbHost};
