#include <8052.h>

/* ds1302_clock: DS1302 实时时钟（三线接口）。
 * - 上电读取秒寄存器，若 CH（时钟停止）位置 1 则初始化为 2026-12-18 18:30:00 周五
 * - 每 200ms 突发读（0xBF）全部 8 个时钟寄存器（BCD），LCD 显示：
 *     第一行 "2026-12-18 Fri"
 *     第二行 "18:30:00"（12 小时制时显示 "06:30:00 PM"）
 * - 秒变化时串口 9600bps 输出 "2026-12-18 Fri 18:30:00"
 * - 按 K1：12/24 小时制切换（写小时寄存器 bit7）
 * - 31 字节 RAM：每次上电把 RAM[0]（0xC1 读 / 0xC0 写）加 1，作为复位计数
 * 引脚：RST(CE)=P3.5，SCLK=P3.6，IO=P3.4；K1=P3.2；LCD 数据 P0，RS=P2.6，RW=P2.5，E=P2.7
 * 星期寄存器约定：1=周一 … 7=周日
 */

#define DS_RST  P3_5
#define DS_SCLK P3_6
#define DS_IO   P3_4
#define K1      P3_2

/* ---------------- 延时 ---------------- */

static void delay_2us(unsigned char n) {
    while (--n);
}

static void delay_ms(unsigned int ms) {
    unsigned char i;
    while (ms--) {
        i = 230; while (--i);
        i = 230; while (--i);
    }
}

/* ---------------- LCD1602 ---------------- */

static void lcd_write_byte(unsigned char is_data, unsigned char byte) {
    P0 = byte;
    P2_6 = is_data ? 1 : 0;
    P2_5 = 0;
    P2_7 = 1;
    P2_7 = 0;
}

static void lcd_command(unsigned char cmd) {
    lcd_write_byte(0, cmd);
    delay_2us(250);
}

static void lcd_string(const char *s) {
    while (*s) {
        lcd_write_byte(1, (unsigned char)*s);
        s++;
    }
}

/* ---------------- UART 9600bps ---------------- */

static void uart_init(void) {
    TMOD = (TMOD & 0x0F) | 0x20;
    TH1 = 0xFD;
    TL1 = 0xFD;
    SCON = 0x50;
    TR1 = 1;
    TI = 1;
}

static void uart_putc(unsigned char c) {
    while (!TI);
    TI = 0;
    SBUF = c;
}

static void uart_puts(const char *s) {
    while (*s) uart_putc((unsigned char)*s++);
}

/* ---------------- DS1302 三线接口 ---------------- */

/* 发送 1 字节（LSB 先行，SCLK 上升沿被 DS1302 采样） */
static void ds_send(unsigned char dat) {
    unsigned char i;
    for (i = 0; i < 8; i++) {
        DS_IO = dat & 0x01;
        dat >>= 1;
        DS_SCLK = 1;
        DS_SCLK = 0;
    }
}

/* 接收 1 字节（DS1302 在 SCLK 下降沿输出下一位，LSB 先行） */
static unsigned char ds_recv(void) {
    unsigned char i, dat = 0;
    DS_IO = 1;                   /* 释放 IO（准双向口输入） */
    for (i = 0; i < 8; i++) {
        dat >>= 1;
        if (DS_IO) dat |= 0x80;
        DS_SCLK = 1;
        DS_SCLK = 0;
    }
    return dat;
}

static void ds_begin(unsigned char cmd) {
    DS_RST = 0;
    DS_SCLK = 0;
    DS_RST = 1;                  /* CE 拉高开始传输 */
    ds_send(cmd);
}

static void ds_end(void) {
    DS_RST = 0;
    DS_SCLK = 1;
    DS_IO = 1;
}

static void ds_write(unsigned char addr, unsigned char dat) {
    ds_begin(addr);
    ds_send(dat);
    ds_end();
}

static unsigned char ds_read(unsigned char addr) {
    unsigned char dat;
    ds_begin(addr | 0x01);
    dat = ds_recv();
    ds_end();
    return dat;
}

/* 突发读 8 个时钟寄存器：秒 分 时 日 月 星期 年 控制 */
static unsigned char clk[8];

static void ds_read_burst(void) {
    unsigned char i;
    ds_begin(0xBF);
    for (i = 0; i < 8; i++) clk[i] = ds_recv();
    ds_end();
}

