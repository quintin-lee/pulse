/*
 * STM32F030 + ST7735 (128x160) SPI1 RGB565 gradient demo.
 *
 * Pinout (matches preset "stm32f0-st7735-tft"):
 *   PA2 -> RST (active low)
 *   PA3 -> DC  (0 = command, 1 = data)
 *   PA4 -> CS  (active low)
 *   PA5 -> SPI1_SCK
 *   PA7 -> SPI1_MOSI
 */
#include <stdint.h>

#define RCC_AHBENR   (*(volatile uint32_t *)0x40021014u)
#define RCC_APB2ENR  (*(volatile uint32_t *)0x40021018u)
#define GPIOA_MODER  (*(volatile uint32_t *)0x48000000u)
#define GPIOA_ODR    (*(volatile uint32_t *)0x48000014u)
#define SPI1_CR1     (*(volatile uint32_t *)0x40013000u)
#define SPI1_DR      (*(volatile uint32_t *)0x4001300Cu)

#define PIN_RST (1u << 2)
#define PIN_DC  (1u << 3)
#define PIN_CS  (1u << 4)

static void tft_cmd(uint8_t cmd) {
    GPIOA_ODR = PIN_RST; /* CS=0, DC=0 */
    SPI1_DR = cmd;
}

static void tft_data(uint8_t data) {
    GPIOA_ODR = PIN_RST | PIN_DC; /* CS=0, DC=1 */
    SPI1_DR = data;
}

int main(void) {
    RCC_AHBENR |= (1u << 17);  /* GPIOA */
    RCC_APB2ENR |= (1u << 12); /* SPI1 */
    GPIOA_MODER = 0x00008950u; /* PA2..PA4 output, PA5/PA7 AF */
    SPI1_CR1 = (1u << 2) | (1u << 6);

    GPIOA_ODR = PIN_RST | PIN_CS;

    tft_cmd(0x11); /* SLPOUT */
    tft_cmd(0x36); /* MADCTL = RGB */
    tft_data(0x00);
    tft_cmd(0x29); /* DISPON */

    tft_cmd(0x2A); /* CASET: 0..127 */
    tft_data(0);
    tft_data(0);
    tft_data(0);
    tft_data(127);

    tft_cmd(0x2B); /* RASET: 0..159 */
    tft_data(0);
    tft_data(0);
    tft_data(0);
    tft_data(159);

    tft_cmd(0x2C); /* RAMWR: 2D RGB565 gradient (shift-only for Cortex-M0 -nostdlib) */
    for (uint32_t y = 0; y < 160; y++) {
        uint16_t g6 = (uint16_t)((y * 103u) >> 8);
        for (uint32_t x = 0; x < 128; x++) {
            uint16_t r5 = (uint16_t)(x >> 2);
            uint16_t b5 = 31u - r5;
            uint16_t color = (r5 << 11) | (g6 << 5) | b5;
            tft_data(color >> 8);
            tft_data(color & 0xFF);
        }
    }

    GPIOA_ODR = PIN_RST | PIN_CS;
    for (;;) {
        __asm__ volatile("wfi");
    }
}
