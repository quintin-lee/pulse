use crate::cpu::Mcu;
use crate::memory::{ACC, B, DPH, DPL, PSW, PSW_AC, PSW_CY, PSW_OV};

pub type OpHandler = fn(&mut Mcu) -> u8;

// ============================================================
// 批量绑定宏（const generics + macro_rules!，零第三方依赖）
// ============================================================

/// 绑定 8 个连续的 Rn 操作码（如 0x28..=0x2F）
macro_rules! bind_rn {
    ($table:ident, $base:expr, $func:ident $(, $op:expr)?) => {
        $table[$base + 0] = $func::<$($op,)? 0>;
        $table[$base + 1] = $func::<$($op,)? 1>;
        $table[$base + 2] = $func::<$($op,)? 2>;
        $table[$base + 3] = $func::<$($op,)? 3>;
        $table[$base + 4] = $func::<$($op,)? 4>;
        $table[$base + 5] = $func::<$($op,)? 5>;
        $table[$base + 6] = $func::<$($op,)? 6>;
        $table[$base + 7] = $func::<$($op,)? 7>;
    };
}

/// 绑定 2 个连续的 @R0 / @R1 操作码（如 0x26..=0x27）
macro_rules! bind_ri {
    ($table:ident, $base:expr, $func:ident $(, $op:expr)?) => {
        $table[$base + 0] = $func::<$($op,)? 0>;
        $table[$base + 1] = $func::<$($op,)? 1>;
    };
}

/// 一键绑定标准 ALU 族全部 12 条指令：#imm (+0), direct (+1), @Ri (+2..+3), Rn (+4..+11)
macro_rules! bind_alu_family {
    ($table:ident, $imm_base:expr, $op:expr) => {
        $table[$imm_base] = op_alu_imm::<$op>;
        $table[$imm_base + 1] = op_alu_dir::<$op>;
        bind_ri!($table, $imm_base + 2, op_alu_ri, $op);
        bind_rn!($table, $imm_base + 4, op_alu_rn, $op);
    };
}

/// 绑定步长为 0x20 的 8 个分页操作码（AJMP: 0x01,0x21..0xE1 / ACALL: 0x11,0x31..0xF1）
macro_rules! bind_page_ops {
    ($table:ident, $base:expr, $func:ident) => {
        $table[$base + 0x00] = $func::<0>;
        $table[$base + 0x20] = $func::<1>;
        $table[$base + 0x40] = $func::<2>;
        $table[$base + 0x60] = $func::<3>;
        $table[$base + 0x80] = $func::<4>;
        $table[$base + 0xA0] = $func::<5>;
        $table[$base + 0xC0] = $func::<6>;
        $table[$base + 0xE0] = $func::<7>;
    };
}

// ============================================================
// ALU 运算类型常量
// ============================================================

const ALU_ADD: u8 = 0;
const ALU_ADDC: u8 = 1;
const ALU_SUBB: u8 = 2;
const ALU_ORL: u8 = 3;
const ALU_ANL: u8 = 4;
const ALU_XRL: u8 = 5;

#[inline(always)]
fn apply_alu<const OP: u8>(mcu: &mut Mcu, rhs: u8) {
    let a = mcu.read_sfr(ACC);
    let mut psw = mcu.read_sfr(PSW);

    let res = match OP {
        ALU_ADD | ALU_ADDC => {
            let c = if OP == ALU_ADDC && (psw & PSW_CY) != 0 {
                1u16
            } else {
                0
            };
            let sum = (a as u16) + (rhs as u16) + c;
            let r = sum as u8;
            psw &= !(PSW_CY | PSW_AC | PSW_OV);
            if sum > 0xFF {
                psw |= PSW_CY;
            }
            if ((a & 0x0F) as u16) + ((rhs & 0x0F) as u16) + c > 0x0F {
                psw |= PSW_AC;
            }
            if ((!(a ^ rhs) & (a ^ r)) & 0x80) != 0 {
                psw |= PSW_OV;
            }
            mcu.write_sfr(PSW, psw);
            r
        }
        ALU_SUBB => {
            let c = if (psw & PSW_CY) != 0 { 1u16 } else { 0 };
            let rhs_c = (rhs as u16) + c;
            let r = (a as u16).wrapping_sub(rhs_c) as u8;
            psw &= !(PSW_CY | PSW_AC | PSW_OV);
            if (a as u16) < rhs_c {
                psw |= PSW_CY;
            }
            if ((a & 0x0F) as u16) < ((rhs & 0x0F) as u16) + c {
                psw |= PSW_AC;
            }
            if (((a ^ rhs) & (a ^ r)) & 0x80) != 0 {
                psw |= PSW_OV;
            }
            mcu.write_sfr(PSW, psw);
            r
        }
        ALU_ORL => a | rhs,
        ALU_ANL => a & rhs,
        ALU_XRL => a ^ rhs,
        _ => unreachable!(),
    };

    mcu.write_sfr(ACC, res);
}

