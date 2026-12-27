# Pulse Web 前端集成与虚拟外设

Pulse Web 前端基于 **Vite + Preact + TypeScript**，运行在浏览器中，通过 **WASM + Web Worker** 作为纯 Rust 多架构仿真后端（8051/STC、STM32 ARM Cortex-M、ESP32-C3 RV32IMC）。前端与后端共用统一的 **Wire v2 (`"P2"`)** 二进制帧协议，实现零拷贝帧传输和循环准确的 2D/3D 虚拟外设渲染。

## 1. 项目结构

```
apps/web/
├── index.html
├── package.json
├── tsconfig.json         # tsc --noEmit 类型检查
├── vite.config.ts        # 构建输出 apps/web/dist
└── src/
    ├── main.tsx          # Preact 渲染入口
    ├── styles.css        # CSS 变量设计令牌与可拖拽工作台分栏样式
    ├── App.tsx           # 工作台主壳：TopToolbar / 可拖拽分栏 / StatusBar / 模态弹窗
    ├── examples/
    │   ├── firmware.ts   # 内置示例固件注册表（Vite glob 懒加载 .ihx/.cdb/.c 与 ?uint8array 直读 examples/firmware/*.bin）
    │   ├── src/          # 示例 C 源文件（sdcc --debug 编译）
    │   └── bin/          # 8051 编译产物 .ihx + .cdb（32 位 .bin 单源存放于仓库根 examples/firmware/）
    ├── backend/
    │   ├── index.ts      # 后端工厂 (Wasm vs Tauri 自动选择) + SimulatorBackend 统一接口
    │   ├── mcu.ts        # McuProfileInfo / McuFeatures / 内存格式工具
    │   ├── sfrBits.ts    # 核心与扩展 SFR 位域定义与人类可读解码器
    │   ├── svdCatalog.ts # 32 位 SVD 目录异步懒加载入口（按芯片家族动态 import svd/*.ts，并按 profile caps 过滤外设组与寄存器）
    │   ├── svd/          # 按家族拆分的 SVD 数据模块（types / stm32Shared / stm32Builders / stm32f0 / stm32f1 / stm32f4 / stm32c0 / stm32g0 / stm32l4 / stm32h7 / stm32wb / esp32c3）
    │   ├── protocol.ts   # Wire v2 ("P2") 二进制协议 TS 类型 + 解码器
    │   ├── baseBackend.ts # WASM / Tauri 公共帧调度基类（rAF 循环、deltaCycles、Wire v2 / UART 解码与断点暂停）
    │   ├── wasmBackend.ts # WASM 后端实现 (Web Worker，无 QEMU 桩)
    │   ├── tauriBackend.ts # Tauri 后端实现 (桌面共用代码)
    │   └── sim.worker.ts  # Web Worker：承载 WasmSimulator，处理帧循环与 fetchFrame 请求
    ├── board/              # board.json v1/v2 声明式板卡（deviceRegistry 单源注册表 / pluginSystem 运行时插件 / pinCatalog 全架构引脚目录 / schema / loader / presets / pinMap）
    ├── components/
    │   ├── Icons.tsx        # 统一内联 SVG 图标库
    │   ├── DarkSelect.tsx   # 深色主题自定义下拉控件
    │   ├── cSyntax.ts       # C 词法高亮、8051/STM32/ESP32 关键词与 SDCC/GCC 诊断解析
    │   ├── TopToolbar.tsx   # 分组顶栏（固件加载 / 板卡与编辑 / MCU / 晶振 / 仿真控制）
    │   ├── StatusBar.tsx    # 底部状态栏（运行态 / PC / 周期与单步增量 / FPS / 本地 GDB 开关 / 芯片入口）
    │   ├── McuPickerModal.tsx # 6 款推荐主力芯片 + 14 款折叠兼容变体（含按架构特性与 QEMU 下载引导）
    │   ├── boardBuilder/    # 按需懒加载可视化板卡编辑器子模块（BoardBuilderModal / Palette / Canvas / Inspector / SystemEditor / shared）
    │   ├── LogicAnalyzerDrawer.tsx # 底部可缩放多通道逻辑分析仪抽屉（跨端口通道/A-B游标/触发）
    │   ├── PinoutPanel.tsx  # 交互式引脚实时电平与板卡外设连线检查器（拆分 pinout/Dip40View、MultiArchPinoutView）
    │   ├── RegisterPanel.tsx # 多架构寄存器视图入口（拆分 registers/shared、Mcs51Registers、MultiArchRegisters）
    │   ├── PeripheralSvdPanel.tsx # 32 位 SVD 外设寄存器位域视图（支持暂停态点击翻转位与双击改值）
    │   ├── DisasmPanel.tsx  # 反汇编 + 断点管理 + 跳转定位 + 源码行联动
    │   ├── MemoryPanel.tsx  # IRAM/SFR/XRAM/ROM 或 Flash/SRAM/MMIO 查看器 + 暂停态编辑
    │   ├── UartPanel.tsx    # 串口终端：实时收发监视 + 波特率推断 + 双向交互
    │   ├── Stm32PeripheralsPanel.tsx # STM32 外设后端与周期级时序控制面板（ETH/SDIO/USB/DCMI）
    │   ├── WifiNetworkPanel.tsx # 桌面端 QEMU 虚拟 Wi-Fi AP、延迟模拟与端口转发面板
    │   ├── SourceDebugPanel.tsx # C 源码高亮/编辑器与行断点（拆分 debug/WatchAndLocalsPanel、CompileLogBox）
    │   ├── WorkbenchRightPane.tsx # 右侧检查标签页容器
    │   ├── WorkbenchBottomDrawer.tsx # 底部抽屉容器（反汇编 / 逻辑分析仪 / 编译输出）
    │   └── Board3DCanvas.tsx # 按需懒加载 Three.js 3D 视图容器（斜视/俯视视角切换、WebGL 异常兜底）
    ├── scene3d/            # Three.js 3D 场景引擎（仅在切入 3D 模式时动态加载为独立 chunk）
    │   ├── types.ts        # 2D 逻辑坐标→3D 世界坐标映射、Interactable3D / Device3DWidget 接口
    │   ├── materials.ts    # 共享 PBR 材质库、发光精灵贴图、程序化 DIP IC 构建器
    │   ├── primitives.ts   # 公共 3D 模块底座、丝印标签平面、自发光屏幕平面与排针阵列构建工厂
    │   ├── pcbBuilder.ts   # 绿油阻焊 PCB + FR-4 芯层 + 铜柱 + 按架构 DIP-40 / LQFP / ESP32 模组封装 / 晶振 / USB-C
    │   ├── widgetsBasic.ts # LED 阵列 / 数码管 / LCD1602 / 矩阵键盘 / 按键 / 拨码 / 蜂鸣器 3D 模型
    │   ├── widgetsDisplay.ts # 8×8 点阵 / 74HC595 / RGB / OLED / WS2812 灯带 3D 模型
    │   ├── widgetsActuators.ts # 步进电机 / 直流电机 / 旋转编码器 / ADC 电位器 3D 模型
    │   ├── widgetsBus.ts   # DS18B20 / AT24C02 / DS1302 总线器件 3D 模型
    │   └── Board3DScene.ts # WebGLRenderer / RoomEnvironment / OrbitControls / Raycaster 交互与销毁管理
    ├── devices/
    │   ├── types.ts        # VirtualDevice 接口定义
    │   ├── boardRenderer.ts # 画布底板与设备容器
    │   ├── matrixKeypad.ts  # 4×4 矩阵键盘虚拟外设
    │   ├── logicCapture.ts # 全架构多通道逻辑分析仪边沿捕获缓存
    │   ├── logicWaveformRenderer.ts # 多通道波形/标尺/触发/A-B 游标纯 Canvas 渲染器
    │   ├── ledArray.ts      # LED 阵列
    │   ├── sevenSeg4.ts     # 4 位七段数码管
    │   ├── lcd1602.ts       # LCD1602 字符液晶（4-bit 模式、CGRAM、读忙状态）
    │   ├── pushButtons.ts   # 独立按键组（低电平有效，按位与合并）
    │   ├── dipSwitch.ts    # 拨码开关（8/4 位保持型）
    │   ├── buzzer.ts       # 蜂鸣器（Web Audio API，基于 PinChange 频率/占空比）
    │   ├── pinTimeline.ts  # 帧内引脚时间线遍历（占空比积分 / 边沿解码）与公共绘制工具
    │   ├── ledMatrix.ts    # 8×8 LED 点阵（行列动态扫描）
    │   ├── shift595.ts     # 74HC595 串入并出移位寄存器 + 8 路 LED
    │   ├── stepper.ts      # 28BYJ-48 步进电机（ULN2003，8 拍半步解码）
    │   ├── rgbLed.ts       # RGB LED（三通道 PWM 混色）
    │   ├── dcMotor.ts      # 直流电机（PWM 调速 + 一阶惯性）
    │   ├── rotaryEncoder.ts # EC11 旋转编码器（A/B 正交 + 按压开关）
    │   ├── busDevices.ts   # DS18B20 / AT24C02 / DS1302 显示与交互（协议在核心内执行）
    │   ├── oledSsd1306.ts  # SSD1306 I2C 128×64 OLED 显示屏
    │   ├── ws2812Strip.ts  # WS2812 可寻址 RGB LED 灯带
    │   └── adcPot.ts       # ADC 模拟电压输入滑块（0–3300 mV）
    ├── hooks/              # 状态与生命周期 Hook（useSimRuntime / useDebuggerState / useFirmwareActions / useWorkbenchLayout / useToast / storage）
    └── wasm/               # wasm-pack 生成的 WASM 绑定（pnpm build:wasm 生成；pulse_wasm.d.ts 类型声明入库，.js/.wasm 等运行时产物不入库）
```

> 这是 Web 端与桌面端**唯一**的前端源码：`apps/desktop/vite.config.ts` 以 `apps/web` 为 root 构建，并把 `../wasm/pulse_wasm` 别名到 `apps/desktop/wasm-stub`，桌面端构建无需先编译 WASM。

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

