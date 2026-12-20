use std::collections::VecDeque;

use pulse_core::arch::PinLevel;
use pulse_core::events::{EventKind, EventV2Buffer};
use pulse_core::i2c_bus::I2cSlaveBus;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stm32Variant {
    F0,
    F1,
    F4,
}

/// SysTick (0xE000_E010..=0xE000_E01F)
#[derive(Debug, Clone)]
pub struct SysTick {
    pub csr: u32, // bit0=ENABLE, bit1=TICKINT, bit2=CLKSOURCE, bit16=COUNTFLAG
    pub rvr: u32, // 24-bit reload
    pub cvr: u32, // 24-bit current value
    pub calib: u32,
    pub last_sync: u64,
}

impl SysTick {
    pub fn new(clock_hz: u32) -> Self {
        Self {
            csr: 0x0000_0004, // CLKSOURCE = CPU clock
            rvr: 0,
            cvr: 0,
            calib: (clock_hz / 100).min(0x00FF_FFFF),
            last_sync: 0,
        }
    }

    pub fn reset(&mut self, clock_hz: u32) {
        *self = Self::new(clock_hz);
    }

    #[inline(always)]
    fn div(&self) -> u64 {
        if (self.csr & 0x04) != 0 {
            1
        } else {
            8
        }
    }

    /// 惰性同步计数器到 `now`，返回是否需要触发 SysTick 异常 (exc=15)
    pub fn sync(&mut self, now: u64) -> bool {
        let elapsed_cycles = now.saturating_sub(self.last_sync);
        self.last_sync = now;
        if (self.csr & 0x01) == 0 || self.rvr == 0 {
            return false;
        }
        let ticks = elapsed_cycles / self.div();
        self.last_sync -= elapsed_cycles % self.div();
        if ticks == 0 {
            return false;
        }
        let period = (self.rvr & 0x00FF_FFFF) as u64 + 1;
        let cur = if self.cvr == 0 {
            period
        } else {
            self.cvr as u64
        };
        if ticks >= cur {
            let rem = (ticks - cur) % period;
            let new_cvr = if rem == 0 {
                period - 1
            } else {
                period - 1 - rem
            };
            self.cvr = (new_cvr & 0x00FF_FFFF) as u32;
            self.csr |= 1 << 16; // COUNTFLAG
            (self.csr & 0x02) != 0
        } else {
            self.cvr = (cur - ticks) as u32;
            false
        }
    }

    pub fn next_deadline(&self, now: u64) -> u64 {
        if (self.csr & 0x01) == 0 || self.rvr == 0 {
            return u64::MAX;
        }
        let period = (self.rvr & 0x00FF_FFFF) as u64 + 1;
        let cur = if self.cvr == 0 {
            period
        } else {
            self.cvr as u64
        };
        now.saturating_add(cur.saturating_mul(self.div()))
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.csr,
            0x04 => self.rvr,
            0x08 => self.cvr,
            0x0C => self.calib,
            _ => 0,
        }
    }

    pub fn read32(&mut self, off: u32, now: u64, scb: &mut Scb) -> u32 {
        if self.sync(now) {
            scb.pend_systick();
        }
        match off {
            0x00 => {
                let v = self.csr;
                self.csr &= !(1 << 16);
                v
            }
            0x04 => self.rvr,
            0x08 => self.cvr,
            0x0C => self.calib,
            _ => 0,
        }
    }

    pub fn write32(&mut self, off: u32, val: u32, now: u64, scb: &mut Scb) {
        if self.sync(now) {
            scb.pend_systick();
        }
        match off {
            0x00 => {
                let prev_enable = (self.csr & 0x01) != 0;
                self.csr = (self.csr & (1 << 16)) | (val & 0x07);
                if !prev_enable && (val & 0x01) != 0 {
                    self.last_sync = now;
                }
            }
            0x04 => self.rvr = val & 0x00FF_FFFF,
            0x08 => {
                self.cvr = 0;
                self.csr &= !(1 << 16);
                self.last_sync = now;
            }
            _ => {}
        }
    }
}

/// NVIC (最多 96 外部中断，IRQ 0..95 -> Exception 16..111，兼容 STM32F0/F1/F4)
#[derive(Debug, Clone)]
pub struct Nvic {
    pub iser: [u32; 3],
    pub ispr: [u32; 3],
    pub iabr: [u32; 3],
    pub ipr: [u32; 24],
}

impl Nvic {
    pub fn new() -> Self {
        Self {
            iser: [0; 3],
            ispr: [0; 3],
            iabr: [0; 3],
            ipr: [0; 24],
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new();
    }

    #[inline(always)]
    pub fn pend(&mut self, irq: u8) {
        if irq < 96 {
            self.ispr[(irq >> 5) as usize] |= 1u32 << (irq & 31);
        }
    }

    #[inline(always)]
    pub fn clear_pend(&mut self, irq: u8) {
        if irq < 96 {
            self.ispr[(irq >> 5) as usize] &= !(1u32 << (irq & 31));
        }
    }

    #[inline(always)]
    pub fn set_active(&mut self, irq: u8, active: bool) {
        if irq < 96 {
            let word = (irq >> 5) as usize;
            let mask = 1u32 << (irq & 31);
            if active {
                self.iabr[word] |= mask;
            } else {
                self.iabr[word] &= !mask;
            }
        }
    }

    pub fn irq_priority(&self, irq: u8) -> u8 {
        if irq >= 96 {
            return 255;
        }
        let reg = self.ipr[(irq >> 2) as usize];
        let shift = (irq & 3) * 8;
        ((reg >> shift) & 0xF0) as u8
    }

    pub fn read32(&self, off: u32) -> u32 {
        match off {
            0x000..=0x008 => self.iser[(off >> 2) as usize],
            0x080..=0x088 => self.iser[((off - 0x080) >> 2) as usize],
            0x100..=0x108 => self.ispr[((off - 0x100) >> 2) as usize],
            0x180..=0x188 => self.ispr[((off - 0x180) >> 2) as usize],
            0x200..=0x208 => self.iabr[((off - 0x200) >> 2) as usize],
            0x300..=0x35C => self.ipr[((off - 0x300) >> 2) as usize],
            _ => 0,
        }
    }

    pub fn write32(&mut self, off: u32, val: u32) {
        match off {
            0x000..=0x008 => self.iser[(off >> 2) as usize] |= val,
            0x080..=0x088 => self.iser[((off - 0x080) >> 2) as usize] &= !val,
            0x100..=0x108 => self.ispr[((off - 0x100) >> 2) as usize] |= val,
            0x180..=0x188 => self.ispr[((off - 0x180) >> 2) as usize] &= !val,
            0x300..=0x35C => {
                let idx = ((off - 0x300) >> 2) as usize;
                self.ipr[idx] = val & 0xF0F0_F0F0;
            }
            _ => {}
        }
    }
}

impl Default for Nvic {
    fn default() -> Self {
        Self::new()
    }
}

/// System Control Block (0xE000_ED00..=0xE000_ED8F)
#[derive(Debug, Clone)]
pub struct Scb {
    pub variant: Stm32Variant,
    pub cpuid: u32,
    pub icsr: u32,
    pub vtor: u32,
    pub aircr: u32,
    pub scr: u32,
    pub ccr: u32,
    pub shpr1: u32,
    pub shpr2: u32,
    pub shpr3: u32,
    pub cpacr: u32,
    pub fpccr: u32,
    pub fpcar: u32,
    pub fpdscr: u32,
    pub sysreset_requested: bool,
}

impl Scb {
    pub fn new(flash_base: u32, variant: Stm32Variant) -> Self {
        let cpuid = match variant {
            Stm32Variant::F0 => 0x410C_C200, // Cortex-M0 r0p0
            Stm32Variant::F1 => 0x411F_C231, // Cortex-M3 r1p1
            Stm32Variant::F4 => 0x410F_C241, // Cortex-M4 r0p1
        };
        let fpccr = if variant == Stm32Variant::F4 {
            0xC000_0000 // ASPEN | LSPEN
        } else {
            0
        };
        Self {
            variant,
            cpuid,
            icsr: 0,
            vtor: flash_base,
            aircr: 0xFA05_0000,
            scr: 0,
            ccr: 0x0000_0204,
            shpr1: 0,
            shpr2: 0,
            shpr3: 0,
            cpacr: 0,
            fpccr,
            fpcar: 0,
            fpdscr: 0,
            sysreset_requested: false,
        }
    }

    #[inline(always)]
    pub fn fpu_enabled(&self) -> bool {
        self.variant == Stm32Variant::F4 && ((self.cpacr >> 20) & 0x0F) == 0x0F
    }

    pub fn read_fpu_sysreg(&self, off: u32) -> u32 {
        if self.variant != Stm32Variant::F4 {
            return 0;
        }
        match off {
            0x04 => self.fpccr,
            0x08 => self.fpcar,
            0x0C => self.fpdscr,
            0x10 => 0x1011_0021, // MVFR0: FPv4-SP single-precision + sqrt + divide
            0x14 => 0x1100_0011, // MVFR1: FtZ, DNaN, FP fused MAC, HPFP
            _ => 0,
        }
    }

