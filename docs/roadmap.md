# Pulse51 可用性完善路线图与任务计划

> **状态归档**：本路线图规划的 M1–M5（5 个阶段共 18 项任务）已**全部完成**。后续多架构扩展（STM32 Cortex-M0/M3/M4F + ESP32-C3 + QEMU ESP32/S3）设计与验收归档详见 [docs/multi-arch-design.md](./multi-arch-design.md)。

本文档梳理了将 Pulse51 推进到“真正可用”状态的完整开发计划，共分为 **5 个阶段（M1–M5）、18 个原子任务**。

## 总览路线图

| 阶段 | 里程碑目标 | 任务数 | 完成后状态 |
| :--- | :--- | :---: | :--- |
| **M1** | 8051 内核 255 指令完整与差分验证通过 | 5 | 可准确执行任意标准 8051 固件（含 SDCC C 编译产物） |
| **M2** | Web/Desktop 架构统一与后端通信闭环 | 3 | Web 与桌面端共享同一套前端，编译零报错，通信无 Bug |
| **M3** | 可用仿真工作台 UI（加载+调试+串口） | 6 | 打开即可选例程或载入 `.hex`/`.c`，完成开发调试闭环 |
| **M4** | 8052 外设与虚拟开发板硬件升级 | 4 | 支持 STC89C52/8052 常见教材程序（Timer2、LCD 判忙、外部中断） |
| **M5** | CLI 扩展、工程 CI 与文档对齐 | 2 | 自动化测试/构建守护，文档与实现 100% 一致 |

## 任务进度清单

- [x] **M1：8051 内核完整性与正确性**
  - [x] Task 1.1：补齐剩余 105 条 8051 操作码（达到 255/255 全覆盖）
  - [x] Task 1.2：补齐反汇编器全指令集解码
  - [x] Task 1.3：修复核心硬件语义 Bug（RMW / 唤醒 / 标志位 / 外部引脚事件）
  - [x] Task 1.4：实现外部中断 `INT0` / `INT1` 触发机制
  - [x] Task 1.5：建立全指令单元测试与 `pulse51-cli` 差分测试闭环
- [x] **M2：Web/Desktop 架构统一与后端通信闭环**
  - [x] Task 2.1：统一 Web 与 Desktop 共享前端，修复构建配置
  - [x] Task 2.2：修复前端生命周期、Tauri 初始化及帧周期计算 Bug
  - [x] Task 2.3：完善 WASM & Tauri 后端统一接口与协议优化
- [x] **M3：可用仿真工作台 UI（开箱即用闭环）**
  - [x] Task 3.1：固件加载入口与内置经典示例库
  - [x] Task 3.2：CPU 寄存器 / SFR / 端口监视器与速度控制
  - [x] Task 3.3：反汇编视图与断点管理器
  - [x] Task 3.4：内存查看器（IRAM / SFR / XRAM / ROM）
  - [x] Task 3.5：串口终端（UART Terminal）面板
  - [x] Task 3.6：C 源码级调试与 Watch 面板
- [x] **M4：8052 外设完整度与虚拟硬件升级**
  - [x] Task 4.1：实现 8052 Timer 2 及其中断与波特率模式
  - [x] Task 4.2：补齐定时器与 UART 剩余硬件模式
  - [x] Task 4.3：升级虚拟 LCD1602 与逻辑分析仪控制能力
  - [x] Task 4.4：扩展 `board.json` 常用 51 交互外设
- [x] **M5：CLI 扩展、工程 CI 与文档对齐**
  - [x] Task 5.1：增强 `pulse51-cli` 无头运行能力与 HEX 加载器
  - [x] Task 5.2：补齐 GitHub Actions CI 并同步全部文档

---

## M1：8051 内核完整性与正确性

