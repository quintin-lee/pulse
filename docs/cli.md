# Pulse CLI 工具

`pulse-cli` 是 Pulse 的命令行工具集，提供差分测试、多架构无头运行、交互式单步调试 REPL、多架构反汇编与内置型号查询五大子命令（管道下游提前关闭时如 `| head` 会自动识别 `BrokenPipe` 并以退出码 `0` 优雅退出）。

## 1. 安装依赖

差分测试（`diff` 子命令）需要系统安装 SDCC 与 s51（或 ucsim_51）：

```bash
# Arch Linux / Manjaro
sudo pacman -S sdcc ucsim

# 或者安装 s51 单文件模拟器
```

- `sdcc`：用于编译 C 源码为 Intel HEX / IHX 固件（`sdcc -mmcs51 --model-small`）。
- `s51` / `ucsim_51`：开源 8051 仿真器，作为差分测试的参考基准。

## 2. 子命令总览

| 子命令 | 用途 | 需要外部工具 |
|--------|------|--------------|
| `diff` | 与参考模拟器逐指令差分比对（MCS-51，oracle 为 s51/ucsim_51） | sdcc / s51 |
| `diff-qemu` | 与 QEMU 逐指令差分比对（ARM Cortex-M3/M4F，oracle 为 `qemu-system-arm` 的 GDB stub） | qemu-system-arm |
| `bench` | 各架构吞吐基准（cycles/s，零依赖 `std::time::Instant`） | 无 |
| `replay` | 确定性回放：逐帧状态摘要（FNV-1a）与基线比对 | 无 |
| `run` | 无头运行 `.c`/`.ihx`/`.elf`/`.bin`（含 MCS-51 `.bin` 与 ESP `0xE9` 镜像，支持 `--mcu`、`--base-addr`、`--tft`、`--screenshot <out.ppm>`，输出完整 RV32 `t`/`s` 寄存器及 `SpiXfer`/`Fault` 计数） | 仅 `.c` 需 sdcc |
| `debug` | 交互式多架构单步调试 REPL（支持 `si` / `s` / `n` / `fin` / `c` / `b` / `w` / `regs` / `dasm` / `l` / `x` / `bt` / `locals` / `globals` / `uart` / `reset` 及 `--cmd` 脚本模式） | 仅 `.c` 需 sdcc |
| `gdb` | 启动本地 GDB RSP Server（复用 `pulse-gdb`，支持 VS Code `cortex-debug` / PlatformIO / `gdb-multiarch` 附着调试） | 仅 `.c` 需 sdcc |
| `disasm` | 按指定 MCU 型号反汇编 `.ihx`/`.elf`/`.bin` 固件（支持 MCS-51 `.bin`、`--mcu`、`--base-addr`、32 位起始地址） | 无 |
| `mcus` | 列出或查询内置多架构 MCU 型号（支持 `[ID]`、`--arch`、`--engine`、`--json`，与 `McuProfile::to_json()` 同构） | 无 |

## 3. diff — 差分测试

```bash
cargo run -p pulse-cli -- diff <firmware.c | firmware.ihx> [max_steps]
```

| 参数 | 说明 | 默认值 |
|------|------|--------|
| `firmware.c` | SDCC C 源码文件，CLI 会自动调用 `sdcc` 编译为 `.ihx` | `tests/firmware/alu_stress.c` |
| `firmware.ihx` | 已编译的 Intel HEX 固件，直接用于差分 | — |
| `max_steps` | 最多比对的指令步数，超出则停止 | `2000` |

### 示例

```bash
# 对 C 源码做差分测试（自动 sdcc 编译；或直接运行 ./scripts/diff-test.sh tests/firmware/alu_stress.c 5000）
cargo run -p pulse-cli -- diff tests/firmware/alu_stress.c 5000

# 对已编译的 .ihx 做差分测试
cargo run -p pulse-cli -- diff build/firmware.ihx 10000
```

### 输出示例

**通过：**

```
PASS: 1847 条指令寄存器与周期完全一致 (tests/firmware/alu_stress.ihx)
```

**失败（首个分歧点）：**