    pub fn write_fpu_sysreg(&mut self, off: u32, val: u32) {
        if self.variant != Stm32Variant::F4 {
            return;
        }
        match off {
            0x04 => self.fpccr = val & 0xC000_01FF,
            0x08 => self.fpcar = val & !0x07,
            0x0C => self.fpdscr = val & 0x07C0_0000,
            _ => {}
        }
    }

    pub fn reset(&mut self, flash_base: u32) {
        *self = Self::new(flash_base, self.variant);
    }

    pub fn pend_systick(&mut self) {
        self.icsr |= 1 << 26;
    }

    pub fn pend_pendsv(&mut self) {
        self.icsr |= 1 << 28;
    }

    pub fn read32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.cpuid,
            0x04 => self.icsr,
            0x08 => self.vtor,
            0x0C => 0xFA05_0000 | (self.aircr & 0xFFFF),
            0x10 => self.scr,
            0x14 => self.ccr,
            0x18 => self.shpr1,
            0x1C => self.shpr2,
            0x20 => self.shpr3,
            0x88 => self.cpacr,
            _ => 0,
        }
    }

    pub fn write32(&mut self, off: u32, val: u32) {
        match off {
            0x04 => {
                if (val & (1 << 28)) != 0 {
                    self.icsr |= 1 << 28;
                }
                if (val & (1 << 27)) != 0 {
                    self.icsr &= !(1 << 28);
                }
                if (val & (1 << 26)) != 0 {
                    self.icsr |= 1 << 26;
                }
                if (val & (1 << 25)) != 0 {
                    self.icsr &= !(1 << 26);
                }
            }
            0x08 => self.vtor = val & !0x7F,
            0x0C => {
                if (val >> 16) == 0x05FA {
                    if (val & 0x04) != 0 {
                        self.sysreset_requested = true;
                    }
                    self.aircr = val;
                }
            }
            0x10 => self.scr = val & 0x1E,
            0x18 => self.shpr1 = val,
            0x1C => self.shpr2 = val & 0xF000_0000,
            0x20 => self.shpr3 = val & 0xF0F0_0000,
            0x88 => self.cpacr = val & 0x00F0_0000,
            _ => {}
        }
    }
}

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

/// STM32 GPIO Bank（同时支持 F0 `MODER` 与 F1 `CRL`/`CRH` 双寄存器布局）
#[derive(Debug, Clone)]
pub struct GpioBank {
    pub bank_idx: u8,
    pub variant: Stm32Variant,
    // F0 registers
    pub moder: u32,
    pub otyper: u32,
    pub ospeedr: u32,
    pub pupdr: u32,
    pub afrl: u32,
    pub afrh: u32,
    // F1 registers
    pub crl: u32,
    pub crh: u32,
    // Shared registers
    pub odr: u32,
    pub lckr: u32,
    pub external_driven: u16,
    pub external_val: u16,
    pub last_pins: u16,
}

impl GpioBank {
    pub fn new(bank_idx: u8, variant: Stm32Variant) -> Self {
        let (moder, pupdr) = match (variant, bank_idx) {
            (Stm32Variant::F4, 0) => (0xA800_0000, 0x6400_0000),
            (Stm32Variant::F4, 1) => (0x0000_0280, 0x0000_0100),
            (Stm32Variant::F0, 0) => (0x2800_0000, 0x2400_0000),
            _ => (0, 0),
        };
        Self {
            bank_idx,
            variant,
            moder,
            otyper: 0,
            ospeedr: 0,
            pupdr,
            afrl: 0,
            afrh: 0,
            crl: 0x4444_4444,
            crh: 0x4444_4444,
            odr: 0,
            lckr: 0,
            external_driven: 0,
            external_val: 0,
            last_pins: 0,
        }
    }

    pub fn reset(&mut self) {
        let ext_d = self.external_driven;
        let ext_v = self.external_val;
        *self = Self::new(self.bank_idx, self.variant);
        self.external_driven = ext_d;
        self.external_val = ext_v;
        self.last_pins = self.compute_pins();
    }

    #[inline(always)]
    fn f1_mode_cnf(&self, bit: u32) -> (u32, u32) {
        let word = if bit < 8 { self.crl } else { self.crh };
        let shift = (bit & 7) * 4;
        let nibble = (word >> shift) & 0x0F;
        (nibble & 0x03, (nibble >> 2) & 0x03)
    }

    pub fn dir_mask(&self) -> u16 {
        let mut mask = 0u16;
        for bit in 0..16 {
            let is_out = match self.variant {
                Stm32Variant::F0 | Stm32Variant::F4 => {
                    let mode = (self.moder >> (bit * 2)) & 0x03;
                    mode == 1 || mode == 2
                }
                Stm32Variant::F1 => self.f1_mode_cnf(bit).0 != 0,
            };
            if is_out {
                mask |= 1u16 << bit;
            }
        }
        mask
    }

    pub fn compute_pins(&self) -> u16 {
        let mut pins = 0u16;
        for bit in 0..16 {
            let bit_mask = 1u16 << bit;
            let out_bit = ((self.odr as u16) & bit_mask) != 0;
            let ext_driven = (self.external_driven & bit_mask) != 0;
            let ext_high = (self.external_val & bit_mask) != 0;

            let level = match self.variant {
                Stm32Variant::F0 | Stm32Variant::F4 => {
                    let mode = (self.moder >> (bit * 2)) & 0x03;
                    let pupd = (self.pupdr >> (bit * 2)) & 0x03;
                    match mode {
                        1 | 2 => {
                            let open_drain = ((self.otyper as u16) & bit_mask) != 0;
                            if open_drain && out_bit {
                                if ext_driven {
                                    ext_high
                                } else {
                                    pupd == 1
                                }
                            } else if open_drain && !out_bit {
                                false
                            } else {
                                out_bit
                            }
                        }
                        _ => {
                            if ext_driven {
                                ext_high
                            } else {
                                pupd == 1
                            }
                        }
                    }
                }
                Stm32Variant::F1 => {
                    let (mode, cnf) = self.f1_mode_cnf(bit);
                    if mode != 0 {
                        // Output: cnf bit0 == 1 means open-drain
                        let open_drain = (cnf & 1) != 0;
                        if open_drain && out_bit {
                            !ext_driven || ext_high
                        } else if open_drain && !out_bit {
                            false
                        } else {
                            out_bit
                        }
                    } else if ext_driven {
                        ext_high
                    } else if cnf == 2 {
                        // Input pull-up (ODR=1) / pull-down (ODR=0)
                        out_bit
                    } else {
                        false
                    }
                }
            };
            if level {
                pins |= bit_mask;
            }
        }
        pins
    }

    fn emit_pin_diff(&mut self, events: &mut EventV2Buffer, cycle_offset: u32) {
        let next = self.compute_pins();
        let diff = next ^ self.last_pins;
        if diff != 0 {
            for bit in 0..16u16 {
                let m = 1u16 << bit;
                if (diff & m) != 0 {
                    let level = ((next & m) != 0) as u32;
                    let pin_id = (self.bank_idx as u16) * 16 + bit;
                    events.push(
                        cycle_offset,
                        EventKind::PinChange,
                        self.bank_idx,
                        pin_id,
                        level,
                    );
                }
            }
            self.last_pins = next;
        }
    }

    pub fn set_pin_input(
        &mut self,
        bit: u8,
        level: PinLevel,
        events: &mut EventV2Buffer,
        cycle_offset: u32,
    ) {
        if bit >= 16 {
            return;
        }
        let m = 1u16 << bit;
        match level {
            PinLevel::Low => {
                self.external_driven |= m;
                self.external_val &= !m;
            }
            PinLevel::High => {
                self.external_driven |= m;
                self.external_val |= m;
            }
            PinLevel::Floating => {
                self.external_driven &= !m;
            }
            PinLevel::Analog(mv) => {
                self.external_driven |= m;
                if mv >= 1650 {
                    self.external_val |= m;
                } else {
                    self.external_val &= !m;
                }
            }
        }
        self.emit_pin_diff(events, cycle_offset);
    }

    pub fn read32(&self, off: u32) -> u32 {
        match self.variant {
            Stm32Variant::F0 | Stm32Variant::F4 => match off {
                0x00 => self.moder,
                0x04 => self.otyper,
                0x08 => self.ospeedr,
                0x0C => self.pupdr,
                0x10 => self.compute_pins() as u32,
                0x14 => self.odr,
                0x18 => 0,
                0x1C => self.lckr,
                0x20 => self.afrl,
                0x24 => self.afrh,
                0x28 => 0,
                _ => 0,
            },
            Stm32Variant::F1 => match off {
                0x00 => self.crl,
                0x04 => self.crh,
                0x08 => self.compute_pins() as u32,
                0x0C => self.odr,
                0x10 => 0,
                0x14 => 0,
                0x18 => self.lckr,
                _ => 0,
            },
        }
    }

