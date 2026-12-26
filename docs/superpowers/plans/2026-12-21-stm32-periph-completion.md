# STM32 外设补全实施计划（现有 6 芯片内）

> **状态归档（2026-12-26）**：本计划 Task 1–8 已全部落地（`periph/caps.rs`、F4 型号级 `caps` 门控、TIM15/16/17、RCC LSE/CSS、`simulate_hse_loss()`、ETH 虚拟 PHY、P2P DMA、SPI4/5·I2C4/5·USB-PD 虚拟超集、`lib.rs` re-export 与 `docs/multi-arch-design.md` 同步），下方步骤清单已统一勾选为已完成。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 在现有 6 个 STM32 profile（F030/F103C8T6/F103ZET6/F401/F411/F407）范围内补全 7 项外设差距：F4 型号级门控、TIM15/16/17、RCC LSE/CSS、ETH 虚拟 PHY 补全、P2P DMA、虚拟超集（SPI4/5、I2C4/5、USB-PD）、lib.rs re-export 补齐，存量 70 测试保持全绿。

**Architecture:** profile 级 `caps: u64` 能力掩码（15 位，`periph/caps.rs` 常量）→ `ArmCmFeatures.caps`（pulse-core）→ `Stm32Peripherals.caps` → `decode_addr` F4 分支按位门控（关闭 → unmapped，读 0 写丢弃）。片内联动（CAN 交叉投递）同步按 caps 门控。

**Tech Stack:** Rust（pulse-arm-cm / pulse-core），Vitest（apps/web TS 类型同步），仓库脚本 `./scripts/test.sh` / `./scripts/verify.sh` / `pnpm test:web`。

**Spec:** `docs/superpowers/specs/2026-12-21-stm32-periph-completion-design.md`（已批准，commit 64cbca1）。

## 计划期修正（相对 spec，实现时同步回 spec）

1. **P2PMD 偏移修正**：spec §4.5 原定 `DMA1 base+0x74..0x7B`，但项目 `Dma2` 流布局为 `0x10 + st*0x18`（stream4 NDTR@0x74、PAR@0x78），0x74..0x7B 与 stream4 寄存器冲突；且 RM0090 实际无 P2PMD 寄存器（P2P 为内部功能）。**改为虚拟偏移 `0xD0..0xEF`**（8 个 u32，位于 8 个流寄存器区 0x10..0xC7 之后、0x4002_60FF 窗口内），文档声明为虚拟扩展。
2. **CSS 虚拟位锁定**（spec §4.3 锁语义不锁位号 → 本计划锁定）：项目 `rcc.rs` CR 虚拟布局中 HSI=bit0/1、HSE=bit16/17（HSEBYP=bit18）、PLL=bit24/25、PLLI2S=bit26/27（F4）。CSS 位放在空闲区：**CSSD=bit20、CSSM=bits[22:21]、NSSI=bit23（仅 F1 语义）**。均不在 `write_cr` 的 rdy_mask（F4 `0x0A02_0002`、F1 `0x0202_0002`）内，写透传无冲突。
3. **CSSI IRQ 机制**（spec 未指定）：`Stm32Peripherals` 增 `pub cssi_irq: Option<u8>` 字段，`with_profile` 中按 `profile.id` 设置：F401/F411 → `Some(2)`，其余（F407/F1/F0）→ `None`。`simulate_hse_loss()` 据此决定 NVIC pending。
4. **虚拟超集 IRQ 复用**：SPI4/SPI5 复用 SPI3 的 IRQ 51，I2C4/I2C5 复用 I2C3 的 IRQ 72（真实 6 芯片无这些向量；避免新占向量号）。文档声明。
5. **P2P 单跳限制**：目标流自身链接不再级联（`p2p_quiet` 兼作单跳守卫），防无限递归。文档声明。
6. **TIM15/16/17 IRQ 修正**：spec §4.2 原定 IRQ29/30/31，但项目虚拟向量映射中 **29=TIM3 UP、30=TIM4 UP、31=I2C1_EV 已占用**（`new_with_config` L200-207/L246-248）。改用项目虚拟映射空闲槽 **TIM15=IRQ73、TIM16=IRQ74、TIM17=IRQ75**（F4 三 profile irq_count≥82，NVIC 支持 0..95；73-76 经核验未占用）。Task 3 同步回写 spec §4.2。

## 文件结构

| 文件 | 操作 | 职责 |
|---|---|---|
| `crates/pulse-arm-cm/src/periph/caps.rs` | 新建 | CAP_* 位常量（15 位） |
| `crates/pulse-arm-cm/src/periph/usbpd.rs` | 新建 | 虚拟 USB-PD 控制器 |
| `crates/pulse-core/src/arch.rs` | 修改 | `ArmCmFeatures.caps` 字段 + JSON dump |
| `crates/pulse-arm-cm/src/profiles.rs` | 修改 | 6 个 profile 填 caps + description 更新 |
| `crates/pulse-arm-cm/src/periph/mod.rs` | 修改 | caps 字段、decode_addr 门控、新外设字段/路由、helper 显式化 |
| `crates/pulse-arm-cm/src/periph/rcc.rs` | 修改 | caps 字段、LSE 自动置位、CSS 位常量 |
| `crates/pulse-arm-cm/src/periph/dma.rs` | 修改 | Dma2 p2pmd/p2p_quiet/p2p_link |
| `crates/pulse-arm-cm/src/periph/eth.rs` | 修改 | default_phy() 完整 MII 寄存器 |
| `crates/pulse-arm-cm/src/cpu.rs` | 修改 | with_profile 传 caps/cssi_irq、simulate_hse_loss、P2P 钩子 |
| `crates/pulse-arm-cm/src/lib.rs` | 修改 | re-export 补齐 6 个 profile 常量 |
| `crates/pulse-arm-cm/src/periph_tests.rs` | 修改 | 新增 6 个总线级测试 |
| `apps/web/src/backend/mcu.ts` | 修改 | ArmCmFeatures TS 接口加 `caps: number` |
| `apps/web/src/backend/svdCatalog.test.ts` | 修改 | mock features 加 `caps: 0` |
| `docs/multi-arch-design.md` | 修改 | caps 机制/超集声明/TIM15-17/LSE/CSS/P2P/PHY 表 |
| `docs/superpowers/specs/2026-12-21-stm32-periph-completion-design.md` | 修改 | P2P 偏移修正回写 |

**提交规范**：仓库历史为纯英文 Conventional Commits（无 gitmoji emoji），遵循 AGENTS.md。每任务一提交。

**验证命令约定**：
- Rust 单 crate 测试：`./scripts/test.sh -p pulse-arm-cm --lib`
- 全量回归：`./scripts/verify.sh`；pulse-core：`cargo test -p pulse-core`
- Web：`pnpm test:web`

---

### Task 1: caps 基础设施（常量模块 + ArmCmFeatures 字段 + profile 填值 + JSON/TS 同步）

**Files:**
- Create: `crates/pulse-arm-cm/src/periph/caps.rs`
- Modify: `crates/pulse-core/src/arch.rs:131-136`（struct）、`:441-447`（JSON dump）
- Modify: `crates/pulse-arm-cm/src/profiles.rs`（6 处 features + 顶部 use）
- Modify: `crates/pulse-arm-cm/src/periph/mod.rs:1-45`（mod 声明 + re-export）
- Modify: `apps/web/src/backend/mcu.ts:20-26`
- Modify: `apps/web/src/backend/svdCatalog.test.ts:33`
- Test: `crates/pulse-arm-cm/src/periph_tests.rs`（文件尾追加）

- [x] **Step 1: 写失败测试**（`periph_tests.rs` 文件尾追加）

```rust
#[test]
fn caps_mask_per_profile() {
    use crate::periph::caps::*;
    assert_eq!(
        PROFILE_STM32F407ZET6.features,
        ArchFeatures::ArmCm(ArmCmFeatures {
            has_fpu: true,
            has_dma: true,
            has_ccm_ram: true,
            has_iwdg: true,
            caps: CAP_ETH
                | CAP_DCMI
                | CAP_CAN
                | CAP_RNG
                | CAP_OTG_HS
                | CAP_FSMC
                | CAP_P2P
                | CAP_TIM15_17
                | CAP_SPI4
                | CAP_SPI5
                | CAP_I2C4
                | CAP_I2C5
                | CAP_USBPD
                | CAP_LSE
                | CAP_CSS,
        })
    );
    let f401 = crate::profiles::PROFILE_STM32F401CCU6;
    let f411 = crate::profiles::PROFILE_STM32F411CEU6;
    let superset = CAP_TIM15_17 | CAP_SPI4 | CAP_SPI5 | CAP_I2C4 | CAP_I2C5 | CAP_USBPD | CAP_LSE | CAP_CSS;
    for p in [f401, f411] {
        match p.features {
            ArchFeatures::ArmCm(f) => assert_eq!(f.caps, superset),
            _ => panic!("expected arm-cm"),
        }
    }
    match PROFILE_STM32F103C8T6.features {
        ArchFeatures::ArmCm(f) => assert_eq!(f.caps, CAP_LSE | CAP_CSS),
        _ => panic!("expected arm-cm"),
    }
    match PROFILE_STM32F030.features {
        ArchFeatures::ArmCm(f) => assert_eq!(f.caps, 0),
        _ => panic!("expected arm-cm"),
    }
}
```

在 `periph_tests.rs` 顶部 import 区补充（与现有 `use crate::profiles::{...}` 行合并风格）：

```rust
use pulse_core::arch::{ArchFeatures, ArmCmFeatures};
use crate::profiles::{PROFILE_STM32F030, PROFILE_STM32F103C8T6, PROFILE_STM32F407ZET6};
```

（现有 import 已有 PROFILE_STM32F030/F103C8T6/F407ZET6，仅补 `pulse_core::arch` 一行。）

- [x] **Step 2: 运行确认失败**

Run: `./scripts/test.sh -p pulse-arm-cm --lib`
Expected: 编译错误 `cannot find module caps` / `missing field caps`。

- [x] **Step 3: 新建 `periph/caps.rs`**（完整文件）

