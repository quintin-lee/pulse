# Pulse 变更日志

本文档记录了 Pulse 项目的所有显著变更。

## [Unreleased]

## [v0.3.0] — 2026-12-21

### 功能（图形化积木编程、少儿编程课堂、创客外设、工作台交互与 CLI 调试器）
- **blocks / compiler**: 新增完整图形化积木 AST、板卡上下文感知筛选、多架构 C 生成器（8051/SDCC、STM32 ARM-CM、ESP32-C3 RV32IMC）与零依赖离线 8051 直译器（升级至 16 位有符号整数、24 个 IRAM 变量、乘除模/逻辑/移位、子程序、4 位数码管扫描、无源蜂鸣器音符与校准延时、`.cdb` 行号映射/断点/变量观察）；新增 32 位浏览器直跑器（TFT/OLED/WS2812/ADC/红绿灯/舵机/环境传感器直驱）；内置 21 套分组积木模板，覆盖 LED 图案、8×8 点阵画板、音符试听、RGB/WS2812 色板、TFT 彩屏与 CST816S 触控、DS18B20/AT24C02/DS1302/编码器/74HC595/电机/键盘、`for_range`/`break`/`continue`/`random_range`/`map_range`/`wait_until`、积木禁用、跨槽位复制粘贴、批量折叠与 `.pulseblocks.json` 导入导出
- **classroom / lessons**: 新增少儿教学模式（`?mode=kids|classroom`）、明亮护眼高对比主题与投影大字号开关；新增慢动作积木追踪（联动 2D 器件高亮与变量变更 Diff）、平板触控拖拽（`⋮⋮`）与多作品本地草稿本；新增 8 关互动闯关课（含锁定填空题、阶梯提示与确定性离线自动批改器）、离线 URL Hash (`#share=`) 与零依赖 GF(256) Reed-Solomon SVG 二维码作品分享、蜂鸣器静音提示与少儿友好中文错误诊断
- **devices / presets**: 新增 3 类少儿创客 2D/3D 外设——红绿灯（`traffic-light`）、SG90 舵机（`servo-sg90`，支持 500–2500μs PWM 脉宽解码与 32 位直驱）与光/声/距离环境传感器（`env-sensor`），总计 23 类注册外设；新增 `kids-starter-board` 与 `kids-maker-board` 2 套少儿预设板卡（总计 20 套预设）
- **web / ux**: 精简顶部工具栏、新增可搜索下拉选择器、命令面板（`Ctrl/Cmd+K` / `?`）、Toast 通知栈、2D 外设反向高亮联动、工作台布局缩放持久化与统一多文件拖拽导入
- **cli**: 新增多架构交互式调试器 REPL（`pulse-cli debug`），支持 8051/STM32/ESP32-C3 断点管理、单步/步过/跳出、寄存器与内存/反汇编检视及源码位置显示

### 文档与测试
- 新增 `docs/classroom.md` 少儿教学与课堂指南，同步更新 `docs/web.md`、`docs/cli.md`、`docs/examples.md`、`docs/desktop.md`、`docs/architecture.md`、`docs/multi-arch-design.md`、`README.md` 与 `AGENTS.md`
- 自动化测试扩展至 **461 项**（Rust 工作空间 323 个 + Web Vitest 27 个套件 138 个用例）

## [v0.2.0] — 2026-12-21

### 功能（彩屏 TFT LCD、DMA/GDMA、触摸、协议解码、工程打包、CLI 截图与外设扩展）
- **core / display**: 新增零外部依赖 MIPI-DCS 彩色 TFT LCD 控制器 `MipiDcsDisplay`，支持 `ST7789`、`ILI9341`、`ST7735`、`GC9A01`（含 RGB565/RGB666、MADCTL 旋转/镜像/BGR、反色、硬件垂直滚动 `VSCRDEF`/`VSCRSADD`/`NORON` 与脏矩形增量导出）；共享 32 位 `I2cSlaveBus` 新增 `CST816S`（`0x15`）电容触摸屏控制器
- **arm-cm**: 新增 STM32 `SPI2`（`0x4000_3800`）、`TIM4`（`0x4000_0800`）、`USART3`（`0x4000_4800`）、`RTC`（`0x4000_2800`，支持 F1 秒计数与 F4 BCD `TR`/`DR`）、STM32F407 `FSMC` Bank1 NE4 16-bit 8080 彩屏并口（`0x6C00_0000`/`0x6C00_0080`）与 8-Stream `DMA2`（`0x4002_6400`，支持 Mem2Periph/Mem2Mem 高速刷屏）；支持 `SPI1`/`SPI2`/`DMA1`/`DMA2`/`FSMC` 驱动彩屏
- **riscv**: 新增 ESP32-C3 `GPSPI2`、`GDMA` 通道 0（`0x6003_F000`）`lldesc_t` 描述符链表刷屏、`UART1`（`0x6001_0000`）与 `RMT` 通道 0（`0x6001_6000`）WS2812 脉冲解码支持，并确保外设（I2C 从机、TFT 显示）在 `reset()` 期间保持挂载
- **web / 2D & 3D**: 新增 2D/3D `tft-lcd` 外设（30 FPS 脏矩形同步、2D 像素坐标与 `RGB565` 取色器、PNG 截图、**2D/3D 统一 `CST816S` 触摸输入**与 3D 脏帧按需贴图）；逻辑分析仪新增 **UART / I2C / SPI** 协议解码器、**触发后自动暂停**、**解码帧过滤**与 **IEEE 1364 VCD** 导出；新增 **`.pulseproj` 工程一键导出/导入**；SVD 面板补全 `SPI2`/`TIM4`/`DMA2`/`GDMA`；BoardBuilder 新增多架构引脚冲突检测、TFT 控制器下拉联动与选中外设 SVG 飞线预览；新增 4 套彩屏预设与 5 个彩屏/触控演示（总计 18 套预设、28 个示例）
- **cli**: `pulse-cli run` 新增 `--tft <st7789|ili9341|st7735|gc9a01>` 与 `--screenshot <out.ppm>`，支持无头执行彩屏固件并导出零依赖 P6 PPM 帧缓冲图像用于 CI 视觉回归

