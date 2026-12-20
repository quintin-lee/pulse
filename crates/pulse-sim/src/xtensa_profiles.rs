use pulse_core::arch::{
    ArchFeatures, ClockMode, McuArch, McuProfile, RuntimeEngine, XtensaFeatures,
};

pub static PROFILE_ESP32_DEVKITC: McuProfile = McuProfile {
    id: "esp32-devkitc-v4",
    name: "ESP32 DevKitC v4 (Xtensa LX6)",
    vendor: "Espressif",
    arch: McuArch::Xtensa,
    runtime_engine: RuntimeEngine::Qemu,
    family: "ESP32",
    description:
        "Xtensa LX6 双核 240MHz, 4MB SPI Flash, 520KB SRAM, 40 GPIO, OpenETH + Virtual Wi-Fi (仅桌面 QEMU)",
    default_clock_hz: 240_000_000,
    clock_mode: ClockMode::T1,
    flash_base: 0x3F40_0000,
    ram_base: 0x3FFB_0000,
    rom_size: 4 * 1024 * 1024,
    iram_size: 520 * 1024,
    xram_size: 0,
    has_external_bus: false,
    port_count: 5,
    pin_count: 40,
    irq_count: 32,
    supports_wifi: true,
    features: ArchFeatures::Xtensa(XtensaFeatures {
        dual_core: true,
        has_openeth: true,
        has_psram: false,
    }),
    extra_sfrs: &[],
};

pub static PROFILE_ESP32_S3: McuProfile = McuProfile {
    id: "esp32-s3-devkitc",
    name: "ESP32-S3 DevKitC (Xtensa LX7)",
    vendor: "Espressif",
    arch: McuArch::Xtensa,
    runtime_engine: RuntimeEngine::Qemu,
    family: "ESP32-S3",
    description:
        "Xtensa LX7 双核 240MHz, 8MB SPI Flash, 512KB SRAM, 49 GPIO, Virtual Wi-Fi (仅桌面 QEMU)",
    default_clock_hz: 240_000_000,
    clock_mode: ClockMode::T1,
    flash_base: 0x3C00_0000,
    ram_base: 0x3FC8_8000,
    rom_size: 8 * 1024 * 1024,
    iram_size: 512 * 1024,
    xram_size: 0,
    has_external_bus: false,
    port_count: 7,
    pin_count: 49,
    irq_count: 32,
    supports_wifi: true,
    features: ArchFeatures::Xtensa(XtensaFeatures {
        dual_core: true,
        has_openeth: false,
        has_psram: true,
    }),
    extra_sfrs: &[],
};
