# Pulse51 Web 前端集成与虚拟外设

Pulse51 Web 前端基于 **Vite + Preact + TypeScript**，运行在浏览器中，通过 **WASM + Web Worker** 作为仿真后端。前端与后端共用二进制 Wire 协议（404B 快照 + 8B 事件），实现零拷贝帧传输和循环准确的虚拟外设渲染。

## 1. 项目结构

```
apps/web/
├── index.html
├── package.json
├── tsconfig.json         # tsc --noEmit 类型检查
├── vite.config.ts        # 构建输出 apps/web/dist
└── src/
    ├── main.tsx          # Preact 渲染入口
    ├── styles.css        # 全局样式
    ├── App.tsx           # 主应用：后端生命周期、固件/板卡加载、工具栏、快捷键
    ├── components/
    │   ├── CpuPanel.tsx     # 寄存器 / PSW 标志 / SFR / 端口引脚与外部输入切换
    │   ├── Disassembly.tsx  # 反汇编窗口 + 点击槽位切换断点
    │   └── UartTerminal.tsx # 串口终端（TX 显示 / RX 发送）
    ├── backend/
    │   ├── types.ts      # SimulatorBackend 统一接口
    │   ├── index.ts      # 后端工厂 (Wasm vs Tauri 自动选择)
    │   ├── protocol.ts   # 二进制协议 TS 类型 + 解码器
    │   ├── wasmBackend.ts # WASM 后端实现 (Web Worker)
    │   ├── tauriBackend.ts # Tauri 后端实现
    │   └── sim.worker.ts  # Web Worker：承载 WasmSimulator
    ├── board/              # board.json 声明式板卡（schema / loader / presets）
    ├── devices/
    │   ├── types.ts        # VirtualDevice 接口定义
    │   ├── boardRenderer.ts # 画布底板与设备容器
    │   ├── matrixKeypad.ts  # 4×4 矩阵键盘虚拟外设
    │   ├── logicAnalyzer.ts # 8 通道逻辑分析仪
    │   ├── ledArray.ts      # LED 阵列
    │   ├── sevenSeg4.ts     # 4 位七段数码管
    │   └── lcd1602.ts       # LCD1602 字符液晶
    └── wasm/               # wasm-pack 生成的 WASM 绑定（pnpm build:wasm 生成，不入库）
```

> 这是 Web 端与桌面端**唯一**的前端源码：`apps/desktop/vite.config.ts` 以 `apps/web` 为 root 构建，并把 `../wasm/pulse51_wasm` 别名到 `apps/desktop/wasm-stub`，桌面端构建无需先编译 WASM。

## 2. 后端架构

### 2.1 后端自动选择 (`backend/index.ts`)

```ts
export function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function createSimulatorBackend(): SimulatorBackend {
  return isTauriEnv() ? new TauriSimulatorBackend() : new WasmSimulatorBackend();
}
```

- 浏览器环境 → `WasmSimulatorBackend`（Web Worker + WASM）。
- Tauri 环境 → `TauriSimulatorBackend`（Tauri invoke + Rust 后端）。

### 2.2 WASM 后端 (`wasmBackend.ts` + `sim.worker.ts`)

WASM 后端运行在专属 Web Worker 中，避免阻塞主线程渲染：

1. `bootstrap()` 初始化 `WasmSimulator`（`pulse51-wasm` 生成的 WASM 绑定）。
2. 主线程通过 `worker.postMessage(cmd)` 发送命令（`loadHex` / `runFrame` / `step` / `reset` 等）。
3. Worker 执行后用 `postMessage(..., [snapshot.buffer, events.buffer])` 以 **Transferable ArrayBuffer** 零拷贝返回二进制帧。
4. 主线程 `decodeSnapshot` / `decodeEvents` 解码，驱动虚拟外设渲染。

### 2.3 后端接口 (`SimulatorBackend`)

两种后端实现 `backend/types.ts` 中定义的 `SimulatorBackend` 接口：

