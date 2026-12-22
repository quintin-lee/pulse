use super::{
    handle_svc, return_from_exception, trigger_usage_fault, EXC_BASE_RETURN, UFSR_UNDEFINSTR,
};
use crate::cpu::ArmCmMcu;
use crate::regs::add_with_carry;

pub(super) fn exec_shift_add_sub(mcu: &mut ArmCmMcu, hw1: u16) -> u8 {
    let op = (hw1 >> 11) & 3;
    let imm5 = ((hw1 >> 6) & 0x1F) as u32;
    let rm = ((hw1 >> 3) & 7) as usize;
    let rd = (hw1 & 7) as usize;

    if op == 3 {
        let sub = (hw1 >> 9) & 3;
        let rn = rm;
        let rm_or_imm = ((hw1 >> 6) & 7) as u32;
        let lhs = mcu.regs.r[rn];
        let rhs = if (sub & 2) == 0 {
            mcu.regs.r[rm_or_imm as usize]
        } else {
            rm_or_imm
        };
        let (res, carry, ov) = if (sub & 1) == 0 {
            add_with_carry(lhs, rhs, false)
        } else {
            add_with_carry(lhs, !rhs, true)
        };
        mcu.regs.r[rd] = res;
        mcu.regs.set_nzcv(res, carry, ov);
        return 1;
    }

    let val = mcu.regs.r[rm];
    let mut carry = mcu.regs.flag_c();
    let res = match op {
        0 => {
            // LSLS
            if imm5 != 0 {
                carry = ((val >> (32 - imm5)) & 1) != 0;
                val.wrapping_shl(imm5)
            } else {
                val
            }
        }
        1 => {
            // LSRS
            let sh = if imm5 == 0 { 32 } else { imm5 };
            carry = if sh == 32 {
                (val >> 31) != 0
            } else {
                ((val >> (sh - 1)) & 1) != 0
            };
            if sh == 32 {
                0
            } else {
                val >> sh
            }
        }
        _ => {
            // ASRS
            let sh = if imm5 == 0 { 32 } else { imm5 };
            carry = if sh == 32 {
                (val >> 31) != 0
            } else {
                ((val >> (sh - 1)) & 1) != 0
            };
            if sh == 32 {
                if (val as i32) < 0 {
                    u32::MAX
                } else {
                    0
                }
            } else {
                ((val as i32) >> sh) as u32
            }
        }
    };
    mcu.regs.r[rd] = res;
    mcu.regs.set_nzc(res, carry);
    1
}

pub(super) fn exec_imm8_ops(mcu: &mut ArmCmMcu, hw1: u16) -> u8 {
    let op = (hw1 >> 11) & 3;
    let rd = ((hw1 >> 8) & 7) as usize;
    let imm8 = (hw1 & 0xFF) as u32;
    let lhs = mcu.regs.r[rd];
    match op {
        0 => {
            mcu.regs.r[rd] = imm8;
            mcu.regs.set_nz(imm8);
        }
        1 => {
            let (res, c, v) = add_with_carry(lhs, !imm8, true);
            mcu.regs.set_nzcv(res, c, v);
        }
        2 => {
            let (res, c, v) = add_with_carry(lhs, imm8, false);
            mcu.regs.r[rd] = res;
            mcu.regs.set_nzcv(res, c, v);
        }
        _ => {
            let (res, c, v) = add_with_carry(lhs, !imm8, true);
            mcu.regs.r[rd] = res;
            mcu.regs.set_nzcv(res, c, v);
        }
    }
    1
}