### - [x] Task 1.1：补齐剩余 105 条 8051 操作码（达到 255/255 全覆盖）
- **依赖**：无
- **涉及文件**：[opcodes.rs](../crates/pulse-mcs51/src/opcodes.rs)
- **具体内容**：
  1. 遵循现有 `const generics + macro_rules!` 单态化模式补齐缺失指令族：
     - `INC` / `DEC`（25 条）：`0x04..0x0F`、`0x14..0x1F`、`0xA3` (`INC DPTR`，2 周期)，注意 `INC/DEC direct` 需走 `read_direct_rmw`
     - `MOV` 内部传送（50 条）：`MOV A, dir/@Ri/Rn` (`0xE5..0xEF`)、`MOV @Ri/Rn, A` (`0xF6..0xFF`)、`MOV @Ri, #imm` (`0x76..0x77`)、`MOV dir, dir` (`0x85`，注意字节序 `[0x85, src, dst]` 且 `read_direct(src)` -> `write_direct(dst)`)、`MOV dir, @Ri/Rn` (`0x86..0x8F`)、`MOV @Ri/Rn, dir` (`0xA6..0xAF`)、`MOV DPTR, #imm16` (`0x90`, 2 周期)
     - 堆栈（2 条）：`PUSH direct` (`0xC0`, 2 周期)、`POP direct` (`0xD0`, 2 周期)
     - 外部 RAM 与查表（6 条）：`MOVX A, @DPTR` (`0xE0`)、`MOVX A, @Ri` (`0xE2..0xE3`，高 8 位取 `P2` 锁存器或低 256B 约定需明确)、`MOVX @DPTR, A` (`0xF0`)、`MOVX @Ri, A` (`0xF2..0xF3`)、`MOVC A, @A+DPTR` (`0x93`)、`MOVC A, @A+PC` (`0x83`)，均为 2 周期
     - 累加器与交换（17 条）：`RR A` (`0x03`)、`RRC A` (`0x13`)、`RL A` (`0x23`)、`RLC A` (`0x33`)、`SWAP A` (`0xC4`)、`CLR A` (`0xE4`)、`CPL A` (`0xF4`)、`XCH A, dir/@Ri/Rn` (`0xC5..0xCF`)、`XCHD A, @Ri` (`0xD6..0xD7`)
     - 控制流（2 条）：`JMP @A+DPTR` (`0x73`, 2 周期)、`DJNZ direct, rel` (`0xD5`, 2 周期，走 `read_direct_rmw`)
  2. 移除未使用的死代码 `op_cpl_bit`（消除编译警告）；仅保留 `0xA5`（8051 规范唯一保留未定义操作码）指向 `op_unimplemented`。
- **验收标准**：
  - 单元测试断言 `OPCODE_TABLE` 中仅有索引 `0xA5` 为未定义操作码，其余 255 项全部绑定。
  - `cargo check -p pulse51-core` 零警告。

### - [x] Task 1.2：补齐反汇编器全指令集解码
- **依赖**：无（可与 Task 1.1 并行）
- **涉及文件**：[disasm.rs](../crates/pulse-mcs51/src/disasm.rs)
- **具体内容**：
  1. 补全缺失的 40+ 条指令解码：`RR/RRC/RL/RLC/SWAP/CLR A/CPL A`、`XCH/XCHD`、`JMP @A+DPTR`、`MOV dir, @Ri/Rn`、`MOV @Ri/Rn, dir`、`MOVX A, @Ri`、`MOVX @Ri, A`、`MOVC A, @A+PC`、`ANL C, bit`、`ANL C, /bit`、`ORL C, bit`、`ORL C, /bit`、`MOV @Ri, #imm`。
  2. 补齐 `fmt_bit()` 中遗漏的标准位符号（`IT0/IE0/IT1/IE1`、`RB8/TB8/SM2/SM1/SM0`、`PX0/PT0/PX1/PT1/PS`、`PSW` 各标志位 `P/OV/RS0/RS1/F0/AC/CY`、`ACC.0..7`、`B.0..7`）。
- **验收标准**：
  - 编写遍历 `0x00..=0xFF` 的反汇编测试：除 `0xA5` 返回 `DB A5H` 外，其余 255 个操作码均返回合法助记符与正确指令长度（1/2/3）。

### - [x] Task 1.3：修复核心硬件语义 Bug（RMW / 唤醒 / 标志位 / 外部引脚事件）
- **依赖**：Task 1.1
- **涉及文件**：[memory.rs](../crates/pulse-mcs51/src/memory.rs)、[opcodes.rs](../crates/pulse-mcs51/src/opcodes.rs)、[timers.rs](../crates/pulse-mcs51/src/timers.rs)
- **具体内容**：
  1. **修复位写 RMW 竞态**：`write_bit()` 在写 `TCON/SCON` 等定时器/串口相关 SFR 位前先调用 `self.sync_timers()`，避免用旧快照覆盖新置位的 `TF0/TF1/RI/TI`。
  2. **修复 `CPL bit` / `JBC` 的锁存器语义**：对 SFR 位操作改为读 `read_sfr_rmw()`（锁存器）而非 `read_pin()`（外部引脚），符合 8051 RMW 硬件规范；`read_direct_rmw()` 同样在读 `TCON/SCON` 等动态 SFR 前同步定时器。
  3. **修复写 `IE` 漏算唤醒周期**：`memory.rs` 写 `IE` 时同步定时器并调用 `recalc_next_event_cycle()`。
  4. **保护 `PSW.P` 奇偶位**：任何直接写入 `PSW`（包括 `MOV PSW, #imm`、`POP PSW`、`SETB/CLR PSW.0`）后保持 `P` 位与当前 `ACC` 奇偶性一致。
  5. **统一外部引脚输入入口**：在 `Mcu` 上提供 `set_port_external_in(port, val)` 与 `set_port_keypad_mask(port, mask)` 方法（取代 WASM/Tauri 直接改字段），当 `read_pin()` 变化时同步推送 `EventKind::PinChange` 事件并刷新 `next_event_cycle`。