```
差分失败 @ 第 12 步 | 执行指令 0004: ADD A, #10H
 - 字段   | pulse          | s51 (参考)
 - PC     | 0006             | 0006
 - A / B  | 00 / 00          | 0A / 00
 ...
 - Cycles | 12               | 12
```

## 3.1 diff-qemu — 32 位内核外部参考差分

```bash
cargo run -p pulse-cli -- diff-qemu <firmware.elf> [--mcu ID] [--max-steps N]
                                              [--machine NAME] [--qemu PATH]
```

`diff` 覆盖 8051（oracle: s51/ucsim_51）；`diff-qemu` 把同样思路用于 ARM Cortex-M：
启动宿主的 `qemu-system-arm`，通过 QEMU 的 GDB RSP stub 逐指令单步，并把每条指令后的
`r0..r15`、`NZCV` 与 `T` 标志位与 Pulse 同一步的结果比对。两者运行同一份 ELF，
要求 Flash@`0x0800_0000` / SRAM@`0x2000_0000`（Pulse 的 STM32 profile 与 QEMU 的
`netduino2` / `netduinoplus2` 一致）。

| 选项 | 说明 | 默认值 |
|------|------|--------|
| `firmware.elf` | 已编译的 Cortex-M ELF（含向量表） | — |
| `--mcu ID` | Pulse 型号；`stm32f103c8t6`/`stm32f103zet6` 映射到 `netduino2`，`stm32f407zet6`/`stm32f401ccu6`/`stm32f411ceu6` 映射到 `netduinoplus2` | `stm32f103c8t6` |
| `--max-steps N` | 比对的指令步数（含 `wfi`/`b .` 停机前） | `400` |
| `--machine NAME` | 显式指定 QEMU 机器名（适用于其他 Flash@`0x0800_0000` 机型） | 按型号推导 |
| `--qemu PATH` | 显式指定 `qemu-system-arm` 路径 | `PATH` 中的 `qemu-system-arm` |

### 语料与重建

`tests/firmware/diff/` 下已入库两个最小 ELF 语料（无外设依赖，只覆盖内核指令）：

- `cortexm_alu.elf`（Cortex-M3）：ALU/移位/乘/分支/栈/子程序/半字与字节访存
- `cortexm4f_fpu.elf`（Cortex-M4F）：FPU 单精度加减乘除、整数/浮点转换与 `FPCCR` 读回

源文件为同目录 `.c`，修改后用仓库的 `Makefile` 重建（`arm-none-eabi-gcc` 或 clang+lld）：

```bash
make -C tests/firmware/diff
cargo run -p pulse-cli -- diff-qemu tests/firmware/diff/cortexm_alu.elf --mcu stm32f103c8t6 --max-steps 2000
```

```text
PASS: 2000 条指令寄存器与标志位与 QEMU 完全一致 (qemu-system-arm -M netduino2, mcu=stm32f103c8t6)
```

寄存器不一致时会打印首个分歧步数、PC、每个不一致的寄存器（qemu vs pulse）与 Pulse 对该地址的反汇编：

```text
FAIL: 第 1 步指令后寄存器不一致 (pc=0x080001FE, qemu-system-arm -M netduino2)
  xpsr: qemu=0x41000000 pulse=0x01000000
  pulse disasm @0x080001FE: 080001FE  91 B0   SUB SP, #0x44
```

> 复位后 `xPSR.NZCV` 属于架构未规定值（QEMU 复位置 Z，Pulse 清 0），且 QEMU 会忽略对
> CPSR 的写入；`diff-qemu` 因此先把 Pulse 的初始 `xPSR` 对齐到 QEMU 读出的值再开跑。
> 本命令仅比对内核寄存器/标志位，不比对外设寄存器与内存内容；外设仍由 `pulse-arm-cm`
> 的裸机 C E2E 固件覆盖。

## 4. run — 无头运行

```bash
cargo run -p pulse-cli -- run <fw.c|fw.ihx|fw.elf|fw.bin> [--mcu ID] [--max-cycles N] [--uart-rx "..."] [--base-addr HEX] [--tft TYPE] [--tft-pins SPEC] [--screenshot OUT.ppm] [--plugin PATH[:SPEC]]
```

