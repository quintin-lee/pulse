use crate::cpu::ArmCmMcu;
use crate::regs::{add_with_carry, XPSR_T};

const EXC_BASE_RETURN: u32 = 0xFFFF_FFE0;
const FPCCR_LSPACT: u32 = 1 << 0;
const FPCCR_USER: u32 = 1 << 1;
const FPCCR_THREAD: u32 = 1 << 3;
const FPCCR_STATE_MASK: u32 = FPCCR_LSPACT | FPCCR_USER | FPCCR_THREAD;
const FPCCR_LSPEN: u32 = 1 << 30;
const FPDSCR_MASK: u32 = 0x07C0_0000;

fn write_fp_state(mcu: &mut ArmCmMcu, fp_base: u32) {
    for i in 0..16u32 {
        mcu.bus_write32(fp_base.wrapping_add(i * 4), mcu.regs.s[i as usize]);
    }
    mcu.bus_write32(fp_base.wrapping_add(64), mcu.regs.fpscr);
    mcu.bus_write32(fp_base.wrapping_add(68), 0);
    mcu.regs.fpscr = mcu.periph.scb.fpdscr & FPDSCR_MASK;
}

/// ARMv7-M Lazy State Preservation: flush deferred S0..S15 and FPSCR to FPCAR.
pub(crate) fn flush_lazy_fp_state(mcu: &mut ArmCmMcu) {
    if (mcu.periph.scb.fpccr & FPCCR_LSPACT) == 0 {
        return;
    }
    let fp_base = mcu.periph.scb.fpcar;
    write_fp_state(mcu, fp_base);
    mcu.periph.scb.fpccr &= !FPCCR_STATE_MASK;
}

pub fn check_and_enter_exception(mcu: &mut ArmCmMcu) -> bool {
    let icsr = mcu.periph.scb.icsr;
    let systick_pending = (icsr & (1 << 26)) != 0;
    let pendsv_pending = (icsr & (1 << 28)) != 0;
    let nvic_pending =
        (0..3usize).any(|word| (mcu.periph.nvic.ispr[word] & mcu.periph.nvic.iser[word]) != 0);

    // ARMv7-M §B1.5.18: WFI/WFE wakes on any pending enabled exception even when masked by PRIMASK/BASEPRI
    if mcu.sleeping && (systick_pending || pendsv_pending || nvic_pending) {
        mcu.sleeping = false;
    }

    if (mcu.regs.primask & 1) != 0 || (mcu.regs.faultmask & 1) != 0 {
        return false;
    }

    // 计算当前激活异常的最高抢占优先级（Thread mode = 256）
    let active_exc = mcu.regs.current_exception();
    let mut effective_prio = if active_exc == 0 {
        256u16
    } else {
        exception_priority(mcu, active_exc) as u16
    };
    let basepri = (mcu.regs.basepri & 0xFF) as u16;
    if basepri != 0 && basepri < effective_prio {
        effective_prio = basepri;
    }

    let mut best: Option<(u16, u16)> = None; // (prio, exc_num)

    // SVCall (11), PendSV (14), SysTick (15)
    if systick_pending {
        let p = exception_priority(mcu, 15) as u16;
        if p < effective_prio {
            best = Some((p, 15));
        }
    }
    if pendsv_pending {
        let p = exception_priority(mcu, 14) as u16;
        if p < effective_prio && best.is_none_or(|(bp, be)| (p, 14) < (bp, be)) {
            best = Some((p, 14));
        }
    }

    // NVIC 96 外部中断 (exc = 16 + irq)
    for word in 0..3usize {
        let pending_enabled = mcu.periph.nvic.ispr[word] & mcu.periph.nvic.iser[word];
        if pending_enabled != 0 {
            for bit in 0..32u8 {
                if (pending_enabled & (1 << bit)) != 0 {
                    let irq = (word as u8) * 32 + bit;
                    let p = mcu.periph.nvic.irq_priority(irq) as u16;
                    let exc = 16 + (irq as u16);
                    if p < effective_prio && best.is_none_or(|(bp, be)| (p, exc) < (bp, be)) {
                        best = Some((p, exc));
                    }
                }
            }
        }
    }

    let Some((_, exc)) = best else {
        return false;
    };

    mcu.sleeping = false;
    enter_exception(mcu, exc);
    true
}

