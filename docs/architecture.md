# Pulse51 架构设计文档

## 1. 总览

Pulse51 是一个用 Rust 编写的 8051 微控制器循环准确仿真器，采用 **分层架构**：

```
┌─────────────────────────────────────────────────────────┐
│                   应用层 (WASM / Tauri / Web)            │
├─────────────────────────────────────────────────────────┤
│              pulse51-wasm / pulse51-cli                 │
├─────────────────────────────────────────────────────────┤
│              pulse51-core (核心仿真器)                    │
│  ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐       │
│  │   CPU   │ │ Memory  │ │Timers   │ │  UART   │       │
│  │  Opcode │ │  SFR/IRAM│ │Interrupt│ │  Serial │       │
│  │Dispatch │ │   Port   │ │ Controller│ │ (Timer1)│       │
│  └─────────┘ └─────────┘ └─────────┘ └─────────┘       │
│           Disasm │ Wire │ DebugMap                        │
└─────────────────────────────────────────────────────────┘
```

## 2. 核心模块

### 2.1 `McuProfile` / `McuCore` / `Simulator` 与 `Mcu` (`mcu_profile.rs`, `machine.rs`, `cpu.rs`)

Pulse51 通过三层解耦支持多 MCU 变体及未来新架构扩展：

- **声明式型号注册表 (`mcu_profile.rs`)**：静态注册表 `MCU_PROFILES` 作为前后端唯一事实来源（Single Source of Truth），描述芯片的架构 (`McuArch`)、时钟分频 (`ClockMode`: `12T`/`6T`/`1T`)、内存容量 (`rom_size` / `iram_size` / `xram_size` / `has_external_bus`)、硬件特性开关 (`McuFeatures`: `has_timer2` / `has_upper_iram` / `has_auxr` / `has_1t_timers` / `has_wdt` / `has_dual_dptr`) 与扩展 SFR 表 (`extra_sfrs`)，并提供零外部依赖的 `to_json()` / `profiles_json()`。
  - 目前内置 6 款型号：`stc89c52rc`（12T，默认）、`stc89c52rc-6t`（6T）、`at89c51`（4KB ROM / 128B IRAM / 无 Timer2）、`at89c52`（8KB ROM / 256B IRAM / 含 Timer2）、`stc12c5a60s2`（1T，支持 `AUXR.T0x12`/`T1x12` 分频与 STC12 SFR）及 `generic-8052`（64KB 满配，兼容 `Mcu::new()`）。
  - 兼容旧版 `board.json` 型号别名：`"8051"` → `at89c51`、`"8052"` / `"stc89c52"` → `stc89c52rc`、`"mcs51"` → `generic-8052`。
- **架构无关抽象 (`machine.rs`)**：
  - `McuCore` trait 收口了复位、HEX 加载、周期执行、源码单步、断点、端口输入、UART 注入、内存读写、按型号感知的反汇编与二进制帧打包。
  - `Simulator` 门面持有 `Box<dyn McuCore + Send>` 及调试映射 (`DebugMap`) 与最近加载的 HEX 文本，使 `pulse51-wasm` 与 `apps/desktop/src-tauri` 彻底与具体 CPU 结构体解耦，并支持 `select_mcu(model_id)` 保留当前固件热切换型号。
- **扩展新 MCU 指南**：
  - **新增同族 8051 衍生芯片**：仅需在 `mcu_profile.rs` 中追加一个静态 `McuProfile` 并注册进 `MCU_PROFILES`，无需改动 WASM / Tauri / 前端代码即可自动出现在界面下拉与 CLI。
  - **新增全新架构（如 AVR / STM8 / RISC-V）**：在 `McuArch` 增加枚举分支，为新核结构体实现 `McuCore` trait 并在 `create_mcu_core()` 中分发实例化即可。

### 2.1.1 `Mcu` (`cpu.rs`)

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
- `events: EventRingBuffer` — 事件环形缓冲区 (PinChange / UartTx 等)
- `breakpoints: [bool; 65536]` — PC 断点位图

**主要方法：**
- `step() -> u8` — 执行一条指令，返回消耗的机器周期
- `run_cycles(budget: u64) -> RunStatus` — 帧批处理，在周期预算内执行多条指令
- `step_source(dbg, mode, max_ins) -> RunStatus` — C 源码级单步 (步入/步过/跳出)
- `load_hex(hex: &str) -> Result<usize, HexError>` — 加载 Intel HEX 固件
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

### 2.7 内存与端口 (`memory.rs`)

- **IRAM 256B**：0x00–0x7F 直接寻址，0x80–0xFF 为 SFR 映射区
- **PortState**：`latch` (输出闩锁) + `external_in` (外部输入) + `bus_in` (总线器件线与拉低掩码) + `keypad_mask` (矩阵键盘)
- **`read_pin()`**：瞬时引脚电平计算 (`latch & external_in & bus_in` 再叠加矩阵键盘线与)，支持矩阵键盘双向扫描 (行扫描/线翻转)
- **`keypad_mask`**：bit (r*4+c)==1 表示第 r 行第 c 列按键按下

### 2.7 反汇编器 (`disasm.rs`)

- `disasm_at(rom, addr) -> DisasmLine` — 单条指令解码
- `disasm_window(rom, start_pc, count) -> Vec<DisasmLine>` — 批量解码
- `disasm_window_tsv(...) -> String` — TSV 文本导出 (供 WASM/Tauri)
- 处理 8051 特殊编码：`0x85` MOV 操作数反转、11 位页跳转、相对跳转、SFR/位符号名

