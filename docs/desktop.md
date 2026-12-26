# Pulse Tauri 桌面应用集成

Pulse 桌面应用基于 **Tauri v2 + Rust**，前端与 Web 端（Vite + Preact + TypeScript）共享同一套 UI 代码，后端运行原生 Rust 仿真器（`pulse-sim`），支持本地 `.hex` 固件加载、SDCC C 源码级调试、文件热重载以及二进制 Wire 帧通过 Tauri `invoke` 传输。

## 1. 项目结构

```
apps/desktop/
├── package.json
├── vite.config.ts        # root = ../web（与 Web 端共用源码），输出 apps/desktop/dist
├── wasm-stub/            # WASM 绑定占位模块（桌面端不加载 WASM，构建时别名替换）
└── src-tauri/            # Tauri Rust 后端
    ├── Cargo.toml
    ├── build.rs          # tauri_build::build()
    ├── tauri.conf.json   # Tauri v2 配置与安装包 bundle/图标声明
    ├── icons/            # 多尺寸应用图标（32/64/128/256 PNG, .icns, .ico）
    ├── capabilities/
    │   └── default.json  # 主窗口权限（core:default：事件监听、拖拽事件）
    └── src/
        ├── main.rs       # 入口：pulse_desktop_lib::run()
        ├── lib.rs        # Tauri Builder 注册与集成测试
        ├── state.rs      # ActiveSession / SimInner / SimState 会话调度与热重载
        ├── commands/     # 按领域拆分的 Tauri 命令（sim / debug / toolchain / qemu / gdb）
        ├── toolchain.rs  # 多架构 C 源码编译（sdcc / arm-none-eabi-gcc / riscv32-gcc）
        └── gdb_server.rs # 本地 GDB RSP Server（127.0.0.1:3333，target.xml / RLE / NAK / FPU / vCont / Z2-Z4 观察点）
```

前端源码只在 `apps/web/src` 维护一份，详见 [docs/web.md](./web.md)。

## 2. 核心组件

### 2.1 SimState (`src-tauri/src/state.rs`)

`SimState` 是桌面端的仿真器状态容器，内部包装 `Arc<Mutex<SimInner>>`，确保多个 Tauri 命令并发调用时线程安全：

| 字段 | 类型 | 说明 |
|------|------|------|
| `inner` | `Arc<Mutex<SimInner>>` | 仿真器核心与 QEMU 会话状态 |
| `watcher` | `Mutex<Option<RecommendedWatcher>>` | 固件文件变更监听器（热重载） |
| `gdb_server` | `Mutex<Option<GdbServerHandle>>` | 本地 GDB RSP Server 句柄 |
| `qemu_downloading` | `Arc<AtomicBool>` | QEMU 运行时下载互斥标志 |
| `qemu_download_cancel` | `Arc<AtomicBool>` | QEMU 下载取消信号 |

`SimInner` 包含：

| 字段 | 类型 | 说明 |
|------|------|------|
| `sim` | `ActiveSession` | `ActiveSession::Native(Box<Simulator>)` 或 `ActiveSession::Qemu(Box<QemuSession>)`，统一实现 `SimSession` |
| `c_source` | `Option<PathBuf>` | 最近一次编译的 `.c` 绝对路径（定位源码；加载外部固件时清空） |
| `qemu_custom_path` | `Option<PathBuf>` | 用户指定的本地 QEMU 可执行路径 |
| `qemu_app_data_dir` | `Option<PathBuf>` | Tauri `app_data_dir`（托管下载的 QEMU 运行时目录） |

### 2.2 Tauri 命令一览

所有命令均注册在 `tauri::generate_handler![...]` 中，前端通过 `@tauri-apps/api/core` 的 `invoke` 调用。

> 注意：Tauri v2 将 Rust 的 snake_case 参数名映射为 JS 端 camelCase，如 `start_pc` → `startPc`、`c_path` → `cPath`、`auto_reload` → `autoReload`。

