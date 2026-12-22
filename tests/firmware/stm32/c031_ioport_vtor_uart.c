/* STM32C031C6T6 bare-metal E2E test: IOPORT GPIOA, VTOR, USART1 v2 TX, TIM3 IRQ 16. */
#include "stm32_test.h"

#define SCB_VTOR     MMIO32(0xE000ED08u)
#define GPIOA_MODER  MMIO32(0x50000000u)
#define GPIOA_ODR    MMIO32(0x50000014u)
#define USART1_TDR   MMIO32(0x40013828u)
#define TIM3_CR1     MMIO32(0x40000400u)
#define TIM3_DIER    MMIO32(0x4000040Cu)
#define TIM3_SR      MMIO32(0x40000410u)
#define TIM3_ARR     MMIO32(0x4000042Cu)

static volatile uint32_t g_irqs = 0u;

void Reset_Handler(void);
void Default_Handler(void);
void TIM3_IRQHandler(void);
int main(void);

__attribute__((section(".isr_vector"), used))
const void *const g_vector_table[16 + 32] = {
    [0] = &_estack,
    [1] = Reset_Handler,
    [2 ... 31] = Default_Handler,
    [16 + 16] = TIM3_IRQHandler,
    [33 ... 47] = Default_Handler,
};

void Default_Handler(void) { test_fail(1u, 0u); }

void TIM3_IRQHandler(void) {
    TIM3_SR = 0u;
    g_irqs = g_irqs + 1u;
    GPIOA_ODR ^= 1u;
}

void Reset_Handler(void) {
    copy_data_zero_bss();
    (void)main();
    test_fail(2u, g_irqs);
}

int main(void) {
    /* Verify writable Cortex-M0+ VTOR, then restore flash base */
    SCB_VTOR = 0x08001000u;
    uint32_t vtor = SCB_VTOR;
    SCB_VTOR = 0x08000000u;
    if (vtor != 0x08001000u) {
        test_fail(3u, vtor);
    }

    GPIOA_MODER = 1u;
    GPIOA_ODR = 0u;
    NVIC_ISER0 = (1u << 16);
    TIM3_ARR = 39u;
    TIM3_DIER = 1u;
    TIM3_CR1 = 1u;

    for (uint32_t i = 0; i < 40000u; i++) {
        if (g_irqs >= 3u) break;
    }
    TIM3_CR1 = 0u;
    if (g_irqs < 3u) {
        test_fail(4u, g_irqs);
    }
    USART1_TDR = 'C';
    USART1_TDR = '0';
    test_pass(vtor, g_irqs);
    return 0;
}
