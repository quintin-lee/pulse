//! STM32 定时器输出比较/PWM 通道到 GPIO 复用引脚映射表（F0 / F1 / F4）。

use super::Stm32Variant;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TimerPinMapping {
    pub bank: u8,
    pub bit: u8,
    pub af: u8,
}

const fn p(bank: u8, bit: u8, af: u8) -> TimerPinMapping {
    TimerPinMapping { bank, bit, af }
}

const PA: u8 = 0;
const PB: u8 = 1;
const PC: u8 = 2;
const PD: u8 = 3;
const PE: u8 = 4;

// STM32F4 mappings
const F4_TIM1_CH1: &[TimerPinMapping] = &[p(PA, 8, 1), p(PE, 9, 1)];
const F4_TIM1_CH2: &[TimerPinMapping] = &[p(PA, 9, 1), p(PE, 11, 1)];
const F4_TIM1_CH3: &[TimerPinMapping] = &[p(PA, 10, 1), p(PE, 13, 1)];
const F4_TIM1_CH4: &[TimerPinMapping] = &[p(PA, 11, 1), p(PE, 14, 1)];

const F4_TIM2_CH1: &[TimerPinMapping] = &[p(PA, 0, 1), p(PA, 5, 1)];
const F4_TIM2_CH2: &[TimerPinMapping] = &[p(PA, 1, 1), p(PB, 3, 1)];
const F4_TIM2_CH3: &[TimerPinMapping] = &[p(PA, 2, 1), p(PB, 10, 1)];
const F4_TIM2_CH4: &[TimerPinMapping] = &[p(PA, 3, 1), p(PB, 11, 1)];

const F4_TIM3_CH1: &[TimerPinMapping] = &[p(PA, 6, 2), p(PB, 4, 2), p(PC, 6, 2)];
const F4_TIM3_CH2: &[TimerPinMapping] = &[p(PA, 7, 2), p(PB, 5, 2), p(PC, 7, 2)];
const F4_TIM3_CH3: &[TimerPinMapping] = &[p(PB, 0, 2), p(PC, 8, 2)];
const F4_TIM3_CH4: &[TimerPinMapping] = &[p(PB, 1, 2), p(PC, 9, 2)];

const F4_TIM4_CH1: &[TimerPinMapping] = &[p(PB, 6, 2), p(PD, 12, 2)];
const F4_TIM4_CH2: &[TimerPinMapping] = &[p(PB, 7, 2), p(PD, 13, 2)];
const F4_TIM4_CH3: &[TimerPinMapping] = &[p(PB, 8, 2), p(PD, 14, 2)];
const F4_TIM4_CH4: &[TimerPinMapping] = &[p(PB, 9, 2), p(PD, 15, 2)];

const F4_TIM5_CH1: &[TimerPinMapping] = &[p(PA, 0, 2)];
const F4_TIM5_CH2: &[TimerPinMapping] = &[p(PA, 1, 2)];
const F4_TIM5_CH3: &[TimerPinMapping] = &[p(PA, 2, 2)];
const F4_TIM5_CH4: &[TimerPinMapping] = &[p(PA, 3, 2)];

const F4_TIM8_CH1: &[TimerPinMapping] = &[p(PC, 6, 3)];
const F4_TIM8_CH2: &[TimerPinMapping] = &[p(PC, 7, 3)];
const F4_TIM8_CH3: &[TimerPinMapping] = &[p(PC, 8, 3)];
const F4_TIM8_CH4: &[TimerPinMapping] = &[p(PC, 9, 3)];

const F4_TIM15_CH1: &[TimerPinMapping] = &[p(PA, 2, 9), p(PB, 14, 9)];
const F4_TIM15_CH2: &[TimerPinMapping] = &[p(PA, 3, 9), p(PB, 15, 9)];
const F4_TIM16_CH1: &[TimerPinMapping] = &[p(PB, 8, 9), p(PA, 6, 9)];
const F4_TIM17_CH1: &[TimerPinMapping] = &[p(PB, 9, 9), p(PA, 7, 9)];

// STM32F1 mappings (af=0, matched via CRL/CRH AF output CNF bits)
const F1_TIM1_CH1: &[TimerPinMapping] = &[p(PA, 8, 0)];
const F1_TIM1_CH2: &[TimerPinMapping] = &[p(PA, 9, 0)];
const F1_TIM1_CH3: &[TimerPinMapping] = &[p(PA, 10, 0)];
const F1_TIM1_CH4: &[TimerPinMapping] = &[p(PA, 11, 0)];

