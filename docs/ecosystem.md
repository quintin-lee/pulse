# Pulse 成熟生态融合与集成指南

Pulse 核心仿真引擎严格保持零外部依赖与确定性执行，同时通过标准协议在 `pulse-gdb`、`pulse-cli` 和边缘适配层无缝接入现有嵌入式开发、调试、观测与 CI 生态。

## 1. 本地零硬件 GDB 调试（VS Code / PlatformIO / CLion / STM32CubeIDE）

`pulse-cli gdb` 复用共享的零依赖 `pulse-gdb` crate，作为 OpenOCD / ST-Link / J-Link 的零硬件替代品：

```bash
pulse-cli gdb path/to/firmware.elf --mcu stm32f407zet6 --port 3333 --uart-stdout --halt
```

支持的 `monitor`（`qRcmd`）扩展命令：
- `monitor reset` / `monitor reset halt`：复位目标 MCU
- `monitor mcu` / `monitor info`：查看当前芯片型号、架构、PC 与周期数
- `monitor pin <name> <0|1>`：动态注入引脚电平（如 `P3.2 0`、`PA0 1`、`GPIO9 0`）

开箱即用的配置模板见 [`examples/integrations/`](../examples/integrations/)：
- VS Code `cortex-debug`：[`examples/integrations/vscode-cortex-debug/`](../examples/integrations/vscode-cortex-debug/)
- PlatformIO：[`examples/integrations/platformio-stm32/`](../examples/integrations/platformio-stm32/)

## 2. Embedded Rust（`cargo run` / `cargo test`）

将对应架构的 `.cargo/config.toml` 复制到工程目录即可直接用 `cargo run` 在 Pulse 中运行：
- STM32F407：`examples/integrations/rust-stm32f4/.cargo/config.toml`
- ESP32-C3：`examples/integrations/rust-esp32c3/.cargo/config.toml`

## 3. ARM / RISC-V Semihosting 与 SEGGER RTT

- **ARM Cortex-M**：传入 `--semihosting` 启用 `BKPT #0xAB` 拦截（支持 `SYS_WRITEC` / `SYS_WRITE0` / `SYS_WRITE` / `SYS_READC` / `SYS_CLOCK` / `SYS_EXIT` / `SYS_EXIT_EXTENDED`）。
- **RISC-V RV32IMC**：传入 `--semihosting` 启用标准三指令魔数序列（`slli x0,x0,0x1f; ebreak; srai x0,x0,7`）拦截。
- **SEGGER RTT**：传入 `--rtt` 自动查找 ELF `_SEGGER_RTT` 符号或扫描 SRAM 魔数 `"SEGGER RTT\0"` 并每帧排空 Up Buffer 0。

## 4. 虚拟串口桥接（minicom / pyserial / VOFA+）

```bash
# TCP 字节流模式（全平台）
pulse-cli run fw.elf --mcu stm32f103c8t6 --uart-tcp 127.0.0.1:4000

# Unix PTY 伪终端模式（Linux / macOS，启动后打印 /dev/pts/N）
pulse-cli gdb fw.elf --mcu stm32f103c8t6 --uart-pty
```

## 5. 无头 VCD 波形导出（GTKWave / PulseView）

```bash
pulse-cli run fw.elf --mcu stm32f103c8t6 --max-ms 50 --vcd wave.vcd --vcd-pins PA5,PB0
gtkwave wave.vcd
```

## 6. GitHub Actions CI 与固件回归测试

仓库内置复合 Action [`.github/actions/setup-pulse/action.yml`](../.github/actions/setup-pulse/action.yml)：

```yaml
steps:
  - uses: actions/checkout@v4
  - uses: ./.github/actions/setup-pulse
  - name: Run firmware tests in Pulse
    run: |
      pulse-cli run build/fw.elf \
        --mcu stm32f407zet6 \
        --semihosting \
        --rtt \
        --fail-on-fault \
        --expect-semihost "ALL TESTS PASSED" \
        --max-ms 2000 \
        --format junit > pulse-report.xml
```

配合 `--tft <ctrl> --expect-screenshot golden.ppm --screenshot-tolerance 2` 可直接完成彩屏 UI 视觉回归测试。

## 7. AI Agent MCP Server (`pulse-mcp`) 与 VS Code 扩展

- **`pulse-mcp`**：零外部依赖的 stdio JSON-RPC 2.0 MCP Server，完整工具清单与客户端配置见 [`docs/mcp.md`](./mcp.md)。
- **VS Code 扩展（`apps/vscode-ext/`）**：自动识别 `platformio.ini`、`Cargo.toml`、`*.ioc`、`CMakeLists.txt`、`*.uvprojx`、`board.json`、`diagram.json`，一键启停 `pulse-cli gdb` 并生成 `cortex-debug` 配置。

## 8. CAN 总线桥接（Linux SocketCAN / 跨平台 UDP）

```bash
# Linux SocketCAN（配合 candump / cansend）
pulse-cli gdb fw.elf --mcu stm32f407zet6 --can-if vcan0

# 跨平台 UDP 双实例虚拟 CAN 互连
pulse-cli run node_a.elf --mcu stm32f407zet6 --can-udp 127.0.0.1:9001,127.0.0.1:9002
pulse-cli run node_b.elf --mcu stm32f407zet6 --can-udp 127.0.0.1:9002,127.0.0.1:9001
```

## 9. SDK 与 Web 嵌入（`@pulse/sim-wasm`、`pulse-py`、`<pulse-embed>`）

- **`packages/sim-wasm/`（`@pulse/sim-wasm`）**：独立 TypeScript/Node/Browser WASM SDK，内置 Wire v2 `"P2"` 解码器、Semihosting 与彩屏 RGBA 帧接口。
- **`crates/pulse-ffi/` + `packages/pulse-py/`**：零外部依赖 C-ABI 动态库（`pulse_ffi.h`）与 Python `ctypes` SIL/pytest 自动化测试 SDK。
- **`packages/pulse-embed/`（`<pulse-embed>`）**：零依赖 Web Component 与 `buildEmbedUrl` 工具，配合 Web 工作台 `?embed=1` 精简模式和 `postMessage` 协议即可嵌入文档、课程与博客。