```rust
//! STM32 profile 级能力掩码（caps）位定义。
//!
//! 数据流：`profiles.rs` 填值 → `ArmCmFeatures.caps`（pulse-core）→
//! `ArmCmMcu::with_profile` → `Stm32Peripherals.caps` → `decode_addr` F4 分支门控。
//! 关闭的条目在 F4 地址解码中返回 None（unmapped：读 0、写丢弃）。
//! 设计见 `docs/superpowers/specs/2026-12-21-stm32-periph-completion-design.md`。

/// ETH MAC（仅 F407）
pub const CAP_ETH: u64 = 1 << 0;
/// DCMI（仅 F407）
pub const CAP_DCMI: u64 = 1 << 1;
/// CAN1/CAN2（F407；F1 由 variant 分支天然门控，不用此位）
pub const CAP_CAN: u64 = 1 << 2;
/// 随机数发生器（仅 F407）
pub const CAP_RNG: u64 = 1 << 3;
/// USB OTG HS（仅 F407；OTG FS 保留全部 F4）
pub const CAP_OTG_HS: u64 = 1 << 4;
/// FSMC 寄存器/外部存储（仅 F407；F1 沿用现有 has_fsmc 布尔）
pub const CAP_FSMC: u64 = 1 << 5;
/// DMA1 P2P 链式（仅 F407）
pub const CAP_P2P: u64 = 1 << 6;
/// TIM15/16/17（全部 F4）
pub const CAP_TIM15_17: u64 = 1 << 7;
/// 虚拟 SPI4（全部 F4，仿真超集，非真实硅片外设）
pub const CAP_SPI4: u64 = 1 << 8;
/// 虚拟 SPI5（全部 F4，仿真超集，非真实硅片外设）
pub const CAP_SPI5: u64 = 1 << 9;
/// 虚拟 I2C4（全部 F4，仿真超集，非真实硅片外设）
pub const CAP_I2C4: u64 = 1 << 10;
/// 虚拟 I2C5（全部 F4，仿真超集，非真实硅片外设）
pub const CAP_I2C5: u64 = 1 << 11;
/// 虚拟 USB-PD 控制器（全部 F4，仿真超集，非真实硅片外设）
pub const CAP_USBPD: u64 = 1 << 12;
/// LSE 时钟源（F1/F4；F030 排除，YAGNI）
pub const CAP_LSE: u64 = 1 << 13;
/// 时钟安全系统 CSS（F1/F4；F030 排除，YAGNI）
pub const CAP_CSS: u64 = 1 << 14;
```

- [x] **Step 4: `periph/mod.rs` 声明并 re-export**

在 mod.rs 顶部模块声明区（其他 `mod xxx;` 旁）加：

```rust
pub mod caps;
```

在 `pub use` 区（`pub use sdio::Sdio;` 附近）加：

```rust
pub use caps::{
    CAP_CAN, CAP_CSS, CAP_DCMI, CAP_ETH, CAP_FSMC, CAP_I2C4, CAP_I2C5, CAP_LSE, CAP_OTG_HS,
    CAP_P2P, CAP_RNG, CAP_SPI4, CAP_SPI5, CAP_TIM15_17, CAP_USBPD,
};
```

- [x] **Step 5: `pulse-core/src/arch.rs` 加字段**

`ArmCmFeatures`（L131-136）改为：

```rust
/// ARM Cortex-M 硬件特性开关
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ArmCmFeatures {
    pub has_fpu: bool,
    pub has_dma: bool,
    pub has_ccm_ram: bool,
    pub has_iwdg: bool,
    /// STM32 profile 级能力掩码（见 pulse-arm-cm `periph::caps`）；其他架构变体不使用
    pub caps: u64,
}
```

JSON dump（L441-447）ArmCm 分支改为：

```rust
            ArchFeatures::ArmCm(f) => {
                let _ = write!(
                    out,
                    ",\"features\":{{\"arch\":\"arm-cm\",\"hasFpu\":{},\"hasDma\":{},\"hasCcmRam\":{},\"hasIwdg\":{},\"caps\":{}}}",
                    f.has_fpu, f.has_dma, f.has_ccm_ram, f.has_iwdg, f.caps
                );
            }
```

- [x] **Step 6: `profiles.rs` 填 caps**

顶部 import 区（`use pulse_core::arch::{...}` 之后）加：

```rust
use crate::periph::caps::{
    CAP_CAN, CAP_CSS, CAP_DCMI, CAP_ETH, CAP_FSMC, CAP_I2C4, CAP_I2C5, CAP_LSE, CAP_OTG_HS,
    CAP_P2P, CAP_RNG, CAP_SPI4, CAP_SPI5, CAP_TIM15_17, CAP_USBPD,
};
```

6 个 profile 的 `features: ArchFeatures::ArmCm(ArmCmFeatures { ... })` 各加一行：

- PROFILE_STM32F030（L25-30）：`caps: 0,`
- PROFILE_STM32F103C8T6（L54-59）：`caps: CAP_LSE | CAP_CSS,`
- PROFILE_STM32F103ZET6（L83-88）：`caps: CAP_LSE | CAP_CSS,`
- PROFILE_STM32F401CCU6（L112-117）：`caps: CAP_TIM15_17 | CAP_SPI4 | CAP_SPI5 | CAP_I2C4 | CAP_I2C5 | CAP_USBPD | CAP_LSE | CAP_CSS,`
- PROFILE_STM32F411CEU6（L141-146）：同 F401
- PROFILE_STM32F407ZET6（L170-175）：`caps: CAP_ETH | CAP_DCMI | CAP_CAN | CAP_RNG | CAP_OTG_HS | CAP_FSMC | CAP_P2P | CAP_TIM15_17 | CAP_SPI4 | CAP_SPI5 | CAP_I2C4 | CAP_I2C5 | CAP_USBPD | CAP_LSE | CAP_CSS,`

- [x] **Step 7: Web TS 同步**

`apps/web/src/backend/mcu.ts` L20-26：

```typescript
export interface ArmCmFeatures {
  arch: "arm-cm";
  hasFpu: boolean;
  hasDma: boolean;
  hasCcmRam: boolean;
  hasIwdg: boolean;
  caps: number;
}
```

`apps/web/src/backend/svdCatalog.test.ts` L33 mock 对象加 `caps: 0`：

```typescript
        ? { arch: "arm-cm", hasFpu: family === "STM32F4", hasDma: true, hasCcmRam: family === "STM32F4", hasIwdg: true, caps: 0 }
```

- [x] **Step 8: 运行测试确认通过**

Run: `./scripts/test.sh -p pulse-arm-cm --lib && cargo test -p pulse-core && pnpm test:web`
Expected: 全部 PASS（pulse-arm-cm 71 passed；pulse-core 无回归；web 无回归）。

- [x] **Step 9: 提交**

```bash
git add crates/pulse-arm-cm/src/periph/caps.rs crates/pulse-arm-cm/src/periph/mod.rs \
  crates/pulse-arm-cm/src/profiles.rs crates/pulse-arm-cm/src/periph_tests.rs \
  crates/pulse-core/src/arch.rs apps/web/src/backend/mcu.ts apps/web/src/backend/svdCatalog.test.ts
git commit -m "feat(stm32): add caps capability mask to arm-cm profiles"
```

---

### Task 2: caps 管道 + F4 型号级门控（ETH/DCMI/CAN/RNG/OTG-HS/FSMC）

**Files:**
- Modify: `crates/pulse-arm-cm/src/periph/mod.rs`（struct 字段、new_with_config、decode_addr 签名与 F4 臂、CAN 交叉门控）
- Modify: `crates/pulse-arm-cm/src/cpu.rs:76-83`（new_with_config 调用传 caps）
- Test: `crates/pulse-arm-cm/src/periph_tests.rs`

- [x] **Step 1: 写失败测试**（`periph_tests.rs` 文件尾追加）

```rust
#[test]
fn f4_model_gating_unmapped_peripherals() {
    // F401/F411：真实硅片不存在的外设地址 → unmapped（读 0、写丢弃）
    for profile in [
        &crate::profiles::PROFILE_STM32F401CCU6,
        &crate::profiles::PROFILE_STM32F411CEU6,
    ] {
        let mut mcu = ArmCmMcu::with_profile(profile);
        for addr in [
            0x4002_8000u32, // ETH MACCR
            0x5005_0000,    // DCMI CR
            0x4000_6400,    // CAN1 MCR
            0x5006_0800,    // RNG CR
            0x4004_0000,    // USB OTG HS
            0xA000_0000,    // FSMC BCR1
        ] {
            mcu.bus_write32(addr, 0xDEAD_BEEF);
            assert_eq!(mcu.bus_read32(addr), 0, "{profile:#?} addr {addr:#010x} should be unmapped");
        }
        // TIM15-17 与虚拟超集在 F401/F411 上仍可用（CAP 全 F4）
        mcu.bus_write32(0x4000_6C00, 1); // TIM15 CR1（Task 3 实现后可用；本测试在 Task 3 前允许此断言暂缺——见 Step 3 注）
    }
    // F407：同址活跃
    let mut f4 = stm32f4();
    f4.bus_write32(0x4002_8000, 0x0000_1234); // ETH MACCR
    assert_eq!(f4.bus_read32(0x4002_8000), 0x1234);
    f4.bus_write32(0x5006_0800, (1 << 2) | (1 << 3)); // RNGEN | IE
    assert_eq!(f4.bus_read32(0x5006_0804) & 1, 1); // DRDY
    assert_eq!(f4.bus_read32(0xA000_0000), 0x0000_30DB); // FSMC BCR1 复位值
}
```

注：Step 1 中 `0x4000_6C00`（TIM15）断言在 Task 2 时点尚不可用（Task 3 才实现）——Task 2 提交前**删除该行**，Task 3 的测试覆盖 TIM15-17。

- [x] **Step 2: 运行确认失败**

Run: `./scripts/test.sh -p pulse-arm-cm --lib`
Expected: `f4_model_gating_unmapped_peripherals` FAIL（F401 上 ETH 等地址仍可读回 0xDEAD_BEEF）。