const F1_TIM2_CH1: &[TimerPinMapping] = &[p(PA, 0, 0)];
const F1_TIM2_CH2: &[TimerPinMapping] = &[p(PA, 1, 0)];
const F1_TIM2_CH3: &[TimerPinMapping] = &[p(PA, 2, 0)];
const F1_TIM2_CH4: &[TimerPinMapping] = &[p(PA, 3, 0)];

const F1_TIM3_CH1: &[TimerPinMapping] = &[p(PA, 6, 0)];
const F1_TIM3_CH2: &[TimerPinMapping] = &[p(PA, 7, 0)];
const F1_TIM3_CH3: &[TimerPinMapping] = &[p(PB, 0, 0)];
const F1_TIM3_CH4: &[TimerPinMapping] = &[p(PB, 1, 0)];

const F1_TIM4_CH1: &[TimerPinMapping] = &[p(PB, 6, 0)];
const F1_TIM4_CH2: &[TimerPinMapping] = &[p(PB, 7, 0)];
const F1_TIM4_CH3: &[TimerPinMapping] = &[p(PB, 8, 0)];
const F1_TIM4_CH4: &[TimerPinMapping] = &[p(PB, 9, 0)];

// STM32F0 mappings
const F0_TIM1_CH1: &[TimerPinMapping] = &[p(PA, 8, 2)];
const F0_TIM1_CH2: &[TimerPinMapping] = &[p(PA, 9, 2)];
const F0_TIM1_CH3: &[TimerPinMapping] = &[p(PA, 10, 2)];
const F0_TIM1_CH4: &[TimerPinMapping] = &[p(PA, 11, 2)];

const F0_TIM2_CH1: &[TimerPinMapping] = &[p(PA, 0, 2)];
const F0_TIM2_CH2: &[TimerPinMapping] = &[p(PA, 1, 2)];
const F0_TIM2_CH3: &[TimerPinMapping] = &[p(PA, 2, 2)];
const F0_TIM2_CH4: &[TimerPinMapping] = &[p(PA, 3, 2)];

const F0_TIM3_CH1: &[TimerPinMapping] = &[p(PA, 6, 1), p(PB, 4, 1)];
const F0_TIM3_CH2: &[TimerPinMapping] = &[p(PA, 7, 1), p(PB, 5, 1)];
const F0_TIM3_CH3: &[TimerPinMapping] = &[p(PB, 0, 1)];
const F0_TIM3_CH4: &[TimerPinMapping] = &[p(PB, 1, 1)];

const F0_TIM14_CH1: &[TimerPinMapping] = &[p(PA, 4, 4), p(PA, 7, 4)];
const F0_TIM15_CH1: &[TimerPinMapping] = &[p(PA, 2, 0), p(PB, 14, 1)];
const F0_TIM15_CH2: &[TimerPinMapping] = &[p(PA, 3, 0), p(PB, 15, 1)];
const F0_TIM16_CH1: &[TimerPinMapping] = &[p(PA, 6, 5), p(PB, 8, 2)];
const F0_TIM17_CH1: &[TimerPinMapping] = &[p(PA, 7, 5), p(PB, 9, 2)];

