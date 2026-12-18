#include <8051.h>

/* buzzer_melody: 蜂鸣器演奏《小星星》 + LED 音阶指示 + LCD1602 实时音符显示。
 * 板卡 classic-stc89c52 (11.0592MHz 12T)：
 * - 无源蜂鸣器接在 P1.0（请点击画布中蜂鸣器开启声音！），P1.1..P1.7 展示音阶灯效
 * - Timer0 Mode 1 产生音频方波；Timer1 Mode 1 (50ms) 控制节拍与静音间隙
 * - LCD1602 (P0, RS=P2.6, RW=P2.5, E=P2.7) 显示当前音符名称与频率
 */

/* 11.0592MHz 12T (921.6kHz) 下各音符半周期重装初值 = 65536 - round(921600 / (2 * f)) */
static const unsigned int NOTE_RELOAD[8] = {
    0xFC8F, /* C5 = 523 Hz */
    0xFCED, /* D5 = 587 Hz */
    0xFD44, /* E5 = 659 Hz */
    0xFD69, /* F5 = 698 Hz */
    0xFDB2, /* G5 = 784 Hz */
    0xFDF2, /* A5 = 880 Hz */
    0xFE2E, /* B5 = 988 Hz */
    0x0000, /* 休止符 */
};

static const char * const NOTE_LABELS[8] = {
    "C5  523Hz",
    "D5  587Hz",
    "E5  659Hz",
    "F5  698Hz",
    "G5  784Hz",
    "A5  880Hz",
    "B5  988Hz",
    "REST  0Hz",
};

/* 《小星星》主旋律（音符索引 0..6, 7=休止） */
static const unsigned char MELODY[] = {
    0, 0, 4, 4, 5, 5, 4, 7,
    3, 3, 2, 2, 1, 1, 0, 7,
    4, 4, 3, 3, 2, 2, 1, 7,
    4, 4, 3, 3, 2, 2, 1, 7,
};
#define MELODY_LEN 32

volatile unsigned char note_idx = 0;
volatile unsigned char cur_note = 0;
volatile unsigned char sound_on = 1;
static volatile unsigned int tone_reload = 0xFC8F;
static volatile unsigned char beat_ticks = 0;
static volatile unsigned char note_changed = 1;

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
    for (i = 0; i < 300; i++) i++;
}

static void lcd_puts(const char *s) {
    while (*s) {
        lcd_write(1, (unsigned char)*s);
        s++;
    }
}

void timer0_ISR(void) __interrupt(1) {
    TH0 = (unsigned char)(tone_reload >> 8);
    TL0 = (unsigned char)(tone_reload & 0xFF);
    if (sound_on && cur_note < 7) {
        P1_0 = !P1_0;
    } else {
        P1_0 = 0;
    }
}

void timer1_ISR(void) __interrupt(3) {
    TH1 = 0x4C; /* 50ms @ 11.0592MHz 12T */
    TL1 = 0x00;
    beat_ticks++;
    if (beat_ticks == 7) {
        /* 音符末尾短暂断开 50ms 区分同音连奏 */
        sound_on = 0;
    } else if (beat_ticks >= 8) {
        beat_ticks = 0;
        note_idx++;
        if (note_idx >= MELODY_LEN) note_idx = 0;
        cur_note = MELODY[note_idx];
        tone_reload = NOTE_RELOAD[cur_note];
        sound_on = (cur_note < 7) ? 1 : 0;
        note_changed = 1;
    }
}

void main(void) {
    P1 = 0xFF;
    P2 = 0x2F; /* P2.0..3=1 熄灭数码管位选，避免与 LCD P0 口串扰 */

    lcd_cmd(0x38);
    lcd_cmd(0x0C);
    lcd_cmd(0x06);
    lcd_cmd(0x01);
    lcd_cmd(0x80);
    lcd_puts("Twinkle Star");
    lcd_cmd(0xC0);
    lcd_puts("Note: ");

    cur_note = MELODY[0];
    tone_reload = NOTE_RELOAD[cur_note];

    TMOD = 0x11; /* Timer0 & Timer1 均为 Mode 1 (16位) */
    TH0 = (unsigned char)(tone_reload >> 8);
    TL0 = (unsigned char)(tone_reload & 0xFF);
    TH1 = 0x4C;
    TL1 = 0x00;
    ET0 = 1;
    ET1 = 1;
    EA = 1;
    TR0 = 1;
    TR1 = 1;

    while (1) {
        if (note_changed) {
            unsigned char n = cur_note;
            unsigned char led = (n < 7) ? (unsigned char)~(1u << (n + 1)) : 0xFF;
            note_changed = 0;
            P1 = (P1 & 0x01) | (led & 0xFE);
            lcd_cmd(0xC6);
            lcd_puts(NOTE_LABELS[n]);
        }
    }
}