    pub fn write32(&mut self, off: u32, val: u32, events: &mut EventV2Buffer, cycle_offset: u32) {
        match self.variant {
            Stm32Variant::F0 | Stm32Variant::F4 => match off {
                0x00 => self.moder = val,
                0x04 => self.otyper = val & 0xFFFF,
                0x08 => self.ospeedr = val,
                0x0C => self.pupdr = val,
                0x14 => self.odr = val & 0xFFFF,
                0x18 => {
                    let set_mask = val & 0xFFFF;
                    let reset_mask = (val >> 16) & 0xFFFF;
                    self.odr = (self.odr & !reset_mask) | set_mask;
                }
                0x1C => self.lckr = val,
                0x20 => self.afrl = val,
                0x24 => self.afrh = val,
                0x28 if self.variant == Stm32Variant::F0 => self.odr &= !(val & 0xFFFF),
                _ => {}
            },
            Stm32Variant::F1 => match off {
                0x00 => self.crl = val,
                0x04 => self.crh = val,
                0x0C => self.odr = val & 0xFFFF,
                0x10 => {
                    let set_mask = val & 0xFFFF;
                    let reset_mask = (val >> 16) & 0xFFFF;
                    self.odr = (self.odr & !reset_mask) | set_mask;
                }
                0x14 => self.odr &= !(val & 0xFFFF),
                0x18 => self.lckr = val,
                _ => {}
            },
        }
        self.emit_pin_diff(events, cycle_offset);
    }
}

/// STM32F0 (`CR1/ISR/RDR/TDR`) & STM32F1 (`SR/DR/BRR/CR1`) USART
#[derive(Debug, Clone)]
pub struct Usart {
    pub channel: u8,
    pub irq_num: u8,
    pub variant: Stm32Variant,
    pub cr1: u32,
    pub cr2: u32,
    pub cr3: u32,
    pub brr: u32,
    pub gtpr: u32,
    pub isr: u32,
    pub rx_fifo: VecDeque<u8>,
}

impl Usart {
    pub fn new(channel: u8, irq_num: u8, variant: Stm32Variant) -> Self {
        Self {
            channel,
            irq_num,
            variant,
            cr1: 0,
            cr2: 0,
            cr3: 0,
            brr: 0,
            gtpr: 0,
            isr: (1 << 7) | (1 << 6) | (1 << 21) | (1 << 22),
            rx_fifo: VecDeque::new(),
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new(self.channel, self.irq_num, self.variant);
    }

    pub fn inject_rx(&mut self, byte: u8, nvic: &mut Nvic) -> bool {
        if self.rx_fifo.len() >= 64 {
            return false;
        }
        self.rx_fifo.push_back(byte);
        self.isr |= 1 << 5; // RXNE
        if (self.cr1 & (1 << 5)) != 0 {
            nvic.pend(self.irq_num);
        }
        true
    }

    fn pop_rx(&mut self) -> u32 {
        let b = self.rx_fifo.pop_front().unwrap_or(0);
        if self.rx_fifo.is_empty() {
            self.isr &= !(1 << 5);
        }
        b as u32
    }

    fn push_tx(
        &mut self,
        val: u32,
        nvic: &mut Nvic,
        events: &mut EventV2Buffer,
        cycle_offset: u32,
    ) {
        let byte = (val & 0xFF) as u8;
        events.push(
            cycle_offset,
            EventKind::UartTx,
            self.channel,
            0,
            byte as u32,
        );
        self.isr |= (1 << 7) | (1 << 6);
        if (self.cr1 & ((1 << 7) | (1 << 6))) != 0 {
            nvic.pend(self.irq_num);
        }
    }

    pub fn peek32(&self, off: u32) -> u32 {
        let rx_front = self.rx_fifo.front().copied().unwrap_or(0) as u32;
        match self.variant {
            Stm32Variant::F0 => match off {
                0x00 => self.cr1,
                0x04 => self.cr2,
                0x08 => self.cr3,
                0x0C => self.brr,
                0x1C => self.isr,
                0x24 => rx_front,
                _ => 0,
            },
            Stm32Variant::F1 | Stm32Variant::F4 => match off {
                0x00 => self.isr & 0x3FF,
                0x04 => rx_front,
                0x08 => self.brr,
                0x0C => self.cr1,
                0x10 => self.cr2,
                0x14 => self.cr3,
                0x18 => self.gtpr,
                _ => 0,
            },
        }
    }

    pub fn read32(&mut self, off: u32) -> u32 {
        match self.variant {
            Stm32Variant::F0 => match off {
                0x00 => self.cr1,
                0x04 => self.cr2,
                0x08 => self.cr3,
                0x0C => self.brr,
                0x1C => self.isr,
                0x24 => self.pop_rx(),
                _ => 0,
            },
            Stm32Variant::F1 | Stm32Variant::F4 => match off {
                0x00 => self.isr & 0x3FF, // SR
                0x04 => self.pop_rx(),    // DR
                0x08 => self.brr,
                0x0C => self.cr1,
                0x10 => self.cr2,
                0x14 => self.cr3,
                0x18 => self.gtpr,
                _ => 0,
            },
        }
    }

    pub fn write32(
        &mut self,
        off: u32,
        val: u32,
        nvic: &mut Nvic,
        events: &mut EventV2Buffer,
        cycle_offset: u32,
    ) {
        match self.variant {
            Stm32Variant::F0 => match off {
                0x00 => {
                    self.cr1 = val;
                    if (val & (1 << 5)) != 0 && !self.rx_fifo.is_empty() {
                        nvic.pend(self.irq_num);
                    }
                    if (val & (1 << 7)) != 0 && (self.isr & (1 << 7)) != 0 {
                        nvic.pend(self.irq_num);
                    }
                }
                0x04 => self.cr2 = val,
                0x08 => self.cr3 = val,
                0x0C => self.brr = val & 0xFFFF,
                0x20 => {
                    if (val & (1 << 6)) != 0 {
                        self.isr &= !(1 << 6);
                    }
                    self.isr &= !(val & 0x0F);
                }
                0x28 => self.push_tx(val, nvic, events, cycle_offset),
                _ => {}
            },
            Stm32Variant::F1 | Stm32Variant::F4 => match off {
                0x00 => {
                    // SR: rc_w0 on TC (bit6) / RXNE (bit5)
                    self.isr = (self.isr & !0x60) | (self.isr & val & 0x60);
                }
                0x04 => self.push_tx(val, nvic, events, cycle_offset), // DR write -> TX
                0x08 => self.brr = val & 0xFFFF,
                0x0C => {
                    self.cr1 = val;
                    if (val & (1 << 5)) != 0 && !self.rx_fifo.is_empty() {
                        nvic.pend(self.irq_num);
                    }
                    if (val & (1 << 7)) != 0 && (self.isr & (1 << 7)) != 0 {
                        nvic.pend(self.irq_num);
                    }
                }
                0x10 => self.cr2 = val,
                0x14 => self.cr3 = val,
                0x18 => self.gtpr = val,
                _ => {}
            },
        }
    }
}

/// STM32 TIM2 / TIM3 基础/通用定时器（惰性同步）
#[derive(Debug, Clone)]
pub struct BasicTimer {
    pub channel: u8,
    pub irq_num: u8,
    pub is_32bit: bool,
    pub cr1: u32,
    pub dier: u32,
    pub sr: u32,
    pub ccmr1: u32,
    pub ccmr2: u32,
    pub ccer: u32,
    pub cnt: u32,
    pub psc: u32,
    pub arr: u32,
    pub ccr: [u32; 4],
    pub last_sync: u64,
    pub sub_cycles: u64,
}

impl BasicTimer {
    pub fn new(channel: u8, irq_num: u8, is_32bit: bool) -> Self {
        Self {
            channel,
            irq_num,
            is_32bit,
            cr1: 0,
            dier: 0,
            sr: 0,
            ccmr1: 0,
            ccmr2: 0,
            ccer: 0,
            cnt: 0,
            psc: 0,
            arr: if is_32bit { 0xFFFF_FFFF } else { 0xFFFF },
            ccr: [0; 4],
            last_sync: 0,
            sub_cycles: 0,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new(self.channel, self.irq_num, self.is_32bit);
    }

    #[inline(always)]
    fn mask_val(&self, v: u32) -> u32 {
        if self.is_32bit {
            v
        } else {
            v & 0xFFFF
        }
    }

    pub fn sync(&mut self, now: u64, nvic: &mut Nvic) {
        let elapsed = now.saturating_sub(self.last_sync);
        self.last_sync = now;
        if (self.cr1 & 0x01) == 0 {
            return;
        }
        let div = (self.psc as u64) + 1;
        let total = self.sub_cycles + elapsed;
        let ticks = total / div;
        self.sub_cycles = total % div;
        if ticks == 0 {
            return;
        }
        let period = (self.mask_val(self.arr) as u64) + 1;
        let pos = (self.mask_val(self.cnt) as u64) + ticks;
        if pos >= period {
            self.sr |= 0x01;
            if (self.dier & 0x01) != 0 {
                nvic.pend(self.irq_num);
            }
            if (self.cr1 & 0x08) != 0 {
                self.cnt = 0;
                self.cr1 &= !0x01;
            } else {
                self.cnt = (pos % period) as u32;
            }
        } else {
            self.cnt = pos as u32;
        }
    }

    pub fn next_deadline(&self, now: u64) -> u64 {
        if (self.cr1 & 0x01) == 0 {
            return u64::MAX;
        }
        let period = (self.mask_val(self.arr) as u64) + 1;
        let cur = self.mask_val(self.cnt) as u64;
        let ticks_left = period.saturating_sub(cur).max(1);
        let div = (self.psc as u64) + 1;
        let cycles_left = ticks_left
            .saturating_mul(div)
            .saturating_sub(self.sub_cycles);
        now.saturating_add(cycles_left.max(1))
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.cr1,
            0x0C => self.dier,
            0x10 => self.sr,
            0x18 => self.ccmr1,
            0x1C => self.ccmr2,
            0x20 => self.ccer,
            0x24 => self.cnt,
            0x28 => self.psc,
            0x2C => self.arr,
            0x34 => self.ccr[0],
            0x38 => self.ccr[1],
            0x3C => self.ccr[2],
            0x40 => self.ccr[3],
            _ => 0,
        }
    }