| 参数 | 说明 | 默认值 |
|------|------|--------|
| `fw.c\|fw.ihx\|fw.elf\|fw.bin` | C 源码（仅 MCS-51 自动调用 `sdcc` 编译）或编译后的 `.ihx`/`.elf`/`.bin` 固件 | 必填 |
| `--mcu ID` | 指定 MCU 型号（如 `stc89c52rc`、`stm32f030`、`stm32f103c8t6`、`stm32f407zet6`、`esp32-c3`，见 `mcus`） | `stc89c52rc` |
| `--max-cycles N` | 最大机器周期数（分批执行，批大小 100 000） | `10000000` |
| `--uart-rx "..."` | 注入 UART 接收字节（字符串逐字节写入 RX 缓冲） | 无 |
| `--base-addr HEX` | `.bin` 原始二进制固件加载基地址（十六进制，可选 `0x` 前缀） | 型号默认 `flash_base` |
| `--tft TYPE` | 挂载虚拟彩色 TFT LCD 控制器（`st7789` / `ili9341` / `st7735` / `gc9a01`） | 无 |
| `--tft-pins SPEC` | 覆盖 SPI TFT 控制引脚映射（`dc=..[,cs=..][,rst=..][,bl=..]`） | 按架构/控制器默认 |
| `--screenshot OUT.ppm` | 结束运行后将 TFT 帧缓冲导出为 PPM 图像 | 无 |
| `--plugin PATH[:SPEC]` | 运行时加载外设插件（可重复传入；`.json` 为声明式清单，其余为原生 C-ABI v1 `.so`/`.dylib`/`.dll` 动态库；`debug` REPL 内亦支持 `plugin list\|load\|clear`） | 无 |
| `--semihosting` | 启用 ARM (`BKPT #0xAB`) / RISC-V (`EBREAK` 魔数序列) Semihosting 捕获与退出码透传 | 关闭 |
| `--rtt` | 自动定位 `_SEGGER_RTT` 并每帧排空 Up Buffer 0 输出 | 关闭 |
| `--max-ms MS` | 按芯片默认主频与时钟分频换算最大仿真时长（毫秒），覆盖 `--max-cycles` | 无 |
| `--expect-uart STR` | 断言 UART TX 包含子串（可重复，未命中返回退出码 `1`） | 无 |
| `--expect-semihost STR` | 断言 Semihosting + RTT 合并输出包含子串（可重复） | 无 |
| `--fail-on-fault` | 发生 HardFault / 非法指令等 Fault 时返回非零退出码 | 关闭 |
| `--exit-on-timeout CODE` | 耗尽周期/时间预算仍未停机时返回指定退出码 | 无 |
| `--expect-screenshot GOLDEN.ppm` | 将当前 TFT 帧缓冲与 P6 PPM 基准图逐像素比对 | 无 |
| `--screenshot-tolerance N` | 截图比对的单通道像素容差 | `0` |
| `--format text\|json\|junit` | 输出格式（`json` / `junit` 适用于 CI 报告汇总） | `text` |
| `--uart-tcp HOST:PORT` | 启动非阻塞 TCP 虚拟串口桥接（可供 `pyserial` / `VOFA+` / `nc` 实时双向通信） | 关闭 |
| `--uart-pty` | 在 Unix 上创建伪终端 PTY 并打印从设备路径（可供 `minicom` / `screen` 连接） | 关闭 |
| `--vcd OUT.vcd` | 将运行期间的 `PinChange` 事件导出为 IEEE 1364 VCD 波形（`GTKWave` / `PulseView`） | 无 |
| `--vcd-pins P1,P2,...` | 仅导出指定引脚（逗号分隔，如 `PA5,PB0` 或 `P1.0,P3.2`） | 全部 |
| `--can-if IFACE` | 将 STM32 CAN1/CAN2 桥接到 Linux SocketCAN 接口（如 `vcan0`） | 关闭 |
| `--can-udp BIND[,PEER]` | 跨平台 UDP 虚拟 CAN 总线（支持多实例互连） | 关闭 |
| `--eth-lan` | 挂载内置零依赖虚拟局域网应答器（ARP / ICMPv4 Ping / DHCP Offer/Ack） | 关闭 |
| `--eth-udp BIND[,PEER]` | 跨平台 UDP 以太网 L2 帧桥接（与 `--eth-lan` 互斥） | 关闭 |
| `--sd-image PATH` | 挂载持久化 SD 卡镜像文件到 SDIO `BlockStorageBackend`（不存在时默认创建 1MB） | 关闭 |
| `--usb-host MODE` | 挂载虚拟 USB 主机（`cdc` / `hid` / `msc`）并自动发起标准枚举 | 关闭 |
| `--camera-bars [WxH]` | 挂载 8 竖条 RGB565 彩条摄像头源到 DCMI（默认 `160x120`） | 关闭 |
| `--camera-ppm PATH` | 载入二进制 P6 PPM 图片作为 DCMI 静态 RGB565 摄像头源 | 关闭 |
| `--camera-sensor MODEL` | 在 I2C1 总线挂载虚拟 SCCB 摄像头从机（`ov2640@0x30` / `ov7670@0x21`） | 关闭 |

