/* STM32F407ZET6 bare-metal E2E test: FPv4-SP FPU, CCM RAM, and 3-hop DMA1 P2P DAG. */
#include "stm32_test.h"

#define DMA1_BASE   0x40026000u
#define DMA1_P2P(i) MMIO32(DMA1_BASE + 0xD0u + ((i) * 4u))

#define DMA_CR(s)   MMIO32(DMA1_BASE + 0x10u + ((s) * 0x18u))
#define DMA_NDTR(s) MMIO32(DMA1_BASE + 0x14u + ((s) * 0x18u))
#define DMA_PAR(s)  MMIO32(DMA1_BASE + 0x18u + ((s) * 0x18u))
#define DMA_M0AR(s) MMIO32(DMA1_BASE + 0x1Cu + ((s) * 0x18u))

static volatile uint32_t ccm_buf[4] __attribute__((section(".ccmram")));
static volatile uint32_t sram_src[2];
static volatile uint32_t sram_b1[2];
static volatile uint32_t sram_b2[2];
static volatile uint32_t sram_b3[2];

void Reset_Handler(void);
void Default_Handler(void);
int main(void);

__attribute__((section(".isr_vector"), used))
const void *const g_vector_table[16 + 82] = {
    [0] = &_estack,
    [1] = Reset_Handler,
    [2 ... 97] = Default_Handler,
};

void Default_Handler(void) {
    test_fail(1u, 0u);
}

void Reset_Handler(void) {
    copy_data_zero_bss();
    /* Enable FPv4-SP (CP10 & CP11 full access) */
    SCB_CPACR |= (0xFu << 20);
    __asm volatile("dsb\nisb");
    (void)main();
    test_fail(2u, 0u);
}

int main(void) {
    /* 1. FPv4-SP single-precision float + CCM RAM read/write */
    volatile float a = 3.5f;
    volatile float b = 2.0f;
    volatile float c = a * b + 1.25f; /* 8.25f = 0x41040000 */
    union {
        float f;
        uint32_t u;
    } bits;
    bits.f = c;
    ccm_buf[0] = bits.u;
    uint32_t fpu_bits = MMIO32(0x10000000u);
    if (fpu_bits != 0x41040000u) {
        test_fail(3u, fpu_bits);
    }

    /* 2. DMA1 3-hop P2P DAG: stream0 -> stream1 -> stream2 */
    sram_src[0] = 0xCAFEBABEu;
    sram_src[1] = 0x12345678u;
    sram_b1[0] = 0u;
    sram_b1[1] = 0u;
    sram_b2[0] = 0u;
    sram_b2[1] = 0u;
    sram_b3[0] = 0u;
    sram_b3[1] = 0u;

    uint32_t cfg = (2u << 6) | (1u << 9) | (1u << 10) | (2u << 11) | (2u << 13);

    DMA_NDTR(1) = 2u;
    DMA_PAR(1) = (uint32_t)sram_b1;
    DMA_M0AR(1) = (uint32_t)sram_b2;
    DMA_CR(1) = cfg;

    DMA_NDTR(2) = 2u;
    DMA_PAR(2) = (uint32_t)sram_b2;
    DMA_M0AR(2) = (uint32_t)sram_b3;
    DMA_CR(2) = cfg;

    DMA1_P2P(0) = 1u | (1u << 4);
    DMA1_P2P(1) = 2u | (1u << 4);

    DMA_NDTR(0) = 2u;
    DMA_PAR(0) = (uint32_t)sram_src;
    DMA_M0AR(0) = (uint32_t)sram_b1;
    DMA_CR(0) = cfg | 1u; /* EN triggers synchronous multi-hop chain */

    if (sram_b3[0] != 0xCAFEBABEu || sram_b3[1] != 0x12345678u) {
        test_fail(4u, sram_b3[0]);
    }
    test_pass(fpu_bits, sram_b3[0]);
    return 0;
}
