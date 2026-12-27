# Pulse 多架构 MCU 仿真扩展技术方案（STM32 + ESP32 + QEMU Wi-Fi）

## 1. 总体架构：双引擎混合仿真架构

### 1.1 设计概述

本方案将 Pulse 从单一 8051 仿真器升级为**双引擎混合仿真平台**：轻量级 8/32 位芯片（8051、STM32、ESP32-C3）采用纯 Rust 内核，同时编译至 WASM 与桌面原生端，实现浏览器零安装、60Hz 帧同步仿真；重型芯片（经典 ESP32 / ESP32-S3 双核 Xtensa 及 Wi-Fi/TCP-IP）在 Tauri 桌面端通过 `QemuBridge` 托管 Espressif 官方定制 QEMU 子进程，并经统一 **Wire v2 二进制帧协议**与 **SimSession** 门面无缝接入同一套前端 UI 与虚拟开发板。

### 1.2 系统总架构图

```mermaid
%%{init: {
  'theme': 'base',
  'themeVariables': {
    'background': '#2E3440',
    'primaryColor': '#81A1C1',
    'primaryBorderColor': '#4C566A',
    'primaryTextColor': '#ECEFF4',
    'secondaryColor': '#3B4252',
    'secondaryBorderColor': '#434C5E',
    'secondaryTextColor': '#D8DEE9',
    'lineColor': '#81A1C1',
    'textColor': '#ECEFF4',
    'mainBkg': '#3B4252',
    'nodeBorder': '#4C566A',
    'clusterBkg': '#2E3440',
    'clusterBorder': '#4C566A',
    'titleColor': '#ECEFF4',
    'edgeLabelBackground': '#3B4252',
    'nodeTextColor': '#ECEFF4'
  },
  'flowchart': {'htmlLabels': true, 'curve': 'basis'}
}}%%
graph TB
    subgraph frontend["fa:fa-globe 前端展示层 (Preact + TS)"]
        board_ui["fa:fa-desktop 虚拟开发板与外设 Canvas"]
        debug_ui["fa:fa-cogs 寄存器/反汇编/DWARF 源码调试"]
        uart_net_ui["fa:fa-server 串口终端与虚拟 Wi-Fi/网络面板"]
        sim_backend_ts["fa:fa-code-branch 统一 SimulatorBackend (Wire v2)"]
        board_ui --> sim_backend_ts
        debug_ui --> sim_backend_ts
        uart_net_ui --> sim_backend_ts
    end

    subgraph web_runtime["fa:fa-rocket Web 运行时 (WASM Worker)"]
        wasm_sim["fa:fa-bolt pulse-wasm (Transferable ArrayBuffer)"]
    end

    subgraph desktop_runtime["fa:fa-desktop 桌面运行时 (Tauri v2 Rust 后端)"]
        session_mgr["fa:fa-traffic-light SimSession 调度器"]
        toolchain_mgr["fa:fa-play-circle 工具链管理器 (sdcc/gcc/idf.py/cargo)"]
        qemu_bridge["fa:fa-server QemuBridge (QMP + GDB RSP + Chardev + SLiRP)"]
        session_mgr --> qemu_bridge
    end

    subgraph rust_engines["fa:fa-cogs 自研纯 Rust 仿真核 (pulse-core)"]
        core_mcs51["fa:fa-bolt pulse-mcs51 (8051/STC89-15-8)"]
        core_stm32["fa:fa-bolt pulse-arm-cm (STM32F0/F1/F4)"]
        core_esp32c3["fa:fa-bolt pulse-riscv (ESP32-C3)"]
    end

    subgraph qemu_proc["fa:fa-hdd 外部 QEMU 沙箱进程 (仅桌面端)"]
        qemu_esp32["fa:fa-server qemu-system-xtensa (ESP32 / ESP32-S3)"]
        qemu_net["fa:fa-globe OpenETH + User SLiRP NAT / 虚拟 AP"]
        qemu_esp32 --- qemu_net
    end

    sim_backend_ts -->|"Web Worker postMessage"| wasm_sim
    sim_backend_ts -->|"Tauri IPC ArrayBuffer"| session_mgr
    wasm_sim --> core_mcs51
    wasm_sim --> core_stm32
    wasm_sim --> core_esp32c3
    session_mgr --> core_mcs51
    session_mgr --> core_stm32
    session_mgr --> core_esp32c3
    qemu_bridge -->|"QMP / GDB / UART / GPIO Socket"| qemu_esp32

    style core_mcs51 fill:#A3BE8C,stroke:#4C566A,color:#2E3440
    style core_stm32 fill:#A3BE8C,stroke:#4C566A,color:#2E3440
    style core_esp32c3 fill:#A3BE8C,stroke:#4C566A,color:#2E3440
    style qemu_esp32 fill:#EBCB8B,stroke:#4C566A,color:#2E3440
    style qemu_net fill:#EBCB8B,stroke:#4C566A,color:#2E3440
```

### 1.3 分层拆解与芯片支持矩阵

**前端展示层（Web / Desktop 共享）：**
- **`SimulatorBackend`**：屏蔽 WASM Worker 与 Tauri IPC 差异，通过 Wire v2 `ArrayBuffer` 零拷贝解包，维持 **60Hz（16.6ms/帧）** 渲染节奏。
- **能力感知 UI**：读取 `McuProfile.capabilities` 与 `runtime_engine` 字段；在纯 Web 环境下，标记为 `engine: "qemu"` 的经典 ESP32 型号自动显示“需使用桌面端”提示，禁止误启动。

**仿真引擎矩阵：**

| 目标芯片 | 指令集架构 | 仿真引擎 | 运行环境 | Wi-Fi / TCP-IP | 目标吞吐量 |
| :--- | :--- | :--- | :--- | :---: | :--- |
| STC89C52 / STC15 / STC8 等（14 款） | MCS-51 (8-bit) | 自研 `pulse-mcs51` | Web WASM + 桌面 | 不适用 | 100% 实时（1–24 MIPS） |
| **STM32 C0/F0/G0/F1/F4/L4/H7/WB（11 款）** | ARM Cortex-M0/M0+/M3/M4F/M7F (Thumb/Thumb-2/单精度 FPv4-SP 兼容 FPU) | 自研 `pulse-arm-cm` | Web WASM + 桌面 | 外接虚拟模块（可选） | WASM 15–35 MIPS / Native 60+ MIPS |
| **ESP32-C3** | RISC-V RV32IMC (32-bit) | 自研 `pulse-riscv`（轻量）/ QEMU（完整 Wi-Fi） | Web WASM（外设）/ 桌面（全栈） | 桌面 QEMU 模式支持 | WASM 20–40 MIPS / QEMU 100+ MIPS |
| **经典 ESP32 / ESP32-S3** | Xtensa LX6/LX7 (双核) | **桌面 `QemuBridge`（Espressif QEMU）** | 仅 Tauri 桌面端 | **完整支持（OpenETH + 虚拟 Wi-Fi 垫片）** | QEMU TCG 80–200 MIPS |

### 1.4 架构路线选型对比

| 维度 | 方案 A：全自研纯 Rust | 方案 B：全量依赖 QEMU | **方案 C：双引擎混合（选定）** | 说明 |
| :--- | :---: | :---: | :---: | :--- |
| **系统复杂度** | ⭐⭐⭐⭐⭐ 5/5（Xtensa+Wi-Fi 不可控） | ⭐⭐ 2/5 | ⭐⭐⭐ 3/5 | 避开手写 Xtensa 双核与闭源射频协议栈 |
| **运维与分发成本** | ⭐ 1/5（单包 < 5MB） | ⭐⭐⭐⭐ 4/5（全平台捆绑 ~120MB） | ⭐⭐ 2/5 | Web 端保持 < 3MB WASM；桌面端按需下载 QEMU |
| **吞吐量与启动延迟** | WASM 15–40 MIPS，启动 ≤ 50ms | TCG 80–200 MIPS，启动 400–1200ms | **按芯片取最优** | 教学/裸机毫秒级秒开；ESP-IDF 重型应用满速运行 |
| **仿真保真度与一致性** | 8051/STM32/C3 周期与外设精确可控 | 经典 ESP32/ESP-IDF 官方级兼容 | **双端均达生产/教学级** | 自研核提供 μs 级逻辑分析仪；QEMU 跑通完整 ESP-IDF |

---

## 2. Workspace 拆分与核心抽象重构（Phase 0）

### 2.1 设计概述

为避免多架构代码膨胀破坏 [pulse-sim](../crates/pulse-sim) 的零外部依赖与 WASM 体积优势，Workspace **MUST** 按“协议抽象层 + 独立架构内核 + 可选调试/桥接层”拆分。所有后端交互收敛到升级后的 32 位 `McuCore` trait 与统一 `SimSession` 门面，确保现有 8051 测试套件与 UI 零回归。

### 2.2 Crate 依赖拓扑图

