// 自动生成：18 个经典示例固件（sdcc -mmcs51 --debug --model-small --out-fmt-ihx 编译产物）
// 重新生成: mkdir -p /tmp/pulse51-examples-build && for f in blink_led seven_seg_counter lcd1602_hello uart_echo_keypad int0_button buzzer_melody dip_switch_logic lcd1602_marquee_cgram timer2_uart_idle stc12_1t_pwm_wdt led_matrix_scroll hc595_marquee stepper_control rgb_motor_pwm encoder_counter ds18b20_thermometer at24c02_boot_counter ds1302_clock; do sdcc -mmcs51 --debug --model-small --out-fmt-ihx -o /tmp/pulse51-examples-build/${f}.ihx apps/web/src/examples/src/${f}.c && cp /tmp/pulse51-examples-build/${f}.ihx /tmp/pulse51-examples-build/${f}.cdb apps/web/src/examples/bin/; done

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

import ledMatrixScrollHex from "./bin/led_matrix_scroll.ihx?raw";
import ledMatrixScrollCdb from "./bin/led_matrix_scroll.cdb?raw";
import ledMatrixScrollSrc from "./src/led_matrix_scroll.c?raw";

import hc595MarqueeHex from "./bin/hc595_marquee.ihx?raw";
import hc595MarqueeCdb from "./bin/hc595_marquee.cdb?raw";
import hc595MarqueeSrc from "./src/hc595_marquee.c?raw";

import stepperControlHex from "./bin/stepper_control.ihx?raw";
import stepperControlCdb from "./bin/stepper_control.cdb?raw";
import stepperControlSrc from "./src/stepper_control.c?raw";

import rgbMotorPwmHex from "./bin/rgb_motor_pwm.ihx?raw";
import rgbMotorPwmCdb from "./bin/rgb_motor_pwm.cdb?raw";
import rgbMotorPwmSrc from "./src/rgb_motor_pwm.c?raw";

import encoderCounterHex from "./bin/encoder_counter.ihx?raw";
import encoderCounterCdb from "./bin/encoder_counter.cdb?raw";
import encoderCounterSrc from "./src/encoder_counter.c?raw";

import ds18b20ThermometerHex from "./bin/ds18b20_thermometer.ihx?raw";
import ds18b20ThermometerCdb from "./bin/ds18b20_thermometer.cdb?raw";
import ds18b20ThermometerSrc from "./src/ds18b20_thermometer.c?raw";

import at24c02BootCounterHex from "./bin/at24c02_boot_counter.ihx?raw";
import at24c02BootCounterCdb from "./bin/at24c02_boot_counter.cdb?raw";
import at24c02BootCounterSrc from "./src/at24c02_boot_counter.c?raw";

import ds1302ClockHex from "./bin/ds1302_clock.ihx?raw";
import ds1302ClockCdb from "./bin/ds1302_clock.cdb?raw";
import ds1302ClockSrc from "./src/ds1302_clock.c?raw";

import stm32f030BlinkBinHex from "./bin/stm32f030_blink_uart.bin.hex?raw";
import stm32f030BlinkSrc from "./src/stm32f030_blink_uart.c?raw";

import stm32f103OledPwmBinHex from "./bin/stm32f103_bluepill_oled_pwm.bin.hex?raw";
import stm32f103OledPwmSrc from "./src/stm32f103_bluepill_oled_pwm.c?raw";

import esp32c3OledRgbAdcBinHex from "./bin/esp32c3_oled_rgb_adc.bin.hex?raw";
import esp32c3OledRgbAdcSrc from "./src/esp32c3_oled_rgb_adc.c?raw";

export type ExampleCategory =
  | "基础入门"
  | "外设交互"
  | "进阶硬件"
  | "显示与电机"
  | "总线传感器"
  | "STM32 (ARM)"
  | "ESP32 (RISC-V)";

export interface ExampleFirmware {
  id: string;
  name: string;
  category: ExampleCategory;
  description: string;
  /** 对应 BOARD_PRESETS 的 key */
  recommendedBoard: string;
  /** 默认 8051 Intel HEX ("ihx")；32 位示例采用原始二进制 ("bin") */
  format?: "ihx" | "bin";
  baseAddr?: number;
  hexText: string;
  binHex?: string;
  sourceFile: string;
  sourceCode: string;
  cdbText: string;
}

