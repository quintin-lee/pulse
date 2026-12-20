#include <8051.h>

/* UART TX test using Timer 1 interrupt as a periodic TX trigger:
 * - Timer 1 Mode 2, 256-cycle period (TH1=0)
 * - ISR writes an incrementing counter byte out the UART TX
 * - Exercises SCON init, SBUF write, timer reload, and
 *   interrupt entry/exit — all without any busy-wait loop
 */

volatile unsigned char tx_seq;

void main(void) {
    tx_seq = 0;

    /* Timer 1, Mode 2 (8-bit auto-reload), 256-cycle period */
    TMOD = 0x20;
    TH1  = 0x00;
    TL1  = 0x00;

    /* UART Mode 1: 8N1 */
    SCON = 0x50;

    /* Enable Timer 1 interrupt + global enable */
    ET1 = 1;
    EA  = 1;

    /* Start Timer 1 */
    TR1 = 1;

    while (1) {
        /* Keep CPU idle; Timer1 ISR drives UART TX */
    }
}

void timer1_ISR(void) __interrupt(3) {
    SBUF = tx_seq;
    tx_seq++;
}