```mermaid
%%{init: {
  'theme': 'base',
  'themeVariables': {
    'background': '#2E3440',
    'primaryColor': '#81A1C1',
    'primaryBorderColor': '#4C566A',
    'primaryTextColor': '#ECEFF4',
    'secondaryColor': '#3B4252',
    'secondaryBorderColor': '#434C5E',
    'secondaryTextColor': '#D8DEE9',
    'lineColor': '#81A1C1',
    'textColor': '#ECEFF4',
    'mainBkg': '#3B4252',
    'nodeBorder': '#4C566A',
    'clusterBkg': '#2E3440',
    'clusterBorder': '#4C566A',
    'titleColor': '#ECEFF4',
    'edgeLabelBackground': '#3B4252',
    'nodeTextColor': '#ECEFF4'
  },
  'flowchart': {'htmlLabels': true, 'curve': 'basis'}
}}%%
graph LR
    subgraph base_layer["fa:fa-database 公共抽象层 (零第三方依赖)"]
        pulse_core["fa:fa-cogs pulse-core (McuCore v2 / Wire v2 / EventScheduler / Bus)"]
    end

    subgraph engine_layer["fa:fa-bolt 仿真引擎实现层"]
        pulse_mcs51["fa:fa-bolt pulse-mcs51 (原 pulse-sim 内核)"]
        pulse_arm_cm["fa:fa-bolt pulse-arm-cm (Cortex-M0/M3/M4F + STM32)"]
        pulse_riscv["fa:fa-bolt pulse-riscv (RV32IMC + ESP32-C3)"]
        pulse_debug["fa:fa-code-branch pulse-debug (ELF / DWARF / CDB)"]
        pulse_qemu["fa:fa-server pulse-qemu-bridge (仅 std/Desktop)"]
    end

    subgraph app_layer["fa:fa-desktop 宿主集成层"]
        pulse_wasm["fa:fa-globe pulse-wasm"]
        pulse_cli["fa:fa-play-circle pulse-cli"]
        pulse_tauri["fa:fa-desktop apps/desktop/src-tauri"]
    end

    pulse_mcs51 --> pulse_core
    pulse_arm_cm --> pulse_core
    pulse_riscv --> pulse_core
    pulse_debug --> pulse_core
    pulse_qemu --> pulse_core

    pulse_wasm --> pulse_mcs51
    pulse_wasm --> pulse_arm_cm
    pulse_wasm --> pulse_riscv
    pulse_wasm --> pulse_debug

    pulse_cli --> pulse_mcs51
    pulse_cli --> pulse_arm_cm
    pulse_cli --> pulse_riscv
    pulse_cli --> pulse_debug

    pulse_tauri --> pulse_mcs51
    pulse_tauri --> pulse_arm_cm
    pulse_tauri --> pulse_riscv
    pulse_tauri --> pulse_debug
    pulse_tauri --> pulse_qemu
```

### 2.3 核心 Trait 升级要点

- **地址与寄存器统一 32 位**：升级 [machine.rs](../crates/pulse-sim/src/machine.rs) 中的 `McuCore`：
  - `pc(&self) -> u32`
  - `set_breakpoint(&mut self, addr: u32, enabled: bool)`（内部由 `[bool; 65536]` 改为 `bp_count: usize` 快路径守卫 + 架构自选位图或 `HashSet<u32>`，无断点时热路径仅 1 次整数判零，开销 < 1ns）
  - `read_memory(&self, space: u8, addr: u32, len: u32) -> Vec<u8>`
  - `write_register_or_mem(&mut self, space: u8, addr: u32, value: u32)`
- **统一固件载荷枚举**：替代单一 `load_hex(&str)`：
  ```rust
  pub enum FirmwareImage<'a> {
      IntelHex(&'a str),
      Elf(&'a [u8]),
      RawBin { data: &'a [u8], base_addr: u32 },
      EspFlashImage(&'a [u8]), // 4MB 完整 Flash 镜像或分区打包流
  }
  ```
- **通用 GPIO 与外设总线接口**：
  - 保留 `set_port_external_in(port: u8, value: u8)` 兼容 8051；
  - 新增 `set_pin_input(&mut self, pin_id: u16, level: PinLevel)`（`Low | High | Floating | Analog(u16)`），支持 STM32（`port*16 + bit`）与 ESP32（`0..=48`）及 ADC 模拟输入。
- **异步与同步会话统一 (`SimSession`)**：
  - 自研核采用 **Pull 模式**（前端 `rAF` 传 `budget` 同步推进）；
  - QEMU 采用 **Push/Poll 混合模式**（后台 I/O 线程持续收集 UART/GPIO/网络事件，前端 `rAF` 仅从无锁队列/短锁快照拉取当前帧）；
  - 两者对外均实现 `SimSession` trait，[lib.rs](../apps/desktop/src-tauri/src/lib.rs) 中 `SimInner.sim` 替换为 `Box<dyn SimSession + Send>`，IPC 命令层无需分支重写。

---

## 3. 二进制帧协议升级：Wire v2

### 3.1 设计概述

现有 [wire.md](wire.md) 写死 404B 布局，无法容纳 32 位寄存器组、16-bit 宽端口与多通道串行事件。Wire v2 采用 **“32B 固定公共头 + TLV 可变状态段 + 12B/条紧凑事件流”**，保留零 JSON 与 `Transferable ArrayBuffer` 零拷贝优势，单帧体积控制在 **≤ 2KB（典型 200B–800B）**，60Hz 传输带宽 ≤ 120KB/s。

### 3.2 帧格式布局图

```mermaid
%%{init: {
  'theme': 'base',
  'themeVariables': {
    'background': '#2E3440',
    'primaryColor': '#81A1C1',
    'primaryBorderColor': '#4C566A',
    'primaryTextColor': '#ECEFF4',
    'secondaryColor': '#3B4252',
    'secondaryBorderColor': '#434C5E',
    'secondaryTextColor': '#D8DEE9',
    'lineColor': '#81A1C1',
    'textColor': '#ECEFF4',
    'mainBkg': '#3B4252',
    'nodeBorder': '#4C566A',
    'clusterBkg': '#2E3440',
    'clusterBorder': '#4C566A',
    'titleColor': '#ECEFF4',
    'edgeLabelBackground': '#3B4252',
    'nodeTextColor': '#ECEFF4'
  },
  'flowchart': {'htmlLabels': true, 'curve': 'basis'}
}}%%
graph LR
    subgraph wire_frame["fa:fa-envelope Wire v2 单帧二进制布局 (小端序 LE)"]
        hdr["fa:fa-key 32B 公共头 (Magic 'P2' / Arch / PC u32 / Cycles u64 / Status / Offsets)"]
        tlv_reg["fa:fa-cogs TLV: CoreRegs (R0-R15+xPSR / x0-x31 / 8051 IRAM+SFR)"]
        tlv_gpio["fa:fa-bolt TLV: GpioSnapshot (PinCount + Level/Dir/Mode 位图)"]
        tlv_net["fa:fa-globe TLV: NetStatus (可选: Wi-Fi 状态/IP/收发包计数)"]
        evt_stream["fa:fa-tasks EventV2 流 (N × 12B: CycleOffset/Kind/Channel/Data32)"]
        hdr --> tlv_reg --> tlv_gpio --> tlv_net --> evt_stream
    end
```

### 3.3 字段与兼容规范

- **版本探测与向后兼容**：前端 [protocol.ts](../apps/web/src/backend/protocol.ts) 检查前 2 字节是否为 `0x50, 0x32`（`"P2"`）。若是则走 Wire v2 解码器；否则自动回退 Wire v1（404B），确保迁移期 8051 零中断。
- **32B 公共头**：
  - `[0..2]` `magic = "P2"`、`[2]` `version = 2`、`[3]` `arch_id`（`1=MCS51, 2=ARM_CM, 3=RISCV32, 4=XTENSA`）
  - `[4..8]` `pc: u32`、`[8..16]` `total_cycles: u64`
  - `[16]` `run_status`（`0=Running/Budget, 1=Breakpoint, 2=Fault, 3=Halted/Sleep, 4=QemuDisconnected`）
  - `[17]` `irq_active_mask`、`[18..20]` `tlv_count: u16`
  - `[20..24]` `events_offset: u32`、`[24..28]` `event_count: u32`、`[28..32]` `flags: u32`
- **12B 事件 `EventV2`**（每帧上限 8192 条）：
  - `[0..4]` `cycle_offset: u32`（相对于帧起点周期，QEMU 模式下折算为虚拟 μs/周期）
  - `[4]` `kind: u8`（`1=PinChange, 2=UartTx, 3=BreakpointHit, 4=I2cTx, 5=SpiXfer, 6=PwmDuty, 7=WifiEvent, 8=Fault`）
  - `[5]` `channel: u8`（UART0/1/2、I2C0/1、GPIO Bank 等）
  - `[6..8]` `pin_or_sub: u16`（通用 `PinId` 或子事件码）
  - `[8..12]` `value: u32`（引脚电平/字节/占空比/错误码）

---

## 4. 自研纯 Rust 核设计（STM32 与 ESP32-C3）

### 4.1 设计概述

