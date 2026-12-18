#include <8051.h>

/* blink_led: P1 流水灯 + P3 引脚输出供逻辑分析仪观察。
 * 板卡 classic-stc89c52：LED P1（activeLow），逻辑分析仪 P1。
 * Timer0 Mode 1 轮询精准延时 200ms/步（11.0592MHz 12T：1ms ≈ 922 机器周期）。
 */

volatile unsigned char led_mask = 0x01;

void delay_ms(unsigned int ms) {
    TMOD = (TMOD & 0xF0) | 0x01;   /* Timer0 Mode 1 (16-bit) */
    while (ms--) {
        TH0 = 0xFC;                /* 65536 - 922 = 0xFC66 ≈ 1.00ms */
        TL0 = 0x66;
        TF0 = 0;
        TR0 = 1;
        while (!TF0);
        TR0 = 0;
    }
}

void main(void) {
    P1 = 0xFF;                     /* activeLow：初始全灭 */
    P3 = 0x00;

    while (1) {
        P1 = (unsigned char)~led_mask;          /* activeLow：0 点亮 */
        P3_4 = (led_mask & 0x01) ? 1 : 0;       /* 流水相位信号 */
        P3_5 = (led_mask & 0x02) ? 1 : 0;
        delay_ms(200);
        led_mask <<= 1;
        if (led_mask == 0) led_mask = 0x01;
    }
}
