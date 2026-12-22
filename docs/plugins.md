# 插件式外设系统（运行时加载）

Pulse 提供**零外部依赖核心 + 全栈双通道**的插件式外设系统：开发者无需重新编译 `pulse-core`、`pulse-sim` 或 Web 前端，即可在运行时挂载自定义外设模块。

## 架构总览

| 通道 | 适用端 | 外设形态 | 底层机制 |
|------|--------|----------|----------|
| **通道 A：原生 C-ABI v1 动态库** | CLI / 桌面端 (Tauri) | `BusPeripheral`（8051 引脚开漏总线） / `I2cSlave`（STM32/ESP32-C3 硬件 I2C 从机） | 纯 Rust `std` FFI（Unix `dlopen`/`dlsym`/`dlclose`，Windows `LoadLibraryW`/`GetProcAddress`/`FreeLibrary`） |
| **通道 B：声明式 JSON + Web ESM JS** | 全端（含 Web WASM） | 核心 `DeclarativeI2cSlave` / `DeclarativePinDevice`；前端 2D Canvas 组件（`indicator` / `toggle` / `slider` / `i2c-monitor` 或自定义 ESM `createDevice`） | 零依赖内置 JSON 解析器 + 浏览器 Blob/Data URL 动态 `import()` |

> 核心 crate（`pulse-core` / `pulse-sim`）严格保持**零外部依赖**与 `wasm32` 兼容。

---

## 1. Rust 核心开放 Trait

- **`pulse_core::bus::BusPeripheral`**：8051 引脚级开漏总线外设接口（最多 3 根引脚，`step` / `pull_mask` / `next_deadline` / `set_param` / `state`）。挂载为 `BusDevice::Custom(Box<dyn BusPeripheral>)`。
- **`pulse_core::i2c_bus::I2cSlave`**：32 位硬件 I2C 从机接口（`addr7` / `begin_write` / `write_byte` / `begin_read` / `read_byte` / `set_param` / `state_summary`）。挂载到 `I2cSlaveBus.plugins` 并**优先按 `addr7` 匹配**（支持覆盖内置地址或新增任意地址从机）。
- **ABI v2 扩展总线接口（`pulse_core::ext_bus`）**：
  - `SpiSlave`（`channel` / `cs_change` / `transfer`）
  - `UartDevice`（`channel` / `on_tx` / `poll_rx`）
  - `CanNode`（`on_tx` / `poll_rx`，支持 11-bit/29-bit/RTR `CanBusFrame`）
  - `PinDevice32`（32 位通用引脚边沿与驱动回调）
  - 重型外设零依赖后端接口（Phase 4）：
    - `EthBackend`（`send_frame` / `poll_rx_frame`）：内置 `pulse_core::eth_lan::VirtualLanResponder`（ARP/ICMPv4/DHCP）与 CLI `EthUdpBridge`
    - `BlockStorageBackend`（`capacity_bytes` / `read_block` / `write_block` / `flush`）：供 SDIO 挂载宿主机持久化 `.img` 文件（CLI `--sd-image`）
    - `UsbHostBackend`（`on_device_tx` / `poll_host_rx`）：内置 `pulse_core::usb_host::VirtualUsbHost`（自动枚举 + CDC-ACM / HID / MSC BOT）
    - `CameraSource`（`width` / `height` / `next_frame_rgb565`）：内置 `pulse_core::camera::ColorBarCamera`、`StaticRgb565Camera`（P6 PPM）与虚拟 I2C `SccbCameraSlave`（OV2640 `0x30` / OV7670 `0x21`）
  - 原生动态库优先探测 `pulse_peripheral_plugin_v2`（`PULSE_PLUGIN_ABI_VERSION_V2 = 2`），同时完全向后兼容 `pulse_peripheral_plugin_v1`。
  - 声明式 JSON 新增 `kind: "spi"`（W25Qxx Flash 子集或 `regmap`）、`kind: "uart"`（AT 命令响应表）、`kind: "can"`（回环/ID 应答表），示例见 `examples/plugins/sample_w25q_spi_plugin.json` 与 `examples/plugins/sample_uart_at_plugin.json`。
- **`Simulator` 门面方法**：
  - `load_declarative_plugin(manifest_json)`
  - `load_native_plugin(path, spec)`
  - `list_loaded_plugins_json()`
  - `clear_plugins()`

---

## 2. 通道 A：原生 C-ABI v1 动态库（`.so` / `.dylib` / `.dll`）

外部 `cdylib` 只需导出符号 `pulse_peripheral_plugin_v1` 并返回静态 `PulsePluginDescriptor`（定义见 `crates/pulse-core/src/plugin.rs` 的 `pub mod abi`，`PULSE_PLUGIN_ABI_VERSION = 1`）。

### 内存安全与析构顺序
宿主封装 `CAbiBusPeripheral` / `CAbiI2cSlave` 保证在 `Drop::drop` 中**先**调用 `vtable.destroy(instance)`，**再**释放持有的 `Arc<SharedLibrary>` 触发 `dlclose` / `FreeLibrary`，杜绝库卸载后悬垂析构。

### 编译并运行示例

