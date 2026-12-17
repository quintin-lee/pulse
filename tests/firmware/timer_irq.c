#include <8051.h>
#include <stdint.h>

volatile unsigned char timer_count;
volatile unsigned char tick_100ms;

void main(void) {
    timer_count = 0;
    tick_100ms  = 0;

    /* Timer 0, Mode 1 (16-bit), interrupt every ~55 us @ 12 MHz */
    TMOD = 0x01;
    TH0  = 0xFC;
    TL0  = 0x18;

    /* Enable Timer 0 interrupt + global enable */
    ET0 = 1;
    EA  = 1;

    /* Start Timer 0 */
    TR0 = 1;

    while (1) {
        /* Keep CPU idle; timer ISR increments counters */
    }
}

void timer0_ISR(void) __interrupt(1) {
    /* Reload initial value */
    TH0 = 0xFC;
    TL0 = 0x18;

    timer_count++;
    /* tick_100ms increments every time timer_count wraps from 0xFF -> 0x00 */
    if (timer_count == 0u) {
        tick_100ms++;
    }
}
