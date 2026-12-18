#include <8051.h>

/*
 * EC11 旋转编码器计数器
 *   A 相 (CLK) = P3.2 / INT0：下降沿中断，读取 B 相判断方向
 *   B 相 (DT)  = P3.4
 *   按压键 SW  = P3.3 / INT1：下降沿清零
 *   4 位数码管显示计数值（-999..9999，负数首位显示 "-"）
 *   RGB LED 指示最近一次旋转方向：顺时针绿色，逆时针蓝色
 * 在画布上把鼠标悬停在编码器上滚动滚轮，或点击 ↺ / ↻ 按钮旋转，点击旋钮按下 SW。
 */

#define ENC_B P3_4
#define LED_R P1_4
#define LED_G P1_5
#define LED_B P1_6

static const unsigned char seg_table[10] = {0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F};

static volatile int count = 0;
static volatile unsigned char dir_flag = 0;   /* 1 = 顺时针，2 = 逆时针 */
static unsigned char digits[4];
static unsigned char scan_idx = 0;

/* A 相下降沿：B 为高 → 顺时针（A 超前 B），B 为低 → 逆时针 */
void int0_isr(void) __interrupt(0) {
  if (ENC_B) {
    if (count < 9999) count++;
    dir_flag = 1;
  } else {
    if (count > -999) count--;
    dir_flag = 2;
  }
}

void int1_isr(void) __interrupt(2) {
  count = 0;
  dir_flag = 0;
}

void timer0_isr(void) __interrupt(1) {
  TH0 = 0xFC;
  TL0 = 0x66;
  P0 = 0x00;
  P2 = (P2 & 0xF0) | ((1u << scan_idx) ^ 0x0F);
  P0 = digits[scan_idx];
  scan_idx = (scan_idx + 1) & 3;
}

static void render(int value) {
  unsigned int mag = value < 0 ? (unsigned int)(-value) : (unsigned int)value;
  unsigned char i;
  for (i = 0; i < 4; i++) {
    digits[i] = seg_table[mag % 10];
    mag /= 10;
  }
  /* 去掉前导零 */
  for (i = 3; i > 0 && digits[i] == seg_table[0]; i--) digits[i] = 0x00;
  if (value < 0) digits[3] = 0x40;
}

void main(void) {
  int shown = 1;
  unsigned char dir_shown = 0xFF;
  int snap;

  P1 = 0xFF;
  IT0 = 1;                       /* 下降沿触发 */
  EX0 = 1;
  IT1 = 1;
  EX1 = 1;
  TMOD = (TMOD & 0xF0) | 0x01;
  TH0 = 0xFC;
  TL0 = 0x66;
  ET0 = 1;
  TR0 = 1;
  EA = 1;

  while (1) {
    EA = 0;
    snap = count;
    EA = 1;
    if (snap != shown) {
      shown = snap;
      render(shown);
    }
    if (dir_flag != dir_shown) {
      dir_shown = dir_flag;
      LED_R = 1;
      LED_G = dir_shown == 1 ? 0 : 1;
      LED_B = dir_shown == 2 ? 0 : 1;
    }
  }
}
