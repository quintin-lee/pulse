#include <8051.h>

/* uart_echo_keypad: UART Mode 1 (9600bps @ 11.0592MHz) 回显 + 矩阵键盘扫描。
 * - 串口 9600 8N1，Timer1 Mode 2 波特率发生器 TH1=0xFD
 * - 收到 RX 字符原样回显；同时扫描 4x4 键盘（P3 低 4 位行，高 4 位列），
 *   按下的键值通过串口发送，终端可见
 * 引脚：键盘 P3（经典板），串口 P3.0/P3.1（RX/TX）
 */

#include <stdint.h>

volatile unsigned char rx_flag = 0;
volatile unsigned char timer_tick = 0;

static const unsigned char KEY_VAL[16] = {
    '1', '2', '3', 'A',
    '4', '5', '6', 'B',
    '7', '8', '9', 'C',
    '*', '0', '#', 'D',
};

static unsigned char scan_keypad(void) {
    unsigned char row, key = 0;
    for (row = 0; row < 4; row++) {
        /* 列全 1，行选拉低当前行后读列 */
        P3 = 0xFF;
        P3 = (P3 & 0xF0) | (row & 0x0F);
        unsigned char i;
        for (i = 0; i < 5; i++) i++;
        P3 = 0xFF;
        unsigned char cols = P3 & 0x0F;
        if (cols != 0x0F) {
            unsigned char col = 0;
            unsigned char mask = cols;
            while ((mask & 1) == 0 && mask) { mask >>= 1; col++; }
            key = KEY_VAL[row * 4 + col];
            return key;
        }
    }
    return 0;
}

static void uart_init(void) {
    TMOD = (TMOD & 0x0F) | 0x20;  /* Timer1 Mode 2 自动重装 */
    TH1 = 0xFD;                   /* 9600bps @ 11.0592MHz, SMOD=0 */
    TL1 = 0xFD;
    SCON = 0x50;                 /* Mode 1, REN=1 */
    PCON = 0x00;                 /* SMOD=0 */
    RI = 0;
    TI = 0;
    IE |= 0x48;                  /* EA=1, ES=1 */
    TR1 = 1;
}

void serial_ISR(void) __interrupt(4) {
    if (RI) {
        RI = 0;
        rx_flag = 1;
    }
}

void timer0_ISR(void) __interrupt(1) {
    TH0 = 0x41;
    TL0 = 0xE8;
    timer_tick++;
}

static unsigned char last_key = 0;
static unsigned char last_tick = 0;

void main(void) {
    P3 = 0xFF;
    uart_init();

    /* Timer0 100ms 节拍作为键盘扫描分频 */
    TMOD = (TMOD & 0xF0) | 0x01;
    TH0 = 0x41;
    TL0 = 0xE8;
    IE |= 0x88;                  /* EA=1, ET0=1 */
    TR0 = 1;

    SBUF = '>';
    TI = 0;

    while (1) {
        if (rx_flag) {
            rx_flag = 0;
            unsigned char c = SBUF;
            if (c >= 0x20 && c <= 0x7E) {
                SBUF = c;        /* 回显 */
                TI = 0;
            }
        }

        /* 每个 Timer0 节拍（~100ms）扫一次键盘 */
        unsigned char tick = timer_tick;
        if (tick != last_tick) {
            last_tick = tick;
            unsigned char k = scan_keypad();
            if (k && k != last_key) {
                SBUF = k;
                TI = 0;
                last_key = k;
            } else if (k == 0) {
                last_key = 0;
            }
        }
    }
}
