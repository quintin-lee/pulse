use super::Stm32Variant;

/// STM32F0/F1 (0x4002_1000) & STM32F4 (0x4002_3800) RCC：自动置位就绪标志与时钟切换响应位
#[derive(Debug, Clone)]
pub struct Rcc {
    pub variant: Stm32Variant,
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

    pub fn read32(&self, off: u32) -> u32 {
        if self.variant == Stm32Variant::F4 {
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
        if self.variant == Stm32Variant::F4 {
            match off {
                0x00 => self.write_cr(val, true),
                0x04 => self.pllcfgr = val,
                0x08 => {
                    let sw = val & 0x03;
                    self.cfgr = (val & !0x0C) | (sw << 2);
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
            0x2C => self.cfgr2 = val,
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
