// 自动生成：5 个经典示例固件（sdcc -mmcs51 --debug --model-small --out-fmt-ihx 编译产物）
// 重新生成: mkdir -p /tmp/pulse51-examples-build && for f in blink_led seven_seg_counter lcd1602_hello uart_echo_keypad int0_button; do sdcc -mmcs51 --debug --model-small --out-fmt-ihx -o /tmp/pulse51-examples-build/${f}.ihx apps/web/src/examples/src/${f}.c && cp /tmp/pulse51-examples-build/${f}.ihx /tmp/pulse51-examples-build/${f}.cdb apps/web/src/examples/bin/; done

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

export interface ExampleFirmware {
  id: string;
  name: string;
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
    description: "HD44780 8-bit 初始化，第一行显示 Hello 文字，第二行循环显示 0000-9999 计数（Timer0 100ms 刷新）",
    recommendedBoard: "classic-stc89c52",
    hexText: lcd1602HelloHex,
    sourceFile: "lcd1602_hello.c",
    sourceCode: lcd1602HelloSrc,
    cdbText: lcd1602HelloCdb,
  },
  {
    id: "uart-echo-keypad",
    name: "UART 回显 + 键盘扫描",
    description: "UART Mode 1 9600bps 串口回显 + P3 4x4 矩阵键盘扫描，按键值通过串口发送，终端可见",
    recommendedBoard: "classic-stc89c52",
    hexText: uartEchoKeypadHex,
    sourceFile: "uart_echo_keypad.c",
    sourceCode: uartEchoKeypadSrc,
    cdbText: uartEchoKeypadCdb,
  },
  {
    id: "int0-button",
    name: "INT0 按键触发 + 数码管计数",
    description: "INT0 (P3.2) 下降沿中断：每按一次 K1 按键，LED 切换 + 4 位数码管计数器 +1（Timer1 扫描）",
    recommendedBoard: "classic-stc89c52",
    hexText: int0ButtonHex,
    sourceFile: "int0_button.c",
    sourceCode: int0ButtonSrc,
    cdbText: int0ButtonCdb,
  },
];
