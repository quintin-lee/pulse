#include <8052.h>

/* timer2_uart_idle: 8052 Timer 2 波特率发生器 + PCON.IDL 空闲唤醒演示。
 * 板卡 classic-stc89c52 (11.0592MHz 12T)：
 * - Timer 2 配置为 UART 9600bps 波特率发生器 (T2CON=0x34, RCAP2=0xFFDC)
 * - CPU 主循环休眠于 PCON.IDL (0x01)，由 Timer 0 (500ms) 或 UART RX 中断实时唤醒
 * - 唤醒后输出串口遥测并在串口终端回显输入字符（可在 SFR 解码器观察 PCON 与 T2CON）
 */

volatile unsigned int wakeup_count = 0;
volatile unsigned char rx_ready = 0;
volatile unsigned char rx_byte = 0;
static volatile unsigned char t0_div = 0;
static volatile unsigned char sec_flag = 0;

static void uart_putc(unsigned char c) {
    TI = 0;
    SBUF = c;
    while (!TI);
}

static void uart_puts(const char *s) {
    while (*s) {
        uart_putc((unsigned char)*s);
        s++;
    }
}

static void uart_put_u16(unsigned int v) {
    uart_putc((unsigned char)('0' + (v / 1000) % 10));
    uart_putc((unsigned char)('0' + (v / 100) % 10));
    uart_putc((unsigned char)('0' + (v / 10) % 10));
    uart_putc((unsigned char)('0' + v % 10));
}

void timer0_ISR(void) __interrupt(1) {
    TH0 = 0x4C; /* 50ms @ 11.0592MHz 12T */
    TL0 = 0x00;
    t0_div++;
    if (t0_div >= 10) {
        t0_div = 0;
        sec_flag = 1;
    }
}

void serial_ISR(void) __interrupt(4) {
    if (RI) {
        RI = 0;
        rx_byte = SBUF;
        rx_ready = 1;
    }
}

void main(void) {
    P1 = 0xFE;

    /* 8052 Timer 2 作为 UART TX/RX 波特率发生器：RCAP2 = 65536 - 11059200 / (32 * 9600) = 0xFFDC */
    T2CON = 0x34; /* RCLK=1, TCLK=1, TR2=1 */
    RCAP2H = 0xFF;
    RCAP2L = 0xDC;
    TH2 = 0xFF;
    TL2 = 0xDC;

    SCON = 0x50; /* Mode 1, REN=1 */
    ES = 1;

    TMOD = 0x01; /* Timer0 Mode 1 */
    TH0 = 0x4C;
    TL0 = 0x00;
    ET0 = 1;
    EA = 1;
    TR0 = 1;

    uart_puts("[T2-9600] Idle wakeup ready\r\n");

    while (1) {
        if (sec_flag) {
            sec_flag = 0;
            wakeup_count++;
            P1 = (unsigned char)~(1u << (wakeup_count & 0x07));
            uart_puts("[T2-9600] tick=");
            uart_put_u16(wakeup_count);
            uart_puts("\r\n");
        }
        if (rx_ready) {
            unsigned char ch = rx_byte;
            rx_ready = 0;
            uart_puts("[RX] ");
            uart_putc(ch);
            uart_puts("\r\n");
        }
        /* 进入空闲省电模式：CPU 暂停取指，等待 Timer0 或串口 RX 中断唤醒 */
        PCON |= 0x01;
    }
}
