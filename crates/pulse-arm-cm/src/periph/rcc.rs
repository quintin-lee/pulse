use super::Stm32Variant;

/// 项目虚拟 CR 位布局（与芯片 RM 不完全一致，沿用 write_cr 自动置位约定）
pub const CR_HSEON: u32 = 1 << 16;
pub const CR_HSERDY: u32 = 1 << 17;
pub const CR_HSEBYP: u32 = 1 << 18;
/// CSS 安全系统位（虚拟扩展，位于空闲区 20..=23；不在 write_cr rdy_mask 内）
pub const CR_CSSD: u32 = 1 << 20;
pub const CR_CSSM: u32 = 0x3 << 21;
pub const CR_NSSI: u32 = 1 << 23; // 仅 F1 语义

/// RCC 推导出的实时总线时钟树（Hz）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClockTree {
    pub sysclk_hz: u32,
    pub hclk_hz: u32,
    pub pclk1_hz: u32,
    pub pclk2_hz: u32,
    pub tim1_hz: u32,
    pub tim2_hz: u32,
}

/// STM32F0/F1 (0x4002_1000) & STM32F4 (0x4002_3800) RCC：自动置位就绪标志与时钟切换响应位
#[derive(Debug, Clone)]
pub struct Rcc {
    pub variant: Stm32Variant,
    /// Profile 能力掩码（由 Stm32Peripherals.caps 注入；reset 后需重设）
    pub caps: u64,
    pub hse_hz: u32,
    pub hsi_hz: u32,
    pub clock_dirty: bool,
    pub strict_clock_gating: bool,
    pub cr: u32,
    pub pllcfgr: u32,
    pub cfgr: u32,
    pub cir: u32,
    pub apb2rstr: u32,
    pub apb1rstr: u32,
    pub ahb1rstr: u32,
    pub ahb2rstr: u32,
    pub ahb3rstr: u32,
    pub ahbenr: u32,
    pub ahb2enr: u32,
    pub ahb3enr: u32,
    pub apb2enr: u32,
    pub apb1enr: u32,
    pub bdcr: u32,
    pub csr: u32,
    pub ahbrstr: u32,
    pub cfgr2: u32,
    pub cfgr3: u32,
    pub cr2: u32,
}

