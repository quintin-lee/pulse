#include <8052.h>

/* ds18b20_thermometer: DS18B20 单总线数字温度计。
 * - 上电读取 64 位 ROM 码（READ ROM 0x33）并校验 CRC8，显示在 LCD 第二行
 * - 每秒一次：SKIP ROM + CONVERT T（0x44），轮询读时隙等待转换完成，
 *   再 READ SCRATCHPAD（0xBE）读取 9 字节并校验 CRC8
 * - LCD 第一行显示 "Temp: 25.0625C"，串口 9600bps 输出 "T=25.0625C"
 * 引脚：DQ=P3.7；LCD 数据 P0，RS=P2.6，RW=P2.5，E=P2.7
 * 晶振 11.0592MHz / 12T：1 个机器周期约 1.085µs
 */

#define DQ P3_7

/* ---------------- 延时 ---------------- */

/* 约 2.17µs × n（DJNZ 每次 2 个机器周期） */
static void delay_2us(unsigned char n) {
    while (--n);
}

/* 约 1ms × ms */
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
    P2_6 = is_data ? 1 : 0;      /* RS */
    P2_5 = 0;                    /* RW = 0 -> 写 */
    P2_7 = 1;                    /* E 上升沿 */
    P2_7 = 0;                    /* E 下降沿锁存 */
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
    TMOD = (TMOD & 0x0F) | 0x20;  /* Timer1 Mode 2 自动重装 */
    TH1 = 0xFD;                   /* 9600bps @ 11.0592MHz, SMOD=0 */
    TL1 = 0xFD;
    SCON = 0x50;                  /* Mode 1, REN=1 */
    TR1 = 1;
    TI = 1;                       /* 允许第一次发送 */
}

static void uart_putc(unsigned char c) {
    while (!TI);
    TI = 0;
    SBUF = c;
}

static void uart_puts(const char *s) {
    while (*s) uart_putc((unsigned char)*s++);
}

/* ---------------- 1-Wire ---------------- */

/* 复位脉冲 + 存在脉冲检测：返回 1 表示检测到器件 */
static unsigned char ow_reset(void) {
    unsigned char present;
    DQ = 1;
    DQ = 0;
    delay_2us(150);              /* 拉低约 650µs（≥480µs） */
    delay_2us(150);
    DQ = 1;
    delay_2us(30);               /* 等待约 65µs 后采样存在脉冲 */
    present = DQ ? 0 : 1;
    delay_2us(200);              /* 补足 480µs 恢复时间 */
    return present;
}

static void ow_write_byte(unsigned char dat) {
    unsigned char i;
    for (i = 0; i < 8; i++) {
        DQ = 0;
        if (dat & 0x01) {
            DQ = 1;              /* 写 1：低电平仅 ~2µs */
        }
        delay_2us(30);           /* 时隙约 65µs */
        DQ = 1;
        dat >>= 1;
    }
}

static unsigned char ow_read_bit(void) {
    unsigned char b;
    DQ = 0;
    DQ = 1;                      /* 释放总线，15µs 内采样 */
    __asm nop __endasm;
    b = DQ;
    delay_2us(25);
    return b;
}

static unsigned char ow_read_byte(void) {
    unsigned char i, dat = 0;
    for (i = 0; i < 8; i++) {
        dat >>= 1;
        if (ow_read_bit()) dat |= 0x80;
    }
    return dat;
}

/* Dallas CRC8（x^8 + x^5 + x^4 + 1） */
static unsigned char crc8(const unsigned char *p, unsigned char len) {
    unsigned char crc = 0, i, b;
    while (len--) {
        b = *p++;
        for (i = 0; i < 8; i++) {
            if ((crc ^ b) & 0x01) crc = (crc >> 1) ^ 0x8C;
            else crc >>= 1;
            b >>= 1;
        }
    }
    return crc;
}

/* ---------------- 应用 ---------------- */

