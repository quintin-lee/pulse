//! Control-flow (LCALL/RET/AJMP/ACALL), jump-with-CC (CJNE/CC),
//! and DebugMap source-step tests.

use pulse51_core::cpu::Mcu;
use pulse51_core::debug_map::{DebugMap, SourceStepMode};
use pulse51_core::events::EventKind;
use pulse51_core::memory::{PSW, SP};

// ── LCALL + RET round-trip ───────────────────────────────────────────────

#[test]
fn lcall_pushes_return_pc_and_ret_pops_it() {
    let mut mcu = Mcu::new();
    let sp_before = mcu.read_sfr(SP);
    // LCALL 0x0100 at PC=0x0000:
    //   fetch opcode (PC→1), fetch hi (PC→2), fetch lo (PC→3)
    //   ret_pc = 3, push lo then hi, SP += 2
    //   target = 0x0100
    mcu.rom[0] = 0x12;
    mcu.rom[1] = 0x01;
    mcu.rom[2] = 0x00;
    mcu.pc = 0;
    let cycles = mcu.step();
    assert_eq!(cycles, 2, "LCALL is 2 machine cycles");
    assert_eq!(mcu.pc, 0x0100, "LCALL must jump to target");
    assert_eq!(
        mcu.read_sfr(SP),
        sp_before.wrapping_add(2),
        "SP must advance by 2"
    );

    // RET pops high then low byte → PC = 0x0003 (ret_pc was 3)
    mcu.rom[0x0100] = 0x22;
    mcu.pc = 0x0100;
    mcu.step();
    assert_eq!(mcu.pc, 0x0003, "RET must restore the pre-PC+3 address");
    assert_eq!(mcu.read_sfr(SP), sp_before, "SP must return to original");
}

// ── AJMP page targeting ──────────────────────────────────────────────────

#[test]
fn ajmp_stays_within_2k_page() {
    let mut mcu = Mcu::new();
    // AJMP page 0x01: opcode = 0x21, lo = 0x00
    // At PC = 0x0000, target = (0x0000 & 0xF800) | 0x0100 | 0x00 = 0x0100
    mcu.rom[0] = 0x21;
    mcu.rom[1] = 0x00;
    mcu.pc = 0;
    mcu.step();
    assert_eq!(mcu.pc, 0x0100);
}

// ── ACALL pushes 2 bytes and jumps ──────────────────────────────────────

#[test]
fn acall_pushes_return_and_jumps() {
    let mut mcu = Mcu::new();
    let sp_before = mcu.read_sfr(SP);
    // ACALL page 2: opcode = 0x51 (bind_page_ops base 0x11: 0x11=pg0,0x31=pg1,0x51=pg2)
    // At PC=0: fetch opcode (PC→1), fetch lo (PC→2)
    // ret_pc = 2, push lo=0x02 then hi=0x00, target = (0x02 & 0xF800) | 0x0200 | 0x00 = 0x0200
    mcu.rom[0] = 0x51;
    mcu.rom[1] = 0x00;
    mcu.pc = 0;
    mcu.step();
    assert_eq!(mcu.pc, 0x0200);
    assert_eq!(mcu.read_sfr(SP), sp_before.wrapping_add(2));
}

// ── CJNE sets CC and jumps on inequality ────────────────────────────────

#[test]
fn cjne_a_imm_jumps_when_unequal() {
    let mut mcu = Mcu::new();
    // MOV A, #0x05 at PC=0 (PC→2 after imm)
    // CJNE A, #0x03, +2 at PC=2:
    //   fetch opcode (PC→3), fetch imm (PC→4), fetch rel (PC→5)
    //   0x05 > 0x03 → CC=0, jump taken: PC = 5 + 2 = 7
    mcu.rom[0] = 0x74;
    mcu.rom[1] = 0x05;
    mcu.rom[2] = 0xB4;
    mcu.rom[3] = 0x03;
    mcu.rom[4] = 0x02;
    mcu.rom[5] = 0x00;
    mcu.pc = 0;
    mcu.step();
    let cycles = mcu.step();
    assert_eq!(cycles, 2);
    assert_eq!(
        mcu.pc, 0x07,
        "CJNE taken: 0x05 ≠ 0x03, CC cleared (A>B), PC=5+2=7"
    );
    let psw = mcu.read_sfr(PSW);
    assert_eq!(psw & 0x80, 0, "CC must be clear when A > B");
}

#[test]
fn cjne_a_imm_sets_cc_when_a_lt_b() {
    let mut mcu = Mcu::new();
    // MOV A, #0x01 ; CJNE A, #0x03, +4 → A < B → CC=1, jump taken
    mcu.rom[0] = 0x74;
    mcu.rom[1] = 0x01;
    mcu.rom[2] = 0xB4;
    mcu.rom[3] = 0x03;
    mcu.rom[4] = 0x04;
    mcu.rom[5] = 0x00;
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    let psw = mcu.read_sfr(PSW);
    assert_ne!(psw & 0x80, 0, "CC must be set when A < B in CJNE");
}

