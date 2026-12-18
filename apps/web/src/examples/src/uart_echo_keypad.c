#include <8051.h>

/* uart_echo_keypad: UART Mode 1 (9600bps @ 11.0592MHz) 回显 + 矩阵键盘扫描。
 * - 串口 9600 8N1，Timer1 Mode 2 波特率发生器 TH1=0xFD
 * - 收到 RX 字符原样回显；同时扫描 4x4 键盘（P3 低 4 位行，高 4 位列），
 *   按下的键值通过串口发送，终端可见
 * 引脚：键盘 P3（经典板），串口 P3.0/P3.1（RX/TX）
 */

#include <stdint.h>

volatile unsigned char rx_flag = 0;
volatile unsigned char rx_char = 0;
volatile unsigned char timer_tick = 0;
static unsigned char t0_div = 0;

static const unsigned char KEY_VAL[16] = {
    '1', '2', '3', 'A',
    '4', '5', '6', 'B',
    '7', '8', '9', 'C',
    '*', '0', '#', 'D',
};

static unsigned char scan_keypad(void) {
    unsigned char row, col;
    for (row = 0; row < 4; row++) {
        /* 仅拉低第 row 行 (P3.row = 0)，随后直接读取高 4 位列线 (P3.4..P3.7) */
        P3 = (unsigned char)(0xFF & ~(1u << row));
        unsigned char cols = (P3 >> 4) & 0x0F;
        P3 = 0xFF;
        if (cols != 0x0F) {
            for (col = 0; col < 4; col++) {
                if ((cols & (1u << col)) == 0) {
                    return KEY_VAL[row * 4 + col];
                }
            }
        }
    }
    return 0;
}

static void uart_putc(unsigned char c) {
    while (!TI);
    TI = 0;
    SBUF = c;
}

static void uart_init(void) {
    TMOD = (TMOD & 0x0F) | 0x20;  /* Timer1 Mode 2 自动重装 */
    TH1 = 0xFD;                   /* 9600bps @ 11.0592MHz, SMOD=0 */
    TL1 = 0xFD;
    SCON = 0x50;                 /* Mode 1, REN=1 */
    PCON = 0x00;                 /* SMOD=0 */
    RI = 0;
    TI = 1;                      /* 发送空闲就绪 */
    ES = 1;
    TR1 = 1;
}

void serial_ISR(void) __interrupt(4) {
    if (RI) {
        RI = 0;
        rx_char = SBUF;
        rx_flag = 1;
    }
}

void timer0_ISR(void) __interrupt(1) {
    TH0 = 0x4C;
    TL0 = 0x00;
    t0_div++;
    if (t0_div >= 2) {
        t0_div = 0;
        timer_tick++;
    }
}

static unsigned char last_key = 0;
static unsigned char last_tick = 0;

void main(void) {
    P3 = 0xFF;
    uart_init();

    /* Timer0 50ms × 2 = 100ms 节拍作为键盘扫描分频 */
    TMOD = (TMOD & 0xF0) | 0x01;
    TH0 = 0x4C;
    TL0 = 0x00;
    ET0 = 1;
    EA = 1;
    TR0 = 1;

    uart_putc('>');

    while (1) {
        if (rx_flag) {
            rx_flag = 0;
            unsigned char c = rx_char;
            if (c >= 0x20 && c <= 0x7E) {
                uart_putc(c);    /* 回显 */
            }
        }

        /* 每个 Timer0 节拍（~100ms）扫一次键盘 */
        unsigned char tick = timer_tick;
        if (tick != last_tick) {
            last_tick = tick;
            unsigned char k = scan_keypad();
            if (k && k != last_key) {
                uart_putc(k);
                last_key = k;
            } else if (k == 0) {
                last_key = 0;
            }
        }
    }
}
