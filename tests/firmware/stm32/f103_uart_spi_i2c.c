/* STM32F103C8T6 bare-metal E2E test: USART1, SPI1, and I2C1 (instant & cycle-accurate). */
#include "stm32_test.h"

#define USART1_SR   MMIO32(0x40013800u)
#define USART1_DR   MMIO32(0x40013804u)
#define USART1_BRR  MMIO32(0x40013808u)
#define USART1_CR1  MMIO32(0x4001380Cu)

#define SPI1_CR1    MMIO32(0x40013000u)
#define SPI1_SR     MMIO32(0x40013008u)
#define SPI1_DR     MMIO32(0x4001300Cu)

#define I2C1_CR1    MMIO32(0x40005400u)
#define I2C1_DR     MMIO32(0x40005410u)
#define I2C1_SR1    MMIO32(0x40005414u)
#define I2C1_SR2    MMIO32(0x40005418u)
#define I2C1_CCR    MMIO32(0x4000541Cu)

void Reset_Handler(void);
void Default_Handler(void);
int main(void);

__attribute__((section(".isr_vector"), used))
const void *const g_vector_table[16 + 60] = {
    [0] = &_estack,
    [1] = Reset_Handler,
    [2 ... 75] = Default_Handler,
};

void Default_Handler(void) {
    test_fail(1u, 0u);
}

void Reset_Handler(void) {
    copy_data_zero_bss();
    (void)main();
    test_fail(2u, 0u);
}

int main(void) {
    /* 1. USART1: send "OK" */
    USART1_BRR = 139u;
    USART1_CR1 = (1u << 13) | (1u << 3) | (1u << 2); /* UE | TE | RE */
    while ((USART1_SR & (1u << 7)) == 0u) {}
    USART1_DR = (uint32_t)'O';
    while ((USART1_SR & (1u << 7)) == 0u) {}
    USART1_DR = (uint32_t)'K';
    while ((USART1_SR & (1u << 6)) == 0u) {} /* TC */

    /* 2. SPI1: master exchange 0xA5 */
    SPI1_CR1 = (1u << 6) | (1u << 2) | (2u << 3); /* SPE | MSTR | BR=/8 */
    SPI1_DR = 0xA5u;
    while (((SPI1_SR & 1u) == 0u) || ((SPI1_SR & (1u << 7)) != 0u)) {}
    uint32_t spi_rx = SPI1_DR & 0xFFu;

    /* 3. I2C1: START -> addr(0x50 W) -> reg(0x10) -> data(0x7E) -> STOP */
    I2C1_CCR = 40u;
    I2C1_CR1 = (1u << 8) | 1u; /* START | PE */
    while ((I2C1_SR1 & 1u) == 0u) {} /* SB */
    I2C1_DR = (0x50u << 1);
    while ((I2C1_SR1 & (1u << 1)) == 0u) {} /* ADDR */
    (void)I2C1_SR2;
    I2C1_DR = 0x10u;
    while ((I2C1_SR1 & (1u << 7)) == 0u) {} /* TXE */
    I2C1_DR = 0x7Eu;
    while ((I2C1_SR1 & (1u << 2)) == 0u) {} /* BTF */
    I2C1_CR1 = (1u << 9) | 1u; /* STOP | PE */

    test_pass(spi_rx, 2u);
    return 0;
}