| 命令 | 参数 | 返回 | 说明 |
|------|------|------|------|
| `sim_pick_file` | `{ title, filterName, extensions }` → `Option<String>` | 选中文件路径 | 弹出系统原生文件选择对话框 |
| `sim_load_firmware_bytes` | `{ format, data, baseAddr }` → `Response(ArrayBuffer)` | 二进制帧 | 从内存字节加载 `.ihx`/`.hex`/`.elf`/`.bin`/`.esp-flash` 多架构固件（停止旧的热重载监听） |
| `sim_load_firmware` | `{ modelId, format, path, baseAddr, autoReload, qemuOptions }` → `Response(ArrayBuffer)` | 二进制帧 | 统一本地固件加载入口：按型号切换 Native/QEMU 会话，`.hex`/`.ihx` 自动载入伴随 `.cdb`/`.c` 并可选热重载，发送 `pulse://session-meta` |
| `sim_pause` | `{}` → 空 | — | 通知仿真会话（含 QEMU）暂停执行 |
| `sim_attach_tft` | `{ controller, width, height, xOffset, yOffset, round, spiChannel, dcPin, csPin, rstPin, blPin }` → 空 | — | 挂载虚拟彩色 TFT LCD 控制器并绑定 SPI/FSMC |
| `sim_detach_tft` | `{}` → 空 | — | 卸载当前虚拟彩色 TFT LCD 控制器 |
| `sim_take_tft_dirty_frame` | `{}` → `Response(Vec<u8>)` | 脏矩形头 + RGBA 像素 | 拉取并清除最近一次 TFT 脏区帧缓冲（无变化返回空） |
| `sim_set_cycle_accurate_timing` / `sim_get_cycle_accurate_timing` | `{ enabled: bool }` / `{}` | 空 / `bool` | 开关或查询 USART/SPI/I2C/ADC 周期级时序 |
| `sim_configure_eth_lan` | `{ enabled: bool }` | `String` | 启停 ETH 虚拟局域网应答器（ARP/ICMP/DHCP） |
| `sim_configure_sd_image` / `sim_detach_sd_image` / `sim_export_sd_image` | `{ data: Vec<u8> }` / `{}` | `String` / 空 / `Response(Vec<u8>)` | 挂载（空数组生成 1MB 空白卡）、卸载或导出 SDIO/SDMMC SDHC `.img` 镜像 |
| `sim_configure_usb_host` / `sim_usb_host_write` / `sim_usb_host_take_rx` | `{ mode: String }` / `{ data: Vec<u8> }` / `{}` | `String` / 空 / `Response(Vec<u8>)` | 配置虚拟 USB 主机（`off`/`cdc`/`hid`/`msc`）并注入/拉取主机侧数据 |
| `sim_configure_camera_bars` / `sim_configure_camera_ppm` / `sim_detach_camera` | `{ width, height, sensor }` / `{ ppmBytes, sensor }` / `{}` | `String` / 空 | 挂载 DCMI 彩条源或 P6 PPM 静态图及可选 OV2640/OV7670 SCCB 从机，或卸载摄像头 |
| `sim_dcmi_trigger_capture` / `sim_dcmi_preview_frame` | `{}` | `bool` / `Response(Vec<u8>)` | 触发 DCMI 抓拍并拉取 `[w: u16 LE, h: u16 LE] + RGBA8888` 预览帧 |
| `sim_fetch_snapshot` | `{}` → `Response(ArrayBuffer)` | 二进制帧 | 无副作用读取最新完整快照，不清除事件状态 |
| `sim_list_mcu_profiles` | `{}` → `String` | JSON 数组 | 获取内置 20 款 MCU 型号档案 |
| `sim_get_mcu_profile` | `{}` → `String` | JSON 对象 | 获取当前激活 MCU 型号档案 |
| `sim_set_mcu_model` | `{ modelId: String }` → `String` | 激活型号 JSON | 切换 MCU 型号（Native/QEMU 自动切换）并迁移已挂载总线器件 |
| `sim_set_clock_hz` | `{ hz: u32 }` → 空 | — | 同步晶振/主频（供总线器件与时间换算） |
| `sim_set_bus_devices` | `{ spec: String }` → 空 | — | 替换全部核心总线器件（换行分隔，空串卸载） |
| `sim_set_bus_device_param` | `{ index: usize, key: String, value: f64 }` → 空 | — | 设置核心总线器件参数（`temp_mc` / `epoch` / `clear`） |
| `sim_get_bus_device_state` | `{ index: usize }` → `String` | 分号分隔状态串 | 查询核心总线器件状态（温度 / EEPROM 内存 / RTC 时间） |
| `sim_read_board_json` | `{ path }` → `String` | JSON 文本 | 读取拖入的 board.json（限 `.json` 扩展名、≤ 1 MiB） |
| `sim_run_frame` | `{ budget: u64 }` → `Response(ArrayBuffer)` | 二进制帧 | 执行 `budget` 个机器周期（或拉取 QEMU 聚合帧），打包状态快照 |
| `sim_step` | `{}` → `Response(ArrayBuffer)` | 二进制帧 | 单步执行一条指令 |
| `sim_reset` | `{}` → `Response(ArrayBuffer)` | 二进制帧 | 复位仿真器 |
| `sim_set_breakpoint` | `{ addr: u32, enabled: bool }` → 空 | — | 设置/清除 32 位 PC 断点 |
| `sim_set_port_in` | `{ port: u8, value: u8 }` → 空 | — | 设置端口外部输入电平 (P0–P3) |
| `sim_set_port_keypad_mask` | `{ port: u8, mask: u16 }` → 空 | — | 设置 4×4 矩阵键盘按键掩码 |
| `sim_set_pin_input` | `{ pinId: u16, level: u8, analogMv: u16 }` → 空 | — | 设置多架构通用引脚数字/模拟输入电平 |
| `sim_uart_rx` | `{ bytes: Vec<u8> }` → `usize` | 成功入队字节数 | 向 UART RX FIFO 注入字节 |
| `sim_disassemble` | `{ startPc: u32, count: usize }` → `String` | TSV 文本 | 反汇编指定范围指令 |
| `sim_read_memory` | `{ space: u8, addr: u32, len: u32 }` → `Response(Vec<u8>)` | 原始字节 | 读取 `0=ROM/Flash`、`1=XRAM/SRAM`、`2=物理总线/无副作用 MMIO` |
| `sim_write_register_or_mem` | `{ space: u8, addr: u32, value: u32 }` → 空 | — | 暂停态调试改值（IRAM/SFR/XRAM/PC） |
| `sim_get_globals` | `{}` → `String` | TSV 文本 | 获取 `.cdb` / ELF 全局变量表 `name\tspace\taddr\tsize` |
| `sim_load_cdb` | `{ cdb: String }` → 空 | — | 手动加载 `.cdb` 调试符号文本 |
| `sim_wifi_control` | `{ req: WifiControlRequest }` → `WifiControlResponse` | 虚拟 Wi-Fi 状态 | 管理 QEMU 会话虚拟 AP、弱网延迟及 `127.0.0.1` 端口转发 |
| `sim_qemu_status` | `{}` → `QemuRuntimeStatus` | 运行时状态 | 查询 `qemu-system-xtensa` / `riscv32` 探测与安装路径 |
| `sim_qemu_manifest` | `{ arch?: String }` → `QemuDownloadManifest` | 下载清单 | 按架构（`xtensa` / `riscv32`）与宿主机平台返回官方 QEMU 下载元数据 |
| `sim_qemu_download` | `{ arch?: String }` → `QemuRuntimeStatus` | 安装后状态 | 流式下载并校验 SHA-256，推送 `pulse://qemu-download-progress` |
| `sim_qemu_download_cancel` | `{}` → 空 | — | 取消正在进行的 QEMU 下载任务 |
| `sim_set_qemu_path` | `{ path: String }` → `QemuRuntimeStatus` | 更新后状态 | 手动指定并校验支持 ESP 机型的 QEMU 可执行路径 |
| `sim_compile_and_load_c` | `{ cPath }` → `CompileResult` | 编译结果（含输出路径、`cdbLoaded`、`toolchain`、编译器 `log`） | 按当前激活 MCU 架构调用 `sdcc`（8051）/ `arm-none-eabi-gcc`（STM32）/ `riscv32-gcc`（ESP32-C3）编译 `.c` 并自动加载 `.ihx+.cdb` 或 `.elf`（含 DWARF 调试映射） |
| `sim_save_and_compile_c` | `{ fileName, content, filePath }` → `CompileResult` | 编译结果（含编译器 `log` 与 `toolchain`） | 将内置编辑器中的 C 源码写盘（未传 `filePath` 时安全写入临时 `pulse-scratch` 目录）并立即调用当前架构编译器编译加载 |
| `sim_detect_toolchains` | `{}` → `Vec<ToolchainInfoDto>` | 各架构编译器可用性与版本 | 探测宿主机 `sdcc`、`arm-none-eabi-gcc` 与 `riscv32-esp-elf-gcc` / `riscv32-unknown-elf-gcc` 安装状态 |
| `sim_gdb_server_start` | `{ port?: u16 }` → `GdbServerStatusDto` | 服务地址、端口与架构 | 在 `127.0.0.1` 启动本地 GDB RSP Server（默认 `3333`，支持 8051 / STM32 / ESP32-C3，含 `target.xml` `qXfer:features:read+`、RLE/NAK、Cortex-M4F FPU 寄存器与 `vCont` watchpoint 上报） |
| `sim_gdb_server_stop` | `{}` → `GdbServerStatusDto` | 停服后的状态 | 停止本地 GDB RSP Server |
| `sim_gdb_server_status` | `{}` → `GdbServerStatusDto` | 当前运行与连接状态 | 查询本地 GDB RSP Server 状态 |
| `sim_get_call_stack` | `{}` → `String` | TSV 文本 | 返回调用栈 `pc_hex\tsp_hex\tfunc\toffset\tfile\tline` |
| `sim_get_frame_locals` | `{ frameIdx: usize }` → `String` | TSV 文本 | 返回指定调用帧局部变量/参数实时值 |
| `sim_toggle_source_breakpoint` | `{ file, line, enabled }` → `Option<u32>` | 实际绑定的 ROM/Flash 地址 | 点击 C 源码行号设置/取消源码断点 |
| `sim_lookup_pc` | `{ pc: u32 }` → `Option<SourceLocDto>` | C 源码位置 | PC 反查 C 源码文件与行号 |
| `sim_step_source` | `{ mode: String }` → `Response(ArrayBuffer)` | 二进制帧 | C 源码级单步 (into/over/out) |
| `sim_debug_info` | `{}` → `DebugInfoDto` | 源文件全文 + 可设断点行 `[(line, addr)]` | 供前端源码视图渲染；仅读取 `.cdb`/ELF 引用且位于源码同目录的文件（≤ 2 MiB） |

