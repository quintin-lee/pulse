# Pulse 型号真实性与兼容性矩阵

> 本文档是 Pulse 各 MCU 型号“仿真忠实度”的单一查看入口：哪些外设是真实硅片映射、
> 哪些是教学/仿真扩展、哪些上电行为属于项目约定（非 RM 规范）、哪些尚未建模。
>
> 判定依据来自代码与说明文字，不是市场宣传。如果你把 Pulse 当成某颗芯片的
> **验证工具**（而不是教学/调试沙盒），请先看“局限”列，必要时用 `pulse-cli
> diff-qemu`（Cortex-M）或 `pulse-cli diff`（8051）做外部参考核对。

## 1. 速查：四类标注

| 标注 | 含义 |
|------|------|
| ✅ **真实** | 地址、寄存器字段、位语义与芯片参考手册一致；有裸机固件或单元测试覆盖 |
| 🟡 **近似** | 行为方向正确但简化（少数位/模式未实现；标志位或时序细节可能偏离） |
| 🟠 **项目扩展** | 真实芯片没有（或本项目未确认）的外设/位/寄存器，为教学与跨型号演示而加；**不要据此判定固件正确** |
| ⬜ **未建模** | 真实芯片有、Pulse 未实现；访问返回 0 / 写入丢弃 |

## 2. MCS-51（`crates/pulse-mcs51`，14 款）

`pulse-mcs51` 的 255 条指令与中断/定时器/UART 有外部差分（`pulse-cli diff` 对
SDCC + s51/ucsim_51 逐指令比对寄存器与周期），是忠实度最高的一族。

| 型号 ID | 指令集 | 片上外设 | 标注 | 说明 / 局限 |
|---|---|---|---|---|
| `at89c51` / `at89c52` | 标准 8051/8052 | 255 指令、Timer0/1（8052 含 Timer2）、UART 全模式 | ✅ 真实 | 标准基准；`at89c51` 关闭 Timer2 与高 128B IRAM |
| `stc89c51rc` / `stc89c52rc` / `stc89c52rc-6t` / `stc89c516rdp` | 12T / 6T | 上述 + 双 DPTR（AUXR1.DPS）、扩展 XRAM、WDT | ✅ 真实（WDT 为 STC 公开行为） | 默认型号 `stc89c52rc`；`stc89c52rc-6t` 为 6T 分频 |
| `stc90c516rdp` | 12T | 上述 + Timer2、WDT、双 DPTR、1KB XRAM | ✅ 真实 | 开发板常用 |
| `stc12c2052ad` / `stc12c5a60s2` | 1T | 核心/定时器/UART、AUXR 分频（T0x12/T1x12）、推挽端口寄存器、双 DPTR | 🟡 近似 | **PCA/PWM/ADC/SPI/I2C 未建模**；仅按公开资料模拟了 AUXR/WDT 扩展 |
| `stc15f2k60s2` | 1T | 核心/定时器/UART/WDT | 🟡 近似 | **ADC/CCP/P4+ 未建模** |
| `stc8a8k64d4` / `stc8g1k08` / `stc8h8k64u` | 1T | 核心/定时器/UART/WDT | 🟡 近似 | **增强 PWM/ADC/SPI/I2C 未建模**（STC8H 的 USB 同样未建模） |
| `generic-8052` | 12T | 满配：64KB ROM、256B IRAM、64KB XRAM、Timer2 | ✅ 真实 | 兼容旧别名 `"8052"` / `"mcs51"` |

## 3. STM32（`crates/pulse-arm-cm`，11 款）

指令集为 Cortex-M0/M0+/M3/M4F/M7F；arm-cm 侧的错误处理与 FPU 用 `pulse-cli
diff-qemu` 与 `qemu-system-arm`（`netduino2` / `netduinoplus2`）逐指令比对寄存器与
NZCV/T 标志位（见 `tests/firmware/diff/` 与 `docs/cli.md`）。

### 3.1 型号门控与能力位

`ArmCmFeatures.caps`（`crates/pulse-arm-cm/src/periph/caps.rs`）决定每个型号是否响应
某些外设地址；关闭的地址一律 unmapped（读 0、写丢弃）。

