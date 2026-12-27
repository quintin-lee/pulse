# Pulse 架构设计文档

## 1. 总览

Pulse 是一个用 Rust 编写的 **核心零外部依赖**、**WASM 友好**（核心 crate 无第三方依赖）的多架构微控制器循环准确仿真平台，采用 **双引擎分层架构**：

```
┌────────────────────────────────────────────────────────────────────┐
│                    应用层 (WASM / Tauri / Web / CLI)                │
├────────────────────────────────────────────────────────────────────┤
│              pulse-wasm / pulse-cli / apps/desktop             │
├────────────────────────────────────────────────────────────────────┤
│           pulse-sim (统一 Simulator 门面 & 28 款 MCU 注册表)       │
├──────────────┬───────────────┬──────────────┬───────────┬──────────┤
│ pulse-mcs51  │ pulse-arm-cm  │ pulse-riscv  │pulse-debug│qemu-bridge│
│(8051/STC 14款)│(M0/M0+/3/4F/7F)│(ESP32-C3 RV32)│(ELF/DWARF)│(ESP32/S3) │
├──────────────┴───────────────┴──────────────┴───────────┴──────────┤
│      pulse-core (McuCore / SimSession / Wire v2 / Scheduler / I2C) │
└────────────────────────────────────────────────────────────────────┘
```

## 2. 核心模块

### 2.1 `McuProfile` / `McuCore` / `Simulator` 与 `Mcu` (`arch.rs`, `machine.rs`, `mcu_profile.rs`, `cpu.rs`)

Pulse 通过三层解耦支持多 MCU 变体与多指令集架构扩展：

- **声明式型号注册表（`crates/pulse-sim/src/mcu_profile.rs` 汇总各内核静态表）**：静态注册表 `MCU_PROFILES` 作为前后端唯一事实来源（Single Source of Truth），描述芯片的架构（`McuArch`）、运行引擎（`RuntimeEngine`：`RustNative` / `Qemu`）、时钟分频（`ClockMode`：`12T`/`6T`/`1T`）、存储基址与容量（`flash_base` / `ram_base` / `rom_size` / `iram_size` / `xram_size` / `has_external_bus`）、按架构特化的硬件特性枚举（`ArchFeatures`：`Mcs51`/`ArmCm`/`Riscv32`/`Xtensa`）与扩展 SFR 表（`extra_sfrs`），并提供零外部依赖的 `to_json()` / `profiles_json()`。
  - 目前共内置 **28 款**型号：
    - **MCS-51（14 款，`pulse-mcs51`）**：`stc89c51rc`、`stc89c52rc`（12T，默认）、`stc89c52rc-6t`（6T）、`stc89c516rdp`、`stc90c516rdp`、`at89c51`、`at89c52`、`stc12c2052ad`（1T）、`stc12c5a60s2`（1T）、`stc15f2k60s2`（1T）、`stc8a8k64d4`（1T）、`stc8g1k08`（1T）、`stc8h8k64u`（1T）、`generic-8052`。
    - **ARM Cortex-M（11 款，`pulse-arm-cm`）**：`stm32c031c6t6`（M0+，48MHz）、`stm32f030`（M0，48MHz）、`stm32g071rbt6`（M0+，64MHz）、`stm32f103c8t6`（M3，72MHz）、`stm32f103zet6`（M3 高密度，72MHz）、`stm32f401ccu6`（M4F，84MHz）、`stm32f411ceu6`（M4F，100MHz）、`stm32f407zet6`（M4F，168MHz，64KB CCM RAM）、`stm32l476rgt6`（M4F，80MHz，32KB SRAM2）、`stm32h743vit6`（M7F，480MHz，512KB AXI SRAM + 64KB ITCM，单精度 FPU FPv4-SP 兼容）、`stm32wb55rgv6`（M4F，64MHz，IPCC/HSEM 虚拟 CPU2 BLE 桩）。
    - **RISC-V（1 款，`pulse-riscv`）**：`esp32-c3`（RV32IMC，160MHz）。
    - **Xtensa QEMU（2 款，`pulse-sim/src/xtensa_profiles.rs` + `pulse-qemu-bridge`）**：`esp32-devkitc-v4`（LX6）、`esp32-s3-devkitc`（LX7）。
  - 兼容旧版别名（如 `"8051"` → `at89c51`、`"8052"` / `"stc89c52"` → `stc89c52rc`、`"stc15"` → `stc15f2k60s2`、`"bluepill"` → `stm32f103c8t6`、`"stm32f4"` → `stm32f407zet6`、`"mcs51"` → `generic-8052`）。