自研引擎延续 Pulse 的**零外部依赖、单态化查表分派、`next_event_cycle` 惰性外设同步**三大核心基因，覆盖浏览器 WASM 与桌面原生两端的快速仿真。覆盖 **STM32F030 / F103C8T6 / F407ZET6（Cortex-M0/M3/M4F）** 与 **ESP32-C3（RISC-V RV32IMC）**，两者的内存总线与定时事件调度器复用自 `pulse-core`。

### 4.2 自研 32-bit 核内部架构图

```mermaid
%%{init: {
  'theme': 'base',
  'themeVariables': {
    'background': '#2E3440',
    'primaryColor': '#81A1C1',
    'primaryBorderColor': '#4C566A',
    'primaryTextColor': '#ECEFF4',
    'secondaryColor': '#3B4252',
    'secondaryBorderColor': '#434C5E',
    'secondaryTextColor': '#D8DEE9',
    'lineColor': '#81A1C1',
    'textColor': '#ECEFF4',
    'mainBkg': '#3B4252',
    'nodeBorder': '#4C566A',
    'clusterBkg': '#2E3440',
    'clusterBorder': '#4C566A',
    'titleColor': '#ECEFF4',
    'edgeLabelBackground': '#3B4252',
    'nodeTextColor': '#ECEFF4'
  },
  'flowchart': {'htmlLabels': true, 'curve': 'basis'}
}}%%
graph TB
    subgraph cpu_core["fa:fa-bolt CPU 核心执行层"]
        decoder["fa:fa-cogs Thumb-1/2 或 RV32IMC 分派引擎"]
        wfi_skip["fa:fa-rocket WFI/WFE 休眠周期快进"]
        irq_ctrl["fa:fa-shield-alt NVIC (STM32) / Interrupt Matrix (ESP32-C3)"]
        decoder --> wfi_skip
        irq_ctrl --> decoder
    end

    subgraph bus_layer["fa:fa-traffic-light 32-bit 平坦内存总线 (MemoryBus)"]
        flash_mem["fa:fa-hdd Flash / IROM (0x0800_0000 / 0x4200_0000)"]
        sram_mem["fa:fa-database SRAM / DRAM (0x2000_0000 / 0x3FC8_0000)"]
        mmio_router["fa:fa-server MMIO 外设路由表 (按页 O(1) 映射)"]
        decoder --> flash_mem
        decoder --> sram_mem
        decoder --> mmio_router
    end

    subgraph periph_layer["fa:fa-cogs 惰性同步外设组 (EventScheduler)"]
        rcc_sys["fa:fa-cogs RCC / SYSTEM_CNTL (时钟就绪位与门控)"]
        gpio_sub["fa:fa-bolt GPIO / IO_MUX / GPIO Matrix"]
        timer_sub["fa:fa-tasks SysTick / TIM2-4 / SYSTIMER / WDT"]
        serial_sub["fa:fa-envelope USART / UART0 / USB-Serial-JTAG / I2C / SPI"]
        mmio_router --> rcc_sys
        mmio_router --> gpio_sub
        mmio_router --> timer_sub
        mmio_router --> serial_sub
        timer_sub -->|"IRQ 触发"| irq_ctrl
        serial_sub -->|"IRQ 触发"| irq_ctrl
    end
```

### 4.3 关键子系统拆解

**STM32 内核（`crates/pulse-arm-cm`）：**
- **CPU & FPU**：实现 ARMv6-M（Cortex-M0 `STM32F030`）、ARMv7-M（Cortex-M3 Thumb-2 `STM32F103C8T6` / 高密度 `STM32F103ZET6`）与 ARMv7E-M（Cortex-M4F `STM32F401CCU6` / `STM32F411CEU6` Black Pill 与 `STM32F407ZET6`，168MHz、512KB Flash、128KB SRAM + `0x1000_0000` 64KB CCM RAM + `0x4002_4000` 4KB 软复位保持 Backup SRAM），涵盖 `STRD`/`LDRD`/32 位移位/符号零扩展/位域/`CLZ`/`MUL`、SRAM/外设位带别名（Bit-Banding，F1/F4）与 **FPv4-SP 单精度 FPU**（含 `FPCCR.LSPACT` 惰性状态保存与 `FPDSCR` 传播）。
- **核心调试与保护**：F1/F4 实现 `CoreDebug`（`DEMCR.TRCENA`）、`DWT`（`CYCCNT` 周期计数）与 `ITM`（`STIM0..31` SWO 输出经 `EventKind::Swo` 上报）；F4 实现 8 区域 `MPU`（含子区域、`XN` 与 `PRIVDEFENA`）及 `MemManage` / `HardFault` 异常升级。
- **启动与异常**：复位自动读取 `0x0800_0000`（`MSP`）与 `0x0800_0004`（`PC | 1`），完整实现异常进栈（基本 8 字与扩展 26 字浮点帧）、`BASEPRI`/`BASEPRI_MAX` 屏蔽、`WFI` 在被屏蔽挂起中断上的唤醒及 `EXC_RETURN`（`0xFFFF_FFE1/9/D` 与 `0xFFFF_FFF1/9/D`）返回。
- **完整外设集**：
  - `RCC`（实时推导 `SYSCLK`/`HCLK`/`PCLK1`/`PCLK2`/`TIMCLK` 驱动定时器分频 + `RSTR` 外设软复位与 `BDRST` 备份域复位）+ `FLASH`（`ACR` / `KEYR` / `OPTKEYR` / `SR` / `CR` / `OPTCR` 解锁、真实页/扇区/全片擦除与按位 NOR 编程及 `PGERR`/`PGPERR`/`EOPIE`）：**MUST** 自动置位 `HSIRDY` / `HSERDY` / `PLLRDY` / `SWS`，避免 STM32Cube HAL `SystemClock_Config()` 死等；
  - `PWR`（`CR`/`CSR`，F4 `VOS`/`VOSRDY`/`BRE`/`BRR`，联动 `SCB.SCR.SLEEPDEEP`/`SLEEPONEXIT` 与 `WFI`/`WFE` 实现 Sleep/Stop/Standby 低功耗与 PA0 `EWUP`/EXTI/RTC 唤醒）+ `BKP`（F1 42 个 16 位软复位保持寄存器）+ `FSMC`（F1 高密度/F4 `BCR`/`BTR`/`BWTR` + Bank1 NE1–NE3 分页外扩 SRAM `0x6000_0000..=0x6BFF_FFFF` + 可配置 RS 地址线 NE4 16-bit 8080 TFT + Bank2/3 虚拟 NAND Flash 与硬件 ECC `ECCR` + Bank4 PCCARD 寄存器）；
  - `DBGMCU`（F0/F1/F4 `IDCODE`/`CR`/冻结寄存器）+ 系统存储区出厂只读信息（96-bit UID、Flash 容量 KB 及 F4 `VREFINT_CAL`/`TS_CAL1`/`TS_CAL2`）；
  - `GPIOA–I`（支持 `CRL/CRH` 与 `MODER` 双变体、`IDR`/`ODR`/`BSRR`/`BRR`）+ `AFIO/SYSCFG` + `EXTI`；
  - `SysTick`、`TIM1–TIM17`（含 F4 `TIM12–14`；基础/通用/高级定时器支持向上/向下/中心对齐 `CMS` 计数、`CCxIF` 比较中断、输入捕获 `CCxOF`/`EGR.CCxG`、正交编码器 `SMCR.SMS=1..3`、高级 `BDTR.MOE`/`RCR`/死区/刹车 `BIF` 与 `AOE`、主从 `TRGO` 级联与 32 位 `TIM2`/`TIM5`）；
  - `USART1–3` / `UART4–5` / `USART6`（F4，支持 `IDLE` 中断、`ORE`/`FE`/`PE`/`NE` 错误标志、9 位数据帧、CTS 流控与 `OVER8` 波特率计算）、`I2C1–3`（严格 EV5–EV8_2 状态机、可选 `strict_ack` NACK/错误中断、10 位寻址、SMBus `PEC` 与从机模式，直连虚拟从机总线）、`SPI1–3`（硬件 CRC-8/16、从机模式、TFT 转发）+ `I2S2`/`I2S3` 及 F4 `I2S2ext`/`I2S3ext` 音频流；
  - `ADC1–3` + `ADC_COMMON`（多通道 `SCAN` 序列、注入组 `JSQR`/`JDR`/`JOFR`、模拟看门狗 `AWD`、连续模式 `CONT`、定时器 `TRGO` 触发、F4 多 ADC 同步 `CDR`、内部通道 `TS`/`VREFINT`/`VBAT`）、双通道 12 位 `DAC`（`DHR12R/L/8R`/双通道寄存器 + 软触发/定时器 `TRGO` 触发 + 噪声/三角波发生器 + `DMAUDR` + `PA4/PA5`→ADC 回环）；
  - `bxCAN`（`CAN1` F1/F4 + `CAN2` F4，3 发送邮箱、2 个 3 深接收 FIFO、28 组 16/32 位掩码/列表滤波器、`FMR.CAN2SB` 主从共享滤波器分区、TEC/REC/`EWGF`/`EPVF`/`BOFF` 错误状态与 `ABOM` 自动恢复、环回模式与 F4 CAN1↔CAN2 互通）；
  - `SDIO`（F1/F4 + 内置虚拟 SDHC 卡，支持 `CMD0/2/3/7/8/9/12/13/16/17/18/24/25/55`、`ACMD6/41/51`、CRC7/CID/CSD v2.0 容量编码、R1/R6 状态机、IRQ 49、DMA2 Stream 3/6 自动多块传输、64KB–16MB 镜像导入导出及可插拔 `BlockStorageBackend` 宿主机持久化后端）、`USB`（F1 USB FS Device + 512B PMA，F4 `USB_OTG_FS`/`HS` 6 组 IN/OUT 端点与 DMA 寄存器、8 通道 Host 模式与 `HPRT` 状态机，以及 `UsbHostBackend` / 内置 `VirtualUsbHost` 自动枚举 + CDC-ACM/HID/MSC BOT 虚拟主机）、`ETH`（F4/H7 MAC + 虚拟 PHY MDIO + TX/RX DMA 描述符环、`MACCR.LM` 回环、IPv4/ICMP/TCP/UDP 发送校验和卸载、`MACFFR`/`MACA0..3`/CRC32 哈希过滤、IEEE 1588 PTP 寄存器，以及 `EthBackend` / 内置 `VirtualLanResponder` ARP/ICMP/DHCP 应答器）、`DCMI`（F4/H7 快照/连续捕获、`FCRC` 帧率分频、硬件窗口裁剪 `CWSTRT`/`CWSIZE`、RGB565 像素注入、DMA2 Stream 1/7 联动，以及 `CameraSource` / `ColorBarCamera` / `StaticRgb565Camera` P6 PPM 源与虚拟 OV2640/OV7670 SCCB I2C 从机）；
  - `DMA1`（F0/F1 通道模式，含 F1 高密度 `DMA2` @ `0x4002_0400`）+ `DMA1/DMA2`（F4 8 Stream 模式，支持硬件请求路由矩阵、逐事件步进、`HTIF`/`HTIE`/`CIRC`、`FCR` 状态与 `DBM`/`CT` 双缓冲乒乓切换）、`RTC`（F1 秒/闹钟中断、F4/F0 BCD/WPR/Alarm A & B/Wakeup Timer `WUTR`+EXTI22/亚秒 `SSR`/闰年日历进位/`BKP0R..BKP19R` 软复位保持）、`CRC-32`（含 F0 `INIT`/`REV_IN`/`REV_OUT`）、`RNG`（F4 `0x5006_0800` + IRQ 80）、`IWDG` + `WWDG`（窗口刷新/提前唤醒 IRQ 0/超窗与欠载复位）。

