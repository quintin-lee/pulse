#include <8051.h>

/* stc12_1t_pwm_wdt: STC12C5A60S2 1T 模式软件呼吸灯 PWM + 看门狗容错保护。
 * 推荐板卡 stc12-1t-lab (STC12C5A60S2 @ 24MHz 1T)：
 * - 启用 AUXR.T0x12 (bit7=1) 让 Timer0 以全速 1T 产生 4 路呼吸灯 PWM (P1.0..P1.3)
 * - 启用 WDT_CONTR (0xC1) 看门狗持续喂狗；按住板卡 K1 (P3.2) 模拟主循环卡死触发看门狗复位！
 * - 复位置位 WDT_FLAG (bit7) 后，在 LCD1602 第一行自动提示 "WDT REBOOTED!"
 */

__sfr __at(0x8E) AUXR;
__sfr __at(0xC1) WDT_CONTR;

volatile unsigned char pwm_duty[4] = {0, 4, 8, 12};
volatile unsigned int wdt_feeds = 0;
static volatile unsigned char pwm_phase = 0;
static volatile unsigned char breath_tick = 0;
static volatile unsigned char wdt_rebooted = 0;
static unsigned char pwm_dir[4] = {1, 1, 1, 1};

static void lcd_write(unsigned char is_data, unsigned char val) {
    P0 = val;
    P2_6 = is_data ? 1 : 0;
    P2_5 = 0;
    P2_7 = 1;
    P2_7 = 0;
}

static void lcd_cmd(unsigned char cmd) {
    unsigned int i;
    lcd_write(0, cmd);
    for (i = 0; i < 600; i++) i++;
}

static void lcd_puts(const char *s) {
    while (*s) {
        lcd_write(1, (unsigned char)*s);
        s++;
    }
}

void timer0_ISR(void) __interrupt(1) {
    unsigned char out = 0xFF;
    unsigned char ch;
    pwm_phase = (pwm_phase + 1) & 0x0F; /* 16 级 PWM */
    for (ch = 0; ch < 4; ch++) {
        if (pwm_phase < pwm_duty[ch]) {
            out &= (unsigned char)~(1u << ch); /* activeLow LED */
        }
    }
    P1 = out;
    if (pwm_phase == 0) {
        breath_tick++;
    }
}

void main(void) {
    unsigned char last_breath = 0;
    unsigned char div = 0;

    /* 检测是否刚刚经历过看门狗复位 (WDT_CONTR.7) */
    if (WDT_CONTR & 0x80) {
        wdt_rebooted = 1;
        WDT_CONTR &= (unsigned char)~0x80;
    }

    P1 = 0xFF;
    P2 = 0x2F;
    P3 = 0xFF;

    lcd_cmd(0x38);
    lcd_cmd(0x0C);
    lcd_cmd(0x06);
    lcd_cmd(0x01);
    lcd_cmd(0x80);
    lcd_puts(wdt_rebooted ? "WDT REBOOTED!   " : "STC12 1T PWM+WDT");
    lcd_cmd(0xC0);
    lcd_puts("Hold K1=Hang WDT");

    /* Timer0 1T Mode 2 自动重装：24MHz 下每 ~4us 进中断 */
    AUXR = 0x80;  /* T0x12 = 1 -> 1T */
    TMOD = 0x02;  /* Mode 2 */
    TH0 = 0xA0;
    TL0 = 0xA0;
    ET0 = 1;
    EA = 1;
    TR0 = 1;

    /* 开启 STC12 看门狗: EN_WDT(0x20) | CLR_WDT(0x10) | PS=4 -> 24MHz 1T 下约 0.52s 超时 */
    WDT_CONTR = 0x34;

    while (1) {
        /* 正常情况持续喂狗；按住 K1 (P3.2=0) 时卡死循环以演示看门狗复位 */
        while (P3_2 == 0) {
            /* 故意停止喂狗，等待 WDT 超时整机复位 */
        }

        if (breath_tick != last_breath) {
            unsigned char ch;
            last_breath = breath_tick;
            WDT_CONTR = 0x34; /* CLR_WDT 喂狗 */
            wdt_feeds++;

            div++;
            if (div >= 30) {
                div = 0;
                for (ch = 0; ch < 4; ch++) {
                    if (pwm_dir[ch]) {
                        if (pwm_duty[ch] >= 15) pwm_dir[ch] = 0;
                        else pwm_duty[ch]++;
                    } else {
                        if (pwm_duty[ch] == 0) pwm_dir[ch] = 1;
                        else pwm_duty[ch]--;
                    }
                }
            }
        }
    }
}
