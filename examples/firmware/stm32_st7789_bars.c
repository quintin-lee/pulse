/*
 * STM32F103C8T6 + ST7789 (240x240) SPI1 color-bar demo (bare-metal register access).
 *
 * Pinout (matches preset "stm32f1-st7789-tft"):
 *   PA1 -> BL  (backlight, active high)
 *   PA2 -> RST (reset, active low)
 *   PA3 -> DC  (0 = command, 1 = data)
 *   PA4 -> CS  (chip select, active low)
 *   PA5 -> SPI1_SCK
 *   PA7 -> SPI1_MOSI
 */
#include <stdint.h>

#define RCC_APB2ENR   (*(volatile uint32_t *)0x40021018u)
#define GPIOA_CRL     (*(volatile uint32_t *)0x40010800u)
#define GPIOA_ODR     (*(volatile uint32_t *)0x4001080Cu)
#define SPI1_CR1      (*(volatile uint32_t *)0x40013000u)
#define SPI1_DR       (*(volatile uint32_t *)0x4001300Cu)

#define PIN_BL  (1u << 1)
#define PIN_RST (1u << 2)
#define PIN_DC  (1u << 3)
#define PIN_CS  (1u << 4)

static void tft_cmd(uint8_t cmd) {
    GPIOA_ODR = PIN_BL | PIN_RST; // CS=0, DC=0
    SPI1_DR = cmd;
}

static void tft_data(uint8_t data) {
    GPIOA_ODR = PIN_BL | PIN_RST | PIN_DC; // CS=0, DC=1
    SPI1_DR = data;
}

static void tft_set_window(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1) {
    tft_cmd(0x2A); // CASET
    tft_data(x0 >> 8);
    tft_data(x0 & 0xFF);
    tft_data(x1 >> 8);
    tft_data(x1 & 0xFF);

    tft_cmd(0x2B); // RASET
    tft_data(y0 >> 8);
    tft_data(y0 & 0xFF);
    tft_data(y1 >> 8);
    tft_data(y1 & 0xFF);

    tft_cmd(0x2C); // RAMWR
}

int main(void) {
    /* Enable GPIOA + SPI1 clocks */
    RCC_APB2ENR |= (1u << 2) | (1u << 12);
    /* Configure PA1..PA4 output, PA5/PA7 AF push-pull (2MHz) */
    GPIOA_CRL = 0x90922220u;
    /* Enable SPI1 master */
    SPI1_CR1 = (1u << 2) | (1u << 6);

    /* Release reset & enable backlight */
    GPIOA_ODR = PIN_BL | PIN_RST | PIN_CS;

    /* ST7789 init */
    tft_cmd(0x11); /* SLPOUT */
    tft_cmd(0x3A); /* COLMOD = RGB565 */
    tft_data(0x55);
    tft_cmd(0x20); /* INVOFF for straightforward RGB preview */
    tft_cmd(0x29); /* DISPON */

    /* Draw 8 vertical color bars across 240x240 */
    static const uint16_t bars[8] = {
        0xF800, /* Red */
        0xFD20, /* Orange */
        0xFFE0, /* Yellow */
        0x07E0, /* Green */
        0x07FF, /* Cyan */
        0x001F, /* Blue */
        0xF81F, /* Magenta */
        0xFFFF, /* White */
    };

    tft_set_window(0, 0, 239, 239);
    for (uint32_t y = 0; y < 240; y++) {
        for (uint32_t x = 0; x < 240; x++) {
            uint16_t c = bars[(x / 30) & 7];
            tft_data(c >> 8);
            tft_data(c & 0xFF);
        }
    }

    GPIOA_ODR = PIN_BL | PIN_RST | PIN_CS;
    for (;;) {
        __asm__ volatile("wfi");
    }
}
