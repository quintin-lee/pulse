/* STM32F030C8T6 bare-metal E2E test: GPIO output toggle via TIM2 update IRQ (IRQ 15). */
#include "stm32_test.h"

#define GPIOA_MODER MMIO32(0x48000000u)
#define GPIOA_ODR   MMIO32(0x48000014u)

#define TIM2_CR1    MMIO32(0x40000000u)
#define TIM2_DIER   MMIO32(0x4000000Cu)
#define TIM2_SR     MMIO32(0x40000010u)
#define TIM2_PSC    MMIO32(0x40000028u)
#define TIM2_ARR    MMIO32(0x4000002Cu)

static volatile uint32_t g_irqs = 0u;

void Reset_Handler(void);
void Default_Handler(void);
void TIM2_IRQHandler(void);
int main(void);

__attribute__((section(".isr_vector"), used))
const void *const g_vector_table[16 + 32] = {
    [0] = &_estack,
    [1] = Reset_Handler,
    [2 ... 30] = Default_Handler,
    [16 + 15] = TIM2_IRQHandler,
    [32 ... 47] = Default_Handler,
};

void Default_Handler(void) {
    test_fail(1u, 0u);
}

void TIM2_IRQHandler(void) {
    TIM2_SR = 0u;
    g_irqs = g_irqs + 1u;
    GPIOA_ODR ^= 1u;
}

void Reset_Handler(void) {
    copy_data_zero_bss();
    (void)main();
    test_fail(2u, g_irqs);
}

int main(void) {
    /* Configure PA0 as push-pull output */
    GPIOA_MODER = (GPIOA_MODER & ~3u) | 1u;
    GPIOA_ODR = 0u;

    /* Enable TIM2 IRQ (IRQ 15 on STM32F0) */
    NVIC_ISER0 = (1u << 15);

    TIM2_PSC = 0u;
    TIM2_ARR = 49u;
    TIM2_DIER = 1u; /* UIE */
    TIM2_CR1 = 1u;  /* CEN */

    for (uint32_t i = 0; i < 50000u; i++) {
        if (g_irqs >= 5u) {
            break;
        }
    }
    TIM2_CR1 = 0u;

    if (g_irqs < 5u) {
        test_fail(3u, g_irqs);
    }
    test_pass(g_irqs, GPIOA_ODR & 1u);
    return 0;
}
