use super::Stm32Variant;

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
    pub fn is_pending(&self, irq: u8) -> bool {
        irq < 96 && (self.ispr[(irq >> 5) as usize] & (1u32 << (irq & 31))) != 0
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
    pub shcsr: u32,
    pub cfsr: u32,
    pub hfsr: u32,
    pub mmfar: u32,
    pub bfar: u32,
    pub cpacr: u32,
    pub fpccr: u32,
    pub fpcar: u32,
    pub fpdscr: u32,
    pub sysreset_requested: bool,
}

impl Scb {
    pub const SHCSR_MEMFAULTACT: u32 = 1 << 0;
    pub const SHCSR_BUSFAULTACT: u32 = 1 << 1;
    pub const SHCSR_USGFAULTACT: u32 = 1 << 3;
    pub const SHCSR_SVCALLACT: u32 = 1 << 7;
    pub const SHCSR_PENDSVACT: u32 = 1 << 10;
    pub const SHCSR_SYSTICKACT: u32 = 1 << 11;
    pub const SHCSR_MEMFAULTENA: u32 = 1 << 16;
    pub const SHCSR_BUSFAULTENA: u32 = 1 << 17;
    pub const SHCSR_USGFAULTENA: u32 = 1 << 18;

    pub fn new(flash_base: u32, variant: Stm32Variant) -> Self {
        let cpuid = match variant {
            Stm32Variant::F0 => 0x410C_C200,                    // Cortex-M0 r0p0
            Stm32Variant::C0 | Stm32Variant::G0 => 0x410C_C601, // Cortex-M0+ r0p1
            Stm32Variant::F1 => 0x411F_C231,                    // Cortex-M3 r1p1
            Stm32Variant::F4 | Stm32Variant::L4 | Stm32Variant::Wb => 0x410F_C241, // Cortex-M4 r0p1
            Stm32Variant::H7 => 0x411F_C271,                    // Cortex-M7 r1p1
        };
        let fpccr = if variant.has_fpu() {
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
            shcsr: 0,
            cfsr: 0,
            hfsr: 0,
            mmfar: 0,
            bfar: 0,
            cpacr: 0,
            fpccr,
            fpcar: 0,
            fpdscr: 0,
            sysreset_requested: false,
        }
    }

    #[inline(always)]
    pub fn fpu_enabled(&self) -> bool {
        self.variant.has_fpu() && ((self.cpacr >> 20) & 0x0F) == 0x0F
    }

    pub fn read_fpu_sysreg(&self, off: u32) -> u32 {
        if !self.variant.has_fpu() {
            return 0;
        }
        match off {
            0x04 => self.fpccr,
            0x08 => self.fpcar,
            0x0C => self.fpdscr,
            // F4/L4/H7/WB 均暴露单精度 FPv4-SP 兼容寄存器签名（不支持 FPv5-DP 双精度）
            0x10 => 0x1011_0021, // MVFR0: FPv4-SP single-precision + sqrt + divide (DP=0)
            0x14 => 0x1100_0011, // MVFR1: FtZ, DNaN, FP fused MAC, HPFP
            0x18 => 0x0000_0000, // MVFR2: no FPv5-DP / rounding extensions
            _ => 0,
        }
    }

