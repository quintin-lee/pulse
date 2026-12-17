#include <8051.h>

/* blink_led: P1 流水灯 + P3 引脚输出供逻辑分析仪观察。
 * 板卡 classic-stc89c52：LED P1（activeLow），逻辑分析仪 P1。
 * 软件延时近似 120ms/循环。while(1) 为差分测试自动停机信号（80 FE）。
 */

void delay_ms(unsigned int ms) {
    unsigned int i, j;
    for (i = 0; i < ms; i++)
        for (j = 0; j < 120; j++) {
            j++;
        }
}

void main(void) {
    unsigned char mask = 0x01;

    P1 = 0x00;
    P3 = 0x00;

    while (1) {
        P1 = ~mask;              /* activeLow：0 点亮 */
        P3_4 = (mask & 0x01) ? 1 : 0;   /* 流水相位信号 */
        P3_5 = (mask & 0x02) ? 1 : 0;
        delay_ms(120);
        mask <<= 1;
        if (mask == 0) mask = 0x01;
    }
}
