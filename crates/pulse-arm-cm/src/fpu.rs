//! Cortex-M4F FPv4-SP single-precision floating-point unit executor & disassembler.
//!
//! Covers the ARMv7E-M FPv4-SP instruction set emitted by GCC `-mfpu=fpv4-sp-d16`:
//! - `VLDR`, `VSTR`, `VLDM`, `VSTM`, `VPUSH`, `VPOP` (single `S` and double `D`)
//! - `VMOV` (immediate, S/D register, ARM <-> S, ARM pair <-> S pair / D)
//! - `VMRS`, `VMSR` (`FPSCR` and `APSR_nzcv`)
//! - `VADD`, `VSUB`, `VMUL`, `VNMUL`, `VDIV`, `VMLA`, `VMLS`, `VNMLA`, `VNMLS`
//! - `VFMA`, `VFMS`, `VFNMA`, `VFNMS` (IEEE-754 single-rounding FMA)
//! - `VABS`, `VNEG`, `VSQRT`, `VCMP`, `VCMPE`
//! - `VCVT` / `VCVTR` (`S32`/`U32` <-> `F32`, plus fixed-point <-> `F32`)

use crate::cpu::ArmCmMcu;
use crate::disasm::DisasmRow;

const FPSCR_NZCV_MASK: u32 = 0xF000_0000;
const FPSCR_WRITABLE_MASK: u32 = 0xF3C0_009F;
const FPSCR_FZ: u32 = 1 << 24;

#[inline(always)]
pub fn is_vfp_insn(hw1: u16, hw2: u16) -> bool {
    matches!(hw1 & 0xFF00, 0xEC00 | 0xED00 | 0xEE00) && matches!((hw2 >> 8) & 0x0F, 10 | 11)
}

#[inline(always)]
fn s_idx(vd: u16, d_bit: u16) -> usize {
    (((vd & 0x0F) << 1) | (d_bit & 1)) as usize
}

#[inline(always)]
fn d_idx(vd: u16, d_bit: u16) -> usize {
    (((d_bit & 1) << 4) | (vd & 0x0F)) as usize
}

#[inline(always)]
fn ftz(v: f32, fpscr: u32) -> f32 {
    if (fpscr & FPSCR_FZ) != 0 && v.is_subnormal() {
        0.0f32.copysign(v)
    } else {
        v
    }
}

#[inline(always)]
fn get_f32(mcu: &ArmCmMcu, idx: usize) -> f32 {
    ftz(f32::from_bits(mcu.regs.s[idx]), mcu.regs.fpscr)
}

#[inline(always)]
fn set_f32(mcu: &mut ArmCmMcu, idx: usize, v: f32) {
    mcu.regs.s[idx] = ftz(v, mcu.regs.fpscr).to_bits();
}

/// ARMv7-M `VFPExpandImm(imm8)` for single-precision `VMOV.F32 Sd, #imm`.
pub fn vfp_expand_imm_f32(imm8: u8) -> f32 {
    let sign = ((imm8 as u32) >> 7) & 1;
    let b6 = ((imm8 as u32) >> 6) & 1;
    let exp = if b6 == 0 { 0x80u32 } else { 0x7Cu32 } | (((imm8 as u32) >> 4) & 0x03);
    let frac = ((imm8 as u32) & 0x0F) << 19;
    f32::from_bits((sign << 31) | (exp << 23) | frac)
}

#[inline(always)]
fn round_by_rmode(v: f32, rmode: u32) -> f32 {
    match rmode & 0x03 {
        0 => v.round_ties_even(), // RN
        1 => v.ceil(),            // RP
        2 => v.floor(),           // RM
        _ => v.trunc(),           // RZ
    }
}

fn f32_to_i32(v: f32, toward_zero: bool, fpscr: u32) -> i32 {
    if v.is_nan() {
        return 0;
    }
    let r = if toward_zero {
        v.trunc()
    } else {
        round_by_rmode(v, (fpscr >> 22) & 0x03)
    };
    if r >= 2_147_483_648.0 {
        i32::MAX
    } else if r <= -2_147_483_648.0 {
        i32::MIN
    } else {
        r as i32
    }
}