- [x] **Step 3: `Stm32Peripherals` 加 caps 字段**

mod.rs struct（L56-57 `pub variant` / `pub has_fsmc` 之后）加：

```rust
    pub caps: u64,
```

`new()`（L180-189）传 `0`：

```rust
    pub fn new(clock_hz: u32, flash_base: u32, variant: Stm32Variant) -> Self {
        Self::new_with_config(
            clock_hz,
            flash_base,
            variant,
            if variant == Stm32Variant::F4 { 9 } else { 3 },
            variant == Stm32Variant::F4,
            false,
            0,
        )
    }
```

`new_with_config`（L191-198）签名加 `caps: u64`，struct 初始化加 `caps,`（`has_fsmc,` 之后）；同时 `rcc: Rcc::new(variant)` 改为构造后赋 caps（Task 4 用；本任务先加字段占位——若 Task 4 未做则此处仅 `rcc: Rcc::new(variant)` 不变）。

- [x] **Step 4: `decode_addr` 加 caps 参数并门控 F4 臂**

签名（L652-657）：

```rust
    fn decode_addr(
        variant: Stm32Variant,
        gpio_len: usize,
        has_fsmc: bool,
        caps: u64,
        addr: u32,
    ) -> Option<(PeriphTarget, u32)> {
```

4 处调用点全部改为传 `self.caps`（参数顺序 variant, gpio_len, has_fsmc, caps, addr）：
- `peek32`（L900-901）
- `read32`（L971-972）
- `write32`（L1056-1057）
- `is_hw_paced_dma_target`（L1622-1623）

F4 return-match（L693-748）中以下臂加门控条件：

```rust
                0x4000_6400..=0x4000_67FF if caps & CAP_CAN != 0 => {
                    Some((PeriphTarget::Can(0), addr - 0x4000_6400))
                }
                0x4000_6800..=0x4000_6BFF if caps & CAP_CAN != 0 => {
                    Some((PeriphTarget::Can(1), addr - 0x4000_6800))
                }
                0x4002_8000..=0x4002_93FF if caps & CAP_ETH != 0 => {
                    Some((PeriphTarget::Eth, addr - 0x4002_8000))
                }
                0x4004_0000..=0x4007_FFFF if caps & CAP_OTG_HS != 0 => {
                    Some((PeriphTarget::UsbOtg(1), addr - 0x4004_0000))
                }
                0x5005_0000..=0x5005_03FF if caps & CAP_DCMI != 0 => {
                    Some((PeriphTarget::Dcmi, addr - 0x5005_0000))
                }
                0x5006_0800..=0x5006_08FF if caps & CAP_RNG != 0 => {
                    Some((PeriphTarget::Rng, addr - 0x5006_0800))
                }
                0xA000_0000..=0xA000_01FF if caps & CAP_FSMC != 0 => {
                    Some((PeriphTarget::Fsmc, addr - 0xA000_0000))
                }
```

（F4 FSMC 臂由此同时修复「缺 has_fsmc 守卫」问题：F401/411 无 CAP_FSMC → unmapped。）

- [x] **Step 5: CAN 交叉投递按 caps 门控**

mod.rs write32 的 CAN 臂（L1227-1245），两处 `if self.variant == Stm32Variant::F4` 改为 `if self.caps & CAP_CAN != 0`：

```rust
            PeriphTarget::Can(0) => {
                if let Some(frame) = self.can1.write32(off, val, &mut self.nvic) {
                    if self.caps & CAP_CAN != 0 {
                        self.can2.receive_frame_with_shared_filters(
                            frame,
                            Some(&self.can1),
                            &mut self.nvic,
                        );
                    }
                }
            }
            PeriphTarget::Can(_) => {
                if let Some(frame) = self.can2.write32(off, val, &mut self.nvic) {
                    if self.caps & CAP_CAN != 0 {
                        self.can1
                            .receive_frame_with_shared_filters(frame, None, &mut self.nvic);
                    }
                }
            }
```

- [x] **Step 6: `cpu.rs with_profile` 传 caps**

cpu.rs L76-83：

```rust
            periph: Stm32Peripherals::new_with_config(
                profile.default_clock_hz,
                profile.flash_base,
                variant,
                profile.port_count as usize,
                has_fsmc,
                high_density,
                caps,
            ),
```

并在 L66-68（has_fsmc/high_density 计算处）后加：

```rust
        let caps = match profile.features {
            pulse_core::arch::ArchFeatures::ArmCm(f) => f.caps,
            _ => 0,
        };
```

（若 cpu.rs 顶部已 import `ArchFeatures` 则直接用短名；以编译器为准。）

- [x] **Step 7: 运行测试**

Run: `./scripts/test.sh -p pulse-arm-cm --lib`
Expected: 全部 PASS（71+1=72 passed；存量 `stm32f401_and_f411_black_pill_profiles_and_idcodes` 不受影响——它只断言 CCM/FSMC 内存侧与 IDCODE）。

- [x] **Step 8: 提交**

```bash
git add crates/pulse-arm-cm/src/periph/mod.rs crates/pulse-arm-cm/src/cpu.rs crates/pulse-arm-cm/src/periph_tests.rs
git commit -m "feat(stm32): gate f4-only peripherals by per-model caps mask"
```

---

### Task 3: TIM15/16/17（全部 F4）

**Files:**
- Modify: `crates/pulse-arm-cm/src/periph/mod.rs`（字段、构造、PeriphTarget、decode、peek/read/write、sync、deadline、resync、reset、clock divs）
- Test: `crates/pulse-arm-cm/src/periph_tests.rs`

- [x] **Step 1: 写失败测试**（`periph_tests.rs` 文件尾追加）

```rust
#[test]
fn f4_tim15_16_17_up_cc_irqs() {
    let mut f4 = stm32f4();
    const TIM15: u32 = 0x4000_6C00;
    const TIM16: u32 = 0x4000_6D00;
    const TIM17: u32 = 0x4000_6E00;

    // TIM15：寄存器写读回 + UP 中断（IRQ73）
    f4.bus_write32(TIM15 + 0x2C, 99); // ARR
    f4.bus_write32(TIM15 + 0x1C, (1 << 0) | (1 << 3)); // CCMR1: OC1PE 等
    f4.bus_write32(TIM15 + 0x18, 0x0001); // CCR1 写读回
    assert_eq!(f4.bus_read32(TIM15 + 0x18) & 0xFFFF, 1);
    f4.bus_write32(TIM15, (1 << 0) | (1 << 1)); // CR1 CEN | UIE
    f4.periph.sync_all(10_000_000); // 推进时间 → UP
    assert!(f4.periph.nvic.is_pending(73)); // TIM15 UP

    // TIM16/TIM17 UP → IRQ74/75
    f4.bus_write32(TIM16, (1 << 0) | (1 << 1)); // CEN | UIE
    f4.bus_write32(TIM17, (1 << 0) | (1 << 1));
    f4.periph.sync_all(20_000_000);
    assert!(f4.periph.nvic.is_pending(74));
    assert!(f4.periph.nvic.is_pending(75));

    // F401 上同址可用（CAP_TIM15_17 全 F4）
    let mut f401 = ArmCmMcu::with_profile(&crate::profiles::PROFILE_STM32F401CCU6);
    f401.bus_write32(TIM15, (1 << 0) | (1 << 1));
    f401.periph.sync_all(10_000_000);
    assert!(f401.periph.nvic.is_pending(73));
}
```

注：`sync_all` 的 `now` 单位为周期数；UP 中断需 CR1.UIE（bit1）使能。若断言不触发，检查 `BasicTimer::sync` 对 CEN 的溢出计数逻辑并以现有 timer 测试（`timer_center_aligned_rcr_break_and_master_slave_chaining`）的时间推进模式为准调整 `now` 值。

- [x] **Step 2: 运行确认失败**

Run: `./scripts/test.sh -p pulse-arm-cm --lib`
Expected: FAIL（0x4000_6C00 在 F4 当前 unmapped，读回 0、无 IRQ29）。

- [x] **Step 3: struct 字段 + 构造**

mod.rs struct（`pub tim14: BasicTimer,` L87 之后）加：

```rust
    pub tim15: BasicTimer,
    pub tim16: BasicTimer,
    pub tim17: BasicTimer,
```

`new_with_config` 初始化（`tim14: BasicTimer::new(14, 45, false),` L261 之后）加：

```rust
            tim15: BasicTimer::new(15, 73, false), // 项目虚拟 IRQ 槽（29/30/31 已被 TIM3/TIM4/I2C1_EV 占用）
            tim16: BasicTimer::new(16, 74, false),
            tim17: BasicTimer::new(17, 75, false),
```

- [x] **Step 4: PeriphTarget + decode_addr**

PeriphTarget 枚举（`Tim14,` L156 之后）加：

```rust
    Tim15,
    Tim16,
    Tim17,
```

decode_addr F4 臂（`0x4000_6800..=0x4000_6BFF` Can(1) 臂之后、Dac 臂之前）加（门控 CAP_TIM15_17；F1 分支 `Bkp @ 0x4000_6C00` 属不同 variant 分支，无冲突）：

```rust
                0x4000_6C00..=0x4000_6CFF if caps & CAP_TIM15_17 != 0 => {
                    Some((PeriphTarget::Tim15, addr - 0x4000_6C00))
                }
                0x4000_6D00..=0x4000_6DFF if caps & CAP_TIM15_17 != 0 => {
                    Some((PeriphTarget::Tim16, addr - 0x4000_6D00))
                }
                0x4000_6E00..=0x4000_6EFF if caps & CAP_TIM15_17 != 0 => {
                    Some((PeriphTarget::Tim17, addr - 0x4000_6E00))
                }
```

- [x] **Step 5: peek32 / read32 / write32 臂**

peek32（`PeriphTarget::Tim14 => self.tim14.peek32(off),` L935 之后）：

```rust
            PeriphTarget::Tim15 => self.tim15.peek32(off),
            PeriphTarget::Tim16 => self.tim16.peek32(off),
            PeriphTarget::Tim17 => self.tim17.peek32(off),
```