1. `bootstrap()` 初始化 `WasmSimulator`（`pulse-wasm` 生成的 WASM 绑定）。
2. 主线程通过 `worker.postMessage(cmd)` 发送命令（`loadHex` / `runFrame` / `step` / `reset` 等）。
3. Worker 执行后用 `postMessage(..., [snapshot.buffer, events.buffer])` 以 **Transferable ArrayBuffer** 零拷贝返回二进制帧。
4. 主线程 `decodeSnapshot` / `decodeEvents` 解码，驱动虚拟外设渲染。

### 2.3 后端接口 (`SimulatorBackend`)

两种后端实现 `backend/index.ts` 中定义的 `SimulatorBackend` 接口：

| 方法 / 回调 | 说明 |
|------|------|
| `loadHex(hex)` / `loadFirmwareBytes?(fmt, data, baseAddr)` | 加载 Intel HEX 文本或 `.ihx`/`.elf`/`.bin` 原始二进制固件 |
| `play()` / `pause()` / `isRunning()` | 播放 / 暂停仿真帧循环 |
| `step()` | 单步执行一条指令（调试用） |
| `reset()` | 复位仿真器 |
| `setBreakpoint(addr, enabled)` | 设置/清除 32 位 PC 断点 |
| `setPortIn(port, value)` / `setPinInput?(pinId, level, analogMv)` | 设置 8051 端口或 32 位通用引脚数字/模拟输入电平 |
| `setPortKeypadMask(port, mask)` | 设置矩阵键盘按键掩码 |
| `sendUartText(text)` / `sendUartBytes(bytes)` | 向串口 RX 注入文本或原始字节流（HEX 发送模式） |
| `readMemory(space, addr, len)` / `writeRegisterOrMem(...)` | 读取 `0=ROM/Flash`、`1=XRAM/SRAM`、`2=物理总线/MMIO` 或暂停态修改状态 |
| `loadCdb?(cdb)` | 加载 `.cdb` 调试信息（Tauri 端由 `sim_compile_and_load_c` 自动完成） |
| `lookupPc(pc)` / `toggleSourceBreakpoint(file, line, enabled)` / `stepSource(mode)` | PC 反查源码、设置源码断点与步入/步过/跳出（0/1/2） |
| `getGlobals()` / `getCallStack()` / `getFrameLocals(frameIdx)` | 获取全局 Watch 表、多架构 Call Stack 与指定栈帧局部变量 TSV |
| `disassemble(startPc, count)` | 反汇编指定范围指令，返回 TSV |
| `fetchSnapshot()` | 按需拉取最新快照（零周期推进），用于双击改值后局部刷新 |
| `listMcuProfiles()` / `getMcuProfile()` / `setMcuModel(modelId)` | 查询内置 20 款 MCU 档案或热切换当前仿真内核型号 |
| `setBusDevices(spec)` / `setBusDeviceParam(...)` / `getBusDeviceState(idx)` | 挂载核心总线器件（DS18B20/AT24C02/DS1302）并读写参数/状态 |
| `setCycleAccurateTiming?(enabled)` / `getCycleAccurateTiming?()` | 开关 USART/SPI/I2C/ADC 周期级时序 |
| `configureEthLan?(enabled)` | 启停 ETH 虚拟局域网应答器（ARP/ICMP/DHCP） |
| `configureSdImage?(data)` / `detachSdImage?()` / `exportSdImage?()` | 挂载/导入/卸载/导出 SDIO/SDMMC 内存 SDHC `.img` 镜像 |
| `configureUsbHost?(mode)` / `usbHostWrite?(data)` / `usbHostTakeRx?()` | 配置虚拟 USB 主机（`off`/`cdc`/`hid`/`msc`）并交互式收发 |
| `configureCameraBars?(w, h, sensor)` / `configureCameraPpm?(bytes, sensor)` / `detachCamera?()` / `dcmiTriggerCapture?()` / `dcmiPreviewFrame?()` | 挂载 DCMI 彩条源或 P6 PPM 静态图像及 OV2640/OV7670 SCCB 从机、触发抓拍并获取 RGBA 预览帧 |
| `dispose()` | 释放 Worker / 后端资源 |
| `onReady` / `onFrame` / `onUartTx` / `onBreakpoint` / `onHexReloaded` / `onError` | 事件回调 |

`TauriSimulatorBackend` 另有桌面专属方法：`pickFile`、`loadHexFile`、`loadFirmwareFile`、`compileAndLoadC`、`saveAndCompileC`、`detectToolchains`、`getDebugInfo`、`readBoardJson`、`startGdbServer`/`stopGdbServer`/`getGdbServerStatus`、`wifiControl`、`getQemuStatus`/`setQemuPath`/`getQemuManifest`/`downloadQemuRuntime`/`cancelQemuDownload`。

### 2.4 帧循环与时序

前端 `play()` 启动 `requestAnimationFrame` 循环，每帧：

```
dtMs = min(now - lastTs, 50ms)           // 单帧最多 50ms，避免切后台积压
budget = floor(dtMs × (clockHz / 12) / 1000 × speedMultiplier)
send runFrame(budget) → 收到二进制帧 → 解码 → 渲染
```

- 默认 `clockHz = 11_059_200`（11.0592 MHz，常见 8051 晶振），可在顶部工具栏或 MCU 规格弹窗中在线调节常用晶振频率。
- 8051 每条指令按所属 MCU `cyclesPerMachine`（12T / 6T / 1T）换算等效真实时间。
- `speedMultiplier` 由顶部工具栏全局倍速下拉框动态调节（0.1× ～ 5×，默认 1×，持久化到 `localStorage`）。
- `inFlight` 标志保证同一时刻只有一个帧请求在飞行。

## 3. 二进制协议 (Wire)

前后端共用 `apps/web/src/backend/protocol.ts` 定义的 TS 类型与解码器，全架构统一使用 **Wire v2（`"P2"` 32B 公共头 + 自描述 TLV + 12B EventV2）**：

- **CpuSnapshot**：从 TLV 段解码公共字段（`pc`, `totalCycles`, `status`, `irqActiveMask`）及架构专属状态（8051 `pins(4)`/`latches(4)`/`iram(256)`/`sfr(128)`；32 位架构 `armCm`/`riscv32`/`xtensa`, `gpio`, `netStatus`）。
- **SimEvent**：统一为 12B `EventV2`（含 `cycleOffset`, `kind`, `port/channel`, `pinOrSub`, `value`）。
- `decodeFrame(buf)` / `decodeSnapshot(buf)` / `decodeEvents(buf)`：从 `Uint8Array` 解码为 TS 对象。

详细布局见 [docs/wire.md](./wire.md)。

### 事件种类 (前后端一致)

| 值 | 名称 | 含义 |
|----|------|------|
| 0 | `None` | 空 |
| 1 | `PinChange` | 引脚电平变化 |
| 2 | `UartTx` | UART 发送字节 |
| 3 | `BreakpointHit` | 命中断点 |
| 4 | `I2cTx` | I2C 发送事务（SSD1306） |
| 5 | `SpiXfer` | SPI 传输事件 |
| 6 | `PwmDuty` | PWM 占空比事件（WS2812/TIM/LEDC） |
| 7 | `WifiEvent` | 虚拟 Wi-Fi 状态/网络事件 |
| 8 | `Fault` | 硬件异常或 QEMU 故障 |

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

### 4.2 逻辑分析仪（已收敛至底部抽屉）

原画布内置 8 通道 `logicAnalyzer.ts` 已退役，波形采集、触发与游标测量统一由底部 [LogicAnalyzerDrawer.tsx](../apps/web/src/components/LogicAnalyzerDrawer.tsx) 与 [logicCapture.ts](../apps/web/src/devices/logicCapture.ts) 承担（支持全架构跨端口选通道、A/B 游标与单次边沿触发）。旧版 `board.json` 中的 `logic-analyzer` 节点仍通过校验并被静默跳过。

### 4.3 LCD1602 字符液晶 (`lcd1602.ts`)

- 8-bit 与 4-bit 接口模式（Function Set 命令 `0x28` 自动检测）。
- 默认启用 CGRAM 8 个自定义 5×8 字符点阵渲染。
- 支持 HD44780 滚屏移位（`Cursor/Display Shift` `SC=1` 与 `Entry Mode` `S=1` 自动滚屏）以及下划线光标 / 5×8 闪烁实心块光标。
- `RW=1, RS=0` 读状态字（返回 `BF=0` 与当前地址），支持 `while(LCD_Busy())` 判忙循环。
- `RS/RW/E` 可分布在任意不同端口（`schema.ts` 已放宽同端口限制）。

### 4.4 独立按键组 (`pushButtons.ts`)

- 支持绑定任意引脚数组（例如 `P3.2`、`P3.3`），低电平有效，按下拉低对应引脚。
- 直接触发 `INT0`/`INT1` 外部中断或 `T0/T1` 外部脉冲计数。
- 与同端口其他外设按位做线与合并（`syncPortInputs` 中的 `portContribution` AND 合并），互不覆盖。

### 4.5 拨码开关 (`dipSwitch.ts`)

- 8 位或 4 位保持型开关，适合测试引脚读取与条件分支。
- 拨动后电平保持，与 LED/数码管等输出型外设共享端口时按位合并。

### 4.6 蜂鸣器 (`buzzer.ts`)

- 绑定单引脚，基于 `PinChange` 事件的频率/占空比通过 Web Audio API 发声，仿真暂停/断点命中时自动静音，销毁/切换板卡时关闭 `AudioContext`。
- 默认静音，可点击蜂鸣器区域开启/关闭声音（防打扰）。

### 4.7 其他外设与板卡预设