impl Rcc {
    pub fn new(variant: Stm32Variant) -> Self {
        Self {
            variant,
            caps: 0,
            hse_hz: 8_000_000,
            hsi_hz: if variant == Stm32Variant::H7 {
                64_000_000
            } else if matches!(
                variant,
                Stm32Variant::F4 | Stm32Variant::G0 | Stm32Variant::L4 | Stm32Variant::Wb
            ) {
                16_000_000
            } else if variant == Stm32Variant::C0 {
                48_000_000
            } else {
                8_000_000
            },
            clock_dirty: false,
            strict_clock_gating: false,
            cr: 0x0000_0083, // HSION + HSIRDY
            pllcfgr: 0x2400_3010,
            cfgr: 0,
            cir: 0,
            apb2rstr: 0,
            apb1rstr: 0,
            ahb1rstr: 0,
            ahb2rstr: 0,
            ahb3rstr: 0,
            ahbenr: if variant == Stm32Variant::F4 {
                0x0010_0000 // CCMDATARAMEN
            } else {
                0x0000_0014
            },
            ahb2enr: 0,
            ahb3enr: 0,
            apb2enr: 0,
            apb1enr: 0,
            bdcr: 0,
            csr: 0x0C00_0000,
            ahbrstr: 0,
            cfgr2: 0,
            cfgr3: 0,
            cr2: 0x0000_0080,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new(self.variant);
    }

    pub fn take_clock_dirty(&mut self) -> bool {
        let dirty = self.clock_dirty;
        self.clock_dirty = false;
        dirty
    }

    #[inline]
    fn ahb_div(hpre: u32) -> u32 {
        match hpre {
            0..=7 => 1,
            8 => 2,
            9 => 4,
            10 => 8,
            11 => 16,
            12 => 64,
            13 => 128,
            14 => 256,
            _ => 512,
        }
    }

    #[inline]
    fn apb_div(ppre: u32) -> u32 {
        match ppre {
            0..=3 => 1,
            4 => 2,
            5 => 4,
            6 => 8,
            _ => 16,
        }
    }

    pub fn clock_tree(&self) -> ClockTree {
        let sw = self.cfgr & 0x03;
        match self.variant {
            Stm32Variant::F4 | Stm32Variant::H7 => {
                let pllm = (self.pllcfgr & 0x3F).max(1);
                let plln = ((self.pllcfgr >> 6) & 0x1FF).max(1);
                let pllp = (((self.pllcfgr >> 16) & 0x03) + 1) * 2;
                let pll_src = if (self.pllcfgr & (1 << 22)) != 0 {
                    self.hse_hz
                } else {
                    self.hsi_hz
                };
                let pllclk = ((pll_src as u64) * (plln as u64) / ((pllm as u64) * (pllp as u64)))
                    .max(1) as u32;
                let sysclk_hz = match sw {
                    1 => self.hse_hz,
                    2 => pllclk,
                    _ => self.hsi_hz,
                }
                .max(1);
                let hclk_hz = (sysclk_hz / Self::ahb_div((self.cfgr >> 4) & 0x0F)).max(1);
                let p1_div = Self::apb_div((self.cfgr >> 10) & 0x07);
                let p2_div = Self::apb_div((self.cfgr >> 13) & 0x07);
                let pclk1_hz = (hclk_hz / p1_div).max(1);
                let pclk2_hz = (hclk_hz / p2_div).max(1);
                let tim1_hz = if p1_div == 1 {
                    pclk1_hz
                } else {
                    pclk1_hz.saturating_mul(2)
                };
                let tim2_hz = if p2_div == 1 {
                    pclk2_hz
                } else {
                    pclk2_hz.saturating_mul(2)
                };
                ClockTree {
                    sysclk_hz,
                    hclk_hz,
                    pclk1_hz,
                    pclk2_hz,
                    tim1_hz,
                    tim2_hz,
                }
            }
            Stm32Variant::F1 => {
                let pll_src = if (self.cfgr & (1 << 16)) != 0 {
                    if (self.cfgr & (1 << 17)) != 0 {
                        self.hse_hz / 2
                    } else {
                        self.hse_hz
                    }
                } else {
                    self.hsi_hz / 2
                };
                let pllmul = (((self.cfgr >> 18) & 0x0F) + 2).min(16);
                let pllclk = pll_src.saturating_mul(pllmul).max(1);
                let sysclk_hz = match sw {
                    1 => self.hse_hz,
                    2 => pllclk,
                    _ => self.hsi_hz,
                }
                .max(1);
                let hclk_hz = (sysclk_hz / Self::ahb_div((self.cfgr >> 4) & 0x0F)).max(1);
                let p1_div = Self::apb_div((self.cfgr >> 8) & 0x07);
                let p2_div = Self::apb_div((self.cfgr >> 11) & 0x07);
                let pclk1_hz = (hclk_hz / p1_div).max(1);
                let pclk2_hz = (hclk_hz / p2_div).max(1);
                let tim1_hz = if p1_div == 1 {
                    pclk1_hz
                } else {
                    pclk1_hz.saturating_mul(2)
                };
                let tim2_hz = if p2_div == 1 {
                    pclk2_hz
                } else {
                    pclk2_hz.saturating_mul(2)
                };
                ClockTree {
                    sysclk_hz,
                    hclk_hz,
                    pclk1_hz,
                    pclk2_hz,
                    tim1_hz,
                    tim2_hz,
                }
            }
            Stm32Variant::F0
            | Stm32Variant::C0
            | Stm32Variant::G0
            | Stm32Variant::L4
            | Stm32Variant::Wb => {
                let prediv = (self.cfgr2 & 0x0F) + 1;
                let pll_src = if (self.cfgr & (1 << 16)) != 0 {
                    self.hse_hz / prediv
                } else {
                    self.hsi_hz / 2
                };
                let pllmul = (((self.cfgr >> 18) & 0x0F) + 2).min(16);
                let pllclk = pll_src.saturating_mul(pllmul).max(1);
                let sysclk_hz = match sw {
                    1 => self.hse_hz,
                    2 => pllclk,
                    _ => self.hsi_hz,
                }
                .max(1);
                let hclk_hz = (sysclk_hz / Self::ahb_div((self.cfgr >> 4) & 0x0F)).max(1);
                let p_div = Self::apb_div((self.cfgr >> 8) & 0x07);
                let pclk1_hz = (hclk_hz / p_div).max(1);
                let tim1_hz = if p_div == 1 {
                    pclk1_hz
                } else {
                    pclk1_hz.saturating_mul(2)
                };
                ClockTree {
                    sysclk_hz,
                    hclk_hz,
                    pclk1_hz,
                    pclk2_hz: pclk1_hz,
                    tim1_hz,
                    tim2_hz: tim1_hz,
                }
            }
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        if self.variant.uses_f4_rcc_layout() {
            return match off {
                0x00 => self.cr,
                0x04 => self.pllcfgr,
                0x08 => self.cfgr,
                0x0C => self.cir,
                0x10 => self.ahb1rstr,
                0x14 => self.ahb2rstr,
                0x18 => self.ahb3rstr,
                0x20 => self.apb1rstr,
                0x24 => self.apb2rstr,
                0x30 => self.ahbenr,
                0x34 => self.ahb2enr,
                0x38 => self.ahb3enr,
                0x40 => self.apb1enr,
                0x44 => self.apb2enr,
                0x70 => self.bdcr,
                0x74 => self.csr,
                _ => 0,
            };
        }
        match off {
            0x00 => self.cr,
            0x04 => self.cfgr,
            0x08 => self.cir,
            0x0C => self.apb2rstr,
            0x10 => self.apb1rstr,
            0x14 => self.ahbenr,
            0x18 => self.apb2enr,
            0x1C => self.apb1enr,
            0x20 => self.bdcr,
            0x24 => self.csr,
            0x28 => self.ahbrstr,
            0x2C => self.cfgr2,
            0x30 => self.cfgr3,
            0x34 => self.cr2,
            _ => 0,
        }
    }

    fn write_cr(&mut self, val: u32, with_plli2s: bool) {
        let rdy_mask = if with_plli2s {
            0x0A02_0002
        } else {
            0x0202_0002
        };
        let mut cr = (self.cr & rdy_mask) | (val & !rdy_mask);
        for (en, rdy) in [(0, 1), (16, 17), (24, 25)] {
            if (val & (1 << en)) != 0 {
                cr |= 1 << rdy;
            } else {
                cr &= !(1 << rdy);
            }
        }
        if with_plli2s {
            if (val & (1 << 26)) != 0 {
                cr |= 1 << 27;
            } else {
                cr &= !(1 << 27);
            }
        }
        self.cr = cr;
    }

    pub fn write32(&mut self, off: u32, val: u32) {
        if self.variant.uses_f4_rcc_layout() {
            match off {
                0x00 => self.write_cr(val, true),
                0x04 => {
                    self.pllcfgr = val;
                    self.clock_dirty = true;
                }
                0x08 => {
                    let sw = val & 0x03;
                    self.cfgr = (val & !0x0C) | (sw << 2);
                    self.clock_dirty = true;
                }
                0x0C => self.cir = val,
                0x10 => self.ahb1rstr = val,
                0x14 => self.ahb2rstr = val,
                0x18 => self.ahb3rstr = val,
                0x20 => self.apb1rstr = val,
                0x24 => self.apb2rstr = val,
                0x30 => self.ahbenr = val,
                0x34 => self.ahb2enr = val,
                0x38 => self.ahb3enr = val,
                0x40 => self.apb1enr = val,
                0x44 => self.apb2enr = val,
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
                0x74 => {
                    let mut c = val & !0xFF00_0000;
                    if (val & (1 << 24)) == 0 {
                        c |= self.csr & 0xFE00_0000;
                    }
                    if (val & 1) != 0 {
                        c |= 1 << 1;
                    }
                    self.csr = c;
                }
                _ => {}
            }
            return;
        }
        match off {
            0x00 => self.write_cr(val, false),
            0x04 => {
                let sw = val & 0x03;
                self.cfgr = (val & !0x0C) | (sw << 2); // SWS mirrors SW
                self.clock_dirty = true;
            }
            0x08 => self.cir = val,
            0x0C => self.apb2rstr = val,
            0x10 => self.apb1rstr = val,
            0x14 => self.ahbenr = val,
            0x18 => self.apb2enr = val,
            0x1C => self.apb1enr = val,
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
            0x24 => {
                let mut c = val & !0xFF00_0000;
                if (val & (1 << 24)) == 0 {
                    c |= self.csr & 0xFE00_0000;
                }
                if (val & 1) != 0 {
                    c |= 1 << 1;
                }
                self.csr = c;
            }
            0x28 => self.ahbrstr = val,
            0x2C => {
                self.cfgr2 = val;
                self.clock_dirty = true;
            }
            0x30 => self.cfgr3 = val,
            0x34 => {
                let mut c = val;
                if (val & 1) != 0 {
                    c |= 1 << 1;
                }
                self.cr2 = c;
            }
            _ => {}
        }
    }
}

impl Default for Rcc {
    fn default() -> Self {
        Self::new(Stm32Variant::F0)
    }
}
