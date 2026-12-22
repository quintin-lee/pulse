/* STM32L476RGT6 bare-metal E2E test: FPU, SRAM2, LPUART1, RNG, TIM15 IRQ 24. */
#include "stm32_test.h"

#define GPIOA_MODER  MMIO32(0x48000000u)
#define GPIOA_ODR    MMIO32(0x48000014u)
#define LPUART1_TDR  MMIO32(0x40008028u)
#define RNG_CR       MMIO32(0x50060800u)
#define RNG_SR       MMIO32(0x50060804u)
#define TIM15_CR1    MMIO32(0x40014000u)
#define TIM15_DIER   MMIO32(0x4001400Cu)
#define TIM15_SR     MMIO32(0x40014010u)
#define TIM15_ARR    MMIO32(0x4001402Cu)

__attribute__((section(".sram2")))
static volatile uint32_t g_sram2_word;
static volatile uint32_t g_tim15_irqs = 0u;

void Reset_Handler(void);
void Default_Handler(void);
void TIM15_IRQHandler(void);
int main(void);

__attribute__((section(".isr_vector"), used))
const void *const g_vector_table[16 + 82] = {
    [0] = &_estack,
    [1] = Reset_Handler,
    [2 ... 39] = Default_Handler,
    [16 + 24] = TIM15_IRQHandler,
    [41 ... 97] = Default_Handler,
};

void Default_Handler(void) { test_fail(1u, 0u); }

void TIM15_IRQHandler(void) {
    TIM15_SR = 0u;
    g_tim15_irqs = g_tim15_irqs + 1u;
    GPIOA_ODR ^= 1u;
}

void Reset_Handler(void) {
    SCB_CPACR = 0x00F00000u; /* enable CP10/CP11 before any FP code */
    copy_data_zero_bss();
    (void)main();
    test_fail(2u, g_tim15_irqs);
}

static uint32_t fpu_bits(float a, float b, float c) {
    volatile float res = a * b + c;
    union { float f; uint32_t u; } conv;
    conv.f = res;
    return conv.u;
}

int main(void) {
    GPIOA_MODER = 1u;
    GPIOA_ODR = 0u;
    uint32_t bits = fpu_bits(2.5f, 3.0f, 0.75f); /* 8.25f = 0x41040000 */
    g_sram2_word = 0x5A5AC33Cu;
    if (bits != 0x41040000u || g_sram2_word != 0x5A5AC33Cu) {
        test_fail(3u, bits);
    }
    RNG_CR = (1u << 2);
    if ((RNG_SR & 1u) == 0u) {
        test_fail(4u, RNG_SR);
    }
    NVIC_ISER0 = (1u << 24);
    TIM15_ARR = 39u;
    TIM15_DIER = 1u;
    TIM15_CR1 = 1u;
    for (uint32_t i = 0; i < 40000u; i++) {
        if (g_tim15_irqs >= 2u) break;
    }
    TIM15_CR1 = 0u;
    if (g_tim15_irqs < 2u) {
        test_fail(5u, g_tim15_irqs);
    }
    LPUART1_TDR = 'L';
    LPUART1_TDR = '4';
    test_pass(bits, g_tim15_irqs);
    return 0;
}