fn exception_priority(mcu: &ArmCmMcu, exc: u16) -> u8 {
    match exc {
        1..=3 => 0,
        11 => ((mcu.periph.scb.shpr2 >> 24) & 0xF0) as u8,
        14 => ((mcu.periph.scb.shpr3 >> 16) & 0xF0) as u8,
        15 => ((mcu.periph.scb.shpr3 >> 24) & 0xF0) as u8,
        16..=111 => mcu.periph.nvic.irq_priority((exc - 16) as u8),
        _ => 255,
    }
}

pub fn enter_exception(mcu: &mut ArmCmMcu, exc: u16) {
    // 清除对应挂起位
    match exc {
        14 => mcu.periph.scb.icsr &= !(1 << 28),
        15 => mcu.periph.scb.icsr &= !(1 << 26),
        16..=111 => {
            let irq = (exc - 16) as u8;
            mcu.periph.nvic.clear_pend(irq);
            mcu.periph.nvic.set_active(irq, true);
        }
        _ => {}
    }

    let has_fp_frame =
        mcu.periph.variant == crate::periph::Stm32Variant::F4 && (mcu.regs.control & 0x04) != 0;
    let frame_size = if has_fp_frame { 104u32 } else { 32u32 };
    let frame_sp = mcu.regs.sp().wrapping_sub(frame_size) & !0x07;
    let base_exc_return = if mcu.regs.in_handler {
        0xFFFF_FFF1u32
    } else if mcu.regs.using_psp() {
        0xFFFF_FFFDu32
    } else {
        0xFFFF_FFF9u32
    };
    let exc_return = if has_fp_frame {
        base_exc_return & !0x10
    } else {
        base_exc_return
    };
    mcu.regs.set_sp(frame_sp);

    let ret_pc = mcu.regs.pc();
    let xpsr = mcu.regs.packed_xpsr();
    mcu.bus_write32(frame_sp, mcu.regs.r[0]);
    mcu.bus_write32(frame_sp.wrapping_add(4), mcu.regs.r[1]);
    mcu.bus_write32(frame_sp.wrapping_add(8), mcu.regs.r[2]);
    mcu.bus_write32(frame_sp.wrapping_add(12), mcu.regs.r[3]);
    mcu.bus_write32(frame_sp.wrapping_add(16), mcu.regs.r[12]);
    mcu.bus_write32(frame_sp.wrapping_add(20), mcu.regs.r[14]);
    mcu.bus_write32(frame_sp.wrapping_add(24), ret_pc);
    mcu.bus_write32(frame_sp.wrapping_add(28), xpsr);
    if has_fp_frame {
        // Defensive flush if a deferred frame is still active (e.g., manual MSR CONTROL.FPCA).
        if (mcu.periph.scb.fpccr & FPCCR_LSPACT) != 0 {
            flush_lazy_fp_state(mcu);
        }
        let fp_base = frame_sp.wrapping_add(32);
        if (mcu.periph.scb.fpccr & FPCCR_LSPEN) != 0 {
            // Lazy stacking: defer S0..S15 and FPSCR writeback until first FP instruction.
            mcu.periph.scb.fpcar = fp_base;
            let thread_bit = if !mcu.regs.in_handler {
                FPCCR_THREAD
            } else {
                0
            };
            let user_bit = if !mcu.regs.in_handler && (mcu.regs.control & 1) != 0 {
                FPCCR_USER
            } else {
                0
            };
            mcu.periph.scb.fpccr =
                (mcu.periph.scb.fpccr & !FPCCR_STATE_MASK) | thread_bit | user_bit | FPCCR_LSPACT;
        } else {
            write_fp_state(mcu, fp_base);
        }
        mcu.regs.control &= !0x04;
    }

    mcu.regs.r[14] = exc_return;
    mcu.regs.in_handler = true;
    mcu.regs.it_state = 0;
    mcu.regs.set_current_exception(exc);
    mcu.regs.r[13] = mcu.regs.msp;

    let vec_addr = mcu.periph.scb.vtor.wrapping_add((exc as u32) * 4);
    let target = mcu.bus_read32(vec_addr);
    mcu.regs.set_pc(target);
}