- **验收标准**：
  - 补充对应回归单元测试：验证 `CLR TR0` 不丢失并发 `TF0`、`CPL P1.0` 在引脚被外部拉低时翻转锁存器、先开 `TR1` 后开 `ET1` 正常触发 Timer 1 中断。

### - [x] Task 1.4：实现外部中断 `INT0` / `INT1` 触发机制
- **依赖**：Task 1.3
- **涉及文件**：[interrupt.rs](../crates/pulse-mcs51/src/interrupt.rs)、[memory.rs](../crates/pulse-mcs51/src/memory.rs)、[cpu.rs](../crates/pulse-mcs51/src/cpu.rs)
- **具体内容**：
  1. 记录上一采样周期 `P3.2` (`INT0`) 与 `P3.3` (`INT1`) 的引脚电平。
  2. 在引脚变化与指令结束检测中断前：
     - 若 `ITx == 1`（下降沿触发）：检测到 `1 -> 0` 下降沿时置位 `TCON.IEx`（进入 ISR 时硬件自动清零，已有逻辑）。
     - 若 `ITx == 0`（低电平触发）：`IEx` 实时镜像 `P3.2 == 0` / `P3.3 == 0`（外部持续拉低则保持置位，拉高后清零）。
  3. 同步确保外部按键改变 `P3.2`/`P3.3` 时会即时更新 `TCON.IE0`/`IE1`。
- **验收标准**：
  - 单元测试覆盖 `INT0`/`INT1` 的下降沿触发、低电平触发、以及高优先级 `INT0` 抢占低优先级 `Timer0` ISR 嵌套返回。

### - [x] Task 1.5：建立全指令单元测试与 `pulse51-cli` 差分测试闭环
- **依赖**：Task 1.1, Task 1.2, Task 1.3, Task 1.4
- **涉及文件**：[lib.rs](../crates/pulse-mcs51/src/lib.rs)、[s51_runner.rs](../crates/pulse51-cli/src/s51_runner.rs)、[tests/firmware/](../tests/firmware/)
- **具体内容**：
  1. 扩充 `pulse51-core` 单元测试套件（拆分为 `tests/` 集成测试文件，避免 `lib.rs` 臃肿）：
     - 全指令集覆盖（ALU 标志位边界、`DA A` BCD 修正、`MUL/DIV` 除零、`MOV dir,dir`、`MOVX/MOVC`、`XCH/XCHD`、`SWAP/RL/RLC/RR/RRC`、堆栈回绕）
     - 中断优先级嵌套、`RETI`/`IE`/`IP` 单指令延迟
     - `DebugMap::parse_cdb()` 与 `Mcu::step_source()`（Into/Over/Out + 断点命中）
  2. 修复 `s51_runner.rs` 解析 Bug：先判断 `R0..R7` 内存转储行再解析 PC 行，避免 `0x00 ..` 覆写 `f.pc`，并校验输出帧数非空。
  3. 在 `tests/firmware/` 新增 3 个 SDCC C 固件验证用例：`timer_irq.c`（定时中断 + 全局计数）、`uart_echo.c`（串口收发）、`xram_bitops.c`（XRAM 读写 + 位操作 + 指针查表）。
- **验收标准**：
  - `cargo test -p pulse51-core` 全通过（核心用例 >= 40 个）。
  - 在安装 `sdcc` 与 `ucsim_51`/`s51` 的环境下，`cargo run -p pulse51-cli -- diff tests/firmware/alu_stress.c 5000` 及新增固件全部输出 `PASS`。

---

## M2：Web/Desktop 架构统一与后端通信闭环