### 修复与稳固
- **core / debug / arch (P0)**: 修复 DWARF v2–v5（`.debug_line` 操作码 10/11/12、`DW_FORM_indirect`/`strx3`/`addrx1..4`、v5 skeleton/split `dwo_id`）、`ElfMachine::Xtensa` 符号空间分类、Intel HEX 校验和缓冲、`MipiDcsDisplay` 偏移与垂直滚动脏行映射、`Cst816sSlave` 幽灵触摸、ARM-CM `STKALIGN`/`FAULTMASK`/`VECTACTIVE`/`LDREX`/`STREX`/`REV*.W`/非对齐 SRAM/F4 `DMA1`/F1·F4 `I2C1.BUSY` 与非破坏性 `peek32` MMIO 字节写、ESP32-C3 `IO_MUX` 下溢/`INTERRUPT_MATRIX` 偏移/`UART1` RX FIFO/复位保留 `entry_pc`/`C.JAL` 源码单步，以及 MCS-51 6T 芯片 Timer2 与 UART Mode 0/2 波特率缩放
- **qemu-bridge / desktop / gdb / toolchain**: 加固 QEMU 下载（`-fsSL --proto =https`、fail-closed SHA-256、Tar-Slip 符号链接校验与 `StagingGuard`/`WorkDirGuard`）与进程 `Drop` 生命周期，修复 ESP32-S3 GPIO 基址与高位 bank 读取，同步 `qemu_app_data_dir` 与退出取消/watcher 清理；加固 GDB RSP（RLE 展开、64KB 载荷、`target.xml`、`G`/`X`/`M` 长度校验、`vCont` watchpoint 停机与 NAK 重试）；补齐 98 项 ARM 向量表、`dsb; isb`、RV32 `gp` 初始化与 hot-reload 尾部防抖；消除全部生产代码 `.lock().unwrap()`，为 QEMU UART 后台泵增加退出标志与读超时
- **wasm / web / 2D & 3D**: 暴露非破坏性 `WasmSimulator::peek_frame` 并同步桌面端 `wasm-stub`（新增自动同步回归测试）；适配 `ledMatrix`/`sevenSeg4`/`lcd1602` 至 Wire v2 多架构 GPIO，加固 `sim.worker`/`tauriBackend` 生命周期、`Fault`/`QEMU disconnected` 自动暂停与 `boardConfig`/`.pulseproj` 导入校验；优化 3D 按需渲染、`LogicAnalyzerDrawer` 画布与解码节流、`PeripheralSvdPanel` 4B 写顺序及 `vendor-three` 分包
- **cli / reset**: 统一默认 MCU 为 `stc89c52rc`，新增 `--tft-pins` 与 GC9A01 默认 CS，强化 `s51_runner` 错误/退出码与 `trace::diff_traces` 帧长校验；统一三架构 `reset()` 保留外部引脚/按键/ADC 输入
- **refactor / ci / docs**: 提取公共 `WatchpointTable`、`push_json_escaped` 与 `DebugMap::make_call_frame`（修正 `DebugMap::is_empty()` 漏判 `locals`），使用 `BTreeMap`/`BTreeSet` 保证确定性迭代；拆分 `analog_ctrl.rs` 为 `exti`/`adc`/`dma`/`rtc_wdt` 并统一 ARM-CM `decode_addr` 派发表；去重 `find_mcu_profile` 与 5 个重复示例 `.c` 源码；收紧 CI（`clippy --all-targets` + desktop 前端构建）与 `tsconfig`（`noUnusedLocals`/`noUnusedParameters`），补充预设/示例完整性与多架构 2D 外设单测

## [v0.1.0] — 2026-12-20

