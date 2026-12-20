# Pulse51 二进制帧协议 (Wire Protocol)

Pulse51 使用 **零 JSON** 的二进制帧协议在仿真器后端与 WASM / Tauri 前端之间传输状态。8051 内核沿用兼容的 **Wire v1**（404 字节快照 + 8 字节事件流）；32 位多架构内核与 QEMU 会话采用自描述的 **Wire v2（`"P2"`）**（32 字节公共头 + TLV 可变段 + 12 字节 `EventV2` 流），WASM 可通过 `Transferable ArrayBuffer` 零拷贝传输。

## 1. Wire v1 帧总览（8051）

```
帧 = [404B 状态快照] + [8N B 事件流]
```

| 段 | 字节范围 | 长度 | 说明 |
|----|---------|------|------|
| 状态快照 | [0 .. 404) | 404 B | 固定长度 CPU 状态快照，小端序 |
| 事件流 | [404 .. 404+8N) | 8×N B | N 条事件，每条 8 字节 |

常量：`SNAPSHOT_BYTES = 404`（`crates/pulse-mcs51/src/wire.rs`），`MAX_FRAME_EVENTS = 4096`（`crates/pulse-core/src/events.rs`）。

## 2. 状态快照布局 (404 字节，小端序)

| 字节范围 | 字段 | 类型 | 说明 |
|---------|------|------|------|
| [0 .. 2) | pc | u16 LE | 程序计数器 |
| [2 .. 10) | total_cycles | u64 LE | 累计机器周期（从复位开始） |
| [10 .. 14) | pins | u8[4] | P0..P3 外部引脚实时电平 (`read_pin()`) |
| [14 .. 18) | latches | u8[4] | P0..P3 内部输出锁存器 |
| [18] | last_status | u8 | 0 = 预算耗尽 / 正常，1 = 命中断点 |
| [19] | irq_active_mask | u8 | 当前活跃中断优先级掩码 (bit0=低, bit1=高) |
| [20 .. 276) | iram | u8[256] | 内部 RAM (0x00–0xFF) |
| [276 .. 404) | sfr | u8[128] | 特殊功能寄存器，偏移 0 对应 SFR 地址 0x80 |

### SFR 偏移对照表 (sfr[i] ↔ 地址 0x80+i)

| SFR 地址 | 索引 (i) | 名称 | 说明 |
|---------|---------|------|------|
| 0x80 | 0 | P0 | 端口 0 锁存器 |
| 0x81 | 1 | SP | 堆栈指针 |
| 0x82 | 2 | DPL | 数据指针低 8 位 |
| 0x83 | 3 | DPH | 数据指针高 8 位 |
| 0x87 | 7 | PCON | 电源控制 (SMOD 位) |
| 0x88 | 8 | TCON | 定时器控制 (TF/TR/IE/IT) |
| 0x89 | 9 | TMOD | 定时器模式 |
| 0x8A | 10 | TL0 | 定时器 0 低 8 位 |
| 0x8B | 11 | TL1 | 定时器 1 低 8 位 |
| 0x8C | 12 | TH0 | 定时器 0 高 8 位 |
| 0x8D | 13 | TH1 | 定时器 1 高 8 位 |
| 0x90 | 16 | P1 | 端口 1 锁存器 |
| 0x98 | 24 | SCON | 串口控制 (RI/TI/REN) |
| 0x99 | 25 | SBUF | 串口缓冲 (TX 写 / RX 读，物理双缓冲) |
| 0xA0 | 32 | P2 | 端口 2 锁存器 |
| 0xA8 | 40 | IE | 中断允许 (EA/ETx/EXx/ES) |
| 0xB0 | 48 | P3 | 端口 3 锁存器 |
| 0xB8 | 56 | IP | 中断优先级 |
| 0xD0 | 80 | PSW | 程序状态字 (CY/AC/F0/RS/OV/P) |
| 0xE0 | 96 | ACC | 累加器 A |
| 0xF0 | 112 | B | B 寄存器 |

其余索引对应未列出的 SFR 地址 0x80–0xFF。

## 3. 事件流布局 (每条 8 字节，小端序)

