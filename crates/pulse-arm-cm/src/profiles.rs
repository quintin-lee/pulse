use crate::periph::caps::{
    CAP_CAN, CAP_CSS, CAP_DCMI, CAP_ETH, CAP_FSMC, CAP_I2C4, CAP_I2C5, CAP_LSE, CAP_OTG_HS,
    CAP_P2P, CAP_RNG, CAP_SPI4, CAP_SPI5, CAP_TIM15_17, CAP_USBPD,
};
use pulse_core::arch::{
    ArchFeatures, ArmCmFeatures, ClockMode, McuArch, McuProfile, RuntimeEngine,
};

pub static PROFILE_STM32F030: McuProfile = McuProfile {
    id: "stm32f030",
    name: "STM32F030C8T6 (Cortex-M0)",
    vendor: "STMicroelectronics",
    arch: McuArch::ArmCortexM,
    runtime_engine: RuntimeEngine::RustNative,
    family: "STM32F0",
    description: "ARM Cortex-M0 (48MHz, 64KB Flash @ 0x08000000, 8KB SRAM @ 0x20000000, GPIOA-C/USART1-2/TIM1-3·6-7·14-17/I2C1-2/SPI1-2/ADC1/DMA1/PWR/CRC/IWDG/WWDG/FLASH/RTC/DBGMCU/UID)",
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
    features: ArchFeatures::ArmCm(ArmCmFeatures {
        has_fpu: false,
        has_dma: true,
        has_ccm_ram: false,
        has_iwdg: true,
        caps: 0,
    }),
    extra_sfrs: &[],
};

pub static PROFILE_STM32F103C8T6: McuProfile = McuProfile {
    id: "stm32f103c8t6",
    name: "STM32F103C8T6 (Blue Pill · Cortex-M3)",
    vendor: "STMicroelectronics",
    arch: McuArch::ArmCortexM,
    runtime_engine: RuntimeEngine::RustNative,
    family: "STM32F1",
    description: "ARM Cortex-M3 Blue Pill (72MHz, 64KB Flash @ 0x08000000, 20KB SRAM @ 0x20000000, Thumb-2, GPIOA-C/USART1-3·UART4-5/TIM1-8/I2C1-2/SPI1-3/ADC1-3/DAC/CAN1/USB/SDIO/DMA1/PWR/BKP/CRC/RTC/IWDG/WWDG/FLASH/DBGMCU/UID/LSE/CSS)",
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
    features: ArchFeatures::ArmCm(ArmCmFeatures {
        has_fpu: false,
        has_dma: true,
        has_ccm_ram: false,
        has_iwdg: true,
        caps: CAP_LSE | CAP_CSS,
    }),
    extra_sfrs: &[],
};

pub static PROFILE_STM32F103ZET6: McuProfile = McuProfile {
    id: "stm32f103zet6",
    name: "STM32F103ZET6 (High-Density · Cortex-M3)",
    vendor: "STMicroelectronics",
    arch: McuArch::ArmCortexM,
    runtime_engine: RuntimeEngine::RustNative,
    family: "STM32F1",
    description: "ARM Cortex-M3 High-Density (72MHz, 512KB Flash @ 0x08000000, 64KB SRAM @ 0x20000000, Thumb-2, GPIOA-G/USART1-3·UART4-5/TIM1-8/I2C1-2/SPI1-3/ADC1-3/DAC/CAN1/USB/SDIO/DMA1-2/FSMC/PWR/BKP/CRC/RTC/IWDG/WWDG/FLASH/DBGMCU/UID/LSE/CSS)",
    default_clock_hz: 72_000_000,
    clock_mode: ClockMode::T1,
    flash_base: 0x0800_0000,
    ram_base: 0x2000_0000,
    rom_size: 512 * 1024,
    iram_size: 64 * 1024,
    xram_size: 0,
    has_external_bus: true,
    port_count: 7,
    pin_count: 112,
    irq_count: 60,
    supports_wifi: false,
    features: ArchFeatures::ArmCm(ArmCmFeatures {
        has_fpu: false,
        has_dma: true,
        has_ccm_ram: false,
        has_iwdg: true,
        caps: CAP_LSE | CAP_CSS,
    }),
    extra_sfrs: &[],
};

