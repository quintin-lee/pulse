pub mod cpu;
pub mod disasm;
pub mod fpu;
pub mod periph;
pub mod profiles;
pub mod regs;
pub mod thumb;

pub use cpu::ArmCmMcu;
pub use profiles::{
    find_arm_cm_profile, ARM_CM_PROFILES, PROFILE_STM32F030, PROFILE_STM32F103C8T6,
    PROFILE_STM32F407ZET6,
};

#[cfg(test)]
mod periph_tests;
#[cfg(test)]
mod tests;