fn op_alu_imm<const OP: u8>(mcu: &mut Mcu) -> u8 {
    let imm = mcu.fetch_u8();
    apply_alu::<OP>(mcu, imm);
    1
}

fn op_alu_dir<const OP: u8>(mcu: &mut Mcu) -> u8 {
    let dir = mcu.fetch_u8();
    let val = mcu.read_direct(dir);
    apply_alu::<OP>(mcu, val);
    1
}

fn op_alu_ri<const OP: u8, const I: usize>(mcu: &mut Mcu) -> u8 {
    let addr = mcu.read_rn(I);
    let val = mcu.read_indirect(addr);
    apply_alu::<OP>(mcu, val);
    1
}

fn op_alu_rn<const OP: u8, const N: usize>(mcu: &mut Mcu) -> u8 {
    let val = mcu.read_rn(N);
    apply_alu::<OP>(mcu, val);
    1
}

fn op_logic_dir_a<const OP: u8>(mcu: &mut Mcu) -> u8 {
    let dir = mcu.fetch_u8();
    let lhs = mcu.read_direct_rmw(dir);
    let rhs = mcu.read_sfr(ACC);
    let res = match OP {
        ALU_ORL => lhs | rhs,
        ALU_ANL => lhs & rhs,
        _ => lhs ^ rhs,
    };
    mcu.write_direct(dir, res);
    1
}

fn op_logic_dir_imm<const OP: u8>(mcu: &mut Mcu) -> u8 {
    let dir = mcu.fetch_u8();
    let imm = mcu.fetch_u8();
    let lhs = mcu.read_direct_rmw(dir);
    let res = match OP {
        ALU_ORL => lhs | imm,
        ALU_ANL => lhs & imm,
        _ => lhs ^ imm,
    };
    mcu.write_direct(dir, res);
    2
}

fn op_da_a(mcu: &mut Mcu) -> u8 {
    let mut a = mcu.read_sfr(ACC) as u16;
    let mut psw = mcu.read_sfr(PSW);
    if (a & 0x0F) > 9 || (psw & PSW_AC) != 0 {
        a += 6;
    }
    if (a >> 4) > 9 || (psw & PSW_CY) != 0 {
        a += 0x60;
        psw |= PSW_CY;
    }
    mcu.write_sfr(PSW, psw);
    mcu.write_sfr(ACC, a as u8);
    1
}

fn op_mul_ab(mcu: &mut Mcu) -> u8 {
    let prod = (mcu.read_sfr(ACC) as u16) * (mcu.read_sfr(B) as u16);
    let hi = (prod >> 8) as u8;
    let lo = prod as u8;
    let mut psw = mcu.read_sfr(PSW) & !(PSW_CY | PSW_OV);
    if hi != 0 {
        psw |= PSW_OV;
    }
    mcu.write_sfr(PSW, psw);
    mcu.write_sfr(B, hi);
    mcu.write_sfr(ACC, lo);
    4
}

fn op_div_ab(mcu: &mut Mcu) -> u8 {
    let a = mcu.read_sfr(ACC);
    let b = mcu.read_sfr(B);
    let mut psw = mcu.read_sfr(PSW) & !(PSW_CY | PSW_OV);
    if let Some(q) = a.checked_div(b) {
        mcu.write_sfr(ACC, q);
        mcu.write_sfr(B, a % b);
    } else {
        psw |= PSW_OV;
    }
    mcu.write_sfr(PSW, psw);
    4
}

// ============================================================
// 位操作与布尔跳转（17 条指令）
// ============================================================

#[inline(always)]
fn get_cy(mcu: &mut Mcu) -> bool {
    (mcu.read_sfr(PSW) & PSW_CY) != 0
}

#[inline(always)]
fn set_cy(mcu: &mut Mcu, val: bool) {
    let mut psw = mcu.read_sfr(PSW);
    if val {
        psw |= PSW_CY;
    } else {
        psw &= !PSW_CY;
    }
    mcu.write_sfr(PSW, psw);
}

#[inline(always)]
fn rel_jump(mcu: &mut Mcu, rel: u8) {
    mcu.pc = mcu.pc.wrapping_add_signed((rel as i8) as i16);
}