### - [x] Task 2.1：统一 Web 与 Desktop 共享前端，修复构建配置
- **依赖**：无（可与 M1 并行）
- **涉及文件**：[package.json](../package.json)、[apps/web/vite.config.ts](../apps/web/vite.config.ts)、[apps/desktop/src-tauri/tauri.conf.json](../apps/desktop/src-tauri/tauri.conf.json)、[apps/desktop/](../apps/desktop/)
- **具体内容**：
  1. 消除 `apps/desktop/src/` 的代码拷贝与分叉：让 `apps/desktop/src-tauri/tauri.conf.json` 直接复用 `@pulse51/web` 的开发服务和构建产物：
     - 修正 `apps/web/vite.config.ts` 的 `outDir` 为 `"dist"`（当前 `"../dist"` 会输出到 `apps/dist`）。
     - 修正 `tauri.conf.json`：`beforeDevCommand` 指向 `pnpm --filter @pulse51/web dev`，`beforeBuildCommand` 指向 `pnpm --filter @pulse51/web build`，`frontendDist` 指向 `../../web/dist`。
     - 删除 `apps/desktop/src/` 重复前端代码与冗余 `vite.config.ts`/`index.html`（或把 `apps/desktop` 仅保留为 Tauri 壳包）。
  2. 为桌面端引入 `@tauri-apps/plugin-dialog`（Rust 侧 `tauri-plugin-dialog` + capabilities 权限配置），供 M3 打开本地 `.hex`/`.c` 文件。
- **验收标准**：
  - `pnpm --filter @pulse51/web build` 生成 `apps/web/dist/index.html`。
  - `cd apps/desktop/src-tauri && cargo check` 通过，且 `tauri.conf.json` 引用的 `frontendDist` 路径真实存在。

### - [x] Task 2.2：修复前端生命周期、Tauri 初始化及帧周期计算 Bug
- **依赖**：Task 2.1
- **涉及文件**：[App.tsx](../apps/web/src/App.tsx)、[wasmBackend.ts](../apps/web/src/backend/wasmBackend.ts)、[tauriBackend.ts](../apps/web/src/backend/tauriBackend.ts)、[boardRenderer.ts](../apps/web/src/devices/boardRenderer.ts)、[loader.ts](../apps/web/src/board/loader.ts)
- **具体内容**：
  1. **解耦后端生命周期与板卡状态**：`App.tsx` 中 `createSimulatorBackend()` 仅在首次挂载 `useEffect(..., [])` 创建一次，通过 `useRef` 持有当前 `LoadedBoard`，切换板卡不销毁 Worker、不丢失固件。
  2. **补齐 `TauriSimulatorBackend.onReady`**：在构造函数初始化并拉取初始快照后触发 `onReady?.()`，修复桌面端卡在“初始化…”的问题；并补齐 `onError` 捕获 Tauri `invoke` 拒绝。
  3. **用真实周期差 `deltaCycles` 驱动外设**：两端在 `handleFrame` 中记录 `prevTotalCycles`，用 `Number(snapshot.totalCycles - prevTotalCycles)`（复位时置 `0`）替代预算值 `budget`，确保断点暂停与单步时逻辑分析仪和 LED/数码管时序完全准确。
  4. **修正 Canvas 交互与重绘**：`loader.ts` 乘入 CSS 缩放比 `logicalWidth / rect.width`；`BoardRenderer.reset()` 与切换板卡后主动执行一次渲染清屏。
- **验收标准**：
  - 切换预设板卡多次，浏览器 DevTools 中 Worker 数量始终为 1，已加载固件状态不丢失。
  - `reset()` 后画布立即刷新为初始状态；单步一条 2 周期指令后，逻辑分析仪前进精确 2 周期。