static const char HEX[] = "0123456789ABCDEF";
static unsigned char rom[8];
static unsigned char sp[9];
static char line[17];

/* 将 raw（1/16 °C）格式化为 "25.0625"，返回写入字符数 */
static unsigned char fmt_temp(char *out, int raw) {
    unsigned char n = 0;
    unsigned int ip, frac;
    if (raw < 0) {
        out[n++] = '-';
        raw = -raw;
    }
    ip = (unsigned int)raw >> 4;
    frac = ((unsigned int)raw & 0x0F) * 625;   /* 0..9375 */
    if (ip >= 100) out[n++] = '0' + ip / 100;
    if (ip >= 10) out[n++] = '0' + (ip / 10) % 10;
    out[n++] = '0' + ip % 10;
    out[n++] = '.';
    out[n++] = '0' + frac / 1000;
    out[n++] = '0' + (frac / 100) % 10;
    out[n++] = '0' + (frac / 10) % 10;
    out[n++] = '0' + frac % 10;
    return n;
}

static void read_rom(void) {
    unsigned char i;
    if (!ow_reset()) {
        uart_puts("NO DS18B20\r\n");
        return;
    }
    ow_write_byte(0x33);         /* READ ROM */
    for (i = 0; i < 8; i++) rom[i] = ow_read_byte();

    for (i = 0; i < 8; i++) {
        line[i * 2] = HEX[rom[i] >> 4];
        line[i * 2 + 1] = HEX[rom[i] & 0x0F];
    }
    line[16] = 0;
    lcd_command(0xC0);
    lcd_string(line);
    uart_puts("ROM=");
    uart_puts(line);
    uart_puts(crc8(rom, 7) == rom[7] ? " CRC OK\r\n" : " CRC ERR\r\n");
}

static void measure(void) {
    unsigned char i, n;
    int raw;

    if (!ow_reset()) {
        uart_puts("NO DS18B20\r\n");
        return;
    }
    ow_write_byte(0xCC);         /* SKIP ROM */
    ow_write_byte(0x44);         /* CONVERT T */
    while (!ow_read_bit());      /* 转换中读时隙返回 0，完成返回 1 */

    ow_reset();
    ow_write_byte(0xCC);
    ow_write_byte(0xBE);         /* READ SCRATCHPAD */
    for (i = 0; i < 9; i++) sp[i] = ow_read_byte();

    if (crc8(sp, 8) != sp[8]) {
        uart_puts("CRC ERR\r\n");
        return;
    }
    raw = (int)(((unsigned int)sp[1] << 8) | sp[0]);

    /* LCD: "Temp: 25.0625C" */
    line[0] = 'T'; line[1] = 'e'; line[2] = 'm'; line[3] = 'p'; line[4] = ':';
    n = 5;
    if (raw >= 0) line[n++] = ' ';
    n += fmt_temp(line + n, raw);
    line[n++] = 'C';
    while (n < 16) line[n++] = ' ';
    line[16] = 0;
    lcd_command(0x80);
    lcd_string(line);

    /* UART: "T=25.0625C" */
    n = fmt_temp(line, raw);
    line[n] = 0;
    uart_puts("T=");
    uart_puts(line);
    uart_puts("C\r\n");
}

void main(void) {
    P2_6 = 0; P2_5 = 1; P2_7 = 0;
    P0 = 0x00;

    lcd_command(0x38);           /* 8-bit, 2 行, 5x8 */
    lcd_command(0x0C);           /* 显示开，光标关 */
    lcd_command(0x06);           /* 写后地址+1 */
    lcd_command(0x01);           /* 清屏 */
    delay_ms(2);

    uart_init();
    uart_puts("DS18B20 thermometer\r\n");
    lcd_command(0x80);
    lcd_string("Temp: --.----C");

    read_rom();

    while (1) {
        P1_0 = 0;                /* LED1 亮：测量中 */
        measure();
        P1_0 = 1;
        delay_ms(250);
    }
}
