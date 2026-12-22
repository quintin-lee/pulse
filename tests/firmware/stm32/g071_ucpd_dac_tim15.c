/* STM32G071RBT6 bare-metal E2E test: IOPORT, DAC, UCPD1 IRQ8, TIM15 IRQ20, USART1 TX. */
#include "stm32_test.h"

#define GPIOA_MODER  MMIO32(0x50000000u)
#define GPIOA_ODR    MMIO32(0x50000014u)
#define USART1_TDR   MMIO32(0x40013828u)
#define DAC_CR       MMIO32(0x40007400u)
#define DAC_DHR12R1  MMIO32(0x40007408u)
#define DAC_DOR1     MMIO32(0x4000742Cu)
#define UCPD1_PDCNTL MMIO32(0x4000A014u)
#define UCPD1_IMR    MMIO32(0x4000A024u)
#define UCPD1_ICR    MMIO32(0x4000A028u)
#define TIM15_CR1    MMIO32(0x40014000u)
#define TIM15_DIER   MMIO32(0x4001400Cu)
#define TIM15_SR     MMIO32(0x40014010u)
#define TIM15_ARR    MMIO32(0x4001402Cu)

static volatile uint32_t g_ucpd_irqs = 0u;
static volatile uint32_t g_tim15_irqs = 0u;

void Reset_Handler(void);
void Default_Handler(void);
void UCPD1_IRQHandler(void);
void TIM15_IRQHandler(void);
int main(void);

__attribute__((section(".isr_vector"), used))
const void *const g_vector_table[16 + 32] = {
    [0] = &_estack,
    [1] = Reset_Handler,
    [2 ... 23] = Default_Handler,
    [16 + 8] = UCPD1_IRQHandler,
    [25 ... 35] = Default_Handler,
    [16 + 20] = TIM15_IRQHandler,
    [37 ... 47] = Default_Handler,
};

void Default_Handler(void) { test_fail(1u, 0u); }

void UCPD1_IRQHandler(void) {
    UCPD1_ICR = 0x1Fu;
    g_ucpd_irqs = g_ucpd_irqs + 1u;
}

void TIM15_IRQHandler(void) {
    TIM15_SR = 0u;
    g_tim15_irqs = g_tim15_irqs + 1u;
    GPIOA_ODR ^= 1u;
}

void Reset_Handler(void) {
    copy_data_zero_bss();
    (void)main();
    test_fail(2u, g_tim15_irqs);
}

int main(void) {
    GPIOA_MODER = 1u;
    GPIOA_ODR = 0u;
    DAC_CR = 1u;
    DAC_DHR12R1 = 0x0AAAu;
    uint32_t dor = DAC_DOR1;
    if (dor != 0x0AAAu) {
        test_fail(3u, dor);
    }

    NVIC_ISER0 = (1u << 8) | (1u << 20);
    UCPD1_IMR = (1u << 1) | (1u << 3); /* PD_READY | TX_DONE */
    UCPD1_PDCNTL = 1u;                 /* PD_START */

    TIM15_ARR = 39u;
    TIM15_DIER = 1u;
    TIM15_CR1 = 1u;
    for (uint32_t i = 0; i < 40000u; i++) {
        if (g_ucpd_irqs >= 1u && g_tim15_irqs >= 2u) break;
    }
    TIM15_CR1 = 0u;
    if (g_ucpd_irqs < 1u || g_tim15_irqs < 2u) {
        test_fail(4u, (g_ucpd_irqs << 16) | g_tim15_irqs);
    }
    USART1_TDR = 'G';
    USART1_TDR = '0';
    test_pass(dor, (g_ucpd_irqs << 16) | g_tim15_irqs);
    return 0;
}
