pub mod arch;
pub mod bus;
pub mod debug_map;
pub mod events;
pub mod firmware;
pub mod i2c_bus;
pub mod machine;
pub mod scheduler;
pub mod wire;

pub use arch::{
    ClockMode, McuArch, McuFeatures, McuProfile, PinLevel, RuntimeEngine, SfrDesc, BASE_8051_SFRS,
};
pub use debug_map::{DebugMap, FuncSymbol, GlobalVar, MemSpace, SourceLoc, SourceStepMode};
pub use events::{EventKind, EventRingBuffer, EventV2, EventV2Buffer, SimEvent};
pub use firmware::{
    load_intel_hex, load_intel_hex_into_region, FirmwareError, FirmwareImage, HexError,
};
pub use i2c_bus::{At24c02Slave, I2cSlaveBus, Lm75Slave};
pub use machine::{McuCore, RunStatus, SimSession};
pub use scheduler::EventScheduler;
pub use wire::{decode_wire_v2, is_wire_v2, TlvType, WireV2Builder, WireV2Decoded, WireV2Header};