**STM32 caps 能力掩码与外设补全（2026-12）：**
- **caps 机制**：每个 ARM-CM profile 在 `ArmCmFeatures.caps`（u64）携带能力位（`pulse-arm-cm/src/periph/caps.rs`：CAP_ETH/DCMI/CAN/RNG/OTG_HS/FSMC/P2P/TIM15_17/SPI4/SPI5/I2C4/I2C5/USBPD/LSE/CSS）。`decode_addr` F4 分支按位门控，关闭的地址 unmapped（读 0、写丢弃）。F401/F411 因此不再响应真实硅片不存在的 ETH/DCMI/CAN/RNG/OTG-HS/FSMC 寄存器；CCM 仍由 `ccm_size` 内存侧门控。
- **TIM15/16/17**：全部 F4 profile 可用（IRQ76/74/75——项目虚拟映射空闲槽；73 已被 I2C3_ER 占用且虚拟 I2C4/5 复用该错误向量，29/30/31 已被 TIM3/TIM4/I2C1_EV 占用），地址 0x4000_6C00/6D00/6E00（项目虚拟映射空闲槽）；支持通道数限制（TIM15 为 2 通道、TIM16/17 为 1 通道）、`BDTR`（`MOE`/`AOE`/`BKE`/`DTG` 死区与刹车）、`RCR` 重复计数器、`DIER.UDE` DMA 更新请求路由，以及 TIM15 `TRGO`/从模式 `ITR0..3`（F0 `tim_ext[1..=3]` 同步升级）。
- **LSE/CSS**（F1/F4，F030 排除）：BDCR.LSEON 写 1 自动置位 LSERDY（沿用 RCC 自动置位就绪标志原则）；LSEDRIVE/LSECS/RTCSEL 保存不推导时钟。CSS 位为项目虚拟布局（CSSD=CR bit20、CSSM=CR bits[22:21]、NSSI=CR bit23 仅 F1）；`ArmCmMcu::simulate_hse_loss()` 为唯一触发路径：清 HSE 位、锁存 CSSD/NSSI、SWS 回退 HSI 并重推时钟树；CSSI 仅 F401/F411 pending（IRQ2），F407（slot2=TSC）与 F1 仅锁存。
- **ETH 虚拟 PHY**：完整 MII 寄存器组（PHY_BSCR=0x3140、BMSR=0x782D、PHYID1/2=0x88E1/0x5112（Marvell 88E1112）、ANAR=0x01E1、ANLPAR=0x0330、ANER=0x0001、其余 0），MDIO 读写路径不变。
- **P2P DMA**（仅 F407）：`p2pmd[i]` bits[3:0]=目标流号、bit4=EN、bit5=NOTIFY_IRQ（0=目标流静默不挂 HT/TC 中断，1=允许挂起）；流 i TC 且 EN=1 且目标≠i → 自动启动目标流（要求目标已配置 ndtr>0）。虚拟偏移 0x4002_60D0..0x4002_60EF（RM0090 无 P2PMD 寄存器）；支持多跳 DAG 级联（最长 8 流，`visited` 掩码防环并置位 `p2p_cycle_aborted`）；不限制真实流/通道组合。
- **前后端地址一致性**：SVD 面板（`apps/web/src/backend/svd/*.ts`）与积木 C 代码生成器（`apps/web/src/blocks/codegen/armCm.ts` 的 `FAMILY_REGS`）各自保存了一份 STM32 外设地址，与 Rust 的 `decode_addr` 是手工同步关系。`crates/pulse-arm-cm/tests/svd_address_consistency.rs` 通过 `Stm32Peripherals::maps_address()` 校验两者引用的每个基址都被内核实际映射，避免 SVD 展示不存在的寄存器或生成的 C 代码写向被忽略的地址。
- **虚拟超集（非真实硅片外设）**：SPI4/5（0x4001_4C00/5000）、I2C4/5（0x4001_5400/5800）、USB-PD（0x5005_0400，F469 基址）挂载于全部 F4 profile，作为跨型号仿真超集；SPI4/5 复用 SPI3 IRQ51、I2C4/5 复用 I2C3 IRQ72；不接 DMA 请求；USB-PD 分配空闲虚拟向量 IRQ82（`IMR@0x24` 默认 0 保持旧轮询兼容），补齐 `ICR@0x28`（W1C）、`TX_FIFO@0x2C`、`RX_FIFO@0x30` 及 `STS_VBUS_CHG`/`STS_PD_READY`/`STS_RX_NE`/`STS_TX_DONE`/`STS_HRST_RX` 状态与中断、`set_vbus_with_irq`/`inject_rx_msg`/`inject_hard_reset` 钩子。
- **裸机 C 端到端回归（`tests/firmware/stm32/`）**：内置 10 个 F030/C031/G071/F103/F407/L476/H743/WB55 裸机 C 固件与 GCC/Clang 双工具链 `Makefile`，预置 `bin/*.bin` 并由 `crates/pulse-arm-cm/tests/firmware_e2e.rs` 与 `crates/pulse-cli/tests/cli_multi_arch.rs` 在无交叉编译器环境下完成端到端与 CLI 回归。
- **真实厂商 SDK 语料（`tests/firmware/stm32/hal/`）**：`hal_gpio_toggle.bin`（6KB）由真实 **STM32CubeF4 HAL v1.8.1** 编译（`HAL_Init` + `SystemClock_Config` HSE→PLL 168MHz + `HAL_GPIO_Init` + `HAL_GPIO_WritePin`），由 `firmware_e2e.rs::e2e_f407_cubemx_hal_boots_and_toggles_pins` 验证启动路径无 Fault 且产生 PF9/PF10 PinChange 事件（HAL/CMSIS 源码不入库，重建说明见 `hal/README.md`）。
- **扩展 STM32 芯片族（正交 IP 复用与内核收敛，2026-12-22）**：
  - `ARMv6-M` 32 位指令白名单（`F0`/`C0`/`G0` 仅放行 `BL`/`MRS`/`MSR`/`DSB`/`DMB`/`ISB`，其余 32 位及 `CBZ`/`IT`/`UDF` 触发异常升级），`F0` `SCB.VTOR` 设为 **RAZ/WI**，`C0`/`G0` 保持可写 `VTOR`。
  - 异常活动状态（`active_exceptions`、`NVIC.IABR`、`SCB.SHCSR`、`ICSR.RETTOBASE`）、`SVC` 屏蔽/优先级同步升级 HardFault 与 `UsageFault`（`UNDEFINSTR`/`INVPC`/`NOCP`/`DIVBYZERO`）独立分发/升级。
  - `STM32C0`（`stm32c031c6t6`，Cortex-M0+ / 48MHz / `VTOR` / `IOPORT GPIO@0x5000_0000` / `EXTI@0x4002_1800` / `DMAMUX@0x4002_0800`）
  - `STM32G0`（`stm32g071rbt6`，Cortex-M0+ / 64MHz / 真实 `UCPD1@0x4000_A000` IRQ 8 / `DAC` / `TIM15-17`）
  - `STM32L4`（`stm32l476rgt6`，Cortex-M4F / 80MHz / 32KB `SRAM2@0x1000_0000` / `AHB2 GPIO@0x4800_0000` / `LPUART1` / `QSPI` / `RNG` / `MPU` / `DWT`）
  - `STM32H7`（`stm32h743vit6`，Cortex-M7F / 480MHz / 单精度 FPU FPv4-SP 兼容不含 FPv5-DP，`MVFR0/1/2 = 0x1011_0021/0x1100_0011/0` / 512KB `AXI SRAM@0x2400_0000` / 64KB `ITCM@0x0000_0000` / `AHB4 GPIO@0x5802_0000` / `FDCAN1-2` / `ETH` / `DCMI` / `RNG` / `MPU`；已移除未映射的 `CAP_FSMC`）
  - `STM32WB`（`stm32wb55rgv6`，Cortex-M4F / 64MHz / `IPCC@0x5800_0C00` RX IRQ44·TX IRQ45 含虚拟 CPU2 BLE 应答桩 / `HSEM@0x5800_1400` IRQ46 / `USB_FS@0x4000_6800` / `TIM16-17` IRQ25-26 / `LPUART1` / `RNG` / `MPU`）

