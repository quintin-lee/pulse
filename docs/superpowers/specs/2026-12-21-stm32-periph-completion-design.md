# STM32 外设补全设计（现有 6 芯片内）

- 日期：2026-12-21
- 状态：已批准（brainstorming 流程）
- 前置审查：见对话内 STM32 外设支持审查报告（差距 ①-⑥）

## 1. 背景与目标

`crates/pulse-arm-cm` 支持 STM32 F0/F1/F4 三族 6 个 profile（stm32f030 / stm32f103c8t6 / stm32f103zet6 / stm32f401ccu6 / stm32f411ceu6 / stm32f407zet6）。审查发现：

- F4 族内无型号区分：F401/F411 会错误响应真实芯片上不存在的 ETH/DCMI/CAN/RNG/USB-OTG-HS/FSMC 寄存器地址；
- F4 缺 TIM15/16/17（真实 F401/F411/F407 均有）；
- RCC 缺 LSE/CSS 时钟源；
- ETH 虚拟 PHY 仅返回 BMSR=0x782D；
- 无 P2P DMA（F407）；
- 未建模 USB-PD / SPI4/5 / I2C4+（真实 6 芯片不存在，用户明确选择按"仿真超集"提供）；
- `lib.rs` 仅 re-export 6 个 profile 中的 3 个常量。

**目标**：在现有 6 芯片范围内补全上述全部 7 项，保持存量 70 个单元测试全绿，并同步文档。

## 2. 范围决定（与用户确认）

| 决定 | 结论 |
|---|---|
| 范围 | 仅现有 6 芯片（不新增 L4/H7/R/G0 族） |
| 实现方式 | 方案 A：profile 级 caps 能力掩码（不动 `Stm32Variant` 族级枚举） |
| 虚拟扩展挂载 | SPI4/5、I2C4/5、USB-PD 挂全部 F4 profile（F4 仿真超集策略），文档声明其为跨型号仿真超集、非真实硅片外设 |
| P2P DMA | 仅 F407（真实 P2P 属 HSD 密度 F4 系列） |
| LSE/CSS | 仅 F1/F4（F030 排除，YAGNI） |

## 3. 总体架构：caps 能力掩码

### 3.1 位定义（`periph/caps.rs` 新模块，`u64` 常量）

| 位 | 常量 | 说明 |
|---|---|---|
| 0 | `CAP_ETH` | ETH MAC（F4） |
| 1 | `CAP_DCMI` | DCMI（F4） |
| 2 | `CAP_CAN` | CAN1/CAN2（F4；F1 由 variant 分支天然门控，不需此位） |
| 3 | `CAP_RNG` | 随机数发生器（F4） |
| 4 | `CAP_OTG_HS` | USB OTG HS（F4；OTG FS 保留全部 F4） |
| 5 | `CAP_FSMC` | FSMC 寄存器/外部存储（F4；F1 沿用现有 `has_fsmc` 布尔） |
| 6 | `CAP_P2P` | DMA1 P2P 链式（F407） |
| 7 | `CAP_TIM15_17` | TIM15/16/17（全部 F4；F1 分支 `Bkp @ 0x4000_6C00` 与 F4 的 TIM15 槽地址相同，但分属不同 variant 分支，无冲突） |
| 8 | `CAP_SPI4` | 虚拟 SPI4（全部 F4，超集） |
| 9 | `CAP_SPI5` | 虚拟 SPI5（全部 F4，超集） |
| 10 | `CAP_I2C4` | 虚拟 I2C4（全部 F4，超集） |
| 11 | `CAP_I2C5` | 虚拟 I2C5（全部 F4，超集） |
| 12 | `CAP_USBPD` | 虚拟 USB-PD 控制器（全部 F4，超集） |
| 13 | `CAP_LSE` | LSE 时钟源（F1/F4） |
| 14 | `CAP_CSS` | 时钟安全系统（F1/F4） |

