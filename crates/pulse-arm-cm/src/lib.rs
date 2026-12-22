pub mod cpu;
pub mod disasm;
pub mod fpu;
pub mod periph;
pub mod profiles;
pub mod regs;
pub mod thumb;

pub use cpu::ArmCmMcu;
pub use profiles::{
    find_arm_cm_profile, ARM_CM_PROFILES, PROFILE_STM32C031C6T6, PROFILE_STM32F030,
    PROFILE_STM32F103C8T6, PROFILE_STM32F103ZET6, PROFILE_STM32F401CCU6, PROFILE_STM32F407ZET6,
    PROFILE_STM32F411CEU6, PROFILE_STM32G071RBT6, PROFILE_STM32H743VIT6, PROFILE_STM32L476RGT6,
    PROFILE_STM32WB55RGV6,
};

#[cfg(test)]
mod periph_tests;
#[cfg(test)]
mod tests;