| 字节范围 | 字段 | 类型 | 说明 |
|---------|------|------|------|
| [0 .. 4) | cycle_offset | u32 LE | 相对本帧起始周期的偏移 (u32) |
| [4] | kind | u8 | 事件种类 (`EventKind` 枚举值) |
| [5] | port | u8 | 端口号 (0..=3 对应 P0..P3) |
| [6] | value | u8 | 事件值 (引脚电平 / UART 字节) |
| [7] | pad | u8 | 填充，固定为 0 |

### EventKind 枚举（与 Rust 端 `crates/pulse-core/src/events.rs` 保持一致）

| 值 | 名称 | 说明 | Wire v1 | Wire v2 |
|----|------|------|---------|---------|
| 0 | `None` | 空 / 填充 | ✓ | ✓ |
| 1 | `PinChange` | 引脚电平变化 | ✓ | ✓ |
| 2 | `UartTx` | UART 发送字节 | ✓ | ✓ |
| 3 | `BreakpointHit` | 命中断点 | ✓ | ✓ |
| 4 | `I2cTx` | I2C 发送事务（如 SSD1306） | — | ✓ |
| 5 | `SpiXfer` | SPI 传输事件 | — | ✓ |
| 6 | `PwmDuty` | PWM 占空比事件（WS2812/TIM/LEDC） | — | ✓ |
| 7 | `WifiEvent` | 虚拟 Wi-Fi 状态/网络事件 | — | ✓ |
| 8 | `Fault` | 硬件异常或 QEMU 故障 | — | ✓ |

前端 TypeScript 端保持一致的枚举定义（见 `apps/web/src/backend/protocol.ts`）。

## 4. 编解码实现

### 4.1 Rust 端 (`wire.rs`)

`pack_frame(mcu, last_status) -> Vec<u8>`：

1. 调用 `mcu.sync_timers()` 将定时器惰性同步到当前周期，确保快照一致性。
2. 写入 `pc`、`total_cycles` (LE)。
3. 依次写入 4 个端口的 `read_pin()`（实时电平）和 `latch`（内部锁存器）。
4. 写入 `last_status` 和 `irq_active_mask`。
5. 写入完整 `iram[256]` 和 `sfr[128]`。
6. 遍历事件环形缓冲区，每条写入 8 字节：`cycle_offset`(LE) + `kind` + `port` + `value` + `0`。

WASM 绑定（`crates/pulse51-wasm/src/lib.rs`）：

- `take_frame()` → 按当前激活内核返回 Wire v1（8051）或 Wire v2（32 位架构）合并帧。
- `take_frame_v2()` → 显式按 Wire v2 格式返回当前帧。
- `take_snapshot()` / `take_events()` → 8051 兼容分片接口（分别返回 `frame[..404]` 与 `frame[404..]`）。
- Worker 通过 `postMessage(..., [buf.buffer])` 传输 `ArrayBuffer`，实现零拷贝。

### 4.2 TypeScript 端 (`protocol.ts`)

```ts
export function decodeSnapshot(buf: Uint8Array): CpuSnapshot {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  return {
    pc: view.getUint16(0, true),
    totalCycles: view.getBigUint64(2, true),
    pins: buf.subarray(10, 14),
    latches: buf.subarray(14, 18),
    status: buf[18],
    irqActiveMask: buf[19],
    iram: buf.subarray(20, 276),
    sfr: buf.subarray(276, 404),
  };
}

export function decodeEvents(buf: Uint8Array): SimEvent[] {
  const count = buf.byteLength >> 3;
  // ... 每 8 字节解析 cycle_offset/kind/port/value
}
```

Tauri 后端通过 Tauri `invoke` 返回 `ArrayBuffer`，WASM 后端通过 Web Worker `postMessage` 传输 `Transferable`，两端共用同一套 `decodeSnapshot` / `decodeEvents`。

## 5. 时序与惰性同步

快照打包前会调用 `sync_timers()`，将定时器从 `last_timer_sync` 推进到 `total_cycles`，并更新 `next_event_cycle`。这保证：

- SFR 读取（如 `TCON`、`TL0`、`SBUF`）反映当前周期的一致值。
- 定时器溢出标志 (`TF0`/`TF1`) 在快照中已正确置位。
- UART 收发状态 (`TI`/`RI`) 已按精确溢出次数推进。

## 6. 前后端集成要点