`CCM` 不加位：已由 `ccm_size`（F4 且 `xram_size>0`）在内存侧门控，F401/F411 天然为 0。

### 3.2 每 profile 配置（`profiles.rs`）

| 位 | F401 | F411 | F407 | F103C8T6 | F103ZET6 | F030 |
|---|---|---|---|---|---|---|
| ETH/DCMI/RNG/OTG_HS/FSMC/P2P | – | – | ✓ | – | – | – |
| CAN | – | – | ✓ | –(F1 variant 门控) | – | – |
| TIM15_17 | ✓ | ✓ | ✓ | – | – | – |
| SPI4/5, I2C4/5, USBPD（超集） | ✓ | ✓ | ✓ | – | – | – |
| LSE, CSS | ✓ | ✓ | ✓ | ✓ | ✓ | – |

### 3.3 数据流

1. `pulse-core/src/arch.rs`：`ArmCmFeatures` 增加 `pub caps: u64`（`ArchFeatures::ArmCm(f) => f.caps`）。JSON dump（arch.rs L444）增加 `"caps":{}` 字段；若 `apps/web` 存在解析该 dump 的严格 TS 类型，同步补充（实现时 grep `hasCcmRam` 确认）。
2. `profiles.rs`：6 个 profile 的 `features` 填入对应 caps 值（F030 = 0）。
3. `ArmCmMcu::with_profile`（cpu.rs L54）：提取 `caps`，经 `Stm32Peripherals::new_with_config(..., caps)` 传入。
4. `Stm32Peripherals` 增 `caps: u64` 字段；`decode_addr`（mod.rs L652，静态 fn）签名增 `caps: u64` 参数，F4 分支中门控条目：
   - `Eth`（0x4002_8000..=93FF）→ `CAP_ETH`
   - `Can(0)/(1)`（0x4000_6400/6800）→ `CAP_CAN`
   - `Dcmi`（0x5005_0000..=03FF）→ `CAP_DCMI`
   - `Rng`（0x5006_0800）→ `CAP_RNG`
   - `UsbOtg(1)/HS`（0x4004_0000..=0x4007_FFFF）→ `CAP_OTG_HS`（`UsbOtg(0)/FS` 0x5000_0000 不设限）
   - `Fsmc` 寄存器（0xA000_0000..=01FF）→ `CAP_FSMC`（同时修复 F4 分支当前缺 `has_fsmc` 守卫的问题；`bus_read32` 侧 FSMC 内存区已有 `has_fsmc` 守卫，保持一致）
   - `Tim15/16/17` → `CAP_TIM15_17`；`Spi(4)/(5)` → `CAP_SPI4/5`；`I2c(3)/(4)` → `CAP_I2C4/5`；`UsbPd` → `CAP_USBPD`；`Dma1F4` 的 P2P 寄存器偏移 → `CAP_P2P`
5. 门控关闭时：`decode_addr` 返回 `None` → 读返回 0、写丢弃（与现有 unmapped 行为一致）。
6. 片内联动同步按 caps 门控：CAN1↔CAN2 交叉投递（`CAP_CAN`）、`route_timer_events`（TIM15-17 无 TRGO，不加路由，无需改动）、`forward_spi_to_tft`（不受影响，TFT 走 SPI1-3）。

## 4. 各工作项设计

### 4.1 F4 型号级门控

即 §3.3 第 4 条。F401/F411 上 `ETH/DCMI/CAN/RNG/OTG_HS/FSMC` 地址变为 unmapped。`stm32f401_and_f411_black_pill_profiles_and_idcodes` 测试的 CCM/FSMC 内存侧断言不受影响。

### 4.2 TIM15/16/17（F4）

