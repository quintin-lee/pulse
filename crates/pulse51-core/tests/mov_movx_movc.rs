//! MOV / MOVX / MOVC / XCH / XCHD / stack tests.
//!
//! Uses pulse51-core's custom opcode table (see `opcodes.rs`).
//! Key non-standard mappings in this project:
//!   0x74 = MOV A, #imm      0x75 = MOV dir, #imm (2 cycles)
//!   0x78 = MOV R0, #imm     0x79 = MOV R1, #imm
//!   0xE8 = MOV A, R0       0xE9 = MOV A, R1
//!   0xF8 = MOV R0, A       0xF9 = MOV R1, A
//!   0xE6 = MOV A, @R0      0xE7 = MOV A, @R1
//!   0xF6 = MOV @R0, A      0xF7 = MOV @R1, A
//!   0x85 = MOV dir, dir (2 cycles)
//!   0x88 = MOV dir, R0     0x89 = MOV dir, R1 (2 cycles)
//!   0xA8 = MOV R0, dir     0xA9 = MOV R1, dir (2 cycles)
//!   0xC5 = XCH A, dir
//!   0xD6 = XCHD A, @R0     0xD7 = XCHD A, @R1
//!   0xC0 = PUSH dir        0xD0 = POP dir
//!   0xE0 = MOVX A, @R0     0xF0 = MOVX @R0, A
//!   0xE2 = MOVX A, @R1     0xF2 = MOVX @R1, A
//!   0xE3 = MOVX A, @DPTR   0xF3 = MOVX @DPTR, A
//!   0x93 = MOVC A, @A+DPTR  0x83 = MOVC A, @A+DP0
//!   0x90 = MOV DPTR, #imm16

use pulse51_core::cpu::Mcu;
use pulse51_core::memory::{ACC, B, P0, SP};

// ── MOV A, #imm / MOV dir, #imm ─────────────────────────────────────────

#[test]
fn mov_a_imm_writes_acc() {
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x42;
    mcu.pc = 0;
    mcu.step();
    assert_eq!(mcu.read_sfr(ACC), 0x42);
}

#[test]
fn mov_dir_imm_writes_direct_address() {
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x75; mcu.rom[1] = P0; mcu.rom[2] = 0xA5;
    mcu.pc = 0;
    let cycles = mcu.step();
    assert_eq!(cycles, 2, "MOV dir,#imm is 2 cycles");
    assert_eq!(mcu.read_sfr(P0), 0xA5);
}

// ── MOV Rn, #imm (0x78–0x7F) / MOV A, Rn (0xE8–0xEF) ───────────────────

#[test]
fn mov_rn_imm_then_mov_a_rn() {
    let mut mcu = Mcu::new();
    // 0x08 is INC R0 in this project's table (bind_rn base 0x08 = op_inc_rn).
    // MOV R0,#imm uses 0x78 (bind_rn base 0x78 = op_mov_rn_imm).
    mcu.rom[0] = 0x78; mcu.rom[1] = 0x55;  // MOV R0, #0x55
    mcu.rom[2] = 0xE8;                     // MOV A, R0
    mcu.pc = 0;
    mcu.step();
    let cycles = mcu.step();
    assert_eq!(cycles, 1);
    assert_eq!(mcu.read_sfr(ACC), 0x55);
    assert_eq!(mcu.iram[0x00], 0x55, "R0 (reg-bank 0) lives at iram[0]");
}

#[test]
fn mov_a_rn_all_registers() {
    let mut mcu = Mcu::new();
    // Set all 8 registers in reg-bank 0 (iram[0..8])
    for i in 0..8u8 { mcu.iram[i as usize] = 0x10 * i + 0x01; }
    // MOV A, Rn: opcode = 0xE8 + Rn
    for r in 0..8u8 {
        mcu.rom[0] = 0xE8 + r;
        mcu.pc = 0;
        mcu.step();
        assert_eq!(mcu.read_sfr(ACC), 0x10 * r + 0x01, "MOV A,R{} mismatch", r);
    }
}

// ── MOV @Ri, #imm (0x76/0x77) ────────────────────────────────────────────

#[test]
fn mov_at_r0_imm_writes_indirect() {
    let mut mcu = Mcu::new();
    mcu.iram[0x00] = 0x60;   // R0 = 0x60
    mcu.rom[0] = 0x76; mcu.rom[1] = 0xFF;   // MOV @R0, #0xFF
    mcu.pc = 0;
    let cycles = mcu.step();
    assert_eq!(cycles, 1, "MOV @Ri,#imm is 1 cycle");
    assert_eq!(mcu.iram[0x60], 0xFF);
}