    pub fn read32(&mut self, off: u32, now: u64, nvic: &mut Nvic) -> u32 {
        self.sync(now, nvic);
        match off {
            0x00 => self.cr1,
            0x0C => self.dier,
            0x10 => self.sr,
            0x18 => self.ccmr1,
            0x1C => self.ccmr2,
            0x20 => self.ccer,
            0x24 => self.cnt,
            0x28 => self.psc,
            0x2C => self.arr,
            0x34 => self.ccr[0],
            0x38 => self.ccr[1],
            0x3C => self.ccr[2],
            0x40 => self.ccr[3],
            _ => 0,
        }
    }

    pub fn write32(
        &mut self,
        off: u32,
        val: u32,
        now: u64,
        nvic: &mut Nvic,
        events: &mut EventV2Buffer,
        cycle_offset: u32,
    ) {
        self.sync(now, nvic);
        match off {
            0x00 => self.cr1 = val & 0x03FF,
            0x0C => {
                self.dier = val;
                if (val & 0x01) != 0 && (self.sr & 0x01) != 0 {
                    nvic.pend(self.irq_num);
                }
            }
            0x10 => self.sr &= val,
            0x14 => {
                if (val & 0x01) != 0 {
                    self.cnt = 0;
                    self.sr |= 0x01;
                    if (self.dier & 0x01) != 0 {
                        nvic.pend(self.irq_num);
                    }
                }
            }
            0x18 => self.ccmr1 = val,
            0x1C => self.ccmr2 = val,
            0x20 => self.ccer = val,
            0x24 => self.cnt = self.mask_val(val),
            0x28 => self.psc = val & 0xFFFF,
            0x2C => self.arr = self.mask_val(val),
            0x34 | 0x38 | 0x3C | 0x40 => {
                let ch = ((off - 0x34) >> 2) as usize;
                self.ccr[ch] = self.mask_val(val);
                if (self.ccer & (1 << (ch * 4))) != 0 {
                    let arr = self.arr.max(1);
                    let duty_permille =
                        ((self.ccr[ch] as u64 * 1000) / arr as u64).min(1000) as u32;
                    events.push(
                        cycle_offset,
                        EventKind::PwmDuty,
                        self.channel,
                        ch as u16,
                        duty_permille,
                    );
                }
            }
            _ => {}
        }
    }
}

/// 双向 I2C1（支持 STM32F0 CR2/ISR/RXDR/TXDR 与 STM32F1 CR1/DR/SR1/SR2，
/// 同步推送 EventKind::I2cTx 并直连虚拟 I2C 从机总线 AT24C02 / LM75）
#[derive(Debug, Clone)]
pub struct I2c1 {
    pub variant: Stm32Variant,
    pub cr1: u32,
    pub cr2: u32,
    pub target_addr: u16,
    last_dr_byte: Option<u8>,
    tx_start: bool,
    pub read_mode: bool,
    pub rx_fifo: VecDeque<u8>,
    pub bus: I2cSlaveBus,
}

impl I2c1 {
    pub fn new(variant: Stm32Variant) -> Self {
        Self {
            variant,
            cr1: 0,
            cr2: 0,
            target_addr: 0x3C,
            last_dr_byte: None,
            tx_start: false,
            read_mode: false,
            rx_fifo: VecDeque::new(),
            bus: I2cSlaveBus::default(),
        }
    }

    pub fn reset(&mut self) {
        self.cr1 = 0;
        self.cr2 = 0;
        self.target_addr = 0x3C;
        self.last_dr_byte = None;
        self.tx_start = false;
        self.read_mode = false;
        self.rx_fifo.clear();
        self.bus.reset_protocol();
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match (self.variant, off) {
            (Stm32Variant::F0, 0x00) => self.cr1,
            (Stm32Variant::F0, 0x04) => self.cr2,
            // TXE (0) | TXIS (1) | RXNE (2) | TC (6)
            (Stm32Variant::F0, 0x18) => {
                let rxne = if !self.rx_fifo.is_empty() { 1 << 2 } else { 0 };
                (1 << 0) | (1 << 1) | (1 << 6) | rxne
            }
            (Stm32Variant::F0, 0x24) => self.rx_fifo.front().copied().unwrap_or(0) as u32,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x00) => self.cr1,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x04) => self.cr2,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x10) => {
                self.rx_fifo.front().copied().unwrap_or(0) as u32
            }
            // SB (0) | ADDR (1) | BTF (2) | RXNE (6) | TXE (7)
            (Stm32Variant::F1 | Stm32Variant::F4, 0x14) => {
                let rxne = if !self.rx_fifo.is_empty() || self.read_mode {
                    1 << 6
                } else {
                    0
                };
                0x87 | rxne
            }
            (Stm32Variant::F1 | Stm32Variant::F4, 0x18) => 0x03, // MSL | BUSY
            _ => 0,
        }
    }

    pub fn read32(&mut self, off: u32) -> u32 {
        match (self.variant, off) {
            (Stm32Variant::F0, 0x24) | (Stm32Variant::F1 | Stm32Variant::F4, 0x10) => {
                if let Some(b) = self.rx_fifo.pop_front() {
                    b as u32
                } else if self.read_mode {
                    self.bus.read_byte(self.target_addr) as u32
                } else {
                    0
                }
            }
            _ => self.peek32(off),
        }
    }

    pub fn write32(&mut self, off: u32, val: u32, events: &mut EventV2Buffer, cycle_offset: u32) {
        match (self.variant, off) {
            (Stm32Variant::F0, 0x00) => self.cr1 = val,
            (Stm32Variant::F0, 0x04) => {
                self.cr2 = val;
                let addr7 = ((val >> 1) & 0x7F) as u16;
                if addr7 != 0 {
                    self.target_addr = addr7;
                }
                if (val & (1 << 13)) != 0 {
                    let rd_wrn = (val & (1 << 10)) != 0;
                    if rd_wrn {
                        let nbytes = ((val >> 16) & 0xFF).clamp(1, 64) as usize;
                        self.read_mode = true;
                        self.tx_start = false;
                        self.rx_fifo.clear();
                        self.bus.begin_read(self.target_addr);
                        for _ in 0..nbytes {
                            let b = self.bus.read_byte(self.target_addr);
                            self.rx_fifo.push_back(b);
                        }
                    } else {
                        self.read_mode = false;
                        self.tx_start = true;
                        self.bus.begin_write(self.target_addr);
                    }
                }
            }
            (Stm32Variant::F0, 0x28) => {
                let mark = if self.tx_start {
                    self.tx_start = false;
                    0x100
                } else {
                    0
                };
                let b = (val & 0xFF) as u8;
                self.bus.write_byte(self.target_addr, b);
                events.push(
                    cycle_offset,
                    EventKind::I2cTx,
                    1,
                    self.target_addr,
                    (b as u32) | mark,
                );
            }
            (Stm32Variant::F1 | Stm32Variant::F4, 0x00) => {
                self.cr1 = val;
                if (val & (1 << 8)) != 0 {
                    self.last_dr_byte = None;
                    self.tx_start = true;
                    self.read_mode = false;
                }
                if (val & (1 << 9)) != 0 {
                    self.last_dr_byte = None;
                    self.read_mode = false;
                }
            }
            (Stm32Variant::F1 | Stm32Variant::F4, 0x04) => self.cr2 = val,
            (Stm32Variant::F1 | Stm32Variant::F4, 0x10) => {
                let b = (val & 0xFF) as u8;
                // F1 在写 DR 地址帧时先捕获 7-bit 目标地址与读写方向，后续字节收发走从机总线并推送 I2cTx
                if self.last_dr_byte.is_none() && (self.cr1 & (1 << 8)) != 0 {
                    let addr7 = (b >> 1) as u16;
                    if addr7 != 0 {
                        self.target_addr = addr7;
                    }
                    self.last_dr_byte = Some(b);
                    if (b & 1) != 0 {
                        self.read_mode = true;
                        self.tx_start = false;
                        self.rx_fifo.clear();
                        self.bus.begin_read(self.target_addr);
                        let first = self.bus.read_byte(self.target_addr);
                        self.rx_fifo.push_back(first);
                    } else {
                        self.read_mode = false;
                        self.bus.begin_write(self.target_addr);
                    }
                } else {
                    let mark = if self.tx_start {
                        self.tx_start = false;
                        0x100
                    } else {
                        0
                    };
                    self.bus.write_byte(self.target_addr, b);
                    events.push(
                        cycle_offset,
                        EventKind::I2cTx,
                        1,
                        self.target_addr,
                        (b as u32) | mark,
                    );
                }
                if (self.cr1 & (1 << 9)) != 0 {
                    self.last_dr_byte = None;
                }
            }
            _ => {}
        }
    }
}

/// EXTI 外部中断/事件控制器 (0x4001_0400..=0x4001_041F)
#[derive(Debug, Clone)]
pub struct Exti {
    pub variant: Stm32Variant,
    pub imr: u32,
    pub emr: u32,
    pub rtsr: u32,
    pub ftsr: u32,
    pub pr: u32,
}

