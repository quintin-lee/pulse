# Pulse 示例代码

本目录包含 Pulse 的示例固件、生成脚本和多架构示例工程。

## `examples/firmware/marquee_uart.hex` — 可直接加载的示例固件

无需 sdcc 的手工汇编固件（生成脚本 `examples/firmware/gen_marquee_uart.py`），用于快速体验 Web / 桌面端：

1. Timer1 Mode2、TH1=0xFD（11.0592MHz 下 9600bps），用 `MOVC A,@A+DPTR` 查表从串口发送 `Hello, Pulse!\r\n`。
2. P1 流水灯（`RL A`，低电平点亮），每步约 100k 机器周期（≈108ms）。
3. `JNB P3.2` 读引脚：按住 P3.2（外部拉低）时流水灯暂停。

使用：在 Web / 桌面端点 **打开固件** 选择该文件 → **运行**；在 CPU 面板点击 P3 的第 2 位模拟按键。
核心库测试 `test_example_marquee_uart_firmware` 对其做端到端校验。修改汇编后重新生成：

```bash
python3 examples/firmware/gen_marquee_uart.py
```

## Web / 桌面端内置示例固件 (`apps/web/src/examples/`)

Web 与桌面应用工具栏的“选择示例固件 (28)”分组下拉菜单内置了 **28 个**可直接体验的示例：

### 8051 C 语言示例（19 个，含 `.ihx` 与 `.cdb` 源码调试映射）

选中后自动载入固件、推荐板卡、C 源码全文与 Watch 全局变量表，可直接在右侧“源码”标签页中单步调试、编辑重编译与设断点：

- **基础入门**：`blink_led.c`（P1 流水灯）、`seven_seg_counter.c`（4 位数码管计数器）、`lcd1602_hello.c`（LCD1602 文字 + 动态计数）
- **外设交互**：`int0_button.c`（INT0 按键触发 + 数码管计数）、`dip_switch_logic.c`（拨码开关控制与进制显示）、`uart_echo_keypad.c`（UART 回显 + 键盘扫描）、`buzzer_melody.c`（蜂鸣器音乐盒《小星星》）、`lcd1602_marquee_cgram.c`（LCD1602 自定义字符 + 滚屏）
- **进阶硬件**：`timer2_uart_idle.c`（Timer 2 串口 9600bps + PCON 空闲唤醒）、`stc12_1t_pwm_wdt.c`（STC12 1T 呼吸灯 PWM + 看门狗复位保护，推荐板卡 `stc12-1t-lab`）、`ucos8051.c`（uCos/8051 微型 RTOS：Timer0 100ms 系统节拍 + 静态任务表轮转调度 + 字符邮箱 + 空闲 PCON.IDL 休眠）
- **显示与电机**：`led_matrix_scroll.c`（8×8 点阵动态扫描滚动字幕 + 心跳动画，推荐板卡 `display-lab`）、`hc595_marquee.c`（74HC595 三线扩展 8 路流水灯，推荐板卡 `display-lab`）、`stepper_control.c`（28BYJ-48 + ULN2003 步进电机 8 拍正反转与调速，推荐板卡 `motor-lab`）、`rgb_motor_pwm.c`（软件 32 级 PWM 驱动 RGB 色环渐变 + 直流电机调速，推荐板卡 `motor-lab`）、`encoder_counter.c`（EC11 旋转编码器 INT0 正交计数与按压清零，推荐板卡 `motor-lab`）
- **总线传感器**：`ds18b20_thermometer.c`（DS18B20 1-Wire 单总线温度计与 ROM/Scratchpad CRC8 校验，推荐板卡 `sensor-lab`）、`at24c02_boot_counter.c`（AT24C02 I2C EEPROM 开机计数持久化与页写校验，推荐板卡 `sensor-lab`）、`ds1302_clock.c`（DS1302 三线实时时钟突发读、RAM 计数与 12/24 小时制切换，推荐板卡 `sensor-lab`）

### STM32 / ESP32-C3 32 位可执行示例（9 个，纯 Rust 浏览器直跑）

由 `python3 examples/firmware/gen_multi_arch_examples.py` 生成单一真源 `.bin`（Web/桌面端通过 Vite `?uint8array` 插件直接导入 `examples/firmware/*.bin`，5 个彩屏/触控 `.c` 源码直接复用 `examples/firmware/*.c`，其余配套 C 参考源码位于 `apps/web/src/examples/src/`），不依赖外部交叉编译器即可直接运行，并有集成测试 `crates/pulse-sim/tests/example_firmwares.rs` 与 `crates/pulse-sim/src/machine.rs` 端到端校验：

