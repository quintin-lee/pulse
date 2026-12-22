//! STM32 profile 级能力掩码（caps）位定义。
//!
//! 覆盖全部 11 款 STM32 profile（F0/F1/F4/C0/G0/L4/H7/WB）。
//! 数据流：`profiles.rs` 填值 → `ArmCmFeatures.caps`（pulse-core）→
//! `ArmCmMcu::with_profile` → `Stm32Peripherals.caps` → `decode_addr` 对应 variant 分支门控。
//! 关闭的条目在地址解码中返回 None（unmapped：读 0、写丢弃）。
//! 设计见 `docs/superpowers/specs/2026-12-21-stm32-periph-completion-design.md`。

/// ETH MAC（F407 / H743）
pub const CAP_ETH: u64 = 1 << 0;
/// DCMI（F407 / H743）
pub const CAP_DCMI: u64 = 1 << 1;
/// CAN1/CAN2 或 FDCAN1/2（F407 / L476 / H743；F1 由 variant 分支天然门控，不用此位）
pub const CAP_CAN: u64 = 1 << 2;
/// 随机数发生器（F407 / L476 / H743 / WB55）
pub const CAP_RNG: u64 = 1 << 3;
/// USB OTG HS（F407 / H743；OTG FS 保留全部 F4 / L4 / H7）
pub const CAP_OTG_HS: u64 = 1 << 4;
/// FSMC 寄存器/外部存储（仅 F407；F1 高密度沿用现有 has_fsmc 布尔；H7 当前未映射 FMC）
pub const CAP_FSMC: u64 = 1 << 5;
/// DMA1 P2P 链式（仅 F407）
pub const CAP_P2P: u64 = 1 << 6;
/// TIM15/16/17（全部 F4 / G071 / L476 / H743 / WB55）
pub const CAP_TIM15_17: u64 = 1 << 7;
/// 虚拟 SPI4（全部 F4，仿真超集，非真实硅片外设）
pub const CAP_SPI4: u64 = 1 << 8;
/// 虚拟 SPI5（全部 F4，仿真超集，非真实硅片外设）
pub const CAP_SPI5: u64 = 1 << 9;
/// 虚拟 I2C4（全部 F4，仿真超集，非真实硅片外设）
pub const CAP_I2C4: u64 = 1 << 10;
/// 虚拟 I2C5（全部 F4，仿真超集，非真实硅片外设）
pub const CAP_I2C5: u64 = 1 << 11;
/// USB-PD / UCPD 控制器（全部 F4 虚拟超集 + G071 真实 UCPD1）
pub const CAP_USBPD: u64 = 1 << 12;
/// LSE 时钟源（F1/F4/C0/G0/L4/H7/WB；F030 排除，YAGNI）
pub const CAP_LSE: u64 = 1 << 13;
/// 时钟安全系统 CSS（F1/F4/G0/L4/H7/WB；F030/C031 排除）
pub const CAP_CSS: u64 = 1 << 14;