static void ds_init_time(void) {
    ds_write(0x8E, 0x00);        /* 关写保护 */
    ds_write(0x80, 0x80);        /* 先停振（CH=1） */
    ds_write(0x8C, 0x26);        /* 年 26 */
    ds_write(0x88, 0x12);        /* 月 12 */
    ds_write(0x86, 0x18);        /* 日 18 */
    ds_write(0x8A, 0x05);        /* 星期五 */
    ds_write(0x84, 0x18);        /* 18 时（24 小时制） */
    ds_write(0x82, 0x30);        /* 30 分 */
    ds_write(0x80, 0x00);        /* 0 秒，CH=0 启动走时 */
    ds_write(0x8E, 0x80);        /* 开写保护 */
}

/* ---------------- 应用 ---------------- */

static const char DAYS[] = "???MonTueWedThuFriSatSun";
static char line[17];

static void put_bcd(char *p, unsigned char v) {
    p[0] = '0' + (v >> 4);
    p[1] = '0' + (v & 0x0F);
}

static void toggle_12h(void) {
    unsigned char h = ds_read(0x85), hh, pm;
    if (h & 0x80) {
        /* 12h -> 24h */
        hh = ((h >> 4) & 0x01) * 10 + (h & 0x0F);
        pm = h & 0x20;
        if (hh == 12) hh = 0;
        if (pm) hh += 12;
        h = ((hh / 10) << 4) | (hh % 10);
    } else {
        /* 24h -> 12h */
        hh = ((h >> 4) & 0x03) * 10 + (h & 0x0F);
        pm = hh >= 12;
        hh %= 12;
        if (hh == 0) hh = 12;
        h = 0x80 | (pm ? 0x20 : 0) | ((hh / 10) << 4) | (hh % 10);
    }
    ds_write(0x8E, 0x00);
    ds_write(0x84, h);
    ds_write(0x8E, 0x80);
}

void main(void) {
    unsigned char last_sec = 0xFF, boots, n;

    P2_6 = 0; P2_5 = 1; P2_7 = 0;
    P0 = 0x00;
    lcd_command(0x38);
    lcd_command(0x0C);
    lcd_command(0x06);
    lcd_command(0x01);
    delay_ms(2);
    uart_init();
    ds_end();

    if (ds_read(0x81) & 0x80) {
        uart_puts("RTC halted, init time\r\n");
        ds_init_time();
    }

    /* RAM[0] 复位计数 */
    boots = ds_read(0xC1) + 1;
    ds_write(0x8E, 0x00);
    ds_write(0xC0, boots);
    ds_write(0x8E, 0x80);
    uart_puts("RAM0=");
    uart_putc('0' + (boots / 100) % 10);
    uart_putc('0' + (boots / 10) % 10);
    uart_putc('0' + boots % 10);
    uart_puts("\r\n");

    while (1) {
        if (!K1) {
            delay_ms(10);
            if (!K1) {
                toggle_12h();
                while (!K1);
                last_sec = 0xFF;
            }
        }

        ds_read_burst();
        if (clk[0] != last_sec) {
            last_sec = clk[0];
            P1_0 = !P1_0;        /* LED1 每秒翻转 */

            /* 第一行：2026-12-18 Fri */
            line[0] = '2'; line[1] = '0';
            put_bcd(line + 2, clk[6]);
            line[4] = '-';
            put_bcd(line + 5, clk[4] & 0x1F);
            line[7] = '-';
            put_bcd(line + 8, clk[3] & 0x3F);
            line[10] = ' ';
            n = (clk[5] & 0x07) * 3;
            line[11] = DAYS[n];
            line[12] = DAYS[n + 1];
            line[13] = DAYS[n + 2];
            line[14] = ' ';
            line[15] = ' ';
            line[16] = 0;
            lcd_command(0x80);
            lcd_string(line);
            line[14] = 0;
            uart_puts(line);
            uart_putc(' ');

            /* 第二行：18:30:00 或 06:30:00 PM */
            if (clk[2] & 0x80) {
                put_bcd(line, clk[2] & 0x1F);
            } else {
                put_bcd(line, clk[2] & 0x3F);
            }
            line[2] = ':';
            put_bcd(line + 3, clk[1] & 0x7F);
            line[5] = ':';
            put_bcd(line + 6, clk[0] & 0x7F);
            line[8] = ' ';
            if (clk[2] & 0x80) {
                line[9] = (clk[2] & 0x20) ? 'P' : 'A';
                line[10] = 'M';
            } else {
                line[9] = ' ';
                line[10] = ' ';
            }
            for (n = 11; n < 16; n++) line[n] = ' ';
            line[16] = 0;
            lcd_command(0xC0);
            lcd_string(line);
            line[(clk[2] & 0x80) ? 11 : 8] = 0;
            uart_puts(line);
            uart_puts("\r\n");
        }
        for (n = 0; n < 20; n++) {
            if (!K1) break;
            delay_ms(5);
        }
    }
}