### 行为

1. 根据扩展名与魔数自动识别 `.ihx` / `.elf` / `.bin`，加载至目标架构内存空间。
2. 可选注入 UART RX 字节。
3. 分帧执行（每帧 100 000 周期），收集每帧的 UART TX、GPIO 与总线事件。
4. 当 PC 落在紧 `while(1)` 死循环（8051 `80 FE`、ARM Thumb `B .`、RV32 `c.j .` / `j .`）或达到周期上限时停止。
5. 打印 UART TX 数据、最终架构寄存器（8051 SFR / ARM Cortex-M `R0..R15, xPSR` / RV32 `mstatus, mcause, ra, sp, a0..a7`）与端口/GPIO 电平。
   > 注：标记为 `qemu` 引擎的经典 ESP32 / ESP32-S3 型号需在 Tauri 桌面端运行。

### 示例

```bash
# 运行 8051 UART 固件，注入 2 字节 RX，限 50 万周期
cargo run -p pulse-cli -- run /tmp/uart_test.ihx --max-cycles 500000 --uart-rx "hi"

# 运行 STM32F030 示例固件
cargo run -p pulse-cli -- run examples/firmware/stm32f030_blink_uart.bin --mcu stm32f030 --max-cycles 200000

# 运行 STM32F407ZET6 示例固件（同时内置 stm32c031c6t6 / stm32g071rbt6 / stm32l476rgt6 / stm32h743vit6 / stm32wb55rgv6 等型号，可用 `pulse-cli mcus` 查看）
cargo run -p pulse-cli -- run examples/firmware/stm32f407_explorer_demo.bin --mcu stm32f407zet6 --max-cycles 20000

# 运行 ESP32-C3 示例固件
cargo run -p pulse-cli -- run examples/firmware/esp32c3_oled_rgb_adc.bin --mcu esp32-c3 --max-cycles 200000
```

### 输出示例

```
UART TX: (no data)

=== Final State ===
PC=00EE  CY=0 AC=0 OV=0 P=0  A=00  B=80
SP=0B  DPL=6E  DPH=01  DPTR=016E
IE=00  IP=00

=== Port Levels ===
P0=FF  latch=FF  (SFR @ 0x80)
P1=5B  latch=5B  (SFR @ 0x90)
P2=6E  latch=6E  (SFR @ 0xA0)
P3=FF  latch=FF  (SFR @ 0xB0)

Loaded 271 bytes, executed 50000 cycles in 0 ms
```

## 4.1 debug — 交互式单步调试 REPL

```bash
cargo run -p pulse-cli -- debug <fw.c|fw.ihx|fw.elf|fw.bin> [--mcu ID] [--cdb FILE] [--base-addr HEX] [--uart-rx "..."] [--cmd "c1; c2"]
```