pub(super) fn exec_dp_hi_ldr_mem(mcu: &mut ArmCmMcu, pc: u32, hw1: u16) -> u8 {
    let sub = (hw1 >> 10) & 7;
    match sub {
        0 => {
            let op = (hw1 >> 6) & 0xF;
            let rm = ((hw1 >> 3) & 7) as usize;
            let rd = (hw1 & 7) as usize;
            let a = mcu.regs.r[rd];
            let b = mcu.regs.r[rm];
            match op {
                0 => {
                    let r = a & b;
                    mcu.regs.r[rd] = r;
                    mcu.regs.set_nz(r);
                }
                1 => {
                    let r = a ^ b;
                    mcu.regs.r[rd] = r;
                    mcu.regs.set_nz(r);
                }
                2 => {
                    let sh = b & 0xFF;
                    let (r, c) = if sh == 0 {
                        (a, mcu.regs.flag_c())
                    } else if sh < 32 {
                        (a << sh, ((a >> (32 - sh)) & 1) != 0)
                    } else if sh == 32 {
                        (0, (a & 1) != 0)
                    } else {
                        (0, false)
                    };
                    mcu.regs.r[rd] = r;
                    mcu.regs.set_nzc(r, c);
                }
                3 => {
                    let sh = b & 0xFF;
                    let (r, c) = if sh == 0 {
                        (a, mcu.regs.flag_c())
                    } else if sh < 32 {
                        (a >> sh, ((a >> (sh - 1)) & 1) != 0)
                    } else if sh == 32 {
                        (0, (a >> 31) != 0)
                    } else {
                        (0, false)
                    };
                    mcu.regs.r[rd] = r;
                    mcu.regs.set_nzc(r, c);
                }
                4 => {
                    let sh = b & 0xFF;
                    let (r, c) = if sh == 0 {
                        (a, mcu.regs.flag_c())
                    } else if sh < 32 {
                        (
                            ((a as i32) >> sh) as u32,
                            (((a as i32) >> (sh - 1)) & 1) != 0,
                        )
                    } else {
                        let neg = (a as i32) < 0;
                        (if neg { u32::MAX } else { 0 }, neg)
                    };
                    mcu.regs.r[rd] = r;
                    mcu.regs.set_nzc(r, c);
                }
                5 => {
                    let (r, c, v) = add_with_carry(a, b, mcu.regs.flag_c());
                    mcu.regs.r[rd] = r;
                    mcu.regs.set_nzcv(r, c, v);
                }
                6 => {
                    let (r, c, v) = add_with_carry(a, !b, mcu.regs.flag_c());
                    mcu.regs.r[rd] = r;
                    mcu.regs.set_nzcv(r, c, v);
                }
                7 => {
                    let sh = b & 0xFF;
                    let (r, c) = if sh == 0 {
                        (a, mcu.regs.flag_c())
                    } else {
                        let rot = sh & 31;
                        let r = a.rotate_right(rot);
                        (r, (r >> 31) != 0)
                    };
                    mcu.regs.r[rd] = r;
                    mcu.regs.set_nzc(r, c);
                }
                8 => {
                    mcu.regs.set_nz(a & b);
                }
                9 => {
                    let (r, c, v) = add_with_carry(!b, 0, true);
                    mcu.regs.r[rd] = r;
                    mcu.regs.set_nzcv(r, c, v);
                }
                10 => {
                    let (r, c, v) = add_with_carry(a, !b, true);
                    mcu.regs.set_nzcv(r, c, v);
                }
                11 => {
                    let (r, c, v) = add_with_carry(a, b, false);
                    mcu.regs.set_nzcv(r, c, v);
                }
                12 => {
                    let r = a | b;
                    mcu.regs.r[rd] = r;
                    mcu.regs.set_nz(r);
                }
                13 => {
                    let r = a.wrapping_mul(b);
                    mcu.regs.r[rd] = r;
                    mcu.regs.set_nz(r);
                }
                14 => {
                    let r = a & !b;
                    mcu.regs.r[rd] = r;
                    mcu.regs.set_nz(r);
                }
                _ => {
                    let r = !b;
                    mcu.regs.r[rd] = r;
                    mcu.regs.set_nz(r);
                }
            }
            1
        }
        1 => {
            // Hi-reg & BX/BLX
            let op = (hw1 >> 8) & 3;
            let rm = ((hw1 >> 3) & 0xF) as usize;
            let rd = ((((hw1 >> 7) & 1) << 3) | (hw1 & 7)) as usize;
            let rm_val = if rm == 15 {
                pc.wrapping_add(4)
            } else {
                mcu.regs.reg(rm)
            };
            match op {
                0 => {
                    let rd_val = if rd == 15 {
                        pc.wrapping_add(4)
                    } else {
                        mcu.regs.reg(rd)
                    };
                    mcu.regs.set_reg(rd, rd_val.wrapping_add(rm_val));
                    if rd == 15 {
                        2
                    } else {
                        1
                    }
                }
                1 => {
                    let rd_val = mcu.regs.reg(rd);
                    let (r, c, v) = add_with_carry(rd_val, !rm_val, true);
                    mcu.regs.set_nzcv(r, c, v);
                    1
                }
                2 => {
                    mcu.regs.set_reg(rd, rm_val);
                    if rd == 15 {
                        2
                    } else {
                        1
                    }
                }
                _ => {
                    // BX / BLX
                    if (hw1 & 0x80) != 0 {
                        mcu.regs.r[14] = pc.wrapping_add(2) | 1;
                        mcu.regs.set_pc(rm_val);
                    } else if mcu.regs.in_handler && rm_val >= EXC_BASE_RETURN {
                        return_from_exception(mcu, pc, rm_val);
                    } else {
                        mcu.regs.set_pc(rm_val);
                    }
                    2
                }
            }
        }
        2 | 3 => {
            // LDR Rt, [PC, #imm8*4]
            let rt = ((hw1 >> 8) & 7) as usize;
            let imm = ((hw1 & 0xFF) as u32) << 2;
            let addr = (pc.wrapping_add(4) & !3).wrapping_add(imm);
            mcu.regs.r[rt] = mcu.bus_read32(addr);
            2
        }
        _ => {
            // Load/Store register offset
            let op = (hw1 >> 9) & 7;
            let rm = ((hw1 >> 6) & 7) as usize;
            let rn = ((hw1 >> 3) & 7) as usize;
            let rt = (hw1 & 7) as usize;
            let addr = mcu.regs.r[rn].wrapping_add(mcu.regs.r[rm]);
            match op {
                0 => mcu.bus_write32(addr, mcu.regs.r[rt]),
                1 => mcu.bus_write16(addr, mcu.regs.r[rt] as u16),
                2 => mcu.bus_write8(addr, mcu.regs.r[rt] as u8),
                3 => mcu.regs.r[rt] = (mcu.bus_read8(addr) as i8) as i32 as u32,
                4 => mcu.regs.r[rt] = mcu.bus_read32(addr),
                5 => mcu.regs.r[rt] = mcu.bus_read16(addr) as u32,
                6 => mcu.regs.r[rt] = mcu.bus_read8(addr) as u32,
                _ => mcu.regs.r[rt] = (mcu.bus_read16(addr) as i16) as i32 as u32,
            }
            2
        }
    }
}

