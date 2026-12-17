# Pulse51 Tauri 桌面应用集成

Pulse51 桌面应用基于 **Tauri v2 + Rust**，前端与 Web 端（Vite + Preact + TypeScript）共享同一套 UI 代码，后端运行原生 Rust 仿真器（`pulse51-core`），支持本地 `.hex` 固件加载、SDCC C 源码级调试、文件热重载以及二进制 Wire 帧通过 Tauri `invoke` 传输。

## 1. 项目结构

```
apps/desktop/
├── index.html
├── package.json
├── vite.config.ts
└── src/                  # 与 apps/web/src 完全共享的前端代码
│   ├── main.tsx
│   ├── App.tsx
│   ├── backend/
│   ├── devices/
│   └── wasm/             # 空（桌面端不使用 WASM）
└── src-tauri/            # Tauri Rust 后端
    ├── Cargo.toml
    ├── build.rs          # tauri_build::build()
    ├── tauri.conf.json   # Tauri v2 配置
    └── src/
        ├── main.rs       # 入口：pulse51_desktop_lib::run()
        └── lib.rs        # Tauri 命令 + SimState 状态管理
```

## 2. 核心组件

### 2.1 SimState (`src-tauri/src/lib.rs`)

`SimState` 是桌面端的仿真器状态容器，内部包装 `Arc<Mutex<SimInner>>`，确保多个 Tauri 命令并发调用时线程安全：

| 字段 | 类型 | 说明 |
|------|------|------|
| `inner` | `Arc<Mutex<SimInner>>` | 仿真器核心状态 |
| `watcher` | `Mutex<Option<RecommendedWatcher>>` | `.hex` 文件变更监听器（热重载） |

`SimInner` 包含：

| 字段 | 类型 | 说明 |
|------|------|------|
| `mcu` | `Mcu` | Pulse51 核心仿真器实例 |
| `last_status` | `u8` | 上一帧状态 (0=正常, 1=断点) |
| `debug_map` | `DebugMap` | SDCC `.cdb` 解析后的 C 源码级调试映射 |

### 2.2 Tauri 命令一览

所有命令均注册在 `tauri::generate_handler![...]` 中，前端通过 `@tauri-apps/api/core` 的 `invoke` 调用：

| 命令 | 参数 | 返回 | 说明 |
|------|------|------|------|
| `sim_load_hex_file` | `{ path, auto_reload }` → `Response(ArrayBuffer)` | 二进制帧 (404B + 事件流) | 加载本地 `.hex` 固件，可选开启目录文件监听热重载 |
| `sim_run_frame` | `{ budget: u64 }` → `Response(ArrayBuffer)` | 二进制帧 | 执行 `budget` 个机器周期，打包状态快照 |
| `sim_step` | `{}` → `Response(ArrayBuffer)` | 二进制帧 | 单步执行一条指令 |
| `sim_reset` | `{}` → `Response(ArrayBuffer)` | 二进制帧 | 复位仿真器 |
| `sim_set_breakpoint` | `{ addr: u16, enabled: bool }` → 空 | — | 设置/清除 PC 断点 |
| `sim_set_port_in` | `{ port: u8, value: u8 }` → 空 | — | 设置端口外部输入电平 (P0–P3) |
| `sim_set_port_keypad_mask` | `{ port: u8, mask: u16 }` → 空 | — | 设置 4×4 矩阵键盘按键掩码 |
| `sim_uart_rx` | `{ bytes: Vec<u8> }` → `usize` | 成功入队字节数 | 向 UART RX FIFO 注入字节 |
| `sim_disassemble` | `{ start_pc: u16, count: usize }` → `String` | TSV 文本 | 反汇编指定范围指令 |
| `sim_compile_and_load_c` | `{ c_path: String }` → `CompileResult` | 编译结果 | 调用 `sdcc --debug` 编译 C 文件，加载 `.ihx` + `.cdb` |
| `sim_toggle_source_breakpoint` | `{ file, line, enabled }` → `Option<u16>` | 实际绑定的 ROM 地址 | 点击 C 源码行号设置/取消源码断点 |
| `sim_lookup_pc` | `{ pc: u16 }` → `Option<SourceLocDto>` | C 源码位置 | PC 反查 C 源码文件与行号 |
| `sim_step_source` | `{ mode: String }` → `Response(ArrayBuffer)` | 二进制帧 | C 源码级单步 (into/over/out) |

### 2.3 热重载 (`.hex` 文件监听)

`sim_load_hex_file` 可开启 `auto_reload = true`，使用 `notify` crate 监听固件所在目录（非递归）：

- 编译器（SDCC）重新生成 `.hex` 时，通过原子重命名写入文件，`notify` 捕获 `Modify` / `Create` 事件。
- 加入 **150ms 防抖**，避免编译器连续写盘触发多次重载。
- 文件落盘后轻微等待 30ms，再重新 `load_hex`，并向前端发送 Tauri 事件 `pulse51://hex-reloaded`，携带 `{ path, bytes }`。
- 前端收到事件后，若处于暂停状态则立即拉取一帧复位快照刷新 UI。

## 3. 前后端通信

桌面端前端（`apps/desktop/src`）与 Web 端（`apps/web/src`）代码完全共享，差异仅在后端：