read32（L1006 之后）：

```rust
            PeriphTarget::Tim15 => self.tim15.read32(off, now, &mut self.nvic),
            PeriphTarget::Tim16 => self.tim16.read32(off, now, &mut self.nvic),
            PeriphTarget::Tim17 => self.tim17.read32(off, now, &mut self.nvic),
```

write32（`PeriphTarget::Tim14` 臂 L1129-1132 之后）——TIM15/16/17 无 TRGO/DMA 路由，不调 `route_timer_events`：

```rust
            PeriphTarget::Tim15 => {
                self.tim15
                    .write32(off, val, now, &mut self.nvic, events, cycle_offset)
            }
            PeriphTarget::Tim16 => {
                self.tim16
                    .write32(off, val, now, &mut self.nvic, events, cycle_offset)
            }
            PeriphTarget::Tim17 => {
                self.tim17
                    .write32(off, val, now, &mut self.nvic, events, cycle_offset)
            }
```

- [x] **Step 6: sync / deadline / resync / reset / clock divs**

`sync_all`（L433 `self.tim14.sync(...)` 之后）：

```rust
        self.tim15.sync(now, &mut self.nvic);
        self.tim16.sync(now, &mut self.nvic);
        self.tim17.sync(now, &mut self.nvic);
```

`next_deadline`（L598 之后）：

```rust
        d = d.min(self.tim15.next_deadline(now));
        d = d.min(self.tim16.next_deadline(now));
        d = d.min(self.tim17.next_deadline(now));
```

`resync_clocks_after_stop`（L638 之后）：

```rust
        self.tim15.last_sync = now;
        self.tim16.last_sync = now;
        self.tim17.last_sync = now;
```

`reset()`（L336 `self.tim14.reset();` 之后）：

```rust
        self.tim15.reset();
        self.tim16.reset();
        self.tim17.reset();
```

`update_timer_clock_divs`（L1584 `self.tim8.set_bus_div(apb2_tim_div, ...)` 之后；TIM15/16/17 在 APB2）：

```rust
        self.tim15.set_bus_div(apb2_tim_div, now, &mut self.nvic);
        self.tim16.set_bus_div(apb2_tim_div, now, &mut self.nvic);
        self.tim17.set_bus_div(apb2_tim_div, now, &mut self.nvic);
```

- [x] **Step 7: 运行测试**

Run: `./scripts/test.sh -p pulse-arm-cm --lib`
Expected: 全部 PASS（73 passed）。

- [x] **Step 8: spec §4.2 IRQ 回写**

编辑 spec §4.2：`（IRQ29/30/31，16-bit，非高级）` → `（IRQ73/74/75——项目虚拟映射空闲槽；原 29/30/31 与 TIM3/TIM4/I2C1_EV 冲突，计划期修正，16-bit，非高级）`。

- [x] **Step 9: 提交**

```bash
git add crates/pulse-arm-cm/src/periph/mod.rs crates/pulse-arm-cm/src/periph_tests.rs \
  docs/superpowers/specs/2026-12-21-stm32-periph-completion-design.md
git commit -m "feat(stm32): add TIM15/16/17 for all F4 profiles"
```

---

### Task 4: RCC LSE + CSS（F1/F4）+ `simulate_hse_loss()` 钩子

**Files:**
- Modify: `crates/pulse-arm-cm/src/periph/rcc.rs`（caps 字段、CSS 位常量、BDCR LSE 自动置位）
- Modify: `crates/pulse-arm-cm/src/periph/mod.rs`（rcc.caps 赋值、cssi_irq 字段）
- Modify: `crates/pulse-arm-cm/src/cpu.rs`（cssi_irq 设置、simulate_hse_loss）
- Test: `crates/pulse-arm-cm/src/periph_tests.rs`

- [x] **Step 1: 写失败测试**（`periph_tests.rs` 文件尾追加）

```rust
#[test]
fn rcc_lse_and_css_fallback() {
    // F401：LSEON → LSERDY 自动置位；LSEDRIVE/LSECS 保存
    let mut f401 = ArmCmMcu::with_profile(&crate::profiles::PROFILE_STM32F401CCU6);
    const RCC4: u32 = 0x4002_3800;
    f401.bus_write32(RCC4 + 0x70, 1 << 8); // BDCR LSEON
    let bdcr = f401.bus_read32(RCC4 + 0x70);
    assert_ne!(bdcr & (1 << 4), 0); // LSERDY
    f401.bus_write32(RCC4 + 0x70, (1 << 8) | (3 << 10) | (3 << 12)); // LSEON|LSEDRIVE|LSECS
    let bdcr = f401.bus_read32(RCC4 + 0x70);
    assert_eq!((bdcr >> 10) & 3, 3);
    assert_eq!((bdcr >> 12) & 3, 3);

    // F401：HSE 使能 → CSSM=3 → simulate_hse_loss → CSSD、HSERDY 清、SWS=HSI、IRQ2 pending
    f401.bus_write32(RCC4, 1 << 16); // CR HSEON（项目虚拟位：HSE=16/17）
    assert_ne!(f401.bus_read32(RCC4) & (1 << 17), 0); // HSERDY
    f401.bus_write32(RCC4, (1 << 16) | (3 << 21)); // + CSSM=3（虚拟位 CSSM=22:21）
    f401.simulate_hse_loss();
    let cr = f401.bus_read32(RCC4);
    assert_ne!(cr & (1 << 20), 0); // CSSD（虚拟位 bit20）
    assert_eq!(cr & (1 << 16), 0); // HSEON 清
    assert_eq!(cr & (1 << 17), 0); // HSERDY 清
    assert_eq!(f401.bus_read32(RCC4 + 0x08) & 0x03, 0); // CFGR SWS=HSI
    assert!(f401.periph.nvic.is_pending(2)); // CSSI（F401/F411 = IRQ2）
    assert_eq!(f401.clock_hz, 16_000_000); // F4 HSI 回退

    // F407：HSE 丢失但无 CSSI 向量（slot2=TSC）→ 仅锁存 CSSD
    let mut f4 = stm32f4();
    f4.bus_write32(RCC4, 1 << 16);
    f4.bus_write32(RCC4, (1 << 16) | (3 << 21));
    f4.simulate_hse_loss();
    let cr = f4.bus_read32(RCC4);
    assert_ne!(cr & (1 << 20), 0); // CSSD
    assert!(!f4.periph.nvic.is_pending(2)); // 无 CSSI pending

    // F1：CSSD + NSSI（虚拟位 bit23）锁存、无 pending；HSI 8MHz 回退
    let mut f1 = stm32f1();
    const RCC1: u32 = 0x4002_1000;
    f1.bus_write32(RCC1, 1 << 16); // HSEON
    f1.bus_write32(RCC1, (1 << 16) | (3 << 21)); // CSSM=3
    f1.simulate_hse_loss();
    let cr = f1.bus_read32(RCC1);
    assert_ne!(cr & (1 << 20), 0); // CSSD
    assert_ne!(cr & (1 << 23), 0); // NSSI（F1）
    assert!(!f1.periph.nvic.is_pending(2));
    assert_eq!(f1.clock_hz, 8_000_000); // F1 HSI

    // F030：无 CAP_LSE → LSEON 不置位 LSERDY
    let mut f0 = stm32f0();
    f0.bus_write32(0x4002_1020, 1 << 8); // F0 BDCR@RCC+0x20
    assert_eq!(f0.bus_read32(0x4002_1020) & (1 << 4), 0);
}
```

- [x] **Step 2: 运行确认失败**

Run: `./scripts/test.sh -p pulse-arm-cm --lib`
Expected: 编译错误 `no function named simulate_hse_loss`（或测试 FAIL）。

- [x] **Step 3: `rcc.rs` 加 caps 字段、CSS 位常量、LSE 自动置位**

rcc.rs 顶部（`use super::Stm32Variant;` 之后）加常量（项目虚拟 CR 布局，文档化）：

```rust
/// 项目虚拟 CR 位布局（与芯片 RM 不完全一致，沿用 write_cr 自动置位约定）
pub const CR_HSEON: u32 = 1 << 16;
pub const CR_HSERDY: u32 = 1 << 17;
pub const CR_HSEBYP: u32 = 1 << 18;
/// CSS 安全系统位（虚拟扩展，位于空闲区 20..=23；不在 write_cr rdy_mask 内）
pub const CR_CSSD: u32 = 1 << 20;
pub const CR_CSSM: u32 = 0x3 << 21;
pub const CR_NSSI: u32 = 1 << 23; // 仅 F1 语义
```

`Rcc` struct（L17 `pub variant` 之后）加：

```rust
    pub caps: u64,
```

`Rcc::new`（L46-81）初始化加 `caps: 0,`。

BDCR 写臂 LSE 自动置位——F4（L329-335）：

```rust
                0x70 => {
                    let mut b = val;
                    if (val & 1) != 0 {
                        b |= 1 << 1;
                    }
                    if self.caps & super::caps::CAP_LSE != 0 && (val & (1 << 8)) != 0 {
                        b |= 1 << 4; // LSEON → LSERDY 自动置位
                    }
                    self.bdcr = b;
                }
```

F1/F0（L363-369，off 0x20）同样模式：

```rust
            0x20 => {
                let mut b = val;
                if (val & 1) != 0 {
                    b |= 1 << 1;
                }
                if self.caps & super::caps::CAP_LSE != 0 && (val & (1 << 8)) != 0 {
                    b |= 1 << 4; // LSEON → LSERDY
                }
                self.bdcr = b;
            }
```

（F0 caps=0 → 条件永假，行为不变。）

- [x] **Step 4: mod.rs 传 rcc.caps + cssi_irq 字段**

`Stm32Peripherals` struct（`pub caps: u64,` 之后）加：

```rust
    /// CSSI 向量号：仅 F401/F411（Some(2)）；F407 slot2=TSC、F1/F0 无 CSSI → None
    pub cssi_irq: Option<u8>,
```

`new_with_config` 初始化加 `cssi_irq: None,`，并把 `rcc: Rcc::new(variant),`（L226）改为：