fn f32_to_u32(v: f32, toward_zero: bool, fpscr: u32) -> u32 {
    if v.is_nan() || v <= 0.0 {
        return 0;
    }
    let r = if toward_zero {
        v.trunc()
    } else {
        round_by_rmode(v, (fpscr >> 22) & 0x03)
    };
    if r <= 0.0 {
        0
    } else if r >= 4_294_967_296.0 {
        u32::MAX
    } else {
        r as u32
    }
}

/// Attempt to execute an FPv4-SP instruction.
/// Returns `Some(cycles)` if handled (or faulted due to disabled CPACR on F4), `None` if not VFP.
pub fn try_exec_vfp(mcu: &mut ArmCmMcu, pc: u32, hw1: u16, hw2: u16) -> Option<u8> {
    if !is_vfp_insn(hw1, hw2) {
        return None;
    }
    if !mcu.periph.scb.fpu_enabled() {
        crate::thumb::trigger_usage_fault(mcu, pc, crate::thumb::UFSR_NOCP);
        return Some(1);
    }

    // ARMv7-M Lazy State Preservation: flush deferred S0..S15 + FPSCR to FPCAR before any FP op.
    if (mcu.periph.scb.fpccr & 1) != 0 {
        crate::thumb::flush_lazy_fp_state(mcu);
    }

    // Mark FP context active so exception entry stacks extended S0..S15 + FPSCR frame.
    if (mcu.periph.scb.fpccr & (1 << 31)) != 0 {
        mcu.regs.control |= 0x04; // CONTROL.FPCA
    }

    let hi = hw1 & 0xFF00;
    let sz = ((hw2 >> 8) & 1) != 0;

    if hi == 0xED00 || hi == 0xEC00 {
        let p = ((hw1 >> 8) & 1) != 0;
        let u = ((hw1 >> 7) & 1) != 0;
        let d_bit = (hw1 >> 6) & 1;
        let w = ((hw1 >> 5) & 1) != 0;
        let l = ((hw1 >> 4) & 1) != 0;
        let rn = (hw1 & 0x0F) as usize;
        let vd = (hw2 >> 12) & 0x0F;

        // VLDR / VSTR (P=1, W=0)
        if p && !w {
            let imm32 = ((hw2 & 0xFF) as u32) << 2;
            let base = if rn == 15 {
                pc.wrapping_add(4) & !0x03
            } else {
                mcu.regs.reg(rn)
            };
            let addr = if u {
                base.wrapping_add(imm32)
            } else {
                base.wrapping_sub(imm32)
            };
            if sz {
                let d = d_idx(vd, d_bit);
                if d < 16 {
                    if l {
                        mcu.regs.s[2 * d] = mcu.bus_read32(addr);
                        mcu.regs.s[2 * d + 1] = mcu.bus_read32(addr.wrapping_add(4));
                    } else {
                        mcu.bus_write32(addr, mcu.regs.s[2 * d]);
                        mcu.bus_write32(addr.wrapping_add(4), mcu.regs.s[2 * d + 1]);
                    }
                    return Some(3);
                }
            } else {
                let s = s_idx(vd, d_bit);
                if l {
                    mcu.regs.s[s] = mcu.bus_read32(addr);
                } else {
                    mcu.bus_write32(addr, mcu.regs.s[s]);
                }
                return Some(2);
            }
            crate::thumb::trigger_usage_fault(mcu, pc, crate::thumb::UFSR_UNDEFINSTR);
            return Some(1);
        }

        // VMOV (between two ARM core registers and two single-precision / one doubleword)
        if !p && !u && w {
            let rt2 = rn;
            let rt = vd as usize;
            let m_bit = (hw2 >> 5) & 1;
            let vm = hw2 & 0x0F;
            let s_lo = if sz {
                let dm = d_idx(vm, m_bit);
                if dm >= 16 {
                    crate::thumb::trigger_usage_fault(mcu, pc, crate::thumb::UFSR_UNDEFINSTR);
                    return Some(1);
                }
                2 * dm
            } else {
                s_idx(vm, m_bit)
            };
            if s_lo + 1 >= 32 {
                crate::thumb::trigger_usage_fault(mcu, pc, crate::thumb::UFSR_UNDEFINSTR);
                return Some(1);
            }
            if l {
                let lo = mcu.regs.s[s_lo];
                let hi_w = mcu.regs.s[s_lo + 1];
                mcu.regs.set_reg(rt, lo);
                mcu.regs.set_reg(rt2, hi_w);
            } else {
                let lo = mcu.regs.reg(rt);
                let hi_w = mcu.regs.reg(rt2);
                mcu.regs.s[s_lo] = lo;
                mcu.regs.s[s_lo + 1] = hi_w;
            }
            return Some(1);
        }

        // VLDM / VSTM / VPUSH / VPOP
        let words = (hw2 & 0xFF) as u32;
        let first_s = if sz {
            let d = d_idx(vd, d_bit);
            if d >= 16 {
                crate::thumb::trigger_usage_fault(mcu, pc, crate::thumb::UFSR_UNDEFINSTR);
                return Some(1);
            }
            2 * d
        } else {
            s_idx(vd, d_bit)
        };
        let count = if sz { words & !1 } else { words } as usize;
        if first_s + count > 32 {
            crate::thumb::trigger_usage_fault(mcu, pc, crate::thumb::UFSR_UNDEFINSTR);
            return Some(1);
        }
        let base = mcu.regs.reg(rn);
        let mut addr = if p && !u {
            base.wrapping_sub((count as u32) * 4)
        } else {
            base
        };
        let start_addr = addr;
        for i in 0..count {
            if l {
                mcu.regs.s[first_s + i] = mcu.bus_read32(addr);
            } else {
                mcu.bus_write32(addr, mcu.regs.s[first_s + i]);
            }
            addr = addr.wrapping_add(4);
        }
        if w {
            let new_base = if u { addr } else { start_addr };
            mcu.regs.set_reg(rn, new_base);
        }
        return Some(1 + count as u8);
    }

    // 0xEE00: either core register transfer (hw2[4] == 1) or VFP data processing (hw2[4] == 0)
    if (hw2 & 0x0010) != 0 {
        return exec_vfp_transfer(mcu, pc, hw1, hw2);
    }
    exec_vfp_dp(mcu, pc, hw1, hw2, sz)
}