- `ledArray.ts`：LED 阵列，根据端口引脚电平点亮/熄灭。
- `sevenSeg4.ts`：4 位七段数码管，显示端口数值（支持暂停态手动修改引脚即时刷新）。
- 内置 **25 套**预设板卡（`board/presets.ts`）：8051/STC 系列 6 套（`minimal-led`、`classic-stc89c52`、`stc12-1t-lab`、`display-lab`、`motor-lab`、`sensor-lab`），少儿教学系列 2 套（`kids-starter-board`、`kids-maker-board`），32 位 STM32/ESP32 系列 13 套（`stm32f030-lab`、`stm32f103-bluepill`、`stm32f103-oled-lab`、`stm32f407zet6-lab`、`stm32f407zet6-oled-lab`、`esp32-devkitc`、`esp32-s3-iot`、`esp32-c3-supermini`、`nucleo-c031c6`、`nucleo-g071rb`、`nucleo-l476rg`、`stm32h743-lab`、`p-nucleo-wb55`），彩屏 TFT 系列 4 套（`stm32f0-st7735-tft`、`stm32f1-st7789-tft`、`stm32f407-ili9341-fsmc`、`esp32c3-gc9a01-dial`）。

### 4.8 引脚时间线工具 (`pinTimeline.ts`)

新增的输出型外设都基于 `walkPinTimeline(events, prevPins, frameCycles, onSegment, onChange)`：按 `cycleOffset` 顺序遍历一帧内 P0..P3 的电平。`onSegment(dt, pins)` 用来积分占空比（PWM、动态扫描），`onChange(port, old, new)` 用来解码边沿（移位时钟、步进相序）。单引脚外设统一使用 `"P3.7"` 形式的引脚名，`schema.ts` 的 `namedDevicePins()` 会把它们汇总给引脚图和冲突检测（同一引脚被多个信号共用时会提示）。

### 4.9 8×8 LED 点阵 (`ledMatrix.ts`)

- `pins: { rows, cols }` 两个端口；默认行高电平有效（接阳极）、列低电平有效（接阴极），可分别用 `rowActiveHigh` / `colActiveLow` 反转。
- 按「行有效 ∧ 列有效」的时间占比积分 64 个像素亮度；逐行动态扫描时单像素占空比约 1/8，按 8 倍增益映射，扫描满亮度与静态点亮一致，并带余辉平滑。

### 4.10 74HC595 移位寄存器 (`shift595.ts`)

- `pins: { ser, sck, rck }`：在 SRCLK 上升沿移入 SER（`bit7 = QH` 为最先移入的位，因此高位先发时 Q7 = bit7），在 RCLK 上升沿把移位寄存器锁存到输出。
- 画布显示 8 个 Q 输出 LED、移位寄存器 / 锁存器的十六进制值，以及累计移位 / 锁存次数，便于调试时序。`activeLow` 可设为低电平点亮。

### 4.11 步进电机 (`stepper.ts`)

- `pins: { a, b, c, d }` 对应 ULN2003 的 IN1..IN4，默认高电平使能线圈。
- 把线圈通电组合映射到 8 拍半步序列（A, AB, B, BC, C, CD, D, DA），按相位差判断方向与步数，单相 4 拍和双相 4 拍也能正确解码；相位跳变 180° 时记为“失步”。
- `stepsPerRev` 默认 2048（28BYJ-48 带 1:64 减速，整步）。画布显示转子指针、角度、转速（rpm）、方向与线圈通电状态。

### 4.12 RGB LED 与直流电机 (`rgbLed.ts` / `dcMotor.ts`)

- RGB LED：`pins: { r, g, b }`，默认共阳（低电平点亮）。三个通道各自按有效电平时间占比得到 PWM 占空比，经 gamma 校正后混色显示，同时显示每通道百分比。
- 直流电机：`pins: { pwm, dir? }`。目标转速 = 占空比 × `maxRpm`（默认 3000），叠加时间常数 0.35s 的一阶惯性模型；方向引脚高电平为正转。叶片转角按真实转速的 1/50 显示，避免频闪。

### 4.13 旋转编码器 (`rotaryEncoder.ts`)

- `pins: { a, b, sw }`，按压开关低电平有效。顺时针一格输出 `(A,B) 11 → 01 → 00 → 10 → 11`（A 相超前），即 A 下降沿时 B = 1 表示顺时针。
- 交互：鼠标悬停在编码器上滚动滚轮，或点击 ↺ / ↻ 按钮旋转；按住旋钮即按下 SW。
- 每个正交状态至少保持一个仿真帧再切换到下一个（在 `update()` 中出队），保证固件的轮询和外部中断都能看到完整的格雷码序列。暂停时队列等待，最多积压 16 格。
- 与按键组、拨码开关一样通过 `ownedPorts()` / `portContribution()` 参与端口输入合并。

### 4.14 总线器件：DS18B20 / AT24C02 / DS1302 (`busDevices.ts`)

这三类器件需要在一条指令的时间内应答 MCU，而前端每帧（约 16ms）才收到一次引脚事件，所以协议状态机实现在仿真核心里（见 [architecture.md](./architecture.md)），前端只负责显示和交互：

- 加载板卡时，`loader.ts` 用 `busDeviceSpecLine()` 生成规格文本（如 `ds18b20 dq=P3.7`），调用 `backend.setBusDevices(spec)` 挂载到核心，行顺序就是器件索引；切换板卡时以空字符串卸载。
- 前端每 250ms 调用 `getBusDeviceState(index)` 轮询一次状态（暂停时也刷新），参数通过 `setBusDeviceParam(index, key, value)` 写入。
- DS18B20：显示温度、分辨率和是否正在转换；按钮或滚轮可 ±0.5°C 调节温度（`temp_mc`），初始温度由 `props.tempC` 设置。
- AT24C02：显示 I2C 地址、当前地址指针和前 32 字节内容，“清空”按钮把 256 字节全部填为 0xFF（`clear`）。
- DS1302：显示日期时间、停振（CH）与写保护状态；默认加载时同步电脑本地时间（`props.syncHostTime`），“同步时间”按钮可随时重新同步（`epoch`）。
- EEPROM 内容和 RTC 时间属于外部芯片，MCU 复位或重新加载固件都不会清除；只有重新加载板卡才会重建器件。

### 4.15 3D 交互开发板视图 (`scene3d/` & `components/Board3DCanvas.tsx`)

- **按需懒加载**：全部 `three` 依赖封装在 `apps/web/src/scene3d/`，由 `Board3DCanvas.tsx` 通过动态 `import("../scene3d/Board3DScene")` 延迟加载，Vite 自动将其拆分为独立异步 chunk，不增加默认 2D 首屏体积；环境光采用离线 `RoomEnvironment` + `PMREMGenerator`，无需联网加载外部 HDR。
- **2D / 3D 一键切换与共享状态**：舞台右下角悬浮控制栏支持在 `2D`（默认，适配 / 1:1 缩放）与 `3D`（`斜视` / `俯视` 视角预设）之间切换并持久化到 `localStorage`（`pulse.layout.viewMode`）。切入 3D 时设置 `BoardRenderer.skip2dPaint = true` 跳过主 2D 画布绘制，3D Widget 直接从各 `VirtualDevice` 实例的 `getSnapshot()` / `renderScreenTo()` 读取实时状态并在 60fps WebGL 循环中同步发光、指针旋转、叶片动画及 LCD/分析仪实时纹理。
- **立体建模与直接交互**：
  - **底板与主控区**：`pcbBuilder.ts` 为每块板卡生成带铜箔走线与板卡名称丝印的绿油阻焊 PCB、FR-4 边层、四角黄铜铜柱与 M3 螺丝，并在后方独立条带预留 **DIP-40 8051 MCU 芯片**（激光丝印型号名）、HC-49S 晶振、USB-C 接口与电源指示灯。
  - **全部 23 种板载外设**：涵盖 3D 穹顶 LED 与辉光、立体七段码、LCD1602 实时背光屏与电位器、可按压的 4×4 键帽/微动开关/红壳拨码滑块、发声波纹蜂鸣器、8×8 1088AS 点阵、DIP-16 74HC595、28BYJ-48 步进电机及 3D 指针臂、10mm 磨砂混色 RGB LED、三叶直流风扇、EC11 滚花旋转编码器、TO-92 封装 DS18B20、DIP-8 AT24C02、带 CR2032 纽扣电池座的 DS1302、`oled-ssd1306`（SSD1306 OLED 屏）、`ws2812-strip`（RGB 灯带）、`adc-pot`（可旋转电位器）、`tft-lcd`（ST7789/ILI9341/ST7735/GC9A01 彩屏），以及少儿教学外设 `traffic-light`（交通红绿灯）、`servo-sg90`（SG90 蓝壳微型舵机）与 `env-sensor`（光敏/声音/测距环境传感器）。
  - **3D 交互**：通过 `Raycaster` 实现左键直接点击 3D 按键/拨码/矩阵键盘/蜂鸣器/编码器旋钮/总线器件控制按钮（按下器件时自动锁定 `OrbitControls` 避免误转视角）；在编码器或 DS18B20 上滚动滚轮会在 capture 阶段拦截事件，直接调节数值而不缩放相机。

### 4.16 少儿教学外设 (`trafficLight.ts` / `servoSg90.ts` / `envSensor.ts`)

- **交通红绿灯 (`traffic-light`)**：`pins: { red, yellow, green }`，默认低电平点亮；基于 `walkPinTimeline` 计算三色占空比并支持直跑接口 `setDirect()`。
- **SG90 微型舵机 (`servo-sg90`)**：`pins: { pwm }`，按 500–2500μs 高电平脉宽解码 0°–180° 目标角度（平滑插值），同时支持直跑接口 `setAngleDirect()`。
- **环境传感器 (`env-sensor`)**：`pins: { pin }`，`props.kind` 支持 `light` / `sound` / `distance`（0–100 滑块，可交互拖动）。8051 按阈值产生数字 DO（`PortInputSource`），32 位板卡同时注入 0–3300mV 模拟电压。

关于教学精简模式、明亮主题、慢动作追踪、离线分享二维码、锁定积木与 8 节互动闯关课，详见 [classroom.md](./classroom.md)。

## 5. 工作台布局与主应用 (`App.tsx`)

`App.tsx` 采用桌面 IDE 风格的三段式工作台布局（`TopToolbar` + 可拖拽双分栏工作区 + `StatusBar`）：