**ESP32-C3 内核（`crates/pulse-riscv`）：**
- **CPU**：实现 `RV32IMC` + 机器态 CSR（`mstatus`/`mtvec`/`mepc`/`mcause`/`mie`/`mip`），支持压缩指令 `C` 扩展，同时预留 `McuProfile` 扩展给 CH32V003 / GD32VF103。
- **固件加载**：支持直接加载 **ELF**（按 `PT_LOAD` 映射至 IRAM/DRAM/IROM/DROM，跳过二级 Bootloader，适合教学与 Rust `esp-hal` 秒启），并支持标准 ESP32 `0xE9` image header 解析。
- **最小外设集**：`GPIO` + `IO_MUX` + `GPIO Matrix`（输入/输出信号矩阵路由）、`INTERRUPT_MATRIX`、`SYSTIMER`、`TIMG0`（含 WDT 写保护寄存器 `WDTWPROTECT = 0x50D83AA1` 解锁）、`UART0`、`I2C0`（`0x6001_3000`，支持 `I2C_CMD0..7` 双向读命令及 `AT24C02`/`LM75` 共享从机总线）、`SPI2`（GPSPI2 @ `0x6002_4000`，支持 `EventKind::SpiXfer`、RX FIFO 注入及 `SPI2_INTR_2` 中断源 `19`）与 **`USB-Serial/JTAG`（`0x6004_3000`）**（C3 开发板大量固件默认控制台输出走此接口）。

**性能与休眠快进保障：**
- `EventScheduler` 维护所有定时器、UART 波特率、SPI/I2C/ADC 周期级完成点与 PWM 边沿的最近唤醒点 `next_event_cycle`；
- **PWM 真实引脚电平驱动**：`periph/pinmap.rs` 维护 F0/F1/F4 `TIMx CH1..4` 到 GPIO 复用引脚的映射表；当引脚配置为匹配 AF 输出时，定时器比较/更新事件按 `OCxM`（PWM1/2、Toggle、Force）、`CCxP` 与 `BDTR.MOE` 通过 `GpioBank::af_driven/af_val` 覆写层驱动真实 `IDR` 电平并产生 `EventKind::PinChange`（同时保留 `EventKind::PwmDuty` 供前端积木与可视化兼容）。`pin_drive_mask` 确保仅在实际连接了 AF 引脚的通道上提前唤醒比较边沿。
- `ArmCmMcu::set_cycle_accurate_timing(bool)`（默认 `false` 保持即时收发/转换兼容）：开启后，`USART`（按 `pclk`/`BRR`/字长/停止位延迟 `TXE`/`TC`/`UartTx` 与 1 帧静默 `IDLE`）、`SPI`（按 `BR` 分频与 8/16 位宽维护 `BSY`→`RXNE|TXE`）、`I2C`（按 `CCR`/`TIMINGR` 分阶段推进 `SB`→`ADDR`/`AF`→`TXE|BTF`）与 `ADC`（按 `SMPR` 采样周期 + 分辨率转换周期 × 预分频延迟置位 `EOC`/AWD/DMA）全部挂入惰性事件调度器，无逐周期轮询开销。当 `BRR=0` 或 `CCR/TIMINGR=0` 时自动退化为即时模式。
- 当固件执行 `WFI` / `WFE` 时，CPU **SHOULD** 直接将 `total_cycles` 快进至 `min(next_event_cycle, frame_budget_end)`，使 RTOS Idle 任务与延时循环在 60Hz 下近乎零 CPU 消耗。

---

## 5. 桌面端 QEMU 集成方案：经典 ESP32 / ESP32-S3 + Wi-Fi

### 5.1 设计概述

桌面端通过 `crates/pulse-qemu-bridge` 托管 Espressif 官方维护的 QEMU（`qemu-system-xtensa` / `qemu-system-riscv32`），以 **四通道复用（QMP + GDB RSP + UART Chardev + GPIO/MMIO 通道）** 实现与自研核一致的调试与引脚交互体验。网络层采用 **OpenCores Ethernet (`open_eth`) + QEMU User-mode SLiRP NAT** 为零特权底座，并叠加 **Virtual Wi-Fi 垫片组件（`pulse_wifi_shim`）**，在不依赖宿主机 root/TAP 驱动的前提下完整跑通 ESP-IDF Wi-Fi + LwIP + HTTP/HTTPS/MQTT 协议栈。

### 5.2 QEMU 桥接与 Wi-Fi 仿真架构图

```mermaid
%%{init: {
  'theme': 'base',
  'themeVariables': {
    'background': '#2E3440',
    'primaryColor': '#81A1C1',
    'primaryBorderColor': '#4C566A',
    'primaryTextColor': '#ECEFF4',
    'secondaryColor': '#3B4252',
    'secondaryBorderColor': '#434C5E',
    'secondaryTextColor': '#D8DEE9',
    'lineColor': '#81A1C1',
    'textColor': '#ECEFF4',
    'mainBkg': '#3B4252',
    'nodeBorder': '#4C566A',
    'clusterBkg': '#2E3440',
    'clusterBorder': '#4C566A',
    'titleColor': '#ECEFF4',
    'edgeLabelBackground': '#3B4252',
    'nodeTextColor': '#ECEFF4'
  },
  'flowchart': {'htmlLabels': true, 'curve': 'basis'}
}}%%
graph TB
    subgraph tauri_bridge["fa:fa-cogs Tauri QemuBridge (crates/pulse-qemu-bridge)"]
        proc_sup["fa:fa-shield-alt 进程监管与 Flash 镜像合成器"]
        qmp_cli["fa:fa-cogs QMP 控制客户端 (Unix Socket / Pipe)"]
        gdb_cli["fa:fa-code-branch GDB RSP 客户端 (断点/单步/寄存器/内存)"]
        uart_pump["fa:fa-envelope UART0/1 异步流泵"]
        gpio_sync["fa:fa-bolt GPIO 电平桥接器 (轮询 / 补丁事件流)"]
        net_ctrl["fa:fa-globe 虚拟 AP 状态与端口转发控制器"]
        frame_agg["fa:fa-tasks Wire v2 帧聚合器 (60Hz 供前端拉取)"]

        qmp_cli --> frame_agg
        gdb_cli --> frame_agg
        uart_pump --> frame_agg
        gpio_sync --> frame_agg
        net_ctrl --> frame_agg
    end

    subgraph qemu_sandbox["fa:fa-server Espressif QEMU 子进程 (-M esp32 / esp32s3)"]
        xtensa_cpu["fa:fa-bolt Xtensa LX6/LX7 双核 TCG"]
        flash_img["fa:fa-hdd 4MB SPI Flash (Bootloader + Partition + App)"]
        esp_uart["fa:fa-envelope UART0 / UART1 Chardev"]
        esp_gpio["fa:fa-bolt GPIO MMIO / Pulse-GPIO-Bridge"]
        open_eth["fa:fa-globe OpenETH 虚拟网卡 + User SLiRP NAT"]
        pcap_dump["fa:fa-database Filter Dump (实时抓包流)"]

        xtensa_cpu --- flash_img
        xtensa_cpu --- esp_uart
        xtensa_cpu --- esp_gpio
        xtensa_cpu --- open_eth
        open_eth --- pcap_dump
    end

    subgraph host_net["fa:fa-cloud 宿主机网络与服务"]
        host_loopback["fa:fa-desktop 宿主机 localhost 端口转发 (hostfwd)"]
        ext_internet["fa:fa-globe 互联网 / 本地 MQTT / HTTP Server"]
    end

    proc_sup -->|"spawn / kill / watch"| qemu_sandbox
    qmp_cli <-->|"JSON-RPC"| qemu_sandbox
    gdb_cli <-->|"TCP 127.0.0.1:ephemeral"| xtensa_cpu
    uart_pump <-->|"Socket / Pipe"| esp_uart
    gpio_sync <-->|"MMIO / Socket"| esp_gpio
    open_eth <-->|"NAT / hostfwd"| host_loopback
    open_eth <-->|"受控出口 (可选隔离)"| ext_internet
```