- **架构无关抽象（`crates/pulse-core/src/machine.rs` 与 `crates/pulse-sim/src/machine.rs`）**：
  - `McuCore`（32 位地址与寄存器抽象）与 `SimSession`（同时适配同步 Rust 内核与异步 QEMU 会话）收口了复位、统一 `FirmwareImage`（`.ihx`/`.elf`/`.bin`/`esp-flash`）加载、周期执行、源码单步、断点/观察点、引脚与键盘输入、UART 注入、内存/MMIO 读写、调用栈与局部变量读取、反汇编及 Wire v2 帧打包。
  - 前端 `apps/web/src/backend/index.ts` 将 `SimulatorBackend` 拆分为 `SimEngineBackend`、`DebugBackend`、`DesktopToolchainBackend`、`QemuRuntimeBackend` 四个组合领域接口，叶子面板仅依赖最小能力子集。
  - `Simulator` 门面持有 `Box<dyn McuCore + Send>` 及 `DebugMap`，使 `pulse-wasm`、`pulse-cli` 与 `apps/desktop/src-tauri` 彻底与具体 CPU 结构体解耦，并支持 `select_mcu(model_id)` 保留当前固件或总线器件热切换型号。
- **扩展新 MCU 指南**：
  - **新增同族衍生芯片**：仅需在对应内核的 `profiles.rs` 追加静态 `McuProfile` 并汇总进 `MCU_PROFILES`，无需改动 WASM / Tauri / 前端逻辑即可自动出现在界面选择弹窗与 CLI。
  - **新增全新架构**：在 `McuArch` 增加枚举分支，为新核结构体实现 `McuCore` trait 并在 `pulse-sim` 注册实例化即可。

### 2.1.1 `Mcu` (`crates/pulse-mcs51/src/cpu.rs`)

8051 CPU 状态机的核心结构体，持有所有寄存器、内存、SFR 及定时器状态。

**关键字段：**
- `pc: u16` — 程序计数器
- `total_cycles: u64` — 累计机器周期（从复位开始）
- `next_event_cycle: u64` — 下一个需要同步外设的周期点
- `rom: [u8; 65536]` — 64KB 代码 ROM
- `iram: [u8; 256]` — 内部 RAM
- `sfr: [u8; 128]` — 特殊功能寄存器 (0x80–0xFF)
- `ports: [PortState; 4]` — P0–P3 端口状态
- `timer0` / `timer1` — 定时器状态机
- `uart` — UART 状态机
- `interrupt` — 两级中断控制器
- `events: EventV2Buffer` — Wire v2 通用事件缓冲区 (PinChange / UartTx / BreakpointHit 等)
- `breakpoints: [bool; 65536]` — PC 断点位图

**主要方法：**
- `step() -> u8` — 执行一条指令，返回消耗的机器周期
- `run_cycles(budget: u64) -> RunStatus` — 帧批处理，在周期预算内执行多条指令
- `step_source(dbg, mode, max_ins) -> RunStatus` — C 源码级单步 (步入/步过/跳出)
- `load_firmware(image: FirmwareImage) -> Result<usize, FirmwareError>` — 统一固件加载（`load_hex` 为 Intel HEX 快捷入口）
- `read_sfr(addr) -> u8` / `write_sfr(addr, val)` — 带定时器同步与型号特性感知（如 `AT89C51` 禁用 Timer 2、`STC12` 支持 `AUXR` 分频与 `AUXR1.DPS` 双 DPTR 切换）的 SFR 访问
- `peek_sfr(addr) -> u8` — 无副作用的 SFR 只读 (调试器专用)

