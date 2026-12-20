use pulse_core::arch::{ClockMode, McuArch, McuFeatures, McuProfile, RuntimeEngine};

pub static PROFILE_STM32F030: McuProfile = McuProfile {
    id: "stm32f030",
    name: "STM32F030C8T6 (Cortex-M0)",
    vendor: "STMicroelectronics",
    arch: McuArch::ArmCortexM,
    runtime_engine: RuntimeEngine::RustNative,
    family: "STM32F0",
    description: "ARM Cortex-M0 (48MHz, 64KB Flash @ 0x08000000, 8KB SRAM @ 0x20000000, GPIOA-C/USART1-2/TIM2-3/SysTick/NVIC)",
    default_clock_hz: 48_000_000,
    clock_mode: ClockMode::T1,
    flash_base: 0x0800_0000,
    ram_base: 0x2000_0000,
    rom_size: 64 * 1024,
    iram_size: 8 * 1024,
    xram_size: 0,
    has_external_bus: false,
    port_count: 3,
    pin_count: 48,
    irq_count: 32,
    supports_wifi: false,
    features: McuFeatures {
        has_timer2: true,
        has_upper_iram: false,
        has_auxr: false,
        has_1t_timers: true,
        has_wdt: false,
        has_dual_dptr: false,
    },
    extra_sfrs: &[],
};

pub static PROFILE_STM32F103C8T6: McuProfile = McuProfile {
    id: "stm32f103c8t6",
    name: "STM32F103C8T6 (Blue Pill · Cortex-M3)",
    vendor: "STMicroelectronics",
    arch: McuArch::ArmCortexM,
    runtime_engine: RuntimeEngine::RustNative,
    family: "STM32F1",
    description: "ARM Cortex-M3 Blue Pill (72MHz, 64KB Flash @ 0x08000000, 20KB SRAM @ 0x20000000, Thumb-2, GPIOA-C/USART1-2/TIM2-3)",
    default_clock_hz: 72_000_000,
    clock_mode: ClockMode::T1,
    flash_base: 0x0800_0000,
    ram_base: 0x2000_0000,
    rom_size: 64 * 1024,
    iram_size: 20 * 1024,
    xram_size: 0,
    has_external_bus: false,
    port_count: 3,
    pin_count: 48,
    irq_count: 60,
    supports_wifi: false,
    features: McuFeatures {
        has_timer2: true,
        has_upper_iram: false,
        has_auxr: false,
        has_1t_timers: true,
        has_wdt: false,
        has_dual_dptr: false,
    },
    extra_sfrs: &[],
};

pub static PROFILE_STM32F407ZET6: McuProfile = McuProfile {
    id: "stm32f407zet6",
    name: "STM32F407ZET6 (Cortex-M4F)",
    vendor: "STMicroelectronics",
    arch: McuArch::ArmCortexM,
    runtime_engine: RuntimeEngine::RustNative,
    family: "STM32F4",
    description: "ARM Cortex-M4F (168MHz, 512KB Flash @ 0x08000000, 128KB SRAM @ 0x20000000, 64KB CCM @ 0x10000000, Thumb-2, FPv4-SP 单精度 FPU, GPIOA-I/USART1-2/TIM2-3/I2C1/SPI1/ADC1/EXTI)",
    default_clock_hz: 168_000_000,
    clock_mode: ClockMode::T1,
    flash_base: 0x0800_0000,
    ram_base: 0x2000_0000,
    rom_size: 512 * 1024,
    iram_size: 128 * 1024,
    xram_size: 64 * 1024,
    has_external_bus: false,
    port_count: 9,
    pin_count: 144,
    irq_count: 82,
    supports_wifi: false,
    features: McuFeatures {
        has_timer2: true,
        has_upper_iram: false,
        has_auxr: false,
        has_1t_timers: true,
        has_wdt: false,
        has_dual_dptr: false,
    },
    extra_sfrs: &[],
};

pub static ARM_CM_PROFILES: &[McuProfile] = &[
    PROFILE_STM32F030,
    PROFILE_STM32F103C8T6,
    PROFILE_STM32F407ZET6,
];

pub fn find_arm_cm_profile(id: &str) -> Option<&'static McuProfile> {
    let key = id.trim().to_ascii_lowercase();
    for p in ARM_CM_PROFILES {
        if p.id == key {
            return Some(p);
        }
    }
    match key.as_str() {
        "stm32f030c8t6" | "stm32f0" => Some(&PROFILE_STM32F030),
        "stm32f103" | "bluepill" | "stm32f1" => Some(&PROFILE_STM32F103C8T6),
        "stm32f407" | "stm32f407ze" | "stm32f4" => Some(&PROFILE_STM32F407ZET6),
        _ => None,
    }
}