fn exec_vfp_transfer(mcu: &mut ArmCmMcu, pc: u32, hw1: u16, hw2: u16) -> Option<u8> {
    let opc1 = (hw1 >> 5) & 0x07;
    let l = ((hw1 >> 4) & 1) != 0;
    let vn = hw1 & 0x0F;
    let rt = ((hw2 >> 12) & 0x0F) as usize;
    let n_bit = (hw2 >> 7) & 1;

    match opc1 {
        0 => {
            // VMOV Sn, Rt / VMOV Rt, Sn
            let sn = s_idx(vn, n_bit);
            if l {
                let val = mcu.regs.s[sn];
                mcu.regs.set_reg(rt, val);
            } else {
                mcu.regs.s[sn] = mcu.regs.reg(rt);
            }
            Some(1)
        }
        7 if vn == 1 => {
            // VMRS / VMSR FPSCR
            if l {
                if rt == 15 {
                    let nzcv = mcu.regs.fpscr & FPSCR_NZCV_MASK;
                    mcu.regs.xpsr = (mcu.regs.xpsr & !FPSCR_NZCV_MASK) | nzcv;
                } else {
                    mcu.regs.set_reg(rt, mcu.regs.fpscr);
                }
            } else {
                let val = mcu.regs.reg(rt) & FPSCR_WRITABLE_MASK;
                mcu.regs.fpscr = val;
            }
            Some(1)
        }
        _ => {
            crate::thumb::trigger_usage_fault(mcu, pc, crate::thumb::UFSR_UNDEFINSTR);
            Some(1)
        }
    }
}

