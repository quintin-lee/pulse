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

### 2.1 `Mcu` (`cpu.rs`)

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
- `read_sfr(addr) -> u8` / `write_sfr(addr, val)` — 带定时器同步的 SFR 访问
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
- **Timer 2（8052）** 支持 16 位自动重装（`CP/RL=0`，`RCAP2` 重装值）与 16 位计数（`CP/RL=1`）两种模式，可作为 UART 波特率发生器（`TCLK`/`RCLK`，16 位 12 分频）
- **惰性同步**：`sync_timers()` 仅在溢出、SFR 读写或 `next_event_cycle` 到达时调用
- Timer 1 可作为 UART 波特率发生器 (ET1=0 时跳过逐溢出唤醒，直接批量推进到字节完成点)
- Timer 2 溢出仅在 ET2=1 时按逐次唤醒；作为波特率发生器（TCLK|RCLK=1 且 ET2=0）时由 `cycles_until_uart_event` 接管

### 2.4 两级中断控制器 (`interrupt.rs`)

- **IE (Interrupt Enable)** — 全局中断允许 + 各中断源屏蔽
- **IP (Interrupt Priority)** — 高/低优先级
- **`irq_delay` 标志** — 指令执行后的一个机器周期内不响应新中断 (8051 标准行为)
- 中断向量表固定地址 (0x0003, 0x000B, 0x0013, 0x001B, 0x0023, 0x002B)
- 第 6 个中断源 **Timer 2（8052，向量 0x002B，使能位 ET2=IE.6=0x40，优先级 PT2=IP.6=0x40）**，标志 `TF2`/`EXF2` 需软件清零（进入 ISR 时不自动清零）

### 2.5 UART (`uart.rs`)

- **SBUF 物理双缓冲**：写 → TX 移位寄存器，读 → RX 闩锁，`sfr[0x99]` 从不共享
- **64B RX FIFO**：零堆分配，固定大小环形缓冲
- **Timer 1 / Timer 2 波特率发生器**：溢出计数 × 周期直接跳到字节完成点，无需轮询；8052 Timer 2（`TCLK`/`RCLK`）以 16 位周期驱动 UART Mode 1/3
- API：`uart_on_timer1_overflows()`、`cycles_until_uart_event()`（同时处理 Timer 1 Mode 2 与 8052 Timer 2 两种时钟源）、`uart_start_tx/uart_inject_rx/uart_try_start_rx`

### 2.6 内存与端口 (`memory.rs`)

- **IRAM 256B**：0x00–0x7F 直接寻址，0x80–0xFF 为 SFR 映射区
- **PortState**：`latch` (输出闩锁) + `external_in` (外部输入) + `keypad_mask` (矩阵键盘)
- **`read_pin()`**：瞬时引脚电平计算，支持矩阵键盘双向扫描 (行扫描/线翻转)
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

## 5. 依赖关系

```
pulse51-core (零第三方依赖，仅 std)
  ├── pulse51-wasm (wasm-bindgen 0.2)
  ├── pulse51-cli (仅脉冲核心，std)
  └── apps/desktop/src-tauri (tauri, notify, serde)
      └── apps/web (Vite, Preact, TypeScript)
```

## 6. 测试策略

- 单元测试：HEX 加载、定时器中断、UART 收发、反汇编、操作数反转
- 差分测试：`pulse51-cli diff` 与 s51/ucsim_51 逐指令比对寄存器与周期
- 集成测试：Web 前端虚拟外设渲染、Tauri 命令响应