- 结构：`Stm32Peripherals` 新增 `tim15/tim16/tim17: BasicTimer`，分别 `BasicTimer::new(15, 76, false)` / `new(16, 74, false)` / `new(17, 75, false)`（IRQ76/74/75——项目虚拟映射空闲槽；原 29/30/31 与 TIM3/TIM4/I2C1_EV 冲突，73 与 I2C3_ER 冲突且虚拟 I2C4/5 复用该错误向量，均计划期/评审期修正，16-bit，非高级）。CC1 捕获/比较复用现有 CCR 机制；无 TRGO 输出、无 DMA 请求、无从模式 → `route_timer_events`/`pending_trgo` 不动。
- `PeriphTarget` 新增 `Tim15/Tim16/Tim17`。
- 地址（F4 虚拟映射中的空闲槽，已核验无冲突）：`TIM15 @ 0x4000_6C00`、`TIM16 @ 0x4000_6D00`、`TIM17 @ 0x4000_6E00`（位于 `Can(1)` 0x4000_6800 与 `Dac` 0x4000_7400 之间的空档）。

### 4.3 RCC LSE / CSS（F1/F4）

**LSE**（`CAP_LSE`）：
- 位布局（`periph/rcc.rs` `BDCR`）：`LSEON bit8`、`LSERDY bit4`、`LSEDRIVE[11:10]`、`LSECS[13:12]`（F1/F4 一致布局）。
- 行为：写 `BDCR.LSEON=1` → 自动置位 `LSERDY`（沿用 RCC「自动置位就绪标志避免 HAL 死等」设计原则）；`LSEDRIVE/LSECS` 位保存；`RTCSEL` 位接受并保存，但不改变 `ClockTree`（无 rtc_hz 字段，YAGNI）。

**CSS**（`CAP_CSS`）：
- 位布局：项目 `rcc.rs` 的 `cr` 初值（F1/F4 = 0x83，HSION/HSIRDY）是项目虚拟位映射，与芯片 RM 不完全一致。CSS 位（`CSSM[1:0]`、`CSSD`，F1 另含 `NSSI`）沿用该虚拟约定、紧邻现有 HSE 位放置；spec 锁定语义不锁定具体 bit 号——实现前先读 `rcc.rs` 的 cr 位定义与 `write32` 自动置位掩码，按同一虚拟约定新增 CSS 位。
- 新增测试钩子 `ArmCmMcu::simulate_hse_loss()`（cpu.rs，pub）：
  1. 清 `HSEON/HSERDY/HSEBYP`；
  2. 若写前 `CSSM != 0` → 置 `CSSD`（F1 同置 `NSSI`）；
  3. `CFGR.SWS` 回退 HSI，`update_timer_clock_divs` 重推时钟树（F4 回退到 HSI 16 MHz 树）；
  4. NVIC pending：F401/F411 → IRQ2（CSSI 向量）；F407 无 CSSI 向量（slot2=TSC）→ 仅锁存；F1 无 CSSI → 仅锁存。
- CSS 事件本身不产生（仿真中 HSE 永远锁定），`simulate_hse_loss()` 是唯一的触发路径（测试与调试 UI 可调用）。

### 4.4 ETH 虚拟 PHY 寄存器补全（F4，经 `CAP_ETH` 门控）

`periph/eth.rs` 的 `default_phy()`（现仅 `phy_regs[1]=0x782D` BMSR）扩展为完整 MII 寄存器组（`phy_regs: [u16; 32]` 已存在）：

| 寄存器 | 名称（ST HAL 约定） | 初值 | 说明 |
|---|---|---|---|
| 0 | PHY_BSCR（PHY Control） | `0x3140` | 全双工+自协商+100M（ST 例程约定值） |
| 1 | PHY_BMR（BMSR） | `0x782D`（不变） | 链路 up、100FD 能力 |
| 2 | PHYID1 | `0x88E1` | Marvell 88E1112 |
| 3 | PHYID2 | `0x5112` | HAL `ReadPHYID` 读 reg2/3，可用 |
| 4 | ANAR | `0x01E1` | 100FD/100HD/10FD/10HD + 自协商选择 |
| 5 | ANLPAR | `0x0330` | 虚拟远端能力（同型 88E1112） |
| 6 | ANER | `0x0001` | 自协商完成 |
| 7 | MISC | `0x0000` | 保留 0 |
| 8..31 | — | `0x0000` | 保留 0 |