| 方法 / 回调 | 说明 |
|------|------|
| `loadHexText(hex, source)` | 加载 Intel HEX 文本，返回写入字节数的 Promise（解析失败则 reject） |
| `play()` / `pause()` / `isRunning()` | 播放 / 暂停仿真帧循环 |
| `step()` | 单步执行一条指令（调试用） |
| `reset()` | 复位仿真器 |
| `setBreakpoint(addr, enabled)` | 设置/清除 PC 断点 |
| `setPortIn(port, value)` | 设置端口外部输入电平 |
| `setPortKeypadMask(port, mask)` | 设置矩阵键盘按键掩码 |
| `sendUartText(text)` | 向串口 RX FIFO 注入文本 |
| `disassemble(startPc, count)` | 反汇编指定范围指令，返回 TSV |
| `dispose()` | 释放 Worker / 后端资源 |
| `onReady` / `onFrame` / `onUartTx` / `onBreakpoint` / `onError` / `onHexLoaded` / `onRunStateChange` | 事件回调 |

`TauriSimulatorBackend` 另有桌面专属方法：`loadHexFile(path, autoReload)`、`compileAndLoadC(cPath)`、`readBoardJson(path)`。

### 2.4 帧循环与时序

前端 `play()` 启动 `requestAnimationFrame` 循环，每帧：

```
dtMs = min(now - lastTs, 50ms)           // 单帧最多 50ms，避免切后台积压
budget = floor(dtMs × (clockHz / 12) / 1000 × speedMultiplier)
send runFrame(budget) → 收到二进制帧 → 解码 → 渲染
```

- 默认 `clockHz = 11_059_200`（11.0592 MHz，常见 8051 晶振）。
- 8051 每条指令最少 12 个时钟周期，故 `machine_cycles_per_sec = clockHz / 12 = 921,600`。
- `speedMultiplier` 由工具栏速度下拉框动态调节（0.01× ～ 10×，默认 1×）。
- `inFlight` 标志保证同一时刻只有一个帧请求在飞行。

## 3. 二进制协议 (Wire)

前后端共用 `apps/web/src/backend/protocol.ts` 定义的 TS 类型与解码器，与 Rust 端 `wire.rs` 布局完全一致：

- **CpuSnapshot**：404 字节，包含 pc、totalCycles、pins(4)、latches(4)、status、irqActiveMask、iram(256)、sfr(128)。
- **SimEvent**：8 字节，包含 cycleOffset、kind、port、value。
- `decodeSnapshot(buf)` / `decodeEvents(buf)`：从 `Uint8Array` 解码为 TS 对象。

详细布局见 [docs/wire.md](./wire.md)。

### 事件种类 (前后端一致)

| 值 | 名称 | 含义 |
|----|------|------|
| 0 | `None` | 空 |
| 1 | `PinChange` | 引脚电平变化 |
| 2 | `UartTx` | UART 发送字节 |
| 3 | `BreakpointHit` | 命中断点 |

前端根据 `snapshot.status === 1` 判断命中断点并自动暂停；根据 `EventKind.UartTx` 事件提取发送字节并桥接到串口终端。

## 4. 虚拟外设 (`devices/`)

每个虚拟外设实现 `VirtualDevice` 接口：

```ts
export interface VirtualDevice {
  readonly id: string;
  update(events: readonly SimEvent[], prevPins: Uint8Array, snapshot: CpuSnapshot, frameCycles: number): void;
  reset(): void;
  render(ctx: CanvasRenderingContext2D): void;
}
```

画板 `BoardRenderer` 维护设备列表，每帧依次调用 `update`（传入本帧事件和前帧引脚快照）再 `render`。

### 4.1 4×4 矩阵键盘 (`matrixKeypad.ts`)

- 绑定端口 P1，屏幕上显示 4×4 按键网格。
- 支持鼠标点击按下/释放，实时计算 `keypad_mask`（bit `(r*4+c)` 表示第 r 行第 c 列按下）。
- 双向扫描支持：行扫描（行拉低 → 列被拉低）和列扫描/线翻转（列拉低 → 行被拉低）。
- 无按键时 `keypad_mask == 0`，`read_pin()` 直接返回 `latch & external_in`，热路径零开销。