pub static PROFILE_STM32F401CCU6: McuProfile = McuProfile {
    id: "stm32f401ccu6",
    name: "STM32F401CCU6 (Black Pill · Cortex-M4F)",
    vendor: "STMicroelectronics",
    arch: McuArch::ArmCortexM,
    runtime_engine: RuntimeEngine::RustNative,
    family: "STM32F4",
    description: "ARM Cortex-M4F Black Pill (84MHz, 256KB Flash @ 0x08000000, 64KB SRAM @ 0x20000000, Thumb-2, FPv4-SP FPU, GPIOA-E/USART1-2·6/TIM1-5·9-11/I2C1-3/SPI1-3/ADC1/USB-OTG-FS/SDIO/DMA1-2/CRC/PWR/RTC/IWDG/WWDG/FLASH/DBGMCU/UID/TIM15-17/SPI4-5·I2C4-5·USBPD(仿真超集)/LSE/CSS)",
    default_clock_hz: 84_000_000,
    clock_mode: ClockMode::T1,
    flash_base: 0x0800_0000,
    ram_base: 0x2000_0000,
    rom_size: 256 * 1024,
    iram_size: 64 * 1024,
    xram_size: 0,
    has_external_bus: false,
    port_count: 5,
    pin_count: 48,
    irq_count: 85,
    supports_wifi: false,
    features: ArchFeatures::ArmCm(ArmCmFeatures {
        has_fpu: true,
        has_dma: true,
        has_ccm_ram: false,
        has_iwdg: true,
        caps: CAP_TIM15_17 | CAP_SPI4 | CAP_SPI5 | CAP_I2C4 | CAP_I2C5 | CAP_USBPD | CAP_LSE | CAP_CSS,
    }),
    extra_sfrs: &[],
};

pub static PROFILE_STM32F411CEU6: McuProfile = McuProfile {
    id: "stm32f411ceu6",
    name: "STM32F411CEU6 (Black Pill · Cortex-M4F)",
    vendor: "STMicroelectronics",
    arch: McuArch::ArmCortexM,
    runtime_engine: RuntimeEngine::RustNative,
    family: "STM32F4",
    description: "ARM Cortex-M4F Black Pill (100MHz, 512KB Flash @ 0x08000000, 128KB SRAM @ 0x20000000, Thumb-2, FPv4-SP FPU, GPIOA-E/USART1-2·6/TIM1-5·9-11/I2C1-3/SPI1-3/ADC1/USB-OTG-FS/SDIO/DMA1-2/CRC/PWR/RTC/IWDG/WWDG/FLASH/DBGMCU/UID/TIM15-17/SPI4-5·I2C4-5·USBPD(仿真超集)/LSE/CSS)",
    default_clock_hz: 100_000_000,
    clock_mode: ClockMode::T1,
    flash_base: 0x0800_0000,
    ram_base: 0x2000_0000,
    rom_size: 512 * 1024,
    iram_size: 128 * 1024,
    xram_size: 0,
    has_external_bus: false,
    port_count: 5,
    pin_count: 48,
    irq_count: 86,
    supports_wifi: false,
    features: ArchFeatures::ArmCm(ArmCmFeatures {
        has_fpu: true,
        has_dma: true,
        has_ccm_ram: false,
        has_iwdg: true,
        caps: CAP_TIM15_17 | CAP_SPI4 | CAP_SPI5 | CAP_I2C4 | CAP_I2C5 | CAP_USBPD | CAP_LSE | CAP_CSS,
    }),
    extra_sfrs: &[],
};

