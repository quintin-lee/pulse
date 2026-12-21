mod thumb16;
mod thumb32;

use crate::cpu::ArmCmMcu;
use thumb16::{
    exec_dp_hi_ldr_mem, exec_imm8_ops, exec_ldm_stm_bcond, exec_ldr_str_imm5, exec_ldrh_strh_sp,
    exec_misc_sp_adr, exec_shift_add_sub,
};
use thumb32::exec_thumb32;

pub(super) const EXC_BASE_RETURN: u32 = 0xFFFF_FFE0;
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
    if mcu.power_mode == crate::periph::LowPowerMode::Standby {
        return false;
    }
    if mcu.power_mode == crate::periph::LowPowerMode::Stop {
        if !mcu.periph.has_stop_wakeup() {
            return false;
        }
        mcu.wake_from_stop();
    }
    let icsr = mcu.periph.scb.icsr;
    let systick_pending = (icsr & (1 << 26)) != 0;
    let pendsv_pending = (icsr & (1 << 28)) != 0;
    let nvic_pending =
        (0..3usize).any(|word| (mcu.periph.nvic.ispr[word] & mcu.periph.nvic.iser[word]) != 0);

    // ARMv7-M §B1.5.18: WFI/WFE wakes on any pending enabled exception even when masked by PRIMASK/BASEPRI
    if mcu.sleeping && (systick_pending || pendsv_pending || nvic_pending) {
        mcu.sleeping = false;
        mcu.power_mode = crate::periph::LowPowerMode::Active;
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
    mcu.power_mode = crate::periph::LowPowerMode::Active;
    enter_exception(mcu, exc);
    true
}

fn exception_priority(mcu: &ArmCmMcu, exc: u16) -> u8 {
    match exc {
        1..=3 => 0,
        4 => (mcu.periph.scb.shpr1 & 0xF0) as u8,
        5 => ((mcu.periph.scb.shpr1 >> 8) & 0xF0) as u8,
        6 => ((mcu.periph.scb.shpr1 >> 16) & 0xF0) as u8,
        11 => ((mcu.periph.scb.shpr2 >> 24) & 0xF0) as u8,
        14 => ((mcu.periph.scb.shpr3 >> 16) & 0xF0) as u8,
        15 => ((mcu.periph.scb.shpr3 >> 24) & 0xF0) as u8,
        16..=111 => mcu.periph.nvic.irq_priority((exc - 16) as u8),
        _ => 255,
    }
}

fn trigger_mem_manage_fault(mcu: &mut ArmCmMcu, fault_pc: u32) {
    mcu.regs.set_pc(fault_pc);
    let cur_exc = mcu.regs.current_exception();
    let mem_en = (mcu.periph.scb.shcsr & (1 << 16)) != 0;
    let target_exc = if mem_en && cur_exc != 2 && cur_exc != 3 && cur_exc != 4 {
        4u16
    } else if cur_exc != 3 {
        mcu.periph.scb.hfsr |= 1 << 30; // FORCED
        3u16
    } else {
        mcu.faulted = Some(fault_pc);
        return;
    };
    let vec_addr = mcu.periph.scb.vtor.wrapping_add((target_exc as u32) * 4);
    let handler = u32::from_le_bytes([
        mcu.peek8(vec_addr),
        mcu.peek8(vec_addr.wrapping_add(1)),
        mcu.peek8(vec_addr.wrapping_add(2)),
        mcu.peek8(vec_addr.wrapping_add(3)),
    ]);
    if handler == 0 || handler == 0xFFFF_FFFF || handler == 0xFFFF_FFFE {
        mcu.faulted = Some(fault_pc);
        return;
    }
    enter_exception(mcu, target_exc);
}

pub fn enter_exception(mcu: &mut ArmCmMcu, exc: u16) {
    let prev_bypass = mcu.bypass_mpu;
    mcu.bypass_mpu = true;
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
    let pre_sp = mcu.regs.sp().wrapping_sub(frame_size);
    let align_bit = (pre_sp & 4) != 0;
    let frame_sp = pre_sp & !0x07;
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
    mcu.exclusive_active = false;

    let ret_pc = mcu.regs.pc();
    let xpsr = mcu.regs.packed_xpsr() | if align_bit { 1 << 9 } else { 0 };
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
    mcu.periph.scb.set_vectactive(exc);
    mcu.regs.r[13] = mcu.regs.msp;

    let vec_addr = mcu.periph.scb.vtor.wrapping_add((exc as u32) * 4);
    let target = mcu.bus_read32(vec_addr);
    mcu.regs.set_pc(target);
    mcu.bypass_mpu = prev_bypass;
}

pub(super) fn return_from_exception(mcu: &mut ArmCmMcu, exc_return: u32) {
    let prev_bypass = mcu.bypass_mpu;
    mcu.bypass_mpu = true;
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
    let align_pad = if (xpsr & (1 << 9)) != 0 { 4u32 } else { 0 };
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
        mcu.regs.set_sp(frame_sp.wrapping_add(104 + align_pad));
    } else {
        mcu.regs.control &= !0x04;
        mcu.regs.set_sp(frame_sp.wrapping_add(32 + align_pad));
    }
    mcu.exclusive_active = false;
    if cur_exc != 2 {
        mcu.regs.faultmask = 0;
    }
    mcu.regs.set_pc(ret_pc);
    mcu.regs.set_xpsr_preserving_t(xpsr);
    if !mcu.regs.in_handler {
        mcu.regs.set_current_exception(0);
    }
    mcu.periph.scb.set_vectactive(if mcu.regs.in_handler {
        mcu.regs.current_exception()
    } else {
        0
    });
    mcu.bypass_mpu = prev_bypass;
    if !mcu.regs.in_handler && (mcu.periph.scb.scr & (1 << 1)) != 0 {
        mcu.enter_sleep();
    }
}

/// 执行单条 Thumb / Thumb-2 指令，返回消耗周期数
pub fn step_thumb(mcu: &mut ArmCmMcu) -> u8 {
    let pc = mcu.regs.pc();
    if !mcu.check_mpu(pc, false, true) {
        mcu.pending_mem_fault = None;
        trigger_mem_manage_fault(mcu, pc);
        return 1;
    }
    let hw1 = mcu.fetch_u16(pc);
    let is_32 = (hw1 >> 11) >= 0x1D;
    if is_32 && !mcu.check_mpu(pc.wrapping_add(2), false, true) {
        mcu.pending_mem_fault = None;
        trigger_mem_manage_fault(mcu, pc);
        return 1;
    }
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
        let hw2 = mcu.fetch_u16(pc.wrapping_add(2));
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
    if mcu.pending_mem_fault.take().is_some() {
        trigger_mem_manage_fault(mcu, pc);
    }
    cycles
}
