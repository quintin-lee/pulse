# Pulse51 变更日志

本文档记录了 Pulse51 项目的所有显著变更。

## [Unreleased]

### 修复
- **core**: `JB`/`JNB`/`MOV C,bit`/`ANL C,bit`/`ORL C,bit` 对端口改为读引脚电平（此前读锁存器，导致按键/外部输入失效）；`CPL bit`/`JBC` 保持读锁存器
- **core**: `RR A`/`RL A` 改为不经过 CY 的循环移位（此前误实现为带进位左移）
- **core**: `MOVC A,@A+PC`（0x83）改为以下一条指令地址为基址（此前误用 DPTR）
- **core**: `MOVC A,@A+DPTR` 修复 DPL+A 进位未进入高字节的运算符优先级错误
- **core**: 修正 `MOV direct,@Ri`/`MOV Rn,direct`/`MOV direct,Rn`/`MOV @Ri,direct`/`MOVX @Ri` 为 2 周期、`MOV @Ri,#imm` 为 1 周期

### 测试
- 新增端口位读取、循环移位、MOVC 寻址、指令周期数回归测试（共 20 个单测）

### 文档
- 添加 `AGENTS.md` 项目开发规范（仓库结构、环境前置条件、常用命令、代码约定、提交规范、文档变更映射）
- 丰富 `README.md`：环境前置条件表、pnpm 工作空间命令、`AGENTS.md` 指针
- 补全缺失的参考文档：
  - `docs/debug.md`：反汇编器、SDCC `.cdb` 源码级调试（步入/步过/跳出）
  - `docs/wire.md`：二进制帧协议（404B 快照 + 8B 事件）
  - `docs/cli.md`：`pulse51-cli` s51 逐指令差分测试工具
  - `docs/web.md`：Web 前端集成与虚拟外设（矩阵键盘、逻辑分析仪等）
  - `docs/desktop.md`：Tauri 桌面应用集成（`.hex` 热重载、源码级调试命令）

## [v0.1.0] — 2026-12-17

### 功能
- **core**: 添加 `pulse51-core` 核心仿真器 crate 骨架（零外部依赖，no_std 友好）
- **core**: 添加惰性同步定时器与两级中断控制器（IE/IP 优先级、irq_delay）
- **core**: 使用 `const generics` + `macro_rules!` 重写 `opcodes.rs`，实现 255 条操作码零运行时开销分派
- **core**: 添加基于 Timer 1 溢出计数的循环准确 UART（SBUF 物理双缓冲、64B 零堆分配 RX FIFO）
- **wasm**: 添加 `pulse51-wasm` crate 与 Web 前端集成（Vite + Preact + TypeScript）
- **web**: 添加虚拟硬件设备（60 FPS Canvas 渲染、矩阵键盘、LED、七段数码管、LCD1602）
- **core/wasm/desktop**: 添加共享二进制 Wire 协议（404B 快照 + 8B 事件）与 Tauri v2 桌面后端
- **core/wasm/desktop/web**: 添加 8051 反汇编器与调试 Wire（SFR/位符号名、跳转目标计算、TSV 导出）
- **core/wasm/desktop/web**: 添加 4×4 矩阵键盘与 8 通道逻辑分析仪虚拟外设
- **cli**: 添加 `pulse51-cli` SDCC + s51 逐指令 trace 差分测试工具
- **core/desktop**: 添加 C 源码级调试支持（SDCC `.cdb` 解析、PC↔C 行号映射、源码单步步入/步过/跳出）
- **desktop**: 添加 Tauri 开发脚手架并修复 bin target

### 测试
- 核心库单元测试：HEX 加载/执行、Timer0 Mode1 中断+RETI、Timer0 Mode2 自动重装、UART Mode1 TX/RX、反汇编
- 集成测试：Web 前端虚拟外设渲染、Tauri 命令响应

## [v0.0.1] — 2026-12-17

### 功能
- 初始化 `pulse51-core` crate 骨架

[Unreleased]: https://github.com/quintin-lee/pulse51/compare/v0.1.0...HEAD
[v0.1.0]: https://github.com/quintin-lee/pulse51/releases/tag/v0.1.0
[v0.0.1]: https://github.com/quintin-lee/pulse51/releases/tag/v0.0.1
