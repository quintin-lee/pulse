# Pulse51 示例代码

本目录包含 Pulse51 的示例代码，用于演示核心库的基本用法和调试能力。

## `examples/test_debug.rs` — 调试版测试

展示如何直接操作 `Mcu` 结构体、手动写入 ROM 机器码、使用 `run_cycles` 执行指令，并观察定时器中断与端口输出。

### 示例程序

主程序（从 `0x0000` 开始）：

| 地址 | 机器码 | 汇编 | 说明 |
|------|--------|------|------|
| 0x0000 | `75 89 01` | `MOV TMOD, #01H` | 定时器 0 工作在 Mode 1（16 位） |
| 0x0003 | `75 8C FF` | `MOV TH0, #0FFH` | 定时器 0 高 8 位预置值 |
| 0x0006 | `75 8A FA` | `MOV TL0, #0FAH` | 定时器 0 低 8 位预置值 |
| 0x0009 | `75 A8 02` | `MOV IE, #02H` | 允许定时器 0 中断 (ET0) |
| 0x000C | `75 88 10` | `MOV TCON, #10H` | 启动定时器 0 (TR0=1) |
| 0x000F | `80 FE` | `SJMP -2` | 原地死循环 `while(1)` |

中断服务程序（ISR，向量地址 `0x000B`）：

| 地址 | 机器码 | 汇编 | 说明 |
|------|--------|------|------|
| 0x000B | `75 90 AA` | `MOV P1, #0AAH` | 向 P1 输出 0xAA |
| 0x000E | `32` | `RETI` | 从中断返回 |

### 运行方式

```bash
cargo run --example test_debug
```

### 预期输出

程序会打印每一步的 PC、累计周期、下一个事件周期、P1 锁存器值、TCON 状态等，展示定时器溢出触发中断、CPU 跳转到 ISR 执行 `MOV P1, #0AAH` 并通过 `RETI` 返回主循环的完整过程。

### 关键观察点

1. `next_event_cycle` 的变化 — 定时器溢出后重新计算下一次唤醒点
2. `irq_active_mask` — 中断响应时被置位，`RETI` 后被清除
3. `P1.latch` 在 ISR 中变为 `0xAA`，验证中断服务程序正确执行

## `examples/firmware/marquee_uart.hex` — 可直接加载的示例固件

无需 sdcc 的手工汇编固件（生成脚本 `examples/firmware/gen_marquee_uart.py`），用于快速体验 Web / 桌面端：

1. Timer1 Mode2、TH1=0xFD（11.0592MHz 下 9600bps），用 `MOVC A,@A+DPTR` 查表从串口发送 `Hello, Pulse51!\r\n`。
2. P1 流水灯（`RL A`，低电平点亮），每步约 100k 机器周期（≈108ms）。
3. `JNB P3.2` 读引脚：按住 P3.2（外部拉低）时流水灯暂停。

使用：在 Web / 桌面端点 **打开固件** 选择该文件 → **运行**；在 CPU 面板点击 P3 的第 2 位模拟按键。
核心库测试 `test_example_marquee_uart_firmware` 对其做端到端校验。修改汇编后重新生成：

```bash
python3 examples/firmware/gen_marquee_uart.py
```

## Web / 桌面端内置示例固件 (`apps/web/src/examples/`)

Web 与桌面应用工具栏的“选择示例固件 (23)”分组下拉菜单内置了 **23 个**可直接体验的示例：

### 8051 C 语言示例（19 个，含 `.ihx` 与 `.cdb` 源码调试映射）

选中后自动载入固件、推荐板卡、C 源码全文与 Watch 全局变量表，可直接在右侧“源码”标签页中单步调试、编辑重编译与设断点：

