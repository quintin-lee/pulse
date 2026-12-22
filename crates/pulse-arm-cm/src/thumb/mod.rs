mod thumb16;
mod thumb32;

use crate::cpu::ArmCmMcu;
use crate::periph::Scb;
use thumb16::{
    exec_dp_hi_ldr_mem, exec_imm8_ops, exec_ldm_stm_bcond, exec_ldr_str_imm5, exec_ldrh_strh_sp,
    exec_misc_sp_adr, exec_shift_add_sub,
};
use thumb32::exec_thumb32;

pub(super) const EXC_BASE_RETURN: u32 = 0xFFFF_FFE0;
pub(crate) const UFSR_UNDEFINSTR: u32 = 1 << 16;
#[allow(dead_code)]
pub(crate) const UFSR_INVSTATE: u32 = 1 << 17;
pub(crate) const UFSR_INVPC: u32 = 1 << 18;
pub(crate) const UFSR_NOCP: u32 = 1 << 19;
#[allow(dead_code)]
pub(crate) const UFSR_UNALIGNED: u32 = 1 << 24;
pub(crate) const UFSR_DIVBYZERO: u32 = 1 << 25;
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

    let effective_prio = execution_priority(mcu);
    if effective_prio <= 0 {
        return false;
    }

    let mut best: Option<(i16, u16)> = None; // (prio, exc_num)

    // PendSV (14), SysTick (15)
    if systick_pending && !is_exception_active(mcu, 15) {
        let p = exception_priority(mcu, 15);
        if p < effective_prio {
            best = Some((p, 15));
        }
    }
    if pendsv_pending && !is_exception_active(mcu, 14) {
        let p = exception_priority(mcu, 14);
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
                    let exc = 16 + (irq as u16);
                    if is_exception_active(mcu, exc) {
                        continue;
                    }
                    let p = mcu.periph.nvic.irq_priority(irq) as i16;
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

fn exception_priority(mcu: &ArmCmMcu, exc: u16) -> i16 {
    match exc {
        1 => -3,
        2 => -2,
        3 => -1,
        4 => (mcu.periph.scb.shpr1 & 0xF0) as i16,
        5 => ((mcu.periph.scb.shpr1 >> 8) & 0xF0) as i16,
        6 => ((mcu.periph.scb.shpr1 >> 16) & 0xF0) as i16,
        11 => ((mcu.periph.scb.shpr2 >> 24) & 0xF0) as i16,
        14 => ((mcu.periph.scb.shpr3 >> 16) & 0xF0) as i16,
        15 => ((mcu.periph.scb.shpr3 >> 24) & 0xF0) as i16,
        16..=111 => mcu.periph.nvic.irq_priority((exc - 16) as u8) as i16,
        _ => 255,
    }
}

fn is_exception_active(mcu: &ArmCmMcu, exc: u16) -> bool {
    if mcu.active_exceptions.contains(&exc) {
        return true;
    }
    match exc {
        4..=6 | 11 | 14 | 15 => mcu.periph.scb.is_system_exc_active(exc),
        16..=111 => {
            let irq = (exc - 16) as usize;
            (mcu.periph.nvic.iabr[irq >> 5] & (1u32 << (irq & 31))) != 0
        }
        _ => false,
    }
}

fn execution_priority(mcu: &ArmCmMcu) -> i16 {
    let mut prio = 256i16;
    for &exc in &mcu.active_exceptions {
        prio = prio.min(exception_priority(mcu, exc));
    }
    let cur_exc = mcu.regs.current_exception();
    if cur_exc != 0 {
        prio = prio.min(exception_priority(mcu, cur_exc));
    }
    if (mcu.regs.primask & 1) != 0 {
        prio = prio.min(0);
    }
    if !mcu.periph.variant.is_cortex_m0_class() {
        if (mcu.regs.faultmask & 1) != 0 {
            prio = prio.min(-1);
        }
        let basepri = (mcu.regs.basepri & 0xF0) as i16;
        if basepri != 0 {
            prio = prio.min(basepri);
        }
    }
    prio
}

fn read_valid_vector(mcu: &ArmCmMcu, exc: u16) -> Option<u32> {
    let vec_addr = mcu.periph.scb.vtor.wrapping_add((exc as u32) * 4);
    let handler = u32::from_le_bytes([
        mcu.peek8(vec_addr),
        mcu.peek8(vec_addr.wrapping_add(1)),
        mcu.peek8(vec_addr.wrapping_add(2)),
        mcu.peek8(vec_addr.wrapping_add(3)),
    ]);
    if handler == 0 || handler == 0xFFFF_FFFF || handler == 0xFFFF_FFFE {
        None
    } else {
        Some(handler)
    }
}

pub(crate) fn trigger_hard_fault(mcu: &mut ArmCmMcu, fault_pc: u32, forced: bool) {
    mcu.regs.set_pc(fault_pc);
    if execution_priority(mcu) <= -1 {
        // Double fault / Lockup in HardFault, NMI, or with FAULTMASK=1
        mcu.faulted = Some(fault_pc);
        return;
    }
    if forced {
        mcu.periph.scb.hfsr |= 1 << 30; // FORCED
    }
    if read_valid_vector(mcu, 3).is_none() {
        mcu.faulted = Some(fault_pc);
        return;
    }
    enter_exception(mcu, 3);
}

pub(crate) fn trigger_usage_fault(mcu: &mut ArmCmMcu, fault_pc: u32, ufsr_bit: u32) {
    mcu.regs.set_pc(fault_pc);
    if mcu.periph.variant.is_cortex_m0_class() {
        trigger_hard_fault(mcu, fault_pc, true);
        return;
    }
    mcu.periph.scb.cfsr |= ufsr_bit;
    let usg_en = (mcu.periph.scb.shcsr & Scb::SHCSR_USGFAULTENA) != 0;
    if usg_en
        && !is_exception_active(mcu, 6)
        && exception_priority(mcu, 6) < execution_priority(mcu)
    {
        if read_valid_vector(mcu, 6).is_some() {
            enter_exception(mcu, 6);
        } else {
            mcu.faulted = Some(fault_pc);
        }
    } else {
        trigger_hard_fault(mcu, fault_pc, true);
    }
}

fn trigger_mem_manage_fault(mcu: &mut ArmCmMcu, fault_pc: u32) {
    mcu.regs.set_pc(fault_pc);
    let mem_en = (mcu.periph.scb.shcsr & Scb::SHCSR_MEMFAULTENA) != 0;
    if !mcu.periph.variant.is_cortex_m0_class()
        && mem_en
        && !is_exception_active(mcu, 4)
        && exception_priority(mcu, 4) < execution_priority(mcu)
    {
        if read_valid_vector(mcu, 4).is_some() {
            enter_exception(mcu, 4);
        } else {
            mcu.faulted = Some(fault_pc);
        }
    } else {
        trigger_hard_fault(mcu, fault_pc, true);
    }
}

pub(super) fn handle_svc(mcu: &mut ArmCmMcu, svc_pc: u32) {
    if !is_exception_active(mcu, 11) && exception_priority(mcu, 11) < execution_priority(mcu) {
        if read_valid_vector(mcu, 11).is_some() {
            enter_exception(mcu, 11);
        } else {
            mcu.faulted = Some(svc_pc);
        }
    } else {
        // Masked by PRIMASK/FAULTMASK/BASEPRI or active exception priority <= SVC -> synchronous HardFault
        trigger_hard_fault(mcu, svc_pc, true);
    }
}

pub fn enter_exception(mcu: &mut ArmCmMcu, exc: u16) {
    let prev_bypass = mcu.bypass_mpu;
    mcu.bypass_mpu = true;
    // 清除对应挂起位并标记活动态
    match exc {
        4..=6 | 11 => mcu.periph.scb.set_system_exc_active(exc, true),
        14 => {
            mcu.periph.scb.icsr &= !(1 << 28);
            mcu.periph.scb.set_system_exc_active(exc, true);
        }
        15 => {
            mcu.periph.scb.icsr &= !(1 << 26);
            mcu.periph.scb.set_system_exc_active(exc, true);
        }
        16..=111 => {
            let irq = (exc - 16) as u8;
            mcu.periph.nvic.clear_pend(irq);
            mcu.periph.nvic.set_active(irq, true);
        }
        _ => {}
    }

    let has_fp_frame = mcu.periph.variant.has_fpu() && (mcu.regs.control & 0x04) != 0;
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
    mcu.active_exceptions.push(exc);
    mcu.regs.set_current_exception(exc);
    mcu.periph.scb.set_vectactive(exc);
    mcu.periph
        .scb
        .set_rettobase(mcu.active_exceptions.len() <= 1);
    mcu.regs.r[13] = mcu.regs.msp;

    let vec_addr = mcu.periph.scb.vtor.wrapping_add((exc as u32) * 4);
    let target = mcu.bus_read32(vec_addr);
    mcu.regs.set_pc(target);
    mcu.bypass_mpu = prev_bypass;
}

pub(super) fn return_from_exception(mcu: &mut ArmCmMcu, fault_pc: u32, exc_return: u32) {
    let low5 = exc_return & 0x1F;
    let valid_fmt = (exc_return & 0xFFFF_FFE0) == 0xFFFF_FFE0
        && (matches!(low5, 0x11 | 0x19 | 0x1D)
            || (mcu.periph.variant.has_fpu() && matches!(low5, 0x01 | 0x09 | 0x0D)));
    if !valid_fmt {
        trigger_usage_fault(mcu, fault_pc, UFSR_INVPC);
        return;
    }

    let cur_exc = mcu.regs.current_exception();
    let return_to_handler = (exc_return & 0x0F) == 0x01;
    let remaining_active = mcu
        .active_exceptions
        .iter()
        .filter(|&&e| e != cur_exc)
        .count();
    let nonbasethrdena = (mcu.periph.scb.ccr & 1) != 0;
    if !mcu.active_exceptions.is_empty()
        && ((return_to_handler && remaining_active == 0)
            || (!return_to_handler && remaining_active > 0 && !nonbasethrdena))
    {
        trigger_usage_fault(mcu, fault_pc, UFSR_INVPC);
        return;
    }

    let prev_bypass = mcu.bypass_mpu;
    mcu.bypass_mpu = true;
    if let Some(pos) = mcu.active_exceptions.iter().rposition(|&e| e == cur_exc) {
        mcu.active_exceptions.remove(pos);
    }
    match cur_exc {
        4..=6 | 11 | 14 | 15 => mcu.periph.scb.set_system_exc_active(cur_exc, false),
        16..=111 => mcu.periph.nvic.set_active((cur_exc - 16) as u8, false),
        _ => {}
    }

    let return_to_thread_psp = (exc_return & 0x0F) == 0x0D;
    mcu.regs.in_handler = return_to_handler;
    if return_to_thread_psp {
        mcu.regs.control |= 0x02;
    } else if !return_to_handler {
        mcu.regs.control &= !0x02;
    }

    let has_fp_frame = mcu.periph.variant.has_fpu() && (exc_return & 0x10) == 0;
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
    mcu.periph
        .scb
        .set_rettobase(mcu.active_exceptions.len() <= 1);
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

    let exc_depth_before = mcu.active_exceptions.len();
    let exc_before = mcu.regs.current_exception();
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

    let entered_exception = mcu.active_exceptions.len() != exc_depth_before
        || mcu.regs.current_exception() != exc_before;
    if !entered_exception {
        if let Some(flags) = saved_apsr {
            mcu.regs.xpsr = (mcu.regs.xpsr & !0xF000_0000) | flags;
        }
        if in_it {
            mcu.regs.advance_it();
        }
    }
    if mcu.pending_mem_fault.take().is_some() {
        trigger_mem_manage_fault(mcu, pc);
    }
    cycles
}
