pub const XPSR_N: u32 = 1 << 31;
pub const XPSR_Z: u32 = 1 << 30;
pub const XPSR_C: u32 = 1 << 29;
pub const XPSR_V: u32 = 1 << 28;
pub const XPSR_T: u32 = 1 << 24;

#[derive(Debug, Clone)]
pub struct ArmRegs {
    pub r: [u32; 16],
    pub xpsr: u32,
    pub msp: u32,
    pub psp: u32,
    pub primask: u32,
    pub basepri: u32,
    pub faultmask: u32,
    pub control: u32,
    pub in_handler: bool,
    /// Cortex-M3 IT[7:0] 状态（bits[7:5]=base_cond_hi3, bits[4:0]=cond0+mask）
    pub it_state: u8,
    /// Cortex-M4F FPv4-SP 单精度浮点寄存器 S0..S31（按 IEEE 754 bit pattern 存储；D0..D15 对应成对偶奇 S 寄存器）
    pub s: [u32; 32],
    /// Cortex-M4F 浮点状态与控制寄存器 FPSCR
    pub fpscr: u32,
}

impl ArmRegs {
    pub fn new() -> Self {
        Self {
            r: [0; 16],
            xpsr: XPSR_T,
            msp: 0,
            psp: 0,
            primask: 0,
            basepri: 0,
            faultmask: 0,
            control: 0,
            in_handler: false,
            it_state: 0,
            s: [0; 32],
            fpscr: 0,
        }
    }

    #[inline(always)]
    pub fn in_it_block(&self) -> bool {
        (self.it_state & 0x0F) != 0
    }

    #[inline(always)]
    pub fn it_cond(&self) -> u8 {
        self.it_state >> 4
    }

    #[inline(always)]
    pub fn advance_it(&mut self) {
        let low5 = self.it_state & 0x1F;
        if (low5 & 0x07) == 0 {
            self.it_state = 0;
        } else {
            let next_low5 = (low5 << 1) & 0x1F;
            self.it_state = (self.it_state & 0xE0) | next_low5;
        }
    }

    /// 将 xPSR 中的 IT 位（bits 15:10, 26:25）打包进 32-bit xPSR
    pub fn packed_xpsr(&self) -> u32 {
        let it_lo = ((self.it_state & 0x03) as u32) << 25;
        let it_hi = (((self.it_state >> 2) & 0x3F) as u32) << 10;
        (self.xpsr & !0x0600_FC00) | it_lo | it_hi
    }

    #[inline(always)]
    pub fn using_psp(&self) -> bool {
        !self.in_handler && (self.control & 0x02) != 0
    }

    #[inline(always)]
    pub fn is_privileged(&self) -> bool {
        self.in_handler || (self.control & 1) == 0
    }

    #[inline(always)]
    pub fn sp(&self) -> u32 {
        if self.using_psp() {
            self.psp
        } else {
            self.msp
        }
    }

    #[inline(always)]
    pub fn set_sp(&mut self, val: u32) {
        let aligned = val & !0x03;
        self.r[13] = aligned;
        if self.using_psp() {
            self.psp = aligned;
        } else {
            self.msp = aligned;
        }
    }

    #[inline(always)]
    pub fn reg(&self, idx: usize) -> u32 {
        if idx == 13 {
            self.sp()
        } else {
            self.r[idx]
        }
    }

    #[inline(always)]
    pub fn set_reg(&mut self, idx: usize, val: u32) {
        if idx == 13 {
            self.set_sp(val);
        } else if idx == 15 {
            self.r[15] = val & !1;
        } else {
            self.r[idx] = val;
        }
    }

    #[inline(always)]
    pub fn pc(&self) -> u32 {
        self.r[15]
    }

    #[inline(always)]
    pub fn set_pc(&mut self, val: u32) {
        self.r[15] = val & !1;
    }

    #[inline(always)]
    pub fn flag_n(&self) -> bool {
        (self.xpsr & XPSR_N) != 0
    }

    #[inline(always)]
    pub fn flag_z(&self) -> bool {
        (self.xpsr & XPSR_Z) != 0
    }

    #[inline(always)]
    pub fn flag_c(&self) -> bool {
        (self.xpsr & XPSR_C) != 0
    }

    #[inline(always)]
    pub fn flag_v(&self) -> bool {
        (self.xpsr & XPSR_V) != 0
    }

    #[inline(always)]
    pub fn set_nz(&mut self, res: u32) {
        self.xpsr &= !(XPSR_N | XPSR_Z);
        if (res & 0x8000_0000) != 0 {
            self.xpsr |= XPSR_N;
        }
        if res == 0 {
            self.xpsr |= XPSR_Z;
        }
    }

    #[inline(always)]
    pub fn set_nzc(&mut self, res: u32, carry: bool) {
        self.set_nz(res);
        if carry {
            self.xpsr |= XPSR_C;
        } else {
            self.xpsr &= !XPSR_C;
        }
    }

    #[inline(always)]
    pub fn set_nzcv(&mut self, res: u32, carry: bool, overflow: bool) {
        self.set_nzc(res, carry);
        if overflow {
            self.xpsr |= XPSR_V;
        } else {
            self.xpsr &= !XPSR_V;
        }
    }

    #[inline(always)]
    pub fn cond_passed(&self, cond: u8) -> bool {
        match cond & 0x0F {
            0x0 => self.flag_z(),                                      // EQ
            0x1 => !self.flag_z(),                                     // NE
            0x2 => self.flag_c(),                                      // CS/HS
            0x3 => !self.flag_c(),                                     // CC/LO
            0x4 => self.flag_n(),                                      // MI
            0x5 => !self.flag_n(),                                     // PL
            0x6 => self.flag_v(),                                      // VS
            0x7 => !self.flag_v(),                                     // VC
            0x8 => self.flag_c() && !self.flag_z(),                    // HI
            0x9 => !self.flag_c() || self.flag_z(),                    // LS
            0xA => self.flag_n() == self.flag_v(),                     // GE
            0xB => self.flag_n() != self.flag_v(),                     // LT
            0xC => !self.flag_z() && (self.flag_n() == self.flag_v()), // GT
            0xD => self.flag_z() || (self.flag_n() != self.flag_v()),  // LE
            _ => true,                                                 // AL
        }
    }

    #[inline(always)]
    pub fn current_exception(&self) -> u16 {
        (self.xpsr & 0x1FF) as u16
    }

    #[inline(always)]
    pub fn set_current_exception(&mut self, exc: u16) {
        self.xpsr = (self.xpsr & !0x1FF) | ((exc as u32) & 0x1FF);
    }

    #[inline(always)]
    pub fn set_xpsr_preserving_t(&mut self, val: u32) {
        self.xpsr = (val & !0x0600_FC00) | XPSR_T;
        let it_lo = ((val >> 25) & 0x03) as u8;
        let it_hi = ((val >> 10) & 0x3F) as u8;
        self.it_state = (it_hi << 2) | it_lo;
    }
}

impl Default for ArmRegs {
    fn default() -> Self {
        Self::new()
    }
}

#[inline(always)]
pub fn add_with_carry(x: u32, y: u32, carry_in: bool) -> (u32, bool, bool) {
    let c = carry_in as u64;
    let unsigned_sum = (x as u64) + (y as u64) + c;
    let result = unsigned_sum as u32;
    let carry_out = (unsigned_sum >> 32) != 0;
    let sx = (x as i32) as i64;
    let sy = (y as i32) as i64;
    let signed_sum = sx + sy + (carry_in as i64);
    let overflow = signed_sum != ((result as i32) as i64);
    (result, carry_out, overflow)
}
