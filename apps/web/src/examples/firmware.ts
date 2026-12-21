// 内置 28 个经典示例固件元数据（二进制 / .cdb / 源码改用 Vite 惰性分包按需加载，显著降低首屏主包体积）
// 重新生成 8051 产物: mkdir -p /tmp/pulse-examples-build && for f in blink_led seven_seg_counter lcd1602_hello uart_echo_keypad int0_button buzzer_melody dip_switch_logic lcd1602_marquee_cgram timer2_uart_idle stc12_1t_pwm_wdt led_matrix_scroll hc595_marquee stepper_control rgb_motor_pwm encoder_counter ds18b20_thermometer at24c02_boot_counter ds1302_clock ucos8051; do sdcc -mmcs51 --debug --model-small --out-fmt-ihx -o /tmp/pulse-examples-build/${f}.ihx apps/web/src/examples/src/${f}.c && cp /tmp/pulse-examples-build/${f}.ihx /tmp/pulse-examples-build/${f}.cdb apps/web/src/examples/bin/; done

const RAW_BIN_LOADERS = import.meta.glob<string>("./bin/*.{ihx,cdb}", {
  query: "?raw",
  import: "default",
});

const UINT8_BIN_LOADERS = import.meta.glob<Uint8Array>("../../../../examples/firmware/*.bin", {
  query: "?uint8array",
  import: "default",
});

const RAW_SRC_LOADERS = import.meta.glob<string>("./src/*.c", {
  query: "?raw",
  import: "default",
});

const SHARED_SRC_LOADERS = import.meta.glob<string>("../../../../examples/firmware/*.c", {
  query: "?raw",
  import: "default",
});

export type ExampleCategory =
  | "基础入门"
  | "外设交互"
  | "进阶硬件"
  | "显示与电机"
  | "总线传感器"
  | "STM32 (ARM)"
  | "ESP32 (RISC-V)";

export interface ExampleFirmwareMeta {
  id: string;
  name: string;
  category: ExampleCategory;
  description: string;
  /** 对应 BOARD_PRESETS 的 key */
  recommendedBoard: string;
  /** 默认 8051 Intel HEX ("ihx")；32 位示例采用原始二进制 ("bin") */
  format?: "ihx" | "bin";
  baseAddr?: number;
  sourceFile: string;
}

export interface ExampleFirmwarePayload {
  hexText: string;
  binData?: Uint8Array;
  sourceCode: string;
  cdbText: string;
}

const payloadCache = new Map<string, ExampleFirmwarePayload>();

export async function loadExamplePayload(ex: ExampleFirmwareMeta): Promise<ExampleFirmwarePayload> {
  const cached = payloadCache.get(ex.id);
  if (cached) return cached;

  const assetBase = ex.sourceFile.replace(/\.c$/i, "");
  const srcLoader =
    RAW_SRC_LOADERS[`./src/${ex.sourceFile}`] ??
    SHARED_SRC_LOADERS[`../../../../examples/firmware/${ex.sourceFile}`];
  if (!srcLoader) {
    throw new Error(`找不到示例源码资源: ./src/${ex.sourceFile}`);
  }

  let payload: ExampleFirmwarePayload;
  if (ex.format === "bin") {
    const binLoader = UINT8_BIN_LOADERS[`../../../../examples/firmware/${assetBase}.bin`];
    if (!binLoader) {
      throw new Error(`找不到示例二进制资源: examples/firmware/${assetBase}.bin`);
    }
    const [binData, sourceCode] = await Promise.all([binLoader(), srcLoader()]);
    payload = { hexText: "", binData, sourceCode, cdbText: "" };
  } else {
    const ihxLoader = RAW_BIN_LOADERS[`./bin/${assetBase}.ihx`];
    const cdbLoader = RAW_BIN_LOADERS[`./bin/${assetBase}.cdb`];
    if (!ihxLoader) {
      throw new Error(`找不到示例 HEX 资源: ./bin/${assetBase}.ihx`);
    }
    const [hexText, sourceCode, cdbText] = await Promise.all([
      ihxLoader(),
      srcLoader(),
      cdbLoader ? cdbLoader() : Promise.resolve(""),
    ]);
    payload = { hexText, sourceCode, cdbText };
  }

  payloadCache.set(ex.id, payload);
  return payload;
}