| 方面 | Web 端 (WASM) | 桌面端 (Tauri) |
|------|-------------|--------------|
| 后端类 | `WasmSimulatorBackend` | `TauriSimulatorBackend` |
| 传输方式 | Web Worker `postMessage` + Transferable ArrayBuffer | Tauri `invoke<ArrayBuffer>` |
| 帧解码 | 共用 `protocol.ts` `decodeSnapshot` / `decodeEvents` | 完全相同 |
| `.hex` 加载 | 用户粘贴 HEX 文本 | 本地文件路径 + 自动热重载 |
| C 源码调试 | 不支持（无本地文件系统） | 支持 `sdcc --debug` 编译 + `.cdb` 源码级断点/单步 |

`TauriSimulatorBackend`（`apps/web/src/backend/tauriBackend.ts`，与 Web 端共用文件）实现：

- `loadHexFile(path, autoReload)` → `invoke("sim_load_hex_file", ...)`
- `play()` / `pause()` / `step()` / `reset()` → 对应 Tauri 命令
- `runFrame(budget)` → `invoke("sim_run_frame", { budget })`，返回 `ArrayBuffer`
- `setBreakpoint` / `setPortIn` / `setPortKeypadMask` / `sendUartText` / `disassemble` → 各自 Tauri 命令
- 帧循环使用 `requestAnimationFrame`，单帧 `dt` 上限 50ms，`inFlight` 串行化帧请求。

## 4. C 源码级调试 (桌面端专属)

桌面端通过 `sim_compile_and_load_c` 一键完成：

1. 调用 `sdcc -mmcs51 --debug --model-small -o <out>.ihx <src>.c` 编译 C 文件，同时生成 `.ihx` 和 `.cdb` 调试信息。
2. `load_hex()` 加载 `.ihx` 固件到 ROM。
3. `DebugMap::parse_cdb()` 解析 `.cdb`，建立 PC ↔ C 源码行号双向映射。
4. 返回 `CompileResult { ihx_path, cdb_loaded, current_loc }`，前端据此显示当前 PC 对应的源码位置。

源码级断点与单步：

| 操作 | Tauri 命令 | 说明 |
|------|-----------|------|
| 点击源码行设断点 | `sim_toggle_source_breakpoint` | `DebugMap::addr_for_line(file, line)` 查 ROM 地址 → `Mcu::set_breakpoint` |
| PC 反查源码行 | `sim_lookup_pc` | `DebugMap::lookup_pc(pc)` 二分定位 |
| 源码单步 (into/over/out) | `sim_step_source` | `Mcu::step_source(dbg, mode, 20000)`，基于 SP ±2 特性 |

详细调试原理见 [docs/debug.md](./debug.md)。

## 5. 使用方法

```bash
# 进入桌面端目录
cd apps/desktop

# 安装前端依赖
pnpm install

# 开发模式 (需 Tauri CLI)
pnpm tauri dev

# 生产构建
pnpm tauri build

# 或单独构建 Rust 后端
cd src-tauri
cargo build --release
```

### 前置条件

- Rust 工具链 + `wasm32-unknown-unknown` target（Web 端用，桌面端非必需）
- Node.js + pnpm
- Tauri CLI (`cargo install tauri-cli --version 2`)
- 系统依赖：根据 Tauri v2 文档安装 WebView2 (Windows) / WebKitGTK (Linux) / Cocoa (macOS)

### C 源码调试前置

- 系统需安装 `sdcc`（用于 `sim_compile_and_load_c`）。

## 6. 配置文件

### `tauri.conf.json` 关键项

```json
{
  "productName": "Pulse51",
  "identifier": "com.pulse51.desktop",
  "build": {
    "beforeDevCommand": "pnpm dev",
    "beforeBuildCommand": "pnpm build",
    "frontendDist": "../src",
    "devUrl": "http://localhost:5173"
  },
  "app": {
    "windows": [
      {
        "title": "Pulse51 8051 仿真器",
        "width": 1200,
        "height": 800,
        "resizable": true
      }
    ],
    "security": {
      "csp": null
    }
  }
}
```

- `frontendDist: "../src"`：前端构建产出与 Web 端共用 `apps/desktop/src`。
- `beforeDevCommand: "pnpm dev"`：开发时先启动 Vite dev server。

### `Cargo.toml` 依赖

| 依赖 | 用途 |
|------|------|
| `pulse51-core` | 核心仿真器库 (路径依赖) |
| `tauri` (v2) | Tauri 框架 |
| `notify` (v7) | `.hex` 文件变更监听（热重载） |
| `serde` (derive) | 命令返回结果的 JSON 序列化 |
| `tauri-build` (build-dependency) | Tauri 构建宏 |

## 7. 设计决策

| 决策 | 理由 |
|------|------|
| 前端代码与 Web 端完全共享 | 减少重复维护，虚拟外设、画布渲染、协议解码一致 |
| 后端用原生 Rust 而非 WASM | 桌面端无需 WASM 编译步骤，启动更快，可直接调用 `pulse51-core` |
| `Arc<Mutex<SimInner>>` | Tauri 命令可能并发调用，Mutex 保证仿真器状态一致性 |
| 二进制帧而非 JSON 序列化 | 与 Web 端共用同一 Wire 布局，零 JSON 开销 |
| `notify` 监听固件目录 | 适配 SDCC 等编译器原子重命名写入，实现编译后自动刷新仿真器 |
| `.cdb` 源码级调试 | SDCC 原生调试信息格式，无需修改编译器工具链 |

## 8. 相关文档

- [docs/wire.md](./wire.md) — 二进制帧协议详细布局
- [docs/web.md](./web.md) — Web 前端集成与虚拟外设 (前端代码共用)
- [docs/debug.md](./debug.md) — 反汇编与 C 源码级调试
- [docs/architecture.md](./architecture.md) — 系统架构与核心模块
