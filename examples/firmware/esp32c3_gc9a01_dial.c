/*
 * ESP32-C3 + GC9A01 (240x240 round display) via GPSPI2 (bare-metal register access).
 *
 * Pinout (matches preset "esp32c3-gc9a01-dial"):
 *   GPIO2  -> DC  (0 = command, 1 = data)
 *   GPIO6  -> SPI2_SCK
 *   GPIO7  -> SPI2_MOSI
 *   GPIO10 -> CS  (active low)
 */
#include <stdint.h>

#define GPIO_OUT_REG    (*(volatile uint32_t *)0x60004004u)
#define GPIO_ENABLE_REG (*(volatile uint32_t *)0x60004020u)

#define SPI2_CMD_REG     (*(volatile uint32_t *)0x60024000u)
#define SPI2_USER_REG    (*(volatile uint32_t *)0x60024010u)
#define SPI2_MS_DLEN_REG (*(volatile uint32_t *)0x6002401Cu)
#define SPI2_W0_REG      (*(volatile uint32_t *)0x60024098u)

#define PIN_DC (1u << 2)
#define PIN_CS (1u << 10)

static void spi2_write_bytes(int is_data, const uint8_t *buf, uint32_t len) {
    uint32_t w0 = 0;
    for (uint32_t i = 0; i < len; i++) {
        w0 |= ((uint32_t)buf[i]) << (i * 8u);
    }
    GPIO_OUT_REG = is_data ? PIN_DC : 0u; /* CS = 0 */
    SPI2_W0_REG = w0;
    SPI2_MS_DLEN_REG = len * 8u - 1u;
    SPI2_CMD_REG = 1u << 24; /* SPI_USR */
}

static void tft_cmd(uint8_t cmd) {
    spi2_write_bytes(0, &cmd, 1);
}

static void tft_data(const uint8_t *buf, uint32_t len) {
    spi2_write_bytes(1, buf, len);
}

int main(void) {
    GPIO_ENABLE_REG |= PIN_DC | PIN_CS;
    GPIO_OUT_REG = PIN_CS;
    SPI2_USER_REG = 1u << 27; /* USR_MOSI */

    /* Init GC9A01 */
    tft_cmd(0x11); /* SLPOUT */
    tft_cmd(0x36); /* MADCTL = RGB */
    {
        uint8_t m = 0x00;
        tft_data(&m, 1);
    }
    tft_cmd(0x20); /* INVOFF */
    tft_cmd(0x29); /* DISPON */

    /* Set full 240x240 window */
    {
        uint8_t win[4] = { 0, 0, 0, 239 };
        tft_cmd(0x2A);
        tft_data(win, 4);
        tft_cmd(0x2B);
        tft_data(win, 4);
    }

    /* Draw concentric round dial rings */
    tft_cmd(0x2C);
    for (int y = 0; y < 240; y++) {
        int dy = y - 120;
        for (int x = 0; x < 240; x += 2) {
            uint8_t pair[4];
            for (int k = 0; k < 2; k++) {
                int dx = (x + k) - 120;
                int d2 = dx * dx + dy * dy;
                uint16_t c;
                if (d2 > 108 * 108) c = 0x381F;      /* Outer ring: violet */
                else if (d2 > 96 * 96) c = 0x07FF;   /* Cyan bezel */
                else if (d2 > 18 * 18) c = 0x0842;   /* Dark dial face */
                else c = 0xFD20;                     /* Center hub: amber */
                pair[k * 2] = c >> 8;
                pair[k * 2 + 1] = c & 0xFF;
            }
            tft_data(pair, 4);
        }
    }

    GPIO_OUT_REG = PIN_CS;
    for (;;) {
        __asm__ volatile("wfi");
    }
}