### - [x] Task 2.3：完善 WASM & Tauri 后端统一接口与协议优化
- **依赖**：Task 1.3, Task 2.2
- **涉及文件**：[crates/pulse51-wasm/src/lib.rs](../crates/pulse51-wasm/src/lib.rs)、[apps/desktop/src-tauri/src/lib.rs](../apps/desktop/src-tauri/src/lib.rs)、[protocol.ts](../apps/web/src/backend/protocol.ts)、[sim.worker.ts](../apps/web/src/backend/sim.worker.ts)、[wasmBackend.ts](../apps/web/src/backend/wasmBackend.ts)、[tauriBackend.ts](../apps/web/src/backend/tauriBackend.ts)
- **具体内容**：
  1. **合并帧传输**：`WasmSimulator` 增加 `take_frame() -> Vec<u8>`，`sim.worker.ts` 每帧仅调用一次 `pack_frame()` 并零拷贝传输整个 `ArrayBuffer`（与 Tauri 协议完全一致）。
  2. **定义统一 `SimulatorBackend` TS 接口**：收敛 `WasmSimulatorBackend` 与 `TauriSimulatorBackend` 的方法签名（移除 `App.tsx` 中手写的 `BackendLike` 重复接口），同时支持：
     - `clockMode: "12T" | "6T" | "1T"`（周期计算改为 `clockHz / clockDiv`，不再硬编码 `/ 12`）
     - `loadHex(hex: string)`（Tauri 端新增 `sim_load_hex_text` 命令，使桌面端也支持内置示例与拖拽 `.hex` 内容）
     - `readMemory(space: "rom" | "xram", addr: number, len: number): Promise<Uint8Array>`
     - `writeRegisterOrMem(...)`（暂停时支持调试改值：写 PC/SFR/IRAM/XRAM）
     - `disassemble()` 改为带 `reqId` 的请求-响应映射，修复并发调用覆盖问题。
  3. **打通双端源码调试接口**：
     - WASM 端引入 `debug_map: DebugMap`，暴露 `load_cdb(cdb)`、`lookup_pc(pc)`、`toggle_source_breakpoint(file, line, enabled)`、`step_source(mode)`、`get_globals()`。
     - Tauri 端新增 `sim_get_globals` 并在 `tauriBackend.ts` 补齐 `compileAndLoadC`、`toggleSourceBreakpoint`、`lookupPc`、`stepSource`、`getGlobals` 封装。
- **验收标准**：
  - `pnpm build:wasm` 与 `cargo check --workspace`、`pnpm --filter @pulse51/web build` 全通过。
  - `WasmSimulatorBackend` 与 `TauriSimulatorBackend` 严格 `implements SimulatorBackend`，TypeScript 无 `any` 强转。

---

## M3：可用仿真工作台 UI（开箱即用闭环）

### - [x] Task 3.1：固件加载入口与内置经典示例库
- **依赖**：Task 1.5, Task 2.3
- **涉及文件**：`apps/web/src/examples/`（新建）、`apps/web/src/components/Toolbar.tsx`（新建）、[App.tsx](../apps/web/src/App.tsx)
- **具体内容**：
  1. 在顶部工具栏增加：
     - **打开 `.hex`/`.ihx` 按钮**（Web 走 `<input type="file">`，Tauri 走系统文件对话框并支持“热重载”开关与重载 Toast 提示）
     - **拖拽区域统一识别**：拖入 `.hex`/`.ihx` 自动加载固件，拖入 `.json` 自动加载板卡，拖入 `.c`/`.cdb` 自动加载源码调试文件
     - **示例固件下拉选择器**，内置 4 个经典 `.hex` 示例（附带简要源码与推荐板卡自动切换）：
       1. `blink_led`（P1 流水灯，验证 LED + 逻辑分析仪）
       2. `seven_seg_counter`（定时器中断 + 4 位数码管动态扫描计数）
       3. `lcd1602_hello`（LCD1602 显示文字与动态计数）
       4. `uart_echo_keypad`（串口 9600bps 回显 + 4×4 矩阵键盘扫描回显）
  2. 首次启动时默认加载 `blink_led` 或显示清晰的“一键体验示例 / 导入 HEX”引导条。
- **验收标准**：
  - 打开 Web 页面后点击任意内置示例 + 点击运行，LED/数码管/LCD/串口立即产生真实可见的动态效果。
  - 拖入外部 `.hex` 文件后状态栏显示加载字节数并自动复位到 `0x0000`。

### - [x] Task 3.2：CPU 寄存器 / SFR / 端口监视器与速度控制
- **依赖**：Task 2.3
- **涉及文件**：`apps/web/src/components/RegisterPanel.tsx`（新建）、`apps/web/src/components/Toolbar.tsx`
- **具体内容**：
  1. 展示核心寄存器：`PC`、`A`、`B`、`DPTR`（`DPH`/`DPL`）、`SP`、`PSW`（按位拆解 `CY AC F0 RS1 RS0 OV - P`）、当前寄存器组 `R0..R7`（随 `PSW.RS` 高亮）。
  2. 展示 `P0..P3` 的 **Pin 实时电平** 与 **Latch 锁存器** 8 位可视化指示，以及核心外设 SFR（`TMOD`, `TCON`, `TH0/TL0`, `TH1/TL1`, `SCON`, `IE`, `IP`, `PCON`）。
  3. 展示累计周期数、按 `clockHz`/`clockMode` 换算的等效时间（ms/s）、实际运行 FPS 与速度倍率滑块（`0.1x / 0.25x / 0.5x / 1x / 2x / 5x`）。
  4. 变化值高亮（上一帧发生变更的寄存器短暂闪烁高亮）；暂停状态下双击寄存器可直接输入十六进制修改。