MDIO 读写路径（`MACMIIR/DR` → `phy_regs[reg]`）不变。

### 4.5 P2P DMA（F407，`CAP_P2P`）

- `periph/dma.rs` `Dma2`（F4 的 DMA1 即 `dma1_f4`）增加 `p2pmd: [u32; 8]` 字段；`read32/write32` 增加偏移 `0xD0..=0xEF`（虚拟扩展：RM0090 无 P2PMD 寄存器，且 0x74..0x7B 与项目流布局 stream4 NDTR/PAR 冲突）映射。仅在 `CAP_P2P` 时解码（`Dma1F4` 解码臂以 or-pattern 排除 P2P 窗口，无 cap 时整窗 unmapped：读 0、写丢弃）。
- 值布局（简化模型，文档声明）：`p2pmd[i]` 的 `bits[3:0]` = 目标流号（0-15）、`bit4` = EN。语义：流 i 到达 TC 时，若 `p2pmd[i]` 的 EN=1 且目标流 t = `p2pmd[i] & 0x0F` ≠ i，则自动启动流 t（要求 t 已配置），且**不产生流 t 的 HT/TC 中断挂起**（P2P 的核心语义）。钩子：`execute_dma_stream`（cpu.rs L1267）TC 分支查链接表。单跳限制：目标流自身链接不再级联（`p2p_quiet` 兼作守卫），防无限递归。
- 简化声明：真实 F4 P2P 有特定流/通道组合限制（stream0 ch0 → stream1 ch5/6/7 等），本模型不限制组合，文档标注。

### 4.6 虚拟超集：SPI4/5、I2C4/5、USB-PD（全部 F4）

**SPI4/5**（`CAP_SPI4/5`）：
- 新增字段 `spi4/spi5: Spi`（复用现有 `Spi` 结构，无 I2S 扩展）；`spi_ref/spi_mut` 索引 helper 显式枚举为 `0 => spi1, 1 => spi2, 2 => spi3, 3 => spi4, 4 => spi5, _ => panic`（解码 arm 用 `Spi(3)/Spi(4)` 表示 SPI4/SPI5；避免现有 `_ => spi3` 静默落错实例）。
- 地址：`SPI4 @ 0x4001_4C00`、`SPI5 @ 0x4001_5000`（F4 虚拟映射空闲槽，位于 TimExt(2) 0x4001_4800 与 Gpio 0x4002_0000 之间）。
- 不接 DMA 请求（YAGNI），不接 `pending_dma_requests`。

**I2C4/5**（`CAP_I2C4/5`）：
- 新增字段 `i2c4/i2c5: I2c1`（复用现有 I2C 结构）；`i2c_ref/i2c_mut` 显式枚举为 `0 => i2c1, 1 => i2c2, 2 => i2c3, 3 => i2c4, 4 => i2c5, _ => panic`（现 F4 解码 `I2c(2)` @ 0x4000_5C00 即 i2c3 实例；新 `I2c(3)/I2c(4)` 表示 I2C4/I2C5）。
- 地址：`I2C4 @ 0x4001_5400`、`I2C5 @ 0x4001_5800`。