export function decodeExampleBinHex(binHex: string): Uint8Array {
  const tokens = binHex.trim().split(/\s+/).filter(Boolean);
  const out = new Uint8Array(tokens.length);
  for (let i = 0; i < tokens.length; i++) {
    out[i] = Number.parseInt(tokens[i], 16) & 0xff;
  }
  return out;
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
  {
    id: "led-matrix-scroll",
    name: "8×8 点阵滚动字幕 + 心跳动画",
    category: "显示与电机",
    description: "Timer0 1ms 逐行动态扫描（行 P2 / 列 P0），滚动显示“8051♥”；K1 切换心跳动画，K2 调速",
    recommendedBoard: "display-lab",
    hexText: ledMatrixScrollHex,
    sourceFile: "led_matrix_scroll.c",
    sourceCode: ledMatrixScrollSrc,
    cdbText: ledMatrixScrollCdb,
  },
  {
    id: "hc595-marquee",
    name: "74HC595 三线扩展流水灯",
    category: "显示与电机",
    description: "SER/SRCLK/RCLK 三根 I/O 驱动 8 路 LED，4 种花样（K1 切换）与 3 档速度（K2），逻辑分析仪可观察移位时序",
    recommendedBoard: "display-lab",
    hexText: hc595MarqueeHex,
    sourceFile: "hc595_marquee.c",
    sourceCode: hc595MarqueeSrc,
    cdbText: hc595MarqueeCdb,
  },
  {
    id: "stepper-control",
    name: "步进电机正反转与调速",
    category: "显示与电机",
    description: "28BYJ-48 + ULN2003 8 拍半步驱动（P1.0..3），K1 正反转、K2 调速、编码器按压启停，数码管显示方向与步距",
    recommendedBoard: "motor-lab",
    hexText: stepperControlHex,
    sourceFile: "stepper_control.c",
    sourceCode: stepperControlSrc,
    cdbText: stepperControlCdb,
  },
  {
    id: "rgb-motor-pwm",
    name: "软件 PWM：RGB 色环 + 直流电机调速",
    category: "显示与电机",
    description: "Timer0 100µs 中断 32 级 PWM，RGB LED 色环渐变，直流电机 5 档调速（K2）与正反转（K1），数码管显示占空比",
    recommendedBoard: "motor-lab",
    hexText: rgbMotorPwmHex,
    sourceFile: "rgb_motor_pwm.c",
    sourceCode: rgbMotorPwmSrc,
    cdbText: rgbMotorPwmCdb,
  },
  {
    id: "encoder-counter",
    name: "旋转编码器计数器",
    category: "显示与电机",
    description: "INT0 捕获 A 相下降沿判断方向，INT1 按压清零，数码管显示计数；在编码器上滚动鼠标滚轮即可旋转",
    recommendedBoard: "motor-lab",
    hexText: encoderCounterHex,
    sourceFile: "encoder_counter.c",
    sourceCode: encoderCounterSrc,
    cdbText: encoderCounterCdb,
  },
  {
    id: "ds18b20-thermometer",
    name: "DS18B20 单总线温度计",
    category: "总线传感器",
    description: "1-Wire 读取 64 位 ROM + CRC8，周期触发 CONVERT T (0x44) 并在 LCD 与串口显示摄氏温度（支持正负温）",
    recommendedBoard: "sensor-lab",
    hexText: ds18b20ThermometerHex,
    sourceFile: "ds18b20_thermometer.c",
    sourceCode: ds18b20ThermometerSrc,
    cdbText: ds18b20ThermometerCdb,
  },
  {
    id: "at24c02-boot-counter",
    name: "AT24C02 I2C EEPROM 开机计数与页写",
    category: "总线传感器",
    description: "软件 I2C 读写 0x00 开机计数器（复位不丢失），按 K1 向 0x10 页写 8 字节并顺序读回校验",
    recommendedBoard: "sensor-lab",
    hexText: at24c02BootCounterHex,
    sourceFile: "at24c02_boot_counter.c",
    sourceCode: at24c02BootCounterSrc,
    cdbText: at24c02BootCounterCdb,
  },
  {
    id: "ds1302-clock",
    name: "DS1302 实时时钟与 12/24 小时制",
    category: "总线传感器",
    description: "三线突发读时钟寄存器并在 LCD/串口输出日期时间，RAM[0] 记录复位次数，按 K1 切换 12/24 小时制",
    recommendedBoard: "sensor-lab",
    hexText: ds1302ClockHex,
    sourceFile: "ds1302_clock.c",
    sourceCode: ds1302ClockSrc,
    cdbText: ds1302ClockCdb,
  },
  {
    id: "stm32f030-blink-uart",
    name: "STM32F030 Cortex-M0 流水灯 + 串口",
    category: "STM32 (ARM)",
    description: "ARMv6-M 启动并配置 GPIOA PA0..PA7 推挽输出与 USART1，输出欢迎语后循环点亮 PA0..PA7 LED 阵列",
    recommendedBoard: "stm32f030-lab",
    format: "bin",
    baseAddr: 0x0800_0000,
    hexText: "",
    binHex: stm32f030BlinkBinHex,
    sourceFile: "stm32f030_blink_uart.c",
    sourceCode: stm32f030BlinkSrc,
    cdbText: "",
  },
  {
    id: "stm32f103-bluepill-oled-pwm",
    name: "STM32F103 Blue Pill OLED + PWM 呼吸灯",
    category: "STM32 (ARM)",
    description: "ARMv7-M Blue Pill 通过 USART1 输出日志、I2C1 驱动 SSD1306 显示 STM32 横幅，并由 TIM2 PWM 调节 RGB 灯带亮度",
    recommendedBoard: "stm32f103-oled-lab",
    format: "bin",
    baseAddr: 0x0800_0000,
    hexText: "",
    binHex: stm32f103OledPwmBinHex,
    sourceFile: "stm32f103_bluepill_oled_pwm.c",
    sourceCode: stm32f103OledPwmSrc,
    cdbText: "",
  },
  {
    id: "esp32c3-oled-rgb-adc",
    name: "ESP32-C3 RV32IMC OLED + ADC 调光",
    category: "ESP32 (RISC-V)",
    description: "ESP32-C3 输出 UART0 与 USB-JTAG 日志、在 SSD1306 绘制 ESP32-C3，并实时采样 ADC 电位器经 LEDC PWM 控制 RGB 灯带",
    recommendedBoard: "esp32-c3-supermini",
    format: "bin",
    baseAddr: 0x4200_0000,
    hexText: "",
    binHex: esp32c3OledRgbAdcBinHex,
    sourceFile: "esp32c3_oled_rgb_adc.c",
    sourceCode: esp32c3OledRgbAdcSrc,
    cdbText: "",
  },
];
