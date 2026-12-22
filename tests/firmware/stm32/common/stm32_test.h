#ifndef PULSE_STM32_TEST_H
#define PULSE_STM32_TEST_H

typedef __UINT8_TYPE__   uint8_t;
typedef __UINT16_TYPE__  uint16_t;
typedef __UINT32_TYPE__  uint32_t;
typedef __INT32_TYPE__   int32_t;

#define MMIO32(addr) (*(volatile uint32_t *)(addr))

#define SCB_CPACR   MMIO32(0xE000ED88u)
#define NVIC_ISER0  MMIO32(0xE000E100u)
#define NVIC_ISER1  MMIO32(0xE000E104u)
#define NVIC_ISER2  MMIO32(0xE000E108u)

extern uint32_t _estack;
extern uint32_t _sidata;
extern uint32_t _sdata;
extern uint32_t _edata;
extern uint32_t _sbss;
extern uint32_t _ebss;

/* Shared SRAM test result mailbox reserved at _estack (top 256 bytes of SRAM). */
#define TEST_MBOX         ((volatile uint32_t *)&_estack)
#define TEST_MAGIC        0x50554C53u /* "PULS" */
#define TEST_STATUS_PASS  0x00000001u

static inline void copy_data_zero_bss(void) {
    uint32_t *src = &_sidata;
    uint32_t *dst = &_sdata;
    while (dst < &_edata) {
        *dst++ = *src++;
    }
    dst = &_sbss;
    while (dst < &_ebss) {
        *dst++ = 0u;
    }
}

static inline void test_pass(uint32_t d0, uint32_t d1) {
    TEST_MBOX[2] = d0;
    TEST_MBOX[3] = d1;
    TEST_MBOX[1] = TEST_STATUS_PASS;
    TEST_MBOX[0] = TEST_MAGIC;
    while (1) {
        __asm volatile("wfi");
    }
}

static inline void test_fail(uint32_t code, uint32_t d0) {
    TEST_MBOX[2] = d0;
    TEST_MBOX[3] = 0u;
    TEST_MBOX[1] = 0xDEAD0000u | (code & 0xFFFFu);
    TEST_MBOX[0] = TEST_MAGIC;
    while (1) {
        __asm volatile("wfi");
    }
}

#endif /* PULSE_STM32_TEST_H */