**USB-PD**（`CAP_USBPD`，新模块 `periph/usbpd.rs`）：
- 结构 `UsbPd`：F469 风格 FUSB302 控制器寄存器子集：`creg`（CRST/CSTAT/SOP）、`capr`（PD3.0 能力，初值含 PD3.0 位）、`sts`、`pwrst/pwrstat`（VBUS 状态）、`pdcntl/pdcstat`（PD0/PD1/PD2 状态机）、`edc`（浪涌电流限值，写→读回）、`recv`（消息 FIFO 状态）。
- 行为：`PDCNTL.PD_START` → `PDCSTAT.PD0_READY`；`PDCNTL.PD_OFF` → 回到 PD_OFF；`Vbus` 状态由测试钩子 `UsbPd::set_vbus(&mut self, vbus: u32)` 驱动（虚拟，供测试与调试 UI 注入）。
- 地址：`0x5005_0400`（F469 真实 USBPD 基址；本映射中 DCMI 占 0x5005_0000..=03FF，故 0x5005_0400 起空闲）。
- 无 NVIC 中断（超集外设，真实 6 芯片无此向量）：仅状态位轮询。
- 文档声明：USB-PD 为跨型号仿真超集，非真实 F401/F411/F407 硅片外设。

### 4.7 lib.rs re-export

`lib.rs` 增加：

```rust
pub use profiles::{PROFILE_STM32F401CCU6, PROFILE_STM32F411CEU6, PROFILE_STM32F103ZET6};
```

（现有 3 个保持；6 个全部可见。）

## 5. 对现有行为的影响

- 存量 70 个单元测试（`periph_tests.rs` + `tests.rs`，`./scripts/test.sh -p pulse-arm-cm --lib` → 70 passed）必须保持全绿。
- F401/F411 上 ETH/DCMI/CAN/RNG/OTG-HS/FSMC 从"可访问"变为"unmapped"——检查存量测试是否有 F401/F411 上写这些地址的用例（`stm32f401_and_f411_black_pill_profiles_and_idcodes` 只断言 CCM/FSMC 内存侧与 IDCODE，预期不受影响；实现时跑测试确认）。
- `decode_addr` 签名变化波及 `read32/write32/peek32` 三处调用（mod.rs L899/L970/L1044）。
- `new_with_config` 签名变化波及 `cpu.rs with_profile` 与测试构造点。

## 6. 测试计划（新增，总线级，`periph_tests.rs`）

| # | 测试名（建议） | 断言 |
|---|---|---|
| 1 | `f4_model_gating_unmapped_peripherals` | F401/F411：ETH/DCMI/CAN/RNG/OTG-HS/FSMC 地址读 0 写丢弃；F407 同址活跃（如 CAN1 回环仍工作、ETH 寄存器可读回） |
| 2 | `f4_tim15_16_17_up_cc_irqs` | F407：TIM15 寄存器写读回（ARR/CCMR1/CCR1）+ UP → IRQ76 pending（DIER.UIE 使能）；TIM16/TIM17 UP → IRQ74/75；F401 上同址可用（CAP 全 F4） |
| 3 | `rcc_lse_and_css_fallback` | F401：`BDCR.LSEON=1 → LSERDY=1`；`LSEDRIVE/LSECS` 保存；`CSSM=3` 后 `simulate_hse_loss()` → `CSSD=1`、`HSERDY=0`、`SWS=HSI`、IRQ2 pending；F407 同样 HSE 丢失但**无** IRQ2 pending、`CSSD=1`；F1 同样 `CSSD/NSSI` 锁存、无 pending |
| 4 | `eth_phy_full_registers` | MDIO 读回 reg2/3（PHYID1/2）= 0x88E1/0x5112、reg0 = 0x3140、reg4/5（ANAR/ANLPAR）= 0x01E1/0x0330、reg6 = 0x0001、reg1（BMSR）仍 0x782D |
| 5 | `dma1_p2p_stream_chaining` | F407：P2PMD 链接流 0→流 1，流 0 TC 后流 1 自动启动并完成搬运，流 1 无 HT/TC 中断挂起；F401 上 P2P 偏移 unmapped（读 0） |
| 6 | `f4_virtual_superset_spi45_i2c45_usbpd` | 三个 F4 profile：SPI4/5、I2C4/5 寄存器写读回；I2C4 发起 TX/RX 基本收发；USBPD `PD_START→PD0_READY`、`PDCNTL.PD_OFF` 回退、`EDC` 写读回、`set_vbus` 反映到 `PWRSTAT` |