### 2.3 热重载 (`.hex` 文件监听)

`sim_load_firmware` 在加载 `.hex`/`.ihx` 时可开启 `auto_reload = true`，使用 `notify` crate 监听固件所在目录（非递归）：

- 编译器（SDCC）重新生成 `.hex` 时，通过原子重命名写入文件，`notify` 捕获 `Modify` / `Create` 事件（同时匹配规范化完整路径与文件名兜底，兼容符号链接差异）。
- 加入 **150ms 尾沿防抖**，避免编译器连续写盘触发多次重载；加载新固件失败时保留既有文件监听不被销毁。
- 文件落盘后轻微等待 30ms，再通过统一的 `load_firmware_by_format` 重新加载固件，并向前端发送 Tauri 事件 `pulse://hex-reloaded`，携带 `{ path, bytes }`。
- 前端收到事件后，若处于暂停状态则立即拉取一帧复位快照刷新 UI。

## 3. 前后端通信

桌面端与 Web 端共用 `apps/web/src`，差异仅在后端：

| 方面 | Web 端 (WASM) | 桌面端 (Tauri) |
|------|-------------|--------------|
| 后端类 | `WasmSimulatorBackend` | `TauriSimulatorBackend` |
| 传输方式 | Web Worker `postMessage` + Transferable ArrayBuffer | Tauri `invoke<ArrayBuffer>` |
| 帧解码 | 共用 `protocol.ts` `decodeSnapshot` / `decodeEvents` | 完全相同 |
| `.hex` 加载 | 文件选择框 / HTML5 拖拽（`loadFirmware({ kind: "bytes", ... })`） | 文件选择框，或原生拖拽（`loadFirmware({ kind: "file", autoReload: true, ... })`） |
| C 源码编译 | 不支持（无本地文件系统） | 拖入 `.c` 或输入路径 → `sdcc --debug` 编译并加载 `.ihx` + `.cdb` |