- **验收标准**：
  - 单步执行指令时，`PC`、`A`、`PSW`、周期数与高亮状态准确同步；变速滑块显著改变流水灯/计时速率。

### - [x] Task 3.3：反汇编视图与断点管理器
- **依赖**：Task 2.3
- **涉及文件**：`apps/web/src/components/DisasmPanel.tsx`（新建）
- **具体内容**：
  1. 暂停或单步时自动围绕当前 `PC` 调用 `disassemble()` 渲染指令列表（地址、机器码、助记符、操作数）。
  2. 高亮当前 `PC` 行；点击行首红点调用 `setBreakpoint(addr, enabled)` 并同步维护前端断点列表（支持启用/禁用、一键清除、点击跳转到地址）。
  3. 对含跳转目标（TSV 第 5 列 `target`）的指令提供可点击地址链接，快速定位子函数或 ISR。
  4. 支持快捷键：`F5` 运行/暂停、`F10` 单步、`Shift+F5` 复位。
- **验收标准**：
  - 在反汇编面板设置断点后点击运行，命中时自动暂停并滚动高亮到该行，状态栏提示命中断点地址。

### - [x] Task 3.4：内存查看器（IRAM / SFR / XRAM / ROM）
- **依赖**：Task 2.3
- **涉及文件**：`apps/web/src/components/MemoryPanel.tsx`（新建）
- **具体内容**：
  1. Tab 切换 `IRAM (256B)`、`SFR (128B)`、`XRAM (64KB)`、`ROM (64KB)`。
  2. 经典 16 列 Hex + ASCII 视图；`XRAM`/`ROM` 支持按页（256B/页）翻页与地址快速跳转输入框。
  3. `IRAM` 高亮当前栈顶 `SP` 与当前寄存器组 `R0..R7` 区域；暂停态支持单击字节编辑写入。
- **验收标准**：
  - 执行 `PUSH` 后在 `IRAM` 视图中可见栈区字节变化且 `SP` 标记同步右移；执行 `MOVX` 后在 `XRAM` 视图可见对应地址更新。

### - [x] Task 3.5：串口终端（UART Terminal）面板
- **依赖**：Task 2.3
- **涉及文件**：`apps/web/src/components/UartPanel.tsx`（新建）
- **具体内容**：
  1. 接入 `backend.onUartTx` 实时展示单片机发送数据，支持 **ASCII 文本** 与 **HEX 字节流** 切换、自动滚底、清空按钮、收发字节计数器。
  2. 底部输入栏接入 `backend.sendUartText()`（及 HEX 发送模式），支持追加 `\n` / `\r\n` / 无换行选项与发送历史（上下键）。
  3. 根据当前 `TMOD`/`TH1`/`PCON.SMOD`/`clockHz` 自动计算并显示当前推断波特率（如 `9600 bps`），方便用户排查串口配置错误。
- **验收标准**：
  - 运行 `uart_echo_keypad` 示例，在串口终端输入字符串发送，单片机精确回显相同字符，且波特率显示 `9600 bps`。

### - [x] Task 3.6：C 源码级调试与 Watch 面板
- **依赖**：Task 2.3, Task 3.3
- **涉及文件**：`apps/web/src/components/SourceDebugPanel.tsx`（新建）
- **具体内容**：
  1. **入口**：
     - 桌面端（Tauri）提供“编译并加载 `.c`”按钮，调用 `sim_compile_and_load_c`（展示 `sdcc` 编译错误日志），自动读取原 `.c` 源码文本展示。
     - Web 端支持同时导入/拖入 `.ihx` + `.cdb` + `.c` 文件进入源码调试。
  2. **调试交互**：
     - 源码行号区点击调用 `toggleSourceBreakpoint(file, line, enabled)`。
     - 暂停时通过 `lookupPc(pc)` 高亮当前执行的 C 代码行。
     - 工具栏提供源码级 **Step Into (`F11`) / Step Over (`F10`) / Step Out (`Shift+F11`)** 按钮。
  3. **Watch 面板**：读取 `getGlobals()` 列表，结合每帧 `snapshot.iram` 与 `readMemory("xram"|"rom")` 实时显示全局变量的值（十进制/十六进制）。
