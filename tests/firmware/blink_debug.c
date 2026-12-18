#include <8051.h>

unsigned char counter;

void delay(unsigned int n)
{
    while (n--) {
        __asm nop __endasm;
    }
}

void main(void)
{
    unsigned char led = 0xFE;
    while (1) {
        P1 = led;
        led = (led << 1) | (led >> 7);
        counter++;
        delay(100);
    }
}
