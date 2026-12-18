#include <8051.h>

/* lcd1602_hello: LCD1602 显示文字与动态计数。
 * - HD44780 4-bit / 8-bit 初始化（此处 8-bit 数据口 P0）
 * - 第一行固定 "Hello, 8051!"
 * - 第二行循环显示 "Cnt: 0000" .. "Cnt: 9999"（100ms 刷新）
 * 引脚：数据 P0，RS=P2.6，RW=P2.5，E=P2.7
 */

#include <stdint.h>

static void lcd_write_byte(unsigned char is_data, unsigned char byte) {
    P0 = byte;
    P2_6 = is_data ? 1 : 0;      /* RS */
    P2_5 = 0;                    /* RW = 0 -> 写 */
    P2_7 = 1;                    /* E 上升沿 */
    P2_7 = 0;                    /* E 下降沿锁存 */
}

static void lcd_delay(void) {
    unsigned int i;
    for (i = 0; i < 500; i++) i++;
}

static void lcd_command(unsigned char cmd) {
    lcd_write_byte(0, cmd);
    lcd_delay();                  /* 简化：短延时等待完成，避免忙判读死循环 */
}

static void lcd_string(const char *s) {
    while (*s) {
        lcd_write_byte(1, (unsigned char)*s);
        s++;
    }
}

volatile unsigned char tick_100ms = 0;
volatile unsigned int count = 0;
static unsigned char t0_div = 0;

void timer0_ISR(void) __interrupt(1) {
    TH0 = 0x4C;   /* 50ms @ 12T/11.0592MHz */
    TL0 = 0x00;
    t0_div++;
    if (t0_div >= 2) {
        t0_div = 0;
        tick_100ms++;
    }
}

void main(void) {
    P2_6 = 0; P2_5 = 1; P2_7 = 0;
    P0 = 0x00;

    /* 初始化 HD44780（8-bit）*/
    lcd_command(0x38);           /* 8-bit, 2 行, 5x8 */
    lcd_command(0x0C);           /* 显示开，光标关 */
    lcd_command(0x06);           /* 写后地址+1 */
    lcd_command(0x01);           /* 清屏 */

    /* 第一行 */
    lcd_command(0x80);
    lcd_string("Hello, 8051!");

    /* 第二行起始 */
    lcd_command(0xC0);
    lcd_string("Cnt: ");

    /* Timer0 50ms × 2 = 100ms 节拍 */
    TMOD = 0x01;
    TH0 = 0x4C;
    TL0 = 0x00;
    ET0 = 1;
    EA  = 1;
    TR0 = 1;

    unsigned char last_second = 0xFF;
    while (1) {
        if (tick_100ms != last_second) {
            last_second = tick_100ms;
            count++;
            if (count > 9999) count = 0;
            /* 重写 "0000" 部分（行 2 第 5 列 = 0xC0+5） */
            lcd_command(0xC5);
            lcd_write_byte(1, '0' + (count / 1000) % 10);
            lcd_write_byte(1, '0' + (count / 100) % 10);
            lcd_write_byte(1, '0' + (count / 10) % 10);
            lcd_write_byte(1, '0' + count % 10);
        }
    }
}
