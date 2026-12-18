#include <8051.h>
#include <stdint.h>

/* XRAM test buffer at 0x2000 */
#define XRAM_BASE 0x2000

__xdata static unsigned char xram_buf[64];
unsigned char *const xram_ptr = (unsigned char *)XRAM_BASE;

unsigned char bit_test(unsigned char v) {
    /* Bit manipulation: count set bits via lookup table in XRAM */
    static const unsigned char bitcnt[16] = {
        0,1,1,2, 1,2,2,3, 1,2,2,3, 2,3,3,4
    };
    unsigned char lo = bitcnt[v & 0x0F];
    unsigned char hi = bitcnt[(v >> 4) & 0x0F];
    return lo + hi;
}

void main(void) {
    /* 1. XRAM write/read roundtrip */
    xram_buf[0] = 0xA5;
    xram_buf[1] = 0x5A;
    xram_buf[2] = 0xFF;
    xram_buf[3] = 0x00;

    /* 2. Pointer dereference through XRAM */
    unsigned char *p = &xram_buf[1];
    unsigned char v = *p;
    P1 = v;          /* 0x5A on P1 */

    /* 3. Bit count via XRAM table lookup */
    P2 = bit_test(0xF0);   /* 4 bits set */
    P3_0 = bit_test(0x0F); /* 4 bits set via bit write */

    /* 4. XRAM increment + pointer arithmetic */
    xram_buf[0]++;           /* 0xA5 -> 0xA6 */
    unsigned char sum = xram_buf[0] + xram_buf[1] + xram_buf[2];
    P1 = sum;

    while (1);
}
