#include <8051.h>

/* INT0 (P3.2) 下降沿触发：每按一次按键，LED (P1.0) 切换状态，计数器 +1 显示在 4 位数码管 */

volatile unsigned int count = 0;
static unsigned char scan_idx = 0;
static unsigned char t1_div = 0;

static const unsigned char seg_table[10] = {
  0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F
};

void isr_int0(void) __interrupt(0) __using(1) {
  count++;
  if (count > 9999) count = 0;
  P1 ^= 0x01;
}

void timer1_ISR(void) __interrupt(3) {
  unsigned int val;
  unsigned char digit;

  t1_div++;
  if (t1_div < 4) return;
  t1_div = 0;

  val = count;
  switch (scan_idx) {
    case 0: digit = val % 10; break;
    case 1: digit = (val / 10) % 10; break;
    case 2: digit = (val / 100) % 10; break;
    default: digit = (val / 1000) % 10; break;
  }

  P0 = 0x00;
  P2 = (P2 & 0xF0) | ((1u << scan_idx) ^ 0x0F);
  P0 = seg_table[digit];
  scan_idx = (scan_idx + 1) & 0x03;
}

void init(void) {
  /* INT0 下降沿触发 */
  IT0 = 1;
  EX0 = 1;

  /* Timer1 Mode 2 (~1ms 动态扫描数码管) */
  TMOD &= ~0xF0;
  TMOD |= 0x20;
  TH1 = 0x06;
  TL1 = 0x06;
  ET1 = 1;
  TR1 = 1;

  EA = 1;
}

void main(void) {
  P1 = 0xFF;
  P2 = 0xFF;
  P0 = 0x00;
  init();

  while (1) {
    /* 中断驱动计数与数码管扫描 */
  }
}
