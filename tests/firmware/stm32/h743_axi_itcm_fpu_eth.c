/* STM32H743VIT6 bare-metal E2E test: AXI SRAM, ITCM, single-precision FPU, AHB4 GPIO, USART1, ETH PHYID1, RNG. */
#include "stm32_test.h"

#define ITCM_WORD    MMIO32(0x00000000u)
#define GPIOA_MODER  MMIO32(0x58020000u)
#define GPIOA_ODR    MMIO32(0x58020014u)
#define USART1_TDR   MMIO32(0x40011028u)
#define ETH_MIIAR    MMIO32(0x40028010u)
#define ETH_MIIDR    MMIO32(0x40028014u)
#define RNG_CR       MMIO32(0x48021800u)
#define RNG_SR       MMIO32(0x48021804u)

__attribute__((section(".axisram")))
static volatile uint32_t g_axi_word;

void Reset_Handler(void);
void Default_Handler(void);
int main(void);

__attribute__((section(".isr_vector"), used))
const void *const g_vector_table[16 + 96] = {
    [0] = &_estack,
    [1] = Reset_Handler,
    [2 ... 111] = Default_Handler,
};

void Default_Handler(void) { test_fail(1u, 0u); }

void Reset_Handler(void) {
    SCB_CPACR = 0x00F00000u; /* enable CP10/CP11 (FPv4-SP compatible single-precision) */
    copy_data_zero_bss();
    (void)main();
    test_fail(2u, 0u);
}

static uint32_t fpu_bits(float a, float b, float c) {
    volatile float res = a * b + c;
    union { float f; uint32_t u; } conv;
    conv.f = res;
    return conv.u;
}

int main(void) {
    GPIOA_MODER = 1u;
    GPIOA_ODR = 1u;
    g_axi_word = 0x1234ABCDu;
    ITCM_WORD = 0xA55A1234u;
    if (g_axi_word != 0x1234ABCDu || ITCM_WORD != 0xA55A1234u) {
        test_fail(3u, g_axi_word);
    }
    uint32_t bits = fpu_bits(2.5f, 3.0f, 0.75f); /* 8.25f = 0x41040000 */
    if (bits != 0x41040000u) {
        test_fail(4u, bits);
    }
    ETH_MIIAR = (2u << 6) | 1u;
    uint32_t phyid1 = ETH_MIIDR;
    if (phyid1 != 0x88E1u) {
        test_fail(5u, phyid1);
    }
    RNG_CR = (1u << 2);
    if ((RNG_SR & 1u) == 0u) {
        test_fail(6u, RNG_SR);
    }
    USART1_TDR = 'H';
    USART1_TDR = '7';
    test_pass(bits, phyid1);
    return 0;
}