| 参数 | 说明 | 默认值 |
|------|------|--------|
| `fw.c\|fw.ihx\|fw.elf\|fw.bin` | 固件文件（MCS-51 `.c` 自动加 `--debug` 编译并加载 `.cdb`；`.ihx`/`.hex` 自动探测同目录 `.cdb`；`.elf` 自动解析 DWARF） | 必填 |
| `--mcu ID` | 指定 MCU 型号 | `stc89c52rc` |
| `--cdb FILE` | 显式指定 SDCC `.cdb` 调试符号文件 | 自动探测 |
| `--base-addr HEX` | `.bin` 原始二进制固件加载基地址 | 型号默认 `flash_base` |
| `--uart-rx TEXT` | 进入调试前预注入 UART RX 字节 | 无 |
| `--cmd "c1; c2"` | 按分号顺序执行批处理调试命令并退出（可多次指定） | 交互式 stdin |

### 常用调试命令

| 命令 | 说明 |
|------|------|
| `si [N]` / `stepi [N]` | 指令级单步（默认 1 步，遇到断点/观察点提前停下；空行自动重复上次步进/继续/查看命令） |
| `s` / `n` / `fin` | 源码级步入 / 步过 / 跳出（需 `.cdb` 或 `.elf` DWARF，缺失时自动回退为指令单步） |
| `c [max_cycles]` | 继续运行至断点、观察点、异常、休眠、紧死循环或周期上限（默认 `10000000`） |
| `b <hex\|file:line\|:line>` | 按地址或源码行设置断点 |
| `d <hex\|all>` / `bl` | 删除单个/全部断点，或列出当前断点 |
| `w <hex> [len] [w\|r\|rw]` / `dw` | 设置或移除硬件数据观察点（8051 / STM32 / ESP32-C3 支持；QEMU 桌面型号不支持） |
| `regs` / `info regs` | 查看多架构 CPU 寄存器与端口/GPIO 电平 |
| `dasm [addr\|count] [n]` | 反汇编并高亮当前 PC (`=>`) 与断点 (`*`) |
| `l [line] [radius]` | 列出当前 PC 附近的 C 源码行 |
| `x [space] <hex> [len]` | 十六进制 + ASCII 转储内存（8051：`iram`/`sfr`/`rom`/`xram`；32 位：`mem`/`flash`/`sram`/`mmio`） |
| `bt` / `locals [frame]` / `globals` | 查看调用栈、栈帧局部变量与全局符号 |
| `uart [rx <text>\|clear]` | 查看累计 UART TX 输出、注入 RX 或清空缓冲 |
| `reset` / `help` / `q` | 复位 MCU、查看帮助或退出 |

### 示例

```bash
# 交互式调试 8051 固件（自动加载同目录 blink_led.cdb 与 ../src/blink_led.c）
cargo run -p pulse-cli -- debug apps/web/src/examples/bin/blink_led.ihx

# 脚本化单步调试 STM32F030 固件
cargo run -p pulse-cli -- debug examples/firmware/stm32f030_blink_uart.bin --mcu stm32f030 --cmd "si 3; regs; c 200000; uart; q"

# 调试 ESP32-C3 固件
cargo run -p pulse-cli -- debug examples/firmware/esp32c3_oled_rgb_adc.bin --mcu esp32-c3 --cmd "si 2; dasm 6; regs; q"
```

## 4.2 gdb — 本地 GDB RSP Server

```bash
cargo run -p pulse-cli -- gdb <fw.c|fw.ihx|fw.elf|fw.bin> [--mcu ID] [--listen HOST:PORT] [--port PORT] [--base-addr HEX] [--plugin PATH[:SPEC]] [--uart-stdout] [--once] [--halt]
```

