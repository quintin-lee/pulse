#include <8051.h>

/*
 * 74HC595 三线串口扩展 8 路 LED
 *   SER  (DS)   = P3.4   串行数据
 *   SRCLK(SHCP) = P3.6   移位时钟，上升沿移入
 *   RCLK (STCP) = P3.5   锁存时钟，上升沿输出
 *   K1 (P3.2)：切换花样（流水 / 往返 / 二进制计数 / 呼吸填充）
 *   K2 (P3.3)：切换速度
 * 只用 3 根 I/O 即可驱动 8 路输出，级联多片 595 可继续扩展。
 */

#define SER  P3_4
#define SCK  P3_6
#define RCK  P3_5
#define K1   P3_2
#define K2   P3_3

static volatile unsigned int ms_tick = 0;

void timer0_isr(void) __interrupt(1) {
  TH0 = 0xFC;
  TL0 = 0x66;
  ms_tick++;
}

static unsigned int millis(void) {
  unsigned int t;
  EA = 0;
  t = ms_tick;
  EA = 1;
  return t;
}

/* 高位先出：发送完 8 位后 Q7 = bit7 … Q0 = bit0 */
static void hc595_write(unsigned char value) {
  unsigned char i;
  for (i = 0; i < 8; i++) {
    SER = (value & 0x80) ? 1 : 0;
    SCK = 0;
    SCK = 1;                     /* 上升沿移位 */
    value <<= 1;
  }
  RCK = 0;
  RCK = 1;                       /* 上升沿锁存到并行输出 */
}

static unsigned char next_pattern(unsigned char mode, unsigned char step) {
  unsigned char s;
  switch (mode) {
    case 0:                      /* 单点流水 */
      return (unsigned char)(1u << (step & 7));
    case 1:                      /* 往返 */
      s = step % 14;
      return (unsigned char)(1u << (s < 8 ? s : 14 - s));
    case 2:                      /* 二进制计数 */
      return step;
    default:                     /* 依次填满再清空 */
      s = step & 15;
      return s < 8 ? (unsigned char)((1u << (s + 1)) - 1) : (unsigned char)(0xFF << (s - 7));
  }
}

void main(void) {
  unsigned char mode = 0, speed = 1, step = 0;
  unsigned char k1_prev = 1, k2_prev = 1;
  unsigned int last = 0, now;
  static const unsigned int step_ms[3] = {250, 120, 50};

  SCK = 0;
  RCK = 0;
  TMOD = (TMOD & 0xF0) | 0x01;
  TH0 = 0xFC;
  TL0 = 0x66;
  ET0 = 1;
  TR0 = 1;
  EA = 1;

  hc595_write(0x00);
  while (1) {
    if (!K1 && k1_prev) {
      mode = (mode + 1) & 3;
      step = 0;
    }
    if (!K2 && k2_prev) speed = (speed + 1) % 3;
    k1_prev = K1;
    k2_prev = K2;

    now = millis();
    if ((unsigned int)(now - last) >= step_ms[speed]) {
      last = now;
      hc595_write(next_pattern(mode, step));
      step++;
    }
  }
}
