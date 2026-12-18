//! ALU flag boundary tests, DA A BCD correction, MUL/DIV division-by-zero,
//! and rotation/bit-manipulation instruction correctness.
//!
//! All tests drive real machine-code sequences through `Mcu::step()` so that
//! PSW flag arithmetic, parity, and cycle counts are verified end-to-end.

use pulse51_core::cpu::Mcu;
use pulse51_core::memory::{ACC, B, PSW, PSW_AC, PSW_CY, PSW_OV, PSW_P};

/// Helper: run a single opcode byte at `pc` (already set) and assert cycle count.
fn run_byte(mcu: &mut Mcu, pc: u16) -> u8 {
    mcu.pc = pc;
    mcu.step()
}

// ── PSW CY / AC / OV on ADD ───────────────────────────────────────────────

#[test]
fn add_carry_flag_boundaries() {
    let mut mcu = Mcu::new();
    // A = 0xFF, ADD A, #0x01  → 0x00, CY=1, OV=0 (FF+01: MSB same, result MSB differs → OV=1? no)
    mcu.rom[0] = 0x74; mcu.rom[1] = 0xFF; // MOV A, #0xFF
    mcu.rom[2] = 0x24; mcu.rom[3] = 0x01; // ADD A, #0x01
    mcu.rom[4] = 0x00;                    // NOP
    mcu.pc = 0;
    mcu.step(); // MOV A,#0xFF  (1 cycle)
    mcu.step(); // ADD A,#0x01  (1 cycle)
    assert_eq!(mcu.read_sfr(ACC), 0x00);
    let psw = mcu.read_sfr(PSW);
    assert_ne!(psw & PSW_CY, 0, "CY must be set: 0xFF + 0x01 > 0xFF");
    assert_eq!(psw & PSW_OV, 0, "OV: MSB(0x7F)^0x01=0x7E, res MSB=0 → ((~(A^B)&(A^R))&0x80)=0");
}

#[test]
fn add_overflow_flag_two_positive_overflow() {
    // 0x7F + 0x01 = 0x80 → OV=1 (two positive operands, negative result)
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x7F;
    mcu.rom[2] = 0x24; mcu.rom[3] = 0x01;
    mcu.rom[4] = 0x00;
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    assert_eq!(mcu.read_sfr(ACC), 0x80);
    let psw = mcu.read_sfr(PSW);
    assert_ne!(psw & PSW_OV, 0, "OV must be set for 0x7F+0x01");
    assert_eq!(psw & PSW_CY, 0, "no carry out of bit 7 for 0x7F+0x01=0x80");
}

#[test]
fn add_aux_carry_flag() {
    // 0x0F + 0x01 = 0x10 → AC=1 (low-nibble carry), CY=0, OV=0
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x0F;   // MOV A, #0x0F
    mcu.rom[2] = 0x24; mcu.rom[3] = 0x01;   // ADD A, #0x01
    mcu.rom[4] = 0x00;
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    assert_eq!(mcu.read_sfr(ACC), 0x10);
    let psw = mcu.read_sfr(PSW);
    assert_ne!(psw & PSW_AC, 0, "AC must be set: 0x0F + 0x01 = 0x10 (low-nibble carry)");
    assert_eq!(psw & PSW_CY, 0);
    assert_eq!(psw & PSW_OV, 0);
}

// ── PSW CY / OV on SUBB ───────────────────────────────────────────────────

#[test]
fn subb_borrow_flag() {
    // 0x00 - 0x01 (no prior CY) = 0xFF, CY=1
    // OV: ((A^B)&(A^R))&0x80 = (0x00^0x01)&(0x00^0xFF)&0x80 = 0x01&0xFF&0x80 = 0 → OV=0
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x00;
    mcu.rom[2] = 0x94; mcu.rom[3] = 0x01;   // SUBB A, #0x01
    mcu.rom[4] = 0x00;
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    assert_eq!(mcu.read_sfr(ACC), 0xFF);
    let psw = mcu.read_sfr(PSW);
    assert_ne!(psw & PSW_CY, 0, "CY set on borrow: 0x00 - 0x01 needs borrow");
    assert_eq!(psw & PSW_OV, 0, "OV=0: (0x00^0x01)&(0x00^0xFF)&0x80 = 0");
}

#[test]
fn subb_overflow_flag_negative_result() {
    // 0x00 - 0x80 (no prior CY) = 0x80, borrow CY=1, OV=1 (0-0x80 = -128 → overflow)
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x00;
    mcu.rom[2] = 0x94; mcu.rom[3] = 0x80;
    mcu.rom[4] = 0x00;
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    let psw = mcu.read_sfr(PSW);
    assert_ne!(psw & PSW_CY, 0, "CY set on 0x00 - 0x80");
    // OV: ((A^B) & (A^R)) & 0x80 = (0x00^0x80)&(0x00^0x80)&0x80 = 0x80 → OV=1
    assert_ne!(psw & PSW_OV, 0, "OV must be set for 0x00-0x80");
}

