/* STM32F407ZET6 bare-metal E2E test: TIM3 PWM real AF pin (PA6), ADC1, and TIM15 RCR/BDTR IRQ76. */
#include "stm32_test.h"

#define GPIOA_MODER MMIO32(0x40020000u)
#define GPIOA_IDR   MMIO32(0x40020010u)
#define GPIOA_AFRL  MMIO32(0x40020020u)

#define TIM3_CR1    MMIO32(0x40000400u)
#define TIM3_CCMR1  MMIO32(0x40000418u)
#define TIM3_CCER   MMIO32(0x40000420u)
#define TIM3_ARR    MMIO32(0x4000042Cu)
#define TIM3_CCR1   MMIO32(0x40000434u)

#define TIM15_CR1   MMIO32(0x40006C00u)
#define TIM15_DIER  MMIO32(0x40006C0Cu)
#define TIM15_SR    MMIO32(0x40006C10u)
#define TIM15_ARR   MMIO32(0x40006C2Cu)
#define TIM15_RCR   MMIO32(0x40006C30u)
#define TIM15_BDTR  MMIO32(0x40006C44u)

#define ADC1_SR     MMIO32(0x40012000u)
#define ADC1_CR2    MMIO32(0x40012008u)
#define ADC1_SMPR2  MMIO32(0x40012010u)
#define ADC1_DR     MMIO32(0x4001204Cu)

static volatile uint32_t g_tim15_irqs = 0u;

void Reset_Handler(void);
void Default_Handler(void);
void TIM15_IRQHandler(void);
int main(void);

__attribute__((section(".isr_vector"), used))
const void *const g_vector_table[16 + 82] = {
    [0] = &_estack,
    [1] = Reset_Handler,
    [2 ... 91] = Default_Handler,
    [16 + 76] = TIM15_IRQHandler,
    [93 ... 97] = Default_Handler,
};

void Default_Handler(void) {
    test_fail(1u, 0u);
}

void TIM15_IRQHandler(void) {
    TIM15_SR = 0u;
    g_tim15_irqs = g_tim15_irqs + 1u;
}

void Reset_Handler(void) {
    copy_data_zero_bss();
    SCB_CPACR |= (0xFu << 20);
    __asm volatile("dsb\nisb");
    (void)main();
    test_fail(2u, g_tim15_irqs);
}

int main(void) {
    /* 1. PA6 = AF2 (TIM3_CH1) real PWM pin toggle */
    GPIOA_MODER = (GPIOA_MODER & ~(3u << 12)) | (2u << 12);
    GPIOA_AFRL = (GPIOA_AFRL & ~(0xFu << 24)) | (2u << 24);
    TIM3_ARR = 199u;
    TIM3_CCMR1 = 6u << 4; /* PWM mode 1 */
    TIM3_CCER = 1u;       /* CC1E */
    TIM3_CCR1 = 80u;      /* Emits EventKind::PwmDuty when CC1E is set */
    TIM3_CR1 = 1u;        /* CEN */

    uint32_t high_seen = 0u;
    uint32_t low_seen = 0u;
    for (uint32_t i = 0; i < 2000u; i++) {
        if ((GPIOA_IDR & (1u << 6)) != 0u) {
            high_seen = 1u;
        } else {
            low_seen = 1u;
        }
        if (high_seen && low_seen) {
            break;
        }
    }

    /* 2. ADC1 single conversion (works in instant and cycle-accurate modes) */
    ADC1_SMPR2 = 3u; /* ch0 = 56 cycles */
    ADC1_CR2 = (1u << 30) | 1u; /* SWSTART | ADON */
    while ((ADC1_SR & (1u << 1)) == 0u) {} /* EOC */
    uint32_t adc_val = ADC1_DR & 0xFFFu;

    /* 3. TIM15 RCR=1 + BDTR.MOE + update IRQ 76 */
    NVIC_ISER2 = (1u << (76u - 64u));
    TIM15_ARR = 39u;
    TIM15_RCR = 1u;
    TIM15_BDTR = (1u << 15); /* MOE */
    TIM15_DIER = 1u;         /* UIE */
    TIM15_CR1 = 1u;          /* CEN */

    for (uint32_t i = 0; i < 50000u; i++) {
        if (g_tim15_irqs >= 2u) {
            break;
        }
    }
    TIM15_CR1 = 0u;

    if (!high_seen || !low_seen || g_tim15_irqs < 2u) {
        test_fail(3u, (high_seen << 16) | (low_seen << 8) | g_tim15_irqs);
    }
    test_pass(adc_val, (high_seen << 16) | (low_seen << 8) | g_tim15_irqs);
    return 0;
}