1. 在挂载时**仅创建一次**后端（`useEffect(..., [])`），板卡 / 后端实例存放在 `ref` 中，帧回调始终读取最新板卡，切换板卡或 MCU 型号不会重建 Worker。
2. **顶部工具栏 (`TopToolbar.tsx`)**：分为三组——「示例固件 / 加载固件 / 桌面端编译 .c」、「板卡预设 / 编辑板卡 / MCU 型号弹窗按钮 / 晶振频率下拉」、「命令面板入口（`Ctrl+K`） / 运行 / 暂停 / 单步 / 复位 / 全局倍速下拉（`0.1x..5x`）」。按 `matchMedia` 分三档密度保持单行：`≤ 1380px` 进入 compact（按钮仅图标，文字保留在 `title` 提示中），`≤ 1100px` 进入 tight（进一步收窄下拉框，MCU 按钮只保留 1T/6T/12T 标签）。
3. **左侧主视口与底部抽屉**：上方在 PCB 网格舞台中**居中**展示虚拟开发板画布（支持 `board.json` / `.hex` / `.ihx` / `.cdb` / `.c` 全窗口拖放导入；空固件卡片按当前板卡/架构动态推荐示例），右键点击板载器件可打开上下文菜单（在引脚图中定位、查看关联寄存器/外设后端、定位相关积木、暂停态注入引脚电平），在面板高亮器件时 zoomed 画布会自动居中滚动。右下角缩放控件提供 **专注模式**（隐藏右侧面板与底部抽屉）、**全屏演示**（`Esc` 退出）及 **适应**（`ResizeObserver` 随舞台尺寸自动缩放，范围 50%–400%，小尺寸板卡可自动放大超过 200% 填满舞台）与 **1:1** 间切换并持久化。缩放由 `BoardRenderer.setDisplayScale()` 按 `dpr × scale` 重建后备缓冲，放大后依然清晰；外设绘制与点击命中仍使用 `board.json` 逻辑坐标。下方底部抽屉支持上下拖拽或键盘方向键调高和一键收起/展开，标签为 **反汇编** ⇄ **逻辑分析仪** ⇄ **编译输出**（桌面端常驻；Web 端仅在有日志时出现；SDCC 编译失败时自动展开并切换到该标签）。
4. **右侧多标签检查区与响应式切换**：包含 **寄存器**（含 32 位 SVD 外设视图）、**内存**（独立 Hex 查看器）、**芯片引脚**、**积木**、**源码**（含 Watch、Call Stack 与局部变量）、**串口**、可选 **网络**（虚拟 Wi-Fi 与本机端口转发）/ **外设后端**（STM32）、**说明**，按实际标签顺序自动绑定 `Alt+1..N` 快捷键，标签栏支持 `role="tablist"` 与方向键/`Home`/`End` 切换，切页时保持组件挂载。`≤ 900px` 小屏/平板视口自动出现顶部「开发板 / 面板」单栏切换器，避免双栏挤压。
5. **分栏比例自适应与无障碍**：右侧宽度和底部抽屉高度都按比例保存到 `localStorage`（`pulse.layout.rightRatio` 范围 0.2–0.6，默认 0.32；`pulse.layout.bottomRatio` 范围 0.12–0.7，默认 0.3），分割线支持 `role="separator"` + 键盘方向键微调及 `Home`/`Enter` 复位。全部弹窗统一接入 Focus Trap 与关闭后焦点还原，全局提供 `:focus-visible` 轮廓与 `prefers-reduced-motion` 支持。
6. **底部状态栏 (`StatusBar.tsx`) 与主题 Token**：常驻显示运行状态指示点、最近事件文本、当前 `PC`、累计周期、**单步周期与微秒增量（`+N cyc (X μs)`）**、等效真实时间、实时 FPS、快捷 MCU 规格按钮及当前后端类型（Tauri / WASM），关键操作与异常通过右下角 Toast 自动提醒；断点命中 / 硬件异常 / 编译失败时在工具栏下方显示可操作反馈横幅，状态栏通知按钮可展开通知中心（支持点外关闭、`Esc` 关闭、保留历史通知与快捷动作入口、未读计数、全部已读与清空）。`DarkSelect`、状态栏胶囊与各检查面板统一使用暗/浅双主题 CSS 语义 Token（`--bg-*` / `--text-*` / `--tone-*`）。

### 5.3 多通道逻辑分析仪抽屉 (`components/LogicAnalyzerDrawer.tsx` & `devices/logicCapture.ts`)

底部抽屉支持在反汇编与 **多通道逻辑分析仪** 之间切换：
- `LogicCaptureBuffer` 独立缓存 `P0`–`P3` 四个端口的边沿变化（每端口最多 40,000 条样本），与画布是否切换至该标签无关，切入即可回看历史波形。
- **自由跨端口通道**：默认根据当前板卡外设连线自动选入关键引脚，支持通过 `+ 通道` 弹窗任意勾选 `P0.0`–`P3.7`，左侧通道槽显示外设关联标签；点击通道名称可快捷将该通道设为触发源（标有 `⚡`），点击右侧 `×` 可移除通道。
- **触发与游标测量**：支持任意引脚上升沿/下降沿单次触发自动冻结，滚轮缩放时间窗口、冻结后横向拖拽平移波形、悬停十字参考线实时显示时间读数，以及点击波形放置 **A / B 双游标** 计算脉冲时间间隔 `Δt` 与频率 `f`。

### 5.4 可视化板卡编辑器 (`components/BoardBuilderModal.tsx`)

点击顶栏 **编辑板卡** 打开可视化板卡编排弹窗：
- **拖拽编排**：左侧面板支持添加全部 **23 类**虚拟外设（LED、数码管、LCD1602、矩阵键盘、按键组、拨码开关、蜂鸣器、8×8 点阵、74HC595、步进电机、RGB LED、直流电机、旋转编码器、DS18B20、AT24C02、DS1302、SSD1306 OLED、WS2812 灯带、ADC 电位器、TFT 彩屏、红绿灯、SG90 舵机、环境传感器），中心网格预览区拖拽调整坐标（8px 网格对齐，支持跨画布拖拽不丢失焦点）。
- **引脚映射、属性与校验**：右侧属性检查器随选中 MCU 型号动态切换可选端口/引脚列表（8051 `P0..P3` / `P0.0..P3.7`、STM32 `PA..PI` / `PA0..PI15`、ESP32 `GPIO0..GPIO48`），添加外设时自动匹配对应架构默认引脚，支持一键 **复制外设** 与删除；底部实时调用 `validateBoardConfig()` 提示共享引脚警告或配置/JSON 解析错误。
- **双视图与导入导出**：支持可视化模式与 JSON 源码模式互切、本地 `.json` 导入导出以及一键应用到当前工作台。

### 5.1 MCU 型号与规格弹窗 (`components/McuPickerModal.tsx`)

点击顶部芯片按钮或底栏 MCU 标签打开全屏居中的 MCU 选择与规格对比弹窗：
- 支持关键字搜索与按厂商分组浏览（STC / Atmel / Generic / STMicroelectronics / Espressif 共 20 款），展示 `12T`/`6T`/`1T`、运行引擎与容量/外设特性徽标；桌面端针对需 QEMU 的 ESP32/ESP32-S3（以及按架构提示 `xtensa`/`riscv32`）直接显示运行时安装状态并引导一键下载或手动绑定路径。
- 右侧详细面板展示 ROM/IRAM/XRAM 容量、端口与中断数量、指令周期模式、硬件特性清单、关键扩展 SFR 列表，以及可选的晶振频率预设覆盖。
- 确认切换后保留当前已加载固件与 `.cdb` 调试符号，并按新芯片规格复位仿真核。

### 5.2 交互式多架构引脚图与连线检查器 (`components/PinoutPanel.tsx`)

右侧 **芯片引脚** 标签页基于当前 `McuProfileInfo` 与加载的 `BoardConfig` 自适应绘制对应封装与引脚视图：
- **8051 / STC（DIP-40 封装图）**：动态标注复用功能（`T2`、`ADC`、`CCP`），显示外部引脚与 Latch 差异（外部下拉强拉低时亮橙框），暂停态可一键翻转端口 Latch 位。
- **STM32（LQFP-48 / LQFP-144）与 ESP32（QFN / GPIO 网格）**：支持按 **已接线 / 全部 / GPIO Bank（PA–PI 或 GPIO 分组）** 过滤浏览，实时展示每根引脚的 `H/L` 电平与 `IN/OUT` 方向；暂停态选中任意引脚可直接注入 **拉低 0 / 拉高 1 / 浮空** 外部电平。
- **外设连线双向高亮**：解析当前板卡所有外设引脚映射（`board/pinMap.ts`，兼容 8051 `P0.x` 与 STM32 `PAx..PIx` 端口展开），悬停或点击图例中的外设可高亮其连接的全部芯片引脚。

## 5.5 寄存器面板与 SFR 位域解码 (`components/RegisterPanel.tsx`)

右侧 **寄存器** 标签页的实时监视与位域解码面板，每帧由 `onFrame` 回调驱动 `lastSnapshot` 状态更新。

各分组（核心寄存器、PSW、寄存器组、端口、核心 SFR、SFR 位域解码器）均支持点击标题折叠/展开，其中 **SFR 位域解码器默认收起**，单击核心 SFR 后展开即可查看位域。