### 2.2 操作码分派表 (`opcodes.rs`)

使用 **const generics + `macro_rules!`** 实现 255 条指令的零运行时开销分派：

```
bind_rn!      (8× Rn 寄存器寻址)
bind_ri!      (2× @Ri 间接寻址)
bind_alu_family!  (12 族 ALU: ADD/ADDC/SUBB/ORL/ANL/XRL 等)
bind_page_ops!  (8× AJMP/ACALL 页码跳转)
```

每条指令编译为 `op_XXX::<ALU_OP, N>` 单态化函数，LLVM 消除 `match OP` 分支，性能等同于手写 255 个函数。

### 2.3 惰性同步定时器 (`timers.rs`)

- **Timer 0 / Timer 1** 支持 4 种工作模式 (Mode 0–3)
- **Timer 2（8052）** 支持 16 位自动重装（`CP/RL=0`，`RCAP2` 重装值）与 16 位连续计数/捕获（`CP/RL=1`）模式，支持 `P1.0 (T2)` 外部脉冲计数（`C/T2=1`）和 `P1.1 (T2EX)` 下降沿捕获/重载（`EXEN2=1`，置 `EXF2`），并可作为 UART 波特率发生器（`TCLK`/`RCLK`）
- **惰性同步**：`sync_timers()` 仅在溢出、SFR 读写或 `next_event_cycle` 到达时调用
- Timer 1 可作为 UART 波特率发生器 (ET1=0 时跳过逐溢出唤醒，直接批量推进到字节完成点)
- Timer 2 溢出仅在 ET2=1 时按逐次唤醒；作为波特率发生器（TCLK|RCLK=1 且 ET2=0）时由 `cycles_until_uart_event` 接管

### 2.4 两级/四级中断控制器与省电模式 (`interrupt.rs` & `cpu.rs`)

- **IE (Interrupt Enable)** — 全局中断允许 + 各中断源屏蔽
- **IP / IPH (Interrupt Priority)** — 标准型号支持 2 级优先级，启用 `has_auxr` 的 STC89/STC12 型号支持由 `(IPH.bit, IP.bit)` 组合的 4 级中断优先级嵌套抢占（`irq_active_mask` 低 4 位跟踪各活跃级，`RETI` 自动清除最高活跃级）
- **`irq_delay` 标志** — 指令执行后的一个机器周期内不响应新中断 (8051 标准行为)
- **PCON 空闲 (`IDL=0x01`) / 掉电 (`PD=0x02`) 模式**：`IDL` 期间停止取指并由定时器/使能中断唤醒；`PD` 期间停止取指与主时钟外设，仅外部中断 `INT0`/`INT1` 可唤醒并自动清零 `PD`/`IDL`
- 中断向量表固定地址 (0x0003, 0x000B, 0x0013, 0x001B, 0x0023, 0x002B)
- 第 6 个中断源 **Timer 2（8052，向量 0x002B，使能位 ET2=IE.5=0x20，优先级 PT2=IP.5=0x20）**，标志 `TF2`/`EXF2` 需软件清零（进入 ISR 时不自动清零）

### 2.5 UART (`uart.rs`)

- **SBUF 物理双缓冲**：写 → TX 移位寄存器，读 → RX 闩锁，`sfr[0x99]` 从不共享
- **64B RX FIFO**：零堆分配，固定大小环形缓冲
- **全模式支持**：
  - Mode 0（移位寄存器）：128 机器周期/字节，`rx_fixed_rem`/`tx_fixed_rem` 直接推进，无定时器依赖
  - Mode 2（固定波特率）：11 bit × (SMOD?16:32) 机器周期，固定周期路径
  - Mode 1/3（UART）：Timer 1（Mode 2 自动重装）或 8052 Timer 2（`TCLK`/`RCLK`）驱动，`rx_ovf_rem`/`tx_ovf_rem` 记录剩余溢出次数