| 示例 | 目标架构 | 推荐板卡 | 展示能力 |
|------|---------|---------|---------|
| `stm32f030-blink-uart` | ARMv6-M (Cortex-M0) | `stm32f030-lab` | `USART1` 打印欢迎语 + `PA0..PA7` 循环流水灯 |
| `stm32f103-bluepill-oled-pwm` | ARMv7-M (Cortex-M3) | `stm32f103-oled-lab` | `USART1` + `I2C1` SSD1306 显示 `STM32` + `TIM2` PWM 呼吸灯 + `PA` LED |
| `stm32f407-explorer-demo` | ARMv7E-M (Cortex-M4F) | `stm32f407zet6-oled-lab` | `CPUID`/FPv4-SP FPU/64KB CCM RAM 自检 + `USART1` + `I2C1` SSD1306 显示 `F407 M4` + `ADC1_IN0` (`SWSTART` bit 30) 调节 `TIM2` PWM + `GPIOF` 低电平流水灯 |
| `stm32f0-st7735-gradient` | ARMv6-M (Cortex-M0) | `stm32f0-st7735-tft` | `SPI1` 驱动 128×160 `ST7735` 彩色 TFT LCD 绘制 2D RGB565 渐变 |
| `stm32f1-st7789-bars` | ARMv7-M (Cortex-M3) | `stm32f1-st7789-tft` | `SPI1` 驱动 240×240 `ST7789` 彩色 TFT LCD 绘制红/橙/黄/绿/青/蓝/紫/白八色彩条 |
| `stm32f1-st7789-touch-paint` | ARMv7-M (Cortex-M3) | `stm32f1-st7789-tft` | `SPI1` 驱动 240×240 `ST7789` 彩屏 + `I2C1` `CST816S` 电容触控画板 |
| `stm32f407-ili9341-fsmc` | ARMv7E-M (Cortex-M4F) | `stm32f407-ili9341-fsmc` | `FSMC` Bank1 NE4 16-bit 8080 并口（`0x6C000000`/`0x6C000080`）驱动 240×320 `ILI9341` 彩屏 |
| `esp32c3-oled-rgb-adc` | RISC-V RV32IMC | `esp32-c3-supermini` | `UART0` & `USB-JTAG` 输出 + `I2C0` SSD1306 + `ADC0` 滑块实时调节 `LEDC` RGB 亮度 |
| `esp32c3-gc9a01-dial` | RISC-V RV32IMC | `esp32c3-gc9a01-dial` | `GPSPI2` 驱动 240×240 `GC9A01` 圆形彩屏绘制同心圆环表盘（2D/3D 圆形裁切） |

## 多架构内核与桌面 QEMU Wi-Fi 示例

- **`examples/stm32f407/`**（详见 [README.md](../examples/stm32f407/README.md)）：独立可编译的 `arm-none-eabi-gcc` STM32F407ZET6 裸机工程（含 `stm32f407zet6.ld`、`main.c`、`Makefile`、`README.md`），演示 `.ccmram` 段、`CPUID`、FPv4-SP FPU、`USART1`、`I2C1` SSD1306、`ADC1 -> TIM2` PWM 与 `GPIOF` 低电平流水灯。
- **`tests/firmware/stm32/`**（详见 [README.md](../tests/firmware/stm32/README.md)）：5 个覆盖 STM32F030 / F103 / F407 的裸机 C 验证固件（支持 `arm-none-eabi-gcc` 或自动回退 `clang + ld.lld + llvm-objcopy`），通过预置 `bin/*.bin` 由 `cargo test -p pulse-arm-cm --test firmware_e2e` 零工具链端到端回归：
  - `f030_gpio_tim_irq.c`（Cortex-M0 GPIO + TIM2 IRQ15）
  - `f103_uart_spi_i2c.c`（Cortex-M3 USART1/SPI1/I2C1，同时覆盖即时与周期级时序模式）
  - `f407_fpu_ccm_dma.c`（Cortex-M4F FPv4-SP + CCM RAM + 3 跳 DMA1 P2P DAG）
  - `f407_adc_pwm_exti.c`（TIM3 PWM PA6 真实电平翻转 + ADC1 + TIM15 RCR/BDTR IRQ76）
  - `f407_eth_sdio_usbpd.c`（ETH MDIO PHY + SDIO 块读写 + USB-PD IRQ82/TX FIFO）
  - `hal/hal_gpio_toggle.c`（真实厂商 **STM32Cube HAL v1.8.1** 固件：`HAL_Init` + `SystemClock_Config` HSE→PLL 168MHz + `HAL_GPIO_Init` + `HAL_GPIO_WritePin` PF9/PF10 翻转；详见 `hal/README.md`，验证真实 SDK 启动路径能在 Pulse 上无 Fault 跑通）
- **`crates/pulse-sim/examples/multi_arch_demo.rs`**：无头运行 STM32F030 / STM32F103 / STM32F407 / ESP32-C3 示例固件并解析 Wire v2 帧，运行方式：
  ```bash
  cargo run -p pulse-sim --example multi_arch_demo
  ```
- **`examples/esp32/wifi_http_demo/`**（详见 [README.md](../examples/esp32/wifi_http_demo/README.md) 与 [pulse_wifi_shim/README.md](../examples/esp32/pulse_wifi_shim/README.md)）：完整 ESP-IDF 虚拟 Wi-Fi HTTP Server 示例项目（集成 `examples/esp32/pulse_wifi_shim` + `OpenETH` + `hostfwd 127.0.0.1:8080 -> 80`），配合预设板卡 **`esp32-devkitc`** 或 **`esp32-s3-iot`** 在桌面端运行。

## 少儿编程积木模板与互动闯关课

图形化积木面板内置 21 套模板（含 4 套少儿编程专属模板），并在工具栏 **「闯关课 (X/8)」** 中提供 8 节可自动判题的互动课程（详见 [classroom.md](./classroom.md)）：

- **`kids-twinkle-piano`**：小星星钢琴曲（`buzzer_note` 演奏音符 + Web Audio 试听）
- **`kids-matrix-face`**：点阵笑脸与爱心动画（`led_matrix_bitmap` 8×8 可视化画板）
- **`kids-dice-game`**：电子摇骰子（`wait_until` 等待按键 + `random_range` 随机数 1~6）
- **`kids-smart-gate`**：智能红绿灯道闸（`env_sensor_read` 光线判断 + `traffic_light_set` + `servo_set_angle`）

## 编写新示例

新增示例时，请将其放在 `examples/` 目录下，并：

1. 使用 `pulse_sim::{Mcu, RunStatus, ...}` 导入核心类型
2. 优先使用 `run_cycles(budget)` 进行帧批处理执行
3. 参照 `crates/pulse-sim/examples/multi_arch_demo.rs` 输出关键状态便于调试
4. 如涉及反汇编器、`DebugMap` 或 `.cdb`，请同步更新 `docs/debug.md`
