# Pulse51 CLI 差分测试工具

`pulse51-cli` 是 Pulse51 的命令行差分测试工具，将本仿真器与开源参考模拟器（s51 / ucsim_51）逐指令比对，验证寄存器与机器周期的周期级一致性。

## 1. 安装依赖

差分测试需要系统安装 SDCC 与 s51（或 ucsim_51）：

```bash
# Arch Linux / Manjaro
sudo pacman -S sdcc ucsim

# 或者安装 s51 单文件模拟器
```

- `sdcc`：用于编译 C 源码为 Intel HEX / IHX 固件（`sdcc -mmcs51 --model-small`）。
- `s51` / `ucsim_51`：开源 8051 仿真器，作为差分测试的参考基准。

## 2. 使用方法

```bash
cargo run -p pulse51-cli diff <firmware.c | firmware.ihx> [max_steps]
```

| 参数 | 说明 | 默认值 |
|------|------|--------|
| `firmware.c` | SDCC C 源码文件，CLI 会自动调用 `sdcc` 编译为 `.ihx` | — |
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

## 3. 工作原理

差分测试分为三个阶段，分别对应三个模块：

### 3.1 编译 (`main.rs::compile_with_sdcc`)

对 `.c` 输入调用 `sdcc -mmcs51 --model-small -o <out>.ihx <file>.c`，生成 Intel HEX 格式固件。

### 3.2 脉冲仿真器轨迹采集 (`trace.rs::capture_pulse51`)

1. `Mcu::new()` 创建仿真器，`load_hex()` 加载 HEX 固件到 ROM。
2. 逐条 `step()` 执行指令，每条后记录 `TraceFrame`（PC、A、B、PSW、SP、DPTR、R0–R7、累计周期）。
3. 遇到 SDCC 生成的 `while(1)` 原地死循环机器码 `80 FE`（SJMP -2）时自动停机。
4. 返回 `(Mcu, Vec<TraceFrame>)`。

### 3.3 参考模拟器轨迹采集 (`s51_runner.rs::capture_s51`)

1. 自动探测系统中的 `ucsim_51` 或 `s51` 可执行文件。
2. 通过 stdin 向参考模拟器发送 `step` / `ir`（info registers）/ `timer get 0` 脚本，逐步执行 `max_steps` 步。
3. 解析 stdout 中的寄存器值、PC、机器周期，重建与 pulse51 相同结构的 `TraceFrame` 序列。

### 3.4 轨迹比对 (`trace.rs::diff_traces`)

逐条比对两个轨迹序列，比较字段包括：PC、A、B、PSW、SP、DPTR、R0–R7 寄存器，以及（可选）累计机器周期。

遇到首个分歧时立即打印完整上下文（含前一条指令的反汇编），并返回错误；全部一致则返回比对通过的指令数。

## 4. TraceFrame 字段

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

## 5. 测试固件

`tests/firmware/alu_stress.c` 是内置的算术压测固件，涵盖：

- 有符号加法溢出 (OV / AC / CY 标志)
- 乘除法 (MUL AB / DIV AB)
- 位操作与端口读-改-写 (P1 / P2)
- 函数调用、堆栈与查表 (LCALL / RET / MOVC)
- `while(1)` 原地死循环（作为自动停机信号）

## 6. 设计决策

| 决策 | 理由 |
|------|------|
| 参考模拟器通过 stdin 脚本交互 | 避免修改 s51/ucsim 源码，适配已发布的二进制 |
| 检测 `80 FE` (SJMP -2) 自动停机 | SDCC 生成的 `while(1)` 固定机器码，无需额外符号 |
| 比对周期数 | 循环准确仿真器的核心指标，寄存器一致且周期一致才算真正通过 |
| 每帧记录完整寄存器快照 | 便于定位首个分歧指令，打印完整上下文 |

## 7. 相关文档

- [docs/architecture.md](./architecture.md) — 系统架构与核心模块
- [docs/opcodes.md](./opcodes.md) — 操作码分派表与指令编码
- [docs/debug.md](./debug.md) — 反汇编与 C 源码级调试