| 型号 ID | 内核 / 主频 | 存储器 | caps 开启的外设 |
|---|---|---|---|
| `stm32f030` | M0 / 48 MHz | 64KB Flash / 8KB SRAM | —（基础 F0 外设） |
| `stm32f103c8t6` | M3 / 72 MHz | 64KB / 20KB | LSE、CSS |
| `stm32f103zet6` | M3 / 72 MHz | 512KB / 64KB | LSE、CSS；另因高密度（rom_size ≥ 256KB）开启 DMA2，因 `has_external_bus` 开启 FSMC |
| `stm32f401ccu6` | M4F / 84 MHz | 256KB / 64KB | LSE、CSS、TIM15-17、SPI4/5 🟠、I2C4/5 🟠、USBPD 🟠 |
| `stm32f411ceu6` | M4F / 100 MHz | 512KB / 128KB | 同上 |
| `stm32f407zet6` | M4F / 168 MHz | 512KB / 128KB + 64KB CCM | 全部 F4 能力（ETH、DCMI、CAN、RNG、OTG_HS、FSMC、P2P 🟠、TIM15-17、SPI4/5 🟠、I2C4/5 🟠、USBPD 🟠、LSE、CSS） |
| `stm32c031c6t6` | M0+ / 48 MHz | 32KB / 12KB | LSE；另 IOPORT GPIO@0x5000_0000、DMAMUX、EXTI 为型号固定外设 |
| `stm32g071rbt6` | M0+ / 64 MHz | 128KB / 36KB | LSE、CSS、USBPD（真实 UCPD1@0x4000_A000）、TIM15-17；另 IOPORT GPIO、DAC |
| `stm32l476rgt6` | M4F / 80 MHz | 1MB / 96KB + 32KB SRAM2 | LSE、CSS、RNG、CAN、TIM15-17；另 AHB2 GPIO@0x4800_0000、LPUART1、QSPI、SRAM2@0x1000_0000 |
| `stm32h743vit6` | M7F / 480 MHz | 2MB / 128KB DTCM + 512KB AXI + 64KB ITCM | LSE、CSS、ETH、DCMI、CAN、RNG、OTG_HS、TIM15-17；另单精度 FPU（FPv4-SP 兼容，**不含 FPv5-DP**）、FDCAN、QSPI、SDMMC1、AHB4 GPIO、AXI/IITCM |
| `stm32wb55rgv6` | M4F / 64 MHz | 1MB / 192KB | LSE、CSS、RNG、TIM15-17；另 IPCC/HSEM 🟠、USB_FS、LPUART1、AHB2 GPIO |

### 3.2 项目扩展（🟠 不要当成真实硅片）

| 扩展 | 挂载范围 | 说明 |
|---|---|---|
| SPI4 / SPI5 | 全部 F4 | 地址 `0x4001_4C00/5000`，复用 SPI3 的 IRQ 51，不接 DMA 请求 |
| I2C4 / I2C5 | 全部 F4 | 地址 `0x4001_5400/5800`，复用 I2C3 的 IRQ 72 |
| USB-PD | 全部 F4 | 地址 `0x5005_0400`（F469 基址），虚拟 IRQ 82，IMR 默认 0（保持旧轮询兼容） |
| P2P DMA（`p2pmd`） | 仅 F407 | 虚拟偏移 `0x4002_60D0..0x4002_60EF`（RM0090 无此寄存器）；支持最长 8 流 DAG 级联与防环；开启 `dma_cycle_accurate` 时链式握手延迟 2 拍 |
| CSS 位（CSSD/CSSM/NSSI） | F1/F4 | 虚拟位布局：CR bit20/21-22/23；`simulate_hse_loss()` 为唯一触发路径 |
| TIM15/16/17 虚拟 IRQ | F4 | 使用 IRQ 76/74/75（项目虚拟映射空闲槽） |
| WB55 IPCC/HSEM 的“虚拟 CPU2” | WB55 | IPCC 对 CPU2 的应答由桩数据生成，不模拟真实 Cortex-M0+ 协处理器 |

### 3.3 近似与未建模（🟡 / ⬜）

| 项 | 标注 | 说明 |
|---|---|---|
| 外设时钟门控（RCC AHBxENR/APBxENR） | 🟡 近似 | 读回正确、时钟树按约定重算；但**写 0 关断外设后，外设寄存器仍可访问**（真实芯片会读 0） |
| RCC 就绪位（HSIRDY/HSERDY/PLLRDY/LSERDY 等） | 🟡 近似 | 写使能后自动置位，不模拟真实起振/锁定延时 |
| Flash 编程（FLASH_CR/KEYR）与选项字节 | 🟡 近似 | 解锁/置 EOP/清标志等状态机可走，但不真正改写 Flash |
| ADC 模拟输入 / DAC 回环 | 🟡 近似 | 只提供数字钩子与电位器映射，不模拟采样网络噪声与建立时间 |
| 定时器死区、刹车、触发从模式 | 🟡 近似 | TIM15-17 的 BDTR/MOE/RCR/TRGO 已实现主路径；边沿组合未全覆盖 |
| DMA FIFO/突发 | 🟡 近似 | 请求路由与 TC/HT/CIRC 正确；即时模式不加延迟；开启 `dma_cycle_accurate` 后单元素按 `DMA_ELEM_CYCLES`（2 拍）、P2P 握手按 `DMA_P2P_HANDOFF_CYCLES`（2 拍）推进，FIFO 阈值/突发仍不加延迟 |
| 睡眠/停止/待机模式与 RTC 走时 | 🟡 近似 | 唤醒源映射正确，功耗电流不计入 |
| MPU | 🟡 近似 | 区域检查做基本拦截，未实现全部属性组合与缓存属性 |
| 级联 CAN 滤镜、ETH PTP 亚微秒 | 🟡 近似 | 测试覆盖主机路径，未见微秒级时序断言 |
| LQFP 封装绑定到引脚的模拟外设（如内部参考电压） | ⬜ 未建模 | 按参考手册可直接读的寄存器已建，未建的读 0 |

