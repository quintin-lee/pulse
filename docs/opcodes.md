# Pulse51 操作码分派表文档

## 1. 总览

Pulse51 的 255 条 8051 操作码使用 **const generics + `macro_rules!`** 实现，无需 `paste` 宏。每条指令编译为单态化函数 `op_XXX::<ALU_OP, N>`，LLVM 在编译期消除所有 `match OP` 分支，性能等同于手写 255 个独立函数。

## 2. 绑定宏

### 2.1 `bind_rn!` — 8× Rn 寄存器寻址

为当前寄存器组生成 8 条指令，操作数为 R0–R7：

```
MOV A, Rn   ADD A, Rn   ADDC A, Rn   SUBB A, Rn
ORL A, Rn   ANL A, Rn   XRL A, Rn    MOV Rn, A
```

### 2.2 `bind_ri!` — 2× @Ri 间接寻址

通过 R0/R1 作为指针访问 IRAM：

```
MOV A, @Ri   MOV @Ri, A
```

### 2.3 `bind_alu_family!` — 12 族 ALU 指令

共享 `apply_alu::<OP>` 核心，支持三种操作数组合：

| 指令 | 操作数组合 | 数量 |
|------|-----------|------|
| ADD / ADDC / SUBB | A, #data | 3 |
| ADD / ADDC / SUBB | A, direct | 3 |
| ADD / ADDC / SUBB | A, @Ri | 3 |
| ADD / ADDC / SUBB | A, Rn | 3 |
| ORL / ANL / XRL | A, #data | 3 |
| ORL / ANL / XRL | A, direct | 3 |
| ORL / ANL / XRL | A, @Ri | 3 |
| ORL / ANL / XRL | A, Rn | 3 |
| DA A | — | 1 |
| MUL AB | — | 1 |
| DIV AB | — | 1 |

**合计 81 条 ALU 指令**。

ALU 标志位 (PSW.CY, PSW.AC, PSW.OV) 按 8051 标准精确计算：
- `ADD`：CY 于进位，AC 于低 4 位进位，OV 于符号位溢出
- `SUBB`：CY 于借位，OV 于符号位异常
- `MUL AB`：CY 于乘积 > 255，OV 于 0
- `DIV AB`：CY 于除数为 0，OV 于除数为 0

### 2.4 `bind_page_ops!` — 8× AJMP/ACALL 页码跳转

11 位地址跳转，高 3 位来自当前 PC 的页 (PC & 0xF800)：

```
AJMP addr11   ACALL addr11
```

共 8 条（实际上通过 const generics 参数化页码生成）。

## 3. 指令族分布

| 指令族 | 指令 | 数量 | 说明 |
|--------|------|------|------|
| 算术 | ADD / ADDC / SUBB | 3 | 加法、带进位加法、带借位减法 |
| 逻辑 | ORL / ANL / XRL | 3 | 或、与、异或 |
| 传送 | MOV | 多种寻址 | 寄存器、直接、间接、立即数、DPTR |
| 交换 | XCH / XCHD | 2 | 交换累加器与操作数 |
| 递增/递减 | INC / DEC | 多种寻址 | 累加器、寄存器、直接、@Ri |
| 乘除 | MUL AB / DIV AB | 2 | 8×8 乘除 |
| 小数调整 | DA A | 1 | BCD 加法调整 |
| 位操作 | CLR / SETB / CPL | CY/bit | 位清零/置位/取反 |
| 位传送 | MOV C, bit / MOV bit, C | — | 进位与位之间传送 |
| 位逻辑 | ANL C, [/]bit / ORL C, [/]bit | — | 位逻辑与/或 |
| 位跳转 | JC / JNC / JB / JNB / JBC | — | 基于位条件的跳转 |
| 无条件跳转 | SJMP / LJMP / AJMP | — | 相对/长/页码跳转 |
| 调用/返回 | ACALL / LCALL / RET / RETI | — | 子程序调用与返回 |
| 条件跳转 | JZ / JNZ / CJNE / DJNZ | — | 零判断/比较/计数跳转 |
| 空指令 | NOP | 1 | 无操作 |
| **合计** | — | **255** | **完整 8051 指令集** |

## 4. 寻址方式

| 方式 | 说明 | 示例 |
|------|------|------|
| 立即数 | #data | `ADD A, #0x25` |
| 直接寻址 | direct address | `MOV A, 0xE0` (ACC) |
| 寄存器 | R0–R7 (当前组) | `ADD A, R3` |
| 间接寻址 | @R0 / @R1 | `MOV A, @R1` |
| 累加器特殊 | A | `MOV A, Rn` |
| DPTR | 16 位数据指针 | `MOV DPTR, #0x1234` |
| 位地址 | bit address | `SETB C`, `CLR 0x90` |
| 相对跳转 | -128 ~ +127 | `SJMP +7` |
| 长地址 | 16 位绝对 | `LJMP 0x1234` |
| 页码跳转 | 11 位页内 | `AJMP 0x0040` |