`TauriSimulatorBackend`（`apps/web/src/backend/tauriBackend.ts`，与 Web 端共用文件）实现：

- `loadFirmware(req)` → `kind: "bytes"` 调 `invoke("sim_load_firmware_bytes", ...)`，`kind: "file"` 调 `invoke("sim_load_firmware", ...)`
- `compileAndLoadC(cPath)` → `invoke("sim_compile_and_load_c", ...)`
- `saveAndCompileC(fileName, content, filePath)` → `invoke("sim_save_and_compile_c", ...)`
- `play()` / `pause()` / `step()` / `reset()` → 对应 Tauri 命令
- `runFrame(budget)` → `invoke("sim_run_frame", { budget })`，返回 `ArrayBuffer`
- `setBreakpoint` / `setPortIn` / `setPortKeypadMask` / `sendUartText` / `disassemble` → 各自 Tauri 命令
- 帧循环使用 `requestAnimationFrame`，单帧 `dt` 上限 50ms，`inFlight` 串行化帧请求。

## 4. 多架构 C 源码级调试 (桌面端专属)

桌面端通过 `sim_compile_and_load_c` / `sim_save_and_compile_c`（实现位于 `toolchain.rs`）按当前激活 MCU 架构自动选择编译器并完成加载：

1. **MCS-51 (8051/STC)**：调用 `sdcc -mmcs51 --debug --model-small -o <out>.ihx <src>.c` 生成 `.ihx` 与 `.cdb`，经 `DebugMap::parse_cdb()` 建立 PC ↔ C 行号映射。
2. **STM32 (ARM Cortex-M0/M3/M4F)**：自动生成对应芯片 `flash_base`/`ram_base` 的 `pulse_arm.ld` 与 `pulse_arm_startup.c`（向量表 + `.data`/`.bss` 初始化），调用 `arm-none-eabi-gcc -mcpu=cortex-m0|cortex-m3|cortex-m4 -mthumb -g -nostdlib`（`STM32F4` 自动追加 `-mfpu=fpv4-sp-d16 -mfloat-abi=hard` 并在启动代码中使能 `CPACR` FPU 访问）输出 `.elf`，并由 `pulse-debug` 解析 ELF `.symtab` + DWARF `.debug_line` / `.debug_info`（含 DWARF v5 `.debug_line_str` / `.debug_str`）。
3. **ESP32-C3 (RV32IMC)**：自动探测 `riscv32-esp-elf-gcc` / `riscv32-unknown-elf-gcc` / `riscv64-unknown-elf-gcc`，生成 `pulse_rv32.ld` 与 `pulse_rv32_startup.S`，以 `-march=rv32imc -mabi=ilp32 -g` 输出 `.elf` 并解析 DWARF 行号映射。
4. **经典 ESP32 / ESP32-S3 (QEMU)**：提示使用 `idf.py build` 构建后通过“加载固件”导入 `.elf` / `flasher_args` 镜像。