### 4.2 8 通道逻辑分析仪 (`logicAnalyzer.ts`)

- 记录 `PinChange` 事件的边沿，按 `cycleOffset` 排序放入滚动时间窗口。
- 默认窗口 `windowCycles = 10,000` 个机器周期。
- 支持滚轮缩放时间轴（放大/缩小）。
- 上升沿 / 下降沿单次触发冻结。

### 4.3 其他外设

- `ledArray.ts`：LED 阵列，根据端口引脚电平点亮/熄灭。
- `sevenSeg4.ts`：4 位七段数码管，显示端口数值。
- `lcd1602.ts`：LCD1602 字符液晶，渲染端口数据为字符。

## 5. 主应用 (`App.tsx`)

`App.tsx` 负责：

1. 在挂载时**仅创建一次**后端（`useEffect(..., [])`），板卡 / 后端实例存放在 `ref` 中，帧回调始终读取最新板卡，切换板卡不会重建 Worker。
2. 固件加载：工具栏 **打开固件**（`.hex` / `.ihx`）或把文件拖进窗口；拖入 `.json` 则导入自定义板卡。
3. 工具栏：运行/暂停（F5）、单步（F10）、复位（F6）、仿真速度、板卡预设切换。
4. 状态栏：固件名、运行状态、累计机器周期、按晶振换算的仿真时间。
5. 侧栏：
   - **CPU**：PC/A/B/SP/DPTR/PSW、当前寄存器组 R0–R7、定时器/中断/串口 SFR（变化高亮），端口引脚/锁存器；点击端口位可模拟外部拉低（按键/开关）。
   - **反汇编**：PC 处窗口，点击左侧槽位切换断点；运行中节流刷新。
   - **串口终端**：显示 `UartTx` 字节，输入框发送到 RX FIFO（可选 CRLF / LF / 无行尾）。
6. 画布由 `board/loader.ts` 按 board.json 构建外设并绑定指针/滚轮事件。

## 6. 使用方法

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-pack
pnpm install
pnpm build:wasm                     # 生成 apps/web/src/wasm/
pnpm dev:web                        # http://localhost:5173
pnpm --filter @pulse51/web build    # 生产构建 → apps/web/dist
```

快速体验：打开页面后加载 `examples/firmware/marquee_uart.hex`，点 **运行**，串口终端输出 `Hello, Pulse51!`，P1 LED 流水；在 CPU 面板点 P3 的第 2 位（模拟按住 P3.2）流水灯暂停。

> 注意：未执行 `pnpm build:wasm` 时 `src/wasm/` 不存在，Web 端无法启动仿真。

## 7. 与 Tauri 桌面端的关系

桌面端直接以 `apps/web` 为 Vite root 构建，运行时检测 `__TAURI_INTERNALS__` 切换为 `TauriSimulatorBackend`，其余虚拟外设、画布渲染、协议解码完全一致。桌面端额外支持：

- 拖入 `.hex` / `.ihx`（按路径加载并自动热重载）、`.c`（调用 sdcc 编译）、`.json`（板卡）；也可在路径输入框中输入绝对路径。
- Tauri 命令调用原生 Rust 后端而非 Web Worker。

## 8. 设计决策

| 决策 | 理由 |
|------|------|
| Web Worker 承载 WASM | 避免仿真帧循环阻塞主线程渲染 |
| Transferable ArrayBuffer | 二进制帧零拷贝传输，减少 GC 压力 |
| 固定 404B 快照 + 8B 事件 | 前端可预分配缓冲区，每帧解码开销固定 |
| `inFlight` 串行帧请求 | 避免积压过多未处理帧导致内存增长 |
| 单帧 dt 上限 50ms | 切回标签页后避免瞬间爆发大量周期 |
| 外设构造先展开 config 再 `??` 补默认 | board.json 未写的属性以 `undefined` 传入，若默认值在前会被覆盖 |

## 9. 相关文档

- [docs/wire.md](./wire.md) — 二进制帧协议详细布局
- [docs/desktop.md](./desktop.md) — Tauri 桌面应用集成
- [docs/architecture.md](./architecture.md) — 系统架构与核心模块