- **Timer 1 / Timer 2 波特率发生器**：溢出计数 × 周期直接跳到字节完成点，无需轮询；8052 Timer 2（`TCLK`/`RCLK`）以 16 位周期驱动 UART Mode 1/3
- **`rx_fixed_rem` / `tx_fixed_rem`**：Mode 0/2 固定周期字节完成时倒计时器，`sync_timers` 中扣减
- API：`uart_on_timer1_overflows()`、`cycles_until_uart_event()`（同时处理 Timer 1 Mode 2 与 8052 Timer 2 两种时钟源）、`uart_start_tx/uart_inject_rx/uart_try_start_rx`

### 2.6 定时器 (`timers.rs`)

- **惰性结算（lazy sync）**：`sync_timers` 仅在事件前批量推进，避免每周期逐 tick
- **Timer 0/1**：`is_timer_running` 检查 TR/TMOD；`is_timer2_running` 检查 TR2/T2C
- **Timer 0 Mode 3**（双 8 位拆分）：TL0 由 TR0/TF0 驱动（独立 8 位）；TH0 借用 TR1/TF1 作为独立 8 位定时器；`sync_timers` 中 TH0 推进逻辑独立于 T0 的 TR0 门控
- **外部脉冲计数（C/T=1）**：P3.4 下降沿递增 T0，P3.5 下降沿递增 T1；按模式宽度处理溢出（13-bit Mode 0，16-bit Mode 1，8-bit Mode 3 仅 T0）；`update_ext_pulse_counters` 只读取 `prev_int_pins`，不提交（提交由 `update_ext_interrupts` 统一负责）
- **Timer 2（8052）**：16 位自动重装（CP/RL=0）、16 位连续计数/捕获（CP/RL=1）、`P1.0 (T2)` 外部计数（`C/T2=1`）与 `P1.1 (T2EX)` 下降沿捕获/重载（`EXEN2=1`）；T2 波特率发生器模式（TCLK/RCLK=1）由 `is_timer2_baud_gen` 判断
- **看门狗定时器 (`WDT_CONTR`)**：支持 `STC89` (`0xE1`) 与 `STC12` (`0xC1`)，实现 `EN_WDT` 硬件锁存、`CLR_WDT` 喂狗自清零、`IDLE_WDT` 空闲门控、`PS` 分频系数及超时整机复位并置位 `WDT_FLAG`
- **`recalc_next_event_cycle`**：取所有定时器溢出、UART 事件与看门狗超时的最近唤醒点，避免无谓唤醒

### 2.7 内存与端口 (`crates/pulse-mcs51/src/memory.rs`)

- **IRAM 256B**：0x00–0x7F 直接寻址，0x80–0xFF 为 SFR 映射区
- **PortState**：`latch` (输出闩锁) + `external_in` (外部输入) + `bus_in` (总线器件线与拉低掩码) + `keypad_mask` (矩阵键盘)
- **`read_pin()`**：瞬时引脚电平计算 (`latch & external_in & bus_in` 再叠加矩阵键盘线与)，支持矩阵键盘双向扫描 (行扫描/线翻转)
- **`keypad_mask`**：bit (r*4+c)==1 表示第 r 行第 c 列按键按下

### 2.8 反汇编器 (`crates/pulse-mcs51/src/disasm.rs`)

- `disasm_at(rom, addr) -> DisasmLine` — 单条指令解码
- `disasm_window(rom, start_pc, count) -> Vec<DisasmLine>` — 批量解码
- `disasm_window_tsv(...) -> String` — TSV 文本导出 (供 WASM/Tauri)
- 处理 8051 特殊编码：`0x85` MOV 操作数反转、11 位页跳转、相对跳转、SFR/位符号名

### 2.9 二进制 Wire 协议 (`crates/pulse-mcs51/src/wire.rs` & `crates/pulse-core/src/wire.rs`)

- **Wire v2（全架构统一 `"P2"`）**：32B 公共头 + 自描述 TLV 段（`CoreRegsMcs51`/ARM/RISC-V/Xtensa 核心寄存器、`GpioSnapshot`、`NetStatus`）+ 12B/条 `EventV2`（`PinChange`/`UartTx`/`BreakpointHit`/`I2cTx`/`SpiXfer`/`PwmDuty`/`WifiEvent`/`Fault`）。
- 零 JSON 序列化，WASM 与 Tauri 共用同一套前端解码器（详见 [docs/wire.md](./wire.md)）。