- **验收标准**：
  - 在桌面端编译 [alu_stress.c](../tests/firmware/alu_stress.c)，能在 `main()` 内按 C 行号设断点、单步跳过 `sum_array()` 并在 Watch 面板看到 `sink` 实时变化。

---

## M4：8052 外设完整度与虚拟硬件升级

### - [x] Task 4.1：实现 8052 Timer 2 及其中断与波特率模式
- **依赖**：Task 1.3
- **涉及文件**：[memory.rs](../crates/pulse-mcs51/src/memory.rs)、[timers.rs](../crates/pulse-mcs51/src/timers.rs)、[uart.rs](../crates/pulse-mcs51/src/uart.rs)、[interrupt.rs](../crates/pulse-mcs51/src/interrupt.rs)、[disasm.rs](../crates/pulse-mcs51/src/disasm.rs)
- **具体内容**：
  1. 添加 8052 SFR 常量与反汇编符号：`T2CON (0xC8)`、`RCAP2L (0xCA)`、`RCAP2H (0xCB)`、`TL2 (0xCC)`、`TH2 (0xCD)`，以及 `IE.ET2 (0x20)`、`IP.PT2 (0x20)`。
  2. 在 `timers.rs` 实现 Timer 2 惰性同步：16 位自动重装模式（`CP/RL2=0`）、波特率发生器模式（`RCLK=1` 或 `TCLK=1`，16 分频驱动 UART Mode 1/3）。
  3. 在 `interrupt.rs` 的 `IRQ_TABLE` 接入第 6 个中断源（向量 `0x002B`，标志 `TF2 | EXF2`，需软件清零）。
- **验收标准**：
  - 单元测试覆盖 Timer 2 自动重装定时中断与 Timer 2 作为 UART 115200/9600bps 波特率发生器收发。

### - [x] Task 4.2：补齐定时器与 UART 剩余硬件模式
- **依赖**：Task 1.3, Task 4.1
- **涉及文件**：[timers.rs](../crates/pulse-mcs51/src/timers.rs)、[uart.rs](../crates/pulse-mcs51/src/uart.rs)
- **具体内容**：
  1. **Timer 0 Mode 3**（双 8 位拆分：`TL0` 使用 `TR0/TF0`，`TH0` 借用 `TR1/TF1`）。
  2. **外部脉冲计数模式（`C/T = 1`）**：监听 `P3.4 (T0)` / `P3.5 (T1)` 外部引脚下降沿递增对应计数器并处理溢出置位 `TFx`。
  3. **UART Mode 0 / Mode 2 / Mode 3 完善**：
     - Mode 0（移位寄存器，每字节 8×12 振荡周期 = 8 机器周期）
     - Mode 2（固定波特率：`fosc/64` 或 `SMOD=1` 时 `fosc/32`，11 bit）
     - Mode 3 正确处理 `TB8` / `RB8`；修复 Timer 1 非 Mode 2 驱动 UART 时的溢出推进。
- **验收标准**：
  - 为上述每种模式补充对应核心单元测试，均通过周期数断言。

### - [x] Task 4.3：升级虚拟 LCD1602 与逻辑分析仪控制能力
- **依赖**：Task 2.2, Task 3.1
- **涉及文件**：[lcd1602.ts](../apps/web/src/devices/lcd1602.ts)、[logicAnalyzer.ts](../apps/web/src/devices/logicAnalyzer.ts)、[schema.ts](../apps/web/src/board/schema.ts)、[loader.ts](../apps/web/src/board/loader.ts)、[App.tsx](../apps/web/src/App.tsx)
- **具体内容**：
  1. **LCD1602 兼容真实教材代码**：
     - 支持 `RW=1, RS=0` 读状态字（返回 `BF=0` 与当前地址，回写数据端口外部输入使常见 `while(LCD_Busy())` 不会死循环）。
     - 支持 4-bit 接口模式（`Function Set` 命令 `0x28`）、CGRAM 8 个自定义 5×8 字符点阵渲染、以及 `RS/RW/E` 分布在任意不同端口（放宽 `schema.ts` 同端口限制）。
  2. **逻辑分析仪交互增强**：
     - 为逻辑分析仪添加轻量控制条（绑定到画布外设上方或侧边栏）：通道触发选择（`P?.0..7`）、触发边沿（上升/下降沿）、单次触发 Arm / 冻结 / 恢复、时间窗口缩放按钮、以及鼠标悬停十字光标显示周期差 `Δcycles / Δms`。