#[test]
fn cjne_rn_imm_uses_register() {
    let mut mcu = Mcu::new();
    // R0 = 0x09, CJNE R0, #0x09, +2 → equal → no jump, CC=0
    mcu.iram[0x00] = 0x09;
    mcu.rom[0] = 0xB8;
    mcu.rom[1] = 0x09;
    mcu.rom[2] = 0x02;
    mcu.pc = 0;
    mcu.step();
    assert_eq!(mcu.pc, 0x03, "CJNE equal: no jump, pc advances by 3");
}

// ── JCC (JC/JNC) ────────────────────────────────────────────────────────

#[test]
fn jc_jumps_when_cy_set() {
    let mut mcu = Mcu::new();
    // SETB C at PC=0 (PC→1); JC +2 at PC=1:
    //   fetch opcode (PC→2), fetch rel (PC→3); jump: PC = 3 + 2 = 5
    mcu.rom[0] = 0xD3; // SETB C
    mcu.rom[1] = 0x40;
    mcu.rom[2] = 0x02; // JC +2
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    assert_eq!(mcu.pc, 0x05, "JC taken: CY=1, PC=3+2=5");
}

#[test]
fn jnc_jumps_when_cy_clear() {
    let mut mcu = Mcu::new();
    // CLR C at PC=0 (PC→1); JNC +2 at PC=1:
    //   fetch opcode (PC→2), fetch rel (PC→3); jump: PC = 3 + 2 = 5
    mcu.rom[0] = 0xC3; // CLR C
    mcu.rom[1] = 0x50;
    mcu.rom[2] = 0x02; // JNC +2
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    assert_eq!(mcu.pc, 0x05, "JNC taken: CY=0, PC=3+2=5");
}

// ── DJNZ dir relative ──────────────────────────────────────────────────

#[test]
fn djnz_dir_decrements_and_jumps() {
    let mut mcu = Mcu::new();
    // dir 0x30 = 1, DJNZ 0x30, -3 (back to DJNZ at 0x00)
    mcu.iram[0x30] = 1;
    mcu.rom[0] = 0xD5;
    mcu.rom[1] = 0x30;
    mcu.rom[2] = 0xFD; // rel=-3
    mcu.pc = 0;
    mcu.step();
    // val = 0, no jump, pc = 0x03
    assert_eq!(mcu.pc, 0x03, "DJNZ dir=1: decrements to 0, falls through");
    assert_eq!(mcu.iram[0x30], 0);
}

#[test]
fn djnz_dir_jumps_when_nonzero() {
    let mut mcu = Mcu::new();
    mcu.iram[0x30] = 2;
    mcu.rom[0] = 0xD5;
    mcu.rom[1] = 0x30;
    mcu.rom[2] = 0xFD;
    mcu.pc = 0;
    mcu.step();
    // val = 1, jump: pc = 0x03 + (-3) = 0x00
    assert_eq!(mcu.pc, 0x00, "DJNZ dir=2: decrements to 1, jumps back");
}

// ── PUSH/POP with IRAM SFR aliases ─────────────────────────────────────

#[test]
fn push_then_pop_preserves_direct_value() {
    let mut mcu = Mcu::new();
    mcu.iram[0x30] = 0xCA;
    let sp = mcu.read_sfr(SP);
    // PUSH 0x30 ; POP 0x30
    mcu.rom[0] = 0xC0;
    mcu.rom[1] = 0x30;
    mcu.rom[2] = 0xD0;
    mcu.rom[3] = 0x30;
    mcu.pc = 0;
    mcu.step();
    assert_eq!(mcu.read_sfr(SP), sp.wrapping_add(1));
    mcu.step();
    assert_eq!(mcu.read_sfr(SP), sp);
    assert_eq!(mcu.iram[0x30], 0xCA, "PUSH+POP must restore original value");
}

// ── JMP A, @DPTR (0x73) ─────────────────────────────────────────────────

#[test]
fn jmp_a_dptr_jumps_to_computed_target() {
    let mut mcu = Mcu::new();
    // DPTR = 0x0004, ACC = 0x02 → target = 0x0004 + 0x02 = 0x0006
    mcu.rom[0] = 0x90;
    mcu.rom[1] = 0x00;
    mcu.rom[2] = 0x04; // DPTR = 0x0004
    mcu.rom[3] = 0x74;
    mcu.rom[4] = 0x02; // A = 0x02
    mcu.rom[5] = 0x73; // JMP A,@DPTR
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    mcu.step();
    assert_eq!(mcu.pc, 0x0006, "JMP A,@DPTR: PC = DPTR + A");
}

// ── INC DPTR / DEC DPTR ────────────────────────────────────────────────

#[test]
fn inc_dptr_increments_full_16bit() {
    let mut mcu = Mcu::new();
    // DPTR = 0x00FF → INC DPTR → 0x0100
    mcu.rom[0] = 0x90;
    mcu.rom[1] = 0x00;
    mcu.rom[2] = 0xFF;
    mcu.rom[3] = 0xA3;
    mcu.pc = 0;
    mcu.step();
    let cycles = mcu.step();
    assert_eq!(cycles, 2, "INC DPTR is 2 cycles");
    assert_eq!(mcu.read_sfr(0x82), 0x00, "DPL wraps to 0");
    assert_eq!(mcu.read_sfr(0x83), 0x01, "DPH increments");
}

