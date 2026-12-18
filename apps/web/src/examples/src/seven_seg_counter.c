#include <8051.h>

/* seven_seg_counter: Timer0 100ms 定时中断 + 4 位数码管动态扫描计数。
 * - 计数值 0..9999，Timer0 ISR 每 100ms 递增
 * - 数码管位选 P2.0..3（低电平有效），段选 P0（高电平点亮）
 * - Timer1 Mode 2 每 ~1ms 扫描一位，4 位轮流显示
 * 板卡 classic-stc89c52：seg4（segments=P0, digits=P2.0..3）
 */

#include <stdint.h>

volatile unsigned int counter = 0;      /* 0..9999 */
static unsigned char scan_idx = 0;
static unsigned char t0_div = 0;
static unsigned char t1_div = 0;

/* 共阴极 7-seg 段码 (a..g,dp) -> bit0..bit7 */
static const unsigned char SEG[] = {
    0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F,
};

static unsigned char digit_of(unsigned int n, unsigned char pos) {
    /* pos 0 = 个位, 1 = 十位, 2 = 百位, 3 = 千位 */
    static const unsigned int POW10[] = { 1, 10, 100, 1000 };
    unsigned int p = POW10[pos];
    return (unsigned char)((n / p) % 10);
}

void timer0_ISR(void) __interrupt(1) {
    TH0 = 0x4C;   /* 50ms @ 12T/11.0592MHz: 65536 - 46080 = 0x4C00 */
    TL0 = 0x00;
    t0_div++;
    if (t0_div >= 2) {
        t0_div = 0;
        counter++;
        if (counter > 9999) counter = 0;
    }
}

void timer1_ISR(void) __interrupt(3) {
    t1_div++;
    if (t1_div < 4) return; /* 4 × ~0.27ms ≈ 1.08ms/位 */
    t1_div = 0;

    /* 扫描一位：先灭全部位选与段码，再点亮当前位 */
    P0 = 0x00;
    P2 = (P2 & 0xF0) | 0x0F;                      /* 位选全灭（低有效 -> 1=灭） */
    P2 = (P2 & 0xF0) | ((1u << scan_idx) ^ 0x0F); /* 选中第 scan_idx 位 */
    P0 = SEG[digit_of(counter, scan_idx)];
    scan_idx++;
    if (scan_idx > 3) scan_idx = 0;
}

void main(void) {
    P0 = 0x00;
    P2 = 0xFF;

    /* Timer0 Mode 1 (50ms×2=100ms 计数)；Timer1 Mode 2 (~0.27ms×4≈1ms 扫描) */
    TMOD = 0x21;
    TH0 = 0x4C;
    TL0 = 0x00;
    TH1 = 0x06;
    TL1 = 0x06;

    ET0 = 1;
    ET1 = 1;
    EA = 1;

    TR0 = 1;
    TR1 = 1;

    while (1) {
        /* 主循环空闲；计数与扫描均由中断驱动 */
    }
}