// MODE: 0 = CLR, 1 = SETB, 2 = CPL
fn op_cy_mod<const MODE: u8>(mcu: &mut Mcu) -> u8 {
    let next = match MODE {
        0 => false,
        1 => true,
        _ => !get_cy(mcu),
    };
    set_cy(mcu, next);
    1
}

fn op_bit_mod<const MODE: u8>(mcu: &mut Mcu) -> u8 {
    let bit = mcu.fetch_u8();
    let next = match MODE {
        0 => false,
        1 => true,
        _ => !mcu.read_bit_latch(bit),
    };
    mcu.write_bit(bit, next);
    1
}

fn op_mov_c_bit(mcu: &mut Mcu) -> u8 {
    let bit = mcu.fetch_u8();
    let v = mcu.read_bit(bit);
    set_cy(mcu, v);
    1
}

fn op_mov_bit_c(mcu: &mut Mcu) -> u8 {
    let bit = mcu.fetch_u8();
    let c = get_cy(mcu);
    mcu.write_bit(bit, c);
    2
}

/// IS_OR = false 为 ANL，true 为 ORL；INVERT = true 为 /bit 取反版
fn op_cy_logic_bit<const IS_OR: bool, const INVERT: bool>(mcu: &mut Mcu) -> u8 {
    let bit = mcu.fetch_u8();
    let mut b = mcu.read_bit(bit);
    if INVERT {
        b = !b;
    }
    let c = get_cy(mcu);
    set_cy(mcu, if IS_OR { c | b } else { c & b });
    2
}

/// JC (EXPECT=true) / JNC (EXPECT=false)
fn op_j_cy<const EXPECT: bool>(mcu: &mut Mcu) -> u8 {
    let rel = mcu.fetch_u8();
    if get_cy(mcu) == EXPECT {
        rel_jump(mcu, rel);
    }
    2
}

/// JB (EXPECT=true, CLEAR=false) / JNB (false, false) / JBC (true, true)
fn op_j_bit<const EXPECT: bool, const CLEAR: bool>(mcu: &mut Mcu) -> u8 {
    let bit = mcu.fetch_u8();
    let rel = mcu.fetch_u8();
    // JBC 为读-改-写指令，读锁存器；JB/JNB 读引脚
    let val = if CLEAR {
        mcu.read_bit_latch(bit)
    } else {
        mcu.read_bit(bit)
    };
    if val == EXPECT {
        if CLEAR {
            mcu.write_bit(bit, false);
        }
        rel_jump(mcu, rel);
    }
    2
}

// ============================================================
// 转移、调用与比较跳转（33 条指令）
// ============================================================

fn op_ajmp<const PAGE: u16>(mcu: &mut Mcu) -> u8 {
    let lo = mcu.fetch_u8() as u16;
    mcu.pc = (mcu.pc & 0xF800) | (PAGE << 8) | lo;
    2
}

fn op_acall<const PAGE: u16>(mcu: &mut Mcu) -> u8 {
    let lo = mcu.fetch_u8() as u16;
    let ret_pc = mcu.pc;
    mcu.push_u8((ret_pc & 0xFF) as u8);
    mcu.push_u8((ret_pc >> 8) as u8);
    mcu.pc = (ret_pc & 0xF800) | (PAGE << 8) | lo;
    2
}

pub fn op_lcall(mcu: &mut Mcu) -> u8 {
    let hi = mcu.fetch_u8() as u16;
    let lo = mcu.fetch_u8() as u16;
    let ret_pc = mcu.pc;
    mcu.push_u8((ret_pc & 0xFF) as u8);
    mcu.push_u8((ret_pc >> 8) as u8);
    mcu.pc = (hi << 8) | lo;
    2
}

fn op_ret(mcu: &mut Mcu) -> u8 {
    let hi = mcu.pop_u8() as u16;
    let lo = mcu.pop_u8() as u16;
    mcu.pc = (hi << 8) | lo;
    2
}

fn op_j_acc_zero<const IS_ZERO: bool>(mcu: &mut Mcu) -> u8 {
    let rel = mcu.fetch_u8();
    if (mcu.read_sfr(ACC) == 0) == IS_ZERO {
        rel_jump(mcu, rel);
    }
    2
}

fn do_cjne(mcu: &mut Mcu, lhs: u8, rhs: u8, rel: u8) -> u8 {
    set_cy(mcu, lhs < rhs);
    if lhs != rhs {
        rel_jump(mcu, rel);
    }
    2
}

fn op_cjne_a_imm(mcu: &mut Mcu) -> u8 {
    let imm = mcu.fetch_u8();
    let rel = mcu.fetch_u8();
    let a = mcu.read_sfr(ACC);
    do_cjne(mcu, a, imm, rel)
}

