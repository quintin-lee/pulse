/*
 * STM32F407ZET6 + ILI9341 (240x320) via FSMC Bank1 NE4 16-bit 8080 interface.
 *
 * Matches preset "stm32f407-ili9341-fsmc":
 *   LCD_REG (A6 = 0): 0x6C00_0000
 *   LCD_RAM (A6 = 1): 0x6C00_0080
 */
#include <stdint.h>

#define LCD_REG (*(volatile uint16_t *)0x6C000000u)
#define LCD_RAM (*(volatile uint16_t *)0x6C000080u)

#define W 240u
#define H 320u

static void lcd_set_window(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1) {
    LCD_REG = 0x2A; /* CASET */
    LCD_RAM = x0 >> 8;
    LCD_RAM = x0 & 0xFF;
    LCD_RAM = x1 >> 8;
    LCD_RAM = x1 & 0xFF;

    LCD_REG = 0x2B; /* RASET */
    LCD_RAM = y0 >> 8;
    LCD_RAM = y0 & 0xFF;
    LCD_RAM = y1 >> 8;
    LCD_RAM = y1 & 0xFF;

    LCD_REG = 0x2C; /* RAMWR */
}

static void lcd_fill_rect(uint16_t x, uint16_t y, uint16_t w, uint16_t h, uint16_t color) {
    lcd_set_window(x, y, x + w - 1, y + h - 1);
    uint32_t total = (uint32_t)w * h;
    for (uint32_t i = 0; i < total; i++) {
        LCD_RAM = color;
    }
}

int main(void) {
    /* Initialize ILI9341 */
    LCD_REG = 0x11; /* SLPOUT */
    LCD_REG = 0x3A; /* COLMOD = RGB565 */
    LCD_RAM = 0x55;
    LCD_REG = 0x36; /* MADCTL = RGB order */
    LCD_RAM = 0x00;
    LCD_REG = 0x29; /* DISPON */

    /* Dark navy background */
    lcd_fill_rect(0, 0, W, H, 0x0843);

    /* Title bar + color swatches */
    lcd_fill_rect(0, 0, W, 36, 0x03BF);
    lcd_fill_rect(16, 56, 96, 64, 0xF800);  /* Red */
    lcd_fill_rect(128, 56, 96, 64, 0x07E0); /* Green */
    lcd_fill_rect(16, 136, 96, 64, 0x001F); /* Blue */
    lcd_fill_rect(128, 136, 96, 64, 0xFFE0);/* Yellow */
    lcd_fill_rect(16, 216, 208, 28, 0x07FF);/* Cyan bar */
    lcd_fill_rect(16, 256, 208, 28, 0xF81F);/* Magenta bar */

    for (;;) {
        __asm__ volatile("wfi");
    }
}