impl Exti {
    pub fn new(variant: Stm32Variant) -> Self {
        Self {
            variant,
            imr: 0,
            emr: 0,
            rtsr: 0,
            ftsr: 0,
            pr: 0,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new(self.variant);
    }

    fn pend_line_irq(&self, line: u8, nvic: &mut Nvic) {
        match self.variant {
            Stm32Variant::F1 | Stm32Variant::F4 => match line {
                0..=4 => nvic.pend(6 + line),
                5..=9 => nvic.pend(23),
                10..=15 => nvic.pend(40),
                _ => {}
            },
            Stm32Variant::F0 => match line {
                0..=1 => nvic.pend(5),
                2..=3 => nvic.pend(6),
                4..=15 => nvic.pend(7),
                _ => {}
            },
        }
    }

    pub fn on_pin_change(
        &mut self,
        bank: u8,
        bit: u8,
        old_high: bool,
        new_high: bool,
        exticr: &[u32; 4],
        nvic: &mut Nvic,
    ) {
        if bit >= 16 || old_high == new_high {
            return;
        }
        let reg = exticr[(bit / 4) as usize];
        let selected_bank = ((reg >> ((bit % 4) * 4)) & 0x0F) as u8;
        if selected_bank != bank {
            return;
        }
        let m = 1u32 << bit;
        let rising = !old_high && new_high && (self.rtsr & m) != 0;
        let falling = old_high && !new_high && (self.ftsr & m) != 0;
        if rising || falling {
            self.pr |= m;
            if (self.imr & m) != 0 {
                self.pend_line_irq(bit, nvic);
            }
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.imr,
            0x04 => self.emr,
            0x08 => self.rtsr,
            0x0C => self.ftsr,
            0x10 => 0,
            0x14 => self.pr,
            _ => 0,
        }
    }

    pub fn write32(&mut self, off: u32, val: u32, nvic: &mut Nvic) {
        match off {
            0x00 => self.imr = val,
            0x04 => self.emr = val,
            0x08 => self.rtsr = val,
            0x0C => self.ftsr = val,
            0x10 => {
                // SWIER: 软件触发挂起（仅在 IMR 使能时触发）
                let trig = val & 0xFFFF;
                for bit in 0..16u8 {
                    let m = 1u32 << bit;
                    if (trig & m) != 0 && (self.imr & m) != 0 {
                        self.pr |= m;
                        self.pend_line_irq(bit, nvic);
                    }
                }
            }
            0x14 => self.pr &= !val,
            _ => {}
        }
    }
}

/// 12-bit SAR ADC1 (0x4001_2400..=0x4001_24FF)
#[derive(Debug, Clone)]
pub struct Adc1 {
    pub variant: Stm32Variant,
    pub analog_mv: [u16; 16],
    pub sr: u32,
    pub cr1: u32,
    pub cr2: u32,
    pub smpr1: u32,
    pub smpr2: u32,
    pub sqr1: u32,
    pub sqr2: u32,
    pub sqr3: u32,
    pub chselr: u32,
    pub dr: u32,
}

impl Adc1 {
    pub fn new(variant: Stm32Variant) -> Self {
        Self {
            variant,
            analog_mv: [1650; 16],
            sr: 0,
            cr1: 0,
            cr2: 0,
            smpr1: 0,
            smpr2: 0,
            sqr1: 0,
            sqr2: 0,
            sqr3: 0,
            chselr: 0,
            dr: 0,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new(self.variant);
    }

    pub fn pin_to_channel(bank: u8, bit: u8) -> Option<usize> {
        match (bank, bit) {
            (0, 0..=7) => Some(bit as usize),
            (1, 0..=1) => Some(8 + bit as usize),
            (2, 0..=5) => Some(10 + bit as usize),
            _ => None,
        }
    }

    pub fn set_channel_mv(&mut self, ch: usize, mv: u16) {
        if let Some(slot) = self.analog_mv.get_mut(ch) {
            *slot = mv.min(3300);
        }
    }

    fn sample_channel(&self, ch: usize) -> u32 {
        let mv = self.analog_mv.get(ch).copied().unwrap_or(0) as u32;
        ((mv * 4095) / 3300).min(4095)
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match self.variant {
            Stm32Variant::F1 | Stm32Variant::F4 => match off {
                0x00 => self.sr,
                0x04 => self.cr1,
                0x08 => self.cr2,
                0x0C => self.smpr1,
                0x10 => self.smpr2,
                0x2C => self.sqr1,
                0x30 => self.sqr2,
                0x34 => self.sqr3,
                0x4C => self.dr,
                _ => 0,
            },
            Stm32Variant::F0 => match off {
                0x00 => self.sr,
                0x04 => self.cr1,
                0x08 => self.cr2,
                0x0C => self.sqr1,
                0x14 => self.smpr1,
                0x28 => self.chselr,
                0x40 => self.dr,
                _ => 0,
            },
        }
    }

    pub fn read32(&mut self, off: u32) -> u32 {
        match self.variant {
            Stm32Variant::F1 | Stm32Variant::F4 => match off {
                0x00 => self.sr,
                0x04 => self.cr1,
                0x08 => self.cr2,
                0x0C => self.smpr1,
                0x10 => self.smpr2,
                0x2C => self.sqr1,
                0x30 => self.sqr2,
                0x34 => self.sqr3,
                0x4C => {
                    self.sr &= !(1 << 1); // 读 DR 清除 EOC
                    self.dr
                }
                _ => 0,
            },
            Stm32Variant::F0 => match off {
                0x00 => self.sr,
                0x04 => self.cr1,
                0x08 => self.cr2,
                0x0C => self.sqr1,
                0x14 => self.smpr1,
                0x28 => self.chselr,
                0x40 => {
                    self.sr &= !(1 << 2); // 读 DR 清除 EOC
                    self.dr
                }
                _ => 0,
            },
        }
    }

    pub fn write32(&mut self, off: u32, val: u32, nvic: &mut Nvic) {
        match self.variant {
            Stm32Variant::F1 | Stm32Variant::F4 => match off {
                0x00 => self.sr &= val,
                0x04 => self.cr1 = val,
                0x08 => {
                    let prev_adon = (self.cr2 & 1) != 0;
                    let swstart_bit = if self.variant == Stm32Variant::F4 {
                        1 << 30
                    } else {
                        1 << 22
                    };
                    // 立即完成 CAL / RSTCAL 校准，防止 HAL 轮询死等
                    self.cr2 = val & !((1 << 2) | (1 << 3) | swstart_bit);
                    let adon = (val & 1) != 0;
                    let swstart = (val & swstart_bit) != 0;
                    let trigger = if self.variant == Stm32Variant::F4 {
                        adon && swstart
                    } else {
                        adon && (swstart || prev_adon)
                    };
                    if trigger {
                        let ch = (self.sqr3 & 0x1F) as usize;
                        self.dr = self.sample_channel(ch);
                        self.sr |= (1 << 1) | (1 << 4); // EOC | STRT
                        if (self.cr1 & (1 << 5)) != 0 {
                            nvic.pend(18); // ADC1_2 / ADC
                        }
                    }
                }
                0x0C => self.smpr1 = val,
                0x10 => self.smpr2 = val,
                0x2C => self.sqr1 = val,
                0x30 => self.sqr2 = val,
                0x34 => self.sqr3 = val,
                _ => {}
            },
            Stm32Variant::F0 => match off {
                0x00 => self.sr &= !val,
                0x04 => self.cr1 = val,
                0x08 => {
                    if (val & 1) != 0 {
                        self.sr |= 1; // ADRDY
                    }
                    if (val & (1 << 1)) != 0 {
                        self.sr &= !1; // ADDIS
                    }
                    self.cr2 = val & !((1 << 31) | (1 << 2) | (1 << 1));
                    if (val & (1 << 2)) != 0 && (self.sr & 1) != 0 {
                        let ch = if self.chselr != 0 {
                            (self.chselr.trailing_zeros() as usize).min(15)
                        } else {
                            0
                        };
                        self.dr = self.sample_channel(ch);
                        self.sr |= 1 << 2; // EOC
                        if (self.cr1 & (1 << 2)) != 0 {
                            nvic.pend(12); // ADC1_COMP
                        }
                    }
                }
                0x0C => self.sqr1 = val,
                0x14 => self.smpr1 = val,
                0x28 => self.chselr = val,
                _ => {}
            },
        }
    }
}

/// SPI1 主机控制器 (0x4001_3000..=0x4001_30FF)
#[derive(Debug, Clone)]
pub struct Spi {
    pub channel: u8,
    pub irq: u8,
    pub cr1: u32,
    pub cr2: u32,
    pub sr: u32,
    pub rx_data: u16,
    pub rx_fifo: VecDeque<u8>,
}

impl Spi {
    pub fn new(channel: u8, irq: u8) -> Self {
        Self {
            channel,
            irq,
            cr1: 0,
            cr2: 0,
            sr: 0x0002, // TXE = 1
            rx_data: 0x00FF,
            rx_fifo: VecDeque::new(),
        }
    }

    pub fn reset(&mut self) {
        self.cr1 = 0;
        self.cr2 = 0;
        self.sr = 0x0002;
        self.rx_data = 0x00FF;
        self.rx_fifo.clear();
    }

