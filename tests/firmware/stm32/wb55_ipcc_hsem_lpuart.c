/* STM32WB55RGV6 bare-metal E2E test: AHB2 GPIO, HSEM IRQ46, IPCC virtual CPU2 IRQ44/45, LPUART1, RNG. */
#include "stm32_test.h"

#define GPIOA_MODER  MMIO32(0x48000000u)
#define GPIOA_ODR    MMIO32(0x48000014u)
#define LPUART1_TDR  MMIO32(0x40008028u)
#define RNG_CR       MMIO32(0x58001000u)
#define RNG_SR       MMIO32(0x58001004u)
#define IPCC_C1CR    MMIO32(0x58000C00u)
#define IPCC_C1MR    MMIO32(0x58000C04u)
#define IPCC_C1SCR   MMIO32(0x58000C08u)
#define HSEM_R0      MMIO32(0x58001400u)
#define HSEM_RLR0    MMIO32(0x58001480u)
#define HSEM_C1IER   MMIO32(0x58001500u)
#define HSEM_C1ICR   MMIO32(0x58001504u)

static volatile uint32_t g_rx_irqs = 0u;
static volatile uint32_t g_tx_irqs = 0u;
static volatile uint32_t g_hsem_irqs = 0u;

void Reset_Handler(void);
void Default_Handler(void);
void IPCC_RX_IRQHandler(void);
void IPCC_TX_IRQHandler(void);
void HSEM_IRQHandler(void);
int main(void);

__attribute__((section(".isr_vector"), used))
const void *const g_vector_table[16 + 63] = {
    [0] = &_estack,
    [1] = Reset_Handler,
    [2 ... 59] = Default_Handler,
    [16 + 44] = IPCC_RX_IRQHandler,
    [16 + 45] = IPCC_TX_IRQHandler,
    [16 + 46] = HSEM_IRQHandler,
    [63 ... 78] = Default_Handler,
};

void Default_Handler(void) { test_fail(1u, 0u); }

void IPCC_RX_IRQHandler(void) {
    IPCC_C1SCR = 1u; /* clear RX ch0 */
    g_rx_irqs = g_rx_irqs + 1u;
}

void IPCC_TX_IRQHandler(void) {
    IPCC_C1CR &= ~(1u << 16); /* disable TXFIE after ack, keep RXOIE enabled */
    g_tx_irqs = g_tx_irqs + 1u;
}

void HSEM_IRQHandler(void) {
    HSEM_C1ICR = 1u;
    g_hsem_irqs = g_hsem_irqs + 1u;
    GPIOA_ODR ^= 1u;
}

void Reset_Handler(void) {
    SCB_CPACR = 0x00F00000u;
    copy_data_zero_bss();
    (void)main();
    test_fail(2u, g_hsem_irqs);
}

int main(void) {
    GPIOA_MODER = 1u;
    GPIOA_ODR = 0u;
    RNG_CR = (1u << 2);
    if ((RNG_SR & 1u) == 0u) {
        test_fail(3u, RNG_SR);
    }

    /* Enable IRQ 44, 45, 46 (NVIC_ISER1 bits 12, 13, 14) */
    NVIC_ISER1 = (1u << 12) | (1u << 13) | (1u << 14);

    /* HSEM 1-step lock then unlock triggers IRQ46 */
    uint32_t rlr = HSEM_RLR0;
    if ((rlr & (1u << 31)) == 0u) {
        test_fail(4u, rlr);
    }
    HSEM_C1IER = 1u;
    HSEM_R0 = (4u << 8);

    /* IPCC virtual CPU2 handshake triggers RX IRQ44 & TX IRQ45 */
    IPCC_C1MR = 0u;
    IPCC_C1CR = 1u | (1u << 16);
    IPCC_C1SCR = (1u << 16);

    for (uint32_t i = 0; i < 10000u; i++) {
        if (g_rx_irqs >= 1u && g_tx_irqs >= 1u && g_hsem_irqs >= 1u) break;
    }
    if (g_rx_irqs < 1u || g_tx_irqs < 1u || g_hsem_irqs < 1u) {
        test_fail(5u, (g_rx_irqs << 16) | (g_tx_irqs << 8) | g_hsem_irqs);
    }
    LPUART1_TDR = 'W';
    LPUART1_TDR = 'B';
    test_pass((g_rx_irqs << 16) | (g_tx_irqs << 8) | g_hsem_irqs, RNG_SR & 1u);
    return 0;
}