fn exec_vfp_dp(mcu: &mut ArmCmMcu, pc: u32, hw1: u16, hw2: u16, sz: bool) -> Option<u8> {
    let opc1 = (((hw1 >> 7) & 1) << 2) | ((hw1 >> 4) & 3);
    let d_bit = (hw1 >> 6) & 1;
    let vn = hw1 & 0x0F;
    let vd = (hw2 >> 12) & 0x0F;
    let n_bit = (hw2 >> 7) & 1;
    let op = ((hw2 >> 6) & 1) != 0;
    let m_bit = (hw2 >> 5) & 1;
    let vm = hw2 & 0x0F;

    // Minimal double-precision register copy (VMOV.F64 Dd, Dm) used by GCC
    if sz {
        if opc1 == 0b111 && op && vn == 0 && !((hw2 >> 7) & 1 != 0) {
            let dd = d_idx(vd, d_bit);
            let dm = d_idx(vm, m_bit);
            if dd < 16 && dm < 16 {
                mcu.regs.s[2 * dd] = mcu.regs.s[2 * dm];
                mcu.regs.s[2 * dd + 1] = mcu.regs.s[2 * dm + 1];
                return Some(1);
            }
        }
        crate::thumb::trigger_usage_fault(mcu, pc, crate::thumb::UFSR_UNDEFINSTR);
        return Some(1);
    }

    let sd = s_idx(vd, d_bit);
    let sn = s_idx(vn, n_bit);
    let sm = s_idx(vm, m_bit);

    match opc1 {
        0b000 => {
            // VMLA / VMLS
            let res = if !op {
                get_f32(mcu, sd) + get_f32(mcu, sn) * get_f32(mcu, sm)
            } else {
                get_f32(mcu, sd) - get_f32(mcu, sn) * get_f32(mcu, sm)
            };
            set_f32(mcu, sd, res);
            Some(3)
        }
        0b001 => {
            // VNMLS / VNMLA
            let res = if !op {
                -get_f32(mcu, sd) + get_f32(mcu, sn) * get_f32(mcu, sm)
            } else {
                -get_f32(mcu, sd) - get_f32(mcu, sn) * get_f32(mcu, sm)
            };
            set_f32(mcu, sd, res);
            Some(3)
        }
        0b010 => {
            // VMUL / VNMUL
            let prod = get_f32(mcu, sn) * get_f32(mcu, sm);
            set_f32(mcu, sd, if !op { prod } else { -prod });
            Some(1)
        }
        0b011 => {
            // VADD / VSUB
            let res = if !op {
                get_f32(mcu, sn) + get_f32(mcu, sm)
            } else {
                get_f32(mcu, sn) - get_f32(mcu, sm)
            };
            set_f32(mcu, sd, res);
            Some(1)
        }
        0b100 if !op => {
            // VDIV
            set_f32(mcu, sd, get_f32(mcu, sn) / get_f32(mcu, sm));
            Some(14)
        }
        0b101 => {
            // VFNMS (op=0: -acc + sn*sm) / VFNMA (op=1: -acc - sn*sm)
            let a = if !op {
                get_f32(mcu, sn)
            } else {
                -get_f32(mcu, sn)
            };
            let res = a.mul_add(get_f32(mcu, sm), -get_f32(mcu, sd));
            set_f32(mcu, sd, res);
            Some(3)
        }
        0b110 => {
            // VFMA (op=0: acc + sn*sm) / VFMS (op=1: acc - sn*sm)
            let a = if !op {
                get_f32(mcu, sn)
            } else {
                -get_f32(mcu, sn)
            };
            let res = a.mul_add(get_f32(mcu, sm), get_f32(mcu, sd));
            set_f32(mcu, sd, res);
            Some(3)
        }
        0b111 if !op => {
            // VMOV.F32 Sd, #imm8
            let imm8 = (((hw1 & 0x0F) << 4) | (hw2 & 0x0F)) as u8;
            set_f32(mcu, sd, vfp_expand_imm_f32(imm8));
            Some(1)
        }
        0b111 => {
            let e_bit = ((hw2 >> 7) & 1) != 0;
            match vn {
                0b0000 => {
                    // VMOV.F32 / VABS.F32
                    let val = if e_bit {
                        get_f32(mcu, sm).abs()
                    } else {
                        get_f32(mcu, sm)
                    };
                    set_f32(mcu, sd, val);
                    Some(1)
                }
                0b0001 => {
                    // VNEG.F32 / VSQRT.F32
                    if e_bit {
                        set_f32(mcu, sd, get_f32(mcu, sm).sqrt());
                        Some(14)
                    } else {
                        set_f32(mcu, sd, -get_f32(mcu, sm));
                        Some(1)
                    }
                }
                0b0100 | 0b0101 => {
                    // VCMP / VCMPE (Sd, Sm or Sd, #0.0)
                    let a = get_f32(mcu, sd);
                    let b = if vn == 0b0100 { get_f32(mcu, sm) } else { 0.0 };
                    let nzcv: u32 = if a.is_nan() || b.is_nan() {
                        0b0011 << 28 // unordered
                    } else if a < b {
                        0b1000 << 28
                    } else if a == b {
                        0b0110 << 28
                    } else {
                        0b0010 << 28
                    };
                    mcu.regs.fpscr = (mcu.regs.fpscr & !FPSCR_NZCV_MASK) | nzcv;
                    Some(1)
                }
                0b1000 => {
                    // VCVT.F32.U32 (e=0) / VCVT.F32.S32 (e=1)
                    let raw = mcu.regs.s[sm];
                    let f = if e_bit { raw as i32 as f32 } else { raw as f32 };
                    set_f32(mcu, sd, f);
                    Some(1)
                }
                0b1010 | 0b1011 | 0b1110 | 0b1111 => {
                    // VCVT between floating-point and fixed-point
                    let to_fixed = (vn & 0b0100) != 0;
                    let unsigned = (vn & 0b0001) != 0;
                    let size = if e_bit { 32u32 } else { 16u32 };
                    let imm5 = (((hw2 & 0x0F) << 1) | ((hw2 >> 5) & 1)) as u32;
                    let fbits = size.saturating_sub(imm5);
                    let scale = (1u64 << fbits) as f32;
                    if to_fixed {
                        let scaled = get_f32(mcu, sd) * scale;
                        let out = if unsigned {
                            let u = f32_to_u32(scaled, true, mcu.regs.fpscr);
                            if e_bit {
                                u
                            } else {
                                u.min(u16::MAX as u32)
                            }
                        } else {
                            let i = f32_to_i32(scaled, true, mcu.regs.fpscr);
                            let clamped = if e_bit {
                                i
                            } else {
                                i.clamp(i16::MIN as i32, i16::MAX as i32)
                            };
                            clamped as u32
                        };
                        mcu.regs.s[sd] = out;
                    } else {
                        let raw = mcu.regs.s[sd];
                        let val = match (unsigned, e_bit) {
                            (true, true) => (raw as f32) / scale,
                            (true, false) => ((raw & 0xFFFF) as f32) / scale,
                            (false, true) => ((raw as i32) as f32) / scale,
                            (false, false) => ((raw as i16) as f32) / scale,
                        };
                        set_f32(mcu, sd, val);
                    }
                    Some(1)
                }
                0b1100 => {
                    // VCVT.U32.F32 (e=1) / VCVTR.U32.F32 (e=0)
                    let u = f32_to_u32(get_f32(mcu, sm), e_bit, mcu.regs.fpscr);
                    mcu.regs.s[sd] = u;
                    Some(1)
                }
                0b1101 => {
                    // VCVT.S32.F32 (e=1) / VCVTR.S32.F32 (e=0)
                    let i = f32_to_i32(get_f32(mcu, sm), e_bit, mcu.regs.fpscr);
                    mcu.regs.s[sd] = i as u32;
                    Some(1)
                }
                _ => {
                    crate::thumb::trigger_usage_fault(mcu, pc, crate::thumb::UFSR_UNDEFINSTR);
                    Some(1)
                }
            }
        }
        _ => {
            crate::thumb::trigger_usage_fault(mcu, pc, crate::thumb::UFSR_UNDEFINSTR);
            Some(1)
        }
    }
}