    pub fn inject_rx(&mut self, byte: u8) {
        if self.rx_fifo.len() < 128 {
            self.rx_fifo.push_back(byte);
        }
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.cr1,
            0x04 => self.cr2,
            0x08 => self.sr,
            0x0C => self.rx_data as u32,
            _ => 0,
        }
    }

    pub fn read32(&mut self, off: u32) -> u32 {
        match off {
            0x00 => self.cr1,
            0x04 => self.cr2,
            0x08 => self.sr,
            0x0C => {
                self.sr &= !1; // 读 DR 清除 RXNE
                self.rx_data as u32
            }
            _ => 0,
        }
    }

    pub fn write32(
        &mut self,
        off: u32,
        val: u32,
        nvic: &mut Nvic,
        events: &mut EventV2Buffer,
        cycle_offset: u32,
    ) {
        match off {
            0x00 => self.cr1 = val,
            0x04 => self.cr2 = val,
            0x0C => {
                events.push(
                    cycle_offset,
                    EventKind::SpiXfer,
                    self.channel,
                    0,
                    val & 0xFFFF,
                );
                self.rx_data = self.rx_fifo.pop_front().map(u16::from).unwrap_or(0xFF);
                self.sr |= 0x0003; // RXNE | TXE
                if (self.cr2 & (1 << 6)) != 0 {
                    nvic.pend(self.irq);
                }
            }
            _ => {}
        }
    }
}

/// 独立看门狗 IWDG (0x4000_3000..=0x4000_300F)
#[derive(Debug, Clone)]
pub struct Iwdg {
    pub clock_hz: u32,
    pub pr: u32,
    pub rlr: u32,
    pub unlocked: bool,
    pub started: bool,
    pub deadline: u64,
    pub reset_requested: bool,
}

impl Iwdg {
    pub fn new(clock_hz: u32) -> Self {
        Self {
            clock_hz: clock_hz.max(1),
            pr: 0,
            rlr: 0x0FFF,
            unlocked: false,
            started: false,
            deadline: u64::MAX,
            reset_requested: false,
        }
    }

    pub fn reset(&mut self, clock_hz: u32) {
        *self = Self::new(clock_hz);
    }

    pub fn set_clock_hz(&mut self, clock_hz: u32) {
        if clock_hz > 0 {
            self.clock_hz = clock_hz;
        }
    }

    pub fn timeout_cycles(&self) -> u64 {
        let cycles_per_lsi = (self.clock_hz as u64 / 40_000).max(1);
        let div = 4u64 << (self.pr & 0x07).min(6);
        ((self.rlr & 0x0FFF) as u64 + 1)
            .saturating_mul(div)
            .saturating_mul(cycles_per_lsi)
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x04 => self.pr,
            0x08 => self.rlr,
            0x0C => 0, // SR: PVU/RVU always ready
            _ => 0,
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32, now: u64) {
        match off {
            0x00 => match val & 0xFFFF {
                0x5555 => self.unlocked = true,
                0xAAAA => {
                    self.unlocked = false;
                    if self.started {
                        self.deadline = now.saturating_add(self.timeout_cycles());
                    }
                }
                0xCCCC => {
                    self.unlocked = false;
                    self.started = true;
                    self.deadline = now.saturating_add(self.timeout_cycles());
                }
                _ => self.unlocked = false,
            },
            0x04 if self.unlocked => self.pr = val & 0x07,
            0x08 if self.unlocked => self.rlr = val & 0x0FFF,
            _ => {}
        }
    }

    pub fn sync(&mut self, now: u64) -> bool {
        if self.started && now >= self.deadline {
            self.reset_requested = true;
            self.deadline = u64::MAX;
            true
        } else {
            false
        }
    }

    pub fn next_deadline(&self, _now: u64) -> u64 {
        if self.started {
            self.deadline
        } else {
            u64::MAX
        }
    }

    pub fn take_reset_requested(&mut self) -> bool {
        let req = self.reset_requested;
        self.reset_requested = false;
        req
    }
}

/// DMA1 单通道状态
#[derive(Debug, Clone, Copy, Default)]
pub struct DmaChannel {
    pub ccr: u32,
    pub cndtr: u32,
    pub cpar: u32,
    pub cmar: u32,
}

/// DMA1 控制器 (0x4002_0000..=0x4002_00FF，F0 为 5 通道 / F1 为 7 通道)
#[derive(Debug, Clone)]
pub struct Dma1 {
    pub variant: Stm32Variant,
    pub isr: u32,
    pub channels: [DmaChannel; 7],
    pending_channel: Option<usize>,
}

impl Dma1 {
    pub fn new(variant: Stm32Variant) -> Self {
        Self {
            variant,
            isr: 0,
            channels: [DmaChannel::default(); 7],
            pending_channel: None,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new(self.variant);
    }

    #[inline]
    pub fn channel_count(&self) -> usize {
        if self.variant == Stm32Variant::F1 {
            7
        } else {
            5
        }
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.isr,
            0x08..=0x90 => {
                let rel = off - 0x08;
                let ch = (rel / 0x14) as usize;
                let reg = rel % 0x14;
                if ch >= self.channel_count() {
                    return 0;
                }
                match reg {
                    0x00 => self.channels[ch].ccr,
                    0x04 => self.channels[ch].cndtr,
                    0x08 => self.channels[ch].cpar,
                    0x0C => self.channels[ch].cmar,
                    _ => 0,
                }
            }
            _ => 0,
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32) {
        match off {
            0x04 => self.isr &= !val,
            0x08..=0x90 => {
                let rel = off - 0x08;
                let ch = (rel / 0x14) as usize;
                let reg = rel % 0x14;
                if ch >= self.channel_count() {
                    return;
                }
                match reg {
                    0x00 => {
                        let prev_ccr = self.channels[ch].ccr;
                        self.channels[ch].ccr = val;
                        if (prev_ccr & 1) == 0 && (val & 1) != 0 && self.channels[ch].cndtr > 0 {
                            self.pending_channel = Some(ch);
                        }
                    }
                    0x04 => self.channels[ch].cndtr = val & 0xFFFF,
                    0x08 => self.channels[ch].cpar = val,
                    0x0C => self.channels[ch].cmar = val,
                    _ => {}
                }
            }
            _ => {}
        }
    }

    pub fn take_pending_channel(&mut self) -> Option<usize> {
        self.pending_channel.take()
    }

    pub fn complete_channel(&mut self, ch: usize, nvic: &mut Nvic) {
        if ch >= self.channel_count() {
            return;
        }
        self.isr |= 0x07u32 << (ch * 4);
        if (self.channels[ch].ccr & (1 << 1)) != 0 {
            let irq = match self.variant {
                Stm32Variant::F1 | Stm32Variant::F4 => 11 + ch as u8,
                Stm32Variant::F0 => match ch {
                    0 => 9,
                    1 | 2 => 10,
                    _ => 11,
                },
            };
            nvic.pend(irq);
        }
    }
}

/// STM32F0 / STM32F1 / STM32F4 统一外设总成
#[derive(Debug, Clone)]
pub struct Stm32Peripherals {
    pub variant: Stm32Variant,
    pub systick: SysTick,
    pub nvic: Nvic,
    pub scb: Scb,
    pub rcc: Rcc,
    pub flash_acr: u32,
    pub afio_regs: [u32; 8],
    pub exti: Exti,
    pub gpio: Vec<GpioBank>,
    pub usart: [Usart; 2],
    pub tim: [BasicTimer; 2],
    pub i2c1: I2c1,
    pub adc1: Adc1,
    pub spi1: Spi,
    pub iwdg: Iwdg,
    pub dma1: Dma1,
}

pub type Stm32F0Peripherals = Stm32Peripherals;

impl Stm32Peripherals {
    pub fn new(clock_hz: u32, flash_base: u32, variant: Stm32Variant) -> Self {
        let is_f1_or_f4 = matches!(variant, Stm32Variant::F1 | Stm32Variant::F4);
        let (u1_irq, u2_irq, t2_irq, t3_irq, spi1_irq) = if is_f1_or_f4 {
            (37, 38, 28, 29, 35)
        } else {
            (27, 28, 15, 16, 25)
        };
        let gpio_count = if variant == Stm32Variant::F4 { 9 } else { 3 };
        let gpio = (0..gpio_count).map(|i| GpioBank::new(i, variant)).collect();
        Self {
            variant,
            systick: SysTick::new(clock_hz),
            nvic: Nvic::new(),
            scb: Scb::new(flash_base, variant),
            rcc: Rcc::new(variant),
            flash_acr: 0,
            afio_regs: [0; 8],
            exti: Exti::new(variant),
            gpio,
            usart: [
                Usart::new(0, u1_irq, variant),
                Usart::new(1, u2_irq, variant),
            ],
            tim: [
                BasicTimer::new(2, t2_irq, variant != Stm32Variant::F1),
                BasicTimer::new(3, t3_irq, false),
            ],
            i2c1: I2c1::new(variant),
            adc1: Adc1::new(variant),
            spi1: Spi::new(0, spi1_irq),
            iwdg: Iwdg::new(clock_hz),
            dma1: Dma1::new(variant),
        }
    }