### 5.3 核心机制详细拆解

#### (1) QEMU 二进制管理与 Flash 镜像自动化
- **按需分发（MUST NOT 入库）**：QEMU 二进制体积约 60–120MB，**MUST NOT** 提交至 Git 仓库。桌面端提供 `QemuRuntimeManager`：
  1. 优先探测系统 PATH 或用户指定路径；
  2. 支持一键下载 Espressif 官方 Release（`esp-develop-*`）至应用数据目录 `<appDataDir>/runtimes/qemu/`，**MUST** 校验 SHA-256 签名后解压。
- **4MB Flash 镜像自动合成**：
  - Espressif QEMU 要求完整的 SPI Flash 镜像（如 4MB，偏移 `0x1000` Bootloader、`0x8000` 分区表、`0x10000` App）+ eFuse 二进制；
  - 若用户直接拖入单个 `.elf` 或 `app.bin`，`FlashImageBuilder` 自动用内置通用 Bootloader + 默认分区表合成临时 4MB `flash.bin`（耗时 ≤ 80ms）；若检测到 ESP-IDF `build/flasher_args.json`，则按原项目布局精确合成。

#### (2) 四通道通信协议与延迟指标
- **QMP 通道**：采用本地随机临时 Unix Domain Socket（Linux/macOS）或本地 `127.0.0.1` 随机空闲端口（Windows），负责 `stop`、`cont`、`system_reset`、`quit`、动态增删 `hostfwd` 规则；P99 命令延迟 ≤ 5ms。
- **GDB RSP 通道**：启动时附带 `-S -gdb tcp:127.0.0.1:<port>`（`-S` 冻结在复位点，待前端点 Play 或断点配置就绪再放行）。
  - 暂停态通过 `g`/`G` 读写 Xtensa/RISC-V 寄存器、`m`/`M` 读写内存、`Z0`/`z0` 管理软件断点、`s` 单步；
  - 运行态 **MUST NOT** 频繁发送中断打断 TCG 执行，避免吞吐量骤降。
- **UART Chardev 通道**：`-serial tcp:127.0.0.1:<port>,server,nowait` 独立异步读线程收字节，实时写入 `EventRingBuffer`（`EventKind::UartTx`），端到端显示延迟 ≤ 20ms。
- **GPIO 与虚拟外设桥接（两级演进）**：
  - **Level 1（零改造官方 QEMU，立即落地）**：利用 QEMU QMP/GDB 在暂停态与受控采样周期查询 GPIO 寄存器，实现 30–60Hz 电平采样，满足 LED、按键、继电器、串口屏交互。
  - **Level 2（高精度时序，支撑 LCD1602/逻辑分析仪/I2C/SPI）**：维护一份极小（< 500 行 C）的 Espressif QEMU 增量补丁，挂载 `pulse-io-bridge` chardev：拦截 ESP32 `GPIO_OUT_W1TS/W1TC/ENABLE` 及 `I2C/SPI` MMIO 写操作，直接推送带 QEMU `icount`/虚拟纳秒时间戳的 12B `EventV2` 到 Rust 侧，外部按键输入则反写 `GPIO_IN` 寄存器并触发 GPIO 中断，精度达 **≤ 10μs**。

#### (3) Wi-Fi 与 TCP/IP 仿真方案（开箱即用、零 Root 权限）
经典 ESP32 闭源 Wi-Fi PHY 无法在 QEMU 中直接发射 802.11 射频帧，因此采用**“OpenETH + SLiRP 底层通路 + `pulse_wifi_shim` 上层 API 兼容”**组合方案：

1. **底层网络通路（OpenETH + User SLiRP NAT）**：
   - 启动参数挂载：`-nic user,model=open_eth,id=net0,net=10.0.2.0/24,dhcpstart=10.0.2.15`；
   - **出站（ESP32 → 外部）**：ESP32 内 LwIP 通过 DHCP 自动获取 `10.0.2.15`，可直接发起真实 HTTP/HTTPS（mbedTLS）、MQTT、WebSocket、DNS 请求；
   - **入站（宿主机 → ESP32）**：支持在 Pulse 前端“网络面板”动态配置端口映射（如宿主机 `127.0.0.1:8080 → ESP32:80`），用户在宿主机浏览器打开 `http://localhost:8080` 即可直接访问仿真 ESP32 上运行的 Web 配网页面；
   - **流量抓包**：挂载 `-object filter-dump,id=pcap0,netdev=net0,file=<fifo_or_pcap>`，前端网络面板实时展示 TCP/UDP/HTTP/MQTT 帧并支持导出 `.pcap` 用 Wireshark 分析。
2. **上层 Wi-Fi API 无缝兼容（`pulse_wifi_shim`）**：
   - 提供轻量 ESP-IDF 组件 / Arduino 适配库 `pulse_wifi_shim`（通过 `CONFIG_PULSE_VIRTUAL_WIFI` 启用，或编译时自动注入）：
     - 实现标准 `esp_wifi_init` / `esp_wifi_set_config` / `esp_wifi_start` / `esp_wifi_scan_start` / `esp_wifi_connect` 符号；
     - 内部通过一条保留的虚拟串口/控制通道（如 UART2 或专用 MMIO 邮箱）与 Pulse 桌面端“虚拟路由器”交互：
       - 用户可在 Pulse 界面配置**虚拟 SSID、密码、信号强度 RSSI、手动断开/重连、丢包率/延迟模拟**；
       - 密码校验通过后，`pulse_wifi_shim` 触发真实的 `WIFI_EVENT_STA_CONNECTED` 与 `IP_EVENT_STA_GOT_IP` 事件，并将 LwIP 网卡绑定至 `open_eth`。
   - **效果**：业务层 100% 标准 ESP-IDF Wi-Fi + HTTP/MQTT 示例代码无需改写业务逻辑即可在 Pulse 桌面端完整跑通“扫描 Wi-Fi → 连接虚拟 AP → 获取 IP → 访问真实云端/本地 API → 断网重连测试”全链路。

### 5.4 QEMU 启动、调试与异常处理时序图

```mermaid
%%{init: {
  'theme': 'base',
  'themeVariables': {
    'background': '#2E3440',
    'primaryColor': '#81A1C1',
    'primaryBorderColor': '#4C566A',
    'primaryTextColor': '#ECEFF4',
    'secondaryColor': '#3B4252',
    'secondaryBorderColor': '#434C5E',
    'secondaryTextColor': '#D8DEE9',
    'lineColor': '#81A1C1',
    'textColor': '#ECEFF4',
    'mainBkg': '#3B4252',
    'nodeBorder': '#4C566A',
    'clusterBkg': '#2E3440',
    'clusterBorder': '#4C566A',
    'titleColor': '#ECEFF4',
    'edgeLabelBackground': '#3B4252',
    'nodeTextColor': '#ECEFF4'
  },
  'flowchart': {'htmlLabels': true, 'curve': 'basis'}
}}%%
sequenceDiagram
    participant UI as Web/Desktop UI
    participant Tauri as Tauri SimSession
    participant Bridge as QemuBridge
    participant Qemu as Espressif QEMU

    UI->>Tauri: sim_load_firmware(esp32, elf_or_bin, wifi_cfg)
    Tauri->>Bridge: prepare_and_spawn(profile, image, wifi_cfg)
    alt QEMU 二进制存在且校验通过
        Bridge->>Bridge: 合成 4MB flash.bin + 分配临时端口
        Bridge->>Qemu: spawn(-M esp32 -S -qmp -gdb -serial -nic open_eth)
        alt QMP 与 GDB 握手在 3000ms 内成功
            Qemu-->>Bridge: QMP greeting + GDB stopped at reset
            Bridge-->>Tauri: SessionReady (初始 Wire v2 帧)
            Tauri-->>UI: 200 ArrayBuffer (Wire v2)
            UI->>Tauri: sim_run_frame() / play()
            Tauri->>Bridge: QMP cont / GDB c
            loop 60Hz 帧循环
                Qemu-->>Bridge: UART/GPIO/Wi-Fi 异步事件流
                UI->>Tauri: sim_pull_frame()
                Tauri-->>UI: ArrayBuffer (Wire v2 聚合帧)
            end
        else 握手超时 (> 3000ms) 或子进程异常退出
            Bridge->>Qemu: SIGKILL 强制清理并回收端口
            Bridge-->>Tauri: Err(QEMU_BOOT_TIMEOUT / QEMU_CRASHED + stderr)
            Tauri-->>UI: Error 5003 + 日志诊断弹窗
        end
    else 未检测到 QEMU 运行时
        Bridge-->>Tauri: Err(QEMU_NOT_INSTALLED)
        Tauri-->>UI: Error 4041 (引导一键下载或指定路径)
    end
```