// ── ORL / ANL / XRL do not affect CY / AC / OV ───────────────────────────

#[test]
fn orl_does_not_set_flags() {
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x00;   // MOV A, #0x00
    mcu.rom[2] = 0xC3;                       // CLR C
    mcu.rom[3] = 0x44; mcu.rom[4] = 0xFF;   // ORL A, #0xFF
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    mcu.step();
    assert_eq!(mcu.read_sfr(ACC), 0xFF);
    let psw = mcu.read_sfr(PSW);
    assert_eq!(psw & PSW_CY, 0, "ORL must not set CY");
    assert_eq!(psw & PSW_OV, 0, "ORL must not set OV");
}

#[test]
fn anl_does_not_set_flags() {
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0xFF;
    mcu.rom[2] = 0x54; mcu.rom[3] = 0x00;   // ANL A, #0x00
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    assert_eq!(mcu.read_sfr(ACC), 0x00);
    let psw = mcu.read_sfr(PSW);
    assert_eq!(psw & PSW_CY, 0);
    assert_eq!(psw & PSW_OV, 0);
}

// ── DA A BCD correction ────────────────────────────────────────────────────

#[test]
fn da_a_corrects_decimal_overflow() {
    // 0x59 + 0x59 = 0xB2 (AC=1, CY=0).
    // DA A: low nibble 2 + 6 (AC set) = 8 → 0xB8.
    //        high nibble B > 9 → +0x60 → 0x118 & 0xFF = 0x18, CY=1.
    // BCD result: 59 + 59 = 118 → ACC=0x18, CY=1.
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x59;
    mcu.rom[2] = 0x24; mcu.rom[3] = 0x59;   // ADD A, #0x59 → 0xB2, AC=1
    mcu.rom[4] = 0xD4;                       // DA A
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    mcu.step();
    let psw = mcu.read_sfr(PSW);
    assert_ne!(psw & PSW_CY, 0, "CY must be set after DA A on 0xB2");
    assert_eq!(mcu.read_sfr(ACC), 0x18, "59+59=118 BCD → ACC=0x18, CY=1");
}

#[test]
fn da_a_no_correction_when_in_range() {
    // 0x11 + 0x22 = 0x33 → no AC, no CY → DA A leaves ACC=0x33, CY=0
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x11;
    mcu.rom[2] = 0x24; mcu.rom[3] = 0x22;
    mcu.rom[4] = 0xD4;
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    mcu.step();
    assert_eq!(mcu.read_sfr(ACC), 0x33);
    let psw = mcu.read_sfr(PSW);
    assert_eq!(psw & PSW_CY, 0);
}

// ── MUL AB ───────────────────────────────────────────────────────────────

#[test]
fn mul_ab_sets_ov_when_high_byte_nonzero() {
    // 0xFF * 0x02 = 0x01FE → B=0x01, ACC=0xFE, OV=1
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0xFF;   // MOV A, #0xFF
    mcu.rom[2] = 0x70; mcu.rom[3] = 0x02;   // MOV B, #0x02  (0x70+0x02=0x72? No: 0x70 is CJNE… fix)
    // Actually MOV B, #imm is not a single instruction on 8051; B is at SFR 0xF0.
    // Use MOV direct,#imm: 0x75 0xF0 0x02
    mcu.rom[2] = 0x75; mcu.rom[3] = 0xF0; mcu.rom[4] = 0x02;
    mcu.rom[5] = 0xA4;                       // MUL AB
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    let cycles = mcu.step();
    assert_eq!(cycles, 4, "MUL AB must consume 4 cycles");
    assert_eq!(mcu.read_sfr(ACC), 0xFE);
    assert_eq!(mcu.read_sfr(B), 0x01);
    let psw = mcu.read_sfr(PSW);
    assert_ne!(psw & PSW_OV, 0, "OV set when product > 255");
}

#[test]
fn mul_ab_no_ov_when_product_fits() {
    // 0x03 * 0x05 = 0x000F → B=0x00, ACC=0x0F, OV=0
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x03;
    mcu.rom[2] = 0x75; mcu.rom[3] = 0xF0; mcu.rom[4] = 0x05;
    mcu.rom[5] = 0xA4;
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    mcu.step();
    assert_eq!(mcu.read_sfr(ACC), 0x0F, "3×5=15=0x0F");
    assert_eq!(mcu.read_sfr(B), 0x00);
    let psw = mcu.read_sfr(PSW);
    assert_eq!(psw & PSW_OV, 0, "OV clear when product fits in 8 bits");
}