> 原则：若你只关心 **内核指令行为与中断/NVIC 语义**，Pulse 由 QEMU 差分验证，可用于比对；
> 若你关心 **外设逐周期时序**（尤其是 DMA/定时器/通信控制器），请把 `🟡/🟠` 项当作近似，
> 并在真实芯片上复核。

## 4. ESP32-C3（`crates/pulse-riscv`，`esp32-c3`）

| 项 | 标注 | 说明 |
|---|---|---|
| RV32IMC 指令集与机器态 CSR | 🟡 近似（无外部差分） | 自写测试覆盖 ALU/M/C/CSR/WFI；尚未接入 RISC-V 外部 oracle |
| GPIO / IO_MUX / GPIO Matrix | ✅ 真实 | 按 TRM 端口映射 |
| UART0 / USB-Serial-JTAG 控制台 | ✅ 真实 | 输出与注入可用 |
| UART1 / GPSPI2 / I2C0 / LEDC / ADC / GDMA / RMT | 🟡 近似 | 最小 HAL 子集，覆盖常见显示/传感器驱动；未覆盖全部寄存器与时钟域 |
| SYSTIMER / TIMG0（含看门狗解锁） | 🟡 近似 | 计数与中断路径可用 |
| Wi-Fi / BLE / 双核 | ⬜ 未建模 | 桌面端通过 QEMU 托管经典 ESP32/ESP32-S3 支持 Wi-Fi |
| 以太网 / USB-OTG 设备 | ⬜ 未建模 | 内置外设仅上述最小 HAL 子集 |

## 5. 经典 ESP32 / ESP32-S3（`pulse-qemu-bridge`，桌面端）

| 项 | 标注 | 说明 |
|---|---|---|
| CPU / 大部外设 | ✅ 真实（QEMU） | 由 Espressif 维护的 QEMU Xtensa 执行，行为与 QEMU 虚拟平台一致 |
| Wi-Fi / SLiRP NAT | 🟡 近似 | 经 `pulse_wifi_shim` 垫片模拟，不是真实 802.11 物理层 |
| GDB / QMP / UART | ✅ 真实 | 标准协议桥接 |
| 软件模拟机房（仅桌面） | ✅ 真实 | 无法在 Web WASM 运行（`RuntimeEngine::Qemu`） |

## 6. 验证手段对应表

| 手段 | 覆盖范围 | 参考来源 |
|---|---|---|
| `pulse-cli diff`（SDCC + s51/ucsim_51） | 8051 全指令 | 外部参考 |
| `pulse-cli diff-qemu` | Cortex-M3/M4F 寄存器与标志位 | 外部参考（QEMU GDB stub） |
| `crates/pulse-arm-cm/tests/firmware_e2e.rs` | 11 份裸机 C/厂商 HAL 固件（F0/F1/F4/C0/G0/L4/H7/WB + CubeMX HAL） | 自写断言 |
| `crates/pulse-sim/tests/*.rs` | 8051 指令/定时器/UART/外设总线/寄存器 | 自写断言 |
| `crates/pulse-arm-cm/src/periph_tests.rs` | STM32 外设寄存器/中断/DMA/ETH 等 | 自写断言 |
| `crates/pulse-arm-cm/tests/svd_address_consistency.rs` | 前端 SVD/积木 codegen 地址 ⊆ 内核路由 | 跨语言守卫 |
| `crates/pulse-core/tests/untrusted_parser_robustness.rs` | 5 个不可信输入解析器不崩溃 | 变异模糊测试 |

## 7. 维护约定

- 新增 `🟠 项目扩展` 时，必须同时在本文件列一行，并在对应 Rust 注释里写明“非真实硅片”。
- 新增型号时，补充 3.1 表一行（caps 开启项）并标注未建模外设。
- 把某 `🟡` 项升级为 `✅` 时，需要外部参考差分或来自真实芯片的参考手册逐位对照测试支撑，
  不能只凭自写单元测试。