fn op_cjne_a_dir(mcu: &mut Mcu) -> u8 {
    let dir = mcu.fetch_u8();
    let rel = mcu.fetch_u8();
    let a = mcu.read_sfr(ACC);
    let val = mcu.read_direct(dir);
    do_cjne(mcu, a, val, rel)
}

fn op_cjne_ri_imm<const I: usize>(mcu: &mut Mcu) -> u8 {
    let imm = mcu.fetch_u8();
    let rel = mcu.fetch_u8();
    let addr = mcu.read_rn(I);
    let val = mcu.read_indirect(addr);
    do_cjne(mcu, val, imm, rel)
}

fn op_cjne_rn_imm<const N: usize>(mcu: &mut Mcu) -> u8 {
    let imm = mcu.fetch_u8();
    let rel = mcu.fetch_u8();
    let val = mcu.read_rn(N);
    do_cjne(mcu, val, imm, rel)
}

// ============================================================
// 数据传送（MOV 内部 / XCH / XCHD / 堆栈 / 外部数据存储器）
// ============================================================

pub fn op_mov_a_dir(mcu: &mut Mcu) -> u8 {
    let dir = mcu.fetch_u8();
    let val = mcu.read_direct(dir);
    mcu.write_sfr(ACC, val);
    1
}

fn op_mov_a_ri<const I: usize>(mcu: &mut Mcu) -> u8 {
    let addr = mcu.read_rn(I);
    let val = mcu.read_indirect(addr);
    mcu.write_sfr(ACC, val);
    1
}

pub fn op_mov_dir_dir(mcu: &mut Mcu) -> u8 {
    // 机器码为 MOV src,dst 的编码形式：先取 src 字节，再取 dst 字节
    let src = mcu.fetch_u8();
    let dst = mcu.fetch_u8();
    let val = mcu.read_direct(src);
    mcu.write_direct(dst, val);
    2
}

fn op_mov_ri_a<const I: usize>(mcu: &mut Mcu) -> u8 {
    let addr = mcu.read_rn(I);
    let val = mcu.read_sfr(ACC);
    mcu.write_indirect(addr, val);
    1
}

fn op_mov_dir_ri<const I: usize>(mcu: &mut Mcu) -> u8 {
    let dir = mcu.fetch_u8();
    let addr = mcu.read_rn(I);
    let val = mcu.read_indirect(addr);
    mcu.write_direct(dir, val);
    2
}

fn op_mov_rn_dir<const N: usize>(mcu: &mut Mcu) -> u8 {
    let dir = mcu.fetch_u8();
    let val = mcu.read_direct(dir);
    mcu.write_rn(N, val);
    2
}

fn op_xch_a_ri<const I: usize>(mcu: &mut Mcu) -> u8 {
    let addr = mcu.read_rn(I);
    let a = mcu.read_sfr(ACC);
    let m = mcu.read_indirect(addr);
    mcu.write_sfr(ACC, m);
    mcu.write_indirect(addr, a);
    1
}

pub fn op_xch_a_dir(mcu: &mut Mcu) -> u8 {
    let dir = mcu.fetch_u8();
    let a = mcu.read_sfr(ACC);
    let val = mcu.read_direct(dir);
    mcu.write_sfr(ACC, val);
    mcu.write_direct(dir, a);
    1
}

fn op_xchd_a_ri<const I: usize>(mcu: &mut Mcu) -> u8 {
    let addr = mcu.read_rn(I);
    let a = mcu.read_sfr(ACC);
    let m = mcu.read_indirect(addr);
    // 仅交换低 4 位（半字节）
    mcu.write_sfr(ACC, (a & 0xF0) | (m & 0x0F));
    mcu.write_indirect(addr, (m & 0xF0) | (a & 0x0F));
    1
}

pub fn op_push(mcu: &mut Mcu) -> u8 {
    let dir = mcu.fetch_u8();
    let val = mcu.read_direct(dir);
    mcu.push_u8(val);
    2
}

pub fn op_pop(mcu: &mut Mcu) -> u8 {
    let dir = mcu.fetch_u8();
    let val = mcu.pop_u8();
    mcu.write_direct(dir, val);
    2
}

// ---- 外部数据存储器（MOVX）----

pub fn op_movx_a_ri<const I: usize>(mcu: &mut Mcu) -> u8 {
    let addr = ((mcu.ports[2].latch as u16) << 8) | (mcu.read_rn(I) as u16);
    let val = mcu.read_xram(addr);
    mcu.write_sfr(ACC, val);
    2
}

pub fn op_movx_a_dptr(mcu: &mut Mcu) -> u8 {
    let lo = mcu.read_sfr(DPL) as u16;
    let hi = mcu.read_sfr(DPH) as u16;
    let addr = (hi << 8) | lo;
    let val = mcu.read_xram(addr);
    mcu.write_sfr(ACC, val);
    2
}

