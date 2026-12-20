#include <8051.h>

/* ucos8051: uCos/8051 — 8051 超微型实时操作系统示例（经典 STC89C52，11.0592MHz 12T）。
 * 板卡 classic-stc89c52：
 * - 内核：Timer0 100ms 系统节拍 + 静态任务表轮转调度 + 字符邮箱 + 空闲任务 PCON.IDL 低功耗休眠
 * - 外设：UART 9600 (P3.0/P3.1, Timer1 波特率发生器) 打印内核日志；
 *   4x4 矩阵键盘（P3.0..3 行，P3.4..7 列）按键写入邮箱；P1.0..7 流水灯
 * - 任务演示：
 *   T0 LED    ：100ms 流水灯
 *   T1 LCD    ：300ms 刷新 LCD1602（数据 P0，RS=P2.6 RW=P2.5 E=P2.7），显示运行秒数与看门狗状态
 *   T2 KEYPAD ：100ms 扫描键盘，新按键写入邮箱
 *   T3 UART   ：100ms 排空邮箱输出 "[KEY] x"（终端可见）；500ms 打印内核心跳
 *   T4 WATCH  ：500ms 看门狗心跳占位（超期判定由内核主循环执行并锁存告警）
 * 演示内核 API：uos_task_add / uos_mailbox_put / uos_mailbox_get
 */

#include <stdint.h>

/* ---------------- UART (9600 8N1 @ 11.0592MHz, Timer1 Mode 2 波特率发生器) ---------------- */

static void uart_putc(unsigned char c) {
    while (!TI);
    TI = 0;
    SBUF = c;
}

static void uart_puts(const char *s) {
    while (*s) {
        uart_putc((unsigned char)*s);
        s++;
    }
}

static void uart_put_u16(unsigned int v) {
    uart_putc((unsigned char)('0' + (v / 1000) % 10));
    uart_putc((unsigned char)('0' + (v / 100) % 10));
    uart_putc((unsigned char)('0' + (v / 10) % 10));
    uart_putc((unsigned char)('0' + v % 10));
}

static void uart_init(void) {
    TMOD = (TMOD & 0x0F) | 0x20;  /* Timer1 Mode 2 自动重装 */
    TH1 = 0xFD;                   /* 9600bps @ 11.0592MHz, SMOD=0 */
    TL1 = 0xFD;
    SCON = 0x50;                  /* Mode 1, REN=1 */
    PCON = 0x00;                  /* SMOD=0 */
    RI = 0;
    TI = 1;                       /* 发送空闲就绪 */
    /* 不开启 ES：TX 采用轮询 TI，避免电平触发的 TI=1 造成中断风暴并阻断 PCON.IDL 休眠 */
    TR1 = 1;
}

/* ---------------- 4x4 矩阵键盘（P3.0..3 行驱动，P3.4..7 列读） ---------------- */

static const unsigned char KEY_VAL[16] = {
    '1', '2', '3', 'A',
    '4', '5', '6', 'B',
    '7', '8', '9', 'C',
    '*', '0', '#', 'D',
};

static unsigned char scan_keypad(void) {
    unsigned char row, col;
    for (row = 0; row < 4; row++) {
        P3 = (unsigned char)(0xFF & ~(1u << row));  /* 仅拉低第 row 行 */
        unsigned char cols = (P3 >> 4) & 0x0F;      /* 高 4 位列线 */
        P3 = 0xFF;
        if (cols != 0x0F) {
            for (col = 0; col < 4; col++) {
                if ((cols & (1u << col)) == 0) {
                    return KEY_VAL[row * 4 + col];
                }
            }
        }
    }
    return 0;
}

/* ---------------- LCD1602（8-bit：数据 P0，RS=P2.6 RW=P2.5 E=P2.7） ---------------- */

static void lcd_write_byte(unsigned char is_data, unsigned char byte) {
    P0 = byte;
    P2_6 = is_data ? 1 : 0;
    P2_5 = 0;
    P2_7 = 1;
    P2_7 = 0;
}

