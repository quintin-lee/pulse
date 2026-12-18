#include <8051.h>

/* dip_switch_logic: 拨码开关输入采集 -> LED 镜像 + 数码管/LCD 进制转换。
 * 板卡 classic-stc89c52：
 * - 拨码开关绑定在 P1.4..P1.7（拨动后保持高/低电平）
 * - 低 4 位 LED (P1.0..P1.3) 直接反映拨码状态（拨至 OFF 拉低即点亮对应 LED）
 * - 4 位数码管与 LCD1602 同步显示当前 4 位编码的十进制与十六进制值
 */

static const unsigned char SEG_HEX[16] = {
    0x3F, 0x06, 0x5B, 0x4F,
    0x66, 0x6D, 0x7D, 0x07,
    0x7F, 0x6F, 0x77, 0x7C,
    0x39, 0x5E, 0x79, 0x71,
};

volatile unsigned char dip_val = 0xFF;
static unsigned char disp_digits[4] = {0, 0, 0, 0};
static unsigned char scan_pos = 0;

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

void timer1_ISR(void) __interrupt(3) {
    TH1 = 0xFC; /* ~1ms @ 11.0592MHz 12T */
    TL1 = 0x66;
    P2 = (P2 & 0xF0) | 0x0F; /* 先消隐位选 P2.0..3 */
    P0 = disp_digits[scan_pos];
    P2 = (P2 & 0xF0) | (unsigned char)(0x0F & ~(1u << scan_pos));
    scan_pos = (scan_pos + 1) & 0x03;
}

static void update_displays(unsigned char v) {
    unsigned char i;
    static const char HEX_CHAR[] = "0123456789ABCDEF";

    disp_digits[0] = SEG_HEX[(v / 10) % 10];
    disp_digits[1] = SEG_HEX[v % 10];
    disp_digits[2] = 0x76; /* 'H' 分隔符 */
    disp_digits[3] = SEG_HEX[v & 0x0F];

    /* 写 LCD1602 期间暂停数码管位选扫描，防止 P0 总线串扰 */
    TR1 = 0;
    P2 = (P2 & 0xF0) | 0x0F;

    lcd_cmd(0x85);
    for (i = 0; i < 4; i++) {
        lcd_write(1, (v & (0x08 >> i)) ? '1' : '0');
    }

    lcd_cmd(0xC4);
    lcd_write(1, '0' + (v / 10) % 10);
    lcd_write(1, '0' + (v % 10));
    lcd_cmd(0xCC);
    lcd_write(1, '0');
    lcd_write(1, HEX_CHAR[v & 0x0F]);

    TR1 = 1;
}

void main(void) {
    P1 = 0xFF; /* 高 4 位保持锁存为 1，确保可正确读取 P1.4..7 拨码 */
    P2 = 0x2F;

    lcd_cmd(0x38);
    lcd_cmd(0x0C);
    lcd_cmd(0x06);
    lcd_cmd(0x01);
    lcd_cmd(0x80);
    lcd_puts("DIP: ----");
    lcd_cmd(0xC0);
    lcd_puts("DEC:--  HEX:--");

    TMOD = 0x10; /* Timer1 Mode 1 */
    TH1 = 0xFC;
    TL1 = 0x66;
    ET1 = 1;
    EA = 1;
    TR1 = 1;

    while (1) {
        unsigned char raw = (P1 >> 4) & 0x0F;
        if (raw != dip_val) {
            dip_val = raw;
            /* 高 4 位保持 1（输入模式），低 4 位 LED 直接跟随 P1.4..7 */
            P1 = 0xF0 | raw;
            update_displays(raw);
        }
    }
}