**监视项**（变化时黄闪高亮）：
- **核心寄存器**：PC、ACC(A)、B、SP、DPTR（DPH:DPL 拼接，暂停态双击可直接写入 16 位地址）
- **PSW 位拆解**：CY / AC / F0 / RS1 / RS0 / OV / – / P（8 格彩色方块；暂停态点击可翻转可写控制位）
- **寄存器组**：当前组 R0–R7（IRAM `bank*8..bank*8+7`，bank = `(PSW>>3)&3`）
- **端口**：按当前 `mcuProfile.portCount` 渲染 P0–P3 Pin / Latch 双行，8 位二进制 + 十六进制
- **核心 SFR**：根据当前 `mcuProfile.sfrs` 动态筛选监视（如 AT89C51 自动隐藏 Timer 2 SFR，STC89/STC12 自动展示 `AUXR`、`AUXR1`、`IPH`、`WDT_CONTR` 等），双击可修改十六进制值
- **SFR 位域解码器 (`backend/sfrBits.ts`)**：默认折叠的分组，展开后单击核心 SFR 或在解码器标签栏选择 `TMOD` / `TCON` / `IE` / `IP` / `IPH` / `SCON` / `PCON` / `T2CON` / `AUXR` / `AUXR1` / `WDT_CONTR`（含 `WDT_F` 复位标志） / `PSW`，展示 8 位逐位功能网格与人类可读配置摘要（如 Timer 工作方式、1T/12T 状态、4 级优先级扩展、UART 模式、看门狗分频与标志），暂停态直接点击可写位即可翻转寄存器对应比特。
- **中断活动掩码**：bit0=INT0, bit1=INT1, bit2=T0, bit3=T1, bit4=UART
- **32 位架构视图（ARM Cortex-M / RISC-V RV32 / Xtensa）**：
  - 展示 `R0–R15` / `MSP` / `PSP` / `xPSR` / `PRIMASK` / `BASEPRI` / `FAULTMASK` / `CONTROL`（均支持暂停态双击改值）、`N/Z/C/V` 标志，以及 RISC-V `x0–x31` / `pc`（支持双击改值）/ `mstatus` / `mcause` / `mepc` 与 Xtensa `A0–A15` / `PC` / `PS` / `SAR`。
  - **Cortex-M4F FPv4-SP 浮点监视（STM32F4）**：解码 Wire v2 `FpuRegsArmCm (0x05)` TLV，显示 `FPSCR`（可双击修改）、舍入模式 `RM`、`FZ`、`FPCCR` 与 `LSPACT` 延迟压栈待冲刷徽标，以及 `S0–S31`（支持 `f32`/`hex` 切换、S16–S31 折叠与双击按 Hex 改值）。
  - **GPIO Bank 与 SVD 外设位域**：支持 STM32 最多 9 组（`GPIOA–GPIOI`）及 ESP32 分组 16-bit 实时引脚视图；内嵌 **外设寄存器语义视图 (`PeripheralSvdPanel.tsx`)**，基于 `backend/svdCatalog.ts` 无副作用读取并拆解 STM32 全系列（F0/F1/F4 及独立的 C0/G0/L4/H7/WB 模块，含 `RCC`/`GPIO`/`SYSCFG`/`EXTI`/`DMA`/`DMAMUX`/`USART`/`I2C`/`SPI`/`ADC`/`DAC`/`TIM`/`RTC`/`PWR`/`CRC`/`IWDG`/`WWDG`/`FLASH`/`DBGMCU`/`SCB`/`MPU`/`CoreDebug`，以及 `CAN`/`FDCAN`/`ETH`/`USB`/`USB_OTG`/`UCPD1`/`DCMI`/`FSMC`/`SDMMC1`/`QUADSPI`/`RNG`/`IPCC`/`HSEM`）与 ESP32-C3 外设位域，并按 `profile.features.caps`（`ARM_CAP`）实时门控外设组与寄存器（例如 F401/F411 自动隐藏 F407 专属的 `ETH`/`DCMI`/`CAN1/2`/`RNG`/`USB_OTG_HS`/`FSMC`/`DMA1.P2PMD`）。

**双击改值**（仅暂停态允许，`running` 由 App.tsx 状态驱动）：
1. 双击 SFR 单元格 → 弹出输入框（hex 0–FF）
2. 确认 → `backend.writeRegisterOrMem(1, addr, value)`
3. `backend.fetchSnapshot()` 局部刷新（零周期推进，不触发帧循环副作用）

## 5.6 反汇编面板 (`components/DisasmPanel.tsx`)

位于左侧画布下方可拖拽/可折叠的底部抽屉内，暂停或单步后围绕当前 PC 自动重新拉取窗口并随抽屉高度自适应伸缩。

**核心行为**：
- **当前 PC 与跳转区分**：真实 `PC` 行显示蓝色高亮与 `▶` 标记；手动跳转查看目标地址时使用琥珀色区分显示，工具栏出现 **回 PC** 按钮一键复位视角，同时提供 **指令单步** 按钮用于在加载 `.cdb` 时仍按单条汇编指令步进。
- **断点管理**：在行首点击红点切换断点时保持当前跳转浏览视角不回跳，并实时与源码面板的对应行断点双向同步。

**断点管理**：
- 点击行首红点调用 `backend.setBreakpoint(addr, enabled)`，前端 `breakpoints: Set<number>` 同步维护。
- 工具栏显示断点计数 + “清除全部”按钮（批量禁用所有已启用断点）。
- 命中断点时（`snapshot.status === 1`）自动暂停，状态栏显示 `断点命中 PC=0x…`，`jumpAddr` 定位到命中行。
- 加载新固件 / 切换示例时自动调用 `clearAllBpsOnReload()` 清除全部断点；`Shift+F5` 复位保留断点。

**跳转目标链接**：含 `target` 的指令（跳转/调用/返回地址）显示蓝色下划线 `→XXXX`，点击触发 `onJumpTo(target)` 重新居中窗口。

**地址跳转输入框**：底部 `跳转:` 输入框接受 0–FFFF 十六进制，回车或 Go 按钮触发 `onJumpTo`。