```rust
            rcc: {
                let mut r = Rcc::new(variant);
                r.caps = caps;
                r
            },
```

- [x] **Step 5: cpu.rs 设置 cssi_irq + `simulate_hse_loss()`**

`with_profile`（L101-105 `custom_idcode` match 之后）加：

```rust
        mcu.periph.cssi_irq = match (variant, profile.id) {
            (Stm32Variant::F4, "stm32f401ccu6") | (Stm32Variant::F4, "stm32f411ceu6") => Some(2),
            _ => None,
        };
```

`ArmCmMcu` impl 中（`enter_sleep` L1339 之前）加 pub 钩子：

```rust
    /// 仿真 HSE 时钟丢失（CSS 唯一触发路径；测试与调试 UI 可调用）。
    ///
    /// 行为：清 HSEON/HSERDY/HSEBYP；若 CSSM≠0 锁存 CSSD（F1 同置 NSSI）；
    /// CFGR.SWS 回退 HSI 并重推时钟树；F401/F411 pending CSSI（IRQ2），
    /// F407（slot2=TSC）与 F1 仅锁存不 pending。
    pub fn simulate_hse_loss(&mut self) {
        use crate::periph::rcc::{CR_CSSD, CR_CSSM, CR_HSEBYP, CR_HSEON, CR_HSERDY, CR_NSSI};
        let variant = self.periph.variant;
        // 1. 清 HSE 相关位
        self.periph.rcc.cr &= !(CR_HSEON | CR_HSERDY | CR_HSEBYP);
        // 2. CSS 事件：CSSM≠0 → 锁存 CSSD（F1 同置 NSSI）+ CSSI pending（仅 F401/F411）
        if self.periph.rcc.cr & CR_CSSM != 0 {
            self.periph.rcc.cr |= CR_CSSD;
            if variant == Stm32Variant::F1 {
                self.periph.rcc.cr |= CR_NSSI;
            }
            if let Some(irq) = self.periph.cssi_irq {
                self.periph.nvic.pend(irq);
            }
        }
        // 3. 回退 HSI（SWS=0），保留 HPRE/PPRE 等其余位，重推时钟树
        let cfgr_off = if variant == Stm32Variant::F4 {
            0x08
        } else {
            0x04
        };
        let cur = self.periph.rcc.read32(cfgr_off);
        self.periph.rcc.write32(cfgr_off, cur & !0x03);
        let tree = self.periph.rcc.clock_tree();
        self.clock_hz = tree.hclk_hz;
        self.periph.iwdg.set_clock_hz(tree.hclk_hz);
        self.periph.rtc.set_clock_hz(tree.hclk_hz);
        self.periph.systick.calib = (tree.hclk_hz / 100).min(0x00FF_FFFF);
        self.periph.update_timer_clock_divs(self.total_cycles);
    }
```

（`Stm32Variant` 在 cpu.rs 已 import；`iwdg.set_clock_hz`/`rtc.set_clock_hz`/`systick.calib` 均为 pub，参照 after_mmio_write L806-813 的同一组调用。）

- [x] **Step 6: 运行测试**

Run: `./scripts/test.sh -p pulse-arm-cm --lib`
Expected: 全部 PASS（74 passed）。

- [x] **Step 7: 提交**

```bash
git add crates/pulse-arm-cm/src/periph/rcc.rs crates/pulse-arm-cm/src/periph/mod.rs \
  crates/pulse-arm-cm/src/cpu.rs crates/pulse-arm-cm/src/periph_tests.rs
git commit -m "feat(stm32): add RCC LSE and CSS with hse-loss simulation hook"
```

---

### Task 5: ETH 虚拟 PHY 寄存器补全

**Files:**
- Modify: `crates/pulse-arm-cm/src/periph/eth.rs:59-69`（default_phy）
- Test: `crates/pulse-arm-cm/src/periph_tests.rs`

- [x] **Step 1: 写失败测试**（`periph_tests.rs` 文件尾追加）

```rust
#[test]
fn eth_phy_full_registers() {
    let mut f4 = stm32f4();
    const ETH: u32 = 0x4002_8000;
    // MDIO 读：MACMIIAR = (reg << 6) | MB(1)，随后读 MACMIIDR@0x14
    let mdio_read = |mcu: &mut ArmCmMcu, reg: u32| -> u32 {
        mcu.bus_write32(ETH + 0x10, (reg << 6) | 1);
        mcu.bus_read32(ETH + 0x14)
    };
    assert_eq!(mdio_read(&mut f4, 0), 0x3140); // PHY_BSCR
    assert_eq!(mdio_read(&mut f4, 1), 0x782D); // BMSR（不变）
    assert_eq!(mdio_read(&mut f4, 2), 0x88E1); // PHYID1（Marvell 88E1112）
    assert_eq!(mdio_read(&mut f4, 3), 0x5112); // PHYID2
    assert_eq!(mdio_read(&mut f4, 4), 0x01E1); // ANAR
    assert_eq!(mdio_read(&mut f4, 5), 0x0330); // ANLPAR
    assert_eq!(mdio_read(&mut f4, 6), 0x0001); // ANER
    assert_eq!(mdio_read(&mut f4, 7), 0x0000); // MISC 保留 0
    // MDIO 写回读
    f4.bus_write32(ETH + 0x14, 0xBEEF);
    f4.bus_write32(ETH + 0x10, (7 << 6) | 1 | (1 << 0)); // 先选 reg7
    f4.bus_write32(ETH + 0x10, (7 << 6) | (1 << 1) | 1); // M二写：data|write|MB
    assert_eq!(mdio_read(&mut f4, 7), 0xBEEF);
}
```

- [x] **Step 2: 运行确认失败**

Run: `./scripts/test.sh -p pulse-arm-cm --lib`
Expected: FAIL（reg0 现为 0x3100、reg2/3 现为 0x0007/0xC0F1、reg5 现为 0x45E1、reg6 现为 0）。

- [x] **Step 3: 替换 `default_phy()`**（eth.rs L59-69）

```rust
    fn default_phy() -> [u16; 32] {
        let mut regs = [0u16; 32];
        regs[0] = 0x3140; // PHY_BSCR (PHY Control)：全双工+自协商+100M（ST HAL 约定值）
        regs[1] = 0x782D; // PHY_BMR (BMSR)：链路 up、100FD 能力
        regs[2] = 0x88E1; // PHYID1：Marvell 88E1112（ST HAL ReadPHYID 读 reg2/3）
        regs[3] = 0x5112; // PHYID2
        regs[4] = 0x01E1; // PHY_ANAR：100FD/100HD/10FD/10HD + 自协商选择
        regs[5] = 0x0330; // PHY_ANLPAR：虚拟远端能力（同型 88E1112）
        regs[6] = 0x0001; // PHY_ANER：自协商完成
        // reg 7..=31 保留 0
        regs
    }
```

（移除旧 `regs[31] = 0x1018;`——spec §4.4 表：reg7..31=0。）

- [x] **Step 4: 运行测试**

Run: `./scripts/test.sh -p pulse-arm-cm --lib`
Expected: 全部 PASS（75 passed；存量 `f4_eth_mdio_phy_and_dma_loopback_and_dcmi` / `eth_checksum_offload_mac_filtering_and_ptp` 不断言旧 PHY 值，不受影响）。

- [x] **Step 5: 提交**

```bash
git add crates/pulse-arm-cm/src/periph/eth.rs crates/pulse-arm-cm/src/periph_tests.rs
git commit -m "feat(stm32): complete virtual ethernet PHY MII registers (88E1112)"
```

---

### Task 6: P2P DMA（仅 F407，虚拟偏移 0xD0..0xEF）

**Files:**
- Modify: `crates/pulse-arm-cm/src/periph/dma.rs`（Dma2 p2pmd/p2p_quiet/p2p_link、peek32/write32 臂、complete_stream quiet）
- Modify: `crates/pulse-arm-cm/src/periph/mod.rs`（PeriphTarget::Dma1P2p、decode 臂、read/write/peek 臂）
- Modify: `crates/pulse-arm-cm/src/cpu.rs`（execute_dma_stream TC 钩子）
- Test: `crates/pulse-arm-cm/src/periph_tests.rs`
- Modify: `docs/superpowers/specs/2026-12-21-stm32-periph-completion-design.md`（§4.5/§6 偏移修正回写）

- [x] **Step 1: 写失败测试**（`periph_tests.rs` 文件尾追加）

```rust
#[test]
fn dma1_p2p_stream_chaining() {
    let mut f4 = stm32f4();
    const DMA1: u32 = 0x4002_6000;
    const SRC: u32 = 0x2000_0000;
    const DST: u32 = 0x2000_1000;
    f4.bus_write32(SRC, 0xDEAD_BEEF);
    f4.bus_write32(SRC + 4, 0x1234_5678);

    // 目标流 1：预配置（EN=0，M2M + MINC，2 字）
    f4.bus_write32(DMA1 + 0x2C, 2); // stream1 NDTR
    f4.bus_write32(DMA1 + 0x30, SRC); // stream1 PAR
    f4.bus_write32(DMA1 + 0x34, DST); // stream1 M0AR
    f4.bus_write32(DMA1 + 0x28, (2 << 6) | (1 << 10)); // stream1 CCR：M2M|MINC，EN=0

    // P2P 链接：stream0 TC → 自动启动 stream1（EN=bit4，目标=bits[3:0]）
    f4.bus_write32(DMA1 + 0xD0, 1 | (1 << 4));

    // 源流 0：M2M 2 字，EN 0→1 触发执行
    f4.bus_write32(DMA1 + 0x14, 2); // stream0 NDTR
    f4.bus_write32(DMA1 + 0x18, SRC); // stream0 PAR
    f4.bus_write32(DMA1 + 0x1C, DST); // stream0 M0AR
    f4.bus_write32(DMA1 + 0x10, (2 << 6) | (1 << 10) | 1); // CCR EN → 同步执行（after_mmio_write）

    // 目标流搬运完成
    assert_eq!(f4.bus_read32(DST), 0xDEAD_BEEF);
    assert_eq!(f4.bus_read32(DST + 4), 0x1234_5678);
    // 目标流 1 无 HT/TC 中断挂起（dma1 stream1 → IRQ12）
    assert!(!f4.periph.nvic.is_pending(12));
    // 源流 0 TCIF 已置位（lisr bit5，st<4）
    assert_ne!(f4.periph.dma1_f4.lisr & 0x20, 0);

    // F401：P2P 偏移 unmapped（无 CAP_P2P）
    let mut f401 = ArmCmMcu::with_profile(&crate::profiles::PROFILE_STM32F401CCU6);
    assert_eq!(f401.bus_read32(DMA1 + 0xD0), 0);
    f401.bus_write32(DMA1 + 0xD0, 0x11);
    assert_eq!(f401.bus_read32(DMA1 + 0xD0), 0);
}
```