    pub fn write_fpu_sysreg(&mut self, off: u32, val: u32) {
        if !self.variant.has_fpu() {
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

    pub fn set_vectactive(&mut self, exc: u16) {
        self.icsr = (self.icsr & !0x1FF) | ((exc as u32) & 0x1FF);
    }

    pub fn set_rettobase(&mut self, rettobase: bool) {
        if rettobase {
            self.icsr |= 1 << 11;
        } else {
            self.icsr &= !(1 << 11);
        }
    }

    fn system_exc_active_bit(exc: u16) -> u32 {
        match exc {
            4 => Self::SHCSR_MEMFAULTACT,
            5 => Self::SHCSR_BUSFAULTACT,
            6 => Self::SHCSR_USGFAULTACT,
            11 => Self::SHCSR_SVCALLACT,
            14 => Self::SHCSR_PENDSVACT,
            15 => Self::SHCSR_SYSTICKACT,
            _ => 0,
        }
    }

    pub fn set_system_exc_active(&mut self, exc: u16, active: bool) {
        let bit = Self::system_exc_active_bit(exc);
        if bit != 0 {
            if active {
                self.shcsr |= bit;
            } else {
                self.shcsr &= !bit;
            }
        }
    }

    pub fn is_system_exc_active(&self, exc: u16) -> bool {
        let bit = Self::system_exc_active_bit(exc);
        bit != 0 && (self.shcsr & bit) != 0
    }

    pub fn read32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.cpuid,
            0x04 => self.icsr,
            0x08 => {
                if self.variant.has_vtor() {
                    self.vtor
                } else {
                    0
                }
            }
            0x0C => 0xFA05_0000 | (self.aircr & 0xFFFF),
            0x10 => self.scr,
            0x14 => self.ccr,
            0x18 => self.shpr1,
            0x1C => self.shpr2,
            0x20 => self.shpr3,
            0x24 => self.shcsr,
            0x28 => self.cfsr,
            0x2C => self.hfsr,
            0x34 => self.mmfar,
            0x38 => self.bfar,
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
            0x08 if self.variant.has_vtor() => self.vtor = val & !0x7F,
            0x0C => {
                if (val >> 16) == 0x05FA {
                    if (val & 0x04) != 0 {
                        self.sysreset_requested = true;
                    }
                    self.aircr = val;
                }
            }
            0x10 => self.scr = val & 0x1E,
            0x14 => self.ccr = val & 0x0000_0319,
            0x18 => self.shpr1 = val & 0x00F0_F0F0,
            0x1C => self.shpr2 = val & 0xF000_0000,
            0x20 => self.shpr3 = val & 0xF0F0_0000,
            0x24 => self.shcsr = val & 0x0007_FFFF,
            0x28 => self.cfsr &= !val,
            0x2C => self.hfsr &= !val,
            0x34 => self.mmfar = val,
            0x38 => self.bfar = val,
            0x88 => self.cpacr = val & 0x00F0_0000,
            _ => {}
        }
    }
}

/// CoreDebug (0xE000_EDF0..=0xE000_EDFF)
#[derive(Debug, Clone, Default)]
pub struct CoreDebug {
    pub dhcsr: u32,
    pub dcrsr: u32,
    pub dcrdr: u32,
    pub demcr: u32,
}

impl CoreDebug {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn reset(&mut self) {
        *self = Self::default();
    }

    #[inline(always)]
    pub fn trcena(&self) -> bool {
        (self.demcr & (1 << 24)) != 0
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x00 => self.dhcsr,
            0x04 => self.dcrsr,
            0x08 => self.dcrdr,
            0x0C => self.demcr,
            _ => 0,
        }
    }

    pub fn read32(&self, off: u32) -> u32 {
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32) {
        match off {
            0x00 => {
                if (val >> 16) == 0xA05F {
                    self.dhcsr = (self.dhcsr & 0xFFFF_0000) | (val & 0x0000_FFFF);
                }
            }
            0x04 => self.dcrsr = val,
            0x08 => self.dcrdr = val,
            0x0C => self.demcr = val,
            _ => {}
        }
    }
}

/// Data Watchpoint and Trace Unit (0xE000_1000..=0xE000_1FFF)
#[derive(Debug, Clone)]
pub struct Dwt {
    pub ctrl: u32,
    pub cyccnt: u32,
    pub last_sync: u64,
    pub cpicnt: u32,
    pub exccnt: u32,
    pub sleepcnt: u32,
    pub lsucnt: u32,
    pub foldcnt: u32,
    pub comp: [u32; 4],
    pub mask: [u32; 4],
    pub func: [u32; 4],
    pub lar_locked: bool,
}