回归：`./scripts/test.sh -p pulse-arm-cm --lib`（70+6）、`./scripts/verify.sh`（fmt+clippy+对应 crate）、如 JSON dump 变更涉 web 则 `pnpm test:web`。

## 7. 文档同步（AGENTS.md 约定）

- `docs/multi-arch-design.md` STM32 章节：补 caps 机制、虚拟超集策略声明（SPI4/5、I2C4/5、USB-PD 为跨型号仿真超集，非真实硅片外设）、TIM15/16/17、LSE/CSS、P2P DMA（含简化声明）、PHY 寄存器表。
- `profiles.rs` 4 个 F4 + 2 个 F1 profile 的 `description` 字符串补充新增外设（TIM15-17、SPI4/5、I2C4/5、USBPD 标注超集）。
- `docs/plugins.md` 不涉及（本次无 C-ABI 插件变化）。

## 8. 明确不做（YAGNI）

- 新增 L4/H7/R/G0 芯片族；
- F030 的 LSE/CSS（真实 F0 有 LSE，但本次范围限定 F1/F4）；
- 型号级 ADC 数量门控（F401 真实 2 片 ADC，保持 3 实例现状）；
- 虚拟 SPI4/5/I2C4/5 的 DMA 请求接入；
- I2C6+、P2P 特定流/通道组合限制、USB-PD 中断向量；
- `ClockTree` 增加 rtc_hz 字段。

## 9. 风险

| 风险 | 缓解 |
|---|---|
| `decode_addr` 签名变更遗漏调用点 | 编译器强制（静态 fn 三处调用），`cargo check` 兜底 |
| F401/F411 存量固件/示例依赖 unmapped 地址 | `examples/firmware` 中 STM32 .bin 只跑 F103/F407/F030 profile（见 machine.rs 测试），F401/411 无示例固件依赖这些地址 |
| CSS F4 位布局与现有 `rcc.rs` write32 自动置位逻辑冲突 | 实现时先读 `rcc.rs` CR 现有位操作，CSS 位与 HSE 位相邻，注意 `write32` 掩码范围 |
| `ArmCmFeatures` 加字段破坏 `PartialEq` 派生比较的既有测试 | 全 6 profile 显式赋值，其他架构变体不含该字段；跑 pulse-core 测试确认 |

## 10. 后续演进与收敛记录（2026-12-22）

- **新 5 系列扩展与门控**：新增 `C031`/`G071`/`L476`/`H743`/`WB55`（共 11 款 STM32），修正 `L4`/`H7`/`WB` `MPU`/`DWT`/`ITM`/`CoreDebug` 映射、`WB55` `USB_FS`/TIM16-17 与 `ADC.CHSELR` `uses_v2_comm()`。
- **F0 VTOR RAZ/WI**：`F0` 严格遵循 Cortex-M0 无 VTOR 规范（读 0、写忽略，向量固定 `flash_base`）；`C0`/`G0` 保持可写 `VTOR`。
- **ARMv6-M 白名单与异常升级**：`F0`/`C0`/`G0` 强制 32 位白名单与 `CBZ`/`IT`/`UDF` 非法指令升级；补齐 `SVC` 屏蔽/优先级升级、嵌套异常活动状态（`IABR`/`SHCSR`/`RETTOBASE`）、`SCB.CCR` 写透传与 `UsageFault` 分发/升级。
- **H7 FPU 与 `caps` 收敛**：`STM32H743VIT6` 定位为单精度 FPU（FPv4-SP 兼容，不含 FPv5-DP 双精度，`MVFR2=0`），移除未映射的 `CAP_FSMC`，并补全 11 款 STM32 `caps`/FPU/MMIO 一致性测试。
- **测试补齐**：扩充至 10 份裸机 C E2E 固件（含 C0/G0/L4/H7/WB）、5 新系列组合外设测试、CLI `run`/`disasm`/`mcus` 回归与 Web E2E 切换测试。
