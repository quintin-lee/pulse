// 自动生成：10 个经典示例固件（sdcc -mmcs51 --debug --model-small --out-fmt-ihx 编译产物）
// 重新生成: mkdir -p /tmp/pulse51-examples-build && for f in blink_led seven_seg_counter lcd1602_hello uart_echo_keypad int0_button buzzer_melody dip_switch_logic lcd1602_marquee_cgram timer2_uart_idle stc12_1t_pwm_wdt; do sdcc -mmcs51 --debug --model-small --out-fmt-ihx -o /tmp/pulse51-examples-build/${f}.ihx apps/web/src/examples/src/${f}.c && cp /tmp/pulse51-examples-build/${f}.ihx /tmp/pulse51-examples-build/${f}.cdb apps/web/src/examples/bin/; done

import blinkLedHex from "./bin/blink_led.ihx?raw";
import blinkLedCdb from "./bin/blink_led.cdb?raw";
import blinkLedSrc from "./src/blink_led.c?raw";

import sevenSegCounterHex from "./bin/seven_seg_counter.ihx?raw";
import sevenSegCounterCdb from "./bin/seven_seg_counter.cdb?raw";
import sevenSegCounterSrc from "./src/seven_seg_counter.c?raw";

import lcd1602HelloHex from "./bin/lcd1602_hello.ihx?raw";
import lcd1602HelloCdb from "./bin/lcd1602_hello.cdb?raw";
import lcd1602HelloSrc from "./src/lcd1602_hello.c?raw";

import uartEchoKeypadHex from "./bin/uart_echo_keypad.ihx?raw";
import uartEchoKeypadCdb from "./bin/uart_echo_keypad.cdb?raw";
import uartEchoKeypadSrc from "./src/uart_echo_keypad.c?raw";

import int0ButtonHex from "./bin/int0_button.ihx?raw";
import int0ButtonCdb from "./bin/int0_button.cdb?raw";
import int0ButtonSrc from "./src/int0_button.c?raw";

import buzzerMelodyHex from "./bin/buzzer_melody.ihx?raw";
import buzzerMelodyCdb from "./bin/buzzer_melody.cdb?raw";
import buzzerMelodySrc from "./src/buzzer_melody.c?raw";

import dipSwitchLogicHex from "./bin/dip_switch_logic.ihx?raw";
import dipSwitchLogicCdb from "./bin/dip_switch_logic.cdb?raw";
import dipSwitchLogicSrc from "./src/dip_switch_logic.c?raw";

import lcd1602MarqueeHex from "./bin/lcd1602_marquee_cgram.ihx?raw";
import lcd1602MarqueeCdb from "./bin/lcd1602_marquee_cgram.cdb?raw";
import lcd1602MarqueeSrc from "./src/lcd1602_marquee_cgram.c?raw";

import timer2UartIdleHex from "./bin/timer2_uart_idle.ihx?raw";
import timer2UartIdleCdb from "./bin/timer2_uart_idle.cdb?raw";
import timer2UartIdleSrc from "./src/timer2_uart_idle.c?raw";

import stc12PwmWdtHex from "./bin/stc12_1t_pwm_wdt.ihx?raw";
import stc12PwmWdtCdb from "./bin/stc12_1t_pwm_wdt.cdb?raw";
import stc12PwmWdtSrc from "./src/stc12_1t_pwm_wdt.c?raw";

export type ExampleCategory = "基础入门" | "外设交互" | "进阶硬件";

export interface ExampleFirmware {
  id: string;
  name: string;
  category: ExampleCategory;
  description: string;
  /** 对应 BOARD_PRESETS 的 key */
  recommendedBoard: string;
  hexText: string;
  sourceFile: string;
  sourceCode: string;
  cdbText: string;
}