### 2.10 源码级调试与调用栈 (`crates/pulse-core/src/debug_map.rs` & `crates/pulse-debug/`)

- **8051 (SDCC `.cdb`)**：`DebugMap::parse_cdb(cdb)` 解析行号、全局与文件作用域静态变量、`S:L` 寄存器/IRAM/XRAM 局部变量与函数边界。
- **32 位 ELF32 + DWARF v2–v5 (`crates/pulse-debug/`)**：解析 `.symtab`、`.debug_line` / `.debug_line_str` / `.debug_str` 与 `.debug_info` / `.debug_abbrev` 局部变量描述。
- **多架构调试能力**：`lookup_pc(pc)`、`addr_for_line(file, line)`、`SourceStepMode::Into/Over/Out`、多架构栈回溯（`get_call_stack_tsv`）与栈帧局部变量求值（`get_frame_locals_tsv`）。

### 2.11 外部总线器件 (`crates/pulse-core/src/bus/` & `i2c_bus.rs`)

> `bus/` 已模块化拆分为 `mod.rs`（`PinRef`、`BusDevice`、`BusSystem` 与共享 1-Wire 阈值/日期工具）、`ds18b20.rs`、`at24c02.rs`、`ds1302.rs`；同时提供零外部依赖的 `pulse-core::gdb_rsp`（`$payload#xx` 校验和与十六进制编解码），由桌面 `gdb_server.rs` 与 `pulse-qemu-bridge/src/gdb.rs` 复用。

前端工作在 ~16ms 帧粒度，无法在单指令窗口内应答 1-Wire / I2C / 3-Wire 双向总线时序；因此这类器件运行在核心 `BusSystem`（8051 GPIO 位模拟）与共享 32 位 `I2cSlaveBus`（STM32/ESP32-C3 硬件 I2C 外设）内：

- 核心通过 `BusPeripheral` 与 `I2cSlave` 开放 Trait、`DeclarativeI2cSlave`/`DeclarativePinDevice` 声明式外设及 `pulse_core::plugin::abi` C-ABI v1 契约支持运行时挂载自定义外设模块，原生端由 `pulse-sim/src/plugin_loader.rs`（纯 `std` FFI `dlopen`/`LoadLibraryW`）加载，详见 [docs/plugins.md](./plugins.md)。

- **零开销门控**：`Mcu::bus_port_mask` 标记挂载器件的端口；未挂载时（`0`）端口读写路径完全不进入 `bus_sync()`。
- **周期精确惰性同步 + Deadline**：当端口锁存器写入、外部输入变化或 CPU 读取挂有器件的端口时触发 `bus_sync()`，根据 `clock_hz` 与 `cycles_per_machine` 把 `total_cycles` 推进为纳秒时间并求值；器件自发引脚事件（如 DS18B20 存在脉冲起止时刻）通过 `bus_deadline` 合并进 `next_event_cycle`，到点自动触发并推送 `PinChange` 事件供逻辑分析仪捕获。
- **内置三类总线器件**：
  - `Ds18b20`（1-Wire 温度传感器）：支持复位/存在脉冲、READ ROM (`0x33`，带 Dallas CRC8)、SKIP ROM (`0xCC`)、MATCH ROM (`0x55`)、CONVERT T (`0x44`，按 9–12 位分辨率模拟最高 750ms 转换时间)、READ/WRITE SCRATCHPAD (`0xBE`/`0x4E`) 与 `temp_mc` 参数调节。
  - `At24c02`（I2C 256B EEPROM）：支持 START/STOP、7 位地址 `0x50|addr` 匹配与 ACK/NACK、字节写、8 字节页内回绕页写、当前地址读/随机读/顺序读，以及 `clear` 清空参数（同时接入 32 位硬件 `I2cSlaveBus`）。
  - `Ds1302`（3-Wire RTC + 31B RAM）：支持 CE/RST 事务、LSB 先行命令字、BCD 秒/分/时（12/24h）/日/月/星期/年、CH 停振位、WP 写保护位、31B RAM 及时钟/RAM 突发模式（`0xBE`/`0xBF`/`0xFE`/`0xFF`），按仿真纳秒时间走时，支持 `epoch` 同步。