fn return_from_exception(mcu: &mut ArmCmMcu, exc_return: u32) {
    let cur_exc = mcu.regs.current_exception();
    if (16..=111).contains(&cur_exc) {
        mcu.periph.nvic.set_active((cur_exc - 16) as u8, false);
    }

    let return_to_thread_psp = (exc_return & 0x0F) == 0x0D;
    let return_to_handler = (exc_return & 0x0F) == 0x01;
    mcu.regs.in_handler = return_to_handler;
    if return_to_thread_psp {
        mcu.regs.control |= 0x02;
    } else if !return_to_handler {
        mcu.regs.control &= !0x02;
    }

    let has_fp_frame =
        mcu.periph.variant == crate::periph::Stm32Variant::F4 && (exc_return & 0x10) == 0;
    let frame_sp = mcu.regs.sp();
    mcu.regs.r[0] = mcu.bus_read32(frame_sp);
    mcu.regs.r[1] = mcu.bus_read32(frame_sp.wrapping_add(4));
    mcu.regs.r[2] = mcu.bus_read32(frame_sp.wrapping_add(8));
    mcu.regs.r[3] = mcu.bus_read32(frame_sp.wrapping_add(12));
    mcu.regs.r[12] = mcu.bus_read32(frame_sp.wrapping_add(16));
    mcu.regs.r[14] = mcu.bus_read32(frame_sp.wrapping_add(20));
    let ret_pc = mcu.bus_read32(frame_sp.wrapping_add(24));
    let xpsr = mcu.bus_read32(frame_sp.wrapping_add(28));
    if has_fp_frame {
        if (mcu.periph.scb.fpccr & FPCCR_LSPACT) != 0 {
            // Handler never touched the FPU: live S0..S15 and FPSCR are still intact.
            mcu.periph.scb.fpccr &= !FPCCR_STATE_MASK;
        } else {
            let fp_base = frame_sp.wrapping_add(32);
            for i in 0..16u32 {
                mcu.regs.s[i as usize] = mcu.bus_read32(fp_base.wrapping_add(i * 4));
            }
            mcu.regs.fpscr = mcu.bus_read32(fp_base.wrapping_add(64));
        }
        mcu.regs.control |= 0x04;
        mcu.regs.set_sp(frame_sp.wrapping_add(104));
    } else {
        mcu.regs.control &= !0x04;
        mcu.regs.set_sp(frame_sp.wrapping_add(32));
    }
    mcu.regs.set_pc(ret_pc);
    mcu.regs.set_xpsr_preserving_t(xpsr);
    if !mcu.regs.in_handler {
        mcu.regs.set_current_exception(0);
    }
}

/// 执行单条 Thumb / Thumb-2 指令，返回消耗周期数
pub fn step_thumb(mcu: &mut ArmCmMcu) -> u8 {
    let pc = mcu.regs.pc();
    let hw1 = mcu.bus_read16(pc);
    let is_32 = (hw1 >> 11) >= 0x1D;
    let ins_len = if is_32 { 4 } else { 2 };

    let is_it_insn = !is_32 && (hw1 & 0xFF00) == 0xBF00 && (hw1 & 0x0F) != 0;
    let in_it = !is_it_insn && mcu.regs.in_it_block();
    if in_it && !mcu.regs.cond_passed(mcu.regs.it_cond()) {
        mcu.regs.set_pc(pc.wrapping_add(ins_len));
        mcu.regs.advance_it();
        return 1;
    }

    let saved_apsr = if in_it && !is_32 {
        let top3 = hw1 >> 13;
        let is_cmp_tst = (top3 == 1 && ((hw1 >> 11) & 3) == 1)
            || (top3 == 2 && ((hw1 >> 10) & 7) == 0 && matches!((hw1 >> 6) & 0xF, 8 | 10 | 11))
            || (top3 == 2 && ((hw1 >> 10) & 7) == 1 && ((hw1 >> 8) & 3) == 1);
        (!is_cmp_tst && (top3 <= 1 || (top3 == 2 && ((hw1 >> 10) & 7) == 0)))
            .then_some(mcu.regs.xpsr & 0xF000_0000)
    } else {
        None
    };

    let cycles = if is_32 {
        let hw2 = mcu.bus_read16(pc.wrapping_add(2));
        mcu.regs.set_pc(pc.wrapping_add(4));
        exec_thumb32(mcu, pc, hw1, hw2)
    } else {
        mcu.regs.set_pc(pc.wrapping_add(2));
        let top3 = hw1 >> 13;
        match top3 {
            0 => exec_shift_add_sub(mcu, hw1),
            1 => exec_imm8_ops(mcu, hw1),
            2 => exec_dp_hi_ldr_mem(mcu, pc, hw1),
            3 => exec_ldr_str_imm5(mcu, hw1),
            4 => exec_ldrh_strh_sp(mcu, hw1),
            5 => exec_misc_sp_adr(mcu, pc, hw1),
            6 => exec_ldm_stm_bcond(mcu, pc, hw1),
            _ => {
                // B <imm11>
                let off = (((hw1 & 0x07FF) as i32) << 21) >> 20;
                let target = pc.wrapping_add(4).wrapping_add(off as u32);
                mcu.regs.set_pc(target);
                2
            }
        }
    };

    if let Some(flags) = saved_apsr {
        mcu.regs.xpsr = (mcu.regs.xpsr & !0xF000_0000) | flags;
    }
    if in_it {
        mcu.regs.advance_it();
    }
    cycles
}

