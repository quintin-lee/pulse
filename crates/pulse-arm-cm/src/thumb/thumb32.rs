use super::{
    return_from_exception, trigger_usage_fault, EXC_BASE_RETURN, UFSR_DIVBYZERO, UFSR_UNDEFINSTR,
};
use crate::cpu::ArmCmMcu;
use crate::regs::{add_with_carry, XPSR_T};

#[inline]
fn is_armv6m_thumb32_allowed(hw1: u16, hw2: u16) -> bool {
    // ARMv6-M §A5.3: 仅 BL, MRS, MSR, DSB, DMB, ISB 为合法 32 位指令（排除 CLREX 等 ARMv7-M 扩展）
    let is_bl = (hw1 & 0xF800) == 0xF000 && (hw2 & 0xD000) == 0xD000;
    let is_mrs = hw1 == 0xF3EF && (hw2 & 0xF000) == 0x8000;
    let is_msr = (hw1 & 0xFFF0) == 0xF380 && (hw2 & 0xFF00) == 0x8800;
    let is_barrier = hw1 == 0xF3BF && matches!(hw2 & 0xFFF0, 0x8F40 | 0x8F50 | 0x8F60);
    is_bl || is_mrs || is_msr || is_barrier
}

pub(super) fn exec_thumb32(mcu: &mut ArmCmMcu, pc: u32, hw1: u16, hw2: u16) -> u8 {
    if mcu.periph.variant.is_cortex_m0_class() && !is_armv6m_thumb32_allowed(hw1, hw2) {
        trigger_usage_fault(mcu, pc, UFSR_UNDEFINSTR);
        return 1;
    }

    // Cortex-M4F FPv4-SP coprocessor instructions (CP10/CP11)
    if let Some(cycles) = crate::fpu::try_exec_vfp(mcu, pc, hw1, hw2) {
        return cycles;
    }

    // BL
    if (hw1 & 0xF800) == 0xF000 && (hw2 & 0xD000) == 0xD000 {
        let s = ((hw1 >> 10) & 1) as i32;
        let j1 = ((hw2 >> 13) & 1) as i32;
        let j2 = ((hw2 >> 11) & 1) as i32;
        let i1 = 1 ^ (j1 ^ s);
        let i2 = 1 ^ (j2 ^ s);
        let imm10 = (hw1 & 0x03FF) as i32;
        let imm11 = (hw2 & 0x07FF) as i32;
        let mut imm = (s << 24) | (i1 << 23) | (i2 << 22) | (imm10 << 12) | (imm11 << 1);
        if s != 0 {
            imm |= !0x01FF_FFFF;
        }
        mcu.regs.r[14] = pc.wrapping_add(4) | 1;
        mcu.regs.set_pc(pc.wrapping_add(4).wrapping_add(imm as u32));
        return 4;
    }

    // MRS Rd, SYSm
    if (hw1 & 0xFFE0) == 0xF3E0 && (hw2 & 0xD000) == 0x8000 {
        let rd = ((hw2 >> 8) & 0x0F) as usize;
        let sysm = (hw2 & 0xFF) as u8;
        let val = match sysm {
            0 => mcu.regs.xpsr & 0xF000_0000,
            1 | 2 => mcu.regs.xpsr & 0xF000_01FF,
            3 => mcu.regs.xpsr & !XPSR_T,
            5..=7 => mcu.regs.xpsr & 0x1FF,
            8 => mcu.regs.msp,
            9 => mcu.regs.psp,
            16 => mcu.regs.primask & 1,
            17 | 18 if !mcu.periph.variant.is_cortex_m0_class() => mcu.regs.basepri & 0xF0,
            19 if !mcu.periph.variant.is_cortex_m0_class() => mcu.regs.faultmask & 1,
            20 => mcu.regs.control & 0x06,
            _ => 0,
        };
        mcu.regs.set_reg(rd, val);
        return 4;
    }

    // MSR SYSm, Rn
    if (hw1 & 0xFFF0) == 0xF380 && (hw2 & 0xD000) == 0x8000 {
        let rn = (hw1 & 0x0F) as usize;
        let sysm = (hw2 & 0xFF) as u8;
        let val = mcu.regs.reg(rn);
        match sysm {
            0..=3 => {
                mcu.regs.xpsr = (mcu.regs.xpsr & 0x0FFF_FFFF) | (val & 0xF000_0000);
            }
            8 => {
                mcu.regs.msp = val & !0x03;
                if !mcu.regs.using_psp() {
                    mcu.regs.r[13] = mcu.regs.msp;
                }
            }
            9 => {
                mcu.regs.psp = val & !0x03;
                if mcu.regs.using_psp() {
                    mcu.regs.r[13] = mcu.regs.psp;
                }
            }
            16 => mcu.regs.primask = val & 1,
            17 if !mcu.periph.variant.is_cortex_m0_class() => mcu.regs.basepri = val & 0xF0,
            18 if !mcu.periph.variant.is_cortex_m0_class() => {
                let masked = val & 0xF0;
                if masked != 0 && (mcu.regs.basepri == 0 || masked < mcu.regs.basepri) {
                    mcu.regs.basepri = masked;
                }
            }
            19 if !mcu.periph.variant.is_cortex_m0_class() => mcu.regs.faultmask = val & 1,
            20 if !mcu.regs.in_handler => {
                let fp_mask = if mcu.periph.variant.has_fpu() {
                    0x06
                } else {
                    0x02
                };
                mcu.regs.control = val & fp_mask;
                mcu.regs.r[13] = mcu.regs.sp();
            }
            _ => {}
        }
        return 4;
    }

    // DSB / DMB / ISB / CLREX
    if hw1 == 0xF3BF && (hw2 & 0xFF00) == 0x8F00 {
        if (hw2 & 0x00F0) == 0x0020 {
            mcu.exclusive_active = false;
        }
        return 2;
    }

    // 32-bit Hints (NOP.W / YIELD.W / WFE.W / WFI.W / SEV.W)
    if hw1 == 0xF3AF && (hw2 & 0xD000) == 0x8000 {
        match hw2 & 0x00FF {
            0x02 | 0x03 => {
                // WFE.W / WFI.W
                mcu.enter_sleep();
            }
            _ => {}
        }
        return 1;
    }

    // LDREX / STREX (32-bit word): 1110 1000 010L Rn | Rt Rd imm8
    if (hw1 & 0xFFE0) == 0xE840 {
        let is_load = (hw1 & 0x0010) != 0;
        let rn = (hw1 & 0x0F) as usize;
        let rt = ((hw2 >> 12) & 0x0F) as usize;
        let rd = ((hw2 >> 8) & 0x0F) as usize;
        let imm = ((hw2 & 0xFF) as u32) << 2;
        let addr = mcu.regs.reg(rn).wrapping_add(imm);
        if is_load {
            let val = mcu.bus_read32(addr);
            mcu.regs.set_reg(rt, val);
            mcu.exclusive_active = true;
        } else if mcu.exclusive_active {
            mcu.bus_write32(addr, mcu.regs.reg(rt));
            mcu.exclusive_active = false;
            mcu.regs.set_reg(rd, 0);
        } else {
            mcu.regs.set_reg(rd, 1);
        }
        return 2;
    }

    // LDREXB / STREXB / LDREXH / STREXH: 1110 1000 110L Rn | Rt 1111 010 sz Rd
    if (hw1 & 0xFFE0) == 0xE8C0 && (hw2 & 0x00E0) == 0x0040 {
        let is_load = (hw1 & 0x0010) != 0;
        let is_half = (hw2 & 0x0010) != 0;
        let rn = (hw1 & 0x0F) as usize;
        let rt = ((hw2 >> 12) & 0x0F) as usize;
        let rd = (hw2 & 0x0F) as usize;
        let addr = mcu.regs.reg(rn);
        if is_load {
            let val = if is_half {
                mcu.bus_read16(addr) as u32
            } else {
                mcu.bus_read8(addr) as u32
            };
            mcu.regs.set_reg(rt, val);
            mcu.exclusive_active = true;
        } else if mcu.exclusive_active {
            let val = mcu.regs.reg(rt);
            if is_half {
                mcu.bus_write16(addr, val as u16);
            } else {
                mcu.bus_write8(addr, val as u8);
            }
            mcu.exclusive_active = false;
            mcu.regs.set_reg(rd, 0);
        } else {
            mcu.regs.set_reg(rd, 1);
        }
        return 2;
    }

    // B.W (unconditional 32-bit branch): 11110 S imm10 | 10 J1 1 J2 imm11
    if (hw1 & 0xF800) == 0xF000 && (hw2 & 0xD000) == 0x9000 {
        let s = ((hw1 >> 10) & 1) as i32;
        let j1 = ((hw2 >> 13) & 1) as i32;
        let j2 = ((hw2 >> 11) & 1) as i32;
        let i1 = 1 ^ (j1 ^ s);
        let i2 = 1 ^ (j2 ^ s);
        let imm10 = (hw1 & 0x03FF) as i32;
        let imm11 = (hw2 & 0x07FF) as i32;
        let mut imm = (s << 24) | (i1 << 23) | (i2 << 22) | (imm10 << 12) | (imm11 << 1);
        if s != 0 {
            imm |= !0x01FF_FFFF;
        }
        mcu.regs.set_pc(pc.wrapping_add(4).wrapping_add(imm as u32));
        return 2;
    }

    // B<cond>.W (conditional 32-bit branch): 11110 S cond imm6 | 10 J1 0 J2 imm11 (cond < 14)
    if (hw1 & 0xF800) == 0xF000 && (hw2 & 0xD000) == 0x8000 {
        let cond = ((hw1 >> 6) & 0x0F) as u8;
        if cond < 14 {
            if mcu.regs.cond_passed(cond) {
                let s = ((hw1 >> 10) & 1) as i32;
                let j1 = ((hw2 >> 13) & 1) as i32;
                let j2 = ((hw2 >> 11) & 1) as i32;
                let imm6 = (hw1 & 0x003F) as i32;
                let imm11 = (hw2 & 0x07FF) as i32;
                let mut imm = (s << 20) | (j2 << 19) | (j1 << 18) | (imm6 << 12) | (imm11 << 1);
                if s != 0 {
                    imm |= !0x001F_FFFF;
                }
                mcu.regs.set_pc(pc.wrapping_add(4).wrapping_add(imm as u32));
                return 2;
            }
            return 1;
        }
    }

    // MOVW / MOVT (32-bit immediate 16-bit load)
    if ((hw1 & 0xFBF0) == 0xF240 || (hw1 & 0xFBF0) == 0xF2C0) && (hw2 & 0x8000) == 0 {
        let is_top = (hw1 & 0x0080) != 0;
        let i = ((hw1 >> 10) & 1) as u32;
        let imm4 = (hw1 & 0x0F) as u32;
        let imm3 = ((hw2 >> 12) & 0x07) as u32;
        let rd = ((hw2 >> 8) & 0x0F) as usize;
        let imm8 = (hw2 & 0xFF) as u32;
        let imm16 = (imm4 << 12) | (i << 11) | (imm3 << 8) | imm8;
        if is_top {
            let cur = mcu.regs.reg(rd);
            mcu.regs.set_reg(rd, (cur & 0xFFFF) | (imm16 << 16));
        } else {
            mcu.regs.set_reg(rd, imm16);
        }
        return 1;
    }

    // ADDW / SUBW (12-bit imm): 11110 i 10 0|1 010 imm4 | 0 imm3 rd imm8
    if ((hw1 & 0xFBF0) == 0xF200 || (hw1 & 0xFBF0) == 0xF2A0) && (hw2 & 0x8000) == 0 {
        let is_sub = (hw1 & 0x00A0) == 0x00A0;
        let i = ((hw1 >> 10) & 1) as u32;
        let rn = (hw1 & 0x0F) as usize;
        let imm3 = ((hw2 >> 12) & 0x07) as u32;
        let rd = ((hw2 >> 8) & 0x0F) as usize;
        let imm8 = (hw2 & 0xFF) as u32;
        let imm12 = (i << 11) | (imm3 << 8) | imm8;
        let base = if rn == 15 {
            pc.wrapping_add(4) & !3
        } else {
            mcu.regs.reg(rn)
        };
        let res = if is_sub {
            base.wrapping_sub(imm12)
        } else {
            base.wrapping_add(imm12)
        };
        mcu.regs.set_reg(rd, res);
        return 1;
    }

    // BFC / BFI / SBFX / UBFX
    if (hw1 & 0xFB10) == 0xF300 && (hw2 & 0x8000) == 0 {
        let op = (hw1 >> 4) & 0x1F;
        let rn = (hw1 & 0x0F) as usize;
        let rd = ((hw2 >> 8) & 0x0F) as usize;
        let lsb = (((hw2 >> 12) & 0x07) << 2) | ((hw2 >> 6) & 0x03);
        let widthm1 = (hw2 & 0x1F) as u32;
        let width = (widthm1 + 1).min(32);
        let mask = if width == 32 {
            u32::MAX
        } else {
            (1u32 << width) - 1
        };
        match op {
            0x1C => {
                // UBFX
                let val = (mcu.regs.reg(rn) >> lsb) & mask;
                mcu.regs.set_reg(rd, val);
                return 1;
            }
            0x14 => {
                // SBFX
                let raw = (mcu.regs.reg(rn) >> lsb) & mask;
                let sign_bit = 1u32 << (width - 1);
                let val = if (raw & sign_bit) != 0 && width < 32 {
                    raw | !mask
                } else {
                    raw
                };
                mcu.regs.set_reg(rd, val);
                return 1;
            }
            0x16 => {
                // BFI / BFC
                let msb = widthm1;
                let w = msb.saturating_sub(lsb as u32) + 1;
                let m = if w >= 32 { u32::MAX } else { (1u32 << w) - 1 };
                let clear_mask = m.wrapping_shl(lsb as u32);
                let dst = mcu.regs.reg(rd) & !clear_mask;
                let src = if rn == 15 {
                    0
                } else {
                    (mcu.regs.reg(rn) & m).wrapping_shl(lsb as u32)
                };
                mcu.regs.set_reg(rd, dst | src);
                return 1;
            }
            _ => {}
        }
    }

    // Data-processing modified immediate (11110 i 0 op S rn | 0 imm3 rd imm8)
    if (hw1 & 0xFA00) == 0xF000 && (hw2 & 0x8000) == 0 {
        let i = ((hw1 >> 10) & 1) as u32;
        let op = ((hw1 >> 5) & 0x0F) as u8;
        let set_flags = ((hw1 >> 4) & 1) != 0;
        let rn = (hw1 & 0x0F) as usize;
        let imm3 = ((hw2 >> 12) & 0x07) as u32;
        let rd = ((hw2 >> 8) & 0x0F) as usize;
        let imm8 = (hw2 & 0xFF) as u32;
        let (imm32, imm_c) = thumb_expand_imm_c((i << 11) | (imm3 << 8) | imm8, mcu.regs.flag_c());
        let lhs = if rn == 15 { 0 } else { mcu.regs.reg(rn) };
        return exec_t2_alu(mcu, op, set_flags, rn, rd, lhs, imm32, imm_c);
    }

    // Data-processing shifted register (11101 01 op S rn | 0 imm3 rd imm2 type rm)
    if (hw1 & 0xFE00) == 0xEA00 && (hw2 & 0x8000) == 0 {
        let op = ((hw1 >> 5) & 0x0F) as u8;
        let set_flags = ((hw1 >> 4) & 1) != 0;
        let rn = (hw1 & 0x0F) as usize;
        let imm3 = ((hw2 >> 12) & 0x07) as u32;
        let rd = ((hw2 >> 8) & 0x0F) as usize;
        let imm2 = ((hw2 >> 6) & 0x03) as u32;
        let stype = ((hw2 >> 4) & 0x03) as u8;
        let rm = (hw2 & 0x0F) as usize;
        let shift_n = (imm3 << 2) | imm2;
        let (shifted, sh_c) = shift_c(mcu.regs.reg(rm), stype, shift_n, mcu.regs.flag_c());
        let lhs = if rn == 15 { 0 } else { mcu.regs.reg(rn) };
        return exec_t2_alu(mcu, op, set_flags, rn, rd, lhs, shifted, sh_c);
    }

    // 32-bit LDMIA / STMIA / PUSH.W / POP.W / LDMDB / STMDB
    if (hw1 & 0xFFC0) == 0xE880 || (hw1 & 0xFFC0) == 0xE900 {
        let is_db = (hw1 & 0xFFC0) == 0xE900;
        let is_load = (hw1 & 0x0010) != 0;
        let writeback = (hw1 & 0x0020) != 0;
        let rn = (hw1 & 0x0F) as usize;
        let reglist = hw2;
        let count = reglist.count_ones();
        let base = mcu.regs.reg(rn);
        let mut addr = if is_db {
            base.wrapping_sub(count * 4)
        } else {
            base
        };
        let mut cycles = (count as u8).saturating_add(1);
        if writeback && (!is_load || (reglist & (1 << rn)) == 0) {
            let new_base = if is_db {
                base.wrapping_sub(count * 4)
            } else {
                base.wrapping_add(count * 4)
            };
            mcu.regs.set_reg(rn, new_base);
        }
        for i in 0..16usize {
            if (reglist & (1 << i)) != 0 {
                if is_load {
                    let val = mcu.bus_read32(addr);
                    if i == 15 {
                        if mcu.regs.in_handler && val >= EXC_BASE_RETURN {
                            return_from_exception(mcu, pc, val);
                        } else {
                            mcu.regs.set_pc(val);
                        }
                        cycles = cycles.saturating_add(1);
                    } else {
                        mcu.regs.set_reg(i, val);
                    }
                } else {
                    let val = if i == 15 {
                        pc.wrapping_add(4)
                    } else {
                        mcu.regs.reg(i)
                    };
                    mcu.bus_write32(addr, val);
                }
                addr = addr.wrapping_add(4);
            }
        }
        return cycles;
    }

    // 32-bit STRD / LDRD (immediate & literal)
    // Encoding: 1110 100 P U 1 W L Rn | Rt Rt2 imm8 (with P==1 || W==1)
    if (hw1 & 0xFE40) == 0xE840 && (hw1 & 0x0120) != 0 {
        let p = (hw1 & 0x0100) != 0;
        let u = (hw1 & 0x0080) != 0;
        let w = (hw1 & 0x0020) != 0;
        let is_load = (hw1 & 0x0010) != 0;
        let rn = (hw1 & 0x0F) as usize;
        let rt = ((hw2 >> 12) & 0x0F) as usize;
        let rt2 = ((hw2 >> 8) & 0x0F) as usize;
        let imm32 = ((hw2 & 0x00FF) as u32) << 2;
        let base = if rn == 15 {
            pc.wrapping_add(4) & !3
        } else {
            mcu.regs.reg(rn)
        };
        let offset_addr = if u {
            base.wrapping_add(imm32)
        } else {
            base.wrapping_sub(imm32)
        };
        let addr = if p { offset_addr } else { base };
        if is_load {
            let val1 = mcu.bus_read32(addr);
            let val2 = mcu.bus_read32(addr.wrapping_add(4));
            if w && rn != 15 {
                mcu.regs.set_reg(rn, offset_addr);
            }
            mcu.regs.set_reg(rt, val1);
            mcu.regs.set_reg(rt2, val2);
        } else {
            mcu.bus_write32(addr, mcu.regs.reg(rt));
            mcu.bus_write32(addr.wrapping_add(4), mcu.regs.reg(rt2));
            if w && rn != 15 {
                mcu.regs.set_reg(rn, offset_addr);
            }
        }
        return 3;
    }

    // TBB / TBH
    if (hw1 & 0xFFF0) == 0xE8D0 && (hw2 & 0xFFE0) == 0xF000 {
        let is_half = (hw2 & 0x0010) != 0;
        let rn = (hw1 & 0x0F) as usize;
        let rm = (hw2 & 0x0F) as usize;
        let base = if rn == 15 {
            pc.wrapping_add(4)
        } else {
            mcu.regs.reg(rn)
        };
        let idx = mcu.regs.reg(rm);
        let offset = if is_half {
            (mcu.bus_read16(base.wrapping_add(idx * 2)) as u32) * 2
        } else {
            (mcu.bus_read8(base.wrapping_add(idx)) as u32) * 2
        };
        mcu.regs.set_pc(pc.wrapping_add(4).wrapping_add(offset));
        return 3;
    }

    // 32-bit Single Data Transfer (LDR.W / STR.W / LDRB.W / STRB.W / LDRH.W / STRH.W / LDRSB.W / LDRSH.W)
    if (hw1 & 0xFE00) == 0xF800 {
        let size = (hw1 >> 5) & 3; // 0=B, 1=H, 2=W
        let is_load = (hw1 & 0x0010) != 0;
        let is_signed = (hw1 & 0x0100) != 0;
        let is_imm12 = (hw1 & 0x0080) != 0;
        let rn = (hw1 & 0x0F) as usize;
        let rt = ((hw2 >> 12) & 0x0F) as usize;

        let addr = if rn == 15 {
            let imm12 = (hw2 & 0x0FFF) as u32;
            let base = pc.wrapping_add(4) & !3;
            if is_imm12 {
                base.wrapping_add(imm12)
            } else {
                base.wrapping_sub(imm12)
            }
        } else if is_imm12 {
            mcu.regs.reg(rn).wrapping_add((hw2 & 0x0FFF) as u32)
        } else if (hw2 & 0x0FC0) == 0 {
            // Register shifted offset
            let rm = (hw2 & 0x0F) as usize;
            let sh = ((hw2 >> 4) & 3) as u32;
            mcu.regs
                .reg(rn)
                .wrapping_add(mcu.regs.reg(rm).wrapping_shl(sh))
        } else {
            // 8-bit imm pre/post-indexed (P=bit10, U=bit9, W=bit8)
            let p = (hw2 & 0x0400) != 0;
            let u = (hw2 & 0x0200) != 0;
            let w = (hw2 & 0x0100) != 0;
            let imm8 = (hw2 & 0xFF) as u32;
            let base = mcu.regs.reg(rn);
            let off_addr = if u {
                base.wrapping_add(imm8)
            } else {
                base.wrapping_sub(imm8)
            };
            if w {
                mcu.regs.set_reg(rn, off_addr);
            }
            if p {
                off_addr
            } else {
                base
            }
        };

        if is_load {
            let val = match (size, is_signed) {
                (0, false) => mcu.bus_read8(addr) as u32,
                (0, true) => (mcu.bus_read8(addr) as i8) as i32 as u32,
                (1, false) => mcu.bus_read16(addr) as u32,
                (1, true) => (mcu.bus_read16(addr) as i16) as i32 as u32,
                _ => mcu.bus_read32(addr),
            };
            if rt == 15 {
                if size == 2 {
                    if mcu.regs.in_handler && val >= EXC_BASE_RETURN {
                        return_from_exception(mcu, pc, val);
                    } else {
                        mcu.regs.set_pc(val);
                    }
                }
                // size 0/1 with Rt=15 encodes PLD/PLI hint: do not branch
            } else {
                mcu.regs.set_reg(rt, val);
            }
        } else {
            let val = mcu.regs.reg(rt);
            match size {
                0 => mcu.bus_write8(addr, val as u8),
                1 => mcu.bus_write16(addr, val as u16),
                _ => mcu.bus_write32(addr, val),
            }
        }
        return 2;
    }

    // 32-bit register shift (LSL.W / LSR.W / ASR.W / ROR.W)
    // Encoding: 1111 1010 0 op1[1:0] S Rn | 1111 Rd 0000 Rm
    if (hw1 & 0xFF80) == 0xFA00 && (hw2 & 0xF0F0) == 0xF000 {
        let op1 = ((hw1 >> 5) & 0x03) as u8;
        let set_flags = (hw1 & 0x0010) != 0;
        let rn = (hw1 & 0x0F) as usize;
        let rd = ((hw2 >> 8) & 0x0F) as usize;
        let rm = (hw2 & 0x0F) as usize;
        let n = mcu.regs.reg(rm) & 0xFF;
        let (res, c) = reg_shift_c(mcu.regs.reg(rn), op1, n, mcu.regs.flag_c());
        mcu.regs.set_reg(rd, res);
        if set_flags {
            mcu.regs.set_nzc(res, c);
        }
        return 1;
    }

    // 32-bit Extend / Extend-and-Add (SXTH.W / UXTH.W / SXTB16 / UXTB16 / SXTB.W / UXTB.W and *TA* variants)
    // Encoding: 1111 1010 0 op[2:0] Rn | 1111 Rd 10 rot[1:0] Rm (op = 0..=5)
    if (hw1 & 0xFF80) == 0xFA00 && (hw2 & 0xF0C0) == 0xF080 {
        let op = (hw1 >> 4) & 0x07;
        if op <= 5 {
            let rn = (hw1 & 0x0F) as usize;
            let rd = ((hw2 >> 8) & 0x0F) as usize;
            let rot = (((hw2 >> 4) & 0x03) as u32) << 3;
            let rm = (hw2 & 0x0F) as usize;
            let rotated = mcu.regs.reg(rm).rotate_right(rot);
            let res = match op {
                0 => {
                    let ext = rotated as u16 as i16 as i32 as u32;
                    if rn == 15 {
                        ext
                    } else {
                        mcu.regs.reg(rn).wrapping_add(ext)
                    }
                }
                1 => {
                    let ext = rotated & 0xFFFF;
                    if rn == 15 {
                        ext
                    } else {
                        mcu.regs.reg(rn).wrapping_add(ext)
                    }
                }
                2 => {
                    let lo = (rotated as u8 as i8 as i16) as u16;
                    let hi = ((rotated >> 16) as u8 as i8 as i16) as u16;
                    if rn == 15 {
                        (lo as u32) | ((hi as u32) << 16)
                    } else {
                        let base = mcu.regs.reg(rn);
                        let rlo = (base as u16).wrapping_add(lo);
                        let rhi = ((base >> 16) as u16).wrapping_add(hi);
                        (rlo as u32) | ((rhi as u32) << 16)
                    }
                }
                3 => {
                    let lo = (rotated & 0xFF) as u16;
                    let hi = ((rotated >> 16) & 0xFF) as u16;
                    if rn == 15 {
                        (lo as u32) | ((hi as u32) << 16)
                    } else {
                        let base = mcu.regs.reg(rn);
                        let rlo = (base as u16).wrapping_add(lo);
                        let rhi = ((base >> 16) as u16).wrapping_add(hi);
                        (rlo as u32) | ((rhi as u32) << 16)
                    }
                }
                4 => {
                    let ext = rotated as u8 as i8 as i32 as u32;
                    if rn == 15 {
                        ext
                    } else {
                        mcu.regs.reg(rn).wrapping_add(ext)
                    }
                }
                _ => {
                    let ext = rotated & 0xFF;
                    if rn == 15 {
                        ext
                    } else {
                        mcu.regs.reg(rn).wrapping_add(ext)
                    }
                }
            };
            mcu.regs.set_reg(rd, res);
            return 1;
        }
    }

    // CLZ / RBIT
    if (hw1 & 0xFFF0) == 0xFAB0 && (hw2 & 0xF0F0) == 0xF080 {
        let rd = ((hw2 >> 8) & 0x0F) as usize;
        let rm = (hw2 & 0x0F) as usize;
        mcu.regs.set_reg(rd, mcu.regs.reg(rm).leading_zeros());
        return 1;
    }
    if (hw1 & 0xFFF0) == 0xFA90 && (hw2 & 0xF0F0) == 0xF0A0 {
        let rd = ((hw2 >> 8) & 0x0F) as usize;
        let rm = (hw2 & 0x0F) as usize;
        mcu.regs.set_reg(rd, mcu.regs.reg(rm).reverse_bits());
        return 1;
    }
    // REV.W / REV16.W / REVSH.W
    if (hw1 & 0xFFF0) == 0xFA90 && (hw2 & 0xF0C0) == 0xF080 {
        let op = (hw2 >> 4) & 0x03;
        let rd = ((hw2 >> 8) & 0x0F) as usize;
        let rm = (hw2 & 0x0F) as usize;
        let v = mcu.regs.reg(rm);
        let res = match op {
            0 => v.swap_bytes(),
            1 => {
                ((v as u16).swap_bytes() as u32) | ((((v >> 16) as u16).swap_bytes() as u32) << 16)
            }
            3 => ((v as u16).swap_bytes() as i16) as i32 as u32,
            _ => v,
        };
        mcu.regs.set_reg(rd, res);
        return 1;
    }

    // MUL / MLA / MLS / UDIV / SDIV / UMULL / SMULL
    if (hw1 & 0xFFF0) == 0xFB00 && (hw2 & 0x00F0) == 0x0000 {
        let rn = (hw1 & 0x0F) as usize;
        let ra = ((hw2 >> 12) & 0x0F) as usize;
        let rd = ((hw2 >> 8) & 0x0F) as usize;
        let rm = (hw2 & 0x0F) as usize;
        let prod = mcu.regs.reg(rn).wrapping_mul(mcu.regs.reg(rm));
        let res = if ra == 15 {
            prod
        } else {
            mcu.regs.reg(ra).wrapping_add(prod)
        };
        mcu.regs.set_reg(rd, res);
        return 1;
    }
    if (hw1 & 0xFFF0) == 0xFB00 && (hw2 & 0x00F0) == 0x0010 {
        let rn = (hw1 & 0x0F) as usize;
        let ra = ((hw2 >> 12) & 0x0F) as usize;
        let rd = ((hw2 >> 8) & 0x0F) as usize;
        let rm = (hw2 & 0x0F) as usize;
        let res = mcu
            .regs
            .reg(ra)
            .wrapping_sub(mcu.regs.reg(rn).wrapping_mul(mcu.regs.reg(rm)));
        mcu.regs.set_reg(rd, res);
        return 1;
    }
    if (hw1 & 0xFFF0) == 0xFBB0 && (hw2 & 0xF0F0) == 0xF0F0 {
        let rn = (hw1 & 0x0F) as usize;
        let rd = ((hw2 >> 8) & 0x0F) as usize;
        let rm = (hw2 & 0x0F) as usize;
        let d = mcu.regs.reg(rm);
        if d == 0 && (mcu.periph.scb.ccr & (1 << 4)) != 0 {
            trigger_usage_fault(mcu, pc, UFSR_DIVBYZERO);
            return 1;
        }
        mcu.regs
            .set_reg(rd, mcu.regs.reg(rn).checked_div(d).unwrap_or(0));
        return 4;
    }
    if (hw1 & 0xFFF0) == 0xFB90 && (hw2 & 0xF0F0) == 0xF0F0 {
        let rn = (hw1 & 0x0F) as usize;
        let rd = ((hw2 >> 8) & 0x0F) as usize;
        let rm = (hw2 & 0x0F) as usize;
        let a = mcu.regs.reg(rn) as i32;
        let b = mcu.regs.reg(rm) as i32;
        if b == 0 && (mcu.periph.scb.ccr & (1 << 4)) != 0 {
            trigger_usage_fault(mcu, pc, UFSR_DIVBYZERO);
            return 1;
        }
        let q = if b == 0 { 0 } else { a.wrapping_div(b) as u32 };
        mcu.regs.set_reg(rd, q);
        return 4;
    }
    if ((hw1 & 0xFFF0) == 0xFBA0 || (hw1 & 0xFFF0) == 0xFB80) && (hw2 & 0x00F0) == 0x0000 {
        let signed = (hw1 & 0xFFF0) == 0xFB80;
        let rn = (hw1 & 0x0F) as usize;
        let rd_lo = ((hw2 >> 12) & 0x0F) as usize;
        let rd_hi = ((hw2 >> 8) & 0x0F) as usize;
        let rm = (hw2 & 0x0F) as usize;
        let prod: u64 = if signed {
            ((mcu.regs.reg(rn) as i32 as i64).wrapping_mul(mcu.regs.reg(rm) as i32 as i64)) as u64
        } else {
            (mcu.regs.reg(rn) as u64).wrapping_mul(mcu.regs.reg(rm) as u64)
        };
        mcu.regs.set_reg(rd_lo, prod as u32);
        mcu.regs.set_reg(rd_hi, (prod >> 32) as u32);
        return 2;
    }

    trigger_usage_fault(mcu, pc, UFSR_UNDEFINSTR);
    1
}

