#include <8052.h>

/* at24c02_boot_counter: AT24C02 I2C EEPROM 开机计数器 + 页写校验。
 * - 上电从 EEPROM 0x00/0x01 读取 16 位开机次数（随机读 + 顺序读），加 1 后页写回
 *   （全新芯片内容为 0xFF，视为 0 次）；EEPROM 掉电/复位不丢失
 * - LCD 第一行显示 "Boot count:00001"，串口 9600bps 输出 "BOOT=1"
 * - 按 K1：向 0x10 起的一页（8 字节）写入测试图案，再顺序读回逐字节比较，
 *   第二行显示 "Page test: OK" / "Page test: ERR"，串口输出 "PAGE OK" / "PAGE ERR"
 * 引脚：SCL=P2.1，SDA=P2.0（A2..A0=000，器件地址 0xA0）；K1=P3.2（低有效）
 *       LCD 数据 P0，RS=P2.6，RW=P2.5，E=P2.7
 */

#define SCL P2_1
#define SDA P2_0
#define K1  P3_2

#define EE_WRITE 0xA0
#define EE_READ  0xA1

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

/* ---------------- I2C（软件模拟）---------------- */

static void i2c_delay(void) {
    __asm nop __endasm;
    __asm nop __endasm;
    __asm nop __endasm;
    __asm nop __endasm;
}

static void i2c_start(void) {
    SDA = 1;
    SCL = 1;
    i2c_delay();
    SDA = 0;                     /* SCL 高电平期间 SDA 下降 = START */
    i2c_delay();
    SCL = 0;
}

static void i2c_stop(void) {
    SDA = 0;
    SCL = 1;
    i2c_delay();
    SDA = 1;                     /* SCL 高电平期间 SDA 上升 = STOP */
    i2c_delay();
}

/* 发送 1 字节（MSB 先行），返回 1 表示收到 ACK */
static unsigned char i2c_send(unsigned char dat) {
    unsigned char i, ack;
    for (i = 0; i < 8; i++) {
        SDA = (dat & 0x80) ? 1 : 0;
        dat <<= 1;
        SCL = 1;
        i2c_delay();
        SCL = 0;
    }
    SDA = 1;                     /* 释放 SDA，读从机 ACK */
    SCL = 1;
    i2c_delay();
    ack = SDA ? 0 : 1;
    SCL = 0;
    return ack;
}

/* 接收 1 字节，ack=1 发送 ACK（继续读），ack=0 发送 NACK（结束） */
static unsigned char i2c_recv(unsigned char ack) {
    unsigned char i, dat = 0;
    SDA = 1;
    for (i = 0; i < 8; i++) {
        SCL = 1;
        i2c_delay();
        dat = (dat << 1) | (SDA ? 1 : 0);
        SCL = 0;
    }
    SDA = ack ? 0 : 1;
    SCL = 1;
    i2c_delay();
    SCL = 0;
    SDA = 1;
    return dat;
}

/* 页写：addr 起最多 8 字节（同一页内） */
static unsigned char ee_write(unsigned char addr, const unsigned char *buf, unsigned char len) {
    unsigned char ok;
    i2c_start();
    ok = i2c_send(EE_WRITE);
    ok &= i2c_send(addr);
    while (len--) ok &= i2c_send(*buf++);
    i2c_stop();
    delay_ms(5);                 /* 等待内部写周期 tWR ≤ 5ms */
    return ok;
}

/* 随机读 + 顺序读 */
static unsigned char ee_read(unsigned char addr, unsigned char *buf, unsigned char len) {
    unsigned char ok;
    i2c_start();
    ok = i2c_send(EE_WRITE);     /* 伪写：设置字地址 */
    ok &= i2c_send(addr);
    i2c_start();                 /* 重复 START */
    ok &= i2c_send(EE_READ);
    while (len) {
        len--;
        *buf++ = i2c_recv(len ? 1 : 0);
    }
    i2c_stop();
    return ok;
}

/* ---------------- 应用 ---------------- */

static unsigned char buf[8];
static char line[17];

static void fmt_u16(char *out, unsigned int v) {
    out[0] = '0' + v / 10000;
    out[1] = '0' + (v / 1000) % 10;
    out[2] = '0' + (v / 100) % 10;
    out[3] = '0' + (v / 10) % 10;
    out[4] = '0' + v % 10;
    out[5] = 0;
}

static void page_test(void) {
    static const unsigned char pattern[8] = {0x55, 0xAA, 0x01, 0x02, 0x80, 0x7F, 0xC3, 0x3C};
    unsigned char i, ok;
    ok = ee_write(0x10, pattern, 8);
    for (i = 0; i < 8; i++) buf[i] = 0;
    ok &= ee_read(0x10, buf, 8);
    for (i = 0; i < 8; i++) {
        if (buf[i] != pattern[i]) ok = 0;
    }
    lcd_command(0xC0);
    lcd_string(ok ? "Page test: OK   " : "Page test: ERR  ");
    uart_puts(ok ? "PAGE OK\r\n" : "PAGE ERR\r\n");
}

void main(void) {
    unsigned int count;

    P2_6 = 0; P2_5 = 1; P2_7 = 0;
    P0 = 0x00;
    lcd_command(0x38);
    lcd_command(0x0C);
    lcd_command(0x06);
    lcd_command(0x01);
    delay_ms(2);
    uart_init();

    /* 读取 → 加 1 → 写回开机计数 */
    if (!ee_read(0x00, buf, 2)) {
        uart_puts("EEPROM NACK\r\n");
    }
    count = ((unsigned int)buf[1] << 8) | buf[0];
    if (count == 0xFFFF) count = 0;  /* 全新芯片 */
    count++;
    buf[0] = (unsigned char)count;
    buf[1] = (unsigned char)(count >> 8);
    ee_write(0x00, buf, 2);

    fmt_u16(line, count);
    lcd_command(0x80);
    lcd_string("Boot count:");
    lcd_string(line);
    lcd_command(0xC0);
    lcd_string("K1: page test");
    uart_puts("BOOT=");
    uart_puts(line);
    uart_puts("\r\n");

    while (1) {
        if (!K1) {
            delay_ms(10);        /* 消抖 */
            if (!K1) {
                P1_0 = 0;
                page_test();
                while (!K1);     /* 等待松开 */
                P1_0 = 1;
            }
        }
    }
}
