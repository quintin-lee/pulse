# Pulse 反汇编与 C 源码级调试

本文档描述 Pulse 的多架构反汇编器、`DebugMap` 调试信息映射、基于 SDCC `.cdb` 与 ELF32/DWARF 的 C 源码级单步（步入 / 步过 / 跳出）、调用栈与局部变量解析、本地 GDB RSP Server 以及 32 位 SVD 外设寄存器视图。

## 1. 反汇编器 (`crates/pulse-mcs51/src/disasm.rs` 等)

> 注：除 MCS-51 外，`crates/pulse-arm-cm/src/disasm.rs` 现已覆盖 ARMv6-M/ARMv7E-M Thumb-1、Thumb-2（含完整寄存器移位、位域、加载/存储寻址模式及 FPv4-SP 浮点指令解码），`crates/pulse-riscv/src/disasm.rs` 提供完整立即数/偏移/CSR/跳转目标的 RV32IMC 指令反汇编，均通过 `McuCore` 导出统一 TSV 格式。Web/WASM 与桌面 Tauri 双端现已统一通过 `getDebugInfo` 支持 ELF/DWARF 源码映射；桌面端 QEMU 会话支持暂停态 `read_memory`、UART0 双向 RX/TX 与 QMP `query-status`/`stop` 暂停联动。

### 1.1 核心 API

| 函数 | 说明 |
|------|------|
| `disasm_at(rom, addr) -> DisasmLine` | 单条指令解码 |
| `disasm_window(rom, start_pc, count) -> Vec<DisasmLine>` | 批量解码连续 `count` 条指令 |
| `disasm_window_tsv(rom, start_pc, count) -> String` | TSV 文本导出，供 WASM/Tauri 前端解析 |

`DisasmLine` 字段：

| 字段 | 类型 | 说明 |
|------|------|------|
| `addr` | `u16` | 指令起始 ROM 地址 |
| `len` | `u8` | 指令长度 (1–3 字节) |
| `bytes` | `[u8; 3]` | 机器码原始字节 |
| `mnemonic` | `&'static str` | 助记符，如 `MOV`, `ADD`, `LJMP` |
| `operands` | `String` | 操作数文本（已使用 SFR/位符号名） |
| `target` | `Option<u16>` | 跳转目标地址，非跳转指令为 `None` |

### 1.2 TSV 导出格式

`disasm_window_tsv` 输出每行制表符分隔的 5 列：

```
<地址>\t<机器码>\t<助记符>\t<操作数>\t<目标地址>
```

示例：

```
1000	74 0A	MOV	A, #0AH	
1002	F5 90	MOV	P1, A	
1004	80 FE	SJMP	1004H	1004
```

前端按 `\t` 分割解析，目标列为空表示非跳转指令。

### 1.3 特殊编码处理

#### 0x85 MOV 操作数反转

机器码 `85 src dst` 在汇编语法中表示 `MOV dst, src`（目的操作数在后）。反汇编器自动交换顺序输出：

```
85 90 A0  →  MOV P1, P2   (dst=P1=0x90, src=P2=0xA0)
```

#### 11 位页跳转 (AJMP/ACALL)

目标地址 = `(PC + 2 & 0xF800) | ((opcode >> 5) << 8) | imm8`

高 3 位页码取自下一条指令所在页 (PC+2 的高 11 位中的页位)。

#### 相对跳转 (SJMP / JC / JZ / JNZ / JBC / JB / JNB / CJNE / DJNZ)

目标地址 = `PC + 指令长度 + sign_extend(imm8)`，偏移范围 -128 ~ +127。

#### SFR / 位符号名

反汇编输出使用可读符号名而非原始地址：

| 机器码 | 反汇编输出 | 说明 |
|--------|-----------|------|
| `75 89 01` | `MOV TMOD, #01H` | 而非 `MOV 89H, #01H` |
| `D2 AF` | `SETB EA` | 而非 `SETB 0xAF` |
| `B2 90` | `CPL P1.0` | 而非 `CPL 0x90.0` |