// ── MOV dir, Rn (0x88-0x8F) / MOV Rn, dir (0xA8-0xAF) ─────────────────

#[test]
fn mov_dir_rn_stores_register_to_direct() {
    let mut mcu = Mcu::new();
    mcu.iram[0x00] = 0x55;   // R0 = 0x55
    mcu.rom[0] = 0x88; mcu.rom[1] = 0x30;   // MOV 0x30, R0
    mcu.pc = 0;
    let cycles = mcu.step();
    assert_eq!(cycles, 2, "MOV dir,Rn is 2 cycles");
    assert_eq!(mcu.iram[0x30], 0x55);
}

#[test]
fn mov_rn_dir_loads_direct_into_register() {
    let mut mcu = Mcu::new();
    mcu.iram[0x30] = 0x42;
    mcu.rom[0] = 0xA8; mcu.rom[1] = 0x30;   // MOV R0, 0x30
    mcu.pc = 0;
    let cycles = mcu.step();
    assert_eq!(cycles, 2, "MOV Rn,dir is 2 cycles");
    assert_eq!(mcu.iram[0x00], 0x42, "R0 = iram[0]");
}

// ── MOV A, @Ri / MOV @Ri, A ─────────────────────────────────────────────

#[test]
fn mov_a_at_r0_reads_indirect() {
    let mut mcu = Mcu::new();
    mcu.iram[0x00] = 0x33;   // R0 = 0x33 (self-referencing)
    mcu.rom[0] = 0xE6;       // MOV A, @R0 → ACC = iram[0x33]
    mcu.pc = 0;
    let cycles = mcu.step();
    assert_eq!(cycles, 1);
    assert_eq!(mcu.read_sfr(ACC), mcu.iram[0x33]);
}

#[test]
fn mov_a_at_r1_reads_indirect() {
    let mut mcu = Mcu::new();
    mcu.iram[0x01] = 0x50;   // R1 = 0x50
    mcu.iram[0x50] = 0x44;
    mcu.rom[0] = 0xE7;       // MOV A, @R1 → ACC = iram[0x50]
    mcu.pc = 0;
    mcu.step();
    assert_eq!(mcu.read_sfr(ACC), 0x44);
}

#[test]
fn mov_at_r0_a_writes_indirect() {
    let mut mcu = Mcu::new();
    mcu.iram[0x00] = 0x50;   // R0 = 0x50
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x42;   // MOV A, #0x42
    mcu.rom[2] = 0xF6;                        // MOV @R0, A → iram[0x50] = 0x42
    mcu.pc = 0;
    mcu.step();
    let cycles = mcu.step();
    assert_eq!(cycles, 1, "MOV @Ri,A is 1 cycle");
    assert_eq!(mcu.iram[0x50], 0x42);
}

// ── MOV dir, dir (0x85) ────────────────────────────────────────────────

#[test]
fn mov_dir_dir_copies_byte() {
    let mut mcu = Mcu::new();
    // rom: 0x85 src dst → reads dir=src (first operand), writes dir=dst
    mcu.iram[0x21] = 0xAB;
    mcu.rom[0] = 0x85; mcu.rom[1] = 0x21; mcu.rom[2] = 0x20;
    mcu.pc = 0;
    let cycles = mcu.step();
    assert_eq!(cycles, 2, "MOV dir,dir is 2 cycles");
    assert_eq!(mcu.iram[0x20], 0xAB);
}

// ── XCH A, dir (0xC5) / XCH A, @Ri (0xC6/0xC7) ────────────────────────

#[test]
fn xch_a_dir_swaps_acc_and_direct() {
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x11;
    mcu.iram[0x30] = 0x22;
    mcu.rom[2] = 0xC5; mcu.rom[3] = 0x30;   // XCH A, 0x30
    mcu.pc = 0;
    mcu.step();
    let cycles = mcu.step();
    assert_eq!(cycles, 1, "XCH A,dir is 1 cycle");
    assert_eq!(mcu.read_sfr(ACC), 0x22);
    assert_eq!(mcu.iram[0x30], 0x11);
}

