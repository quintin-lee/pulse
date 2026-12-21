# Pulse 二进制帧协议 (Wire v2 `"P2"`)

Pulse 使用 **零 JSON** 的 **Wire v2（`"P2"`）** 二进制帧协议在仿真器后端与 WASM / Tauri 前端之间传输状态。所有架构（MCS-51、STM32 ARM Cortex-M0/M3/M4F、ESP32-C3 RV32IMC、QEMU ESP32/S3）均统一输出自描述的 Wire v2 帧，WASM 通过 `Transferable ArrayBuffer` 零拷贝传输。

> 历史说明：旧版 Wire v1（404B 固定快照 + 8B `SimEvent`）已退役移除，全链路统一为 Wire v2。

## 1. 帧结构总览

```
Wire v2 帧 = [32B 公共头] + [TLV 段 × tlv_count] + [12B EventV2 × event_count]
```

常量定义位于 `crates/pulse-core/src/wire.rs` 与 `crates/pulse-core/src/events.rs`：

- `WIRE_V2_MAGIC = b"P2"` (`0x50, 0x32`)
- `WIRE_V2_VERSION = 2`
- `WIRE_V2_HEADER_BYTES = 32`
- `EVENT_V2_BYTES = 12`
- `MAX_FRAME_EVENTS_V2 = 8192`

## 2. 32B 公共头（小端序）

| 字节范围 | 字段 | 类型 | 说明 |
|---------|------|------|------|
| [0 .. 2) | magic | `[u8; 2]` | 固定 `"P2"` (`0x50, 0x32`) |
| [2] | version | u8 | 协议版本，固定 `2` |
| [3] | arch_id | u8 | `1=Mcs51`, `2=ArmCortexM`, `3=Riscv32`, `4=Xtensa` |
| [4 .. 8) | pc | u32 LE | 程序计数器 |
| [8 .. 16) | total_cycles | u64 LE | 累计周期（从复位开始） |
| [16] | run_status | u8 | `0=正常/预算耗尽`, `1=命中断点`, `2=异常`, `3=休眠/停机`, `4=QEMU断开` |
| [17] | irq_active_mask | u8 | 活跃中断掩码 |
| [18 .. 20) | tlv_count | u16 LE | TLV 分段数量 |
| [20 .. 24) | events_offset | u32 LE | 事件区起始字节偏移 |
| [24 .. 28) | event_count | u32 LE | 事件数量 |
| [28 .. 32) | flags | u32 LE | 预留标志位 |

## 3. TLV 分段格式

每个 TLV 项格式为：`[0]=type: u8`, `[1]=reserved: u8 (0)`, `[2..4]=len: u16 LE`, `[4..4+len]=payload`。

| TLV Type | 名称 | 长度 | 内容 |
|----------|------|------|------|
| `0x01` | `CoreRegsMcs51` | 392 B | `pins[4] + latches[4] + iram[256] + sfr[128]`（SFR 偏移 0 ↔ `0x80`） |
| `0x02` | `CoreRegsArmCm` | 92 B | `R0-R15, xPSR, MSP, PSP, PRIMASK, BASEPRI, FAULTMASK, CONTROL`（解码端兼容 80B 旧帧） |
| `0x03` | `CoreRegsRiscv32` | 144 B | `x0-x31, pc, mstatus, mcause, mepc`（自研核与 QEMU `esp32c3` 共用） |
| `0x04` | `CoreRegsXtensa` | 76 B | `a0-a15, pc, ps, sar` |
| `0x05` | `FpuRegsArmCm` | 136 B | `S0..S31` (32×u32 LE) + `FPSCR` + `FPCCR`（STM32F4 等 M4F 芯片） |
| `0x10` | `GpioSnapshot` | 4+2×B | `pin_count: u16`, `bank_bytes: u16`, `levels[bank_bytes]`, `dirs[bank_bytes]` |
| `0x20` | `NetStatus` | 16 B | `connected, link_up, ip[4], pad[2], rx_packets: u32, tx_packets: u32` |

### MCS-51 常用 SFR 偏移表 (`sfr[i]` ↔ 地址 `0x80+i`)

| SFR 地址 | 索引 (i) | 名称 | 说明 |
|---------|---------|------|------|
| 0x80 | 0 | P0 | 端口 0 实时引脚电平（快照同步） |
| 0x81 | 1 | SP | 堆栈指针 |
| 0x82 / 0x83 | 2 / 3 | DPL / DPH | 数据指针 |
| 0x87 | 7 | PCON | 电源控制 (SMOD 位) |
| 0x88 / 0x89 | 8 / 9 | TCON / TMOD | 定时器控制与模式 |
| 0x8A–0x8D | 10–13 | TL0 / TL1 / TH0 / TH1 | 定时器 0/1 计数 |
| 0x90 / 0xA0 / 0xB0 | 16 / 32 / 48 | P1 / P2 / P3 | 端口实时引脚电平（快照同步） |
| 0x98 / 0x99 | 24 / 25 | SCON / SBUF | 串口控制与 RX 缓冲（物理双缓冲） |
| 0xA8 / 0xB8 | 40 / 56 | IE / IP | 中断允许与优先级 |
| 0xD0 / 0xE0 / 0xF0 | 80 / 96 / 112 | PSW / ACC / B | 状态字与运算寄存器 |

## 4. 12B `EventV2` 事件流布局（小端序）

| 字节范围 | 字段 | 类型 | 说明 |
|---------|------|------|------|
| [0 .. 4) | cycle_offset | u32 LE | 相对本帧起始周期的偏移 |
| [4] | kind | u8 | `EventKind` 枚举值 |
| [5] | channel | u8 | 通道号（端口索引 / UART/I2C/SPI/TIM 通道） |
| [6 .. 8) | pin_or_sub | u16 LE | 引脚 ID、I2C 地址或子通道标识 |
| [8 .. 12) | value | u32 LE | 引脚电平、字节数据、PWM 占空比等 32 位负载 |

### `EventKind` 枚举

| 值 | 名称 | 说明 |
|----|------|------|
| 0 | `None` | 空 / 填充 |
| 1 | `PinChange` | 引脚/端口电平变化 |
| 2 | `UartTx` | UART 发送字节 |
| 3 | `BreakpointHit` | 命中断点 |
| 4 | `I2cTx` | I2C 发送事务（如 SSD1306） |
| 5 | `SpiXfer` | SPI 传输事件 |
| 6 | `PwmDuty` | PWM 占空比事件（TIM / LEDC） |
| 7 | `WifiEvent` | 虚拟 Wi-Fi 状态/网络事件 |
| 8 | `Fault` | 硬件异常或 QEMU 故障 |
| 9 | `Swo` | ITM/SWO 调试输出（channel=STIM 端口 0..31, value=字节/数据） |

## 5. 编解码与传输

- **Rust 端**：各架构实现 `McuCore::pack_frame`；`Simulator::take_frame`、`QemuSession::take_frame`、`WasmSimulator::take_frame` 统一返回 Wire v2 字节流。MCS-51 在打包前调用 `sync_timers()` 保证快照一致。
- **TypeScript 端**：`apps/web/src/backend/protocol.ts` 提供 `isWireV2`、`decodeFrame`、`decodeSnapshot`，严格校验 Wire v2 `"P2"` 头并拒绝非 v2 帧。
- **传输方式**：WASM Worker 使用 `postMessage` + `Transferable ArrayBuffer` 零拷贝传输；Tauri 使用 `invoke<ArrayBuffer>` 传输二进制载荷。
