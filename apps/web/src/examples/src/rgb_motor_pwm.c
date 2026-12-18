#include <8051.h>

/*
 * 软件 PWM：RGB LED 色环渐变 + 直流电机调速
 *   RGB (共阳，低电平点亮)：R = P1.4，G = P1.5，B = P1.6
 *   直流电机：PWM = P1.7（高电平有效），方向 DIR = P3.7
 *   K1 (P3.5)：电机正 / 反转
 *   K2 (P3.6)：电机档位 0% → 25% → 50% → 75% → 100%
 *   数码管显示电机占空比百分比
 * Timer0 Mode 2 每 100µs 中断一次，32 级 PWM（周期 3.2ms ≈ 312Hz）。
 */

#define K1  P3_5
#define K2  P3_6
#define DIR P3_7
#define LED_R P1_4
#define LED_G P1_5
#define LED_B P1_6
#define MOTOR P1_7

#define PWM_STEPS 32

static const unsigned char seg_table[10] = {0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F};

static volatile unsigned char duty_r = 0, duty_g = 0, duty_b = 0, duty_m = 0;
static volatile unsigned int tick_100us = 0;
static volatile unsigned char digits[4];
static unsigned char pwm_cnt = 0;
static unsigned char scan_div = 0, scan_idx = 0;

void timer0_isr(void) __interrupt(1) __using(1) {
  pwm_cnt = (pwm_cnt + 1) & (PWM_STEPS - 1);
  LED_R = (pwm_cnt < duty_r) ? 0 : 1;
  LED_G = (pwm_cnt < duty_g) ? 0 : 1;
  LED_B = (pwm_cnt < duty_b) ? 0 : 1;
  MOTOR = (pwm_cnt < duty_m) ? 1 : 0;
  tick_100us++;

  if (++scan_div >= 10) {        /* 1ms 扫描一位数码管 */
    scan_div = 0;
    P0 = 0x00;
    P2 = (P2 & 0xF0) | ((1u << scan_idx) ^ 0x0F);
    P0 = digits[scan_idx];
    scan_idx = (scan_idx + 1) & 3;
  }
}

static unsigned int ticks(void) {
  unsigned int t;
  EA = 0;
  t = tick_100us;
  EA = 1;
  return t;
}

/* 色环：pos 0..191 → R/G/B 三段线性渐变 */
static void hue_to_rgb(unsigned char pos) {
  unsigned char seg = pos / 64, f = (pos % 64) / 2;  /* f: 0..31 */
  switch (seg) {
    case 0:  duty_r = 31 - f; duty_g = f;      duty_b = 0;      break;
    case 1:  duty_r = 0;      duty_g = 31 - f; duty_b = f;      break;
    default: duty_r = f;      duty_g = 0;      duty_b = 31 - f; break;
  }
}

static void show_percent(unsigned char pct) {
  digits[3] = 0x00;
  digits[2] = pct >= 100 ? seg_table[1] : 0x00;
  digits[1] = pct >= 10 ? seg_table[(pct / 10) % 10] : 0x00;
  digits[0] = seg_table[pct % 10];
}

void main(void) {
  static const unsigned char gear_duty[5] = {0, 8, 16, 24, 32};
  static const unsigned char gear_pct[5] = {0, 25, 50, 75, 100};
  unsigned char gear = 2, hue = 0;
  unsigned char k1_prev = 1, k2_prev = 1;
  unsigned int last = 0, now;

  P1 = 0x7F;                     /* RGB 熄灭，电机停止 */
  DIR = 1;
  TMOD = (TMOD & 0xF0) | 0x02;   /* Timer0 Mode 2 自动重装 */
  TH0 = 0xA4;                    /* 256-92：11.0592MHz 12T 下 92 机器周期 ≈ 100µs */
  TL0 = 0xA4;
  ET0 = 1;
  TR0 = 1;
  EA = 1;

  duty_m = gear_duty[gear];
  show_percent(gear_pct[gear]);
  while (1) {
    if (!K1 && k1_prev) DIR = !DIR;
    if (!K2 && k2_prev) {
      gear = (gear + 1) % 5;
      duty_m = gear_duty[gear];
      show_percent(gear_pct[gear]);
    }
    k1_prev = K1;
    k2_prev = K2;

    now = ticks();
    if ((unsigned int)(now - last) >= 150) {   /* 15ms 推进一次色环 */
      last = now;
      hue = (hue + 1) % 192;
      hue_to_rgb(hue);
    }
  }
}