返回 `CompileResult { ihx_path, cdb_loaded, current_loc, log, toolchain }`，前端据此显示当前 PC 对应的源码位置，并兼容解析 SDCC 与 GCC 错误/警告格式。

源码级断点与单步：

| 操作 | Tauri 命令 | 说明 |
|------|-----------|------|
| 点击源码行设断点 | `sim_toggle_source_breakpoint` | `DebugMap::addr_for_line(file, line)` 查 ROM 地址 → `Mcu::set_breakpoint` |
| PC 反查源码行 | `sim_lookup_pc` | `DebugMap::lookup_pc(pc)` 二分定位 |
| 源码单步 (into/over/out) | `sim_step_source` | `Mcu::step_source(dbg, mode, 2_000_000)`，基于 SP ±2 特性 |

详细调试原理见 [docs/debug.md](./debug.md)。

### 4.1 界面操作

1. 点击工具栏 **⚙ 编译 .c** 按钮或直接把 `.c` 文件拖进桌面窗口，桌面后端自动调用 `sdcc -mmcs51 --debug` 编译到源文件同目录的 `.pulse-build/` 并载入 `.ihx` 与 `.cdb`；`sdcc` 输出显示在底部抽屉的 **编译输出** 标签中（标签圆点：琥珀色表示有警告，红色表示失败）。编译失败时抽屉会自动展开并切换到该标签，可用“清除”按钮清空日志。
2. 右侧 **源码/Watch** 标签页支持多文件页签、可设断点行指示、点击行号设源码断点、Step Into/Over/Out 与全局 Watch。
3. 工具栏 / 快捷键：