export const EXAMPLE_FIRMWARE: ExampleFirmwareMeta[] = [
  {
    id: "blink-led",
    name: "P1 流水灯",
    category: "基础入门",
    description: "P1 端口 8 位 LED 依次点亮，P3.4/P3.5 输出相位信号供逻辑分析仪观察",
    recommendedBoard: "classic-stc89c52",
    sourceFile: "blink_led.c",
  },
  {
    id: "seven-seg-counter",
    name: "4 位数码管计数器",
    category: "基础入门",
    description: "Timer0 100ms 中断驱动 0-9999 计数，Timer1 ~1ms 扫描 4 位数码管（P0 段码 + P2.0..3 位选）",
    recommendedBoard: "classic-stc89c52",
    sourceFile: "seven_seg_counter.c",
  },
  {
    id: "lcd1602-hello",
    name: "LCD1602 文字 + 动态计数",
    category: "基础入门",
    description: "HD44780 8-bit 初始化，第一行显示 Hello 文字，第二行循环显示 0000-9999 计数（Timer0 100ms 刷新）",
    recommendedBoard: "classic-stc89c52",
    sourceFile: "lcd1602_hello.c",
  },
  {
    id: "int0-button",
    name: "INT0 按键触发 + 数码管计数",
    category: "外设交互",
    description: "INT0 (P3.2) 下降沿中断：每按一次 K1 按键，LED 切换 + 4 位数码管计数器 +1（Timer1 扫描）",
    recommendedBoard: "classic-stc89c52",
    sourceFile: "int0_button.c",
  },
  {
    id: "dip-switch-logic",
    name: "拨码开关控制与进制显示",
    category: "外设交互",
    description: "读取 P1.4..7 拨码开关，实时镜像到低 4 位 LED 并同步刷新数码管与 LCD 二进制/十进制/十六进制",
    recommendedBoard: "classic-stc89c52",
    sourceFile: "dip_switch_logic.c",
  },
  {
    id: "uart-echo-keypad",
    name: "UART 回显 + 键盘扫描",
    category: "外设交互",
    description: "UART Mode 1 9600bps 串口回显 + P3 4x4 矩阵键盘扫描，按键值通过串口发送，终端可见",
    recommendedBoard: "classic-stc89c52",
    sourceFile: "uart_echo_keypad.c",
  },
  {
    id: "buzzer-melody",
    name: "蜂鸣器音乐盒《小星星》",
    category: "外设交互",
    description: "Timer0 合成音频方波驱动 P1.0 蜂鸣器（点击蜂鸣器取消静音可聆听），Timer1 控节拍并同步 LED/LCD 音符显示",
    recommendedBoard: "classic-stc89c52",
    sourceFile: "buzzer_melody.c",
  },
  {
    id: "lcd1602-marquee-cgram",
    name: "LCD1602 自定义字符 + 滚屏",
    category: "外设交互",
    description: "写入 4 个 5x8 CGRAM 自定义图标（心形/音符/铃铛/笑脸），开启闪烁光标并定时执行 0x18 整屏滚动",
    recommendedBoard: "classic-stc89c52",
    sourceFile: "lcd1602_marquee_cgram.c",
  },
  {
    id: "timer2-uart-idle",
    name: "Timer 2 串口 + PCON 空闲唤醒",
    category: "进阶硬件",
    description: "8052 Timer 2 波特率发生器 (9600bps) + PCON.IDL 省电休眠，由 500ms 定时与串口 RX 中断自动唤醒",
    recommendedBoard: "classic-stc89c52",
    sourceFile: "timer2_uart_idle.c",
  },
  {
    id: "stc12-1t-pwm-wdt",
    name: "STC12 1T 呼吸灯 PWM + 看门狗",
    category: "进阶硬件",
    description: "AUXR.T0x12 1T 高速 4 路呼吸灯 PWM (24MHz) + WDT_CONTR 看门狗容错（按住 K1 可触发看门狗超时重启）",
    recommendedBoard: "stc12-1t-lab",
    sourceFile: "stc12_1t_pwm_wdt.c",
  },
  {
    id: "led-matrix-scroll",
    name: "8×8 点阵滚动字幕 + 心跳动画",
    category: "显示与电机",
    description: "Timer0 1ms 逐行动态扫描（行 P2 / 列 P0），滚动显示“8051♥”；K1 切换心跳动画，K2 调速",
    recommendedBoard: "display-lab",
    sourceFile: "led_matrix_scroll.c",
  },
  {
    id: "hc595-marquee",
    name: "74HC595 三线扩展流水灯",
    category: "显示与电机",
    description: "SER/SRCLK/RCLK 三根 I/O 驱动 8 路 LED，4 种花样（K1 切换）与 3 档速度（K2），逻辑分析仪可观察移位时序",
    recommendedBoard: "display-lab",
    sourceFile: "hc595_marquee.c",
  },
  {
    id: "stepper-control",
    name: "步进电机正反转与调速",
    category: "显示与电机",
    description: "28BYJ-48 + ULN2003 8 拍半步驱动（P1.0..3），K1 正反转、K2 调速、编码器按压启停，数码管显示方向与步距",
    recommendedBoard: "motor-lab",
    sourceFile: "stepper_control.c",
  },
  {
    id: "rgb-motor-pwm",
    name: "软件 PWM：RGB 色环 + 直流电机调速",
    category: "显示与电机",
    description: "Timer0 100µs 中断 32 级 PWM，RGB LED 色环渐变，直流电机 5 档调速（K2）与正反转（K1），数码管显示占空比",
    recommendedBoard: "motor-lab",
    sourceFile: "rgb_motor_pwm.c",
  },
  {
    id: "encoder-counter",
    name: "旋转编码器计数器",
    category: "显示与电机",
    description: "INT0 捕获 A 相下降沿判断方向，INT1 按压清零，数码管显示计数；在编码器上滚动鼠标滚轮即可旋转",
    recommendedBoard: "motor-lab",
    sourceFile: "encoder_counter.c",
  },
  {
    id: "ds18b20-thermometer",
    name: "DS18B20 单总线温度计",
    category: "总线传感器",
    description: "1-Wire 读取 64 位 ROM + CRC8，周期触发 CONVERT T (0x44) 并在 LCD 与串口显示摄氏温度（支持正负温）",
    recommendedBoard: "sensor-lab",
    sourceFile: "ds18b20_thermometer.c",
  },
  {
    id: "at24c02-boot-counter",
    name: "AT24C02 I2C EEPROM 开机计数与页写",
    category: "总线传感器",
    description: "软件 I2C 读写 0x00 开机计数器（复位不丢失），按 K1 向 0x10 页写 8 字节并顺序读回校验",
    recommendedBoard: "sensor-lab",
    sourceFile: "at24c02_boot_counter.c",
  },
  {
    id: "ds1302-clock",
    name: "DS1302 实时时钟与 12/24 小时制",
    category: "总线传感器",
    description: "三线突发读时钟寄存器并在 LCD/串口输出日期时间，RAM[0] 记录复位次数，按 K1 切换 12/24 小时制",
    recommendedBoard: "sensor-lab",
    sourceFile: "ds1302_clock.c",
  },
  {
    id: "ucos8051-os",
    name: "uCos/8051 微型操作系统",
    category: "进阶硬件",
    description: "8051 微型 RTOS：Timer0 100ms 系统节拍 + 静态任务表轮转调度 + 字符邮箱 + 空闲 PCON.IDL 休眠；P1 流水灯、LCD 显示内核 tick、键盘按键经邮箱输出串口",
    recommendedBoard: "classic-stc89c52",
    sourceFile: "ucos8051.c",
  },
  {
    id: "stm32f030-blink-uart",
    name: "STM32F030 Cortex-M0 流水灯 + 串口",
    category: "STM32 (ARM)",
    description: "ARMv6-M 启动并配置 GPIOA PA0..PA7 推挽输出与 USART1，输出欢迎语后循环点亮 PA0..PA7 LED 阵列",
    recommendedBoard: "stm32f030-lab",
    format: "bin",
    baseAddr: 0x0800_0000,
    sourceFile: "stm32f030_blink_uart.c",
  },
  {
    id: "stm32f103-bluepill-oled-pwm",
    name: "STM32F103 Blue Pill OLED + PWM 呼吸灯",
    category: "STM32 (ARM)",
    description: "ARMv7-M Blue Pill 通过 USART1 输出日志、I2C1 驱动 SSD1306 显示 STM32 横幅，并由 TIM2 PWM 调节 RGB 灯带亮度",
    recommendedBoard: "stm32f103-oled-lab",
    format: "bin",
    baseAddr: 0x0800_0000,
    sourceFile: "stm32f103_bluepill_oled_pwm.c",
  },
  {
    id: "stm32f407-explorer-demo",
    name: "STM32F407ZET6 Explorer 自检 + OLED + ADC 调光",
    category: "STM32 (ARM)",
    description: "Cortex-M4 执行 CPUID/CCM RAM 自检、USART1 输出日志、I2C1 SSD1306 绘制 F407 M4、ADC1 滑块调节 TIM2 PWM 与 GPIOF 低电平流水灯",
    recommendedBoard: "stm32f407zet6-oled-lab",
    format: "bin",
    baseAddr: 0x0800_0000,
    sourceFile: "stm32f407_explorer_demo.c",
  },
  {
    id: "stm32f0-st7735-gradient",
    name: "STM32F030 ST7735 迷你彩屏渐变",
    category: "STM32 (ARM)",
    description: "STM32F030 通过 SPI1 驱动 128×160 ST7735 彩色 TFT LCD，绘制 2D RGB565 彩色渐变画面",
    recommendedBoard: "stm32f0-st7735-tft",
    format: "bin",
    baseAddr: 0x0800_0000,
    sourceFile: "stm32f0_st7735_gradient.c",
  },
  {
    id: "stm32f1-st7789-bars",
    name: "STM32F103 ST7789 240×240 八色彩条",
    category: "STM32 (ARM)",
    description: "STM32F103C8T6 通过 SPI1 驱动 240×240 ST7789 彩色 TFT LCD，全屏绘制红/橙/黄/绿/青/蓝/紫/白八色竖条",
    recommendedBoard: "stm32f1-st7789-tft",
    format: "bin",
    baseAddr: 0x0800_0000,
    sourceFile: "stm32_st7789_bars.c",
  },
  {
    id: "stm32f407-ili9341-fsmc",
    name: "STM32F407 ILI9341 FSMC 8080 彩屏",
    category: "STM32 (ARM)",
    description: "STM32F407ZET6 通过 FSMC Bank1 NE4 16-bit 8080 并口（0x6C000000/0x6C000080）高速驱动 240×320 ILI9341 绘制色块仪表界面",
    recommendedBoard: "stm32f407-ili9341-fsmc",
    format: "bin",
    baseAddr: 0x0800_0000,
    sourceFile: "stm32f407_ili9341_fsmc.c",
  },
  {
    id: "esp32c3-oled-rgb-adc",
    name: "ESP32-C3 RV32IMC OLED + ADC 调光",
    category: "ESP32 (RISC-V)",
    description: "ESP32-C3 输出 UART0 与 USB-JTAG 日志、在 SSD1306 绘制 ESP32-C3，并实时采样 ADC 电位器经 LEDC PWM 控制 RGB 灯带",
    recommendedBoard: "esp32-c3-supermini",
    format: "bin",
    baseAddr: 0x4200_0000,
    sourceFile: "esp32c3_oled_rgb_adc.c",
  },
  {
    id: "stm32f1-st7789-touch-paint",
    name: "STM32F103 ST7789 触控画板",
    category: "STM32 (ARM)",
    description: "STM32F103 SPI1 驱动 240×240 ST7789 彩屏 + I2C1 读取 CST816S 电容触摸（0x15），支持 2D/3D 直接点击/拖拽绘画与顶部调色板切换",
    recommendedBoard: "stm32f1-st7789-tft",
    format: "bin",
    baseAddr: 0x0800_0000,
    sourceFile: "stm32f1_st7789_touch_paint.c",
  },
  {
    id: "esp32c3-gc9a01-dial",
    name: "ESP32-C3 GC9A01 圆形彩屏表盘",
    category: "ESP32 (RISC-V)",
    description: "ESP32-C3 通过 GPSPI2 驱动 240×240 GC9A01 圆形彩色 TFT 屏幕，绘制同心圆环仪表表盘（支持 2D/3D 圆形裁切）",
    recommendedBoard: "esp32c3-gc9a01-dial",
    format: "bin",
    baseAddr: 0x4200_0000,
    sourceFile: "esp32c3_gc9a01_dial.c",
  },
];