pub(super) fn exec_ldr_str_imm5(mcu: &mut ArmCmMcu, hw1: u16) -> u8 {
    let op = (hw1 >> 11) & 3;
    let imm5 = ((hw1 >> 6) & 0x1F) as u32;
    let rn = ((hw1 >> 3) & 7) as usize;
    let rt = (hw1 & 7) as usize;
    let base = mcu.regs.r[rn];
    match op {
        0 => mcu.bus_write32(base.wrapping_add(imm5 << 2), mcu.regs.r[rt]),
        1 => mcu.regs.r[rt] = mcu.bus_read32(base.wrapping_add(imm5 << 2)),
        2 => mcu.bus_write8(base.wrapping_add(imm5), mcu.regs.r[rt] as u8),
        _ => mcu.regs.r[rt] = mcu.bus_read8(base.wrapping_add(imm5)) as u32,
    }
    2
}

pub(super) fn exec_ldrh_strh_sp(mcu: &mut ArmCmMcu, hw1: u16) -> u8 {
    if (hw1 & 0x1000) == 0 {
        let imm = (((hw1 >> 6) & 0x1F) as u32) << 1;
        let rn = ((hw1 >> 3) & 7) as usize;
        let rt = (hw1 & 7) as usize;
        let addr = mcu.regs.r[rn].wrapping_add(imm);
        if (hw1 & 0x0800) != 0 {
            mcu.regs.r[rt] = mcu.bus_read16(addr) as u32;
        } else {
            mcu.bus_write16(addr, mcu.regs.r[rt] as u16);
        }
    } else {
        let rt = ((hw1 >> 8) & 7) as usize;
        let imm = ((hw1 & 0xFF) as u32) << 2;
        let addr = mcu.regs.sp().wrapping_add(imm);
        if (hw1 & 0x0800) != 0 {
            mcu.regs.r[rt] = mcu.bus_read32(addr);
        } else {
            mcu.bus_write32(addr, mcu.regs.r[rt]);
        }
    }
    2
}