fn thumb_expand_imm_c(imm12: u32, carry_in: bool) -> (u32, bool) {
    if (imm12 >> 10) == 0 {
        let b = imm12 & 0xFF;
        let val = match (imm12 >> 8) & 3 {
            0 => b,
            1 => (b << 16) | b,
            2 => (b << 24) | (b << 8),
            _ => (b << 24) | (b << 16) | (b << 8) | b,
        };
        (val, carry_in)
    } else {
        let unrot = 0x80u32 | (imm12 & 0x7F);
        let rot = imm12 >> 7;
        let val = unrot.rotate_right(rot);
        (val, (val >> 31) != 0)
    }
}

fn reg_shift_c(val: u32, op1: u8, n: u32, carry_in: bool) -> (u32, bool) {
    if n == 0 {
        return (val, carry_in);
    }
    match op1 {
        0 => {
            if n < 32 {
                (val << n, ((val >> (32 - n)) & 1) != 0)
            } else if n == 32 {
                (0, (val & 1) != 0)
            } else {
                (0, false)
            }
        }
        1 => {
            if n < 32 {
                (val >> n, ((val >> (n - 1)) & 1) != 0)
            } else if n == 32 {
                (0, (val >> 31) != 0)
            } else {
                (0, false)
            }
        }
        2 => {
            if n < 32 {
                (
                    ((val as i32) >> n) as u32,
                    (((val as i32) >> (n - 1)) & 1) != 0,
                )
            } else if (val as i32) < 0 {
                (0xFFFF_FFFF, true)
            } else {
                (0, false)
            }
        }
        _ => {
            let r = n & 31;
            if r == 0 {
                (val, (val >> 31) != 0)
            } else {
                let res = val.rotate_right(r);
                (res, (res >> 31) != 0)
            }
        }
    }
}