pub fn timer_channel_pins(variant: Stm32Variant, tim: u8, ch: usize) -> &'static [TimerPinMapping] {
    let eff = match variant {
        Stm32Variant::C0 | Stm32Variant::G0 => Stm32Variant::F0,
        Stm32Variant::L4 | Stm32Variant::H7 | Stm32Variant::Wb => Stm32Variant::F4,
        other => other,
    };
    match (eff, tim, ch) {
        (Stm32Variant::F4, 1, 0) => F4_TIM1_CH1,
        (Stm32Variant::F4, 1, 1) => F4_TIM1_CH2,
        (Stm32Variant::F4, 1, 2) => F4_TIM1_CH3,
        (Stm32Variant::F4, 1, 3) => F4_TIM1_CH4,
        (Stm32Variant::F4, 2, 0) => F4_TIM2_CH1,
        (Stm32Variant::F4, 2, 1) => F4_TIM2_CH2,
        (Stm32Variant::F4, 2, 2) => F4_TIM2_CH3,
        (Stm32Variant::F4, 2, 3) => F4_TIM2_CH4,
        (Stm32Variant::F4, 3, 0) => F4_TIM3_CH1,
        (Stm32Variant::F4, 3, 1) => F4_TIM3_CH2,
        (Stm32Variant::F4, 3, 2) => F4_TIM3_CH3,
        (Stm32Variant::F4, 3, 3) => F4_TIM3_CH4,
        (Stm32Variant::F4, 4, 0) => F4_TIM4_CH1,
        (Stm32Variant::F4, 4, 1) => F4_TIM4_CH2,
        (Stm32Variant::F4, 4, 2) => F4_TIM4_CH3,
        (Stm32Variant::F4, 4, 3) => F4_TIM4_CH4,
        (Stm32Variant::F4, 5, 0) => F4_TIM5_CH1,
        (Stm32Variant::F4, 5, 1) => F4_TIM5_CH2,
        (Stm32Variant::F4, 5, 2) => F4_TIM5_CH3,
        (Stm32Variant::F4, 5, 3) => F4_TIM5_CH4,
        (Stm32Variant::F4, 8, 0) => F4_TIM8_CH1,
        (Stm32Variant::F4, 8, 1) => F4_TIM8_CH2,
        (Stm32Variant::F4, 8, 2) => F4_TIM8_CH3,
        (Stm32Variant::F4, 8, 3) => F4_TIM8_CH4,
        (Stm32Variant::F4, 15, 0) => F4_TIM15_CH1,
        (Stm32Variant::F4, 15, 1) => F4_TIM15_CH2,
        (Stm32Variant::F4, 16, 0) => F4_TIM16_CH1,
        (Stm32Variant::F4, 17, 0) => F4_TIM17_CH1,
        (Stm32Variant::F1, 1, 0) => F1_TIM1_CH1,
        (Stm32Variant::F1, 1, 1) => F1_TIM1_CH2,
        (Stm32Variant::F1, 1, 2) => F1_TIM1_CH3,
        (Stm32Variant::F1, 1, 3) => F1_TIM1_CH4,
        (Stm32Variant::F1, 2, 0) => F1_TIM2_CH1,
        (Stm32Variant::F1, 2, 1) => F1_TIM2_CH2,
        (Stm32Variant::F1, 2, 2) => F1_TIM2_CH3,
        (Stm32Variant::F1, 2, 3) => F1_TIM2_CH4,
        (Stm32Variant::F1, 3, 0) => F1_TIM3_CH1,
        (Stm32Variant::F1, 3, 1) => F1_TIM3_CH2,
        (Stm32Variant::F1, 3, 2) => F1_TIM3_CH3,
        (Stm32Variant::F1, 3, 3) => F1_TIM3_CH4,
        (Stm32Variant::F1, 4, 0) => F1_TIM4_CH1,
        (Stm32Variant::F1, 4, 1) => F1_TIM4_CH2,
        (Stm32Variant::F1, 4, 2) => F1_TIM4_CH3,
        (Stm32Variant::F1, 4, 3) => F1_TIM4_CH4,
        (Stm32Variant::F0, 1, 0) => F0_TIM1_CH1,
        (Stm32Variant::F0, 1, 1) => F0_TIM1_CH2,
        (Stm32Variant::F0, 1, 2) => F0_TIM1_CH3,
        (Stm32Variant::F0, 1, 3) => F0_TIM1_CH4,
        (Stm32Variant::F0, 2, 0) => F0_TIM2_CH1,
        (Stm32Variant::F0, 2, 1) => F0_TIM2_CH2,
        (Stm32Variant::F0, 2, 2) => F0_TIM2_CH3,
        (Stm32Variant::F0, 2, 3) => F0_TIM2_CH4,
        (Stm32Variant::F0, 3, 0) => F0_TIM3_CH1,
        (Stm32Variant::F0, 3, 1) => F0_TIM3_CH2,
        (Stm32Variant::F0, 3, 2) => F0_TIM3_CH3,
        (Stm32Variant::F0, 3, 3) => F0_TIM3_CH4,
        (Stm32Variant::F0, 14, 0) => F0_TIM14_CH1,
        (Stm32Variant::F0, 15, 0) => F0_TIM15_CH1,
        (Stm32Variant::F0, 15, 1) => F0_TIM15_CH2,
        (Stm32Variant::F0, 16, 0) => F0_TIM16_CH1,
        (Stm32Variant::F0, 17, 0) => F0_TIM17_CH1,
        _ => &[],
    }
}
