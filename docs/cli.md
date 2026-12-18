# Pulse51 CLI 工具

`pulse51-cli` 是 Pulse51 的命令行工具集，提供差分测试、无头运行与反汇编三大子命令。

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
| `diff` | 与参考模拟器逐指令差分比对 | sdcc / s51 |
| `run` | 无头运行 C 源码或 Intel HEX 固件至 while(1) 或周期上限（支持 `--mcu`） | 仅 `.c` 需 sdcc |
| `disasm` | 按指定 MCU 型号反汇编 Intel HEX 固件的 ROM 内容（支持 `--mcu`） | 无 |
| `mcus` | 列出所有已注册的内置 MCU 型号与硬件参数 | 无 |

## 3. diff — 差分测试

```bash
cargo run -p pulse51-cli -- diff <firmware.c | firmware.ihx> [max_steps]
```

| 参数 | 说明 | 默认值 |
|------|------|--------|
| `firmware.c` | SDCC C 源码文件，CLI 会自动调用 `sdcc` 编译为 `.ihx` | `tests/firmware/alu_stress.c` |
| `firmware.ihx` | 已编译的 Intel HEX 固件，直接用于差分 | — |
| `max_steps` | 最多比对的指令步数，超出则停止 | `2000` |

### 示例

```bash
# 对 C 源码做差分测试（自动 sdcc 编译）
cargo run -p pulse51-cli -- diff tests/firmware/alu_stress.c 5000

# 对已编译的 .ihx 做差分测试
cargo run -p pulse51-cli -- diff build/firmware.ihx 10000
```

### 输出示例

**通过：**

```
PASS: 1847 条指令寄存器与周期完全一致 (tests/firmware/alu_stress.ihx)
```

**失败（首个分歧点）：**

```
差分失败 @ 第 12 步 | 执行指令 0004: ADD A, #10H
 - 字段   | pulse51          | s51 (参考)
 - PC     | 0006             | 0006
 - A / B  | 00 / 00          | 0A / 00
 ...
 - Cycles | 12               | 12
```

## 4. run — 无头运行

```bash
cargo run -p pulse51-cli -- run <fw.c|fw.ihx> [--mcu ID] [--max-cycles N] [--uart-rx "..."]
```

| 参数 | 说明 | 默认值 |
|------|------|--------|
| `fw.c\|fw.ihx` | C 源码（自动调用 `sdcc` 编译）或 Intel HEX 固件路径 | 必填 |
| `--mcu ID` | 指定 MCU 型号（如 `stc89c52rc`、`at89c51`、`stc12c5a60s2`，见 `mcus`） | `generic-8052` |
| `--max-cycles N` | 最大机器周期数（分批执行，批大小 100 000） | `10000000` |
| `--uart-rx "..."` | 注入 UART 接收字节（字符串逐字节写入 RX 缓冲） | 无 |

### 行为

1. 加载 Intel HEX 到 64K ROM。
2. 可选注入 UART RX 字节。
3. 分帧执行（每帧 100 000 周期），收集每帧的 UART TX 事件。
4. 当 PC 落在 `while(1)` 死循环（`80 FE`）或达到周期上限时停止。
5. 打印 UART TX 数据、最终寄存器（A/B/SP/DPTR/PSW/IE/IP/PCON 以及按型号输出 `IPH`/`WDT_CONTR`）与端口电平。

### 示例

```bash
# 运行 UART 固件，注入 2 字节 RX，限 50 万周期
cargo run -p pulse51-cli -- run /tmp/uart_test.ihx --max-cycles 500000 --uart-rx "hi"

# 运行算术固件，限 5 万周期
cargo run -p pulse51-cli -- run /tmp/alu_test.ihx --max-cycles 50000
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

## 5. disasm — 反汇编

```bash
cargo run -p pulse51-cli -- disasm <fw.ihx> [start_hex] [count] [--mcu ID]
```

| 参数 | 说明 | 默认值 |
|------|------|--------|
| `fw.ihx` | Intel HEX 固件文件路径 | 必填 |
| `start_hex` | 起始地址（十六进制，如 `004E`） | `0000` |
| `count` | 反汇编指令条数 | `64` |
| `--mcu ID` | 按指定 MCU 型号解码扩展 SFR 符号（如 `stc12c5a60s2`） | `generic-8052` |

### 示例

```bash
# 从地址 0 反汇编 32 条指令
cargo run -p pulse51-cli -- disasm /tmp/alu_test.ihx 0000 32

# 从地址 0x004E（main 入口）反汇编
cargo run -p pulse51-cli -- disasm /tmp/alu_test.ihx 004E 16
```

### 输出示例

```
ADDR    BYTES         MNEMONIC    OPERANDS          TARGET
0000    02 00 4E      LJMP        004EH             004E
0003    00            NOP
...

Instruction at 0000: LJMP 004EH
```

## 6. 工作原理

### 6.1 编译 (`main.rs::compile_with_sdcc`)

对 `.c` 输入调用 `sdcc -mmcs51 --model-small -o <out>.ihx <file>.c`，生成 Intel HEX 格式固件。

### 6.2 脉冲仿真器轨迹采集 (`trace.rs::capture_pulse51`)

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

## 7. TraceFrame 字段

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

PSW 位布局：`CY=bit7, AC=bit6, F0=bit5, RS=bit3-2, OV=bit2, P=bit0`。

## 8. Intel HEX 加载器

`pulse51-core::loader` 支持标准 Intel HEX 格式，包括：

- **Type 00**：数据记录（标准 16 位地址）
- **Type 01**：EOF 记录
- **Type 02**：扩展段地址记录（`base = segment << 4`，segment < 4096）
- **Type 04**：线性地址记录（`base = linear`，linear < 0x10000）

每个数据记录写入前校验 `base + addr + count ≤ 65536`，防止越界写入。

## 9. 测试固件

`tests/firmware/alu_stress.c` 是内置的算术压测固件，涵盖：

- 有符号加法溢出 (OV / AC / CY 标志)
- 乘除法 (MUL AB / DIV AB)
- 位操作与端口读-改-写 (P1 / P2)
- 函数调用、堆栈与查表 (LCALL / RET / MOVC)
- `while(1)` 原地死循环（作为自动停机信号）

## 10. 设计决策

| 决策 | 理由 |
|------|------|
| 参考模拟器通过 stdin 脚本交互 | 避免修改 s51/ucsim 源码，适配已发布的二进制 |
| 检测 `80 FE` (SJMP -2) 自动停机 | SDCC 生成的 `while(1)` 固定机器码，无需额外符号 |
| 比对周期数 | 循环准确仿真器的核心指标，寄存器一致且周期一致才算真正通过 |
| `run` 分帧执行（100K 周期/帧） | 与 WASM/Tauri 前端一致的帧批处理模型，便于收集 UART TX 事件 |
| `run` 无外部依赖 | 无需 sdcc/s51，可直接运行已编译的 `.ihx` 固件 |

## 11. 相关文档

- [docs/architecture.md](./architecture.md) — 系统架构与核心模块
- [docs/opcodes.md](./opcodes.md) — 操作码分派表与指令编码
- [docs/debug.md](./debug.md) — 反汇编与 C 源码级调试