**键盘快捷键**（全局 `keydown`，焦点在输入框时不拦截）：
| 按键 | 功能 |
|------|------|
| `Ctrl/Cmd+K` | 打开命令面板（含禁用原因提示） |
| `?` | 打开快捷键速查视图 |
| `Ctrl/Cmd+\` | 切换专注模式（隐藏右侧面板与底部抽屉） |
| `F5` | 运行 / 暂停切换 |
| `F10` | 单步（有 `.cdb` 时执行 C 源码 Step Over，否则单条指令 `backend.step()`） |
| `F11` / `Shift+F11` | C 源码 Step Into / Step Out（需已加载 `.cdb`） |
| `Shift+F5` | 复位（保留已设断点并重新同步虚拟板卡输入状态） |

## 5.7 内存查看器 (`components/MemoryPanel.tsx`)

右侧独立的 **内存** 标签页中的内存查看面板，支持 4 个内存空间的实时监视与暂停态编辑。

- **空间 Tab 切换**（容量标签随 `mcuProfile` 动态更新；32 位架构切为 `SRAM` / `Flash`，STM32F407 额外提供 `CCM (64KB)` `@ 0x10000000` Tab，并支持写 SRAM 与 CCM RAM）：
| Tab | 大小 | 数据来源 | 说明 |
|-----|------|----------|------|
| IRAM | 128B / 256B（按型号） | `snapshot.iram`（实时） | 内部 RAM，高亮栈顶 SP（橙色）与当前寄存器组 R0-R7（蓝色） |
| SFR | 128B | `snapshot.sfr`（实时，offset 0 = 0x80） | 特殊功能寄存器，地址显示 0x80–0xFF |
| XRAM | 64KB | `backend.readMemory(1, addr, 256)` 分页拉取 | 外部 RAM，支持 256 页翻页 |
| ROM | 64KB | `backend.readMemory(0, addr, 256)` 分页拉取 | 程序存储器，只读 |

**显示格式**：8 列 Hex + ASCII 视图（适配 340px 侧栏不换行）；地址列对 XRAM/ROM 显示 6 位十六进制，IRAM/SFR 显示 4 位；并在新固件加载与暂停/单步后自动刷新当前页。

**全空间地址跳转与翻页**：
- XRAM / ROM 支持上页/下页按钮（每页 256B，页范围 0–255）。
- 全空间（IRAM / SFR / XRAM / ROM）均提供地址输入框（hex）+ Go 按钮，跳转后自动定位并青框高亮目标字节。

**暂停态单击编辑**（IRAM/SFR/XRAM 可写，ROM 只读）：
1. 点击任意 Hex 单元格 → 弹出红色边框输入框（hex 0–FF，按 `Escape` 取消编辑）
2. 确认（Enter/blur）→ `backend.writeRegisterOrMem(space, addr, value)`
3. 自动 `fetchSnapshot()` 或重新拉取当前页，刷新显示

**IRAM 高亮规则**：
- 栈顶 `SP`（SFR 0x81）：橙色背景 + 加粗
- 当前寄存器组 `R0-R7`（地址 `bank*8` 至 `bank*8+7`，`bank = (PSW>>3)&3`）：蓝色背景

## 5.8 串口终端 (`components/UartPanel.tsx`)

右侧 **串口终端** 标签页中的面板，常驻挂载（CSS 切换显隐）避免切换标签丢失历史日志；非激活标签期间收到新 TX 数据时在标签页头显示未读字节角标，切回后自动清零。

**数据来源与订阅**：
- 挂载时接管 `backend.onUartTx`（链式保留旧回调），按行合并连续到达的 TX 字节分片（避免逐字节输出按帧断裂成多行），并与宿主发送（RX）按时间顺序合并记录（上限 500 条滚动窗口），青色 `»` 标注宿主发送，`«` 标注 MCU 发送。

**视图切换**：
| 模式 | 显示 |
|------|------|
| 文本 | `TextDecoder` UTF-8 非 fatal 解码，`pre-wrap` 保留换行 |
| HEX | 字节流转 `0A FF 10` 风格大写 hex 空格分隔 |

**自动滚底**：新日志到达时若用户处于底部则自动 `scrollTop = scrollHeight`；向上滚动后自动关闭，回到底部重新开启（阈值 24px）。

**收发字节计数器**：顶部显示 `TX {n}B · RX {n}B` 累计值，"清空"按钮归零并清除日志（保留发送历史）。

**底部输入栏**：
1. **文本模式**：调用 `backend.sendUartText(text)`，支持追加 `\n` / `\r\n` / 无换行三选项（下拉选择）。
2. **HEX 发送模式**：勾选后输入 `0A FF 10` 风格字节串，经 `parseHexBytes()` 校验后调用 `backend.sendUartBytes(bytes)` 注入原始字节流（非法输入在日志区标注 `⚠ 非法 HEX`）。
3. **发送历史**：`↑`/`↓` 键在输入栏内导航历史记录，`Enter` 发送。

**波特率推断**：
- 每帧基于 `snapshot.sfr` 与 `backend.clockHz` 重算，显示在日志区上方（橙色数值 + 灰色模式说明）。
- 计算依据 SCON 模式位、T2CON（仅 `hasTimer2` 时）、AUXR.T1x12 / UART_M0x6（仅 `has1tTimers` 时）、TMOD.T1M1/T1M0、TH1、PCON.SMOD：
  - **Mode 2**（SCON 模式 = 10）：固定 `clockHz/64`（SMOD=1 时 `clockHz/32`）
  - **Mode 1/3**（01/11）：若启用 `T2CON.RCLK/TCLK` 则按 `clockHz / (32 × (65536 - RCAP2))` 计算；否则要求 Timer1 运行于 Mode 2，`baud = (clockHz/cyclesPerMachine) / ((256-TH1) × (SMOD ? 16 : 32))`
  - **Mode 0**（00）：同步移位寄存器，`baud = clockHz/12`
- 结果就近匹配标准波特率表（300–230400，误差 < 2% 时显示标准值），例如 11.0592 MHz 晶振 + TH1=0xFD + SMOD=0 → `9600 bps`。

**验收**：运行 `uart_echo_keypad` 示例后，在串口终端输入任意字符串，MCU 回显相同内容，且波特率栏显示 `9600 bps`。

## 5.9 源码高亮、内置编辑与双向联动 (`components/SourceDebugPanel.tsx` & `cSyntax.ts`)

右侧 **源码** 标签页提供 C 源码语法高亮、内置编辑器、行断点、全局变量 Watch 及与反汇编的双向定位：

**语法高亮与双向联动**：
- `tokenizeCSource()` 实时对 C89/C99 关键字、预处理器、注释、字面量及 8051/SDCC 寄存器（`__sfr`、`__interrupt`、`P0`–`P3`、`TMOD`、`AUXR` 等）进行词法着色。
- 有 `.cdb` 行映射时，C 源码行右侧显示首条 ROM 地址标签（如 `004A`），点击直接跳转到反汇编对应地址；反之在 `DisasmPanel` 中点击指令右侧的 `file:line` 标签可跳回并居中高亮对应的 C 源码行。

**内置编辑器与诊断定位**：
- 点击工具栏 **编辑 .c** 切换到等宽文本编辑模式（支持 `Tab` 缩进、修改状态提示及新建空白 `scratch.c` 模板）：
  - **桌面端 (Tauri)**：按 `Ctrl+S` 或点击 **保存并编译** 调用 `sim_save_and_compile_c` 将修改写回原 `.c` 文件（内嵌示例写入临时编译目录 `pulse-scratch`）并立即运行 `sdcc --debug` 重新编译、加载 `.ihx` 与 `.cdb`。
  - **Web 端 (WASM)**：支持将修改应用到当前视图缓冲区或一键下载 `.c` 源文件。
- 编译出错或产生警告时，使用 `parseSdccDiagnostics()` 解析行号并在源码行标红/标黄，点击错误提示栏可直接跳转到出错行。

**数据来源与入口**：
- **C 源码文本**：28 个内置示例固件均自带 C 源码全文（8051 示例附带 `.cdb` 映射）；Web 端支持拖入 `.c` + `.cdb` + `.ihx` 或 `.elf`；Tauri 端通过工具栏 **⚙ 编译 .c** 按钮或直接拖入 `.c` 文件触发 `sim_compile_and_load_c`（支持 `sdcc` / `arm-none-eabi-gcc` / `riscv32-gcc`）并自动读取关联的源码文件。
- **Watch 全局变量与 Call Stack / 局部变量**：拉取 `name\tspace\tADDR\tsize`（支持 1–4 字节小端拼值；暂停/单步时即时更新 IRAM/XRAM/ROM/SRAM/MMIO 全局变量）；暂停态下同步显示多架构 **调用栈**（点击栈帧跳转源码/反汇编）与当前选中帧的 **局部变量/参数** 实时值。
- **`.cdb` 映射**：`backend.loadCdb()` 已加载（内置示例自动加载、Web 端拖入 `.cdb`、Tauri 端 `sim_compile_and_load_c` 自动完成）；`cdbLoaded` 标记驱动行号高亮与可设断点行提示（`validLines`）。
- **当前 C 行**：`backend.lookupPc(pc)` 返回 `file\tline`，属于当前 `.c` 文件时高亮并自动 `scrollIntoView`。

**调试交互**：
- 行号区对可设断点的行显示淡灰圆点提示；点击可设断点行调用 `backend.toggleSourceBreakpoint(file, line, enabled)`（不可映射行仅选中查看）。
- 清空全部断点或重载固件时通过 `bpResetRev` 同步清除行断点红点镜像。
- 工具栏提供 **Step Into (F11) / Step Over (F10) / Step Out (Shift+F11)** 按钮，调用 `backend.stepSource(0|1|2)`（仅暂停态可用）。

**Watch 全局变量**：
- 首次挂载 / `cdbLoaded` 变化时拉取 `backend.getGlobals()` TSV（`name\tspace\tADDR`）。
- `iram` 空间变量每帧从 `snapshot.iram[addr]` 实时读取；`xram`/`rom` 空间变量通过 `backend.readMemory(1|0, addr, 1)` 按需拉取。
- 十进制/十六进制切换（`base` 状态），按单字节（char）显示值。

**固件切换时**：加载新 `.ihx`/`.hex` 或示例固件时重置 `cdbLoaded`，避免过期映射误导。

## 6. 使用方法

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-pack
pnpm install
pnpm build:wasm                     # 生成 apps/web/src/wasm/
pnpm dev:web                        # http://localhost:5173
pnpm --filter @pulse/web build    # 生产构建 → apps/web/dist
```

快速体验：打开页面后加载 `examples/firmware/marquee_uart.hex`，点 **运行**，串口终端输出 `Hello, Pulse!`，P1 LED 流水；在 CPU 面板点 P3 的第 2 位（模拟按住 P3.2）流水灯暂停。

> 注意：未执行 `pnpm build:wasm` 时 `src/wasm/` 下除入库的 `pulse_wasm.d.ts` 外无运行时产物（`.js`/`.wasm`），Web 端无法启动仿真。修改 `crates/pulse-wasm` 的导出后须重新执行 `pnpm build:wasm` 并确认 `pulse_wasm.d.ts` 已同步（该文件已入库，CI 的 web job 会先重新生成再做 `tsc --noEmit`，本地若未重建绑定可能出现 TS2339 方法缺失报错）。

## 7. 与 Tauri 桌面端的关系

桌面端直接以 `apps/web` 为 Vite root 构建，运行时检测 `__TAURI_INTERNALS__` 切换为 `TauriSimulatorBackend`，其余虚拟外设、画布渲染、协议解码完全一致。桌面端额外支持：

- 拖入 `.hex` / `.ihx`（按路径加载并自动热重载）、`.c`（调用 sdcc 编译）、`.json`（板卡）；也可在路径输入框中输入绝对路径。
- Tauri 命令调用原生 Rust 后端而非 Web Worker。

## 8. 设计决策

| 决策 | 理由 |
|------|------|
| Web Worker 承载 WASM | 避免仿真帧循环阻塞主线程渲染 |
| Transferable ArrayBuffer | 二进制帧零拷贝传输，减少 GC 压力 |
| 统一 Wire v2（32B 头 + TLV + 12B 事件） | 全架构共享一套解码器与零 JSON 传输路径 |
| `inFlight` 串行帧请求 | 避免积压过多未处理帧导致内存增长 |
| 单帧 dt 上限 50ms | 切回标签页后避免瞬间爆发大量周期 |
| 示例固件通过 `import.meta.glob` 惰性分包按需加载 | 保留零外网依赖的同时避免首屏打包体积膨胀，选择示例时再加载对应 `.ihx`/`.c`/`.cdb`；Three.js 亦拆分为独立 `vendor-three` chunk |
| 示例 C 源保留在 `src/` 目录 | 便于用户本地修改后重新编译，`bin/*.ihx` 是编译产物不直接参与逻辑 |
| 外设构造先展开 config 再 `??` 补默认 | board.json 未写的属性以 `undefined` 传入，若默认值在前会被覆盖 |

## 9. 内置示例固件

`apps/web/src/examples/firmware.ts` 按需懒加载 28 个内置经典示例（19 个 SDCC 编译的 8051 `.ihx`/`.cdb` 与 9 个 32 位 STM32/ESP32-C3 `.bin`，含 5 个彩屏/触控演示），选择示例后自动加载推荐板卡并同步重置外设状态：

| 分类 | 示例 | 说明 | 推荐板卡 |
|------|------|------|----------|
| 基础入门 | P1 流水灯 | P1 8 位 LED 依次点亮，P3.4/P3.5 相位信号供逻辑分析仪观察 | classic-stc89c52 |
| 基础入门 | 4 位数码管计数器 | Timer0 100ms 计数，Timer1 ~1ms 扫描 4 位数码管 | classic-stc89c52 |
| 基础入门 | LCD1602 文字 + 动态计数 | HD44780 8-bit，第一行固定文字，第二行 0-9999 循环计数 | classic-stc89c52 |
| 外设交互 | INT0 按键触发 + 数码管计数 | INT0 (P3.2) 下降沿中断：每按一次 K1，LED 切换 + Timer1 扫描 4 位数码管 +1 | classic-stc89c52 |
| 外设交互 | 拨码开关控制与进制显示 | 读取 P1.4..7 拨码开关，镜像到低 4 位 LED 并同步刷新数码管与 LCD | classic-stc89c52 |
| 外设交互 | UART 回显 + 键盘扫描 | UART Mode 1 9600bps 回显 + P3 4×4 矩阵键盘，按键值通过串口发送 | classic-stc89c52 |
| 外设交互 | 蜂鸣器音乐盒《小星星》 | Timer0 频率合成驱动 P1.0 蜂鸣器演奏，Timer1 控节拍并同步 LED/LCD 音符 | classic-stc89c52 |
| 外设交互 | LCD1602 自定义字符 + 滚屏 | 写入 4 个 5×8 CGRAM 图标，开启闪烁光标并定时 `0x18` 整屏左滚 | classic-stc89c52 |
| 进阶硬件 | Timer 2 串口 + PCON 空闲唤醒 | Timer 2 9600bps 波特率发生器 + `PCON.IDL` 省电休眠，定时/串口中断唤醒 | classic-stc89c52 |
| 进阶硬件 | STC12 1T 呼吸灯 PWM + 看门狗 | `AUXR.T0x12` 1T 4 路呼吸灯 PWM + `WDT_CONTR` 喂狗（按住 K1 模拟死机复位） | stc12-1t-lab |