| 参数 | 说明 | 默认值 |
|------|------|--------|
| `fw.c\|fw.ihx\|fw.elf\|fw.bin` | 固件文件（MCS-51 `.c` 自动调用 `sdcc --debug` 编译） | 必填 |
| `--mcu ID` | 指定 MCU 型号 | `stc89c52rc` |
| `--listen HOST:PORT` | 监听地址（优先级高于前序 `--port`） | `127.0.0.1:3333` |
| `--port PORT` | 监听端口（等价于 `--listen 127.0.0.1:PORT`） | `3333` |
| `--base-addr HEX` | `.bin` 加载基地址 | 型号默认 `flash_base` |
| `--plugin PATH[:SPEC]` | 运行时加载外设插件（可重复传入） | 无 |
| `--uart-stdout` | 将运行期间的 UART TX 字节实时转发到 stdout | 关闭 |
| `--uart-tcp HOST:PORT` | 启动非阻塞 TCP 虚拟串口桥接（与 GDB 会话并行双向通信） | 关闭 |
| `--uart-pty` | 在 Unix 上创建伪终端 PTY 并打印从设备路径 | 关闭 |
| `--once` | 首个 GDB 客户端断开后自动退出进程（适合脚本/CI） | 关闭 |
| `--halt` | 兼容 OpenOCD/PlatformIO 启动参数的占位标志（默认已在入口停住） | — |

支持的 `monitor`（`qRcmd`）扩展命令：
- `monitor reset` / `monitor reset halt`：复位目标 MCU
- `monitor mcu` / `monitor info`：查询芯片型号、架构、PC 与累计周期
- `monitor pin <name> <0|1>`：注入引脚输入电平（如 `P3.2 0`、`PA0 1`、`GPIO9 0`）

## 4.3 bench — 性能基准

```bash
cargo run --release -p pulse-cli -- bench [--json] [--scale N] [--repeat N] [--only <key>]
```

量化各架构的“模拟周期 / 真实秒”（吞吐量与 MIPS 等价）。零外部依赖，只用 `std::time::Instant`，
对 `examples/firmware/` 下的固定固件跑多轮 `run_cycles`。请用 `--release`；debug 模式约慢 5–10×。

| 选项 | 说明 | 默认值 |
|------|------|--------|
| `--json` | 输出 JSON 数组（字段：`target`/`mcu`/`arch`/`cycles`/`wall_ms`/`cycles_per_s`/`kcycles_per_ms`） | 文本表格 |
| `--scale N` | 轮数/预算 ×N（更稳但更慢） | `1` |
| `--repeat N` | 重复 N 轮并取均 | `1` |
| `--only key` | 只跑匹配（MCU ID 或标签子串）的目标 | 全部 |

默认四个目标：8051（`stc89c52rc` + `marquee_uart.hex`）、Cortex-M0（`stm32f030`）、
Cortex-M4F（`stm32f407zet6`）与 RV32IMC（`esp32-c3`）。基准结果**不设硬阈值**（CI 容器抖动
会误报）；CI 仅在 `bench` job 中产出 JSON 工件供人工/趋势对比。

## 4.4 replay — 确定性回放与基线比对

```bash
cargo run -p pulse-cli -- replay <fw.hex|fw.elf|fw.bin> [--mcu ID] [--max-cycles N]
    [--frame-budget N] [--uart-rx TEXT] [--repeat N] [--baseline FILE] [--save FILE]
```

仿真应当是确定性的：同一 `--mcu`、同一固件与同一输入，在相同 `--frame-budget` 切分下
逐帧产出完全一致的 Wire v2 状态帧。`replay` 对每帧取 FNV-1a 64 摘要形成一个紧凑指纹
（含 PC 与累计周期），提供两种用法：

- `--repeat N`：把同一运行跑 N 次并逐帧比对，验证“相同输入产生相同输出”（检出非确定性，
  如未初始化的内存、依赖时间的调度）。
- `--save FILE` / `--baseline FILE`：把指纹存成文本基线（每行 `frame <hash> <pc> <cycles>`），
  以后用相同参数重放并与基线比对，检出行为漂移。

| 选项 | 说明 | 默认值 |
|------|------|--------|
| `--mcu ID` | Pulse 型号 | `stc89c52rc` |
| `--max-cycles N` | 最多运行周期 | `2000000` |
| `--frame-budget N` | 帧预算（必须与基线一致） | `100000` |
| `--uart-rx TEXT` | 运行前注入的 UART RX 文本 | 无 |
| `--repeat N` | 重复 N 次并比对指纹 | `1` |
| `--save FILE` | 保存本次指纹文本 | — |
| `--baseline FILE` | 与已有基线比对，分叉则退出码 1 | — |