| 操作 | 按钮 | 快捷键 |
|------|------|--------|
| C 步入 | ↓ 步入 | F11 |
| C 步过 | → 步过 | F10（无调试信息时为单条指令） |
| C 跳出 | ↑ 跳出 | Shift+F11 |
| 单条指令 | ‣ 单步 | — |
| 重新编译 | ⟳ 重新编译 | Ctrl+B |

4. 重新编译后，源码断点按**文件 + 行号**重新映射到新地址（已不可执行的行自动丢弃）；仅在反汇编窗口设置的地址断点在加载新固件时清除。

> 桌面端从 `PATH` 中查找 `sdcc`。从桌面启动器打开时 `PATH` 可能不含 `~/.local/bin` 等目录。

## 5. 使用方法

```bash
# 在仓库根目录
pnpm install

# 开发模式（启动 Vite dev server + Tauri 窗口）
pnpm dev:desktop

# 生产打包（生成 OS 安装包；若仅需 release 二进制可传 --bin-only）
./scripts/package.sh desktop
./scripts/package.sh desktop --bin-only
# 或直接使用 pnpm：
pnpm build:desktop
# 等价于：pnpm --filter @pulse/desktop tauri build

# 若手动分步构建，须先构建前端并显式启用 custom-protocol（否则会以 dev 模式连接 http://localhost:5173）
pnpm --filter @pulse/desktop build
cargo build --release -p pulse-desktop --features custom-protocol
```

桌面端构建**不需要**先执行 `pnpm build:wasm`（`vite.config.ts` 已把 `../wasm/pulse_wasm` 别名到 `wasm-stub` 占位模块）。但**修改 `crates/pulse-wasm` 的导出后**须执行 `pnpm build:wasm` 重新生成绑定：`pulse_wasm.d.ts` 类型声明已入库，若不同步重建，Web 端 `tsc --noEmit` 会因 `sim.worker.ts` 调用缺失方法报 TS2339（详见 [docs/web.md](./web.md) §6）。

### 前置条件

- Rust 工具链
- Node.js + pnpm
- Tauri CLI（已作为 `@tauri-apps/cli` devDependency 安装）
- 系统依赖：根据 Tauri v2 文档安装 WebView2 (Windows) / WebKitGTK (Linux) / Cocoa (macOS)

### C 源码调试前置

- **8051 / STC**：需安装 `sdcc`。
- **STM32 (Cortex-M0/M3/M4F)**：需安装 `arm-none-eabi-gcc`。
- **ESP32-C3 (RV32IMC)**：需安装 `riscv32-esp-elf-gcc`、`riscv32-unknown-elf-gcc` 或 `riscv64-unknown-elf-gcc`。

## 6. 配置文件

### `tauri.conf.json` 关键项