pub static PROFILE_STM32F407ZET6: McuProfile = McuProfile {
    id: "stm32f407zet6",
    name: "STM32F407ZET6 (Cortex-M4F)",
    vendor: "STMicroelectronics",
    arch: McuArch::ArmCortexM,
    runtime_engine: RuntimeEngine::RustNative,
    family: "STM32F4",
    description: "ARM Cortex-M4F (168MHz, 512KB Flash @ 0x08000000, 128KB SRAM @ 0x20000000, 64KB CCM @ 0x10000000, Thumb-2, FPv4-SP FPU, GPIOA-I/USART1-6/TIM1-14/I2C1-3/SPI1-3/ADC1-3/DAC/CAN1-2/USB-OTG/SDIO/ETH/DCMI/DMA1-2/FSMC/RNG/CRC/PWR/RTC/IWDG/WWDG/FLASH/DBGMCU/UID/TIM15-17/SPI4-5·I2C4-5·USBPD(仿真超集)/P2P-DMA/LSE/CSS)",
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
    features: ArchFeatures::ArmCm(ArmCmFeatures {
        has_fpu: true,
        has_dma: true,
        has_ccm_ram: true,
        has_iwdg: true,
        caps: CAP_ETH
            | CAP_DCMI
            | CAP_CAN
            | CAP_RNG
            | CAP_OTG_HS
            | CAP_FSMC
            | CAP_P2P
            | CAP_TIM15_17
            | CAP_SPI4
            | CAP_SPI5
            | CAP_I2C4
            | CAP_I2C5
            | CAP_USBPD
            | CAP_LSE
            | CAP_CSS,
    }),
    extra_sfrs: &[],
};

pub static PROFILE_STM32C031C6T6: McuProfile = McuProfile {
    id: "stm32c031c6t6",
    name: "STM32C031C6T6 (Cortex-M0+)",
    vendor: "STMicroelectronics",
    arch: McuArch::ArmCortexM,
    runtime_engine: RuntimeEngine::RustNative,
    family: "STM32C0",
    description: "ARM Cortex-M0+ (48MHz, 32KB Flash @ 0x08000000, 12KB SRAM @ 0x20000000, IOPORT GPIOA-F @ 0x50000000, VTOR, DMAMUX, EXTI @ 0x40021800, USART1-2/TIM1·3·14·16-17/I2C1/SPI1/ADC1/DMA1/CRC/PWR/RTC/IWDG/WWDG/DBGMCU/UID/LSE)",
    default_clock_hz: 48_000_000,
    clock_mode: ClockMode::T1,
    flash_base: 0x0800_0000,
    ram_base: 0x2000_0000,
    rom_size: 32 * 1024,
    iram_size: 12 * 1024,
    xram_size: 0,
    has_external_bus: false,
    port_count: 6,
    pin_count: 48,
    irq_count: 32,
    supports_wifi: false,
    features: ArchFeatures::ArmCm(ArmCmFeatures {
        has_fpu: false,
        has_dma: true,
        has_ccm_ram: false,
        has_iwdg: true,
        caps: CAP_LSE,
    }),
    extra_sfrs: &[],
};

pub static PROFILE_STM32G071RBT6: McuProfile = McuProfile {
    id: "stm32g071rbt6",
    name: "STM32G071RBT6 (Cortex-M0+)",
    vendor: "STMicroelectronics",
    arch: McuArch::ArmCortexM,
    runtime_engine: RuntimeEngine::RustNative,
    family: "STM32G0",
    description: "ARM Cortex-M0+ (64MHz, 128KB Flash @ 0x08000000, 36KB SRAM @ 0x20000000, IOPORT GPIOA-F @ 0x50000000, VTOR, DMAMUX, UCPD1 @ 0x4000A000 IRQ8, DAC, USART1-4/TIM1-3·6-7·14-17/I2C1-2/SPI1-2/ADC1/DMA1/CRC/PWR/RTC/IWDG/WWDG/DBGMCU/UID/LSE/CSS)",
    default_clock_hz: 64_000_000,
    clock_mode: ClockMode::T1,
    flash_base: 0x0800_0000,
    ram_base: 0x2000_0000,
    rom_size: 128 * 1024,
    iram_size: 36 * 1024,
    xram_size: 0,
    has_external_bus: false,
    port_count: 6,
    pin_count: 64,
    irq_count: 32,
    supports_wifi: false,
    features: ArchFeatures::ArmCm(ArmCmFeatures {
        has_fpu: false,
        has_dma: true,
        has_ccm_ram: false,
        has_iwdg: true,
        caps: CAP_LSE | CAP_CSS | CAP_USBPD | CAP_TIM15_17,
    }),
    extra_sfrs: &[],
};