pub(super) fn exec_misc_sp_adr(mcu: &mut ArmCmMcu, pc: u32, hw1: u16) -> u8 {
    if (hw1 & 0x1000) == 0 {
        let rd = ((hw1 >> 8) & 7) as usize;
        let imm = ((hw1 & 0xFF) as u32) << 2;
        if (hw1 & 0x0800) != 0 {
            mcu.regs.r[rd] = mcu.regs.sp().wrapping_add(imm);
        } else {
            mcu.regs.r[rd] = (pc.wrapping_add(4) & !3).wrapping_add(imm);
        }
        return 1;
    }

    match (hw1 >> 8) & 0x0F {
        0x0 => {
            let imm = ((hw1 & 0x7F) as u32) << 2;
            let sp = mcu.regs.sp();
            let next = if (hw1 & 0x80) != 0 {
                sp.wrapping_sub(imm)
            } else {
                sp.wrapping_add(imm)
            };
            mcu.regs.set_sp(next);
            1
        }
        0x1 | 0x3 | 0x9 | 0xB if (hw1 & 0x0500) == 0x0100 => {
            if mcu.periph.variant.is_cortex_m0_class() {
                trigger_usage_fault(mcu, pc, UFSR_UNDEFINSTR);
                return 1;
            }
            // CBZ / CBNZ (Thumb-2 16-bit)
            let nonzero = (hw1 & 0x0800) != 0;
            let i = ((hw1 >> 9) & 1) as u32;
            let imm5 = ((hw1 >> 3) & 0x1F) as u32;
            let rn = (hw1 & 7) as usize;
            let offset = (i << 6) | (imm5 << 1);
            if (mcu.regs.r[rn] != 0) == nonzero {
                mcu.regs.set_pc(pc.wrapping_add(4).wrapping_add(offset));
                2
            } else {
                1
            }
        }
        0x2 => {
            let op = (hw1 >> 6) & 3;
            let rm = ((hw1 >> 3) & 7) as usize;
            let rd = (hw1 & 7) as usize;
            let v = mcu.regs.r[rm];
            mcu.regs.r[rd] = match op {
                0 => (v as i16) as i32 as u32,
                1 => (v as i8) as i32 as u32,
                2 => (v as u16) as u32,
                _ => (v as u8) as u32,
            };
            1
        }
        0x4 | 0x5 => {
            // PUSH
            let reg_list = (hw1 & 0xFF) as u8;
            let push_lr = ((hw1 >> 8) & 1) != 0;
            let count = reg_list.count_ones() + (push_lr as u32);
            let mut addr = mcu.regs.sp().wrapping_sub(count * 4);
            mcu.regs.set_sp(addr);
            for i in 0..8 {
                if (reg_list & (1 << i)) != 0 {
                    mcu.bus_write32(addr, mcu.regs.r[i]);
                    addr = addr.wrapping_add(4);
                }
            }
            if push_lr {
                mcu.bus_write32(addr, mcu.regs.r[14]);
            }
            (count as u8).saturating_add(1)
        }
        0x6 => {
            // CPSID / CPSIE (bit 4: 1=disable, 0=enable; bit 1: I=PRIMASK, bit 0: F=FAULTMASK)
            let val = if (hw1 & 0x10) != 0 { 1 } else { 0 };
            if (hw1 & 0x02) != 0 {
                mcu.regs.primask = val;
            }
            if !mcu.periph.variant.is_cortex_m0_class() && (hw1 & 0x01) != 0 {
                mcu.regs.faultmask = val;
            }
            1
        }
        0xA => {
            let op = (hw1 >> 6) & 3;
            let rm = ((hw1 >> 3) & 7) as usize;
            let rd = (hw1 & 7) as usize;
            let v = mcu.regs.r[rm];
            mcu.regs.r[rd] = match op {
                0 => v.swap_bytes(),
                1 => {
                    ((v as u16).swap_bytes() as u32)
                        | (((((v >> 16) as u16).swap_bytes()) as u32) << 16)
                }
                3 => (((v as u16).swap_bytes() as i16) as i32) as u32,
                _ => {
                    trigger_usage_fault(mcu, pc, UFSR_UNDEFINSTR);
                    return 1;
                }
            };
            1
        }
        0xC | 0xD => {
            // POP
            let reg_list = (hw1 & 0xFF) as u8;
            let pop_pc = ((hw1 >> 8) & 1) != 0;
            let count = reg_list.count_ones() + (pop_pc as u32);
            let mut addr = mcu.regs.sp();
            mcu.regs.set_sp(addr.wrapping_add(count * 4));
            for i in 0..8 {
                if (reg_list & (1 << i)) != 0 {
                    mcu.regs.r[i] = mcu.bus_read32(addr);
                    addr = addr.wrapping_add(4);
                }
            }
            if pop_pc {
                let target = mcu.bus_read32(addr);
                if mcu.regs.in_handler && target >= EXC_BASE_RETURN {
                    return_from_exception(mcu, pc, target);
                } else {
                    mcu.regs.set_pc(target);
                }
            }
            (count as u8).saturating_add(1)
        }
        0xE => {
            // BKPT (#0xAB intercepted for ARM semihosting when enabled)
            let imm8 = (hw1 & 0xFF) as u8;
            if imm8 == 0xAB && mcu.semihost.enabled {
                let op = mcu.regs.r[0];
                let param = mcu.regs.r[1];
                let cycles = mcu.total_cycles;
                let clock_hz = mcu.clock_hz;
                let mut state = std::mem::take(&mut mcu.semihost);
                let ret = pulse_core::semihost::handle_semihost_call(
                    &mut state,
                    op,
                    param,
                    cycles,
                    clock_hz,
                    |addr, len| {
                        let n = (len as usize).min(65536);
                        (0..n)
                            .map(|i| mcu.peek8(addr.wrapping_add(i as u32)))
                            .collect()
                    },
                );
                let exited = state.exit_code.is_some();
                mcu.semihost = state;
                mcu.regs.r[0] = ret;
                if !exited {
                    mcu.regs.set_pc(pc.wrapping_add(2));
                } else {
                    mcu.regs.set_pc(pc);
                }
                return 1;
            }
            mcu.regs.set_pc(pc);
            mcu.bkpt_hit_pending = true;
            1
        }
        0xF => {
            if (hw1 & 0x0F) != 0 {
                if mcu.periph.variant.is_cortex_m0_class() {
                    trigger_usage_fault(mcu, pc, UFSR_UNDEFINSTR);
                    return 1;
                }
                // IT{x{y{z}}} <firstcond> (Thumb-2)
                mcu.regs.it_state = (hw1 & 0xFF) as u8;
                return 1;
            }
            let hint = (hw1 >> 4) & 0x0F;
            if hint == 2 || hint == 3 {
                // WFE / WFI
                mcu.enter_sleep();
            }
            1
        }
        _ => {
            trigger_usage_fault(mcu, pc, UFSR_UNDEFINSTR);
            1
        }
    }
}