pub fn op_movx_ri_a<const I: usize>(mcu: &mut Mcu) -> u8 {
    let addr = ((mcu.ports[2].latch as u16) << 8) | (mcu.read_rn(I) as u16);
    let val = mcu.read_sfr(ACC);
    mcu.write_xram(addr, val);
    2
}

pub fn op_movx_dptr_a(mcu: &mut Mcu) -> u8 {
    let lo = mcu.read_sfr(DPL) as u16;
    let hi = mcu.read_sfr(DPH) as u16;
    let addr = (hi << 8) | lo;
    let val = mcu.read_sfr(ACC);
    mcu.write_xram(addr, val);
    2
}

// ---- 代码存储器查表（MOVC）----

pub fn op_movc_a_a_dptr(mcu: &mut Mcu) -> u8 {
    let dph = mcu.read_sfr(DPH) as u16;
    let dpl = mcu.read_sfr(DPL) as u16;
    let a = mcu.read_sfr(ACC) as u16;
    // DPTR + A 为完整 16 位加法（DPL+A 的进位须进入高字节）
    let addr = ((dph << 8) | dpl).wrapping_add(a);
    let val = mcu.rom[addr as usize];
    mcu.write_sfr(ACC, val);
    2
}

pub fn op_movc_a_a_pc(mcu: &mut Mcu) -> u8 {
    // MOVC A, @A+PC：PC 为本指令之后的地址（取指后已自增），16 位加法
    let a = mcu.read_sfr(ACC) as u16;
    let addr = mcu.pc.wrapping_add(a);
    let val = mcu.rom[addr as usize];
    mcu.write_sfr(ACC, val);
    2
}

// ============================================================
// 累加器操作（CLR A / CPL A / SWAP A / 旋转）
// ============================================================

pub fn op_clr_a(mcu: &mut Mcu) -> u8 {
    mcu.write_sfr(ACC, 0);
    1
}

pub fn op_cpl_a(mcu: &mut Mcu) -> u8 {
    let a = mcu.read_sfr(ACC);
    mcu.write_sfr(ACC, !a);
    1
}

pub fn op_swap_a(mcu: &mut Mcu) -> u8 {
    let a = mcu.read_sfr(ACC);
    mcu.write_sfr(ACC, a.rotate_right(4));
    1
}

/// RR A：循环右移，不经过 CY
pub fn op_rr_a(mcu: &mut Mcu) -> u8 {
    let a = mcu.read_sfr(ACC);
    mcu.write_sfr(ACC, a.rotate_right(1));
    1
}

pub fn op_rrc_a(mcu: &mut Mcu) -> u8 {
    let a = mcu.read_sfr(ACC);
    let c = get_cy(mcu) as u8;
    let new_c = a & 0x01;
    mcu.write_sfr(ACC, (a >> 1) | (c << 7));
    set_cy(mcu, new_c != 0);
    1
}

/// RL A：循环左移，不经过 CY
pub fn op_rl_a(mcu: &mut Mcu) -> u8 {
    let a = mcu.read_sfr(ACC);
    mcu.write_sfr(ACC, a.rotate_left(1));
    1
}

pub fn op_rlc_a(mcu: &mut Mcu) -> u8 {
    let a = mcu.read_sfr(ACC);
    let c = get_cy(mcu) as u8;
    let new_c = (a >> 7) & 1;
    mcu.write_sfr(ACC, (a << 1) | c);
    set_cy(mcu, new_c != 0);
    1
}

// ============================================================
// 寄存器/直接地址 增减（INC / DEC）
// ============================================================

pub fn op_inc_a(mcu: &mut Mcu) -> u8 {
    let a = mcu.read_sfr(ACC);
    mcu.write_sfr(ACC, a.wrapping_add(1));
    1
}

pub fn op_inc_dir(mcu: &mut Mcu) -> u8 {
    let dir = mcu.fetch_u8();
    let val = mcu.read_direct_rmw(dir).wrapping_add(1);
    mcu.write_direct(dir, val);
    1
}

fn op_inc_ri<const I: usize>(mcu: &mut Mcu) -> u8 {
    let addr = mcu.read_rn(I);
    let val = mcu.read_indirect(addr).wrapping_add(1);
    mcu.write_indirect(addr, val);
    1
}

fn op_inc_rn<const N: usize>(mcu: &mut Mcu) -> u8 {
    let val = mcu.read_rn(N).wrapping_add(1);
    mcu.write_rn(N, val);
    1
}