pub static PROFILE_STM32L476RGT6: McuProfile = McuProfile {
    id: "stm32l476rgt6",
    name: "STM32L476RGT6 (Cortex-M4F)",
    vendor: "STMicroelectronics",
    arch: McuArch::ArmCortexM,
    runtime_engine: RuntimeEngine::RustNative,
    family: "STM32L4",
    description: "ARM Cortex-M4F (80MHz, 1MB Flash @ 0x08000000, 96KB SRAM @ 0x20000000, 32KB SRAM2 @ 0x10000000, AHB2 GPIOA-H @ 0x48000000, FPv4-SP FPU, LPUART1, QSPI, RNG, CAN1, DAC, USB-OTG-FS, TIM1-5·8·15-17, DMA1-2, DMAMUX, LSE/CSS)",
    default_clock_hz: 80_000_000,
    clock_mode: ClockMode::T1,
    flash_base: 0x0800_0000,
    ram_base: 0x2000_0000,
    rom_size: 1024 * 1024,
    iram_size: 96 * 1024,
    xram_size: 32 * 1024,
    has_external_bus: false,
    port_count: 8,
    pin_count: 64,
    irq_count: 82,
    supports_wifi: false,
    features: ArchFeatures::ArmCm(ArmCmFeatures {
        has_fpu: true,
        has_dma: true,
        has_ccm_ram: true,
        has_iwdg: true,
        caps: CAP_RNG | CAP_CAN | CAP_LSE | CAP_CSS | CAP_TIM15_17,
    }),
    extra_sfrs: &[],
};

pub static PROFILE_STM32H743VIT6: McuProfile = McuProfile {
    id: "stm32h743vit6",
    name: "STM32H743VIT6 (Cortex-M7F)",
    vendor: "STMicroelectronics",
    arch: McuArch::ArmCortexM,
    runtime_engine: RuntimeEngine::RustNative,
    family: "STM32H7",
    description: "ARM Cortex-M7F (480MHz, 2MB Flash @ 0x08000000, 128KB DTCM @ 0x20000000, 512KB AXI SRAM @ 0x24000000, 64KB ITCM @ 0x00000000, AHB4 GPIOA-I @ 0x58020000, 单精度 FPU (FPv4-SP 兼容，不含 FPv5-DP 双精度), FDCAN1-2, ETH, DCMI, RNG, QSPI, SDMMC1, USB-OTG-FS/HS, TIM1·5·8·15-17, DMA1-2, DMAMUX, LSE/CSS)",
    default_clock_hz: 480_000_000,
    clock_mode: ClockMode::T1,
    flash_base: 0x0800_0000,
    ram_base: 0x2000_0000,
    rom_size: 2048 * 1024,
    iram_size: 128 * 1024,
    xram_size: 512 * 1024,
    has_external_bus: false,
    port_count: 9,
    pin_count: 100,
    irq_count: 96,
    supports_wifi: false,
    features: ArchFeatures::ArmCm(ArmCmFeatures {
        has_fpu: true,
        has_dma: true,
        has_ccm_ram: false,
        has_iwdg: true,
        caps: CAP_ETH
            | CAP_DCMI
            | CAP_CAN
            | CAP_RNG
            | CAP_OTG_HS
            | CAP_TIM15_17
            | CAP_LSE
            | CAP_CSS,
    }),
    extra_sfrs: &[],
};