- [x] **Step 2: 运行确认失败**

Run: `./scripts/test.sh -p pulse-arm-cm --lib`
Expected: FAIL（0x4002_60D0 当前落入 Dma1F4 臂的 `_ => 0`，链接写入被忽略，DST 无数据）。

- [x] **Step 3: `dma.rs` Dma2 加 P2P 字段与方法**

struct（L295-301）：

```rust
pub struct Dma2 {
    pub is_dma1: bool,
    pub lisr: u32,
    pub hisr: u32,
    pub streams: [Dma2Stream; 8],
    /// P2P 链接表（仅 is_dma1 有效；虚拟偏移 0xD0..0xEF）：
    /// p2pmd[i] bits[3:0]=目标流号、bit4=EN。流 i TC 且 EN=1 且目标≠i → 自动启动目标流（单跳）
    pub p2pmd: [u32; 8],
    /// P2P 静默流：该流完成时不挂 HT/TC 中断（并兼作单跳级联守卫）
    p2p_quiet: Option<usize>,
    pending_stream: Option<usize>,
}
```

`new_with_kind`（L318-326）初始化加 `p2pmd: [0; 8], p2p_quiet: None,`。

方法（`take_pending_stream` L414 附近）加：

```rust
    /// 流 st 的 P2P 链接目标（EN=1 且 t≠st 且 t<8 时返回 Some(t)）
    pub fn p2p_link(&self, st: usize) -> Option<usize> {
        if st >= 8 {
            return None;
        }
        let v = self.p2pmd[st];
        if (v & (1 << 4)) == 0 {
            return None;
        }
        let t = (v & 0x0F) as usize;
        if t != st && t < 8 {
            Some(t)
        } else {
            None
        }
    }
```

`peek32`（L342-365）在 `0x10..=0xCC` 臂之后加（仅 DMA1）：

```rust
            0xD0..=0xEF if self.is_dma1 => self.p2pmd[((off - 0xD0) / 4) as usize],
```

`write32`（L371-412）同样加：

```rust
            0xD0..=0xEF if self.is_dma1 => {
                let i = ((off - 0xD0) / 4) as usize;
                self.p2pmd[i] = val;
            }
```

`complete_stream`（L542-567）中断挂起处改 quiet 抑制：

```rust
        // TCIE (bit 4) | HTIE (bit 3)；P2P 静默流不挂中断
        let quiet = self.p2p_quiet == Some(st);
        self.p2p_quiet = None;
        if !quiet && (self.streams[st].cr & ((1 << 4) | (1 << 3))) != 0 {
            nvic.pend(self.irq_for_stream(st));
        }
```

- [x] **Step 4: `mod.rs` PeriphTarget::Dma1P2p + decode 臂**

PeriphTarget 枚举（`Dma2,` L147 之后）加：

```rust
    Dma1P2p,
```

decode_addr F4 臂——**必须位于 `0x4002_6000..=0x4002_60FF` Dma1F4 臂之前**（match 按序求值）：

```rust
                0x4002_60D0..=0x4002_60EF if caps & CAP_P2P != 0 => {
                    Some((PeriphTarget::Dma1P2p, addr - 0x4002_6000))
                }
```

peek32（`PeriphTarget::Dma1F4` 臂 L925 之后）、read32（L996 之后）、write32（L1090 之后）各加：

```rust
            PeriphTarget::Dma1P2p => self.dma1_f4.peek32(off), // read32/write32 对应替换
```

- [x] **Step 5: `cpu.rs` execute_dma_stream TC 钩子**

cpu.rs L1327-1337（`dma.complete_stream(st, ...)` 与 `self.bypass_mpu = prev_bypass;` 之间）改为：

```rust
        dma.complete_stream(st, &mut self.periph.nvic);
        // P2P：流 i TC → 自动启动链接的目标流 t（单跳；目标流不挂 HT/TC 中断）
        let p2p_target = if is_dma1
            && self.periph.caps & crate::periph::caps::CAP_P2P != 0
            && self.periph.dma1_f4.p2p_quiet.is_none()
        {
            dma.p2p_link(st).filter(|&t| dma.streams[t].ndtr > 0)
        } else {
            None
        };
        if let Some(t) = p2p_target {
            self.periph.dma1_f4.p2p_quiet = Some(t);
            self.execute_dma_stream(t, true);
        }
        self.bypass_mpu = prev_bypass;
```

（`dma` 借用止于 `p2p_link` 取值（Copy），后续 `self.periph.dma1_f4` 新借用合法；`p2p_quiet.is_none()` 守卫防目标流回链导致无限递归。）

- [x] **Step 6: 运行测试**

Run: `./scripts/test.sh -p pulse-arm-cm --lib`
Expected: 全部 PASS（76 passed）。

- [x] **Step 7: spec 修正回写**

编辑 `docs/superpowers/specs/2026-12-21-stm32-periph-completion-design.md`：
- §4.5 第一条：`偏移 0x74..=0x7B（真实 F407 DMA1 P2PMD0..7 偏移）` → `偏移 0xD0..=0xEF（虚拟扩展：RM0090 无 P2PMD 寄存器，且 0x74..0x7B 与项目流布局 stream4 NDTR/PAR 冲突）`
- §4.5 值布局段末追加：`单跳限制：目标流自身链接不再级联（p2p_quiet 兼作守卫），防无限递归。`
- §6 测试 5 行：`P2P 偏移` 表述保持，地址以 0xD0 为准。

- [x] **Step 8: 提交**

```bash
git add crates/pulse-arm-cm/src/periph/dma.rs crates/pulse-arm-cm/src/periph/mod.rs \
  crates/pulse-arm-cm/src/cpu.rs crates/pulse-arm-cm/src/periph_tests.rs \
  docs/superpowers/specs/2026-12-21-stm32-periph-completion-design.md
git commit -m "feat(stm32): add P2P DMA stream chaining for stm32f407 (virtual p2pmd)"
```

---

### Task 7: 虚拟超集 SPI4/5 + I2C4/5 + USB-PD（全部 F4）

**Files:**
- Create: `crates/pulse-arm-cm/src/periph/usbpd.rs`
- Modify: `crates/pulse-arm-cm/src/periph/mod.rs`（字段、构造、helper 显式化、decode 臂、write32 臂、reset）
- Test: `crates/pulse-arm-cm/src/periph_tests.rs`

- [x] **Step 1: 写失败测试**（`periph_tests.rs` 文件尾追加）

```rust
#[test]
fn f4_virtual_superset_spi45_i2c45_usbpd() {
    for profile in [
        &crate::profiles::PROFILE_STM32F401CCU6,
        &crate::profiles::PROFILE_STM32F411CEU6,
        &crate::profiles::PROFILE_STM32F407ZET6,
    ] {
        let mut mcu = ArmCmMcu::with_profile(profile);
        // SPI4/SPI5 寄存器写读回
        mcu.bus_write32(0x4001_4C00, 0x0040); // SPI4 CR1 SPE
        assert_eq!(mcu.bus_read32(0x4001_4C00), 0x0040);
        mcu.bus_write32(0x4001_5000, 0x0044); // SPI5 CR1 SPE|MSTR
        assert_eq!(mcu.bus_read32(0x4001_5000), 0x0044);
        assert_eq!(mcu.bus_read32(0x4001_5008) & 0x02, 0x02); // SPI5 SR TXE

        // I2C4 主发基本序列（镜像 i2c1 严格状态机）
        const I2C4: u32 = 0x4001_5400;
        mcu.bus_write32(I2C4 + 0x04, 1 << 9); // CR2 ITEVTEN
        mcu.bus_write32(I2C4, (1 << 8) | 1); // CR1 START | PE
        assert_ne!(mcu.bus_read32(I2C4 + 0x14) & 1, 0); // SR1 SB
        mcu.bus_write32(I2C4 + 0x10, 0xA0); // 地址
        let sr1 = mcu.bus_read32(I2C4 + 0x14);
        assert_ne!(sr1 & (1 << 1), 0); // ADDR
        assert_ne!(sr1 & (1 << 7), 0); // TXE
        mcu.bus_write32(I2C4 + 0x10, 0x5A); // 数据
        assert_ne!(mcu.bus_read32(I2C4 + 0x14) & ((1 << 7) | (1 << 2)), 0); // TXE | BTF
        mcu.bus_write32(I2C4, (1 << 9) | 1); // STOP

        // I2C5 寄存器写读回
        mcu.bus_write32(0x4001_5800, 1 << 8); // CR1 PE
        assert_eq!(mcu.bus_read32(0x4001_5800) & (1 << 8), 1 << 8);

        // USB-PD（虚拟超集）
        const USBPD: u32 = 0x5005_0400;
        assert_eq!(mcu.bus_read32(USBPD + 0x04) & 1, 1); // CAPR PD3.0 能力位
        mcu.bus_write32(USBPD + 0x00, 0x0001); // CREG 写读回
        assert_eq!(mcu.bus_read32(USBPD + 0x00), 0x0001);
        mcu.bus_write32(USBPD + 0x14, 1); // PDCNTL PD_START
        assert_ne!(mcu.bus_read32(USBPD + 0x18) & 1, 0); // PDCSTAT PD0_READY
        mcu.bus_write32(USBPD + 0x14, 2); // PDCNTL PD_OFF
        assert_eq!(mcu.bus_read32(USBPD + 0x18) & 0x7, 0); // PD0/1/2_READY 全清
        mcu.bus_write32(USBPD + 0x1C, 0x0000_1234); // EDC 浪涌限值
        assert_eq!(mcu.bus_read32(USBPD + 0x1C), 0x1234);
        mcu.periph.usbpd.set_vbus(1); // 测试钩子注入 VBUS
        assert_ne!(mcu.bus_read32(USBPD + 0x10) & 1, 0); // PWRSTAT VBUS 有效
    }
}
```