**进阶硬件 & 传感器（续表）**：

| 分类 | 示例 | 说明 | 推荐板卡 |
|------|------|------|----------|
| 显示与电机 | 8×8 点阵滚动字幕 + 心跳动画 (`led_matrix_scroll.c`) | 1ms 逐行动态扫描“8051♥”，K1 切心跳动画、K2 调速 | display-lab |
| 显示与电机 | 74HC595 三线扩展流水灯 (`hc595_marquee.c`) | `SER/SRCLK/RCLK` 扩展 8 路 LED，4 种花样 + 3 档速度 | display-lab |
| 显示与电机 | 步进电机正反转与调速 (`stepper_control.c`) | 28BYJ-48 8 拍半步驱动，数码管显示方向与步距 | motor-lab |
| 显示与电机 | 软件 PWM：RGB 色环 + 直流电机调速 (`rgb_motor_pwm.c`) | Timer0 100µs 中断 32 级 PWM，数码管显示占空比 | motor-lab |
| 显示与电机 | 旋转编码器计数器 (`encoder_counter.c`) | INT0 正交鉴相 + INT1 按压清零 | motor-lab |
| 总线传感器 | DS18B20 单总线温度计 (`ds18b20_thermometer.c`) | 64 位 ROM + CRC8，LCD/串口输出摄氏温度 | sensor-lab |
| 总线传感器 | AT24C02 I2C EEPROM 开机计数与页写 (`at24c02_boot_counter.c`) | 0x00 开机计数持久化 + 0x10 8 字节页写校验 | sensor-lab |
| 总线传感器 | DS1302 实时时钟与 12/24 小时制 (`ds1302_clock.c`) | 三线突发读时钟 + RAM[0] 复位计数 | sensor-lab |
| 进阶硬件 | uCos/8051 微型操作系统 (`ucos8051.c`) | Timer0 100ms 节拍 + 任务轮转调度 + 字符邮箱 + PCON.IDL 休眠 | classic-stc89c52 |
| STM32 (ARM) | STM32F030 Cortex-M0 流水灯 + 串口 (`stm32f030_blink_uart.c`) | GPIOA PA0..7 推挽流水灯 + USART1 欢迎语 | stm32f030-lab |
| STM32 (ARM) | STM32F103 Blue Pill OLED + PWM (`stm32f103_bluepill_oled_pwm.c`) | USART1 + I2C1 SSD1306 + TIM2 PWM 调节 RGB 灯带 | stm32f103-oled-lab |
| STM32 (ARM) | STM32F407ZET6 Explorer 自检 + OLED + ADC (`stm32f407_explorer_demo.c`) | CPUID/CCM RAM 自检 + USART1 + SSD1306 `F407 M4` + ADC1→TIM2 PWM + GPIOF | stm32f407zet6-oled-lab |
| ESP32 (RISC-V) | ESP32-C3 RV32IMC OLED + ADC 调光 (`esp32c3_oled_rgb_adc.c`) | UART0/USB-JTAG 日志 + I2C0 SSD1306 + ADC0→LEDC RGB 灯带 | esp32-c3-supermini |
| STM32 (ARM) | STM32F030 + ST7735 彩屏渐变 (`stm32f0_st7735_gradient.c`) | SPI1 驱动 128×160 ST7735 RGB565 渐变 | stm32f0-st7735-tft |
| STM32 (ARM) | STM32F103 + ST7789 八色彩条 (`stm32_st7789_bars.c`) | SPI1 驱动 240×240 ST7789 八色彩条 | stm32f1-st7789-tft |
| STM32 (ARM) | STM32F103 + ST7789 + CST816S 触控画板 (`stm32f1_st7789_touch_paint.c`) | SPI1 彩屏 + I2C1 CST816S 电容触控绘图 | stm32f1-st7789-tft |
| STM32 (ARM) | STM32F407 + ILI9341 FSMC 并口彩屏 (`stm32f407_ili9341_fsmc.c`) | FSMC Bank1 NE4 16-bit 8080 驱动 240×320 ILI9341 | stm32f407-ili9341-fsmc |
| ESP32 (RISC-V) | ESP32-C3 + GC9A01 圆形表盘 (`esp32c3_gc9a01_dial.c`) | GPSPI2 驱动 240×240 GC9A01 同心圆环表盘 | esp32c3-gc9a01-dial |

重新生成 `.ihx` 与 `.cdb`（详见 [docs/debug.md](./debug.md) 与 `examples/firmware/gen_multi_arch_examples.py`）：

```bash
cd apps/web/src/examples
for f in src/*.c; do
  case "$f" in *stm32*|*esp32c3*) continue ;; esac
  name=$(basename "$f" .c)
  sdcc -mmcs51 --debug --model-small --out-fmt-ihx -o "bin/$name.ihx" "$f"
done
python3 ../../../examples/firmware/gen_multi_arch_examples.py
```

## 10. 多架构 32 位前端支持

- **Board Schema v2 与通用引脚解析 (`board/schema.ts`)**：兼容 `"1.0"` 与 `"2.0"`，支持运行时外设插件类型 `plugin:<id>`（详见 [docs/plugins.md](./plugins.md)），新增 `PA0..PI15`（STM32）与 `GPIO0..GPIO48`（ESP32/ESP32-C3）通用语法及板卡级 `buses` / `network` 配置，内置 `stm32f030-lab`、`stm32f103-bluepill`、`stm32f103-oled-lab`、`stm32f407zet6-lab`、`stm32f407zet6-oled-lab`、`esp32-devkitc`、`esp32-s3-iot` 与 `esp32-c3-supermini` 预设。
- **架构感知调试视图**：`RegisterPanel`、`DisasmPanel`、`MemoryPanel` 根据 `McuProfile.arch` 自动切换 8051、ARM Cortex-M、RISC-V RV32 与 Xtensa 视图及 8 位 32-bit 十六进制地址。
- **新增 32-bit 虚拟外设**：`oled-ssd1306`（128×64 I2C OLED，消费 `EventKind.I2cTx`）、`tft-lcd`（MIPI-DCS 彩色 TFT LCD：支持 `ST7789` / `ILI9341` / `ST7735` / `GC9A01` 圆形屏，30 FPS 脏矩形同步、2D 像素坐标与 RGB565 取色器、PNG 一键截图、**2D/3D 统一 `CST816S` 触摸坐标输入**与 3D 脏帧按需贴图）、`ws2812-strip`（RGB 灯带，消费 `PwmDuty` / `SpiXfer`）、`adc-pot`（0–3300 mV 交互式滑块，通过 `PinLevel::Analog` 注入模拟电压）与 `WifiNetworkPanel`（虚拟 AP/断网延迟/本机 `hostfwd` 管理）。
- **逻辑分析仪 (`LogicAnalyzerDrawer`)**：支持多架构跨端口引脚观测、光标锚点滚轮缩放与回看历史「回最新」、通道选择器浮层点击外部/Esc 关闭、单次边沿触发（支持触发后自动暂停仿真）、双游标测频、**UART (8N1) / I2C / SPI (Mode 0)** 实时协议解码（支持显式选择解码通道与帧过滤）、**IEEE 1364 VCD** 文件导出。
- **工程打包与板卡编辑器**：顶部「更多」菜单集中提供一键导出/导入 **`.pulseproj`** 工程包（含 MCU、自定义板卡、源码、断点以及可选的 `programmingMode` / `blockProgram` 图形化积木程序）、重置工作台布局与命令面板入口；`BoardBuilderModal` 支持多架构引脚校验与冲突检测（含 `tft-lcd` 控制引脚）、TFT 控制器枚举下拉联动分辨率、选中外设 SVG 飞线预览、预设模板导入、图层与总线/网络（I2C/SPI/UART/Wi-Fi）可视化编辑、撤销/重做、「对齐网格 / 居中 / 自动排列」以及未保存修改关闭确认。
- **整体交互体验优化**：
  - **明亮主题一致性**：UART / 反汇编 / 内存 / 寄存器 / SVD 面板与 C 语法高亮（`--syntax-*`）全面采用 CSS 语义变量，明亮教学主题无暗色孤岛。
  - **精简顶栏与分级状态栏**：运行/暂停合并为单一状态切换按钮，「更多」菜单去重仅收纳当前断点溢出的操作；状态栏按视口宽度三级响应式隐藏次要遥测（并在 MCU 按钮 tooltip 保留完整遥测）；`DarkSelect` 升级为 `fixed` 视口防裁剪定位与自动上下翻转，并支持实时搜索与键盘导航。
  - **命令面板 (`CommandPaletteModal`)**：按 `Ctrl/Cmd+K` 或 `?` 打开，多词模糊检索仿真控制、2D/3D 视图与缩放、标签切换（`Alt+1..6`）、底部抽屉开关（`Ctrl/Cmd+J`）、硬件与工程操作、全部板卡预设与示例固件。
  - **布局持久化、2D 抓手平移与全屏演示**：左右/底部标签页与缩放比例自动持久化；分割线支持双击复位默认比例；2D 开发板支持 `−/+` 步进按钮、`Ctrl/Cmd+滚轮` 平滑缩放、**空格+拖拽 / 中键拖拽**平移画布与双击百分比复位「适应」；全屏演示态自动浮现半透明仿真控制胶囊；3D 操作提示支持折叠。
  - **源码调试与串口终端增强**：`SourceDebugPanel` 采用弹性高度，编辑态配备同步滚动行号槽，点击编译诊断保留编辑态并高亮选中行，提供页内查找栏（`Ctrl+F`）及未保存改动放弃确认；`UartPanel` 支持弹性高度、可选时间戳、一键复制日志与「↓ 跳到最新」浮条。
  - **积木工作区聚焦**：支持一键收起/展开左侧积木库以扩大编排画布，缺失板载外设的积木提供「加外设」按钮直达板卡编辑器。
  - **外设反向高亮联动**：在「芯片引脚」页悬停/锁定外设，或在「积木」页悬停/选中外设积木时，2D 开发板画布实时绘制对应器件虚线高亮框与标签。
  - **堆叠通知队列与统一拖拽导入**：Toast 支持最多 3 条堆叠显示、同文案去重刷新及鼠标悬停暂停倒计时；通知中心保留最近 50 条历史（含已关闭/过期 Toast），支持未读计数、单条/全部标为已读与清空历史；拖放遮罩仅在拖入真实文件时触发（不干扰积木拖拽），并按依赖优先级自动排序多文件（`.pulseproj` → `board.json` → 固件 → `.cdb` → `.c` → `.pulseblocks.json`），避免 `.cdb` 被固件覆盖。