- **复位与换核持久化**：EEPROM 内容、RTC 时间/RAM 与传感器温度均属于外部芯片状态，`Simulator::reset()`、`load_firmware()` / `load_hex()` 仅重置总线协议状态机而不丢失数据；`select_mcu()` 切换型号时通过 `take_bus()`/`install_bus()` 将器件完整迁移到新内核。只有再次调用 `set_bus_devices()` 才会重建器件。

### 2.12 ARM Cortex-M 内核 (`crates/pulse-arm-cm/`)

- **处理器核心 (`cpu.rs`, `thumb/`, `fpu.rs`, `regs.rs`, `disasm.rs`)**：`thumb/` 已拆分为 `mod.rs`（异常进出与分发）、`thumb16.rs`（16 位 Thumb 指令）与 `thumb32.rs`（32 位 Thumb-2 指令）；覆盖 ARMv6-M (Cortex-M0 `F0` 与 M0+ `C0`/`G0`)、ARMv7-M (Cortex-M3 `F1`) 与 ARMv7E-M (Cortex-M4F `F4`/`L4`/`WB` 及 Cortex-M7F `H7`)：
  - **ARMv6-M 32 位白名单与 VTOR**：`F0`/`C0`/`G0` 仅放行 `BL`/`MRS`/`MSR`/`DSB`/`DMB`/`ISB`（排除 `CLREX` 等 ARMv7-M 扩展），拦截非法 32 位指令及 `CBZ`/`CBNZ`/`IT`/`UDF` 并升级 HardFault；`F0` 严格遵循 Cortex-M0 规范使 `SCB.VTOR` 为 **RAZ/WI**（读 0、写忽略，向量固定 `flash_base`），`C0`/`G0` 保持可写 `VTOR`。
  - **异常嵌套活动状态、SVC 与 UsageFault**：维护 `active_exceptions` 栈、`NVIC.IABR`、`SCB.SHCSR` 活动位与 `ICSR.RETTOBASE`；`SVC` 受 `PRIMASK`/`FAULTMASK`/`BASEPRI` 与当前活动异常优先级屏蔽，被屏蔽或同/更高优先级内调用时同步升级 HardFault（`HFSR.FORCED=1`，压栈 `svc_pc`）；支持 `UsageFault`（`UNDEFINSTR`/`INVPC`/`NOCP`/`DIVBYZERO`）独立分发与升级，并在 `EXC_RETURN` 非法或嵌套不一致时触发 `UFSR.INVPC`。
- **单精度 FPU 与 `LSPACT` 惰性压栈 (`fpu.rs` & `thumb/mod.rs`)**：支持 `CPACR` (`CP10`/`CP11`) 使能、`S0..S31` / `D0..D15` 别名、`FPSCR` 与单精度 FPv4-SP 指令集；`STM32H743VIT6` 明确为 **单精度 FPU（FPv4-SP 兼容，不支持 FPv5-DP 双精度）**，与 F4/L4/WB 一致暴露 `MVFR0=0x1011_0021`、`MVFR1=0x1100_0011`、`MVFR2=0x0000_0000`，双精度运算触发 `UsageFault(UNDEFINSTR)`。异常入口在 `FPCCR.LSPEN == 1` 时模拟 **LSPACT** 延迟写回与 `FPCAR` 记录。
- **片上外设与存储 (`periph/`)**：以 `Stm32Variant` 正交属性方法（`is_cortex_m0_class`/`has_vtor`/`has_fpu`/`has_mpu`/`uses_v2_comm`/`uses_moder_gpio`/`uses_f4_dma`/`uses_f4_rcc_layout`/`uses_f4_pwr_flash`）与 profile 级 `caps: u64` 能力掩码统一覆盖 F0/F1/F4/C0/G0/L4/H7/WB 全部 11 款芯片（含 `C0`/`G0` IOPORT GPIO/DMAMUX/UCPD1、`L4` SRAM2/LPUART1/QSPI、`H7` AXI SRAM/ITCM/AHB4 GPIO/ETH/DCMI/SDMMC1/FDCAN1-2，已移除未映射的 `CAP_FSMC`、`WB55` IPCC/HSEM 虚拟 CPU2 BLE 桩及 `L4`/`H7`/`WB` 的 `MPU`/`DWT`/`ITM`/`CoreDebug` 映射），并按 `uses_v2_comm()` 统一处理 `ADC.CHSELR`。
- **DMA 周期级时序 (`dma_cycle_accurate`，默认 false)**：开启后 F1 通道 / F4 流按元素经调度器逐拍推进（`DMA_ELEM_CYCLES`=2 拍/元素），P2P 链式握手改为 deadline 队列（`DMA_P2P_HANDOFF_CYCLES`=2 拍）并保留防环/静默/`NOTIFY_IRQ` 语义。

