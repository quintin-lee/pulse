# Pulse — 多架构 MCU 循环准确仿真器

[![Rust](https://img.shields.io/badge/language-Rust-orange.svg)](https://www.rust-lang.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Tests](https://img.shields.io/badge/tests-711%20passed-brightgreen.svg)](.)

Pulse 是用 Rust 编写的 **核心零外部依赖**、**WASM 友好（纯 `std`）** 的多架构微控制器仿真平台，支持 **8051/STC**（14 款型号循环准确内核）、**STM32 ARM Cortex-M0/M0+/M3/M4F/M7F**（11 款型号，含 ARMv6-M 32 位白名单、F0 VTOR RAZ/WI、SVC/UsageFault/嵌套异常活动态、FPv4-SP 单精度 FPU 与 `FPCCR.LSPACT` 惰性压栈；H743 定位为单精度 FPU FPv4-SP 兼容，不含 FPv5-DP 双精度）、**ESP32-C3**（RV32IMC），以及桌面端通过 **Espressif QEMU 桥接** 运行的 **经典 ESP32 / ESP32-S3**（含 OpenETH + 虚拟 Wi-Fi）。提供 2D/3D 虚拟开发板、**图形化积木编程与少儿互动课堂**（零依赖 8051 离线直译 + 32 位浏览器直跑 + 8 关自动批改闯关课）、ELF32/DWARF 与 SDCC `.cdb` 源码级调试、调用栈与局部变量查看、本地 GDB RSP Server、32 位 SVD 外设寄存器视图及 `s51` 差分测试。

CI 工作流（`.github/workflows/ci.yml`）自动执行 Rust 测试/Clippy、`cargo-tarpaulin` 全量覆盖率门禁与内核指令路径覆盖率门禁（`tarpaulin-kernel.toml`）、Web TypeScript 构建、Playwright E2E 浏览器测试与 SDCC + ucsim 差分测试。

## 项目结构

```
Pulse/
├── crates/
│   ├── pulse-core/         # 多架构公共抽象层 (McuCore / SimSession / Wire v2 / EventScheduler / I2C Bus)
│   ├── pulse-mcs51/        # MCS-51 (8051/8052/STC89/STC90/STC12/STC15/STC8, 14 款型号) 循环准确内核
│   ├── pulse-arm-cm/       # ARM Cortex-M0/M0+/M3/M4F/M7F (STM32 C0/F0/G0/F1/F4/L4/H7/WB 11 款) 内核
│   ├── pulse-riscv/        # RISC-V RV32IMC (ESP32-C3 + 最小 HAL 外设) 内核
│   ├── pulse-debug/        # ELF32 / DWARF v2-v5 (.debug_line/.debug_info/.debug_abbrev) 与调用栈/局部变量
│   ├── pulse-qemu-bridge/  # 桌面端 ESP32/ESP32-S3/ESP32-C3 QEMU、应用内下载引导与虚拟 Wi-Fi 桥接
│   ├── pulse-sim/       # 统一 Simulator 门面与 28 款 MCU 档案注册表（零外部依赖）
│   ├── pulse-gdb/          # 共享零依赖 GDB RSP Server
│   ├── pulse-mcp/          # 零依赖 MCP Server（AI Agent 嵌入式仿真调试闭环）
│   ├── pulse-ffi/          # 零依赖 C-ABI 动态库（include/pulse_ffi.h）
│   ├── pulse-wasm/         # WASM 绑定层
│   └── pulse-cli/          # 多架构无头运行、ELF/HEX/BIN 反汇编、GDB/UART/CAN 桥接、VCD 与差分测试工具
├── apps/
│   ├── desktop/src-tauri/  # Tauri v2 桌面应用后端（多工具链编译、热重载、GDB RSP、QEMU 托管与打包配置）
│   ├── vscode-ext/         # 轻量零依赖 VS Code 扩展（工程发现、一键 GDB 与 cortex-debug 配置）
│   └── web/                # Vite + Preact + TypeScript + Three.js 共享 Web/桌面前端（支持 ?embed=1 嵌入模式）
├── packages/
│   ├── sim-wasm/           # 独立 @pulse/sim-wasm TypeScript/Node/Browser SDK
│   ├── pulse-py/           # Python ctypes SIL 测试 SDK（基于 pulse-ffi）
│   └── pulse-embed/        # 零依赖 <pulse-embed> Web Component
├── scripts/                # Agent/本地低噪声构建、检查、Lint、测试、格式化与打包脚本
├── tests/
│   └── firmware/           # SDCC C 验证用例
├── examples/               # 8051/STM32/ESP32-C3/ESP32-IDF 示例固件与源码
├── docs/                   # 项目文档
└── Cargo.toml              # 工作空间根
```

## 核心特性

| 特性 | 说明 |
|------|------|
| **零外部依赖** | 核心仿真/调试 crate（`pulse-core` / `pulse-mcs51` / `pulse-arm-cm` / `pulse-riscv` / `pulse-debug` / `pulse-sim`）无外部依赖，WASM 友好（纯 `std`，不启用 `no_std`） |
| **多架构 28 款芯片** | 内置 14 款 MCS-51（AT89/STC89/STC90/STC12/STC15/STC8）、11 款 STM32（C031/F030/G071/F103C8/F103ZE/F401/F411/F407/L476/H743/WB55）、ESP32-C3 及 QEMU 托管 ESP32/ESP32-S3 |
| **循环准确 8051** | 255 条操作码 const generics 单态化、惰性定时器、4 级中断、8052 Timer 2、Timer 0 Mode 3、UART 全模式（64B RX FIFO）、看门狗与核心总线器件 |
| **STM32 Cortex-M0/M0+/M3/M4F/M7F** | ARMv6-M 32 位白名单、F0 VTOR RAZ/WI 与 M0+ 可写 VTOR、Thumb-1/Thumb-2、NVIC、`BASEPRI`/`BASEPRI_MAX`、SVC 屏蔽/优先级升级、嵌套异常活动态（`IABR`/`SHCSR`/`RETTOBASE`）、UsageFault 升级、单精度 FPU（FPv4-SP + `LSPACT`；H743 定位为 FPv4-SP 兼容单精度，不含 FPv5-DP）、`caps` 能力门控及全家族外设（含 C0/G0 IOPORT+UCPD1、L4 SRAM2/LPUART1、H7 AXI/ITCM/ETH/DCMI、WB55 IPCC/HSEM 虚拟 CPU2 BLE 桩） |
| **ESP32-C3 & QEMU Wi-Fi** | 纯 Rust RV32IMC（SYSTIMER/TIMG0/UART0/USB-JTAG/I2C0/SPI2/LEDC/ADC）浏览器直跑；桌面端支持 QEMU Xtensa/RISC-V 下载引导与虚拟 Wi-Fi/SLiRP NAT |
| **多格式 CLI** | `pulse-cli` 支持 `diff`（s51 差分）、`diff-qemu`（Cortex-M 与 QEMU 逐指令差分）、`bench`（各架构吞吐基准）、`replay`（确定性回放与基线比对）、`run`、`disasm`（含 ELF 函数标签与源码注释）、`debug`（多架构交互式调试器 REPL）与 `mcus`（筛选/JSON/详情） |
| **Wire v2 协议** | 全架构统一 32B+TLV+12B（Wire v2 `"P2"`）零 JSON 二进制帧，WASM 与 Tauri 共用解码 |
| **源码调试与调用栈** | 解析 SDCC `.cdb` 与 ELF32/DWARF v2–v5，支持 PC↔C 源码双向定位、步入/步过/跳出、多架构 Call Stack 与局部变量查看 |
| **GDB RSP 与 SVD 视图** | 桌面端内置本地 GDB RSP Server（支持 Z2–Z4 硬件观察点）与 32 位 SVD 外设位域无副作用面板 |
| **2D/3D 虚拟开发板** | 25 套预设板卡（含 `nucleo-c031c6`/`nucleo-g071rb`/`nucleo-l476rg`/`stm32h743-lab`/`p-nucleo-wb55`）、23 种可交互 2D/3D 外设（含按需懒加载 Three.js 场景、可视化板卡编辑器与 STM32 外设后端面板）、28 个内置示例固件与 8 通道逻辑分析仪 |
| **图形化积木与少儿课堂** | 零依赖 8051 离线直译（16 位有符号整数/慢动作追踪）与 32 位浏览器直跑、多架构 C 生成（21 套模板）、少儿课堂模式（亮色/大字号）、8 关自动批改闯关课、离线二维码分享与多作品草稿本 |
| **插件式外设系统** | 运行时加载自定义外设无需重编核心：原生 C-ABI v1 动态库（`.so`/`.dylib`/`.dll`）+ 全端声明式 JSON（I2C/引脚）+ Web ESM JS 2D 外设模块（详见 [docs/plugins.md](docs/plugins.md)） |

## 环境前置条件

| 工具 | 版本 | 用途 |
|------|------|------|
| Rust | 稳定版 | 核心库、CLI、Tauri 后端 |
| `wasm32-unknown-unknown` | rustup target | Web 前端 WASM 编译 |
| wasm-pack | 任意 | `pnpm build:wasm` 生成 WASM 绑定 |
| Node.js | 18+ | 前端依赖 |
| pnpm | 9.15.0 | 前端包管理 |
| sdcc | 稳定版 | 8051 C 固件编译、差分测试参考（可选） |
| s51 / ucsim_51 | 任意 | CLI 差分测试的参考模拟器（可选） |
| `arm-none-eabi-gcc` | 任意 | STM32 C 固件编译与桌面端在线编译（可选） |
| `riscv32-esp-elf-gcc` / `riscv32-unknown-elf-gcc` | 任意 | ESP32-C3 C 固件编译与桌面端在线编译（可选） |
| Espressif QEMU | esp-develop-* | 桌面端经典 ESP32 / ESP32-S3 仿真，支持应用内按架构一键下载（可选） |

安装 Rust WASM target：

```bash
rustup target add wasm32-unknown-unknown
```

详细开发环境与命令约定见 [AGENTS.md](AGENTS.md)。

## 快速开始

### 1. 运行核心库与前端单元测试

```bash
./scripts/test.sh all    # 全部 Rust 工作空间 (492) 与 Web Vitest (219) 测试
./scripts/verify.sh      # 按 Git 改动范围智能执行格式化、检查与对应测试
cargo test --workspace   # 原生 Cargo 全量 Rust 测试
./scripts/coverage.sh    # cargo-tarpaulin 覆盖率报告与门禁（配置见 tarpaulin.toml；--kernel 跑指令路径门禁）
pnpm test:web            # Web 前端 Vitest 单元测试
pnpm test:e2e            # Web Playwright E2E 测试（需先执行 pnpm build:wasm）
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
cargo run -p pulse-cli -- diff tests/firmware/alu_stress.c 5000
```

### 4. 无头运行、反汇编与型号查询（无需外部工具）

```bash
# 列出或筛选内置 MCU 型号
cargo run -p pulse-cli -- mcus --arch arm-cm

# 运行已编译固件至 while(1)/B ./j .，打印 UART TX 与最终状态
cargo run -p pulse-cli -- run /path/to/fw.ihx --max-cycles 500000
cargo run -p pulse-cli -- run examples/firmware/stm32f407_explorer_demo.bin --mcu stm32f407zet6 --max-cycles 50000

# 反汇编 ROM/Flash 内容（支持 .ihx / .elf / .bin）
cargo run -p pulse-cli -- disasm /path/to/fw.ihx 004E 32
cargo run -p pulse-cli -- disasm examples/firmware/stm32f407_explorer_demo.bin 08000008 16 --mcu stm32f407zet6
```

### 5. Tauri 桌面应用

```bash
# 开发模式
pnpm dev:desktop

# 生产打包（默认运行 tauri build 生成安装包/产物；仅构建 release 二进制可加 --bin-only）
./scripts/package.sh desktop
./scripts/package.sh desktop --bin-only
# 或使用 pnpm 脚本：
pnpm build:desktop
```

如手动分步构建，须先构建前端再启用 `custom-protocol`（否则 Release 二进制仍会尝试连接 `localhost:5173`）：

```bash
pnpm --filter @pulse/desktop build
cargo build --release -p pulse-desktop --features custom-protocol
```

## 文档索引

| 文档 | 内容 |
|------|------|
| [docs/architecture.md](docs/architecture.md) | 系统架构与设计决策 |
| [docs/opcodes.md](docs/opcodes.md) | 操作码分派表与指令编码 |
| [docs/debug.md](docs/debug.md) | 多架构反汇编、SDCC `.cdb` / ELF32 DWARF、调用栈、GDB RSP 与 SVD |
| [docs/wire.md](docs/wire.md) | 统一 Wire v2 (`"P2"`) 二进制帧协议 |
| [docs/cli.md](docs/cli.md) | `pulse-cli` 差分测试 / 无头运行 / 反汇编 / `gdb` / `mcus` 查询 |
| [docs/ecosystem.md](docs/ecosystem.md) | 成熟生态融合指南（VS Code / PlatformIO / Embedded Rust / Semihosting / RTT / VCD / CI） |
| [docs/mcp.md](docs/mcp.md) | `pulse-mcp` 零依赖 MCP Server（AI Agent 嵌入式仿真调试闭环） |
| [docs/web.md](docs/web.md) | Web 前端集成、2D/3D 视图与虚拟外设 |
| [docs/classroom.md](docs/classroom.md) | 少儿编程课堂模式、8 关互动闯关课、二维码分享与创客外设指南 |
| [docs/desktop.md](docs/desktop.md) | Tauri 桌面应用集成、多工具链编译与 QEMU 托管 |
| [docs/examples.md](docs/examples.md) | 示例程序、内置固件库与多架构示例工程 |
| [docs/roadmap.md](docs/roadmap.md) | M1–M5 阶段规划与验收归档 |
| [docs/multi-arch-design.md](docs/multi-arch-design.md) | 多架构扩展方案（STM32 / ESP32 / QEMU Wi-Fi） |
| [docs/plugins.md](docs/plugins.md) | 插件式外设系统（C-ABI v1 动态库、声明式 JSON、Web ESM SDK） |
| [docs/compatibility.md](docs/compatibility.md) | 28 款型号的真实性 / 兼容性矩阵（真实 / 近似 / 项目扩展 / 未建模） |

## 贡献

- 英文提交消息
- 核心 crate 保持零第三方依赖
- 新增指令族请使用 const generics + `macro_rules!` 模式
- 核心逻辑变更请补充单元测试
- 调试相关变更请同步更新 `docs/debug.md`

## 许可证

MIT License