#[test]
fn xch_a_at_r0_swaps_indirect() {
    let mut mcu = Mcu::new();
    mcu.iram[0x00] = 0x40;   // R0 = 0x40
    mcu.iram[0x40] = 0x77;
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x55;
    mcu.rom[2] = 0xC6;       // XCH A, @R0
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    assert_eq!(mcu.read_sfr(ACC), 0x77);
    assert_eq!(mcu.iram[0x40], 0x55);
}

// ── XCHD A, @Ri (0xD6/0xD7) ───────────────────────────────────────────

#[test]
fn xchd_a_at_r0_swaps_low_nibble() {
    let mut mcu = Mcu::new();
    mcu.iram[0x00] = 0x60;   // R0 = 0x60
    mcu.iram[0x60] = 0x34;
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x56;
    mcu.rom[2] = 0xD6;       // XCHD A, @R0
    mcu.pc = 0;
    mcu.step();
    let cycles = mcu.step();
    assert_eq!(cycles, 1);
    // A low nibble ← iram[0x60] low nibble (0x4); iram[0x60] low ← A low (0x6)
    assert_eq!(mcu.read_sfr(ACC), 0x54, "A: high nibble 0x5 preserved, low 0x4");
    assert_eq!(mcu.iram[0x60], 0x36, "mem: high nibble 0x3 preserved, low 0x6");
}

// ── PUSH / POP ─────────────────────────────────────────────────────────

#[test]
fn push_increments_sp_and_writes() {
    let mut mcu = Mcu::new();
    let sp = mcu.read_sfr(SP);
    mcu.rom[0] = 0xC0; mcu.rom[1] = P0;   // PUSH 0x80 (P0)
    mcu.pc = 0;
    let cycles = mcu.step();
    assert_eq!(cycles, 2, "PUSH is 2 cycles");
    assert_eq!(mcu.read_sfr(SP), sp.wrapping_add(1));
}

#[test]
fn pop_decrements_sp_and_restores() {
    let mut mcu = Mcu::new();
    let sp = mcu.read_sfr(SP);
    mcu.rom[0] = 0xC0; mcu.rom[1] = P0;   // PUSH 0x80
    mcu.rom[2] = 0xD0; mcu.rom[3] = P0;   // POP  0x80
    mcu.pc = 0;
    mcu.step();
    let sp_after_push = mcu.read_sfr(SP);
    mcu.step();
    assert_eq!(mcu.read_sfr(SP), sp, "SP returns to original after POP");
    assert_eq!(sp_after_push, sp.wrapping_add(1));
}

// ── MOVX A, @Ri (0xE0/0xE2) / MOVX @Ri, A (0xF0/0xF2) ─────────────────

#[test]
fn movx_a_at_r0_reads_xram() {
    let mut mcu = Mcu::new();
    mcu.iram[0x00] = 0x50;   // R0 = 0x50
    mcu.xram[0x50] = 0x11;
    mcu.rom[0] = 0xE0;       // MOVX A, @R0
    mcu.pc = 0;
    let cycles = mcu.step();
    assert_eq!(cycles, 2, "MOVX A,@Ri is 2 cycles");
    assert_eq!(mcu.read_sfr(ACC), 0x11);
}

#[test]
fn movx_at_r0_a_writes_xram() {
    let mut mcu = Mcu::new();
    mcu.iram[0x00] = 0x50;
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x42;   // MOV A, #0x42
    mcu.rom[2] = 0xF0;                        // MOVX @R0, A
    mcu.pc = 0;
    mcu.step();
    let cycles = mcu.step();
    assert_eq!(cycles, 2);
    assert_eq!(mcu.xram[0x50], 0x42);
}

// ── MOVX A, @DPTR (0xE3) / MOVX @DPTR, A (0xF3) ───────────────────────

#[test]
fn movx_a_at_dptr_reads_xram() {
    let mut mcu = Mcu::new();
    // MOV DPTR, #0x0100 → 0x90 0x01 0x00
    // MOVX A, @DPTR → 0xE3
    mcu.xram[0x0100] = 0x77;
    mcu.rom[0] = 0x90; mcu.rom[1] = 0x01; mcu.rom[2] = 0x00;
    mcu.rom[3] = 0xE3;
    mcu.pc = 0;
    mcu.step();  // MOV DPTR,#imm16 (3 bytes, 2 cycles)
    let cycles = mcu.step();
    assert_eq!(cycles, 2);
    assert_eq!(mcu.read_sfr(ACC), 0x77);
}