fn exec_shift_add_sub(mcu: &mut ArmCmMcu, hw1: u16) -> u8 {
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

fn exec_imm8_ops(mcu: &mut ArmCmMcu, hw1: u16) -> u8 {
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

fn exec_dp_hi_ldr_mem(mcu: &mut ArmCmMcu, pc: u32, hw1: u16) -> u8 {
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
                        return_from_exception(mcu, rm_val);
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

fn exec_ldr_str_imm5(mcu: &mut ArmCmMcu, hw1: u16) -> u8 {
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

fn exec_ldrh_strh_sp(mcu: &mut ArmCmMcu, hw1: u16) -> u8 {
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

fn exec_misc_sp_adr(mcu: &mut ArmCmMcu, pc: u32, hw1: u16) -> u8 {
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
            // CPSID / CPSIE
            mcu.regs.primask = if (hw1 & 0x10) != 0 { 1 } else { 0 };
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
                _ => v,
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
                    return_from_exception(mcu, target);
                } else {
                    mcu.regs.set_pc(target);
                }
            }
            (count as u8).saturating_add(1)
        }
        0xE => {
            // BKPT
            mcu.regs.set_pc(pc);
            mcu.bkpt_hit_pending = true;
            1
        }
        0xF => {
            if (hw1 & 0x0F) != 0 {
                // IT{x{y{z}}} <firstcond> (Thumb-2)
                mcu.regs.it_state = (hw1 & 0xFF) as u8;
                return 1;
            }
            let hint = (hw1 >> 4) & 0x0F;
            if hint == 2 || hint == 3 {
                // WFE / WFI
                mcu.sleeping = true;
            }
            1
        }
        _ => {
            mcu.faulted = Some(pc);
            1
        }
    }
}

fn exec_ldm_stm_bcond(mcu: &mut ArmCmMcu, pc: u32, hw1: u16) -> u8 {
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
        mcu.faulted = Some(pc);
        return 1;
    }
    if cond == 0xF {
        enter_exception(mcu, 11);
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

fn exec_thumb32(mcu: &mut ArmCmMcu, pc: u32, hw1: u16, hw2: u16) -> u8 {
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
            17 | 18 => mcu.regs.basepri & 0xF0,
            19 => mcu.regs.faultmask & 1,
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
            17 => mcu.regs.basepri = val & 0xF0,
            18 => {
                let masked = val & 0xF0;
                if masked != 0 && (mcu.regs.basepri == 0 || masked < mcu.regs.basepri) {
                    mcu.regs.basepri = masked;
                }
            }
            19 => mcu.regs.faultmask = val & 1,
            20 if !mcu.regs.in_handler => {
                let fp_mask = if mcu.periph.variant == crate::periph::Stm32Variant::F4 {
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

    // DSB / DMB / ISB
    if hw1 == 0xF3BF && (hw2 & 0xFF00) == 0x8F00 {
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
                            return_from_exception(mcu, val);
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
                if mcu.regs.in_handler && val >= EXC_BASE_RETURN {
                    return_from_exception(mcu, val);
                } else {
                    mcu.regs.set_pc(val);
                }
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

    mcu.faulted = Some(pc);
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