pub(super) fn exec_ldm_stm_bcond(mcu: &mut ArmCmMcu, pc: u32, hw1: u16) -> u8 {
    if (hw1 & 0x1000) == 0 {
        let rn = ((hw1 >> 8) & 7) as usize;
        let reg_list = (hw1 & 0xFF) as u8;
        let mut addr = mcu.regs.r[rn];
        let is_load = (hw1 & 0x0800) != 0;
        let count = reg_list.count_ones();
        if is_load {
            for i in 0..8 {
                if (reg_list & (1 << i)) != 0 {
                    mcu.regs.r[i] = mcu.bus_read32(addr);
                    addr = addr.wrapping_add(4);
                }
            }
            if (reg_list & (1 << rn)) == 0 {
                mcu.regs.r[rn] = addr;
            }
        } else {
            for i in 0..8 {
                if (reg_list & (1 << i)) != 0 {
                    mcu.bus_write32(addr, mcu.regs.r[i]);
                    addr = addr.wrapping_add(4);
                }
            }
            mcu.regs.r[rn] = addr;
        }
        return (count as u8).saturating_add(1);
    }

    let cond = ((hw1 >> 8) & 0x0F) as u8;
    if cond == 0xE {
        trigger_usage_fault(mcu, pc, UFSR_UNDEFINSTR);
        return 1;
    }
    if cond == 0xF {
        handle_svc(mcu, pc);
        return 2;
    }
    if mcu.regs.cond_passed(cond) {
        let off = ((hw1 as i8) as i32) * 2;
        let target = pc.wrapping_add(4).wrapping_add(off as u32);
        mcu.regs.set_pc(target);
        2
    } else {
        1
    }
}