## 5. 周期数

每条指令的机器周期数 (1 机器周期 = 12 个振荡周期)：

| 类型 | 周期 | 示例 |
|------|------|------|
| 寄存器/立即数/直接寻址的简单运算 | 1 | `NOP`, `INC A`, `ADD A, Rn`, `MOV A, #data`, `MOV A, direct`, `MOV @Ri, #data`, `RR A` |
| 直接地址与 Rn/@Ri/直接地址之间传送 | 2 | `MOV direct, Rn`, `MOV Rn, direct`, `MOV direct, @Ri`, `MOV @Ri, direct`, `MOV direct, direct`, `MOV direct, #data` |
| 转移/调用/返回 | 2 | `LJMP`, `AJMP`, `SJMP`, `LCALL`, `ACALL`, `RET`, `RETI`, `JMP @A+DPTR` |
| 条件跳转（无论是否跳转） | 2 | `JC`, `JB`, `JBC`, `JZ`, `CJNE`, `DJNZ` |
| MOVX / MOVC | 2 | `MOVX A, @Ri`, `MOVX @DPTR, A`, `MOVC A, @A+PC` |
| 堆栈 / DPTR | 2 | `PUSH`, `POP`, `INC DPTR`, `MOV DPTR, #data16` |
| MUL/DIV | 4 | 乘除法 |

### 端口位读取语义

- `JB` / `JNB` / `MOV C, bit` / `ANL C, bit` / `ORL C, bit` 读端口**引脚**电平。
- `CPL bit` / `JBC` / `SETB` / `CLR` / `MOV bit, C`（读-改-写）基于端口**锁存器**。

## 6. 特殊编码处理 (反汇编器)

### 6.1 `0x85` MOV 操作数反转

机器码 `85 src dst` 在汇编中表示 `MOV dst, src` (目的操作数在后)：

```
85 90 A0  →  MOV P1, P2   (dst=P1=0x90, src=P2=0xA0)
```

反汇编器会自动交换操作数顺序输出。

### 6.2 11 位页跳转 (AJMP/ACALL)

目标地址 = `(PC & 0xF800) | ((opcode >> 5) << 8) | imm8`

### 6.3 相对跳转 (SJMP/JC/JZ/JNZ/JBC/JB/JNB/CJNE/DJNZ)

目标地址 = `PC + 2 + sign_extend(imm8)`

### 6.4 SFR/位符号名

反汇编输出使用符号名而非原始地址：
- `MOV TMOD, #01H` 而非 `MOV 89H, #01H`
- `CLR C` 而非 `CLR 0xD0.7`
- `SETB P1.0` 而非 `SETB 0x90.0`

## 7. 保留操作码与指令覆盖说明

`OPCODE_TABLE` 中 256 个槽位里除 **0xA5**（8051 架构规范唯一的保留未定义操作码，分派到 `op_unimplemented`）外，其余 **255 条**操作码均已完成单态化绑定。

## 8. 8051 示例与测试

完整的 255 条操作码分派表可在 `crates/pulse-mcs51/src/opcodes.rs` 中查看，单元测试位于 `crates/pulse-mcs51/src/lib.rs` 的 `mod tests`：

- `test_hex_load_and_execute` — MOV/ADD 执行验证
- `test_disasm_at_basic` — NOP/MOV/ADD 反汇编
- `test_disasm_mov_operand_reversal` — 0x85 操作数反转
- `test_disasm_jump_targets` — LJMP/SJMP/JC/AJMP 目标计算
- `test_disasm_window_tsv` — TSV 导出格式

## 9. 32 位多架构指令实现索引

- **ARM Cortex-M (`crates/pulse-arm-cm/src/`)**：
  - `thumb.rs`：Thumb-1（ARMv6-M）与 Thumb-2 32 位扩展（`STRD`/`LDRD`、寄存器移位、符号/零扩展、位域、`CLZ`/`MUL`/DP 家族、`BASEPRI`/`WFI`、异常压出栈与 `FPCCR.LSPACT` 惰性保存）。
  - `fpu.rs`：Cortex-M4F `FPv4-SP` 单精度浮点单元（`VLDR`/`VSTR`/`VLDM`/`VSTM`/`VPUSH`/`VPOP`/`VMOV`/`VMRS`/`VMSR`/`VADD`/`VSUB`/`VMUL`/`VDIV`/`VMLA`/`VFMA`/`VSQRT`/`VCMP`/`VCVT`）。
  - `disasm.rs`：16/32 位 Thumb、Thumb-2 寻址模式与 VFP 浮点指令反汇编。
- **RISC-V (`crates/pulse-riscv/src/cpu.rs`)**：RV32IMC（基础整数、`M` 乘除、`C` 压缩指令、CSR、`WFI` 快进与反汇编）。