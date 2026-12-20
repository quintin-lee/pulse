/*
 * STM32F103C8T6 + ST7789 (240x240) + CST816S I2C Touch Paint Demo
 *
 * Pinout (matches preset "stm32f1-st7789-tft"):
 *   PA1 -> BL, PA2 -> RST, PA3 -> DC, PA4 -> CS, PA5 -> SPI1_SCK, PA7 -> SPI1_MOSI
 *   I2C1 (0x40005400) -> CST816S capacitive touch controller (7-bit addr 0x15)
 *
 * Usage:
 *   - Click/drag on the 2D or 3D TFT screen to paint.
 *   - Tap top palette swatches (y < 28) to switch brush color or clear canvas.
 */
#include <stdint.h>

#define RCC_APB2ENR   (*(volatile uint32_t *)0x40021018u)
#define RCC_APB1ENR   (*(volatile uint32_t *)0x4002101Cu)
#define GPIOA_CRL     (*(volatile uint32_t *)0x40010800u)
#define GPIOA_ODR     (*(volatile uint32_t *)0x4001080Cu)
#define SPI1_CR1      (*(volatile uint32_t *)0x40013000u)
#define SPI1_DR       (*(volatile uint32_t *)0x4001300Cu)

#define I2C1_CR1      (*(volatile uint32_t *)0x40005400u)
#define I2C1_DR       (*(volatile uint32_t *)0x40005410u)
#define I2C1_SR1      (*(volatile uint32_t *)0x40005414u)
#define I2C1_SR2      (*(volatile uint32_t *)0x40005418u)

#define PIN_BL  (1u << 1)
#define PIN_RST (1u << 2)
#define PIN_DC  (1u << 3)
#define PIN_CS  (1u << 4)

static void tft_cmd(uint8_t cmd) {
    GPIOA_ODR = PIN_BL | PIN_RST;
    SPI1_DR = cmd;
}

static void tft_data(uint8_t data) {
    GPIOA_ODR = PIN_BL | PIN_RST | PIN_DC;
    SPI1_DR = data;
}

static void tft_fill_rect(uint16_t x0, uint16_t y0, uint16_t w, uint16_t h, uint16_t rgb565) {
    uint16_t x1 = (uint16_t)(x0 + w - 1u);
    uint16_t y1 = (uint16_t)(y0 + h - 1u);
    if (x0 >= 240u || y0 >= 240u) return;
    if (x1 >= 240u) x1 = 239u;
    if (y1 >= 240u) y1 = 239u;

    tft_cmd(0x2A);
    tft_data((uint8_t)(x0 >> 8)); tft_data((uint8_t)x0);
    tft_data((uint8_t)(x1 >> 8)); tft_data((uint8_t)x1);
    tft_cmd(0x2B);
    tft_data((uint8_t)(y0 >> 8)); tft_data((uint8_t)y0);
    tft_data((uint8_t)(y1 >> 8)); tft_data((uint8_t)y1);
    tft_cmd(0x2C);

    uint8_t hi = (uint8_t)(rgb565 >> 8);
    uint8_t lo = (uint8_t)(rgb565 & 0xFFu);
    uint32_t count = (uint32_t)(x1 - x0 + 1u) * (uint32_t)(y1 - y0 + 1u);
    GPIOA_ODR = PIN_BL | PIN_RST | PIN_DC;
    for (uint32_t i = 0; i < count; i++) {
        SPI1_DR = hi;
        SPI1_DR = lo;
    }
    GPIOA_ODR = PIN_BL | PIN_RST | PIN_CS;
}

static const uint16_t PALETTE[6] = {
    0xF800u, /* Red */
    0x07E0u, /* Green */
    0x001Fu, /* Blue */
    0xFFE0u, /* Yellow */
    0x07FFu, /* Cyan */
    0xFFFFu, /* White */
};

