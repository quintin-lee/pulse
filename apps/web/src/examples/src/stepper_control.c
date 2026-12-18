#include <8051.h>

/*
 * 28BYJ-48 步进电机 + ULN2003 驱动：8 拍半步正反转与调速
 *   IN1..IN4 = P1.0..P1.3（高电平使能线圈）
 *   K1 (P3.5)：切换正转 / 反转
 *   K2 (P3.6)：切换速度档位（1..4）
 *   K3 (P3.3, 编码器按压键)：启动 / 停止（停止时线圈断电）
 *   4 位数码管：第 1 位显示方向（0=正 / 1=反），后 3 位显示每步间隔 ms
 */

#define K1 P3_5
#define K2 P3_6
#define K3 P3_3

static const unsigned char half_step[8] = {0x01, 0x03, 0x02, 0x06, 0x04, 0x0C, 0x08, 0x09};
static const unsigned char seg_table[10] = {0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F};
static const unsigned char step_ms[4] = {12, 6, 3, 2};

static volatile unsigned int ms_tick = 0;
static volatile unsigned char digits[4];
static unsigned char scan_idx = 0;

void timer0_isr(void) __interrupt(1) {
  TH0 = 0xFC;
  TL0 = 0x66;                    /* 1ms */
  ms_tick++;
  /* 数码管动态扫描（P0 段码，P2.0..3 低电平位选） */
  P0 = 0x00;
  P2 = (P2 & 0xF0) | ((1u << scan_idx) ^ 0x0F);
  P0 = digits[scan_idx];
  scan_idx = (scan_idx + 1) & 3;
}

static unsigned int millis(void) {
  unsigned int t;
  EA = 0;
  t = ms_tick;
  EA = 1;
  return t;
}

static void show_status(unsigned char reverse, unsigned char interval, unsigned char running) {
  digits[3] = running ? seg_table[reverse] : 0x40;   /* 停止时显示 "-" */
  digits[2] = seg_table[(interval / 100) % 10];
  digits[1] = seg_table[(interval / 10) % 10];
  digits[0] = seg_table[interval % 10];
}

void main(void) {
  unsigned char phase = 0, reverse = 0, speed = 1, running = 1;
  unsigned char k1_prev = 1, k2_prev = 1, k3_prev = 1;
  unsigned int last = 0, now;

  P1 = 0xF0;                     /* 线圈全部断电 */
  TMOD = (TMOD & 0xF0) | 0x01;
  TH0 = 0xFC;
  TL0 = 0x66;
  ET0 = 1;
  TR0 = 1;
  EA = 1;
  show_status(reverse, step_ms[speed], running);

  while (1) {
    if (!K1 && k1_prev) reverse ^= 1;
    if (!K2 && k2_prev) speed = (speed + 1) & 3;
    if (!K3 && k3_prev) {
      running ^= 1;
      if (!running) P1 &= 0xF0;  /* 停止：线圈断电，避免发热 */
    }
    k1_prev = K1;
    k2_prev = K2;
    k3_prev = K3;
    show_status(reverse, step_ms[speed], running);

    now = millis();
    if (running && (unsigned int)(now - last) >= step_ms[speed]) {
      last = now;
      phase = reverse ? ((phase + 7) & 7) : ((phase + 1) & 7);
      P1 = (P1 & 0xF0) | half_step[phase];
    }
  }
}