pub fn op_dec_a(mcu: &mut Mcu) -> u8 {
    let a = mcu.read_sfr(ACC);
    mcu.write_sfr(ACC, a.wrapping_sub(1));
    1
}

pub fn op_dec_dir(mcu: &mut Mcu) -> u8 {
    let dir = mcu.fetch_u8();
    let val = mcu.read_direct_rmw(dir).wrapping_sub(1);
    mcu.write_direct(dir, val);
    1
}

fn op_dec_ri<const I: usize>(mcu: &mut Mcu) -> u8 {
    let addr = mcu.read_rn(I);
    let val = mcu.read_indirect(addr).wrapping_sub(1);
    mcu.write_indirect(addr, val);
    1
}

fn op_dec_rn<const N: usize>(mcu: &mut Mcu) -> u8 {
    let val = mcu.read_rn(N).wrapping_sub(1);
    mcu.write_rn(N, val);
    1
}

// ============================================================
// 堆栈指针 INC/DEC（0x07 / 0x08）、DPTR INC、DJNZ direct
// ============================================================

pub fn op_inc_dptr(mcu: &mut Mcu) -> u8 {
    let lo = mcu.read_sfr(DPL).wrapping_add(1);
    let hi = if lo == 0 {
        mcu.read_sfr(DPH).wrapping_add(1)
    } else {
        mcu.read_sfr(DPH)
    };
    mcu.write_sfr(DPL, lo);
    mcu.write_sfr(DPH, hi);
    2
}

pub fn op_djnz_dir_rel(mcu: &mut Mcu) -> u8 {
    let dir = mcu.fetch_u8();
    let rel = mcu.fetch_u8() as i8;
    let val = mcu.read_direct_rmw(dir).wrapping_sub(1);
    mcu.write_direct(dir, val);
    if val != 0 {
        mcu.pc = mcu.pc.wrapping_add_signed(rel as i16);
    }
    2
}

// ============================================================
// 跳转 JMP @A+DPTR（73）
// ============================================================

pub fn op_jmp_a_dptr(mcu: &mut Mcu) -> u8 {
    // PC = (DPTR + A)，取 16 位结果
    let lo = (mcu.read_sfr(DPL) as u16 + mcu.read_sfr(ACC) as u16) & 0xFF;
    let carry = (mcu.read_sfr(DPL) as u16 + mcu.read_sfr(ACC) as u16) > 0xFF;
    let hi = mcu.read_sfr(DPH) as u16 + (carry as u16);
    mcu.pc = (hi << 8) | lo;
    2
}

// ============================================================
// 剩余基础指令（NOP / MOV / DJNZ / RETI / LJMP / SJMP / CPL bit）
// ============================================================

pub fn op_nop(_mcu: &mut Mcu) -> u8 {
    1
}

pub fn op_ljmp(mcu: &mut Mcu) -> u8 {
    let hi = mcu.fetch_u8() as u16;
    let lo = mcu.fetch_u8() as u16;
    mcu.pc = (hi << 8) | lo;
    2
}

pub fn op_mov_a_imm(mcu: &mut Mcu) -> u8 {
    let imm = mcu.fetch_u8();
    mcu.write_sfr(ACC, imm);
    1
}

pub fn op_mov_direct_imm(mcu: &mut Mcu) -> u8 {
    let dir = mcu.fetch_u8();
    let imm = mcu.fetch_u8();
    mcu.write_direct(dir, imm);
    2
}

fn op_mov_rn_imm<const N: usize>(mcu: &mut Mcu) -> u8 {
    let imm = mcu.fetch_u8();
    mcu.write_rn(N, imm);
    1
}

pub fn op_mov_direct_a(mcu: &mut Mcu) -> u8 {
    let dir = mcu.fetch_u8();
    let a = mcu.read_sfr(ACC);
    mcu.write_direct(dir, a);
    1
}

pub fn op_sjmp(mcu: &mut Mcu) -> u8 {
    let rel = mcu.fetch_u8() as i8;
    mcu.pc = mcu.pc.wrapping_add_signed(rel as i16);
    2
}

pub fn op_mov_dp_imm(mcu: &mut Mcu) -> u8 {
    // MOV DPTR, #imm16：先取 DPH，再取 DPL
    let hi = mcu.fetch_u8();
    let lo = mcu.fetch_u8();
    mcu.write_sfr(DPH, hi);
    mcu.write_sfr(DPL, lo);
    2
}
pub fn op_reti(mcu: &mut Mcu) -> u8 {
    mcu.execute_reti()
}