### 功能（多架构、外设与调试平台）
- **rename**: 将项目品牌、crate 与包名从 `Pulse51`/`pulse51` 统一重命名为 `Pulse`/`pulse`（`pulse51-core` → `pulse-sim`、`pulse51-wasm` → `pulse-wasm`、`pulse51-cli` → `pulse-cli`、`pulse51-desktop` → `pulse-desktop`、`@pulse51/*` → `@pulse/*`、`com.pulse.desktop`）
- **multi-arch**: 拆分 `pulse-core` / `pulse-mcs51` / `pulse-arm-cm` / `pulse-riscv` / `pulse-debug` / `pulse-qemu-bridge` 工作空间，内置 20 款 MCU 型号（14 款 MCS-51 含 8 款新增 STC 型号、3 款 STM32、ESP32-C3 与 QEMU 托管 ESP32/ESP32-S3），升级 `McuCore`/`SimSession` 与 **Wire v2 (`"P2"`)** 自描述二进制协议
- **arm-cm**: 实现 Cortex-M0 (`stm32f030`)、Cortex-M3 (`stm32f103c8t6`) 与 Cortex-M4F (`stm32f407zet6`，512KB Flash / 128KB SRAM / 64KB CCM RAM / GPIOA–I / `BASEPRI` / FPv4-SP 单精度 FPU + `FPCCR.LSPACT` 惰性压栈与 `FPDSCR` 传播），支持 EXTI/ADC1/SPI1/DMA1/IWDG/I2C1 与 Thumb-2 移位/扩展/双字访存/位域指令与反汇编
- **riscv**: 实现 ESP32-C3 RV32IMC、INTC、SYSTIMER、TIMG0、GPIO Matrix、UART0、USB-Serial-JTAG、I2C0、SPI2 (`GPSPI2`)、LEDC PWM 与 ADC，并共享 32 位 I2C 从机总线（`AT24C02` / `LM75`）与数据观察点
- **debug**: 新增 ELF32 与 DWARF v2–v5（`.debug_line` / `.debug_info` / `.debug_abbrev` / `.debug_line_str` / `.debug_str`）解析、多架构 Call Stack 回溯与 SDCC/DWARF 局部变量实时查看、桌面端本地 GDB RSP Server（支持 Z2–Z4 观察点）及 32 位 SVD 外设位域无副作用面板
- **qemu-bridge & desktop**: 集成 Espressif QEMU（Xtensa LX6/LX7 与 RISC-V32）、OpenETH + SLiRP NAT 与 `pulse_wifi_shim` 虚拟 Wi-Fi 控制，新增按架构探测与 SHA-256 校验的应用内下载引导（含进度/取消）、`sdcc`/`arm-none-eabi-gcc`（含 F4 硬浮点标志）/`riscv32-*-gcc` 在线编译，以及 Tauri v2 安装包 `bundle` 配置与应用图标
- **web/examples**: 新增基于 Three.js 按需懒加载的 3D 开发板视图、支持全部 20 类外设的可视化板卡编辑器（含 `oled-ssd1306`/`ws2812-strip`/`adc-pot`）、14 套预设板卡、按架构提示 QEMU 状态的芯片选择弹窗、23 个按需懒加载示例固件（含 `uCos/8051` 与 `stm32f407-explorer-demo`）以及独立 `examples/stm32f407/` 裸机工程
- **cli**: `pulse-cli` 支持多架构 `.elf`/`.bin`/`.ihx`/`.c` 无头 `run`、`disasm`（含 ELF 函数标签与源码行注释）及 `mcus`（支持 `--arch`/`--engine`/`--json` 与详情视图）

### 修复
- **arm-cm / riscv / debug / web**: 修复 `WFI` 在被屏蔽挂起中断上的唤醒、32 位 `Watch` 空间分类与总线读、SDCC 寄存器局部变量去重、`uart_echo_keypad` / `ucos8051` 串口 IRQ 风暴与 LCD DDRAM 寻址、`pulse-cli` 管道退出 `BrokenPipe`，以及 QEMU Xtensa/RISC-V GDB 寄存器包布局

### 性能与工程化
- **web**: 示例固件切换为 `import.meta.glob` 按需懒加载，Three.js 拆分为独立异步 chunk，降低首屏体积
- **scripts**: 重写 `scripts/run.sh` 并新增 `scripts/{verify,lint,wasm}.sh`，默认低噪声静默摘要输出、快速失败与改动范围智能回归，显著降低 Agent 编码 token 消耗

### 功能（早先 8051 源码调试与前端闭环）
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
  - `docs/cli.md`：`pulse-cli` s51 逐指令差分测试工具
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

[Unreleased]: https://github.com/quintin-lee/pulse/compare/v0.3.0...HEAD
[v0.3.0]: https://github.com/quintin-lee/pulse/releases/tag/v0.3.0
[v0.2.0]: https://github.com/quintin-lee/pulse/releases/tag/v0.2.0
[v0.1.0]: https://github.com/quintin-lee/pulse/releases/tag/v0.1.0
[v0.0.1]: https://github.com/quintin-lee/pulse/releases/tag/v0.0.1