## 2. C 源码级调试 (`crates/pulse-core/src/debug_map.rs`)

### 2.1 概述

Pulse 解析 SDCC `--debug` 生成的 `.cdb` 文件，在 PC（机器码地址）与 C 源码行号之间建立双向映射，支持源码级断点与单步调试。

### 2.2 数据结构

| 结构体 | 说明 |
|--------|------|
| `SourceLoc { file, line }` | C 源码位置（文件名 + 行号） |
| `SourceStepMode` | 单步模式：`Into` / `Over` / `Out` |
| `MemSpace` | 变量存储区：`Iram` / `Xram` / `Code` / `Sram` / `Flash` / `Mmio` |
| `GlobalVar { name, space, addr, size }` | 全局变量 32 位地址与字节宽度（1–4B），供 Watch 窗口实时读取 |
| `FuncSymbol { name, start, end }` | 函数符号及地址范围（供 `lookup_func` / `func_at_start` / 调用栈解析） |
| `LocalVar` / `LocalLocation` | 局部/参数变量及其位置表达式（`Iram` / `Xram` / `Mcs51Regs` / `FrameOffset` / `Reg` / `Absolute`） |
| `DebugMap` | `.cdb` 与 ELF/DWARF 解析后的统一 32 位 PC↔源码/符号映射表 |

### 2.3 `.cdb` 文件解析规则

SDCC `.cdb` 每行以 `L:` 或 `S:` 开头，`DebugMap::parse_cdb` 处理三类记录：

| 记录前缀 | 含义 | 示例 |
|----------|------|------|
| `L:C$file$line$...$...:ADDR` | C 源码行号 → ROM 地址映射 | `L:C$main.c$18$1$3:004B` |
| `S:G$name$...({N}...):` / `S:Fmod$name$...` | 全局或文件作用域 `static` 变量存储空间与宽度 (D/E/G=Iram, F=Xram, C=Code；自动过滤 SFR 与函数、去重并对同名静态变量加 `mod::` 前缀) | `S:G$sink$0$0({2}SI:U),E,0,0` |
| `L:G$name$ADDR` / `L:XG$name$ADDR` | 全局函数起始 / 结束地址（同时解析 `L:F` / `L:XF` 支持 `static` 函数） | `L:G$main$0:0048` |

解析后：
- `addr_lines` 按 ROM 地址升序排列，支持 `partition_point` 二分定位任意 PC 所属的 C 行。
- `line_to_addr` 反向映射 `(file, line) → 首个 ROM 地址`，供前端点击源码行号设断点。
- `func_ranges` 函数地址范围表，防止 CRT0 等无源码区误匹配到最后一行。

### 2.4 核心方法

| 方法 | 签名 | 说明 |
|------|------|------|
| `parse_cdb` | `parse_cdb(cdb: &str) -> Self` | 解析 SDCC `.cdb` 文本 |
| `lookup_pc` | `lookup_pc(pc: u32) -> Option<&SourceLoc>` | PC 反查 C 源码行 (O(log N) 二分)；PC 在无源码区时返回 `None` |
| `addr_for_line` | `addr_for_line(file, line) -> Option<u32>` | C 行号查断点地址 |
| `to_debug_info_json` | `to_debug_info_json(&self) -> String` | 零依赖导出与 `DebugInfoDto` 同构的 JSON（`pulse-wasm` 直接复用） |
| `lookup_func` | `lookup_func(pc: u32) -> Option<&FuncSymbol>` | 按 PC 查找所属函数符号与偏移 |
| `func_at_start` | `func_at_start(addr: u32) -> Option<&FuncSymbol>` | 按起始地址查函数符号（CLI 反汇编插入 `<func>:` 标签） |
| `files` | `files() -> Vec<String>` | 行号映射中出现的全部源文件（去重、排序） |
| `line_addrs` | `line_addrs(file) -> Vec<(u32, u32)>` | 文件内可设断点的行及其首个地址（前端源码视图槽位） |
| `is_empty` | `is_empty() -> bool` | 是否未加载任何行号映射 |