```json
{
  "productName": "Pulse",
  "version": "0.3.0",
  "identifier": "com.pulse.desktop",
  "build": {
    "beforeDevCommand": "pnpm dev",
    "beforeBuildCommand": "pnpm build",
    "frontendDist": "../dist",
    "devUrl": "http://localhost:5173"
  },
  "app": {
    "windows": [
      {
        "title": "Pulse 多架构 MCU 仿真器",
        "width": 1280,
        "height": 840,
        "minWidth": 960,
        "minHeight": 640,
        "resizable": true,
        "fullscreen": false
      }
    ],
    "security": {
      "csp": null
    }
  },
  "bundle": {
    "active": true,
    "targets": "all",
    "category": "DeveloperTool",
    "shortDescription": "Multi-architecture MCU simulator (8051, STM32, ESP32)",
    "longDescription": "Pulse is a cycle-accurate multi-architecture MCU simulator with virtual peripherals, source-level debugging, built-in C compilation, and GDB RSP server support.",
    "icon": [
      "icons/32x32.png",
      "icons/64x64.png",
      "icons/128x128.png",
      "icons/128x128@2x.png",
      "icons/icon.icns",
      "icons/icon.ico",
      "icons/icon.png"
    ]
  }
}
```

- `frontendDist: "../dist"`：指向 `apps/desktop/dist`，即 `apps/desktop/vite.config.ts` 的构建输出目录。
- `beforeDevCommand: "pnpm dev"`：开发时先启动 Vite dev server。
- `devUrl: "http://localhost:5173"`：开发窗口加载的 Vite dev server 地址，**与 `apps/desktop/vite.config.ts` 的 `server.port`（5173，`strictPort: true`）有意耦合**——二者必须保持一致。若修改端口，须同时改 `vite.config.ts` 的 `server.port` 与本文件的 `devUrl`，否则 `pnpm dev:desktop` 时 Tauri 窗口会连到旧地址导致白屏或 404。
- `bundle`：启用安装包打包（`./scripts/package.sh desktop` 默认执行 `tauri build` 生成当前平台安装包；加 `--bin-only` 可仅构建 `custom-protocol` 独立二进制 `target/release/pulse-desktop`）。

### `Cargo.toml` 依赖

| 依赖 | 用途 |
|------|------|
| `pulse-sim` | 核心仿真器门面与 20 款 MCU 注册表 |
| `pulse-qemu-bridge` | 桌面端 Espressif QEMU 进程/QMP/GDB/SLiRP/下载管理 |
| `tauri` (v2) | Tauri 框架（含 `custom-protocol` 生产内嵌特性） |
| `tauri-plugin-dialog` | 系统原生文件选择对话框 |
| `notify` (v7) | 固件文件变更监听（热重载） |
| `serde` / `serde_json` | 命令请求与响应的 JSON 序列化 |
| `tauri-build` (build-dependency) | Tauri 构建宏 |

## 7. 设计决策

| 决策 | 理由 |
|------|------|
| 前端代码与 Web 端完全共享 | 减少重复维护，虚拟外设、画布渲染、协议解码一致 |
| 后端用原生 Rust 而非 WASM | 桌面端无需 WASM 编译步骤，启动更快，可直接调用 `pulse-sim` |
| `Arc<Mutex<SimInner>>` | Tauri 命令可能并发调用，Mutex 保证仿真器状态一致性 |
| 二进制帧而非 JSON 序列化 | 与 Web 端共用同一 Wire 布局，零 JSON 开销 |
| `notify` 监听固件目录 | 适配 SDCC 等编译器原子重命名写入，实现编译后自动刷新仿真器 |
| `.cdb` 源码级调试 | SDCC 原生调试信息格式，无需修改编译器工具链 |

## 8. 多架构固件加载、QEMU 集成与安全命令

除 8051 的 `.hex`/`.c` 外，桌面端通过 `SimState` 中的 `ActiveSession::{Native, Qemu}` 自动调度纯 Rust 核（8051 / STM32 / ESP32-C3）与 Espressif QEMU 子进程（ESP32 / ESP32-S3）：