### 2.13 RISC-V 内核 (`crates/pulse-riscv/`)

- **RV32IMC + CSR (`cpu.rs`)**：支持 RV32I 基本整数集、`M` 乘除法扩展、`C` 16 位压缩指令扩展及 `mstatus`/`mtvec`/`mepc`/`mcause`/`mie`/`mip` 等机器态 CSR。
- **ESP32-C3 片上外设 (`periph.rs`)**：支持 `GPIO` + `IO_MUX` + `GPIO Matrix`、`INTERRUPT_MATRIX` 优先级仲裁、`SYSTIMER`、`TIMG0`（含看门狗写保护解锁）、`UART0`、`USB-Serial-JTAG` 控制台输出、`I2C0`、`SPI2`（GPSPI2）、`LEDC` PWM 与 `ADC`。

## 3. 运行模型

### 3.1 帧批处理 (Frame-Batched Run Loop)

WASM Worker / Tauri 后端每帧调用 `run_cycles(budget)`，其中：

```
budget = dtMs × clockHz / 12   (8051 每条指令最少 12 个时钟周期)
```

在预算内执行多条 `step()`，遇到断点或预算耗尽立即返回 `RunStatus`，打包为二进制帧发回前端。

### 3.2 惰性同步时序

外设状态 (定时器、UART) 不是每条指令都更新，而是：

1. `next_event_cycle` 记录下一个需要同步的周期
2. 当 `total_cycles >= next_event_cycle` 时调用 `service_peripherals()` → `sync_timers()`
3. SFR 读/写时自动同步到当前周期，确保调试器读取一致值

### 3.3 中断时序

```
取指 → 译码 → 执行 → 累加周期 → (若达到 next_event_cycle) 同步外设
                                     → 检查中断 (irq_delay=false 时)
```

中断响应在指令边界处理，`RETI` 清除活跃中断状态并恢复 PC。

## 4. 关键设计决策

| 决策 | 理由 |
|------|------|
| `read_sfr` 取 `&mut self` | 允许读取 SFR 时同步定时器，保证一致性 |
| `peek_sfr` 是 const | 调试器/反汇编器无副作用读取 |
| const generics + macro_rules! | 无 `paste` 宏，LLVM 消除分支，单态化性能最优 |
| 惰性同步定时器 | 避免每条指令检查定时器溢出，提升仿真性能 |
| 二进制 wire 协议 | 零 JSON 开销，WASM Transferable ArrayBuffer 零拷贝 |
| SBUF 物理双缓冲 | TX 写入和 RX 读取互不干扰，硬件行为精确还原 |
| 基于 SP 的源码单步 | 8051 LCALL/RET 的 SP ±2 特性，<30 行代码实现步入/步过/跳出 |
| 适配层共享纯函数收敛于 `pulse-core` | 固件格式推断 `FirmwareImage::from_path_bytes`、默认 TFT 引脚 `SpiTftBinding::default_for` 与插件参数分隔 `plugin::split_plugin_spec` 单点维护，CLI/MCP/WASM 只做传输 |