/// Disassemble an FPv4-SP instruction for the debugger view.
pub fn disasm_vfp(addr: u32, hw1: u16, hw2: u16, bytes: [u8; 4]) -> Option<DisasmRow> {
    if !is_vfp_insn(hw1, hw2) {
        return None;
    }
    const GPR: [&str; 16] = [
        "R0", "R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8", "R9", "R10", "R11", "R12", "SP",
        "LR", "PC",
    ];
    let mk = |mnemonic: &'static str, operands: String| {
        Some(DisasmRow {
            addr,
            len: 4,
            bytes,
            mnemonic,
            operands,
            target: None,
        })
    };

    let hi = hw1 & 0xFF00;
    let sz = ((hw2 >> 8) & 1) != 0;
    let reg_name = |v: u16, bit: u16| -> String {
        if sz {
            format!("D{}", d_idx(v, bit))
        } else {
            format!("S{}", s_idx(v, bit))
        }
    };

    if hi == 0xED00 || hi == 0xEC00 {
        let p = ((hw1 >> 8) & 1) != 0;
        let u = ((hw1 >> 7) & 1) != 0;
        let d_bit = (hw1 >> 6) & 1;
        let w = ((hw1 >> 5) & 1) != 0;
        let l = ((hw1 >> 4) & 1) != 0;
        let rn = (hw1 & 0x0F) as usize;
        let vd = (hw2 >> 12) & 0x0F;

        if p && !w {
            let imm32 = ((hw2 & 0xFF) as u32) << 2;
            let sign = if u { "" } else { "-" };
            return mk(
                if l { "VLDR" } else { "VSTR" },
                format!("{}, [{}, #{sign}{imm32}]", reg_name(vd, d_bit), GPR[rn]),
            );
        }
        if !p && !u && w {
            let rt2 = rn;
            let rt = vd as usize;
            let m_bit = (hw2 >> 5) & 1;
            let vm = hw2 & 0x0F;
            let vreg = if sz {
                format!("D{}", d_idx(vm, m_bit))
            } else {
                let s = s_idx(vm, m_bit);
                format!("S{s}, S{}", s + 1)
            };
            let ops = if l {
                format!("{}, {}, {vreg}", GPR[rt], GPR[rt2])
            } else {
                format!("{vreg}, {}, {}", GPR[rt], GPR[rt2])
            };
            return mk("VMOV", ops);
        }
        let words = hw2 & 0xFF;
        let count = if sz { words / 2 } else { words };
        let start = if sz {
            d_idx(vd, d_bit)
        } else {
            s_idx(vd, d_bit)
        };
        let prefix = if sz { "D" } else { "S" };
        let end = start + count.saturating_sub(1) as usize;
        let list = if count <= 1 {
            format!("{{{prefix}{start}}}")
        } else {
            format!("{{{prefix}{start}-{prefix}{end}}}")
        };
        if rn == 13 && w && ((l && !p && u) || (!l && p && !u)) {
            return mk(if l { "VPOP" } else { "VPUSH" }, list);
        }
        let mnem = match (l, p, u) {
            (true, false, true) => "VLDMIA",
            (false, false, true) => "VSTMIA",
            (true, true, false) => "VLDMDB",
            _ => "VSTMDB",
        };
        let wb = if w { "!" } else { "" };
        return mk(mnem, format!("{}{wb}, {list}", GPR[rn]));
    }

    if (hw2 & 0x0010) != 0 {
        let opc1 = (hw1 >> 5) & 0x07;
        let l = ((hw1 >> 4) & 1) != 0;
        let vn = hw1 & 0x0F;
        let rt = ((hw2 >> 12) & 0x0F) as usize;
        let n_bit = (hw2 >> 7) & 1;
        if opc1 == 0 {
            let sn = s_idx(vn, n_bit);
            let ops = if l {
                format!("{}, S{sn}", GPR[rt])
            } else {
                format!("S{sn}, {}", GPR[rt])
            };
            return mk("VMOV", ops);
        }
        if opc1 == 7 && vn == 1 {
            if l {
                let dst = if rt == 15 { "APSR_nzcv" } else { GPR[rt] };
                return mk("VMRS", format!("{dst}, FPSCR"));
            }
            return mk("VMSR", format!("FPSCR, {}", GPR[rt]));
        }
        return mk("VFP", format!("0x{hw1:04X} 0x{hw2:04X}"));
    }

    let opc1 = (((hw1 >> 7) & 1) << 2) | ((hw1 >> 4) & 3);
    let d_bit = (hw1 >> 6) & 1;
    let vn = hw1 & 0x0F;
    let vd = (hw2 >> 12) & 0x0F;
    let n_bit = (hw2 >> 7) & 1;
    let op = ((hw2 >> 6) & 1) != 0;
    let m_bit = (hw2 >> 5) & 1;
    let vm = hw2 & 0x0F;

    if sz {
        if opc1 == 0b111 && op && vn == 0 {
            return mk(
                "VMOV.F64",
                format!("D{}, D{}", d_idx(vd, d_bit), d_idx(vm, m_bit)),
            );
        }
        return mk("VFP.F64", format!("0x{hw1:04X} 0x{hw2:04X}"));
    }

    let sd = s_idx(vd, d_bit);
    let sn = s_idx(vn, n_bit);
    let sm = s_idx(vm, m_bit);
    let ops3 = || format!("S{sd}, S{sn}, S{sm}");

    match opc1 {
        0b000 => mk(if !op { "VMLA.F32" } else { "VMLS.F32" }, ops3()),
        0b001 => mk(if !op { "VNMLS.F32" } else { "VNMLA.F32" }, ops3()),
        0b010 => mk(if !op { "VMUL.F32" } else { "VNMUL.F32" }, ops3()),
        0b011 => mk(if !op { "VADD.F32" } else { "VSUB.F32" }, ops3()),
        0b100 if !op => mk("VDIV.F32", ops3()),
        0b101 => mk(if !op { "VFNMS.F32" } else { "VFNMA.F32" }, ops3()),
        0b110 => mk(if !op { "VFMA.F32" } else { "VFMS.F32" }, ops3()),
        0b111 if !op => {
            let imm8 = (((hw1 & 0x0F) << 4) | (hw2 & 0x0F)) as u8;
            mk("VMOV.F32", format!("S{sd}, #{}", vfp_expand_imm_f32(imm8)))
        }
        0b111 => {
            let e_bit = ((hw2 >> 7) & 1) != 0;
            match vn {
                0b0000 => mk(
                    if e_bit { "VABS.F32" } else { "VMOV.F32" },
                    format!("S{sd}, S{sm}"),
                ),
                0b0001 => mk(
                    if e_bit { "VSQRT.F32" } else { "VNEG.F32" },
                    format!("S{sd}, S{sm}"),
                ),
                0b0100 => mk(
                    if e_bit { "VCMPE.F32" } else { "VCMP.F32" },
                    format!("S{sd}, S{sm}"),
                ),
                0b0101 => mk(
                    if e_bit { "VCMPE.F32" } else { "VCMP.F32" },
                    format!("S{sd}, #0.0"),
                ),
                0b1000 => mk(
                    if e_bit {
                        "VCVT.F32.S32"
                    } else {
                        "VCVT.F32.U32"
                    },
                    format!("S{sd}, S{sm}"),
                ),
                0b1100 => mk(
                    if e_bit {
                        "VCVT.U32.F32"
                    } else {
                        "VCVTR.U32.F32"
                    },
                    format!("S{sd}, S{sm}"),
                ),
                0b1101 => mk(
                    if e_bit {
                        "VCVT.S32.F32"
                    } else {
                        "VCVTR.S32.F32"
                    },
                    format!("S{sd}, S{sm}"),
                ),
                _ => mk("VCVT", format!("S{sd}, S{sm}")),
            }
        }
        _ => mk("VFP", format!("0x{hw1:04X} 0x{hw2:04X}")),
    }
}