### 2.8 二进制 Wire 协议 (`wire.rs`)

- `SNAPSHOT_BYTES = 404` — 固定长度快照
- `pack_frame(mcu, last_status) -> Vec<u8>` — `[404B snapshot | 8*N B event stream]`
- 零 JSON 序列化，WASM 与 Tauri 共用同一布局

### 2.9 C 源码级调试 (`debug_map.rs`)

- `DebugMap::parse_cdb(cdb)` — 解析 SDCC `--debug` 生成的 `.cdb` 文件
- `lookup_pc(pc) -> Option<&SourceLoc>` — PC 反查 C 源码行 (O(log N) 二分)
- `addr_for_line(file, line) -> Option<u16>` — C 行号查断点地址
- `SourceStepMode::Into/Over/Out` — 三种源码级单步，基于 SP ±2 特性实现

### 2.10 外部总线器件 (`bus.rs`)

前端工作在 ~16ms 帧粒度，无法在单指令窗口内应答 1-Wire / I2C / 3-Wire 双向总线时序；因此这类器件运行在核心 `BusSystem` 内：

- **零开销门控**：`Mcu::bus_port_mask` 标记挂载器件的端口；未挂载时（`0`）端口读写路径完全不进入 `bus_sync()`。
- **周期精确惰性同步 + Deadline**：当端口锁存器写入、外部输入变化或 CPU 读取挂有器件的端口时触发 `bus_sync()`，根据 `clock_hz` 与 `cycles_per_machine` 把 `total_cycles` 推进为纳秒时间并求值；器件自发引脚事件（如 DS18B20 存在脉冲起止时刻）通过 `bus_deadline` 合并进 `next_event_cycle`，到点自动触发并推送 `PinChange` 事件供逻辑分析仪捕获。
- **内置三类器件**：
  - `Ds18b20`（1-Wire 温度传感器）：支持复位/存在脉冲、READ ROM (`0x33`，带 Dallas CRC8)、SKIP ROM (`0xCC`)、MATCH ROM (`0x55`)、CONVERT T (`0x44`，按 9–12 位分辨率模拟最高 750ms 转换时间)、READ/WRITE SCRATCHPAD (`0xBE`/`0x4E`) 与 `temp_mc` 参数调节。
  - `At24c02`（I2C 256B EEPROM）：支持 START/STOP、7 位地址 `0x50|addr` 匹配与 ACK/NACK、字节写、8 字节页内回绕页写、当前地址读/随机读/顺序读，以及 `clear` 清空参数。
  - `Ds1302`（3-Wire RTC + 31B RAM）：支持 CE/RST 事务、LSB 先行命令字、BCD 秒/分/时（12/24h）/日/月/星期/年、CH 停振位、WP 写保护位、31B RAM 及时钟/RAM 突发模式（`0xBE`/`0xBF`/`0xFE`/`0xFF`），按仿真纳秒时间走时，支持 `epoch` 同步。
- **复位与换核持久化**：EEPROM 内容、RTC 时间/RAM 与传感器温度均属于外部芯片状态，`Simulator::reset()`、`load_hex()` 仅重置总线协议状态机而不丢失数据；`select_mcu()` 切换型号时通过 `take_bus()`/`install_bus()` 将器件完整迁移到新内核。只有再次调用 `set_bus_devices()` 才会重建器件。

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

## 5. 依赖关系与多架构工作区

```
pulse-core (零第三方依赖: McuCore / SimSession / Wire v2 / EventScheduler)
  ├── pulse-mcs51 (8051/STC89/AT89/STC12，零外部依赖)
  ├── pulse-arm-cm (STM32F030 Cortex-M0、STM32F103C8T6 Cortex-M3 & STM32F407ZET6 Cortex-M4F/FPv4-SP，零外部依赖)
  ├── pulse-riscv (ESP32-C3 RV32IMC + 最小 HAL 外设，零外部依赖)
  ├── pulse-debug (ELF32 + DWARF .debug_line + .symtab，零外部依赖)
  ├── pulse-qemu-bridge (桌面端 Espressif QEMU QMP/GDB/UART/OpenETH+SLiRP 桥接)
  └── pulse51-core (多架构门面与 MCU_PROFILES 注册表，零外部依赖)
        ├── pulse51-wasm (wasm-bindgen 0.2)
        ├── pulse51-cli (差分测试 / 无头运行 / 反汇编)
        └── apps/desktop/src-tauri (tauri, notify, serde, pulse-qemu-bridge)
              └── apps/web (Vite, Preact, TypeScript)
```

详见多架构演进完整说明：[docs/multi-arch-design.md](./multi-arch-design.md)。

## 6. 测试策略

- 单元测试：8051（HEX 加载、定时器、UART、反汇编）、ARM Cortex-M0/M3（Thumb-1/2、NVIC、SysTick、GPIO/USART/TIM/I2C1）、RISC-V RV32IMC（ESP32-C3 ALU/M/C/CSR/SYSTIMER/GPIO/UART0/USB-JTAG/I2C/LEDC/ADC/WFI）、`pulse-debug` ELF/DWARF、`pulse-qemu-bridge`（SHA-256、Flash 合成、Mock QMP/GDB RSP、虚拟 Wi-Fi 控制通道）
- 差分测试：`pulse51-cli diff` 与 s51/ucsim_51 逐指令比对寄存器与周期
- 无头运行：`pulse51-cli run` / `pulse51-cli disasm`
- 前端检查：`tsc --noEmit` 与 Vite 生产打包验证