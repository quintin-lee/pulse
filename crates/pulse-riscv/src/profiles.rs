use pulse_core::arch::{ClockMode, McuArch, McuFeatures, McuProfile, RuntimeEngine};

pub static PROFILE_ESP32_C3: McuProfile = McuProfile {
    id: "esp32-c3",
    name: "ESP32-C3 (RISC-V RV32IMC)",
    vendor: "Espressif",
    arch: McuArch::Riscv32,
    runtime_engine: RuntimeEngine::RustNative,
    family: "ESP32-C3",
    description: "RV32IMC 160MHz, 1MB Flash @ 0x42000000, 400KB SRAM @ 0x3FC80000, GPIO0-21/UART0/USB-Serial-JTAG/SYSTIMER/TIMG0/I2C0/LEDC/ADC (浏览器 WASM 直跑)",
    default_clock_hz: 160_000_000,
    clock_mode: ClockMode::T1,
    flash_base: 0x4200_0000,
    ram_base: 0x3FC8_0000,
    rom_size: 1024 * 1024,
    iram_size: 400 * 1024,
    xram_size: 0,
    has_external_bus: false,
    port_count: 3,
    pin_count: 22,
    irq_count: 31,
    supports_wifi: false,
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

pub static RISCV_PROFILES: &[McuProfile] = &[PROFILE_ESP32_C3];

pub fn find_riscv_profile(id: &str) -> Option<&'static McuProfile> {
    let key = id.trim().to_ascii_lowercase();
    for p in RISCV_PROFILES {
        if p.id == key {
            return Some(p);
        }
    }
    match key.as_str() {
        "esp32c3" | "esp32-c3-supermini" | "riscv32" => Some(&PROFILE_ESP32_C3),
        _ => None,
    }
}