完整零依赖示例见 [`examples/plugins/sample_i2c_sensor.rs`](../examples/plugins/sample_i2c_sensor.rs)：

```bash
# Linux
rustc --crate-type cdylib -O examples/plugins/sample_i2c_sensor.rs -o libsample_i2c_sensor.so
# macOS
rustc --crate-type cdylib -O examples/plugins/sample_i2c_sensor.rs -o libsample_i2c_sensor.dylib
# Windows
rustc --crate-type cdylib -O examples/plugins/sample_i2c_sensor.rs -o sample_i2c_sensor.dll

# 通过 pulse-cli 运行时加载（冒号后为可选参数串 spec）
cargo run -p pulse-cli -- run fw.bin --mcu stm32f103c8t6 \
  --plugin ./libsample_i2c_sensor.so:addr=0x68;who=0xA7
```

---

## 3. 通道 B：声明式 JSON 清单

### 3.1 核心声明式 I2C 插件（`kind: "i2c"`）

```json
{
  "kind": "i2c",
  "name": "bme280",
  "addr": "0x76",
  "mode": "regmap",
  "defaultValue": 0,
  "regs": { "0xD0": "0x60", "0xFA": "0x80" },
  "ro": ["0xD0"]
}
```

- `mode`: `"regmap"`（默认，首写设指针，续写自动递增，支持 `ro` 只读掩码）或 `"raw"`（单字节/流直读直写）。
- 动态参数键：`<name>.reg:XX` / `reg:XX`（写 1 字节）、`<name>.reg16:XX` / `reg16:XX`（大端写 2 字节）、`reset`（恢复初值）。
- 也支持 spec 行格式：`i2c-plugin name=bme280 addr=0x76 mode=regmap regs=D0:60,FA:80 ro=D0`。

### 3.2 核心声明式 8051 引脚插件（`kind: "pin"`）

```json
{
  "kind": "pin",
  "name": "inv_gate",
  "pins": { "p0": "P3.2", "p1": "P3.3" },
  "rule": "invert"
}
```

- 支持规则：`invert` / `echo` / `and` / `nand` / `low_pulse`（含 `pulseUs` 定时拉低）/ `manual`（`pull_mask` 参数控制）。
- 也支持 spec 行格式：`pin-plugin name=inv p0=P3.2 p1=P3.3 rule=invert`。

### 3.3 Web 前端插件 SDK v1（`.json` / `.js` / `.mjs`）

在 Web / 桌面端可通过命令面板「**管理外设插件（运行时加载）**」或「**可视化板卡编辑器 → 外设插件**」打开管理器：

- **声明式 JSON 插件**：见 [`examples/plugins/sample_relay_plugin.json`](../examples/plugins/sample_relay_plugin.json) 与 [`examples/plugins/sample_bme280_plugin.json`](../examples/plugins/sample_bme280_plugin.json)。支持 4 种内置画布组件：`indicator`、`toggle`、`slider`、`i2c-monitor`。若清单包含 `corePlugin`，加载板卡时会自动注入到 Rust/WASM 核心。声明式插件自动持久化到 `localStorage`。
- **编程式 ESM JS 插件**：见 [`examples/plugins/sample_custom_led.mjs`](../examples/plugins/sample_custom_led.mjs)。导出包含 `createDevice(config, host)` 的默认对象，自定义 2D Canvas 渲染、指针/滚轮交互、引脚输入回写与状态同步。
- 注册后设备以 `plugin:<id>` 形式出现在板卡编辑器组件库中，并自动接入引脚图与属性面板表单；未加载的 `plugin:*` 板卡配置会以虚线占位框安全渲染并给出温和提示。

---

## 4. CLI 与桌面端命令

- **`pulse-cli run`**：支持重复传入 `--plugin <PATH[:SPEC]>`（`.json` 走声明式加载，其余走原生动态库加载）。
- **`pulse-cli debug`**：支持 `--plugin <PATH[:SPEC]>` 启动参数，并在 REPL 内提供：
  - `plugin list`
  - `plugin load <path.json|lib.so[:spec]>`
  - `plugin clear`
- **Tauri 桌面端**：暴露 `sim_load_declarative_plugin`、`sim_load_native_plugin`、`sim_list_plugins`、`sim_clear_plugins`，在插件管理器弹窗内可直接输入 `.so`/`.dylib`/`.dll` 路径动态加载。

---

## 5. Wokwi Custom Chips WASM API 兼容运行时（Web）

`apps/web/src/board/wokwiChipRuntime.ts` 提供零外部依赖的浏览器/Node 原生 `WebAssembly.instantiate` 宿主垫片：
- 实现 `pin_init` / `pin_mode` / `pin_read` / `pin_write` / `pin_watch` / `timer_init` / `timer_start` / `timer_start_ns` / `timer_stop` / `get_sim_nanos` / `attr_init` / `attr_read` / `i2c_init` / `spi_init` / `uart_init` / `debug_print` 等 Wokwi Custom Chips API v1 符号。
- 通过 `registerWokwiChipPlugin(manifest, wasmBytes)` 直接注册为 `plugin:wokwi-<slug>` 虚拟外设并接入板卡引脚系统。
