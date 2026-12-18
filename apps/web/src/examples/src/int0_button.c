#include <8051.h>

/* INT0 (P3.2) 下降沿触发：每按一次按键，LED (P1.0) 切换状态，计数器 +1 显示在 4 位数码管 */

volatile unsigned int count = 0;
static const unsigned char seg_table[10] = {
  0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F
};

void isr_int0(void) __interrupt(0) __using(4) {
  count++;
  P1 ^= 0x01;
}

void init(void) {
  /* INT0 下降沿触发 */
  IT0 = 1;
  /* 使能外部中断 0 */
  EX0 = 1;
  EA = 1;

  /* Timer1 1ms 中断扫描数码管 */
  TMOD &= ~0xF0;
  TMOD |= 0x10;
  TH1 = 0x4C;
  TL1 = 0x00;
  ET1 = 1;
  TR1 = 1;
}

void delay_100ms(void) {
  unsigned int i, j;
  for (i = 0; i < 500; i++)
    for (j = 0; j < 120; j++);
}

void main(void) {
  P1 = 0xFF;
  P2 = 0xFF;
  P0 = 0xFF;
  init();

  while (1) {
    /* 动态扫描 4 位数码管显示 count (0000-9999) */
    unsigned char d0 = count % 10;
    unsigned char d1 = (count / 10) % 10;
    unsigned char d2 = (count / 100) % 10;
    unsigned char d3 = (count / 1000) % 10;

    P2 = 0xFE; P0 = seg_table[d0]; delay_100ms();
    P2 = 0xFD; P0 = seg_table[d1]; delay_100ms();
    P2 = 0xFB; P0 = seg_table[d2]; delay_100ms();
    P2 = 0xF7; P0 = seg_table[d3]; delay_100ms();
  }
}
