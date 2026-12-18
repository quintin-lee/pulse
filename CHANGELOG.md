# Pulse51 变更日志

本文档记录了 Pulse51 项目的所有显著变更。

## [Unreleased]

### 功能
- **desktop**: C 源码视图（语法高亮、当前行高亮与自动滚动、多文件标签）、点击槽位设置源码断点、步入/步过/跳出（F11 / F10 / Shift+F11）、Ctrl+B 重新编译（源码断点按行号重新映射）、sdcc 编译日志面板
- **desktop**: 新增 `sim_debug_info` 命令；`sim_compile_and_load_c` 返回 sdcc 日志并规范化源路径；源码单步上限提高到 200 万条指令
- **core**: `DebugMap` 新增 `files` / `line_addrs` / `is_empty`

### 修复
- **core**: `step_source` 在无调试信息时退化为单条指令（此前会空跑到上限）；从 CRT0 等无源码位置步过/跳出时按步入处理（此前 CRT0 重设 SP 后永远无法到达 main）

### 测试
- 新增 SDCC 4.5 真实编译夹具 `tests/firmware/blink_debug.{c,ihx,cdb}` 与源码单步测试；桌面端 crate 新增调试信息收集、路径穿越防护、真实 sdcc 编译测试（无 sdcc 时跳过）

### 功能（前端闭环）
- **web/desktop**: 前端最小可用闭环——「打开固件」（`.hex`/`.ihx`）与拖拽加载、运行/暂停/单步/复位快捷键（F5/F10/F6）、仿真速度选择、周期与仿真时间状态栏
- **web/desktop**: 侧栏 CPU 面板（寄存器/PSW/SFR/端口引脚与锁存器，点击端口位模拟外部拉低）、反汇编窗口（点击槽位切换断点）、串口终端
- **web**: 统一 `SimulatorBackend` 接口（`loadHexText` Promise、`onHexLoaded`/`onRunStateChange`）
- **desktop**: 新增 `sim_load_hex_text` / `sim_rom_bytes` / `sim_read_board_json` 命令；支持拖入 `.hex`（热重载）/ `.c`（sdcc 编译）/ `.json`（板卡）及路径输入
- **examples**: 新增可直接加载的示例固件 `examples/firmware/marquee_uart.hex`（串口 Hello + 流水灯 + P3.2 按键暂停）及生成脚本

### 重构
- **desktop**: 删除 `apps/desktop/src` 的前端拷贝，桌面端 Vite 以 `apps/web` 为 root 构建，WASM 绑定别名到 `apps/desktop/wasm-stub`

### 修复
- **web**: `App.tsx` 的 `useEffect` 依赖 `[board, loadBoard]` 导致切换板卡时反复销毁重建 Worker、帧回调捕获过期板卡；改为后端只创建一次并用 ref 持有板卡
- **web**: 外设构造函数 `{ 默认值, ...config }` 被显式 `undefined` 覆盖默认值（LED 不亮、逻辑分析仪窗口 NaN）
- **web**: board.json 校验增加 mcu/canvas/devices 结构检查，未知外设类型给出提示
- **desktop**: Tauri `invoke` 参数名改为 camelCase（`startPc`），此前 `start_pc` 会导致反汇编调用失败
- **desktop**: 新增 `capabilities/default.json`（`core:default`），热重载事件监听与拖拽事件需要该权限
- **build**: Vite 输出目录改为各自 `apps/<app>/dist`，与 `tauri.conf.json` 的 `frontendDist` 一致；添加 `apps/web/tsconfig.json`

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