- [x] **Step 2: 运行确认失败**

Run: `./scripts/test.sh -p pulse-arm-cm --lib`
Expected: 编译错误（`usbpd` 字段不存在）或 FAIL（0x4001_4C00 等当前 unmapped）。

- [x] **Step 3: 新建 `periph/usbpd.rs`**（完整文件）

```rust
//! 虚拟 USB-PD 控制器（F469 FUSB302 风格寄存器子集）。
//!
//! 跨型号仿真超集：挂载于全部 F4 profile（CAP_USBPD），**非真实 F401/F411/F407 硅片外设**。
//! 无 NVIC 中断（真实 6 芯片无此向量）：仅状态位轮询。
//! 地址：0x5005_0400（F469 真实 USBPD 基址；本映射 DCMI 占 0x5005_0000..=03FF）。

/// 虚拟 USB-PD 控制器
#[derive(Debug, Clone)]
pub struct UsbPd {
    /// 0x00 控制/状态（CRST/CSTAT/SOP）
    pub creg: u32,
    /// 0x04 能力寄存器（bit0 = PD3.0 支持）
    pub capr: u32,
    /// 0x08 状态
    pub sts: u32,
    /// 0x0C 电源状态（原始）
    pub pwrst: u32,
    /// 0x10 电源状态（bit0 = VBUS 有效，由 set_vbus 驱动）
    pub pwrstat: u32,
    /// 0x14 PD 控制（bit0 = PD_START、bit1 = PD_OFF）
    pub pdcntl: u32,
    /// 0x18 PD 状态（bit0/1/2 = PD0/1/2_READY）
    pub pdcstat: u32,
    /// 0x1C 浪涌电流限值（写→读回）
    pub edc: u32,
    /// 0x20 消息 FIFO 状态
    pub recv: u32,
}

impl Default for UsbPd {
    fn default() -> Self {
        Self::new()
    }
}

impl UsbPd {
    pub fn new() -> Self {
        Self {
            creg: 0,
            capr: 0x0000_0001, // PD3.0 能力位
            sts: 0,
            pwrst: 0,
            pwrstat: 0,
            pdcntl: 0,
            pdcstat: 0,
            edc: 0,
            recv: 0,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new();
    }

    /// 测试/调试钩子：注入 VBUS 状态（bit0）
    pub fn set_vbus(&mut self, vbus: u32) {
        self.pwrstat = (self.pwrstat & !1) | (vbus & 1);
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.creg,
            0x04 => self.capr,
            0x08 => self.sts,
            0x0C => self.pwrst,
            0x10 => self.pwrstat,
            0x14 => self.pdcntl,
            0x18 => self.pdcstat,
            0x1C => self.edc,
            0x20 => self.recv,
            _ => 0,
        }
    }

    pub fn read32(&mut self, off: u32) -> u32 {
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32) {
        match off {
            0x00 => self.creg = val,
            0x08 => self.sts = val,
            0x0C => self.pwrst = val,
            0x14 => {
                self.pdcntl = val;
                if (val & 1) != 0 {
                    self.pdcstat |= 1; // PD_START → PD0_READY
                }
                if (val & (1 << 1)) != 0 {
                    self.pdcstat &= !0x7; // PD_OFF → 清 PD0/1/2_READY
                }
            }
            0x1C => self.edc = val,
            0x20 => self.recv = val,
            _ => {}
        }
    }
}
```

- [x] **Step 4: mod.rs 模块声明 + struct 字段 + 构造**

mod.rs 模块声明区加 `mod usbpd;`，`pub use` 区加 `pub use usbpd::UsbPd;`。

struct（`pub spi3: Spi,` L101 之后 / `pub i2s2ext` 之前）加：

```rust
    pub spi4: Spi,
    pub spi5: Spi,
```

（`pub i2c3: I2c1,` L93 之后）加：

```rust
    pub i2c4: I2c1,
    pub i2c5: I2c1,
```

（`pub dcmi: Dcmi,` L111 之后）加：

```rust
    pub usbpd: UsbPd,
```

`new_with_config` 初始化：
- `i2c3: I2c1::new_channel(variant, 3, i2c3_irq),`（L271）之后：

```rust
            i2c4: I2c1::new_channel(variant, 4, 72), // 虚拟超集：复用 I2C3 IRQ
            i2c5: I2c1::new_channel(variant, 5, 72),
```

- `spi3: Spi::new(2, 51),`（L279）之后：

```rust
            spi4: Spi::new(5, 51), // 虚拟超集：复用 SPI3 IRQ
            spi5: Spi::new(6, 51),
```

- `dcmi: Dcmi::new(),`（L289）之后：

```rust
            usbpd: UsbPd::new(),
```

- [x] **Step 5: helper 显式化**（mod.rs L850-896）

```rust
    fn i2c_ref(&self, idx: usize) -> &I2c1 {
        match idx {
            0 => &self.i2c1,
            1 => &self.i2c2,
            2 => &self.i2c3,
            3 => &self.i2c4,
            4 => &self.i2c5,
            _ => panic!("i2c index out of range"),
        }
    }

    fn i2c_mut(&mut self, idx: usize) -> &mut I2c1 {
        match idx {
            0 => &mut self.i2c1,
            1 => &mut self.i2c2,
            2 => &mut self.i2c3,
            3 => &mut self.i2c4,
            4 => &mut self.i2c5,
            _ => panic!("i2c index out of range"),
        }
    }
```

```rust
    fn spi_ref(&self, idx: usize) -> &Spi {
        match idx {
            0 => &self.spi1,
            1 => &self.spi2,
            2 => &self.spi3,
            3 => &self.spi4,
            4 => &self.spi5,
            _ => panic!("spi index out of range"),
        }
    }

    fn spi_mut(&mut self, idx: usize) -> &mut Spi {
        match idx {
            0 => &mut self.spi1,
            1 => &mut self.spi2,
            2 => &mut self.spi3,
            3 => &mut self.spi4,
            4 => &mut self.spi5,
            _ => panic!("spi index out of range"),
        }
    }
```

- [x] **Step 6: decode_addr F4 臂**（TimExt(2) 臂 L726 之后、Gpio 臂之前；USBPD 臂在 Dcmi 臂之后）

```rust
                0x4001_4C00..=0x4001_4CFF if caps & CAP_SPI4 != 0 => {
                    Some((PeriphTarget::Spi(3), addr - 0x4001_4C00))
                }
                0x4001_5000..=0x4001_50FF if caps & CAP_SPI5 != 0 => {
                    Some((PeriphTarget::Spi(4), addr - 0x4001_5000))
                }
                0x4001_5400..=0x4001_54FF if caps & CAP_I2C4 != 0 => {
                    Some((PeriphTarget::I2c(3), addr - 0x4001_5400))
                }
                0x4001_5800..=0x4001_58FF if caps & CAP_I2C5 != 0 => {
                    Some((PeriphTarget::I2c(4), addr - 0x4001_5800))
                }
                0x5005_0400..=0x5005_04FF if caps & CAP_USBPD != 0 => {
                    Some((PeriphTarget::UsbPd, addr - 0x5005_0400))
                }
```

PeriphTarget 枚举（`Exti,` L176 之前/之后任意）加：

```rust
    UsbPd,
```

- [x] **Step 7: peek32 / read32 / write32 臂**

peek32（`PeriphTarget::Dcmi => self.dcmi.peek32(off),` L964 之后）：

```rust
            PeriphTarget::UsbPd => self.usbpd.peek32(off),
```

read32（L1038 之后）：

```rust
            PeriphTarget::UsbPd => self.usbpd.read32(off),
```

write32（L1252 `PeriphTarget::Dcmi` 臂之后）：

```rust
            PeriphTarget::UsbPd => self.usbpd.write32(off, val),
```

write32 SPI 臂重构（L1198-1218）：`PeriphTarget::Spi(2) | PeriphTarget::Spi(_)` 改为显式 `Spi(2)`，新增：

```rust
            PeriphTarget::Spi(2) => {
                self.spi3
                    .write32(off, val, &mut self.nvic, events, cycle_offset);
                if off == 0x0C {
                    self.forward_spi_to_tft(3, val);
                }
            }
            PeriphTarget::Spi(3) => {
                // 虚拟 SPI4：不接 TFT 转发、不接 DMA 请求
                self.spi4
                    .write32(off, val, &mut self.nvic, events, cycle_offset);
            }
            PeriphTarget::Spi(4) => {
                // 虚拟 SPI5：不接 TFT 转发、不接 DMA 请求
                self.spi5
                    .write32(off, val, &mut self.nvic, events, cycle_offset);
            }
```

write32 I2C 臂重构（L1142-1153）：`I2c(_)` 改为显式 `I2c(2)`，新增：

```rust
            PeriphTarget::I2c(2) => {
                self.i2c3
                    .write32_with_irq(off, val, &mut self.nvic, events, cycle_offset)
            }
            PeriphTarget::I2c(3) => {
                self.i2c4
                    .write32_with_irq(off, val, &mut self.nvic, events, cycle_offset)
            }
            PeriphTarget::I2c(4) => {
                self.i2c5
                    .write32_with_irq(off, val, &mut self.nvic, events, cycle_offset)
            }
```

- [x] **Step 8: reset()**（mod.rs L341-343 i2c reset 区与 spi reset 区对应位置）

```rust
        self.i2c4.reset();
        self.i2c5.reset();
        self.spi4.reset();
        self.spi5.reset();
        self.usbpd.reset();
```

- [x] **Step 9: 运行测试**

Run: `./scripts/test.sh -p pulse-arm-cm --lib`
Expected: 全部 PASS（77 passed）。