static void lcd_delay(void) {
    volatile unsigned int i;
    for (i = 0; i < 200; i++) { }
}

static void lcd_command(unsigned char cmd) {
    lcd_write_byte(0, cmd);
    lcd_delay();
}

static void lcd_string(const char *s) {
    while (*s) {
        lcd_write_byte(1, (unsigned char)*s);
        s++;
    }
}

/* address 为 DDRAM 偏移 (0x00..0x27 第一行, 0x40..0x67 第二行) */
static void lcd_char_at(unsigned char address, char c) {
    lcd_command((unsigned char)(0x80u | (address & 0x7Fu)));
    lcd_write_byte(1, (unsigned char)c);
}

/* ---------------- uCos/8051 内核 ---------------- */

#define URTOS_NUM_TASKS  10

/* 任务：周期以 100ms tick 计数，0 = 单次执行；next 为下次唤醒 tick（低 8 位轮转） */
struct uos_task {
    void (*fn)(void);
    unsigned char period;
    unsigned char next;
    unsigned int last_run;    /* 最近一次执行 tick（unsigned int：看门狗判活需无 8 位回卷） */
    unsigned char state;      /* 运行计数 */
    unsigned char active;     /* 1 = 调度中，0 = 单次任务已完成 */
};

static struct uos_task uos_tasks[URTOS_NUM_TASKS];
static unsigned char uos_task_num = 0;
static unsigned int uos_tick_ms = 0;    /* 100ms 节拍计数 */

/* 字符邮箱：单字符队列（满时丢弃新键，快速连击可能丢键），按键 → UART 日志任务 */
static unsigned char uos_mailbox = 0;
static unsigned char uos_mailbox_len = 0;

static void uos_task_add(void (*fn)(void), unsigned char period) {
    if (uos_task_num >= URTOS_NUM_TASKS) return;
    struct uos_task *t = &uos_tasks[uos_task_num++];
    t->fn = fn;
    t->period = period;
    t->next = period == 0 ? 1 : period; /* period=0 在下一 tick 单次执行 */
    t->last_run = 0;
    t->state = 0;
    t->active = 1;
}

static void uos_mailbox_put(unsigned char b) {
    if (uos_mailbox_len == 0) {
        uos_mailbox = b;
        uos_mailbox_len = 1;
    }
}

static unsigned char uos_mailbox_get(unsigned char *out) {
    if (uos_mailbox_len == 0) return 0;
    *out = uos_mailbox;
    uos_mailbox_len = 0;
    return 1;
}

/* 内核主循环：每 100ms 轮转调度；无待处理 tick 时进入 PCON.IDL 空闲休眠 */
static volatile unsigned char uos_tick_pending = 0;
static unsigned char uos_wdt_stale = 0;

static void ucos_run(void) {
    unsigned char cur;
    while (1) {
        if (!uos_tick_pending) {
            PCON |= 0x01;  /* 空闲：等待 Timer0 tick 中断唤醒 */
            continue;
        }
        EA = 0;
        uos_tick_pending--;
        EA = 1;
        uos_tick_ms++;

        for (cur = 0; cur < uos_task_num; cur++) {
            struct uos_task *t = &uos_tasks[cur];
            if (!t->active) continue;
            if ((unsigned char)uos_tick_ms != t->next) continue;
            if (t->period == 0) {
                t->active = 0;
            } else {
                t->next = (unsigned char)(t->next + t->period);
            }
            t->last_run = uos_tick_ms;   /* 无截断：看门狗判活需完整 tick 计数 */
            t->fn();
            t->state++;
        }

        /* 看门狗：按各自周期判定超期——超过 period+5 tick（500ms 容差）未执行则锁存异常（串口/LCD 告警） */
        for (cur = 0; cur < uos_task_num; cur++) {
            struct uos_task *t = &uos_tasks[cur];
            if (!t->active || t->period == 0) continue;
            unsigned int d = uos_tick_ms - t->last_run;
            if (d > (unsigned int)t->period + 5u) {
                uos_wdt_stale = 1;
                break;
            }
        }
    }
}

