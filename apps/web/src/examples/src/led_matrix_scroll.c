#include <8051.h>

/*
 * 8×8 LED 点阵滚动字幕
 *   行线 P2.0..P2.7（高电平有效，接 LED 阳极）
 *   列线 P0.0..P0.7（低电平有效，接 LED 阴极）
 *   K1 (P3.2)：切换「滚动字幕」/「心跳动画」
 *   K2 (P3.3)：切换滚动速度
 * Timer0 1ms 中断逐行动态扫描（8 行 → 125Hz 刷新），主循环负责更新显示缓冲区。
 */

#define K1 P3_2
#define K2 P3_3

/* 字模：每个字符 8 列，列字节 bit0 = 第 0 行（顶部） */
static const unsigned char font[][8] = {
  /* '8' */ {0x00, 0x36, 0x49, 0x49, 0x49, 0x36, 0x00, 0x00},
  /* '0' */ {0x00, 0x3E, 0x51, 0x49, 0x45, 0x3E, 0x00, 0x00},
  /* '5' */ {0x00, 0x27, 0x45, 0x45, 0x45, 0x39, 0x00, 0x00},
  /* '1' */ {0x00, 0x00, 0x42, 0x7F, 0x40, 0x00, 0x00, 0x00},
  /* ' ' */ {0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00},
  /* 心 */ {0x0C, 0x1E, 0x3E, 0x7C, 0x3E, 0x1E, 0x0C, 0x00},
  /* ' ' */ {0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00},
};
#define TEXT_COLS (sizeof(font))

/* 心跳动画：大心 / 小心（行字节，bit0 = 第 0 列） */
static const unsigned char heart_big[8]   = {0x66, 0xFF, 0xFF, 0xFF, 0x7E, 0x3C, 0x18, 0x00};
static const unsigned char heart_small[8] = {0x00, 0x24, 0x7E, 0x7E, 0x3C, 0x18, 0x00, 0x00};

/* 显示缓冲区：rows[r] 的 bit c = 第 r 行第 c 列点亮 */
static volatile unsigned char rows[8];
static volatile unsigned int ms_tick = 0;
static unsigned char scan_row = 0;

void timer0_isr(void) __interrupt(1) {
  TH0 = 0xFC;
  TL0 = 0x66;
  P2 = 0x00;                     /* 消影：先关闭全部行 */
  P0 = ~rows[scan_row];          /* 列低电平点亮 */
  P2 = (unsigned char)(1u << scan_row);
  scan_row = (scan_row + 1) & 0x07;
  ms_tick++;
}

static unsigned int millis(void) {
  unsigned int t;
  EA = 0;
  t = ms_tick;
  EA = 1;
  return t;
}

/* 从字模条带中取第 col 列（循环） */
static unsigned char text_column(unsigned int col) {
  unsigned int c = col % TEXT_COLS;
  return ((const unsigned char *)font)[c];
}

/* 将 8 个列字节转置为行缓冲 */
static void show_columns(unsigned int start) {
  unsigned char r, c, colbits, rowbits;
  for (r = 0; r < 8; r++) {
    rowbits = 0;
    for (c = 0; c < 8; c++) {
      colbits = text_column(start + c);
      if (colbits & (1u << r)) rowbits |= (unsigned char)(1u << c);
    }
    rows[r] = rowbits;
  }
}

static void show_rows(const unsigned char *src) {
  unsigned char r;
  for (r = 0; r < 8; r++) rows[r] = src[r];
}

void main(void) {
  unsigned char mode = 0, speed = 1, big = 0;
  unsigned char k1_prev = 1, k2_prev = 1;
  unsigned int offset = 0, last = 0, now;
  static const unsigned int step_ms[3] = {160, 90, 45};

  P0 = 0xFF;
  P2 = 0x00;
  TMOD = (TMOD & 0xF0) | 0x01;   /* Timer0 Mode 1 */
  TH0 = 0xFC;
  TL0 = 0x66;                    /* 11.0592MHz 12T：1ms */
  ET0 = 1;
  TR0 = 1;
  EA = 1;

  show_columns(0);
  while (1) {
    /* 按键：下降沿触发（简单消抖：轮询周期 ≥ 几 ms） */
    if (!K1 && k1_prev) mode ^= 1;
    if (!K2 && k2_prev) speed = (speed + 1) % 3;
    k1_prev = K1;
    k2_prev = K2;

    now = millis();
    if ((unsigned int)(now - last) >= (mode ? 400u : step_ms[speed])) {
      last = now;
      if (mode == 0) {
        show_columns(offset);
        offset = (offset + 1) % TEXT_COLS;
      } else {
        big ^= 1;
        show_rows(big ? heart_big : heart_small);
      }
    }
  }
}