- **验收标准**：
  - 使用带"读忙标志判忙"和 4-bit 初始化的典型 51 LCD1602 固件能正常清屏和显示字符。
  - 在逻辑分析仪上设置 `P1.0` 下降沿单次触发，命中后波形自动冻结且鼠标悬停可准确读出高/低电平脉宽。

### - [x] Task 4.4：扩展 `board.json` 常用 51 交互外设
- **依赖**：Task 1.4, Task 2.2
- **涉及文件**：[schema.ts](../apps/web/src/board/schema.ts)、[loader.ts](../apps/web/src/board/loader.ts)、[classic-stc89c52.board.json](../apps/web/src/board/classic-stc89c52.board.json)、`apps/web/src/devices/`（新增外设类）
- **具体内容**：
  1. **独立按键组 (`push-buttons`)**：支持绑定任意引脚数组（例如 `["P3.2", "P3.3", "P3.4", "P3.5"]`），低电平有效，按下拉低对应引脚（可直接触发 `INT0`/`INT1` 外部中断或 `T0/T1` 计数），注意与同端口其他外设按位做线与合并而非覆盖整端口 `external_in`。
  2. **拨码开关 (`dip-switch`)**：8 位或 4 位保持型开关，适合测试引脚读取与条件分支。
  3. **有源/无源蜂鸣器 (`buzzer`)**：绑定单引脚，基于 `PinChange` 频率/占空比通过 Web Audio API 发声（默认静音按钮开关防打扰）。
  4. 更新预设板卡并提供清晰的引脚丝印标注。
- **验收标准**：
  - 按下绑定到 `P3.2` 的独立按键，触发 8051 `INT0` 中断 ISR；多外设共用端口不同位时互不覆盖电平。

---

## M5：CLI 扩展、工程 CI 与文档对齐

### - [x] Task 5.1：增强 `pulse51-cli` 无头运行能力与 HEX 加载器
- **依赖**：Task 1.5
- **涉及文件**：[crates/pulse51-cli/src/main.rs](../crates/pulse51-cli/src/main.rs)、[firmware.rs](../crates/pulse-core/src/firmware.rs)
- **具体内容**：
  1. `pulse51-cli` 增加两个实用子命令：
     - `pulse51-cli run <fw.c|fw.ihx> [--max-cycles N] [--uart-rx "..."]`：无头运行到 `while(1)` 或周期上限，输出串口 TX 文本、最终寄存器、`P0..P3` 电平与耗时，便于脚本化测试。
     - `pulse51-cli disasm <fw.ihx> [start_hex] [count]`：命令行快速反汇编检查。
  2. `loader.rs` 补充 Intel HEX 扩展段/线性地址记录（`02`/`04`）校验，并显式测试空行、小写十六进制、校验和错误与越界错误。
- **验收标准**：
  - `cargo run -p pulse51-cli -- run tests/firmware/uart_echo.c --uart-rx "hi"` 正常打印回显内容并返回退出码 `0`。

### - [x] Task 5.2：补齐 GitHub Actions CI 并同步全部文档
- **依赖**：M1–M4 全部任务
- **涉及文件**：`.github/workflows/ci.yml`（新建）、[README.md](../README.md)、`docs/` 下相关文档
- **具体内容**：
  1. 新增 CI 工作流，自动执行：
     - `cargo test --workspace` & `cargo clippy --workspace -- -D warnings`
     - `wasm-pack build crates/pulse51-wasm --target web`
     - `pnpm --filter @pulse51/web build` + TypeScript `tsc --noEmit`
     - 可选 job：安装 `sdcc` + `ucsim` 自动跑 `tests/firmware/*.c` 全量差分测试。
  2. 按 [AGENTS.md](../AGENTS.md) 约定同步更新 `docs/opcodes.md`、`docs/wire.md`、`docs/debug.md`、`docs/web.md`、`docs/desktop.md`、`docs/cli.md`、`docs/examples.md` 与 `README.md`（含测试徽章与功能清单）。
- **验收标准**：
  - 本地复现 CI 全部命令均退出码为 0，文档中所有命令和特性描述与实际代码 100% 匹配。

---

## 建议执行策略

- **最小可用版本（MVP）**：完成 **M1 + M2 + M3 (Task 3.1~3.5)** 后，Pulse51 就已经是一个真正可用、能跑真实 8051 固件且具备完整调试与串口交互体验的仿真器。
- **可并行推进**：在实施 M1（纯 Rust 核心）的同时，Task 2.1（合并 Web/Desktop 工程结构）可以独立先行。