> SDCC 在 `L:C$` 记录中只写源文件**基名**（即使命令行传入绝对路径），桌面端据此在被编译 `.c` 的同目录下定位源码。

### 2.5 源码级单步 (`step_source`)

`Mcu::step_source(dbg, mode, max_ins)` 在 `DebugMap` 指导下执行 C 源码级单步，基于 SP ±2 特性实现：

| 模式 | 完成条件 |
|------|----------|
| `Into` | 到达任意新的 C 源码行（包括进入子函数内部） |
| `Over` | SP 不增加且到达新的 C 行（不进入子函数） |
| `Out` | SP 小于起始 SP 且到达新的 C 行（当前函数返回） |

实现核心（<30 行）：

1. 若 `DebugMap` 为空，退化为单条指令 `step()`。
2. 记录 `start_loc = lookup_pc(start_pc)` 和 `start_sp`。若 `start_loc` 为 `None`（如复位后的 CRT0 启动代码，其间会重设 SP），`Over` / `Out` 按 `Into` 处理，即运行到第一条有源码的语句（通常是 `main` 的首行）。
3. 逐条 `step()`，每条后：
   - 若命中断点，立即返回 `BreakpointHit(pc)`。
   - 比较 `cur_sp` 与 `start_sp`，以及 `cur_loc` 与 `start_loc`。
   - 根据 `mode` 判断是否达成单步条件，达成则返回 `BudgetReached`。
4. 达到 `max_ins` 仍未完成则返回 `BudgetReached`（防止 `while(1)` 卡死；桌面端使用 200 万条，足以步过常见软件延时）。

RET / RETI 使 SP 减 2，LCALL 使 SP 增 2，据此可可靠区分“步入/步过/跳出”。

> 注意：SDCC 可能在调用前 `push` 保存寄存器、返回后再 `pop`。「跳出」在 `RET` 后立即停下，此时仍处于调用行、SP 可能比该行行首高；再步过一次即可离开调用行。

## 3. 断点

`Mcu` 维护 `breakpoints: [u64; 1024]` 位图（64KB PC 空间，每 64 个地址一个 u64 字）：

- `set_breakpoint(addr, enabled)`：设置/清除指定 PC 的断点。
- `has_breakpoint(addr)`：查询指定 PC 是否有断点。
- 在 `run_cycles` 和 `step_source` 中，每条指令执行后检查 `has_breakpoint(self.pc)`，命中则立即返回 `RunStatus::BreakpointHit(pc)`。

## 4. 使用示例

### 4.1 加载 SDCC .cdb 并查询 PC 对应源码行

```rust
use pulse_sim::debug_map::DebugMap;

let cdb = std::fs::read_to_string("firmware.cdb")?;
let dbg = DebugMap::parse_cdb(&cdb);

if let Some(loc) = dbg.lookup_pc(0x004B) {
    println!("PC=0x004B 对应 {} 第 {} 行", loc.file, loc.line);
}
```

### 4.2 查找某 C 行的断点地址

```rust
if let Some(addr) = dbg.addr_for_line("main.c", 18) {
    mcu.set_breakpoint(addr, true);
}
```

### 4.3 源码级单步（步入）

```rust
use pulse_sim::debug_map::{DebugMap, SourceStepMode};

let status = mcu.step_source(&dbg, SourceStepMode::Into, 1000);
match status {
    RunStatus::BudgetReached => println!("已到达新的 C 行"),
    RunStatus::BreakpointHit(pc) => println!("命中断点 PC=0x{:04X}", pc),
}
```

## 5. 测试用例

位于 `crates/pulse-mcs51/src/lib.rs`、`crates/pulse-core/src/debug_map.rs`、`crates/pulse-debug/` 与 `crates/pulse-arm-cm/src/lib.rs`：