- **`sim_load_firmware` / `sim_load_firmware_bytes`**：统一支持 `.hex` / `.ihx` / `.elf` / `.bin` / `esp-flash`，切换型号并广播 `pulse://session-meta` 事件。
- **`sim_wifi_control`**：仅在 `engine="qemu"` 会话生效，管理虚拟 AP（`configure_ap`）、断网/弱网延迟（`toggle_link`）及 `127.0.0.1` 回环端口转发（`add_hostfwd` / `remove_hostfwd`），AP 密码仅存于内存、严禁明文落盘。
- **`sim_qemu_status` / `sim_set_qemu_path`**：通过带 `(len, mtime)` 缓存的 `-machine help` 探测（含 Tauri `app_data_dir/runtimes/qemu/bin` 托管目录）或手动绑定支持 `esp32` / `esp32c3` 的 Espressif 定制版 `qemu-system-xtensa` / `qemu-system-riscv32`（拒绝不含 ESP 机型的上游 QEMU），并在 Tauri `RunEvent::Exit` 时清理全部 QEMU 进程组。桌面端芯片选择弹窗（`McuPickerModal`）与 Wi-Fi 面板均会按当前架构提示状态并引导一键下载。
- **`sim_qemu_manifest` / `sim_qemu_download` / `sim_qemu_download_cancel`**：支持可选 `arch` 参数（`xtensa` / `riscv32`）提供按目标架构与当前 OS/CPU 匹配的官方 Espressif QEMU 下载清单，通过 `curl` + `tar` 零新增依赖流式下载、校验归档 SHA-256 与路径安全性（拒绝绝对路径及 `..`），合并安装以保留已安装的另一架构二进制，并通过 `pulse://qemu-download-progress` 事件推送实时进度与取消支持。
- **图形化积木编程直编运行**：「积木」标签页支持 `for_range` / `break_loop` / `continue_loop` 控制流、自定义子程序（`functions` / `call_func`）、容器单项与批量折叠/展开、积木禁用/启用（`Ctrl/Cmd+/`）、跨槽复制/粘贴（`Ctrl/Cmd+C` / `Ctrl/Cmd+V` 及工具栏「粘贴」按钮）、编辑快捷键（`Ctrl/Cmd+D` 复制、`Delete`/`Backspace` 删除、`Escape` 取消选中）、独立 `.pulseblocks.json` 导入/导出以及除零安全的 `* / %` 与短路 `&& / ||` 运算，生成目标架构 C 代码（`blocks_main.c`，含 LED/数码管动态扫描/LCD1602 文本与数值/RGB/蜂鸣器/74HC595/步进电机/直流电机/8×8 点阵/4×4 矩阵键盘/拨码开关/DS18B20 温度/AT24C02 EEPROM/DS1302 实时时钟/EC11 旋转编码器/ADC 电位器/SSD1306 OLED/WS2812 灯带（全亮与逐灯珠缓冲 `ws2812_set_pixel`/`ws2812_show`）/TFT 彩屏（ST7789·ILI9341·ST7735·GC9A01 SPI & FSMC）及 CST816S 触摸表达式（`tft_touch`：按下 / X / Y）/串口收发，覆盖 **20/20** 类板载外设）并支持面板「仅当前板卡」筛选、`仅32位` / `未挂载` 徽标与按板卡分组推荐的 **17** 个示例模板（新增 WS2812 彩虹跑马灯、TFT 触摸画板 CST816S），生成目标架构 C 代码后直接复用 `sim_save_and_compile_c` 调用 `sdcc` / `arm-none-eabi-gcc` / `riscv32-gcc` 编译加载并自动启动仿真；若桌面端处于 8051 架构且未安装 `sdcc`，则自动回退至前端内置 `compiler8051.ts` 直译为 Intel HEX + `.cdb`（含 DS1302/编码器直编、实时变量监视与积木断点）运行。

## 9. 相关文档

- [docs/wire.md](./wire.md) — 二进制帧协议详细布局
- [docs/web.md](./web.md) — Web 前端集成与虚拟外设 (前端代码共用)
- [docs/debug.md](./debug.md) — 反汇编与 C 源码级调试
- [docs/architecture.md](./architecture.md) — 系统架构与核心模块
