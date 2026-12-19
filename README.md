# Pulse51 — 8051 单片机循环准确仿真器

[![Rust](https://img.shields.io/badge/language-Rust-orange.svg)](https://www.rust-lang.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Tests](https://img.shields.io/badge/tests-134%20passed-brightgreen.svg)](.)

Pulse51 是一个用 Rust 编写的 **零外部依赖**、**WASM/no_std 友好** 的 8051 微控制器循环准确仿真器。支持帧批处理运行循环、惰性同步定时器、两级中断控制器、完整 255 条操作码分派表、UART 全模式串行 I/O、8052 Timer 2、WASM 绑定、Web 前端虚拟硬件渲染、Tauri 桌面应用、C 源码级调试及 SDCC 工具链差分测试。

CI 工作流（`.github/workflows/ci.yml`）自动执行 Rust 测试/Clippy、Web TypeScript 构建与 SDCC + ucsim 差分测试。

## 项目结构

```
Pulse51/
├── crates/
│   ├── pulse-core/         # 多架构公共抽象层 (McuCore / Wire v2 / EventScheduler / Bus)
│   ├── pulse-mcs51/        # MCS-51 (8051/8052/STC12) 循环准确内核
│   ├── pulse-arm-cm/       # ARM Cortex-M0/M3 (STM32F0/F1) 内核
│   ├── pulse-riscv/        # RISC-V RV32IMC (ESP32-C3) 内核
│   ├── pulse-debug/        # ELF32 / DWARF v2-v5 (.debug_line/.debug_str/.debug_line_str)
│   ├── pulse-qemu-bridge/  # 桌面端 ESP32/ESP32-S3 QEMU + 虚拟 Wi-Fi 桥接
│   ├── pulse51-core/       # 统一 Simulator 门面与 MCU 档案注册表
│   ├── pulse51-wasm/       # WASM 绑定层
│   └── pulse51-cli/        # 多架构命令行运行、反汇编与 8051 差分测试工具
├── apps/
│   ├── desktop/src-tauri/  # Tauri v2 桌面应用后端
│   └── web/                # Vite + Preact + TypeScript + Three.js Web 前端
├── tests/
│   └── firmware/           # SDCC C 验证用例
├── examples/               # 8051/STM32/ESP32-C3/ESP32-IDF 示例固件与源码
├── docs/                   # 项目文档
└── Cargo.toml              # 工作空间根
```

## 核心特性

| 特性 | 说明 |
|------|------|
| **零外部依赖** | 核心 crate 仅依赖 Rust std，编译极快，WASM/no_std 友好 |
| **循环准确** | 每条指令精确消耗对应的机器周期 |
| **惰性同步定时器** | 仅在溢出、SFR 读写或显式调用时同步，`next_event_cycle` 驱动唤醒 |
| **两级中断控制器** | 优先级 + 屏蔽掩码，`irq_delay` 防止指令后立即响应中断 |
| **255 条操作码** | 使用 const generics + `macro_rules!` 单态化，无运行时开销 |
| **8052 Timer 2** | 16 位自动重装与波特率发生器模式（TCLK/RCLK），第 6 个中断源（向量 0x002B） |
| **Timer 0 Mode 3** | 双 8 位拆分：TL0 由 TR0/TF0 驱动，TH0 借用 TR1/TF1 |
| **UART 全模式** | Mode 0/1/2/3，SBUF 物理双缓冲，64B RX FIFO 零堆分配 |
| **无头运行 (CLI)** | `pulse51-cli run` 无头执行至 while(1)，输出 UART TX、最终寄存器与端口电平 |
| **命令行反汇编** | `pulse51-cli disasm` 快速反汇编 ROM 内容，支持自定义起始地址与条数 |
| **二进制 Wire 协议** | 404B 快照 + 8B/事件，零 JSON，WASM 与 Tauri 共用 `pack_frame()` |
| **反汇编器** | 完整指令解码、SFR/位符号名、跳转目标计算、TSV 导出 |
| **C 源码级调试** | 解析 SDCC `.cdb`，PC↔C 行号双向映射，步入/步过/跳出 |
| **矩阵键盘** | 4×4 准双向口线瞬时计算，支持行扫描和线翻转两种模式 |
| **逻辑分析仪** | 边沿记录、滚轮缩放、上升/下降沿单次触发冻结 |
| **差分测试** | 与开源 s51/ucsim_51 逐指令比对，验证寄存器与周期 |

## 环境前置条件

| 工具 | 版本 | 用途 |
|------|------|------|
| Rust | 稳定版 | 核心库、CLI、Tauri 后端 |
| `wasm32-unknown-unknown` | rustup target | Web 前端 WASM 编译 |
| wasm-pack | 任意 | `pnpm build:wasm` 生成 WASM 绑定 |
| Node.js | 18+ | 前端依赖 |
| pnpm | 9.15.0 | 前端包管理 |
| sdcc | 稳定版 | C 固件编译、差分测试参考 |
| s51 / ucsim_51 | 任意 | CLI 差分测试的参考模拟器 |

安装 Rust WASM target：

```bash
rustup target add wasm32-unknown-unknown
```

详细开发环境与命令约定见 [AGENTS.md](AGENTS.md)。

## 快速开始

### 1. 运行核心库与前端单元测试

```bash
cargo test --workspace   # 全部 Rust 核心库、多架构与 CLI 测试
pnpm test:web            # Web 前端 Vitest 单元测试
```

### 2. 启动 Web 前端 (WASM 后端)

```bash
cargo install wasm-pack      # 首次
pnpm install
pnpm build:wasm              # 生成 apps/web/src/wasm/
pnpm dev:web
```

打开页面后点 **打开固件** 加载 `.hex` / `.ihx`（可先试 `examples/firmware/marquee_uart.hex`），点 **运行**（F5）。侧栏提供寄存器、反汇编（点击槽位设断点）和串口终端。

> 用 SDCC 编译自己的程序：`sdcc -mmcs51 main.c` 生成 `main.ihx`。

### 3. 运行 CLI 差分测试

需要系统安装 `sdcc` 与 `s51`/`ucsim_51`：

```bash
cargo run -p pulse51-cli -- diff tests/firmware/alu_stress.c 5000
```

### 4. 无头运行与反汇编（无需外部工具）

```bash
# 运行已编译固件至 while(1)，打印 UART TX 与最终状态
cargo run -p pulse51-cli -- run /path/to/fw.ihx --max-cycles 500000

# 反汇编 ROM 内容
cargo run -p pulse51-cli -- disasm /path/to/fw.ihx 004E 32
```

### 5. Tauri 桌面应用

```bash
# 开发模式
pnpm dev:desktop

# 生产打包（构建前端并启用 custom-protocol 内嵌资源）
pnpm build:desktop
```

如手动分步构建，须先构建前端再启用 `custom-protocol`（否则 Release 二进制仍会尝试连接 `localhost:5173`）：

```bash
pnpm --filter @pulse51/desktop build
cargo build --release -p pulse51-desktop --features custom-protocol
```

## 文档索引

| 文档 | 内容 |
|------|------|
| [docs/architecture.md](docs/architecture.md) | 系统架构与设计决策 |
| [docs/opcodes.md](docs/opcodes.md) | 操作码分派表与指令编码 |
| [docs/debug.md](docs/debug.md) | 反汇编、C 源码级调试、SDCC .cdb |
| [docs/wire.md](docs/wire.md) | 二进制帧协议 (404B 快照 + 8B 事件) |
| [docs/cli.md](docs/cli.md) | pulse51-cli 差分测试 / 无头运行 / 反汇编 |
| [docs/web.md](docs/web.md) | Web 前端集成与虚拟外设 |
| [docs/desktop.md](docs/desktop.md) | Tauri 桌面应用集成 |
| [docs/multi-arch-design.md](docs/multi-arch-design.md) | 多架构扩展方案（STM32 / ESP32 / QEMU Wi-Fi） |

## 贡献

- 英文提交消息
- 核心 crate 保持零第三方依赖
- 新增指令族请使用 const generics + `macro_rules!` 模式
- 核心逻辑变更请补充单元测试
- 调试相关变更请同步更新 `docs/debug.md`

## 许可证

MIT License