## 5. 依赖关系与多架构工作区

```
pulse-core (零第三方依赖: McuCore / SimSession / Wire v2 / EventScheduler / I2C Bus)
  ├── pulse-mcs51 (8051/STC89/STC90/AT89/STC12/STC15/STC8，14 款型号，零外部依赖)
  ├── pulse-arm-cm (STM32 C0/F0/G0/F1/F4/L4/H7/WB 11 款型号，含单精度 FPv4-SP 兼容 FPU，零外部依赖)
  ├── pulse-riscv (ESP32-C3 RV32IMC + 最小 HAL 外设，零外部依赖)
  ├── pulse-debug (ELF32 + DWARF v2–v5 .debug_line/.debug_info/.debug_abbrev + .symtab，零外部依赖)
  ├── pulse-qemu-bridge (桌面端 Espressif QEMU QMP/GDB/UART/OpenETH+SLiRP 桥接与下载托管)
  └── pulse-sim (多架构门面与 28 款 MCU_PROFILES 注册表，零外部依赖)
        ├── pulse-wasm (wasm-bindgen 0.2)
        ├── pulse-cli (差分测试 / 多架构无头运行 / 反汇编 / mcus 查询 / 交互式调试器 debug)
        └── apps/desktop/src-tauri (tauri, notify, serde, pulse-qemu-bridge, gdb_server, toolchain)
              └── apps/web (Vite, Preact, TypeScript, Three.js 3D 视图, 零依赖积木编程、内置 8051 直译器、32 位浏览器直跑器、少儿课堂闯关与分享, Vitest)
```

详见多架构演进完整说明：[docs/multi-arch-design.md](./multi-arch-design.md)。

## 6. 测试策略

- **单元测试（Rust 494 个 + Web 45 个测试套件（229 个用例） + Playwright E2E 34 个用例）**：
  - 8051（255 指令、定时器/Timer2、UART、4 级中断、外部总线器件、反汇编、`.cdb` 源码单步与局部变量）
  - ARM Cortex-M0/M0+/M3/M4F/M7F（ARMv6-M 32 位白名单与非法指令、F0 VTOR RAZ/WI 与 M0+ 可写 VTOR、Thumb-1/2、NVIC/`BASEPRI`/SVC 屏蔽升级/嵌套异常活动态/UsageFault 升级、单精度 FPU + `FPCCR.LSPACT` 与 H7 双精度拒绝、11 款 `caps`/FPU/MMIO 一致性校验、5 新系列组合外设测试与 10 份裸机 C E2E 固件）
  - RISC-V RV32IMC（ESP32-C3 ALU/M/C/CSR/SYSTIMER/TIMG0/GPIO/UART0/USB-JTAG/I2C0/SPI2/LEDC/ADC/WFI）
  - `pulse-debug` ELF/DWARF（`.debug_line` / `.debug_info` / 调用栈与局部变量）、`pulse-qemu-bridge`（SHA-256、Flash 合成、Mock QMP/GDB RSP、按架构探测与下载清单、虚拟 Wi-Fi 控制通道）
  - 多架构集成校验：`crates/pulse-sim/tests/example_firmwares.rs` & `mcu_profiles.rs`、`crates/pulse-cli/tests/cli_multi_arch.rs`
- **差分测试**：`pulse-cli diff` 与 `s51`/`ucsim_51` 逐指令比对寄存器与周期；`pulse-cli diff-qemu` 与 `qemu-system-arm` 逐指令比对 Cortex-M3/M4F 寄存器与标志位
- **确定性回放**：`pulse-cli replay` 逐帧抽取 Wire v2 FNV-1a 摘要形成回放指纹，`--repeat` 验证同输入同输出、`--baseline` 与 `tests/firmware/replay/` 黄金基线比对（8051/STM32F030/STM32F407/ESP32-C3）
- **低噪声脚本回归**：`./scripts/verify.sh` / `./scripts/test.sh all` / `./scripts/check.sh`（覆盖 `cargo fmt`/`clippy`/`test`、Web `tsc --noEmit` 与 Vitest，以及 Vite/Tauri 生产构建）