| 后端 | 传输方式 | 零拷贝 | 备注 |
|------|---------|--------|------|
| WASM (Web Worker) | `postMessage` + `Transferable` | 是 | `snapshot.buffer` / `events.buffer` 直接转移所有权 |
| Tauri (桌面) | `invoke<ArrayBuffer>` | 是 | 二进制帧经 Tauri 二进制载荷传输 |
| 共用协议 | `protocol.ts` | — | `decodeSnapshot` / `decodeEvents` 完全相同 |

## 7. 设计决策

| 决策 | 理由 |
|------|------|
| 固定 404B 快照 | 前端可预分配缓冲区，避免每帧解析可变长度头 |
| 零 JSON | 避免 JSON 序列化/反序列化开销，WASM `ArrayBuffer` 零拷贝 |
| 引脚电平而非锁存器 | 前端虚拟外设需要真实引脚电平（考虑矩阵键盘短路/外部输入） |
| 事件环形缓冲区 | 每帧只传输本帧产生的事件，前端按 `cycle_offset` 排序渲染 |
| `last_status` 单字节 | 前端据此判断是否命中断点并自动暂停 |

---

## 8. Wire v2 多架构扩展协议（`"P2"`）

32 位架构（STM32 ARM Cortex-M、ESP32-C3 RV32IMC、ESP32/S3/C3 QEMU）采用 **Wire v2** 自描述帧格式，8051 仍保留 404B Wire v1 以保证向后兼容（亦可通过 `take_frame_v2()` 输出 Wire v2）；前端 [protocol.ts](../apps/web/src/backend/protocol.ts) 通过检查前 2 字节是否为 `0x50, 0x32`（`"P2"`）自动分流。

### 8.1 32B 公共头、TLV 分段与 12B 事件流

```
Wire v2 帧 = [32B 公共头] + [TLV 段 × tlv_count] + [12B EventV2 × event_count]
```

- **常量（`crates/pulse-core/src/wire.rs` & `events.rs`）**：`WIRE_V2_MAGIC = "P2"`、`WIRE_V2_VERSION = 2`、`WIRE_V2_HEADER_BYTES = 32`、`EVENT_V2_BYTES = 12`、`MAX_FRAME_EVENTS_V2 = 8192`。
- **公共头**：`[0..2]="P2"`, `[2]=version(2)`, `[3]=arch_id` (`1=Mcs51, 2=ArmCortexM, 3=Riscv32, 4=Xtensa`), `[4..8]=pc: u32`, `[8..16]=total_cycles: u64`, `[16]=run_status`, `[17]=irq_active_mask`, `[18..20]=tlv_count: u16`, `[20..24]=events_offset: u32`, `[24..28]=event_count: u32`, `[28..32]=flags: u32`。
- **TLV 项**：`[0]=type`, `[1]=reserved(0)`, `[2..4]=len: u16 LE`, `[4..4+len]=payload`。
  - `0x01 CoreRegsMcs51` (392B)
  - `0x02 CoreRegsArmCm` (92B: `R0-R15, xPSR, MSP, PSP, PRIMASK, BASEPRI, FAULTMASK, CONTROL`；解码端兼容 80B 旧帧)
  - `0x03 CoreRegsRiscv32` (144B: `x0-x31, pc, mstatus, mcause, mepc`，自研核与 QEMU `esp32c3` 共用)
  - `0x04 CoreRegsXtensa` (76B: `a0-a15, pc, ps, sar`)
  - `0x05 FpuRegsArmCm` (136B，仅 STM32F4 等 Cortex-M4F 芯片输出: `S0..S31` 32×u32 LE + `FPSCR` + `FPCCR`)
  - `0x10 GpioSnapshot` (`pin_count: u16`, `levels`, `dirs`)
  - `0x20 NetStatus` (16B: `connected, link_up, ip[4], rx_packets, tx_packets`)
- **12B `EventV2`**：`[0..4]=cycle_offset`, `[4]=kind` (`1=PinChange, 2=UartTx, 3=BreakpointHit, 4=I2cTx, 5=SpiXfer, 6=PwmDuty, 7=WifiEvent, 8=Fault`), `[5]=channel`, `[6..8]=pin_or_sub`, `[8..12]=value`。