/* ---------------- 任务实现 ---------------- */

static unsigned char uos_led_mask = 0x01;

static void task_led(void) {
    P1 = (unsigned char)~uos_led_mask;   /* activeLow：0 点亮 */
    uos_led_mask <<= 1;
    if (uos_led_mask == 0) uos_led_mask = 0x01;
}

static void task_lcd(void) {
    unsigned int sec = uos_tick_ms / 10;               /* 秒（0..99 轮转） */

    lcd_command(0x80);
    lcd_string("uCos/8051 kernel");

    /* 第二行: "sec=XX WDT:OK/ST"（先写占位串，再逐位覆盖 DDRAM 0x44/0x45/0x4B/0x4C） */
    lcd_command(0xC0);
    lcd_string("sec=00 WDT:OK");
    lcd_char_at(0x44, '0' + (unsigned char)(sec / 10) % 10);
    lcd_char_at(0x45, '0' + (unsigned char)(sec % 10) % 10);
    if (uos_wdt_stale) {
        lcd_char_at(0x4B, 'S');
        lcd_char_at(0x4C, 'T');
    } else {
        lcd_char_at(0x4B, 'O');
        lcd_char_at(0x4C, 'K');
    }
}

static void task_keypad(void) {
    static unsigned char last_key = 0;
    unsigned char k = scan_keypad();
    if (k && k != last_key) {
        last_key = k;
        uos_mailbox_put(k);
    } else if (k == 0) {
        last_key = 0;
    }
}

static void task_uart(void) {
    unsigned char k;
    if (uos_mailbox_get(&k)) {
        uart_puts("[KEY] ");
        uart_putc(k);
        uart_puts("\r\n");
    }
    /* 500ms 内核心跳：打印内核 tick 计数（低 4 位数字） */
    if ((uos_tick_ms % 5) == 1) {
        if (uos_wdt_stale) {
            uart_puts("[WDT] stale\r\n");
        } else {
            uart_puts("[HB] tick=");
            uart_put_u16(uos_tick_ms % 10000);
            uart_puts("\r\n");
        }
    }
}

static void task_watchdog(void) {
    /* 周期性监控占位：超期异常由内核主循环置位 uos_wdt_stale 并锁存，不覆盖 task_led 驱动的 P1 */
}

/* ---------------- ISR ---------------- */

static volatile unsigned char t0_div = 0;

void timer0_ISR(void) __interrupt(1) {
    TH0 = 0x4C;  /* 50ms @ 11.0592MHz 12T */
    TL0 = 0x00;
    t0_div++;
    if (t0_div >= 2) {
        t0_div = 0;
        if (uos_tick_pending < 255) {
            uos_tick_pending++; /* 100ms 系统节拍 */
        }
    }
}

/* ---------------- main ---------------- */

void main(void) {
    P3 = 0xFF;
    P1 = 0xFF;
    P2_6 = 0; P2_5 = 1; P2_7 = 0;
    P0 = 0x00;

    /* LCD 初始化（HD44780 8-bit） */
    lcd_command(0x38);
    lcd_command(0x0C);
    lcd_command(0x06);
    lcd_command(0x01);

    uart_init();
    uart_puts("[uCOS] uCos/8051 kernel starting\r\n");

    /* 注册任务：LED(100ms) LCD(300ms) KEYPAD(100ms) UART(100ms) WDT(500ms) */
    uos_task_add(task_led, 1);
    uos_task_add(task_lcd, 3);
    uos_task_add(task_keypad, 1);
    uos_task_add(task_uart, 1);
    uos_task_add(task_watchdog, 5);

    /* Timer0 100ms 系统节拍 */
    TMOD = (TMOD & 0xF0) | 0x01;
    TH0 = 0x4C;
    TL0 = 0x00;
    ET0 = 1;
    EA = 1;
    TR0 = 1;

    /* 内核主循环（任务调度 + 空闲休眠） */
    ucos_run();
}