    pub fn reset(&mut self, clock_hz: u32, flash_base: u32) {
        self.systick.reset(clock_hz);
        self.nvic.reset();
        self.scb.reset(flash_base);
        self.rcc.reset();
        self.flash_acr = 0;
        self.afio_regs = [0; 8];
        self.exti.reset();
        for g in &mut self.gpio {
            g.reset();
        }
        for u in &mut self.usart {
            u.reset();
        }
        for t in &mut self.tim {
            t.reset();
        }
        self.i2c1.reset();
        self.adc1.reset();
        self.spi1.reset();
        self.iwdg.reset(clock_hz);
        self.dma1.reset();
    }

    pub fn set_pin_input(
        &mut self,
        bank: usize,
        bit: u8,
        level: PinLevel,
        events: &mut EventV2Buffer,
        cycle_offset: u32,
    ) {
        if bank >= self.gpio.len() || bit >= 16 {
            return;
        }
        if let PinLevel::Analog(mv) = level {
            if let Some(ch) = Adc1::pin_to_channel(bank as u8, bit) {
                self.adc1.set_channel_mv(ch, mv);
            }
        }
        let mask = 1u16 << bit;
        let old_high = (self.gpio[bank].compute_pins() & mask) != 0;
        self.gpio[bank].set_pin_input(bit, level, events, cycle_offset);
        let new_high = (self.gpio[bank].compute_pins() & mask) != 0;
        let exticr: [u32; 4] = [
            self.afio_regs[2],
            self.afio_regs[3],
            self.afio_regs[4],
            self.afio_regs[5],
        ];
        self.exti
            .on_pin_change(bank as u8, bit, old_high, new_high, &exticr, &mut self.nvic);
    }

    pub fn sync_all(&mut self, now: u64) {
        if self.systick.sync(now) {
            self.scb.pend_systick();
        }
        for t in &mut self.tim {
            t.sync(now, &mut self.nvic);
        }
        let _ = self.iwdg.sync(now);
    }

    pub fn next_deadline(&self, now: u64) -> u64 {
        let mut d = self.systick.next_deadline(now);
        for t in &self.tim {
            d = d.min(t.next_deadline(now));
        }
        d.min(self.iwdg.next_deadline(now))
    }

    /// 无副作用只读访问外设寄存器（供调试器 / SVD 视图 / GDB 内存读取使用）
    pub fn peek32(&self, addr: u32) -> u32 {
        if self.variant == Stm32Variant::F4 {
            return match addr {
                0xE000_E010..=0xE000_E01F => self.systick.peek32(addr - 0xE000_E010),
                0xE000_E100..=0xE000_E4FF => self.nvic.read32(addr - 0xE000_E100),
                0xE000_ED00..=0xE000_ED8F => self.scb.read32(addr - 0xE000_ED00),
                0xE000_EF30..=0xE000_EF4F => self.scb.read_fpu_sysreg(addr - 0xE000_EF30),
                0x4002_0000..=0x4002_23FF => {
                    let bank = ((addr - 0x4002_0000) / 0x400) as usize;
                    let off = (addr - 0x4002_0000) % 0x400;
                    if bank < self.gpio.len() && off <= 0xFF {
                        self.gpio[bank].read32(off)
                    } else {
                        0
                    }
                }
                0x4002_3800..=0x4002_38FF => self.rcc.read32(addr - 0x4002_3800),
                0x4002_3C00 => self.flash_acr,
                0x4000_0000..=0x4000_00FF => self.tim[0].peek32(addr - 0x4000_0000),
                0x4000_0400..=0x4000_04FF => self.tim[1].peek32(addr - 0x4000_0400),
                0x4000_3000..=0x4000_300F => self.iwdg.peek32(addr - 0x4000_3000),
                0x4000_4400..=0x4000_44FF => self.usart[1].peek32(addr - 0x4000_4400),
                0x4000_5400..=0x4000_54FF => self.i2c1.peek32(addr - 0x4000_5400),
                0x4001_1000..=0x4001_10FF => self.usart[0].peek32(addr - 0x4001_1000),
                0x4001_2000..=0x4001_20FF => self.adc1.peek32(addr - 0x4001_2000),
                0x4001_3000..=0x4001_30FF => self.spi1.peek32(addr - 0x4001_3000),
                0x4001_3800..=0x4001_381C => self.afio_regs[((addr - 0x4001_3800) >> 2) as usize],
                0x4001_3C00..=0x4001_3C1C => self.exti.read32(addr - 0x4001_3C00),
                _ => 0,
            };
        }
        match addr {
            0xE000_E010..=0xE000_E01F => self.systick.peek32(addr - 0xE000_E010),
            0xE000_E100..=0xE000_E4FF => self.nvic.read32(addr - 0xE000_E100),
            0xE000_ED00..=0xE000_ED8F => self.scb.read32(addr - 0xE000_ED00),
            0x4002_0000..=0x4002_00FF => self.dma1.peek32(addr - 0x4002_0000),
            0x4002_1000..=0x4002_10FF => self.rcc.read32(addr - 0x4002_1000),
            0x4002_2000 => self.flash_acr,
            0x4000_3000..=0x4000_300F => self.iwdg.peek32(addr - 0x4000_3000),
            0x4001_3800..=0x4001_38FF => self.usart[0].peek32(addr - 0x4001_3800),
            0x4000_4400..=0x4000_44FF => self.usart[1].peek32(addr - 0x4000_4400),
            0x4000_0000..=0x4000_00FF => self.tim[0].peek32(addr - 0x4000_0000),
            0x4000_0400..=0x4000_04FF => self.tim[1].peek32(addr - 0x4000_0400),
            0x4000_5400..=0x4000_54FF => self.i2c1.peek32(addr - 0x4000_5400),
            0x4001_2400..=0x4001_24FF => self.adc1.peek32(addr - 0x4001_2400),
            0x4001_3000..=0x4001_30FF => self.spi1.peek32(addr - 0x4001_3000),
            0x4001_0000..=0x4001_001C => self.afio_regs[((addr - 0x4001_0000) >> 2) as usize],
            0x4001_0400..=0x4001_041C => self.exti.read32(addr - 0x4001_0400),
            0x4800_0000..=0x4800_00FF if self.variant == Stm32Variant::F0 => {
                self.gpio[0].read32(addr - 0x4800_0000)
            }
            0x4800_0400..=0x4800_04FF if self.variant == Stm32Variant::F0 => {
                self.gpio[1].read32(addr - 0x4800_0400)
            }
            0x4800_0800..=0x4800_08FF if self.variant == Stm32Variant::F0 => {
                self.gpio[2].read32(addr - 0x4800_0800)
            }
            0x4001_0800..=0x4001_08FF if self.variant == Stm32Variant::F1 => {
                self.gpio[0].read32(addr - 0x4001_0800)
            }
            0x4001_0C00..=0x4001_0CFF if self.variant == Stm32Variant::F1 => {
                self.gpio[1].read32(addr - 0x4001_0C00)
            }
            0x4001_1000..=0x4001_10FF if self.variant == Stm32Variant::F1 => {
                self.gpio[2].read32(addr - 0x4001_1000)
            }
            _ => 0,
        }
    }