- `test_disasm_at_basic` — NOP / MOV / ADD 基础反汇编
- `test_disasm_mov_operand_reversal` — 0x85 操作数反转
- `test_disasm_jump_targets` — LJMP / SJMP / JC / AJMP 目标计算
- `test_disasm_window_tsv` — TSV 导出格式
- `test_source_step_with_real_sdcc_cdb` — 使用 SDCC 4.5 真实产物 `tests/firmware/blink_debug.{c,ihx,cdb}` 验证步入/步过/跳出与源码断点
- `debug_map::tests::parse_lines_files_and_lookup` — `.cdb` 解析、`files` / `line_addrs` / `lookup_pc`
- `pulse-debug` 单测 — ELF32 解析、DWARF v2–v5 行表与 `.debug_info`/`.debug_abbrev` 局部变量提取
- `pulse-arm-cm` 单测 — Thumb-1/2、FPv4-SP 与 `LSPACT` 惰性压栈反汇编及执行校验

重新生成夹具（需 sdcc）：

```bash
cd tests/firmware && sdcc -mmcs51 --debug --model-small -o /tmp/bd/ blink_debug.c && cp /tmp/bd/blink_debug.{ihx,cdb} .
```

---

## 6. 32 位 ELF32 与 DWARF 源码调试 (`crates/pulse-debug/`)

对于 ARM Cortex-M (STM32)、RISC-V RV32IMC (ESP32-C3) 与 Xtensa (ESP32)，Pulse 通过零外部依赖的 `pulse-debug` crate 解析标准 ELF32：

- **`elf.rs`**：解析小端序 `ELF32` 文件头、`PT_LOAD` 程序头表、`.shstrtab` / `.symtab` / `.strtab` 节表，校对 `e_machine`（`40=EM_ARM`, `243=EM_RISCV`, `94=EM_XTENSA`）防止误加载跨架构固件；保留 `.symtab` `STT_FUNC` 函数符号名到 `DebugMap`（`FuncSymbol` / `lookup_func` / `func_at_start`），供 `pulse-cli disasm` 自动插入 `<func>:` 函数头标签与 `; file:line` 源码注释；并按架构准确识别全局符号所在区域（如 RISC-V ESP32-C3 的 DRAM/IRAM 归类为 `sram`、DROM/IROM 归类为 `flash`、`0x6000_0000+` 归类为 `mmio`），供前端 Watch 面板通过统一物理总线（`space=2`）无副作用读取 32 位全局变量。
- **`dwarf.rs`**：手写边界安全的 DWARF v2–v5 `.debug_line` 状态机解码器（含 ULEB128/SLEB128、extended/standard/special opcode），并结合 `.debug_line_str` (`DW_FORM_line_strp`)、`.debug_str` (`DW_FORM_strp`) 与 `DW_FORM_data16`（MD5 校验和跳过）完整解析现代 GCC/Rust 编译器输出的 DWARF v5 目录/文件名表，自动填充共享 `DebugMap` 以支持 32 位源码行断点与“步入/步过/跳出”。

---

## 7. 桌面端本地 GDB RSP Server 与 SVD 外设视图

### 7.1 本地 GDB RSP Server (`crates/pulse-gdb/` & `apps/desktop/src-tauri/src/gdb_server/mod.rs`)

Pulse 将零外部依赖的 GDB RSP Server 抽离至独立 crate `pulse-gdb`，同时供桌面端与 `pulse-cli gdb` 复用。桌面端可点击底栏 `GDB off / GDB :3333` 按钮启停（仅监听 `127.0.0.1:3333`，支持纯 Rust 内核：8051 / STM32 / ESP32-C3）；无头场景可直接运行 `pulse-cli gdb <fw.elf> --mcu stm32f407zet6 --port 3333`。