---

## 6. 前端板卡、外设与工具链升级设计

### 6.1 设计概述

前端将 8051 专属的 `P0..P3` 引脚模型和固定寄存器面板解耦为**元数据驱动渲染**。借助现有的 `board.json` 与 `DeviceConfig` 体系，仅需升级引脚解析器与新增 32-bit 常用外设模块，即可同时渲染 8051、STM32 Blue Pill 与 ESP32 DevKitC 虚拟开发板。

### 6.2 关键前端改造点

- **Board Schema v2**（[schema.ts](../apps/web/src/board/schema.ts)）：
  - `version` 兼容 `"1.0"`（自动映射 `P0.0..P3.7`）与 `"2.0"`；
  - 新增通用引脚语法：`PA0..PI15`（STM32）、`GPIO0..GPIO48`（ESP32）、`P0.0..P3.7`（8051），解析为 `{ bank: number, bit: number, pinId: number }`；
  - 新增板卡级 `network` 与 `buses` 字段（声明 I2C/SPI 总线挂载关系与默认虚拟 Wi-Fi SSID/端口转发规则）。
- **动态寄存器与反汇编面板**（[RegisterPanel.tsx](../apps/web/src/components/RegisterPanel.tsx) / [DisasmPanel.tsx](../apps/web/src/components/DisasmPanel.tsx)）：
  - 不再硬编码读取 `snapshot.sfr[0xE0]`，改为按 `McuProfile.arch` 选择视图适配器：8051 视图、ARM Cortex-M 视图（`R0–R12, SP, LR, PC, xPSR, PRIMASK` + 外设寄存器分组）、RISC-V 视图（`x0–x31, pc, mstatus, mcause`）、Xtensa 视图（`A0–A15, PC, PS, SAR`）。
- **新增 32-bit 虚拟外设**：
  1. **SSD1306 I2C OLED（128×64）**：消费 `EventKind::I2cTx` 事件渲染像素点阵；
  2. **WS2812 RGB 灯带 / PWM 舵机 / LED 亮度**：消费 `EventKind::PwmDuty` 或 SPI/RMT 脉冲事件；
  3. **ADC 电位器 / 温湿度传感器滑块**：通过 `set_pin_input(pinId, Analog(mv))` 注入模拟电压；
  4. **虚拟 Wi-Fi 与网络面板（`WifiNetworkPanel.tsx`）**：提供虚拟路由器开关、SSID/密码配置、模拟断网/延迟、宿主机端口转发列表（点击一键在浏览器打开）与实时网络报文日志。
- **桌面端多工具链自动路由**：扩展 [lib.rs](../apps/desktop/src-tauri/src/lib.rs) 中现有的 `sdcc` 编译命令为 `ToolchainAdapter`：
  - `mcs51` → `sdcc --debug`
  - `arm-cm` → `arm-none-eabi-gcc -g` 或 `cargo build --target thumbv7m-none-eabi`
  - `esp32*` → `idf.py build` / `arduino-cli compile` / `cargo build`

---

## 7. API / IPC 契约与安全隔离规范

### 7.1 核心 Tauri IPC 契约定义

#### 1) `sim_load_firmware`（统一多架构固件加载）

| 要素 | 值 |
| :--- | :--- |
| Method | Tauri Command (`invoke`) |
| Path | `sim_load_firmware` |
| Auth | 本地桌面 WebView Origin（Tauri Capability 白名单限定） |
| Idempotency | 幂等（重复加载同一路径重置仿真状态并覆盖旧镜像） |

```json
// Request
{
  "modelId": "esp32-devkitc-v4",       // String | 必填 | McuProfile.id
  "format": "elf",                     // String | 必填 | 枚举: "ihx" | "elf" | "bin" | "esp-flash"
  "path": "/abs/path/to/firmware.elf", // String | 必填 | 规范化本地绝对路径
  "baseAddr": 134217728,               // Number(u32) | 可选 | format="bin" 时必填，如 STM32 0x08000000
  "autoReload": true,                  // Boolean | 可选 | 默认 true，启用 150ms 防抖热重载
  "qemuOptions": {                     // Object | 可选 | 仅 engine="qemu" 时生效
    "enableWifiShim": true,            // Boolean | 默认 true | 启用 OpenETH + 虚拟 Wi-Fi 控制通道
    "allowInternet": false,            // Boolean | 默认 false | 是否允许 SLiRP 访问外网（默认仅本机隔离）
    "portForwards": [                  // Array | 可选 | 宿主机到仿真器端口映射
      { "protocol": "tcp", "hostPort": 8080, "guestPort": 80 }
    ]
  }
}

// Response (Ok): 返回 Wire v2 二进制 ArrayBuffer（初始复位快照）
// 同时通过 Tauri Event `pulse://session-meta` 推送元数据：
{
  "engine": "qemu",                    // String | 必填 | "rust-native" | "qemu"
  "imageBytes": 524288,                // Number | 必填 | 已加载字节数
  "debugFormat": "dwarf",              // String | 必填 | "none" | "cdb" | "dwarf"
  "guestIp": "10.0.2.15"               // String | 可选 | 启用网络时返回虚拟 IP
}
```

#### 2) `sim_wifi_control`（虚拟 Wi-Fi 与网络运行时控制）

| 要素 | 值 |
| :--- | :--- |
| Method | Tauri Command (`invoke`) |
| Path | `sim_wifi_control` |
| Auth | 本地桌面 WebView Origin（仅 `engine="qemu"` 会话允许） |
| Idempotency | 幂等（按当前提交配置覆盖虚拟路由器状态） |

```json
// Request
{
  "action": "configure_ap",            // String | 必填 | "configure_ap" | "toggle_link" | "add_hostfwd" | "remove_hostfwd"
  "ssid": "PulseLab-2.4G",             // String | 可选 | 1-32 UTF-8 字符
  "password": "********",              // String | 可选 | 虚拟 AP 认证测试密码（不落明文日志）
  "linkUp": true,                      // Boolean | 可选 | 模拟 Wi-Fi 断线/恢复
  "latencyMs": 20,                     // Number | 可选 | 0-5000ms 模拟弱网延迟
  "hostfwd": {                         // Object | 可选 | 动态端口映射
    "protocol": "tcp",
    "hostPort": 8080,
    "guestPort": 80
  }
}

