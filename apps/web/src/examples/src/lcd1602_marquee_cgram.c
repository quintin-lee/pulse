#include <8051.h>

/* lcd1602_marquee_cgram: LCD1602 自定义字符 (CGRAM) + 整屏滚屏横幅。
 * 板卡 classic-stc89c52：
 * - 向 CGRAM 0..3 写入心形、音符、铃铛、笑脸 4 个 5x8 自定义点阵图标
 * - 第一/二行写入超长字符并用 HD44780 移位指令 0x18 周期左滚
 * - 开启闪烁光标并同步驱动 P1 LED 流水节奏
 */

static const unsigned char CGRAM_GLYPHS[32] = {
    /* 0: 心形 */
    0x00, 0x0A, 0x1F, 0x1F, 0x1F, 0x0E, 0x04, 0x00,
    /* 1: 音符 */
    0x02, 0x03, 0x02, 0x02, 0x0E, 0x1E, 0x0C, 0x00,
    /* 2: 铃铛 */
    0x04, 0x0E, 0x0E, 0x0E, 0x1F, 0x00, 0x04, 0x00,
    /* 3: 笑脸 */
    0x00, 0x0A, 0x0A, 0x00, 0x11, 0x0E, 0x00, 0x00,
};

volatile unsigned char scroll_step = 0;
static volatile unsigned char t0_div = 0;
static volatile unsigned char scroll_tick = 0;

static void lcd_write(unsigned char is_data, unsigned char val) {
    P0 = val;
    P2_6 = is_data ? 1 : 0;
    P2_5 = 0;
    P2_7 = 1;
    P2_7 = 0;
}

static void lcd_cmd(unsigned char cmd) {
    unsigned int i;
    lcd_write(0, cmd);
    for (i = 0; i < 300; i++) i++;
}

static void lcd_puts(const char *s) {
    while (*s) {
        lcd_write(1, (unsigned char)*s);
        s++;
    }
}

void timer0_ISR(void) __interrupt(1) {
    TH0 = 0x4C; /* 50ms @ 11.0592MHz 12T */
    TL0 = 0x00;
    t0_div++;
    if (t0_div >= 5) {
        t0_div = 0;
        scroll_tick++;
    }
}

void main(void) {
    unsigned char i;
    unsigned char last_tick = 0;

    P1 = 0xFE;
    P2 = 0x2F; /* 关闭数码管位选 */

    lcd_cmd(0x38); /* 8-bit, 2 lines */
    lcd_cmd(0x0F); /* 显示开 + 光标开 + 光标闪烁 */
    lcd_cmd(0x06); /* 写后光标+1 */
    lcd_cmd(0x01); /* 清屏 */

    /* 写入 4 个自定义字符至 CGRAM 0x00..0x1F */
    lcd_cmd(0x40);
    for (i = 0; i < 32; i++) {
        lcd_write(1, CGRAM_GLYPHS[i]);
    }

    /* 第一行：自定义图标 + 横幅 */
    lcd_cmd(0x80);
    lcd_write(1, 0); /* 心形 */
    lcd_puts(" Pulse51 8051 IDE ");
    lcd_write(1, 1); /* 音符 */
    lcd_puts(" CGRAM+Shift ");
    lcd_write(1, 3); /* 笑脸 */

    /* 第二行 */
    lcd_cmd(0xC0);
    lcd_write(1, 2); /* 铃铛 */
    lcd_puts(" Rust Cycle-Accurate MCU Emu ");

    /* 光标定位回末尾方便观察闪烁块光标 */
    lcd_cmd(0x8E);

    TMOD = 0x01;
    TH0 = 0x4C;
    TL0 = 0x00;
    ET0 = 1;
    EA = 1;
    TR0 = 1;

    while (1) {
        unsigned char t = scroll_tick;
        if (t != last_tick) {
            last_tick = t;
            scroll_step = (scroll_step + 1) % 40;
            lcd_cmd(0x18); /* HD44780 整屏左移一格 */
            P1 = (unsigned char)~(1u << (scroll_step & 0x07));
        }
    }
}