- **基础入门**：`blink_led.c`（P1 流水灯）、`seven_seg_counter.c`（4 位数码管计数器）、`lcd1602_hello.c`（LCD1602 文字 + 动态计数）
- **外设交互**：`int0_button.c`（INT0 按键触发 + 数码管计数）、`dip_switch_logic.c`（拨码开关控制与进制显示）、`uart_echo_keypad.c`（UART 回显 + 键盘扫描）、`buzzer_melody.c`（蜂鸣器音乐盒《小星星》）、`lcd1602_marquee_cgram.c`（LCD1602 自定义字符 + 滚屏）
- **进阶硬件**：`timer2_uart_idle.c`（Timer 2 串口 9600bps + PCON 空闲唤醒）、`stc12_1t_pwm_wdt.c`（STC12 1T 呼吸灯 PWM + 看门狗复位保护，推荐板卡 `stc12-1t-lab`）、`ucos8051.c`（uCos/8051 微型 RTOS：Timer0 100ms 系统节拍 + 静态任务表轮转调度 + 字符邮箱 + 空闲 PCON.IDL 休眠）
- **显示与电机**：`led_matrix_scroll.c`（8×8 点阵动态扫描滚动字幕 + 心跳动画，推荐板卡 `display-lab`）、`hc595_marquee.c`（74HC595 三线扩展 8 路流水灯，推荐板卡 `display-lab`）、`stepper_control.c`（28BYJ-48 + ULN2003 步进电机 8 拍正反转与调速，推荐板卡 `motor-lab`）、`rgb_motor_pwm.c`（软件 32 级 PWM 驱动 RGB 色环渐变 + 直流电机调速，推荐板卡 `motor-lab`）、`encoder_counter.c`（EC11 旋转编码器 INT0 正交计数与按压清零，推荐板卡 `motor-lab`）
- **总线传感器**：`ds18b20_thermometer.c`（DS18B20 1-Wire 单总线温度计与 ROM/Scratchpad CRC8 校验，推荐板卡 `sensor-lab`）、`at24c02_boot_counter.c`（AT24C02 I2C EEPROM 开机计数持久化与页写校验，推荐板卡 `sensor-lab`）、`ds1302_clock.c`（DS1302 三线实时时钟突发读、RAM 计数与 12/24 小时制切换，推荐板卡 `sensor-lab`）

### STM32 / ESP32-C3 32 位可执行示例（4 个，纯 Rust 浏览器直跑）

由 `python3 examples/firmware/gen_multi_arch_examples.py` 生成 `.bin` 与 `.bin.hex`（配套 C 参考源码位于 `apps/web/src/examples/src/`），不依赖外部交叉编译器即可直接运行，并有集成测试 `crates/pulse51-core/tests/example_firmwares.rs` 端到端校验：

| 示例 | 目标架构 | 推荐板卡 | 展示能力 |
|------|---------|---------|---------|
| `stm32f030-blink-uart` | ARMv6-M (Cortex-M0) | `stm32f030-lab` | `USART1` 打印欢迎语 + `PA0..PA7` 循环流水灯 |
| `stm32f103-bluepill-oled-pwm` | ARMv7-M (Cortex-M3) | `stm32f103-oled-lab` | `USART1` + `I2C1` SSD1306 显示 `STM32` + `TIM2` PWM 呼吸灯 + `PA` LED |
| `stm32f407-explorer-demo` | ARMv7E-M (Cortex-M4F) | `stm32f407zet6-oled-lab` | `CPUID`/FPv4-SP FPU/64KB CCM RAM 自检 + `USART1` + `I2C1` SSD1306 显示 `F407 M4` + `ADC1_IN0` (`SWSTART` bit 30) 调节 `TIM2` PWM + `GPIOF` 低电平流水灯 |
| `esp32c3-oled-rgb-adc` | RISC-V RV32IMC | `esp32-c3-supermini` | `UART0` & `USB-JTAG` 输出 + `I2C0` SSD1306 + `ADC0` 滑块实时调节 `LEDC` RGB 亮度 |

## 多架构内核与桌面 QEMU Wi-Fi 示例

- **`examples/stm32f407/`**（详见 [README.md](../examples/stm32f407/README.md)）：独立可编译的 `arm-none-eabi-gcc` STM32F407ZET6 裸机工程（含 `stm32f407zet6.ld`、`main.c`、`Makefile`、`README.md`），演示 `.ccmram` 段、`CPUID`、FPv4-SP FPU、`USART1`、`I2C1` SSD1306、`ADC1 -> TIM2` PWM 与 `GPIOF` 低电平流水灯。
- **`crates/pulse51-core/examples/multi_arch_demo.rs`**：无头运行 STM32F030 / STM32F103 / STM32F407 / ESP32-C3 示例固件并解析 Wire v2 帧，运行方式：
  ```bash
  cargo run -p pulse51-core --example multi_arch_demo
  ```
- **`examples/esp32/wifi_http_demo/`**（详见 [README.md](../examples/esp32/wifi_http_demo/README.md) 与 [pulse_wifi_shim/README.md](../examples/esp32/pulse_wifi_shim/README.md)）：完整 ESP-IDF 虚拟 Wi-Fi HTTP Server 示例项目（集成 `examples/esp32/pulse_wifi_shim` + `OpenETH` + `hostfwd 127.0.0.1:8080 -> 80`），配合预设板卡 **`esp32-devkitc`** 或 **`esp32-s3-iot`** 在桌面端运行。

## 编写新示例

新增示例时，请将其放在 `examples/` 目录下，并：

1. 使用 `pulse51_core::{Mcu, RunStatus, ...}` 导入核心类型
2. 优先使用 `run_cycles(budget)` 进行帧批处理执行
3. 在 `examples/test_debug.rs` 风格下打印关键状态便于调试
4. 如涉及反汇编器、`DebugMap` 或 `.cdb`，请同步更新 `docs/debug.md`