// Response (Ok)
{
  "connected": true,                   // Boolean | 必填 | 当前 STA 连接态
  "guestIp": "10.0.2.15",              // String | 必填 | 分配的虚拟 IP
  "activeForwards": ["tcp:127.0.0.1:8080->80"] // Array<String> | 必填
}
```

### 7.2 全局错误码与恢复策略表

| Code | 名称 | 含义 | 重试与恢复策略 |
| :---: | :--- | :--- | :--- |
| `4001` | `UNSUPPORTED_IN_WEB` | 在浏览器 WASM 环境下选择了需 QEMU 的型号 | 立刻报错不重试，提示切换至桌面端或改选 `ESP32-C3` 轻量模式 |
| `4002` | `INVALID_FIRMWARE_FMT` | ELF/HEX/BIN 魔数或架构不匹配（如将 ARM ELF 载入 ESP32） | 立刻报错不重试，返回检测到的 ELF `e_machine` 提示用户切型号 |
| `4041` | `QEMU_NOT_INSTALLED` | 未找到 `qemu-system-xtensa` / `riscv32` 运行时 | 暂停启动，引导用户一键下载或手动选择路径 |
| `4091` | `HOST_PORT_IN_USE` | `hostfwd` 指定的宿主机端口被占用 | 自动递增尝试 `+1`（最多 3 次）或报错提示修改端口 |
| `5003` | `QEMU_BOOT_TIMEOUT` | QEMU 进程启动后 3000ms 内未完成 QMP/GDB 握手 | 强制 `SIGKILL` 清理进程，收集 `stderr` 尾部 4KB 报错，允许用户手动重试 |
| `5004` | `QEMU_CRASHED` | 运行中 QEMU 进程异常退出 | 推送 `run_status=4`，清理资源；自动退避重试最多 1 次（500ms 后），仍失败则停机报告 |
| `5005` | `GDB_SYNC_ERROR` | GDB RSP 报文校验失败或超时（> 1000ms） | 重发单包最多 2 次；失败则通过 QMP `stop` 重新同步状态 |

### 7.3 安全、资源与流量边界

- **命令注入防护（MUST）**：启动 QEMU 与编译器时 **MUST** 使用 `std::process::Command::args(&[...])` 参数数组，严禁经由 `sh -c` / `cmd /C` 拼接用户输入路径或 SSID。
- **二进制完整性校验（MUST）**：自动下载的 QEMU 归档包 **MUST** 通过 HTTPS（TLS 1.3）拉取并校验预置 SHA-256 哈希，校验不通过立即删除临时文件。
- **网络沙箱默认最小权限（MUST）**：
  - `hostfwd` 默认 **MUST** 仅绑定 `127.0.0.1`（禁止暴露 `0.0.0.0` 至局域网）；
  - SLiRP 默认 `restrict=on`（`allowInternet: false`），仅允许访问用户显式放行的本地服务或手动开启“允许仿真设备访问互联网”开关，防止未知固件在仿真中发起恶意扫描；
  - 虚拟 AP 密码与抓包数据仅存于内存/临时目录，会话结束自动清理，严禁写入明文诊断日志。
- **进程与流量限流（MUST）**：
  - Tauri 主进程退出或切换 MCU 型号时 **MUST** 通过进程组/Job Object（Windows）保证 QEMU 子进程 100% 回收，零孤儿进程；
  - 单台 QEMU 进程内存上限默认锁定（ESP32 ≤ 256MB 宿主 RSS），UART/GPIO 事件流每帧上限 **8192 条**（超限累加 `dropped` 计数防 WebView OOM），IPC 帧拉取受前端 `inFlight` 锁限流在 **≤ 60 req/s**。

---

## 8. 分阶段实施路线图与验收标准

| 阶段 | 目标与核心交付物 | 涉及主要路径 | 量化验收标准 |
| :--- | :--- | :--- | :--- |
| **Milestone 0：架构无关化**（1–2 周） | Workspace 拆分；`McuCore` 升格 `u32`；Wire v2 编解码（兼容 v1）；Board Schema v2 与通用 `PinId`；`SimSession` 抽象 | [machine.rs](../crates/pulse-sim/src/machine.rs)、[protocol.ts](../apps/web/src/backend/protocol.ts)、[schema.ts](../apps/web/src/board/schema.ts) | 现有 127+ 个 8051 单测与 SDCC 差分测试 100% 通过；WASM 体积增长 ≤ 15KB；60Hz 帧率无退化 |
| **Milestone 1：STM32 落地**（3–4 周） | `pulse-arm-cm`（先 Cortex-M0 `STM32F030`，再扩展 Cortex-M3 `STM32F103C8T6`）；ELF + DWARF 源码单步；Blue Pill 预设开发板 | `crates/pulse-arm-cm/`、`crates/pulse-debug/`、`apps/web/src/board/` | 跑通 STM32Cube HAL & Rust `stm32f1xx-hal` 的 LED 闪烁 + USART 终端 + TIM 中断固件；`pulse-cli diff` 对照 `qemu-system-arm` 关键测试集 0 差异 |
| **Milestone 2：桌面端 QEMU + 经典 ESP32 + Wi-Fi**（3–4 周） | `pulse-qemu-bridge`（QMP + GDB + UART + Level-1 GPIO + Flash 合成器）；OpenETH + SLiRP + `pulse_wifi_shim`；前端 `WifiNetworkPanel` 与端口转发 | `crates/pulse-qemu-bridge/`、[lib.rs](../apps/desktop/src-tauri/src/lib.rs)、`apps/web/src/components/` | 桌面端 3 秒内启动 ESP32 DevKitC 固件；完整跑通 ESP-IDF HTTP Server（宿主机 `localhost:8080` 可访问）与 MQTT Client 示例；支持断点、寄存器查看与串口双向收发 |
| **Milestone 3：ESP32-C3 自研核 & 高级外设**（3–4 周） | `pulse-riscv`（RV32IMC + ESP32-C3 最小外设集，支持浏览器直跑）；QEMU Level-2 高精度 GPIO 补丁；前端 I2C OLED / WS2812 / ADC 电位器 | `crates/pulse-riscv/`、`apps/web/src/devices/` | 浏览器 WASM 直跑 `esp-hal` / Arduino ESP32-C3 固件（≥ 20 MIPS）；SSD1306 OLED 与逻辑分析仪在 STM32 / ESP32-C3 上正常显示波形与图像 |

---

## 9. 已落地决策与实现状态（ADR 归档）

两项核心架构决策均已按 **选项 A** 落地实现并完成全部 Milestone 0–3 交付：

1. **Milestone 实施顺序 — 选项 A（已采纳）**：`Milestone 0 → Milestone 1 (STM32) → Milestone 2 (桌面 QEMU ESP32+Wi-Fi) → Milestone 3 (ESP32-C3 RV32IMC + 高级外设)`。
2. **STM32 首发型号策略 — 选项 A（已采纳）**：先实现 `STM32F030`（Cortex-M0）跑通全链路闭环，再扩展 Thumb-2 至 `STM32F103C8T6`（Blue Pill）。
3. **当前已实现模块**：
   - **零外部依赖核心工作区**：`crates/pulse-core`（含 32 位 I2C 从机总线 `AT24C02`/`LM75`/`CST816S`、MIPI-DCS 彩色 TFT 控制器 `MipiDcsDisplay`（支持 `ST7789`/`ILI9341`/`ST7735`/`GC9A01` 与硬件垂直滚动 `VSCRDEF`/`VSCRSADD`）、共享 `DebugMap` 与 `Wire v2`）、`crates/pulse-mcs51`（14 款型号：STC89/90/12/15/8 + AT89 + generic-8052）、`crates/pulse-debug`（ELF32 + DWARF v2–v5 `.debug_line`/`.debug_info`/`.debug_abbrev` 与 32 位符号空间识别）、`crates/pulse-arm-cm`（11 款 STM32：C0/F0/G0/F1/F4/L4/H7/WB，含 ARMv6-M 32 位白名单、F0 VTOR RAZ/WI、SVC/UsageFault/嵌套异常活动态与单精度 FPv4-SP 兼容 FPU + `FPCCR.LSPACT`）、`crates/pulse-riscv`（`ESP32-C3` RV32IMC + INTC/SYSTIMER/TIMG0/SPI2/GDMA/I2C0/LEDC/ADC/UART0/UART1/RMT/USB-JTAG）、`crates/pulse-sim`（28 款 MCU 注册表）；
   - **桌面端多架构工具链与调试/QEMU 桥接**：`crates/pulse-qemu-bridge` + `apps/desktop/src-tauri`（含 `toolchain.rs` 支持 `sdcc`/`arm-none-eabi-gcc`（含 F4 硬浮点与 `-lgcc`）/`riscv32-gcc` 一键编译、`gdb_server.rs` 支持 Z2–Z4 观察点与粘包回退、按架构 QEMU 状态探测与 SHA-256 应用内下载、Tauri bundle 安装包配置）+ `examples/esp32/pulse_wifi_shim` + `examples/stm32f407/`；
   - **前端 2D/3D 调试工作台与虚拟外设**：`Wire v2` 解码、架构感知寄存器/反汇编/内存/SVD 面板、多架构 Call Stack 与局部变量视图、按需懒加载 Three.js 3D 视图（23 类外设（新增红绿灯、SG90 舵机、光/声/距离环境传感器），含 2D/3D 彩色 TFT LCD 脏帧同步、RGB565 取色与 PNG 导出）、`WifiNetworkPanel`、`oled-ssd1306`/`tft-lcd`/`ws2812-strip`/`adc-pot`、`McuPickerModal`（桌面按架构引导下载 QEMU，支持 `ARM_CAP` 能力标签与 STM32C0/G0/L4/H7/WB 频率预设）、25 套预设板卡（含 `nucleo-c031c6`/`nucleo-g071rb`/`nucleo-l476rg`/`stm32h743-lab`/`p-nucleo-wb55` 与 4 套彩屏预设及 2 套少儿教学板卡）与 28 个按需懒加载示例固件（含 `uCos/8051`、`stm32f407-explorer-demo` 与 5 个彩屏/触控演示）；
   - **STM32 新家族与 Phase 4 后端 UI 对接**：`MemoryPanel` 支持 `STM32F4` CCM、`STM32L4` SRAM2 (`0x10000000`) 与 `STM32H7` AXI SRAM (`0x24000000`)；`svd/stm32c0.ts` / `stm32g0.ts` / `stm32l4.ts` / `stm32h7.ts` / `stm32wb.ts`（共用 `stm32Shared.ts` + `stm32Builders.ts`）补齐 C0/G0/L4/H7/WB 内置 SVD，`stm32f4.ts` 补充 `TIM15` 与 `USB-PD`；`pinCatalog`、CubeMX/Wokwi 导入器与积木代码生成器全面覆盖 C0/G0/L4/H7/WB；右侧新增 `Stm32PeripheralsPanel`（「外设后端」页签），通过统一 `SimSession` / `WasmSimulator` / Tauri IPC 接口暴露周期级时序开关、ETH 虚拟 LAN、SDIO `.img` 挂载/导入/导出、USB 虚拟主机（CDC/HID/MSC 收发）与 DCMI 彩条/PPM 摄像头抓拍及 `<canvas>` 实时预览。