// MOV @Ri, #imm  （0x76/0x77）
fn op_mov_ri_imm<const I: usize>(mcu: &mut Mcu) -> u8 {
    let imm = mcu.fetch_u8();
    let addr = mcu.read_rn(I);
    mcu.write_indirect(addr, imm);
    1
}

// MOV direct, Rn  （0x88-0x8F）
fn op_mov_dir_rn<const N: usize>(mcu: &mut Mcu) -> u8 {
    let dir = mcu.fetch_u8();
    let val = mcu.read_rn(N);
    mcu.write_direct(dir, val);
    2
}

// MOV @Ri, direct  （0xA6/0xA7）
fn op_mov_ri_dir<const I: usize>(mcu: &mut Mcu) -> u8 {
    let dir = mcu.fetch_u8();
    let val = mcu.read_direct(dir);
    let addr = mcu.read_rn(I);
    mcu.write_indirect(addr, val);
    2
}

// XCH A, Rn  （0xC8-0xCF）
fn op_xch_a_rn<const N: usize>(mcu: &mut Mcu) -> u8 {
    let a = mcu.read_sfr(ACC);
    let rn = mcu.read_rn(N);
    mcu.write_sfr(ACC, rn);
    mcu.write_rn(N, a);
    1
}

// MOV A, Rn  （0xE8-0xEF）
fn op_mov_a_rn<const N: usize>(mcu: &mut Mcu) -> u8 {
    let val = mcu.read_rn(N);
    mcu.write_sfr(ACC, val);
    1
}

// MOV Rn, A  （0xF8-0xFF）
fn op_mov_rn_a<const N: usize>(mcu: &mut Mcu) -> u8 {
    let val = mcu.read_sfr(ACC);
    mcu.write_rn(N, val);
    1
}

fn op_djnz_rn_rel<const N: usize>(mcu: &mut Mcu) -> u8 {
    let rel = mcu.fetch_u8() as i8;
    let val = mcu.read_rn(N).wrapping_sub(1);
    mcu.write_rn(N, val);
    if val != 0 {
        mcu.pc = mcu.pc.wrapping_add_signed(rel as i16);
    }
    2
}

pub fn op_unimplemented(_mcu: &mut Mcu) -> u8 {
    1
}

// ============================================================
// 操作码分发表（256 项，const fn 编译期填表）
// ============================================================