#[test]
fn movx_at_dptr_a_writes_xram() {
    let mut mcu = Mcu::new();
    mcu.xram[0x0200] = 0x00;
    mcu.rom[0] = 0x90; mcu.rom[1] = 0x02; mcu.rom[2] = 0x00;  // DPTR = 0x0200
    mcu.rom[3] = 0x74; mcu.rom[4] = 0x42;                       // MOV A, #0x42
    mcu.rom[5] = 0xF3;                                           // MOVX @DPTR, A
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    let cycles = mcu.step();
    assert_eq!(cycles, 2);
    assert_eq!(mcu.xram[0x0200], 0x42);
}

// ── MOVC A, @A+DPTR (0x93) / MOVC A, @A+DP0 (0x83) ────────────────────

#[test]
fn movc_a_a_dptr_reads_rom() {
    let mut mcu = Mcu::new();
    // DPTR = 0x0010, ACC = 0x02 → reads rom[0x0010 + 0x02] = rom[0x0012]
    mcu.rom[0] = 0x90; mcu.rom[1] = 0x00; mcu.rom[2] = 0x10;  // MOV DPTR, #0x0010
    mcu.rom[3] = 0x74; mcu.rom[4] = 0x02;                       // MOV A, #0x02
    mcu.rom[5] = 0x93;                                           // MOVC A, @A+DPTR
    mcu.rom[0x0012] = 0x55;
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    let cycles = mcu.step();
    assert_eq!(cycles, 2, "MOVC A,@A+DPTR is 2 cycles");
    assert_eq!(mcu.read_sfr(ACC), 0x55);
}

#[test]
fn movc_a_a_dp0_uses_2k_page() {
    let mut mcu = Mcu::new();
    // DPH=0x08 (page 0x0800), DPL=0x7FE, A=0x02 → addr = 0x0800|0x07FF = 0x0FFF
    mcu.rom[0] = 0x90; mcu.rom[1] = 0x08; mcu.rom[2] = 0xFE;  // DPTR = 0x08FE
    mcu.rom[3] = 0x74; mcu.rom[4] = 0x01;                       // A = 0x01
    mcu.rom[5] = 0x83;                                           // MOVC A, @A+DP0
    mcu.rom[0x08FF] = 0xCD;   // 0x0800 | (0x00FE+0x01) = 0x08FF
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    mcu.step();
    assert_eq!(mcu.read_sfr(ACC), 0xCD);
}

// ── MUL / DIV cycle counts ───────────────────────────────────────────

#[test]
fn mul_ab_returns_four_cycles() {
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x01;
    mcu.rom[2] = 0x75; mcu.rom[3] = B; mcu.rom[4] = 0x01;
    mcu.rom[5] = 0xA4;
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    let cycles = mcu.step();
    assert_eq!(cycles, 4, "MUL AB consumes 4 cycles");
}

#[test]
fn div_ab_returns_four_cycles() {
    let mut mcu = Mcu::new();
    mcu.rom[0] = 0x74; mcu.rom[1] = 0x0A;
    mcu.rom[2] = 0x75; mcu.rom[3] = B; mcu.rom[4] = 0x02;
    mcu.rom[5] = 0x84;
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    let cycles = mcu.step();
    assert_eq!(cycles, 4, "DIV AB consumes 4 cycles");
    assert_eq!(mcu.read_sfr(ACC), 0x05, "10/2=5");
    assert_eq!(mcu.read_sfr(B), 0x00);
}

// ── INC / DEC direct (0x05/0x15) ─────────────────────────────────────

#[test]
fn inc_dir_increments_direct_address() {
    let mut mcu = Mcu::new();
    mcu.iram[0x30] = 0xFF;
    mcu.rom[0] = 0x05; mcu.rom[1] = 0x30;   // INC 0x30
    mcu.pc = 0;
    mcu.step();
    assert_eq!(mcu.iram[0x30], 0x00, "INC wraps 0xFF → 0x00");
}

#[test]
fn dec_dir_decrements_direct_address() {
    let mut mcu = Mcu::new();
    mcu.iram[0x30] = 0x00;
    mcu.rom[0] = 0x15; mcu.rom[1] = 0x30;   // DEC 0x30
    mcu.pc = 0;
    mcu.step();
    assert_eq!(mcu.iram[0x30], 0xFF, "DEC wraps 0x00 → 0xFF");
}
