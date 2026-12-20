pub use pulse_arm_cm::profiles::{
    find_arm_cm_profile, ARM_CM_PROFILES, PROFILE_STM32F030, PROFILE_STM32F103C8T6,
    PROFILE_STM32F407ZET6,
};
pub use pulse_core::arch::{
    ClockMode, McuArch, McuFeatures, McuProfile, PinLevel, RuntimeEngine, SfrDesc, BASE_8051_SFRS,
};

pub static PROFILE_ESP32_DEVKITC: McuProfile = McuProfile {
    id: "esp32-devkitc-v4",
    name: "ESP32 DevKitC v4 (Xtensa LX6)",
    vendor: "Espressif",
    arch: McuArch::Xtensa,
    runtime_engine: RuntimeEngine::Qemu,
    family: "ESP32",
    description: "Xtensa LX6 双核 240MHz, 4MB SPI Flash, 520KB SRAM, 40 GPIO, OpenETH + Virtual Wi-Fi (仅桌面 QEMU)",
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
    features: McuFeatures {
        has_timer2: true,
        has_upper_iram: false,
        has_auxr: false,
        has_1t_timers: true,
        has_wdt: true,
        has_dual_dptr: false,
    },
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
    features: McuFeatures {
        has_timer2: true,
        has_upper_iram: false,
        has_auxr: false,
        has_1t_timers: true,
        has_wdt: true,
        has_dual_dptr: false,
    },
    extra_sfrs: &[],
};
pub use pulse_mcs51::profiles::{
    find_mcs51_profile, MCS51_PROFILES, PROFILE_AT89C51, PROFILE_AT89C52, PROFILE_GENERIC_8052,
    PROFILE_STC12C2052AD, PROFILE_STC12C5A60S2, PROFILE_STC15F2K60S2, PROFILE_STC89C516RDP,
    PROFILE_STC89C51RC, PROFILE_STC89C52RC, PROFILE_STC89C52RC_6T, PROFILE_STC8A8K64D4,
    PROFILE_STC8G1K08, PROFILE_STC8H8K64U, PROFILE_STC90C516RDP, STC12_EXTRA_SFRS,
    STC12_NO_T2_EXTRA_SFRS, STC89_EXTRA_SFRS, TIMER2_SFRS,
};
pub use pulse_riscv::profiles::{find_riscv_profile, PROFILE_ESP32_C3, RISCV_PROFILES};

/// 全部内置 MCU 型号静态注册表（单点真源，后续按架构拼接扩充）
pub static MCU_PROFILES: &[McuProfile] = &[
    PROFILE_STC89C51RC,
    PROFILE_STC89C52RC,
    PROFILE_STC89C52RC_6T,
    PROFILE_STC89C516RDP,
    PROFILE_STC90C516RDP,
    PROFILE_AT89C51,
    PROFILE_AT89C52,
    PROFILE_STC12C2052AD,
    PROFILE_STC12C5A60S2,
    PROFILE_STC15F2K60S2,
    PROFILE_STC8A8K64D4,
    PROFILE_STC8G1K08,
    PROFILE_STC8H8K64U,
    PROFILE_GENERIC_8052,
    PROFILE_STM32F030,
    PROFILE_STM32F103C8T6,
    PROFILE_STM32F407ZET6,
    PROFILE_ESP32_C3,
    PROFILE_ESP32_DEVKITC,
    PROFILE_ESP32_S3,
];

/// Simulator 门面默认使用的主流型号
pub const fn default_mcu_profile() -> &'static McuProfile {
    &PROFILE_STC89C52RC
}

/// 按 ID 或旧别名查找 MCU 型号（忽略大小写）
pub fn find_mcu_profile(id: &str) -> Option<&'static McuProfile> {
    let key = id.trim().to_ascii_lowercase();
    for p in MCU_PROFILES {
        if p.id == key {
            return Some(p);
        }
    }
    match key.as_str() {
        "8051" => Some(&PROFILE_AT89C51),
        "8052" | "stc89c52" => Some(&PROFILE_STC89C52RC),
        "stc89c51" => Some(&PROFILE_STC89C51RC),
        "stc89c516" | "stc89c516rd+" => Some(&PROFILE_STC89C516RDP),
        "stc90c516" | "stc90c516rd+" => Some(&PROFILE_STC90C516RDP),
        "stc12c2052" => Some(&PROFILE_STC12C2052AD),
        "stc15" | "stc15f2k60" => Some(&PROFILE_STC15F2K60S2),
        "stc8a" | "stc8a8k64" => Some(&PROFILE_STC8A8K64D4),
        "stc8g" => Some(&PROFILE_STC8G1K08),
        "stc8h" | "stc8h8k64" => Some(&PROFILE_STC8H8K64U),
        "mcs51" => Some(&PROFILE_GENERIC_8052),
        "stm32f030c8t6" | "stm32f0" => Some(&PROFILE_STM32F030),
        "stm32f103" | "bluepill" | "stm32f1" => Some(&PROFILE_STM32F103C8T6),
        "stm32f407" | "stm32f407ze" | "stm32f4" => Some(&PROFILE_STM32F407ZET6),
        "esp32c3" | "esp32-c3-supermini" | "riscv32" => Some(&PROFILE_ESP32_C3),
        "esp32" | "esp32-devkitc" => Some(&PROFILE_ESP32_DEVKITC),
        "esp32s3" | "esp32-s3" => Some(&PROFILE_ESP32_S3),
        _ => None,
    }
}

/// 序列化全部已注册 MCU 型号列表为 JSON 数组
pub fn profiles_json() -> String {
    let mut out = String::with_capacity(MCU_PROFILES.len() * 1024);
    out.push('[');
    for (i, p) in MCU_PROFILES.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        p.write_json(&mut out);
    }
    out.push(']');
    out
}