pub const fn build_opcode_table() -> [OpHandler; 256] {
    let mut t: [OpHandler; 256] = [op_unimplemented; 256];

    // 1. 算术与逻辑 ALU 族（6 族 × 12 寻址 = 72 条 + direct 目标逻辑 6 条 + DA/MUL/DIV 3 条 = 81 条）
    bind_alu_family!(t, 0x24, ALU_ADD);
    bind_alu_family!(t, 0x34, ALU_ADDC);
    bind_alu_family!(t, 0x44, ALU_ORL);
    bind_alu_family!(t, 0x54, ALU_ANL);
    bind_alu_family!(t, 0x64, ALU_XRL);
    bind_alu_family!(t, 0x94, ALU_SUBB);

    t[0x42] = op_logic_dir_a::<ALU_ORL>;
    t[0x43] = op_logic_dir_imm::<ALU_ORL>;
    t[0x52] = op_logic_dir_a::<ALU_ANL>;
    t[0x53] = op_logic_dir_imm::<ALU_ANL>;
    t[0x62] = op_logic_dir_a::<ALU_XRL>;
    t[0x63] = op_logic_dir_imm::<ALU_XRL>;
    t[0x84] = op_div_ab;
    t[0xA4] = op_mul_ab;
    t[0xD4] = op_da_a;

    // 2. 位操作与布尔跳转（17 条）
    t[0xC3] = op_cy_mod::<0>;
    t[0xD3] = op_cy_mod::<1>;
    t[0xB3] = op_cy_mod::<2>;
    t[0xC2] = op_bit_mod::<0>;
    t[0xD2] = op_bit_mod::<1>;
    t[0xB2] = op_bit_mod::<2>;
    t[0xA2] = op_mov_c_bit;
    t[0x92] = op_mov_bit_c;
    t[0x82] = op_cy_logic_bit::<false, false>;
    t[0xB0] = op_cy_logic_bit::<false, true>;
    t[0x72] = op_cy_logic_bit::<true, false>;
    t[0xA0] = op_cy_logic_bit::<true, true>;
    t[0x40] = op_j_cy::<true>;
    t[0x50] = op_j_cy::<false>;
    t[0x20] = op_j_bit::<true, false>;
    t[0x30] = op_j_bit::<false, false>;
    t[0x10] = op_j_bit::<true, true>;

    // 3. 转移、调用与 CJNE（33 条）
    bind_page_ops!(t, 0x01, op_ajmp);
    bind_page_ops!(t, 0x11, op_acall);
    t[0x02] = op_ljmp;
    t[0x12] = op_lcall;
    t[0x22] = op_ret;
    t[0x32] = op_reti;
    t[0x60] = op_j_acc_zero::<true>;
    t[0x70] = op_j_acc_zero::<false>;
    t[0x80] = op_sjmp;
    t[0xB4] = op_cjne_a_imm;
    t[0xB5] = op_cjne_a_dir;
    bind_ri!(t, 0xB6, op_cjne_ri_imm);
    bind_rn!(t, 0xB8, op_cjne_rn_imm);

    // 4. 原有基础指令（NOP / MOV / DJNZ 等）
    t[0x00] = op_nop;
    t[0x74] = op_mov_a_imm;
    t[0x75] = op_mov_direct_imm;
    bind_rn!(t, 0x78, op_mov_rn_imm);
    bind_rn!(t, 0xD8, op_djnz_rn_rel);
    t[0xF5] = op_mov_direct_a;

    // 5. 旋转与累加器操作
    t[0x03] = op_rr_a;
    t[0x13] = op_rrc_a;
    t[0x23] = op_rl_a;
    t[0x33] = op_rlc_a;
    t[0xC4] = op_swap_a;
    t[0xE4] = op_clr_a;
    t[0xF4] = op_cpl_a;

    // 6. XCH / XCHD
    t[0xC5] = op_xch_a_dir;
    t[0xC6] = op_xch_a_ri::<0>;
    t[0xC7] = op_xch_a_ri::<1>; // XCH A,@R0/@R1
    t[0xC8] = op_xch_a_rn::<0>;
    t[0xC9] = op_xch_a_rn::<1>;
    t[0xCA] = op_xch_a_rn::<2>;
    t[0xCB] = op_xch_a_rn::<3>;
    t[0xCC] = op_xch_a_rn::<4>;
    t[0xCD] = op_xch_a_rn::<5>;
    t[0xCE] = op_xch_a_rn::<6>;
    t[0xCF] = op_xch_a_rn::<7>;
    t[0xD6] = op_xchd_a_ri::<0>;
    t[0xD7] = op_xchd_a_ri::<1>;

    // 7. 堆栈
    t[0xC0] = op_push;
    t[0xD0] = op_pop;

    // 8. 外部数据存储器（MOVX）与代码查表（MOVC）
    t[0xE0] = op_movx_a_dptr;
    t[0xF0] = op_movx_dptr_a;
    t[0xE2] = op_movx_a_ri::<0>;
    t[0xE3] = op_movx_a_ri::<1>;
    t[0xF2] = op_movx_ri_a::<0>;
    t[0xF3] = op_movx_ri_a::<1>;
    t[0x93] = op_movc_a_a_dptr;
    t[0x83] = op_movc_a_a_pc;

    // 9. 内部数据传送（MOV 变体）
    t[0xE5] = op_mov_a_dir;
    bind_ri!(t, 0xE6, op_mov_a_ri);
    bind_rn!(t, 0xE8, op_mov_a_rn); // MOV A, R0-R7
    bind_ri!(t, 0xF6, op_mov_ri_a);
    bind_rn!(t, 0xF8, op_mov_rn_a); // MOV R0-R7, A
    t[0x85] = op_mov_dir_dir;
    t[0x90] = op_mov_dp_imm;
    bind_rn!(t, 0xA8, op_mov_rn_dir); // MOV R0-R7, direct
    bind_ri!(t, 0x86, op_mov_dir_ri); // MOV direct, @R0/@R1
    bind_rn!(t, 0x88, op_mov_dir_rn); // MOV direct, R0-R7
    bind_ri!(t, 0xA6, op_mov_ri_dir); // MOV @R0/@R1, direct
    t[0x76] = op_mov_ri_imm::<0>;
    t[0x77] = op_mov_ri_imm::<1>; // MOV @R0/@R1, #imm

    // 10. INC / DEC 族
    t[0x04] = op_inc_a;
    t[0x14] = op_dec_a;
    t[0x05] = op_inc_dir;
    t[0x15] = op_dec_dir;
    bind_ri!(t, 0x06, op_inc_ri);
    bind_ri!(t, 0x16, op_dec_ri);
    bind_rn!(t, 0x08, op_inc_rn);
    bind_rn!(t, 0x18, op_dec_rn);
    t[0xA3] = op_inc_dptr;

    // 11. 控制流补充
    t[0x73] = op_jmp_a_dptr;
    t[0xD5] = op_djnz_dir_rel;

    t
}

pub static OPCODE_TABLE: [OpHandler; 256] = build_opcode_table();