pub static PROFILE_STM32WB55RGV6: McuProfile = McuProfile {
    id: "stm32wb55rgv6",
    name: "STM32WB55RGV6 (Cortex-M4F + BLE IPC)",
    vendor: "STMicroelectronics",
    arch: McuArch::ArmCortexM,
    runtime_engine: RuntimeEngine::RustNative,
    family: "STM32WB",
    description: "ARM Cortex-M4F (64MHz, 1MB Flash @ 0x08000000, 192KB SRAM @ 0x20000000, AHB2 GPIOA-E @ 0x48000000, FPv4-SP FPU, IPCC @ 0x58000C00 虚拟 CPU2 BLE 应答桩, HSEM @ 0x58001400, RNG, LPUART1, QSPI, USB-FS, TIM1·16-17, DMA1-2, DMAMUX, LSE/CSS)",
    default_clock_hz: 64_000_000,
    clock_mode: ClockMode::T1,
    flash_base: 0x0800_0000,
    ram_base: 0x2000_0000,
    rom_size: 1024 * 1024,
    iram_size: 192 * 1024,
    xram_size: 0,
    has_external_bus: false,
    port_count: 5,
    pin_count: 64,
    irq_count: 63,
    supports_wifi: false,
    features: ArchFeatures::ArmCm(ArmCmFeatures {
        has_fpu: true,
        has_dma: true,
        has_ccm_ram: false,
        has_iwdg: true,
        caps: CAP_RNG | CAP_LSE | CAP_CSS | CAP_TIM15_17,
    }),
    extra_sfrs: &[],
};

pub static ARM_CM_PROFILES: &[McuProfile] = &[
    PROFILE_STM32C031C6T6,
    PROFILE_STM32F030,
    PROFILE_STM32G071RBT6,
    PROFILE_STM32F103C8T6,
    PROFILE_STM32F103ZET6,
    PROFILE_STM32F401CCU6,
    PROFILE_STM32F411CEU6,
    PROFILE_STM32F407ZET6,
    PROFILE_STM32L476RGT6,
    PROFILE_STM32H743VIT6,
    PROFILE_STM32WB55RGV6,
];

pub fn find_arm_cm_profile(id: &str) -> Option<&'static McuProfile> {
    let key = id.trim().to_ascii_lowercase();
    for p in ARM_CM_PROFILES {
        if p.id == key {
            return Some(p);
        }
    }
    match key.as_str() {
        "stm32c031" | "stm32c0" => Some(&PROFILE_STM32C031C6T6),
        "stm32g071" | "stm32g0" | "nucleo-g071rb" => Some(&PROFILE_STM32G071RBT6),
        "stm32f030c8t6" | "stm32f0" => Some(&PROFILE_STM32F030),
        "stm32f103" | "bluepill" | "stm32f1" => Some(&PROFILE_STM32F103C8T6),
        "stm32f103ze" | "stm32f103hd" => Some(&PROFILE_STM32F103ZET6),
        "stm32f401" | "stm32f401cc" | "blackpill-f401" => Some(&PROFILE_STM32F401CCU6),
        "stm32f411" | "stm32f411ce" | "blackpill" | "blackpill-f411" => {
            Some(&PROFILE_STM32F411CEU6)
        }
        "stm32f407" | "stm32f407ze" | "stm32f4" => Some(&PROFILE_STM32F407ZET6),
        "stm32l476" | "stm32l4" | "nucleo-l476rg" => Some(&PROFILE_STM32L476RGT6),
        "stm32h743" | "stm32h7" => Some(&PROFILE_STM32H743VIT6),
        "stm32wb55" | "stm32wb" | "p-nucleo-wb55" => Some(&PROFILE_STM32WB55RGV6),
        _ => None,
    }
}