impl Dwt {
    pub fn new() -> Self {
        Self {
            ctrl: 0x4000_0000, // NUMCOMP = 4
            cyccnt: 0,
            last_sync: 0,
            cpicnt: 0,
            exccnt: 0,
            sleepcnt: 0,
            lsucnt: 0,
            foldcnt: 0,
            comp: [0; 4],
            mask: [0; 4],
            func: [0; 4],
            lar_locked: false,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new();
    }

    pub fn sync(&mut self, now: u64, trcena: bool) {
        if trcena && (self.ctrl & 1) != 0 {
            let delta = now.wrapping_sub(self.last_sync) as u32;
            self.cyccnt = self.cyccnt.wrapping_add(delta);
        }
        self.last_sync = now;
    }

    pub fn peek32(&self, off: u32) -> u32 {
        match off {
            0x000 => self.ctrl,
            0x004 => self.cyccnt,
            0x008 => self.cpicnt,
            0x00C => self.exccnt,
            0x010 => self.sleepcnt,
            0x014 => self.lsucnt,
            0x018 => self.foldcnt,
            0x020..=0x05C => {
                let rel = off - 0x020;
                let idx = (rel / 0x10) as usize;
                match rel % 0x10 {
                    0x00 => self.comp[idx],
                    0x04 => self.mask[idx],
                    0x08 => self.func[idx],
                    _ => 0,
                }
            }
            0xFB4 => {
                if self.lar_locked {
                    0x03
                } else {
                    0x01
                }
            }
            _ => 0,
        }
    }

    pub fn read32(&mut self, off: u32, now: u64, trcena: bool) -> u32 {
        self.sync(now, trcena);
        self.peek32(off)
    }

    pub fn write32(&mut self, off: u32, val: u32, now: u64, trcena: bool) {
        self.sync(now, trcena);
        match off {
            0x000 => self.ctrl = 0x4000_0000 | (val & 0x0FFF_FFFF),
            0x004 => self.cyccnt = val,
            0x008 => self.cpicnt = val & 0xFF,
            0x00C => self.exccnt = val & 0xFF,
            0x010 => self.sleepcnt = val & 0xFF,
            0x014 => self.lsucnt = val & 0xFF,
            0x018 => self.foldcnt = val & 0xFF,
            0x020..=0x05C => {
                let rel = off - 0x020;
                let idx = (rel / 0x10) as usize;
                match rel % 0x10 {
                    0x00 => self.comp[idx] = val,
                    0x04 => self.mask[idx] = val & 0x1F,
                    0x08 => self.func[idx] = val,
                    _ => {}
                }
            }
            0xFB0 => self.lar_locked = val != 0xC5AC_CE55,
            _ => {}
        }
    }
}

impl Default for Dwt {
    fn default() -> Self {
        Self::new()
    }
}

const ITM_LOG_CAP: usize = 4096;

/// Instrumentation Trace Macrocell (0xE000_0000..=0xE000_0FFF)
#[derive(Debug, Clone, Default)]
pub struct Itm {
    pub ter: u32,
    pub tpr: u32,
    pub tcr: u32,
    pub lar_locked: bool,
    pub swo_tx: Vec<u8>,
    pub port_log: Vec<(u8, u32)>,
}

impl Itm {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn reset(&mut self) {
        *self = Self::default();
    }

    #[inline(always)]
    fn is_port_ready(&self, port: usize, trcena: bool) -> bool {
        port < 32 && trcena && (self.tcr & 1) != 0 && (self.ter & (1u32 << port)) != 0
    }

    pub fn peek32(&self, off: u32, trcena: bool) -> u32 {
        match off {
            0x000..=0x07C => {
                let port = (off >> 2) as usize;
                if self.is_port_ready(port, trcena) {
                    1
                } else {
                    0
                }
            }
            0xE00 => self.ter,
            0xE40 => self.tpr,
            0xE80 => self.tcr,
            0xFB4 => {
                if self.lar_locked {
                    0x03
                } else {
                    0x01
                }
            }
            _ => 0,
        }
    }

    pub fn read32(&self, off: u32, trcena: bool) -> u32 {
        self.peek32(off, trcena)
    }