    pub fn read32(&mut self, addr: u32, now: u64) -> u32 {
        if self.variant == Stm32Variant::F4 {
            return match addr {
                0xE000_E010..=0xE000_E01F => {
                    self.systick.read32(addr - 0xE000_E010, now, &mut self.scb)
                }
                0xE000_E100..=0xE000_E4FF => self.nvic.read32(addr - 0xE000_E100),
                0xE000_ED00..=0xE000_ED8F => self.scb.read32(addr - 0xE000_ED00),
                0xE000_EF30..=0xE000_EF4F => self.scb.read_fpu_sysreg(addr - 0xE000_EF30),
                0x4002_0000..=0x4002_23FF => {
                    let bank = ((addr - 0x4002_0000) / 0x400) as usize;
                    let off = (addr - 0x4002_0000) % 0x400;
                    if bank < self.gpio.len() && off <= 0xFF {
                        self.gpio[bank].read32(off)
                    } else {
                        0
                    }
                }
                0x4002_3800..=0x4002_38FF => self.rcc.read32(addr - 0x4002_3800),
                0x4002_3C00 => self.flash_acr,
                0x4000_0000..=0x4000_00FF => {
                    self.tim[0].read32(addr - 0x4000_0000, now, &mut self.nvic)
                }
                0x4000_0400..=0x4000_04FF => {
                    self.tim[1].read32(addr - 0x4000_0400, now, &mut self.nvic)
                }
                0x4000_3000..=0x4000_300F => self.iwdg.read32(addr - 0x4000_3000),
                0x4000_4400..=0x4000_44FF => self.usart[1].read32(addr - 0x4000_4400),
                0x4000_5400..=0x4000_54FF => self.i2c1.read32(addr - 0x4000_5400),
                0x4001_1000..=0x4001_10FF => self.usart[0].read32(addr - 0x4001_1000),
                0x4001_2000..=0x4001_20FF => self.adc1.read32(addr - 0x4001_2000),
                0x4001_3000..=0x4001_30FF => self.spi1.read32(addr - 0x4001_3000),
                0x4001_3800..=0x4001_381C => self.afio_regs[((addr - 0x4001_3800) >> 2) as usize],
                0x4001_3C00..=0x4001_3C1C => self.exti.read32(addr - 0x4001_3C00),
                _ => 0,
            };
        }
        match addr {
            0xE000_E010..=0xE000_E01F => {
                self.systick.read32(addr - 0xE000_E010, now, &mut self.scb)
            }
            0xE000_E100..=0xE000_E4FF => self.nvic.read32(addr - 0xE000_E100),
            0xE000_ED00..=0xE000_ED8F => self.scb.read32(addr - 0xE000_ED00),
            0x4002_0000..=0x4002_00FF => self.dma1.read32(addr - 0x4002_0000),
            0x4002_1000..=0x4002_10FF => self.rcc.read32(addr - 0x4002_1000),
            0x4002_2000 => self.flash_acr,
            0x4000_3000..=0x4000_300F => self.iwdg.read32(addr - 0x4000_3000),
            0x4001_3800..=0x4001_38FF => self.usart[0].read32(addr - 0x4001_3800),
            0x4000_4400..=0x4000_44FF => self.usart[1].read32(addr - 0x4000_4400),
            0x4000_0000..=0x4000_00FF => {
                self.tim[0].read32(addr - 0x4000_0000, now, &mut self.nvic)
            }
            0x4000_0400..=0x4000_04FF => {
                self.tim[1].read32(addr - 0x4000_0400, now, &mut self.nvic)
            }
            0x4000_5400..=0x4000_54FF => self.i2c1.read32(addr - 0x4000_5400),
            0x4001_2400..=0x4001_24FF => self.adc1.read32(addr - 0x4001_2400),
            0x4001_3000..=0x4001_30FF => self.spi1.read32(addr - 0x4001_3000),
            // AFIO (F1) / SYSCFG (F0) & EXTI (F0/F1 共用)
            0x4001_0000..=0x4001_001C => self.afio_regs[((addr - 0x4001_0000) >> 2) as usize],
            0x4001_0400..=0x4001_041C => self.exti.read32(addr - 0x4001_0400),
            // STM32F0 GPIO
            0x4800_0000..=0x4800_00FF if self.variant == Stm32Variant::F0 => {
                self.gpio[0].read32(addr - 0x4800_0000)
            }
            0x4800_0400..=0x4800_04FF if self.variant == Stm32Variant::F0 => {
                self.gpio[1].read32(addr - 0x4800_0400)
            }
            0x4800_0800..=0x4800_08FF if self.variant == Stm32Variant::F0 => {
                self.gpio[2].read32(addr - 0x4800_0800)
            }
            // STM32F1 GPIO
            0x4001_0800..=0x4001_08FF if self.variant == Stm32Variant::F1 => {
                self.gpio[0].read32(addr - 0x4001_0800)
            }
            0x4001_0C00..=0x4001_0CFF if self.variant == Stm32Variant::F1 => {
                self.gpio[1].read32(addr - 0x4001_0C00)
            }
            0x4001_1000..=0x4001_10FF if self.variant == Stm32Variant::F1 => {
                self.gpio[2].read32(addr - 0x4001_1000)
            }
            _ => 0,
        }
    }

    pub fn write32(
        &mut self,
        addr: u32,
        val: u32,
        now: u64,
        events: &mut EventV2Buffer,
        cycle_offset: u32,
    ) {
        if self.variant == Stm32Variant::F4 {
            match addr {
                0xE000_E010..=0xE000_E01F => {
                    self.systick
                        .write32(addr - 0xE000_E010, val, now, &mut self.scb)
                }
                0xE000_E100..=0xE000_E4FF => self.nvic.write32(addr - 0xE000_E100, val),
                0xE000_ED00..=0xE000_ED8F => self.scb.write32(addr - 0xE000_ED00, val),
                0xE000_EF30..=0xE000_EF4F => self.scb.write_fpu_sysreg(addr - 0xE000_EF30, val),
                0x4002_0000..=0x4002_23FF => {
                    let bank = ((addr - 0x4002_0000) / 0x400) as usize;
                    let off = (addr - 0x4002_0000) % 0x400;
                    if bank < self.gpio.len() && off <= 0xFF {
                        self.gpio[bank].write32(off, val, events, cycle_offset);
                    }
                }
                0x4002_3800..=0x4002_38FF => self.rcc.write32(addr - 0x4002_3800, val),
                0x4002_3C00 => self.flash_acr = val,
                0x4000_0000..=0x4000_00FF => self.tim[0].write32(
                    addr - 0x4000_0000,
                    val,
                    now,
                    &mut self.nvic,
                    events,
                    cycle_offset,
                ),
                0x4000_0400..=0x4000_04FF => self.tim[1].write32(
                    addr - 0x4000_0400,
                    val,
                    now,
                    &mut self.nvic,
                    events,
                    cycle_offset,
                ),
                0x4000_3000..=0x4000_300F => self.iwdg.write32(addr - 0x4000_3000, val, now),
                0x4000_4400..=0x4000_44FF => self.usart[1].write32(
                    addr - 0x4000_4400,
                    val,
                    &mut self.nvic,
                    events,
                    cycle_offset,
                ),
                0x4000_5400..=0x4000_54FF => {
                    self.i2c1
                        .write32(addr - 0x4000_5400, val, events, cycle_offset)
                }
                0x4001_1000..=0x4001_10FF => self.usart[0].write32(
                    addr - 0x4001_1000,
                    val,
                    &mut self.nvic,
                    events,
                    cycle_offset,
                ),
                0x4001_2000..=0x4001_20FF => {
                    self.adc1.write32(addr - 0x4001_2000, val, &mut self.nvic)
                }
                0x4001_3000..=0x4001_30FF => self.spi1.write32(
                    addr - 0x4001_3000,
                    val,
                    &mut self.nvic,
                    events,
                    cycle_offset,
                ),
                0x4001_3800..=0x4001_381C => {
                    self.afio_regs[((addr - 0x4001_3800) >> 2) as usize] = val;
                }
                0x4001_3C00..=0x4001_3C1C => {
                    self.exti.write32(addr - 0x4001_3C00, val, &mut self.nvic);
                }
                _ => {}
            }
            return;
        }
        match addr {
            0xE000_E010..=0xE000_E01F => {
                self.systick
                    .write32(addr - 0xE000_E010, val, now, &mut self.scb)
            }
            0xE000_E100..=0xE000_E4FF => self.nvic.write32(addr - 0xE000_E100, val),
            0xE000_ED00..=0xE000_ED8F => self.scb.write32(addr - 0xE000_ED00, val),
            0x4002_0000..=0x4002_00FF => self.dma1.write32(addr - 0x4002_0000, val),
            0x4002_1000..=0x4002_10FF => self.rcc.write32(addr - 0x4002_1000, val),
            0x4002_2000 => self.flash_acr = val,
            0x4000_3000..=0x4000_300F => self.iwdg.write32(addr - 0x4000_3000, val, now),
            0x4001_3800..=0x4001_38FF => self.usart[0].write32(
                addr - 0x4001_3800,
                val,
                &mut self.nvic,
                events,
                cycle_offset,
            ),
            0x4000_4400..=0x4000_44FF => self.usart[1].write32(
                addr - 0x4000_4400,
                val,
                &mut self.nvic,
                events,
                cycle_offset,
            ),
            0x4000_0000..=0x4000_00FF => self.tim[0].write32(
                addr - 0x4000_0000,
                val,
                now,
                &mut self.nvic,
                events,
                cycle_offset,
            ),
            0x4000_0400..=0x4000_04FF => self.tim[1].write32(
                addr - 0x4000_0400,
                val,
                now,
                &mut self.nvic,
                events,
                cycle_offset,
            ),
            0x4000_5400..=0x4000_54FF => {
                self.i2c1
                    .write32(addr - 0x4000_5400, val, events, cycle_offset)
            }
            0x4001_2400..=0x4001_24FF => self.adc1.write32(addr - 0x4001_2400, val, &mut self.nvic),
            0x4001_3000..=0x4001_30FF => self.spi1.write32(
                addr - 0x4001_3000,
                val,
                &mut self.nvic,
                events,
                cycle_offset,
            ),
            0x4001_0000..=0x4001_001C => {
                self.afio_regs[((addr - 0x4001_0000) >> 2) as usize] = val;
            }
            0x4001_0400..=0x4001_041C => {
                self.exti.write32(addr - 0x4001_0400, val, &mut self.nvic);
            }
            0x4800_0000..=0x4800_00FF if self.variant == Stm32Variant::F0 => {
                self.gpio[0].write32(addr - 0x4800_0000, val, events, cycle_offset)
            }
            0x4800_0400..=0x4800_04FF if self.variant == Stm32Variant::F0 => {
                self.gpio[1].write32(addr - 0x4800_0400, val, events, cycle_offset)
            }
            0x4800_0800..=0x4800_08FF if self.variant == Stm32Variant::F0 => {
                self.gpio[2].write32(addr - 0x4800_0800, val, events, cycle_offset)
            }
            0x4001_0800..=0x4001_08FF if self.variant == Stm32Variant::F1 => {
                self.gpio[0].write32(addr - 0x4001_0800, val, events, cycle_offset)
            }
            0x4001_0C00..=0x4001_0CFF if self.variant == Stm32Variant::F1 => {
                self.gpio[1].write32(addr - 0x4001_0C00, val, events, cycle_offset)
            }
            0x4001_1000..=0x4001_10FF if self.variant == Stm32Variant::F1 => {
                self.gpio[2].write32(addr - 0x4001_1000, val, events, cycle_offset)
            }
            _ => {}
        }
    }
}