// ── DIV AB ─────────────────────────────────────────────────────────────────

#[test]
fn div_ab_sets_ov_on_division_by_zero() {
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0xFF;   // MOV A, #0xFF
    mcu.rom[2] = 0x75; mcu.rom[3] = 0xF0; mcu.rom[4] = 0x00; // MOV B, #0x00
    mcu.rom[5] = 0x84;                       // DIV AB
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    let cycles = mcu.step();
    assert_eq!(cycles, 4, "DIV AB must consume 4 cycles");
    let psw = mcu.read_sfr(PSW);
    assert_ne!(psw & PSW_OV, 0, "OV must be set on divide by zero");
    // A and B unchanged on divide-by-zero
    assert_eq!(mcu.read_sfr(ACC), 0xFF);
    assert_eq!(mcu.read_sfr(B), 0x00);
}

#[test]
fn div_ab_normal_quotient_remainder() {
    // 0x64 / 0x04 = 0x19 remainder 0x00
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x64;
    mcu.rom[2] = 0x75; mcu.rom[3] = 0xF0; mcu.rom[4] = 0x04;
    mcu.rom[5] = 0x84;
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    mcu.step();
    assert_eq!(mcu.read_sfr(ACC), 0x19, "quotient 100/4=25=0x19");
    assert_eq!(mcu.read_sfr(B), 0x00, "remainder must be 0");
}

// ── SWAP A / RL A / RRC A / RR A / RLC A ───────────────────────────────────

#[test]
fn swap_a_exchanges_nibbles() {
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x42;
    mcu.rom[2] = 0xC4;                       // SWAP A
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    assert_eq!(mcu.read_sfr(ACC), 0x24);
}

#[test]
fn rl_a_rotates_left_no_carry() {
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x01;
    mcu.rom[2] = 0x00;                       // CLR C
    mcu.rom[3] = 0x23;                       // RL A
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    mcu.step();
    assert_eq!(mcu.read_sfr(ACC), 0x02, "RL A: 0x01 << 1 = 0x02, CY=0");
    let psw = mcu.read_sfr(PSW);
    assert_eq!(psw & PSW_CY, 0, "CY=0 after RL of 0x01");
}

#[test]
fn rrc_a_rotates_right_with_carry() {
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x80;
    mcu.rom[2] = 0x00;                       // CLR C
    mcu.rom[3] = 0x13;                       // RRC A
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    mcu.step();
    // RRC A: new CY = A.0 (bit0 of 0x80 = 0), ACC = (A>>1)|CY<<7 = 0x40
    assert_eq!(mcu.read_sfr(ACC), 0x40);
    let psw = mcu.read_sfr(PSW);
    assert_eq!(psw & PSW_CY, 0, "CY=0: bit0 of 0x80 is 0");
}

#[test]
fn rr_a_rotates_right_no_carry() {
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x81;
    mcu.rom[2] = 0xD3;                       // SETB C
    mcu.rom[3] = 0x03;                       // RR A
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    mcu.step();
    // RR A does not touch CY: 0x81 rotated right 1 bit -> 0xC0, CY remains 1
    assert_eq!(mcu.read_sfr(ACC), 0xC0);
    assert_ne!(mcu.read_sfr(PSW) & PSW_CY, 0, "RR A must leave CY unchanged");
}

// ── INC / DEC wrap-around ──────────────────────────────────────────────────

#[test]
fn inc_a_wraps_at_0xff() {
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0xFF;
    mcu.rom[2] = 0x04;                       // INC A
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    assert_eq!(mcu.read_sfr(ACC), 0x00, "INC A must wrap 0xFF → 0x00");
}

#[test]
fn dec_a_wraps_at_0x00() {
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0xE4;                       // CLR A
    mcu.rom[1] = 0x14;                       // DEC A
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    assert_eq!(mcu.read_sfr(ACC), 0xFF, "DEC A must wrap 0x00 → 0xFF");
}

// ── Parity bit P tracks ACC popcount ──────────────────────────────────────

#[test]
fn parity_bit_updates_with_acc() {
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x0F;   // 4 ones → P=0 (even)
    mcu.rom[2] = 0x74; mcu.rom[3] = 0x01;   // 1 one  → P=1 (odd)
    mcu.pc = 0;
    mcu.step();
    let psw1 = mcu.read_sfr(PSW);
    assert_eq!(psw1 & PSW_P, 0, "P=0 for 0x0F (even popcount)");
    mcu.step();
    let psw2 = mcu.read_sfr(PSW);
    assert_ne!(psw2 & PSW_P, 0, "P=1 for 0x01 (odd popcount)");
}
