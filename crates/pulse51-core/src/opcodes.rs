use crate::cpu::Mcu;
use crate::memory::{ACC, PSW, PSW_AC, PSW_CY, PSW_OV};

pub type OpHandler = fn(&mut Mcu) -> u8;

macro_rules! def_mov_rn_imm {
    ($name:ident, $n:expr) => {
        fn $name(mcu: &mut Mcu) -> u8 {
            let imm = mcu.fetch_u8();
            mcu.write_rn($n, imm);
            1
        }
    };
}

macro_rules! def_djnz_rn_rel {
    ($name:ident, $n:expr) => {
        fn $name(mcu: &mut Mcu) -> u8 {
            let rel = mcu.fetch_u8() as i8;
            let val = mcu.read_rn($n).wrapping_sub(1);
            mcu.write_rn($n, val);
            if val != 0 {
                mcu.pc = mcu.pc.wrapping_add_signed(rel as i16);
            }
            2
        }
    };
}

def_mov_rn_imm!(op_mov_r0_imm, 0);
def_mov_rn_imm!(op_mov_r1_imm, 1);
def_mov_rn_imm!(op_mov_r2_imm, 2);
def_mov_rn_imm!(op_mov_r3_imm, 3);
def_mov_rn_imm!(op_mov_r4_imm, 4);
def_mov_rn_imm!(op_mov_r5_imm, 5);
def_mov_rn_imm!(op_mov_r6_imm, 6);
def_mov_rn_imm!(op_mov_r7_imm, 7);

def_djnz_rn_rel!(op_djnz_r0_rel, 0);
def_djnz_rn_rel!(op_djnz_r1_rel, 1);
def_djnz_rn_rel!(op_djnz_r2_rel, 2);
def_djnz_rn_rel!(op_djnz_r3_rel, 3);
def_djnz_rn_rel!(op_djnz_r4_rel, 4);
def_djnz_rn_rel!(op_djnz_r5_rel, 5);
def_djnz_rn_rel!(op_djnz_r6_rel, 6);
def_djnz_rn_rel!(op_djnz_r7_rel, 7);

fn op_nop(_mcu: &mut Mcu) -> u8 {
    1
}

fn op_ljmp(mcu: &mut Mcu) -> u8 {
    let hi = mcu.fetch_u8() as u16;
    let lo = mcu.fetch_u8() as u16;
    mcu.pc = (hi << 8) | lo;
    2
}

fn op_add_a_imm(mcu: &mut Mcu) -> u8 {
    let a = mcu.read_sfr(ACC);
    let imm = mcu.fetch_u8();
    let sum = (a as u16) + (imm as u16);
    let res = sum as u8;

    let cy = sum > 0xFF;
    let ac = ((a & 0x0F) + (imm & 0x0F)) > 0x0F;
    let ov = ((!(a ^ imm) & (a ^ res)) & 0x80) != 0;

    let mut psw = mcu.read_sfr(PSW) & !(PSW_CY | PSW_AC | PSW_OV);
    if cy { psw |= PSW_CY; }
    if ac { psw |= PSW_AC; }
    if ov { psw |= PSW_OV; }
    mcu.write_sfr(PSW, psw);
    mcu.write_sfr(ACC, res);
    1
}

fn op_mov_a_imm(mcu: &mut Mcu) -> u8 {
    let imm = mcu.fetch_u8();
    mcu.write_sfr(ACC, imm);
    1
}

fn op_mov_direct_imm(mcu: &mut Mcu) -> u8 {
    let dir = mcu.fetch_u8();
    let imm = mcu.fetch_u8();
    mcu.write_direct(dir, imm);
    2
}

fn op_mov_direct_a(mcu: &mut Mcu) -> u8 {
    let dir = mcu.fetch_u8();
    let a = mcu.read_sfr(ACC);
    mcu.write_direct(dir, a);
    1
}

fn op_sjmp(mcu: &mut Mcu) -> u8 {
    let rel = mcu.fetch_u8() as i8;
    mcu.pc = mcu.pc.wrapping_add_signed(rel as i16);
    2
}

fn op_cpl_bit(mcu: &mut Mcu) -> u8 {
    let bit = mcu.fetch_u8();
    let cur = mcu.read_bit(bit);
    mcu.write_bit(bit, !cur);
    1
}

fn op_reti(mcu: &mut Mcu) -> u8 {
    mcu.execute_reti()
}

fn op_unimplemented(_mcu: &mut Mcu) -> u8 {
    1
}

pub const fn build_opcode_table() -> [OpHandler; 256] {
    let mut table: [OpHandler; 256] = [op_unimplemented; 256];
    table[0x00] = op_nop;
    table[0x02] = op_ljmp;
    table[0x24] = op_add_a_imm;
    table[0x32] = op_reti;
    table[0x74] = op_mov_a_imm;
    table[0x75] = op_mov_direct_imm;
    table[0x78] = op_mov_r0_imm;
    table[0x79] = op_mov_r1_imm;
    table[0x7A] = op_mov_r2_imm;
    table[0x7B] = op_mov_r3_imm;
    table[0x7C] = op_mov_r4_imm;
    table[0x7D] = op_mov_r5_imm;
    table[0x7E] = op_mov_r6_imm;
    table[0x7F] = op_mov_r7_imm;
    table[0x80] = op_sjmp;
    table[0xB2] = op_cpl_bit;
    table[0xD8] = op_djnz_r0_rel;
    table[0xD9] = op_djnz_r1_rel;
    table[0xDA] = op_djnz_r2_rel;
    table[0xDB] = op_djnz_r3_rel;
    table[0xDC] = op_djnz_r4_rel;
    table[0xDD] = op_djnz_r5_rel;
    table[0xDE] = op_djnz_r6_rel;
    table[0xDF] = op_djnz_r7_rel;
    table[0xF5] = op_mov_direct_a;
    table
}

pub static OPCODE_TABLE: [OpHandler; 256] = build_opcode_table();