`tests/firmware/replay/` 下已入库 4 份黄金基线（8051 / STM32F030 / STM32F407 / ESP32-C3），
由 `crates/pulse-cli/tests/cli_replay.rs` 在 CI 中回归。基线分叉时输出首个分歧帧的
期望/实际 hash、PC 与周期：

```text
FAIL: 与基线在第 0 帧分叉: 帧 0: 期望 hash=c9537863a0b27899 pc=0000005B cycles=100001 / 实际 hash=c9537863a0b27898 pc=0000005B cycles=100001
```

## 5. disasm — 反汇编

```bash
cargo run -p pulse-cli -- disasm <fw.ihx|fw.elf|fw.bin> [start_hex] [count] [--mcu ID] [--base-addr HEX]
```

| 参数 | 说明 | 默认值 |
|------|------|--------|
| `fw.ihx\|fw.elf\|fw.bin` | Intel HEX、ELF32 或原始二进制固件路径 | 必填 |
| `start_hex` | 起始地址（十六进制，32 位架构支持 `08000008` / `0x42000000`） | 8051 默认 `0000`，32 位默认固件入口 `PC` |
| `count` | 反汇编指令条数 | `64` |
| `--mcu ID` | 指定 MCU 型号（如 `stc12c5a60s2`、`stm32f103c8t6`、`esp32-c3`） | `stc89c52rc` |
| `--base-addr HEX` | `.bin` 原始二进制加载基地址 | 型号默认 `flash_base` |

### 示例

```bash
# 从地址 0 反汇编 8051 固件 32 条指令
cargo run -p pulse-cli -- disasm /tmp/alu_test.ihx 0000 32

# 反汇编 STM32F103 Thumb/Thumb-2 固件
cargo run -p pulse-cli -- disasm examples/firmware/stm32f103_bluepill_oled_pwm.bin 08000008 16 --mcu stm32f103c8t6

# 反汇编 STM32F407 Cortex-M4F 固件（含 FPv4-SP 与 Thumb-2）
cargo run -p pulse-cli -- disasm examples/firmware/stm32f407_explorer_demo.bin 08000008 24 --mcu stm32f407zet6

# 从默认入口 PC 反汇编 ESP32-C3 RV32IMC 固件（加载 .elf 时自动标注 <func>: 标签与 ; file:line 源码注释）
cargo run -p pulse-cli -- disasm examples/firmware/esp32c3_oled_rgb_adc.bin --mcu esp32-c3
```

### 输出示例

```
Profile: Generic 8052 (64KB) (generic-8052, mcs51)
ADDR        BYTES         MNEMONIC      OPERANDS                TARGET
0000        02 00 4E      LJMP          004EH                   004E
0003        00            NOP
```

## 6. mcus — 查询内置 MCU 型号

```bash
cargo run -p pulse-cli -- mcus [ID] [--arch ARCH] [--engine ENGINE] [--json]
```

| 参数 | 说明 |
|------|------|
| `ID` | 可选，查看指定型号（支持别名）的完整规格详情 |
| `--arch ARCH` | 按架构筛选：`mcs51` / `arm-cm` / `riscv32` / `xtensa` |
| `--engine ENGINE` | 按运行引擎筛选：`rust-native` / `qemu` |
| `--json` | 输出机器可读 JSON（列表或单条详情） |

```bash
# 查看全部 20 款内置芯片摘要表
cargo run -p pulse-cli -- mcus

# 按架构筛选并输出 JSON
cargo run -p pulse-cli -- mcus --arch arm-cm --json

# 查看单个型号详情
cargo run -p pulse-cli -- mcus stm32f407zet6
```

## 7. 工作原理

### 6.1 编译 (`main.rs::compile_with_sdcc`)

对 `.c` 输入调用 `sdcc -mmcs51 --model-small -o <out>.ihx <file>.c`，生成 Intel HEX 格式固件。

### 6.2 脉冲仿真器轨迹采集 (`trace.rs::capture_pulse`)