    pub fn write32(
        &mut self,
        off: u32,
        val: u32,
        trcena: bool,
        events: &mut pulse_core::events::EventV2Buffer,
        cycle_offset: u32,
    ) {
        match off {
            0x000..=0x07C => {
                let port = (off >> 2) as u8;
                if self.is_port_ready(port as usize, trcena) {
                    if self.port_log.len() < ITM_LOG_CAP {
                        self.port_log.push((port, val));
                    }
                    if port == 0 && self.swo_tx.len() < ITM_LOG_CAP {
                        self.swo_tx.push((val & 0xFF) as u8);
                    }
                    events.push(
                        cycle_offset,
                        pulse_core::events::EventKind::Swo,
                        port,
                        0,
                        val & 0xFF,
                    );
                }
            }
            0xE00 => {
                if !self.lar_locked {
                    self.ter = val;
                }
            }
            0xE40 => {
                if !self.lar_locked {
                    self.tpr = val & 0x0F;
                }
            }
            0xE80 => {
                if !self.lar_locked {
                    self.tcr = val;
                }
            }
            0xFB0 => self.lar_locked = val != 0xC5AC_CE55,
            _ => {}
        }
    }
}

/// Cortex-M4 Memory Protection Unit (0xE000_ED90..=0xE000_EDB8, 8 regions)
#[derive(Debug, Clone)]
pub struct Mpu {
    pub variant: Stm32Variant,
    pub ctrl: u32,
    pub rnr: u32,
    pub rbar: [u32; 8],
    pub rasr: [u32; 8],
}

impl Mpu {
    pub fn new(variant: Stm32Variant) -> Self {
        Self {
            variant,
            ctrl: 0,
            rnr: 0,
            rbar: [0; 8],
            rasr: [0; 8],
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new(self.variant);
    }

    #[inline(always)]
    pub fn is_enabled(&self) -> bool {
        self.variant.has_mpu() && (self.ctrl & 1) != 0
    }

    pub fn read32(&self, off: u32) -> u32 {
        if !self.variant.has_mpu() {
            return 0;
        }
        match off {
            0x00 => 0x0000_0800, // DREGION = 8
            0x04 => self.ctrl & 0x07,
            0x08 => self.rnr & 0x07,
            0x0C | 0x14 | 0x1C | 0x24 => {
                let r = (self.rnr as usize) & 7;
                (self.rbar[r] & !0x1F) | (r as u32)
            }
            0x10 | 0x18 | 0x20 | 0x28 => self.rasr[(self.rnr as usize) & 7],
            _ => 0,
        }
    }

    pub fn write32(&mut self, off: u32, val: u32) {
        if !self.variant.has_mpu() {
            return;
        }
        match off {
            0x04 => self.ctrl = val & 0x07,
            0x08 => self.rnr = val & 0x07,
            0x0C | 0x14 | 0x1C | 0x24 => {
                if (val & (1 << 4)) != 0 {
                    self.rnr = val & 0x07;
                }
                self.rbar[(self.rnr as usize) & 7] = val & !0x1F;
            }
            0x10 | 0x18 | 0x20 | 0x28 => {
                // XN(28), AP(26:24), TEX/S/C/B(21:16), SRD(15:8), SIZE(5:1), ENABLE(0)
                self.rasr[(self.rnr as usize) & 7] = val & 0x173F_FF3F;
            }
            _ => {}
        }
    }

    /// 检查访问权限，违例时返回 `MMFSR` 标志位（bit0=IACCVIOL, bit1=DACCVIOL, bit7=MMARVALID）。
    pub fn check_access(
        &self,
        addr: u32,
        is_write: bool,
        is_fetch: bool,
        privileged: bool,
        in_hf_nmi: bool,
    ) -> Result<(), u8> {
        const MMFSR_IACCVIOL: u8 = 1 << 0;
        const MMFSR_DACCVIOL: u8 = 1 << 1;
        const MMFSR_MMARVALID: u8 = 1 << 7;

        if !self.is_enabled() || (in_hf_nmi && (self.ctrl & 2) == 0) {
            return Ok(());
        }
        if (0xE000_0000..=0xE00F_FFFF).contains(&addr) {
            if is_fetch {
                return Err(MMFSR_IACCVIOL | MMFSR_MMARVALID);
            }
            if !privileged {
                return Err(MMFSR_DACCVIOL | MMFSR_MMARVALID);
            }
            return Ok(());
        }
        for idx in (0..8usize).rev() {
            let rasr = self.rasr[idx];
            if (rasr & 1) == 0 {
                continue;
            }
            let size_field = (rasr >> 1) & 0x1F;
            if size_field < 4 {
                continue;
            }
            let (base, size_bytes) = if size_field == 31 {
                (0u32, 1u64 << 32)
            } else {
                let sz = 1u64 << (size_field + 1);
                let align_mask = !((sz - 1) as u32);
                let b = self.rbar[idx] & align_mask;
                if addr < b || (addr as u64) >= (b as u64) + sz {
                    continue;
                }
                (b, sz)
            };
            if size_field >= 7 {
                let srd = (rasr >> 8) & 0xFF;
                let sub = (((addr - base) as u64 * 8) / size_bytes) as u32;
                if (srd & (1 << sub)) != 0 {
                    continue;
                }
            }
            let ap = (rasr >> 24) & 0x07;
            let xn = (rasr & (1 << 28)) != 0;
            let (can_read, can_write) = match ap {
                0 => (false, false),
                1 => (privileged, privileged),
                2 => (true, privileged),
                3 => (true, true),
                5 => (privileged, false),
                6 | 7 => (true, false),
                _ => (false, false),
            };
            if is_fetch {
                return if xn || !can_read {
                    Err(MMFSR_IACCVIOL | MMFSR_MMARVALID)
                } else {
                    Ok(())
                };
            }
            return if (is_write && !can_write) || (!is_write && !can_read) {
                Err(MMFSR_DACCVIOL | MMFSR_MMARVALID)
            } else {
                Ok(())
            };
        }
        if privileged && (self.ctrl & 4) != 0 {
            if is_fetch && addr >= 0xE000_0000 {
                Err(MMFSR_IACCVIOL | MMFSR_MMARVALID)
            } else {
                Ok(())
            }
        } else {
            Err((if is_fetch {
                MMFSR_IACCVIOL
            } else {
                MMFSR_DACCVIOL
            }) | MMFSR_MMARVALID)
        }
    }
}