- **图形化积木编程 (`blocks/` & `components/blocks/`)**：右侧工作台新增按需懒加载的「积木」标签页，零外部依赖实现拖拽与点击快添、分类搜索、C 形嵌套控制块（`repeat` / `for_range` / `while_cond` / `if_else`）单项与一键批量折叠/展开、积木级禁用/启用（`disabled?: boolean`，跳过生成与直编，`Ctrl/Cmd+/`）、跨槽复制/粘贴（`Ctrl/Cmd+C` / `Ctrl/Cmd+V` 及工具栏「粘贴」按钮）、自定义子程序（`functions` / `call_func`）、独立 `.pulseblocks.json` 导入/导出、撤销/重做及编辑快捷键（`Ctrl/Cmd+Z`、`Ctrl/Cmd+Shift+Z`/`Ctrl+Y`、`Ctrl/Cmd+D` 复制、`Delete`/`Backspace` 删除、`Escape` 取消选中、`Ctrl/Cmd+Enter` 运行）、`localStorage` 自动保存草稿、宽屏编辑视图、实时 C 源码预览与双向选中高亮及“转为 C 编辑”。控制流支持边界安全的 `for_range`（升/降序含 0/255 边界）、`break_loop` 与 `continue_loop`；表达式支持乘/除/取模（`pulse_div`/`pulse_mod` 除零安全返回 `0`）与短路逻辑运算 `&&`/`||`。积木自动感知 `activeBoardConfig` 外设与引脚（LED 阵列、4 位动态扫描数码管、LCD1602 文本与数值显示、RGB LED、按频率/时长驱动的无源/有源蜂鸣器、74HC595、步进电机、直流电机、8×8 点阵、4×4 矩阵键盘、按键、拨码开关、**DS18B20** 温度读取、**AT24C02** I2C EEPROM 读写、**DS1302** 实时时钟读写/校时、**EC11 旋转编码器**方向与按键读取、**ADC 电位器**采样、**SSD1306 OLED** 5×7 字模文本/数值显示、**WS2812 RGB 灯带**全亮色彩与逐颗灯珠缓冲控制（`ws2812_set_pixel` / `ws2812_show`）、**TFT 彩屏**（`ST7789` / `ILI9341` / `ST7735` / `GC9A01`，覆盖 STM32 SPI1/SPI2、STM32F4 FSMC 8080 与 ESP32-C3 GPSPI2 的清屏/矩形/文本/数值显示）以及 **CST816S TFT 电容触摸表达式**（`tft_touch`：按下 / X / Y，I2C 帧缓存复用避免丢失点击）及串口收发，覆盖 **23/23** 类板载外设），左侧工具箱提供「仅当前板卡」筛选开关与 `仅32位` / `未挂载` 徽标提示，积木搜索支持关键词同义词（`blocks/search.ts`：如「灯」→ LED 系、「声音」→ 蜂鸣器系、「等待/循环/屏幕」等）与多词 AND，搜索时跨分类检索并显示结果计数，`Esc` 清空搜索，`Enter` 快捷添加首个匹配项；选中积木时自动把键盘焦点交回工作区，`↑/↓` 在积木间移动选中、`Alt+↑/↓` 在所属槽位内上移/下移选中积木、`←/→` 折叠或展开容器积木、`Delete`/`Backspace` 删除并自动选中相邻积木，新插入/粘贴/拖入的积木自动选中并短暂高亮；选中积木后左侧积木库的「快添到」实时跟随选中位置（普通积木插到其后、容器积木插到其内部末尾，提示条显示目标并支持一键取消选中回到分栏末尾）；`Ctrl/Cmd+D` 复制后自动选中新副本；卡片行内操作按钮（锁定/禁用/上移/下移/复制/删除）默认隐藏，在悬停、选中或键盘焦点时淡入（触屏常驻），拖拽仅从每块积木的 `⋮⋮` 手柄发起，块间拖放热区加大到 10px（悬停 14px、拖入 18px 并高亮）；模板下拉框自动按当前板卡分组推荐（`<optgroup>`），内置 **21** 个示例模板（流水灯、按键控灯与蜂鸣、串口计数器、LCD1602 欢迎屏、RGB 三色循环、串口接收回显、电机与 74HC595、子程序调用演示、矩阵键盘扫描显示、温度计 DS18B20+LCD、EEPROM 开机计数 AT24C02、实时时钟 DS1302+LCD、旋钮控步进电机、OLED 电位器与灯带 STM32/ESP32、TFT 彩屏仪表盘 STM32/ESP32、WS2812 彩虹跑马灯、TFT 触摸画板 CST816S，以及 4 套少儿模板）以及多架构 C 生成器（8051 / STM32 F0·F1·F4 / ESP32-C3）；Web 端 8051 内置零工具链直译 Intel HEX + `.cdb` 行映射编译器（`blocks/compiler8051.ts`，支持含 DS18B20/AT24C02/DS1302/旋转编码器在内的全部 8051 外设直编，对 32 位专属积木输出清晰告警），在进入 `setup`/`loop` 前确定性初始化 LCD 与串口，支持浏览器离线直跑、积木级断点切换、单步调试高亮与 IRAM 实时变量监视栏。

## 11. 嵌入模式 (`?embed=1`) 与 `<pulse-embed>`

Pulse Web 工作台支持通过 URL 参数 `?embed=1` 进入精简嵌入模式，方便直接嵌入课程平台、技术文档、博客与 Markdown 课件：

- `embed=1`：启用精简顶栏（运行/暂停、单步、复位、板卡标题与“完整工作台 ↗”外链），隐藏底部状态栏。
- `board=<presetId>` / `example=<exampleId>` / `autorun=1`：启动时自动加载指定板卡与内置示例并可选自动运行。
- `hideDebug=0|1`（嵌入模式下默认 `1`）：控制是否隐藏右侧调试区与底部抽屉。
- `hideToolbar=1`（默认 `0`）：隐藏精简顶栏，仅保留画布舞台。
- **双向 `postMessage` 协议**：
  - 宿主 → iframe（`source: "pulse-embed-host"`）：支持 `run` / `pause` / `reset` / `sendUart` / `loadHex` / `loadBoard` / `loadExample`。
  - iframe → 宿主（`source: "pulse-embed"`）：派发 `ready` / `uartTx` / `runState`。
- 仓库提供零依赖 Web Component 包 [`packages/pulse-embed/`](../packages/pulse-embed/)（导出 `buildEmbedUrl` 与 `<pulse-embed>` 自定义元素）。

## 12. Playwright E2E Web 测试

`apps/web/e2e/` 包含基于真实 WASM + Web Worker 仿真器的端到端浏览器测试（无 mock 后端），覆盖以下核心流程：

- `workbench-sim.spec.ts`：首屏启动、8051 示例加载/运行/暂停/单步/复位（含 `.cdb` 标志）、8051 串口双向回显、反汇编/逻辑分析仪抽屉与 `Ctrl+K` 命令面板
- `multi-arch.spec.ts`：MCU 选择弹窗切换至 `STM32F103C8T6`、STM32F030 运行与串口 TX、ESP32-C3 RV32IMC 运行
- `classroom-blocks.spec.ts`：少儿教学模式/主题/大字号切换与返回专家模式、8051 积木离线直编运行与 C 预览、8 关互动闯关课弹窗、作品分享二维码与 `#share=` 链接新页还原
- `board-plugins.spec.ts`：可视化板卡编辑器一键安装 `plugin:relay-module` 并添加到板卡、安装 `plugin:bme280-i2c` 验证核心 I2C 桥接与 `localStorage` 持久化及卸载
- `ui-optimization.spec.ts`：顶栏 CTA 与溢出菜单、空舞台快速开始、字体对比度、命令面板与快捷键、专注模式、断点横幅与通知中心、模态框焦点陷阱与键盘分栏、板卡右键上下文菜单、亮色主题全量一致性、全屏浮动仿真控制条、积木库收起/展开以及板卡编辑器未保存放弃确认

运行命令（前置要求已构建 `apps/web/src/wasm/`）：

```bash
pnpm --filter @pulse/web exec playwright install chromium  # 首次安装浏览器
pnpm test:e2e                                              # 对 Vite dev server 运行全量 E2E
PW_SERVER_MODE=preview ./scripts/e2e.sh                    # 对生产构建 apps/web/dist 运行低噪声 E2E
./scripts/test.sh e2e                                      # 经统一测试入口运行
pnpm --filter @pulse/web test:e2e:ui                       # 交互式调试界面
```

GitHub Actions 的 `web` 任务在 `Build web app` 后自动执行 `pnpm test:e2e`，失败时上传 `apps/web/playwright-report/` 产物。

## 13. 相关文档

- [docs/wire.md](./wire.md) — 二进制帧协议详细布局
- [docs/desktop.md](./desktop.md) — Tauri 桌面应用集成
- [docs/architecture.md](./architecture.md) — 系统架构与核心模块