- [x] **Step 10: 提交**

```bash
git add crates/pulse-arm-cm/src/periph/usbpd.rs crates/pulse-arm-cm/src/periph/mod.rs \
  crates/pulse-arm-cm/src/periph_tests.rs
git commit -m "feat(stm32): add virtual superset spi4/5, i2c4/5 and usb-pd for f4 profiles"
```

---

### Task 8: lib.rs re-export + 文档同步 + 全量回归

**Files:**
- Modify: `crates/pulse-arm-cm/src/lib.rs:10-13`
- Modify: `crates/pulse-arm-cm/src/profiles.rs`（6 个 description 字符串）
- Modify: `docs/multi-arch-design.md`（STM32 章节）
- Test: 全量回归

- [x] **Step 1: lib.rs re-export 补齐**

```rust
pub use profiles::{
    find_arm_cm_profile, ARM_CM_PROFILES, PROFILE_STM32F030, PROFILE_STM32F103C8T6,
    PROFILE_STM32F103ZET6, PROFILE_STM32F401CCU6, PROFILE_STM32F411CEU6, PROFILE_STM32F407ZET6,
};
```

- [x] **Step 2: profiles.rs description 更新**（仅改字符串，结构不变）

- PROFILE_STM32F030：不变（无新增外设）。
- PROFILE_STM32F103C8T6：结尾 `...FLASH/DBGMCU/UID)` → `...FLASH/DBGMCU/UID/LSE/CSS)`
- PROFILE_STM32F103ZET6：同上追加 `/LSE/CSS`
- PROFILE_STM32F401CCU6：结尾追加 `/TIM15-17/SPI4-5·I2C4-5·USBPD(仿真超集)/LSE/CSS`（即 `...DBGMCU/UID/TIM15-17/SPI4-5·I2C4-5·USBPD(仿真超集)/LSE/CSS)`）
- PROFILE_STM32F411CEU6：同 F401
- PROFILE_STM32F407ZET6：结尾追加 `/TIM15-17/SPI4-5·I2C4-5·USBPD(仿真超集)/P2P-DMA/LSE/CSS`

- [x] **Step 3: `docs/multi-arch-design.md` STM32 章节追加**

在 STM32 相关小节（RCC/外设描述附近）追加以下内容（按文档现有标题层级调整）：

```markdown
### STM32 caps 能力掩码与外设补全（2026-12）

- **caps 机制**：每个 ARM-CM profile 在 `ArmCmFeatures.caps`（u64）携带能力位（`pulse-arm-cm/src/periph/caps.rs`：CAP_ETH/DCMI/CAN/RNG/OTG_HS/FSMC/P2P/TIM15_17/SPI4/SPI5/I2C4/I2C5/USBPD/LSE/CSS）。`decode_addr` F4 分支按位门控，关闭的地址 unmapped（读 0、写丢弃）。F401/F411 因此不再响应真实硅片不存在的 ETH/DCMI/CAN/RNG/OTG-HS/FSMC 寄存器；CCM 仍由 `ccm_size` 内存侧门控。
- **TIM15/16/17**：全部 F4 profile 可用（IRQ73/74/75——项目虚拟映射空闲槽，29/30/31 已被 TIM3/TIM4/I2C1_EV 占用；16-bit 基础定时器，无 TRGO/DMA 路由），地址 0x4000_6C00/6D00/6E00（项目虚拟映射空闲槽）。
- **LSE/CSS**（F1/F4，F030 排除）：BDCR.LSEON 写 1 自动置位 LSERDY（沿用 RCC 自动置位就绪标志原则）；LSEDRIVE/LSECS/RTCSEL 保存不推导时钟。CSS 位为项目虚拟布局（CSSD=CR bit20、CSSM=CR bits[22:21]、NSSI=CR bit23 仅 F1）；`ArmCmMcu::simulate_hse_loss()` 为唯一触发路径：清 HSE 位、锁存 CSSD/NSSI、SWS 回退 HSI 并重推时钟树；CSSI 仅 F401/F411 pending（IRQ2），F407（slot2=TSC）与 F1 仅锁存。
- **ETH 虚拟 PHY**：完整 MII 寄存器组（PHY_BSCR=0x3140、BMSR=0x782D、PHYID1/2=0x88E1/0x5112（Marvell 88E1112）、ANAR=0x01E1、ANLPAR=0x0330、ANER=0x0001、其余 0），MDIO 读写路径不变。
- **P2P DMA**（仅 F407）：`p2pmd[i]` bits[3:0]=目标流号、bit4=EN；流 i TC 且 EN=1 且目标≠i → 自动启动目标流（要求目标已配置 ndtr>0），目标流不挂 HT/TC 中断。虚拟偏移 0x4002_60D0..0x4002_60EF（RM0090 无 P2PMD 寄存器）；单跳限制（目标流不再级联）；不限制真实流/通道组合。
- **虚拟超集（非真实硅片外设）**：SPI4/5（0x4001_4C00/5000）、I2C4/5（0x4001_5400/5800）、USB-PD（0x5005_0400，F469 基址）挂载于全部 F4 profile，作为跨型号仿真超集；SPI4/5 复用 SPI3 IRQ51、I2C4/5 复用 I2C3 IRQ72；不接 DMA 请求；USB-PD 无中断向量（PDCNTL.PD_START→PDCSTAT.PD0_READY、PD_OFF 回退、EDC 写读回、set_vbus 钩子驱动 PWRSTAT）。
```

- [x] **Step 4: 全量回归**

```bash
./scripts/verify.sh
./scripts/test.sh -p pulse-arm-cm --lib   # 期望 77 passed
cargo test -p pulse-core
pnpm test:web
```

Expected: 全绿。若 `verify.sh` 因 clippy/fmt 报错，`./scripts/verify.sh --fix` 后重跑。

- [x] **Step 5: 提交**

```bash
git add crates/pulse-arm-cm/src/lib.rs crates/pulse-arm-cm/src/profiles.rs docs/multi-arch-design.md
git commit -m "docs(stm32): document caps gating, virtual superset and completion details"
```

---

## 自检记录（Self-Review）

1. **Spec 覆盖**：§3.1 caps 位 → Task 1；§3.2 per-profile 配置 → Task 1 Step 6；§3.3 数据流（arch.rs/profiles/with_profile/decode_addr/门控关闭行为/CAN 联动）→ Task 2；§4.1 → Task 2；§4.2 → Task 3；§4.3 → Task 4；§4.4 → Task 5；§4.5 → Task 6（含偏移修正）；§4.6 → Task 7；§4.7 → Task 8 Step 1；§6 六个测试 → Task 2-7 Step 1 一一对应（测试名一致）；§7 文档 → Task 8 Step 2-3；§8 YAGNI 项均未实现；§9 风险均有对应缓解（编译器兜底/存量测试不依赖/先读 rcc.rs 位定义/全 6 profile 显式赋值）。
2. **占位符扫描**：无 TBD/TODO；每个代码步骤含完整代码。
3. **类型一致性**：`caps: u64` 贯穿 arch.rs/profiles.rs/mod.rs/rcc.rs；`CAP_*` 常量名与 caps.rs 一致；`Dma1P2p`/`UsbPd`/`Tim15/16/17` PeriphTarget 变体名与 decode/peek/read/write 臂一致；`simulate_hse_loss`/`set_vbus`/`p2p_link`/`p2p_quiet` 签名跨任务一致；decode_addr 参数顺序 (variant, gpio_len, has_fsmc, caps, addr) 在 4 处调用点统一。
4. **已知偏差**（已在「计划期修正」声明）：P2P 偏移 0x74→0xD0；CSS 位号锁定；cssi_irq 机制；虚拟超集 IRQ 复用（SPI4/5→51、I2C4/5→72）；P2P 单跳；TIM15/16/17 IRQ 29/30/31→76/74/75（项目向量冲突修正）。

## 后续演进与收敛记录（2026-12-22）

1. **新 5 系列扩展与门控修复**：在原有 6 款 STM32 基础上扩充 `STM32C031C6T6`、`STM32G071RBT6`、`STM32L476RGT6`、`STM32H743VIT6`、`STM32WB55RGV6`（共 11 款 STM32 / 28 款总型号），补齐 `L4`/`H7`/`WB` 的 `MPU`/`DWT`/`ITM`/`CoreDebug` 映射、`WB55` `USB_FS` 虚拟主机路由与 `TIM16`/`TIM17` IRQ 25/26，并将 `ADC.CHSELR` 判断统一收敛至 `uses_v2_comm()`。
2. **ARMv6-M 32 位白名单与异常收敛**：`F0`/`C0`/`G0` 强制执行 ARMv6-M 32 位白名单（仅 `BL`/`MRS`/`MSR`/`DSB`/`DMB`/`ISB`）及 `CBZ`/`CBNZ`/`IT`/`UDF` 非法指令升级；`SCB.VTOR` 在 `F0` 上严格实现 RAZ/WI，在 `C0`/`G0` 上保持可写；补齐 `active_exceptions`、`NVIC.IABR`、`SCB.SHCSR`、`ICSR.RETTOBASE`、`SCB.CCR` 写透传、`SVC` 屏蔽/优先级升级 HardFault 与 `UsageFault`（`UNDEFINSTR`/`INVPC`/`NOCP`/`DIVBYZERO`）独立分发/升级。
3. **H7 FPU 定位与 `caps` 校验**：明确 `STM32H743VIT6` 为 **单精度 FPU（FPv4-SP 兼容，不含 FPv5-DP 双精度）**，补齐 `MVFR2=0`，执行双精度指令触发 `UsageFault(UNDEFINSTR)`；移除未映射的 `CAP_FSMC` 并完成全 11 款 STM32 `caps`/FPU/MMIO 一致性测试。
4. **组合外设、裸机 C E2E 与 CLI 测试**：新增 5 个新系列组合外设测试、5 份新系列裸机 C 固件（合计 10 份 `tests/firmware/stm32/bin/*.bin`）、`cli_multi_arch` 5 系列 `run`/`disasm` 验证及 Web E2E 切换测试。