static void draw_palette(uint16_t selected) {
    for (uint16_t i = 0; i < 6u; i++) {
        uint16_t sx = (uint16_t)(i * 34u);
        tft_fill_rect(sx, 0u, 34u, 28u, PALETTE[i]);
        if (i == selected) {
            uint16_t border = (i == 5u || i == 3u) ? 0x0000u : 0xFFFFu;
            tft_fill_rect(sx, 0u, 34u, 3u, border);
            tft_fill_rect(sx, 25u, 34u, 3u, border);
            tft_fill_rect(sx, 0u, 3u, 28u, border);
            tft_fill_rect((uint16_t)(sx + 31u), 0u, 3u, 28u, border);
        }
    }
    /* Clear button on top-right (dark gray with red center dot) */
    tft_fill_rect(204u, 0u, 36u, 28u, 0x3186u);
    tft_fill_rect(218u, 10u, 8u, 8u, 0xF800u);
    tft_fill_rect(0u, 28u, 240u, 2u, 0x632Cu);
}

static void clear_canvas(void) {
    tft_fill_rect(0u, 30u, 240u, 210u, 0x0841u);
}

static void i2c1_read_cst816s(uint8_t *fingers, uint16_t *tx, uint16_t *ty) {
    /* Write start register 0x02 (FingerNum) to CST816S (0x15) */
    I2C1_CR1 |= (1u << 8); /* START */
    (void)I2C1_SR1;
    I2C1_DR = (0x15u << 1) | 0u;
    (void)I2C1_SR1; (void)I2C1_SR2;
    I2C1_DR = 0x02u;
    I2C1_CR1 |= (1u << 9); /* STOP */

    /* Read 5 bytes: FingerNum, XposH, XposL, YposH, YposL */
    I2C1_CR1 |= (1u << 8) | (1u << 10); /* START + ACK */
    (void)I2C1_SR1;
    I2C1_DR = (0x15u << 1) | 1u;
    (void)I2C1_SR1; (void)I2C1_SR2;

    uint8_t fn = (uint8_t)I2C1_DR;
    uint8_t xh = (uint8_t)I2C1_DR;
    uint8_t xl = (uint8_t)I2C1_DR;
    uint8_t yh = (uint8_t)I2C1_DR;
    uint8_t yl = (uint8_t)I2C1_DR;
    I2C1_CR1 |= (1u << 9); /* STOP */

    *fingers = fn;
    *tx = (uint16_t)(((xh & 0x0Fu) << 8) | xl);
    *ty = (uint16_t)(((yh & 0x0Fu) << 8) | yl);
}

int main(void) {
    RCC_APB2ENR |= (1u << 2) | (1u << 12); /* GPIOA + SPI1 */
    RCC_APB1ENR |= (1u << 21);             /* I2C1 */
    GPIOA_CRL = 0xB4B33330u;
    SPI1_CR1 = (1u << 2) | (1u << 6);      /* MSTR | SPE */
    I2C1_CR1 = (1u << 0);                  /* PE */

    tft_cmd(0x01); /* SWRESET */
    tft_cmd(0x11); /* SLPOUT */
    tft_cmd(0x3A); tft_data(0x55); /* RGB565 */
    tft_cmd(0x20); /* INVOFF (true RGB colors) */
    tft_cmd(0x29); /* DISPON */

    uint16_t selected = 4u; /* Cyan */
    uint16_t brush = PALETTE[selected];
    draw_palette(selected);
    clear_canvas();

    for (;;) {
        uint8_t fingers = 0;
        uint16_t tx = 0, ty = 0;
        i2c1_read_cst816s(&fingers, &tx, &ty);
        if (fingers > 0u) {
            if (ty < 28u) {
                if (tx >= 204u) {
                    clear_canvas();
                } else {
                    uint16_t idx = (uint16_t)(tx / 34u);
                    if (idx < 6u && idx != selected) {
                        selected = idx;
                        brush = PALETTE[selected];
                        draw_palette(selected);
                    }
                }
            } else {
                uint16_t bx = tx >= 3u ? (uint16_t)(tx - 3u) : 0u;
                uint16_t by = ty >= 33u ? (uint16_t)(ty - 3u) : 30u;
                tft_fill_rect(bx, by, 7u, 7u, brush);
            }
        }
        for (volatile uint32_t d = 0; d < 2000u; d++) {
            __asm__ volatile("nop");
        }
    }
}

__attribute__((naked)) void Reset_Handler(void) {
    __asm__ volatile("bl main\nb .\n");
}

__attribute__((section(".isr_vector"), used))
const uint32_t vectors[2] = {
    0x20005000u,
    (uint32_t)Reset_Handler,
};