export const EXAMPLE_FIRMWARE: ExampleFirmware[] = [
  {
    id: "blink-led",
    name: "P1 流水灯",
    category: "基础入门",
    description: "P1 端口 8 位 LED 依次点亮，P3.4/P3.5 输出相位信号供逻辑分析仪观察",
    recommendedBoard: "classic-stc89c52",
    hexText: blinkLedHex,
    sourceFile: "blink_led.c",
    sourceCode: blinkLedSrc,
    cdbText: blinkLedCdb,
  },
  {
    id: "seven-seg-counter",
    name: "4 位数码管计数器",
    category: "基础入门",
    description: "Timer0 100ms 中断驱动 0-9999 计数，Timer1 ~1ms 扫描 4 位数码管（P0 段码 + P2.0..3 位选）",
    recommendedBoard: "classic-stc89c52",
    hexText: sevenSegCounterHex,
    sourceFile: "seven_seg_counter.c",
    sourceCode: sevenSegCounterSrc,
    cdbText: sevenSegCounterCdb,
  },
  {
    id: "lcd1602-hello",
    name: "LCD1602 文字 + 动态计数",
    category: "基础入门",
    description: "HD44780 8-bit 初始化，第一行显示 Hello 文字，第二行循环显示 0000-9999 计数（Timer0 100ms 刷新）",
    recommendedBoard: "classic-stc89c52",
    hexText: lcd1602HelloHex,
    sourceFile: "lcd1602_hello.c",
    sourceCode: lcd1602HelloSrc,
    cdbText: lcd1602HelloCdb,
  },
  {
    id: "int0-button",
    name: "INT0 按键触发 + 数码管计数",
    category: "外设交互",
    description: "INT0 (P3.2) 下降沿中断：每按一次 K1 按键，LED 切换 + 4 位数码管计数器 +1（Timer1 扫描）",
    recommendedBoard: "classic-stc89c52",
    hexText: int0ButtonHex,
    sourceFile: "int0_button.c",
    sourceCode: int0ButtonSrc,
    cdbText: int0ButtonCdb,
  },
  {
    id: "dip-switch-logic",
    name: "拨码开关控制与进制显示",
    category: "外设交互",
    description: "读取 P1.4..7 拨码开关，实时镜像到低 4 位 LED 并同步刷新数码管与 LCD 二进制/十进制/十六进制",
    recommendedBoard: "classic-stc89c52",
    hexText: dipSwitchLogicHex,
    sourceFile: "dip_switch_logic.c",
    sourceCode: dipSwitchLogicSrc,
    cdbText: dipSwitchLogicCdb,
  },
  {
    id: "uart-echo-keypad",
    name: "UART 回显 + 键盘扫描",
    category: "外设交互",
    description: "UART Mode 1 9600bps 串口回显 + P3 4x4 矩阵键盘扫描，按键值通过串口发送，终端可见",
    recommendedBoard: "classic-stc89c52",
    hexText: uartEchoKeypadHex,
    sourceFile: "uart_echo_keypad.c",
    sourceCode: uartEchoKeypadSrc,
    cdbText: uartEchoKeypadCdb,
  },
  {
    id: "buzzer-melody",
    name: "蜂鸣器音乐盒《小星星》",
    category: "外设交互",
    description: "Timer0 合成音频方波驱动 P1.0 蜂鸣器（点击蜂鸣器取消静音可聆听），Timer1 控节拍并同步 LED/LCD 音符显示",
    recommendedBoard: "classic-stc89c52",
    hexText: buzzerMelodyHex,
    sourceFile: "buzzer_melody.c",
    sourceCode: buzzerMelodySrc,
    cdbText: buzzerMelodyCdb,
  },
  {
    id: "lcd1602-marquee-cgram",
    name: "LCD1602 自定义字符 + 滚屏",
    category: "外设交互",
    description: "写入 4 个 5x8 CGRAM 自定义图标（心形/音符/铃铛/笑脸），开启闪烁光标并定时执行 0x18 整屏滚动",
    recommendedBoard: "classic-stc89c52",
    hexText: lcd1602MarqueeHex,
    sourceFile: "lcd1602_marquee_cgram.c",
    sourceCode: lcd1602MarqueeSrc,
    cdbText: lcd1602MarqueeCdb,
  },
  {
    id: "timer2-uart-idle",
    name: "Timer 2 串口 + PCON 空闲唤醒",
    category: "进阶硬件",
    description: "8052 Timer 2 波特率发生器 (9600bps) + PCON.IDL 省电休眠，由 500ms 定时与串口 RX 中断自动唤醒",
    recommendedBoard: "classic-stc89c52",
    hexText: timer2UartIdleHex,
    sourceFile: "timer2_uart_idle.c",
    sourceCode: timer2UartIdleSrc,
    cdbText: timer2UartIdleCdb,
  },
  {
    id: "stc12-1t-pwm-wdt",
    name: "STC12 1T 呼吸灯 PWM + 看门狗",
    category: "进阶硬件",
    description: "AUXR.T0x12 1T 高速 4 路呼吸灯 PWM (24MHz) + WDT_CONTR 看门狗容错（按住 K1 可触发看门狗超时重启）",
    recommendedBoard: "stc12-1t-lab",
    hexText: stc12PwmWdtHex,
    sourceFile: "stc12_1t_pwm_wdt.c",
    sourceCode: stc12PwmWdtSrc,
    cdbText: stc12PwmWdtCdb,
  },
];