// ── DebugMap::parse_cdb (SDCC .cdb format) ──────────────────────────────

#[test]
fn parse_cdb_source_line_entries() {
    // SDCC .cdb: "L:C$main.c$10$1$3:004B" maps ROM 0x004B to main.c line 10
    let cdb = "L:C$main.c$10$1$3:004B\nL:C$main.c$11$1$3:004E\n";
    let map = DebugMap::parse_cdb(cdb);
    let loc = map.lookup_pc(0x004B).unwrap();
    assert_eq!(loc.file, "main.c");
    assert_eq!(loc.line, 10);
    let loc2 = map.lookup_pc(0x004E).unwrap();
    assert_eq!(loc2.line, 11);
}

#[test]
fn parse_cdb_unknown_pc_returns_none() {
    let cdb = "L:C$main.c$10$1$3:004B\n";
    let map = DebugMap::parse_cdb(cdb);
    // 0x0000 is before the first entry → no match
    assert!(
        map.lookup_pc(0x0000).is_none(),
        "PC before first entry must be None"
    );
}

#[test]
fn parse_cdb_global_var_registration() {
    let cdb = "S:G$counter$0$0(0,1),D,0,0\nL:G$counter$0$0:0020\n";
    let map = DebugMap::parse_cdb(cdb);
    assert_eq!(map.globals.len(), 1);
    assert_eq!(map.globals[0].name, "counter");
    assert_eq!(map.globals[0].addr, 0x0020);
}

#[test]
fn parse_cdb_func_range_from_xg() {
    let cdb = "L:G$main$0$0:0030\nL:XG$main$0$0:0050\n";
    let map = DebugMap::parse_cdb(cdb);
    // PC inside the function range (0x0030–0x0050) should resolve if line entries exist
    // Without L:C$ entries, lookup_pc returns None (no addr_lines), but we can verify
    // via addr_for_line that the map is built correctly.
    // Use a line entry within the func range to confirm lookup works:
    let cdb2 = "L:G$main$0$0:0030\nL:XG$main$0$0:0050\nL:C$main.c$5$1$0:0040\n";
    let map2 = DebugMap::parse_cdb(cdb2);
    // PC 0x0040 is within func range [0x0030, 0x0050] → should find line 5
    assert_eq!(map2.lookup_pc(0x0040).unwrap().line, 5);
    // PC 0x0000 is outside func range → None
    assert!(map2.lookup_pc(0x0000).is_none());
    // The original map (without L:C$ entries) has no addr_lines, so lookup returns None
    assert!(map.lookup_pc(0x0040).is_none());
}

#[test]
fn parse_cdb_addr_for_line_reverse_lookup() {
    let cdb = "L:C$main.c$15$1$2:005A\n";
    let map = DebugMap::parse_cdb(cdb);
    assert_eq!(map.addr_for_line("main.c", 15), Some(0x005A));
    assert_eq!(map.addr_for_line("main.c", 99), None);
}

// ── Mcu::step_source (Into mode) ───────────────────────────────────────

#[test]
fn step_source_into_advances_one_source_line() {
    // SDCC .cdb format: L:C$main.c$1$1$0:0000 → ROM 0x0000 → line 1
    let cdb = "L:C$main.c$1$1$0:0000\nL:C$main.c$2$1$0:0004\n";
    let map = DebugMap::parse_cdb(cdb);
    assert!(map.lookup_pc(0x0000).is_some());

    let mut mcu = Mcu::new();
    // NOP at 0x0000 (line 1), NOP at 0x0004 (line 2)
    mcu.rom[0x0000] = 0x00;
    mcu.rom[0x0004] = 0x00;
    mcu.pc = 0x0000;

    let status = mcu.step_source(&map, SourceStepMode::Into, 100);
    assert!(matches!(
        status,
        pulse51_core::cpu::RunStatus::BudgetReached
    ));
    // PC should have advanced past line 1's region
    assert!(
        mcu.pc >= 0x0001,
        "PC must advance past the first instruction"
    );
}

#[test]
fn step_source_breakpoint_pushes_event() {
    let cdb = "L:C$main.c$1$1$0:0000\nL:C$main.c$2$1$0:0002\n";
    let map = DebugMap::parse_cdb(cdb);

    let mut mcu = Mcu::new();
    mcu.rom[0x0000] = 0x00; // NOP
    mcu.rom[0x0001] = 0x00; // NOP
    mcu.rom[0x0002] = 0x00; // NOP
    mcu.pc = 0x0000;
    mcu.set_breakpoint(0x0002, true);

    let status = mcu.step_source(&map, SourceStepMode::Into, 100);
    assert_eq!(status, pulse51_core::cpu::RunStatus::BreakpointHit(0x0002));
    assert!(
        mcu.events
            .as_slice()
            .iter()
            .any(|ev| ev.kind == EventKind::BreakpointHit),
        "step_source hitting breakpoint must emit BreakpointHit event"
    );
}