fn shift_c(val: u32, stype: u8, n: u32, carry_in: bool) -> (u32, bool) {
    if n == 0 {
        return match stype {
            1 => (0, (val >> 31) != 0), // LSR #32
            2 => (
                if (val as i32) < 0 { 0xFFFF_FFFF } else { 0 },
                (val >> 31) != 0,
            ), // ASR #32
            3 => {
                // RRX
                let c = (val & 1) != 0;
                (((carry_in as u32) << 31) | (val >> 1), c)
            }
            _ => (val, carry_in),
        };
    }
    match stype {
        0 => (val.wrapping_shl(n), ((val >> (32 - n)) & 1) != 0),
        1 => (val >> n, ((val >> (n - 1)) & 1) != 0),
        2 => (
            ((val as i32) >> n) as u32,
            (((val as i32) >> (n - 1)) & 1) != 0,
        ),
        _ => {
            let rot = n & 31;
            let r = val.rotate_right(rot);
            (r, (r >> 31) != 0)
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn exec_t2_alu(
    mcu: &mut ArmCmMcu,
    op: u8,
    set_flags: bool,
    rn: usize,
    rd: usize,
    lhs: u32,
    rhs: u32,
    sh_c: bool,
) -> u8 {
    let write_rd = rd != 15;
    match op {
        0x0 => {
            let r = lhs & rhs;
            if write_rd {
                mcu.regs.set_reg(rd, r);
            }
            if set_flags {
                mcu.regs.set_nzc(r, sh_c);
            }
        }
        0x1 => {
            let r = lhs & !rhs;
            if write_rd {
                mcu.regs.set_reg(rd, r);
            }
            if set_flags {
                mcu.regs.set_nzc(r, sh_c);
            }
        }
        0x2 => {
            let r = if rn == 15 { rhs } else { lhs | rhs };
            if write_rd {
                mcu.regs.set_reg(rd, r);
            }
            if set_flags {
                mcu.regs.set_nzc(r, sh_c);
            }
        }
        0x3 => {
            let r = if rn == 15 { !rhs } else { lhs | !rhs };
            if write_rd {
                mcu.regs.set_reg(rd, r);
            }
            if set_flags {
                mcu.regs.set_nzc(r, sh_c);
            }
        }
        0x4 => {
            let r = lhs ^ rhs;
            if write_rd {
                mcu.regs.set_reg(rd, r);
            }
            if set_flags {
                mcu.regs.set_nzc(r, sh_c);
            }
        }
        0x8 => {
            let (r, c, v) = add_with_carry(lhs, rhs, false);
            if write_rd {
                mcu.regs.set_reg(rd, r);
            }
            if set_flags {
                mcu.regs.set_nzcv(r, c, v);
            }
        }
        0xA => {
            let (r, c, v) = add_with_carry(lhs, rhs, mcu.regs.flag_c());
            if write_rd {
                mcu.regs.set_reg(rd, r);
            }
            if set_flags {
                mcu.regs.set_nzcv(r, c, v);
            }
        }
        0xB => {
            let (r, c, v) = add_with_carry(lhs, !rhs, mcu.regs.flag_c());
            if write_rd {
                mcu.regs.set_reg(rd, r);
            }
            if set_flags {
                mcu.regs.set_nzcv(r, c, v);
            }
        }
        0xD => {
            let (r, c, v) = add_with_carry(lhs, !rhs, true);
            if write_rd {
                mcu.regs.set_reg(rd, r);
            }
            if set_flags {
                mcu.regs.set_nzcv(r, c, v);
            }
        }
        0xE => {
            let (r, c, v) = add_with_carry(!lhs, rhs, true);
            if write_rd {
                mcu.regs.set_reg(rd, r);
            }
            if set_flags {
                mcu.regs.set_nzcv(r, c, v);
            }
        }
        _ => {}
    }
    1
}