1. `Mcu::new()` 创建仿真器，`load_hex()` 加载 HEX 固件到 ROM。
2. 逐条 `step()` 执行指令，每条后记录 `TraceFrame`（PC、A、B、PSW、SP、DPTR、R0–R7、累计周期）。
3. 遇到 SDCC 生成的 `while(1)` 原地死循环机器码 `80 FE`（SJMP -2）时自动停机。
4. 返回 `(Mcu, Vec<TraceFrame>)`。

### 6.3 参考模拟器轨迹采集 (`s51_runner.rs::capture_s51`)

1. 自动探测系统中的 `ucsim_51` 或 `s51` 可执行文件。
2. 通过 stdin 向参考模拟器发送 `step` / `ir`（info registers）脚本，逐步执行。
3. 解析 stdout 中的寄存器值、PC、机器周期，重建 `TraceFrame` 序列。

### 6.4 轨迹比对 (`trace.rs::diff_traces`)

逐条比对两个轨迹序列，比较字段包括：PC、A、B、PSW、SP、DPTR、R0–R7 寄存器，以及累计机器周期。

遇到首个分歧时立即打印完整上下文（含前一条指令的反汇编），并返回错误；全部一致则返回比对通过的指令数。

## 8. TraceFrame 字段

| 字段 | 类型 | 说明 |
|------|------|------|
| `step` | `usize` | 步骤编号 (1-based) |
| `pc` | `u16` | 程序计数器 |
| `a` | `u8` | 累加器 A |
| `b` | `u8` | B 寄存器 |
| `psw` | `u8` | 程序状态字 (CY/AC/F0/RS/OV/P) |
| `sp` | `u8` | 堆栈指针 |
| `dptr` | `u16` | 数据指针 |
| `regs` | `[u8; 8]` | 当前寄存器组 R0–R7 |
| `cycles` | `u64` | 累计机器周期 |

PSW 位布局：`CY=bit7, AC=bit6, F0=bit5, RS=bit4-3 (RS1=bit4, RS0=bit3), OV=bit2, P=bit0`。

## 9. Intel HEX 加载器

`pulse-sim::loader` 支持标准 Intel HEX 格式，包括：

- **Type 00**：数据记录（标准 16 位地址）
- **Type 01**：EOF 记录
- **Type 02**：扩展段地址记录（`base = segment << 4`，segment < 4096）
- **Type 04**：线性地址记录（`base = linear`，linear < 0x10000）

每个数据记录写入前校验 `base + addr + count ≤ 65536`，防止越界写入。

## 10. 测试固件

`tests/firmware/alu_stress.c` 是内置的算术压测固件，涵盖：

- 有符号加法溢出 (OV / AC / CY 标志)
- 乘除法 (MUL AB / DIV AB)
- 位操作与端口读-改-写 (P1 / P2)
- 函数调用、堆栈与查表 (LCALL / RET / MOVC)
- `while(1)` 原地死循环（作为自动停机信号）

## 11. 设计决策

| 决策 | 理由 |
|------|------|
| 参考模拟器通过 stdin 脚本交互 | 避免修改 s51/ucsim 源码，适配已发布的二进制 |
| 检测 `80 FE` (SJMP -2) 自动停机 | SDCC 生成的 `while(1)` 固定机器码，无需额外符号 |
| 比对周期数 | 循环准确仿真器的核心指标，寄存器一致且周期一致才算真正通过 |
| `run` 分帧执行（100K 周期/帧） | 与 WASM/Tauri 前端一致的帧批处理模型，便于收集 UART TX 事件 |
| `run` 无外部依赖 | 无需 sdcc/s51，可直接运行已编译的 `.ihx`/`.elf`/`.bin` 固件 |
| 优雅处理 `BrokenPipe` | 配合 `\| head` 等管道截断输出时直接以状态码 `0` 退出，避免 `println!` panic |

## 12. 相关文档

- [docs/architecture.md](./architecture.md) — 系统架构与核心模块
- [docs/opcodes.md](./opcodes.md) — 操作码分派表与指令编码
- [docs/debug.md](./debug.md) — 反汇编与 C 源码级调试