- **支持命令**：`?`、`qSupported`（含 `QStartNoAckMode`、`qXfer:features:read+`）、`g` / `p` / `P`（寄存器读写）、`m` / `M` / `X`（物理内存与无副作用 MMIO 读写）、`Z0/Z1` / `z0/z1`（指令/软件断点）、`Z2/Z3/Z4` / `z2/z3/z4`（写/读/读写硬件数据观察点，命中返回标准 `T05watch:<addr>;` / `rwatch` / `awatch` 停止包；8051 按数据空间与 XRAM 分表登记，不支持时回空响应以符合协议）、`s` / `c` / `vCont`（单步、继续运行与 `0x03` Ctrl-C 中断）、`qRcmd`（`reset [halt]` / `mcu` / `info` / `pin <name> <0|1>`）。
- **外部 IDE 接入示例**（`gdb-multiarch` / VS Code Cortex-Debug）：

```json
{
  "name": "Attach Pulse GDB",
  "type": "cortex-debug",
  "request": "attach",
  "servertype": "external",
  "gdbTarget": "127.0.0.1:3333",
  "executable": "${workspaceFolder}/.pulse-build/main.elf"
}
```

### 7.2 32 位外设寄存器语义视图 (SVD)

`apps/web/src/backend/svdCatalog.ts` 与 `PeripheralSvdPanel.tsx` 为 STM32F0 / STM32F1 / STM32F4 与 ESP32-C3 提供按位域拆解的外设寄存器面板：

- 通过 `readMemory(space=2, addr, 4)` 无副作用读取内核 `peek32()` 镜像（不会清除 `ADC1.SR.EOC`、`SPI1.SR.RXNE`、`SysTick.CSR.COUNTFLAG` 或弹出 UART/I2C RX FIFO）。
- 仅在暂停态、切换外设分组或手动点击“刷新”时拉取寄存器，保持 60Hz 运行态零额外 IPC 压力。

---

## 8. Call Stack 调用栈解析与局部变量查看

### 8.1 调试符号提取

- **8051 (SDCC `.cdb`)**：`DebugMap::parse_cdb` 现解析 `S:L<mod>.<fn>$<var>$<scope>` 与 `L:L...` 局部变量记录，支持 `D`/`E`/`G`（IRAM）、`F`（XRAM）和 `R`（寄存器列表 `[r6,r7]`，按小端序拼接；自动跳过 `sloc*` 编译器临时变量、空 `[]` 并按函数作用域与变量名去重）。
- **32 位 ELF (DWARF `.debug_info` + `.debug_abbrev`)**：`pulse_debug::dwarf::parse_debug_info_locals` 解析 DWARF v2–v5 的 `DW_TAG_subprogram`、`DW_TAG_formal_parameter` 与 `DW_TAG_variable`，解码 `DW_OP_fbreg`、`DW_OP_reg0..31` / `DW_OP_regx` 和 `DW_OP_addr`，并结合 `DW_AT_type` 获取变量字节宽度（1..=4B）。

### 8.2 多架构栈回溯与面板展示

- **8051**：从当前 `SP` 向下扫描 IRAM 中的 2 字节返回地址（`PCH` 在高地址、`PCL` 在低地址），并以已知函数符号范围校验合法性；寄存器局部变量仅对顶帧（`#0`）读取当前工作寄存器组（`PSW.RS1:RS0`），避免深层帧显示被覆盖的值。
- **ARM Cortex-M**：顶帧来自 `PC/SP`，次帧来自 `LR`（屏蔽 `EXC_RETURN`），更深帧向上扫描对齐 SRAM 字并验证 Thumb 返回地址（`word & 1 == 1` 且落入已知函数区间）。
- **RISC-V RV32IMC**：顶帧来自 `PC/SP`，次帧来自 `ra (x1)`，更深帧沿 `s0/fp (x8)` 帧指针链回溯（`[fp-4]=ra`、`[fp-8]=prev_fp`，严格递增防环）。
- **前后端接口**：`SimSession::get_call_stack_tsv` / `get_frame_locals_tsv` 同步暴露于 `pulse-wasm`、`sim.worker.ts` 及桌面端 `sim_get_call_stack` / `sim_get_frame_locals`；暂停态下 `SourceDebugPanel` 支持点击栈帧跳转源码/反汇编并刷新对应帧局部变量。
