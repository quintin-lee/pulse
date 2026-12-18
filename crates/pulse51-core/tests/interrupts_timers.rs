//! Timer, UART, external interrupt, and RETI delay tests.
//!
//! Drives `Mcu::sync_timers()`, `Mcu::update_ext_interrupts()`,
//! `Mcu::check_interrupts()`, and `Mcu::execute_reti()` directly.

use pulse51_core::cpu::Mcu;
use pulse51_core::memory::{ACC, IE, P3, PSW, PSW_CY, SBUF, SCON, TCON, TH1, TL1};
use pulse51_core::timers::{TCON_TF0, TCON_TR0};

// ── Timer 0 overflow sets TF0 ─────────────────────────────────────────────

#[test]
fn timer0_mode1_overflow_sets_tf0() {
    let mut mcu = Mcu::new();
    // T0 Mode 1 (16-bit): TH0=0xFF, TL0=0xFE → overflows after 2 machine cycles
    mcu.write_sfr(0x89, 0x01); // TMOD: T0 Mode 1
    mcu.write_sfr(TCON, TCON_TR0); // Start T0
    mcu.write_sfr(0x8C, 0xFF); // TH0 = 0xFF
    mcu.sfr[(0x8A - 0x80) as usize] = 0xFE; // TL0 = 0xFE

    // Step 2 machine cycles to trigger overflow
    for _ in 0..4 {
        mcu.step();
    }

    let tcon = mcu.read_sfr(TCON);
    assert_ne!(
        tcon & TCON_TF0,
        0,
        "TF0 must be set after Timer 0 Mode-1 overflow"
    );
}

// ── Timer 1 Mode 2 auto-reload (UART baud-rate generator) ───────────────

#[test]
fn timer1_mode2_auto_reload() {
    let mut mcu = Mcu::new();
    // T1 Mode 2 (8-bit auto-reload): TH1=0xFF, TL1=0xFC → reloads after 4 cycles
    mcu.write_sfr(0x89, 0x22); // TMOD: T1 Mode 2
    mcu.write_sfr(TCON, TCON_TR0 | 0x40); // Start T0 and T1 (TR1=0x40)
    mcu.write_sfr(TH1, 0xFF);
    mcu.sfr[(TL1 - 0x80) as usize] = 0xFC;

    // Run enough cycles to see at least one overflow
    for _ in 0..20 {
        mcu.step();
    }

    let tcon = mcu.read_sfr(TCON);
    assert_ne!(
        tcon & 0x80,
        0,
        "TF1 must be set after Timer 1 Mode-2 overflow"
    );
}

// ── INT0 edge-triggered: falling edge sets IE0 ────────────────────────────

#[test]
fn int0_falling_edge_sets_ie0_flag() {
    let mut mcu = Mcu::new();
    // Configure INT0 as falling-edge (IT0=1)
    mcu.write_sfr(TCON, 0x01); // TCON_IT0 = 0x01

    // Initial P3.2 = high (default 0xFF on external_in)
    mcu.update_ext_interrupts();
    assert_eq!(
        mcu.read_sfr(TCON) & 0x02,
        0,
        "IE0 must be clear before edge"
    );

    // Drive P3.2 low (falling edge)
    mcu.set_port_external_in(3, 0xFB); // P3.2 = 0
    mcu.update_ext_interrupts();
    assert_ne!(
        mcu.read_sfr(TCON) & 0x02,
        0,
        "IE0 must be set on P3.2 falling edge"
    );

    // Drive P3.2 back high
    mcu.set_port_external_in(3, 0xFF);
    mcu.update_ext_interrupts();
    // Edge-triggered: IE0 stays set until ISR clears it (or RETI clears it)
    assert_ne!(
        mcu.read_sfr(TCON) & 0x02,
        0,
        "IE0 persists after edge (edge-triggered)"
    );
}

// ── INT0 level-triggered: mirrors P3.2 low level ──────────────────────────

#[test]
fn int0_level_triggered_mirrors_pin() {
    let mut mcu = Mcu::new();
    // IT0 = 0 → level-triggered
    mcu.write_sfr(TCON, 0x00);

    // P3.2 high → IE0 clear
    mcu.set_port_external_in(3, 0xFF);
    mcu.update_ext_interrupts();
    assert_eq!(mcu.read_sfr(TCON) & 0x02, 0);

    // P3.2 low → IE0 set
    mcu.set_port_external_in(3, 0xFB);
    mcu.update_ext_interrupts();
    assert_ne!(
        mcu.read_sfr(TCON) & 0x02,
        0,
        "IE0 must be set while P3.2 is low (level)"
    );

    // P3.2 high again → IE0 cleared (level-triggered: mirrors pin)
    mcu.set_port_external_in(3, 0xFF);
    mcu.update_ext_interrupts();
    assert_eq!(
        mcu.read_sfr(TCON) & 0x02,
        0,
        "IE0 must clear when P3.2 goes high (level)"
    );
}

// ── check_interrupts: INT0 fires at vector 0x0003 ────────────────────────

#[test]
fn int0_irq_enters_vector_0x03() {
    let mut mcu = Mcu::new();
    // Set IT0=1 (edge-triggered) so IE0 persists after update_ext_interrupts()
    // (level-triggered mode would clear IE0 when P3.2 is high)
    mcu.write_sfr(TCON, 0x01 | 0x02); // IT0 | IE0
                                      // Enable EA + EX0 (IE bit 0 = 0x01)
    mcu.write_sfr(IE, 0x81); // EA | EX0

    mcu.pc = 0x100;
    mcu.check_interrupts();
    assert_eq!(mcu.pc, 0x0003, "INT0 must vector to 0x0003");
    assert_eq!(mcu.irq_active_mask, 0x01, "Low-priority IRQ active mask");
}

// ── check_interrupts: Timer 0 fires at vector 0x000B ────────────────────

#[test]
fn timer0_irq_enters_vector_0x0b() {
    let mut mcu = Mcu::new();
    // Manually set TF0
    mcu.write_sfr(TCON, TCON_TF0 | TCON_TR0);
    // Enable EA + ET0 (IE bit 1 = 0x02)
    mcu.write_sfr(IE, 0x82); // EA | ET0

    mcu.pc = 0x200;
    mcu.check_interrupts();
    assert_eq!(mcu.pc, 0x000B, "Timer 0 must vector to 0x000B");
    // TF0 is hardware-cleared on entry
    assert_eq!(
        mcu.read_sfr(TCON) & TCON_TF0,
        0,
        "TF0 must be cleared on ISR entry"
    );
}

// ── check_interrupts: UART fires at vector 0x0023 ───────────────────────

#[test]
fn uart_irq_enters_vector_0x23() {
    let mut mcu = Mcu::new();
    // Set SCON TI bit (0x02) to simulate TX complete
    mcu.write_sfr(SCON, 0x02);
    // Enable EA + ES (IE bit 4 = 0x10)
    mcu.write_sfr(IE, 0x90); // EA | ES

    mcu.pc = 0x300;
    mcu.check_interrupts();
    assert_eq!(mcu.pc, 0x0023, "UART must vector to 0x0023");
}

// ── High-priority preemption ──────────────────────────────────────────────

#[test]
fn high_priority_t0_preempts_low_priority_t1() {
    let mut mcu = Mcu::new();
    mcu.write_sfr(0xB8, 0x02); // PT0 = 1 (IP bit 1): T0 = high priority
                               // Enable EA + ET0 (IE bit 1 = 0x02) + ET1 (IE bit 3 = 0x08)
    mcu.write_sfr(IE, 0x80 | 0x02 | 0x08); // EA | ET0 | ET1

    // Simulate: T1 low-priority ISR already running (irq_active_mask = 0x01)
    mcu.irq_active_mask = 0x01;
    // Set both TF0 and TF1 pending
    mcu.write_sfr(TCON, TCON_TF0 | 0x80); // TF0 | TF1

    mcu.check_interrupts();
    // T0 (high) must preempt T1 (low): PC → 0x000B
    assert_eq!(
        mcu.pc, 0x000B,
        "High-priority T0 must preempt low-priority T1 ISR"
    );
    assert_eq!(
        mcu.irq_active_mask,
        0x01 | 0x02,
        "Both low and high IRQ active"
    );
}

// ── RETI clears active priority and sets 1-instruction delay ─────────────

#[test]
fn reti_clears_active_mask_and_sets_delay() {
    let mut mcu = Mcu::new();
    // Simulate being in a low-priority ISR
    mcu.irq_active_mask = 0x01;
    // Push return PC
    mcu.push_u8(0x00);
    mcu.push_u8(0x10); // return to 0x1000

    let cycles = mcu.execute_reti();
    assert_eq!(cycles, 2, "RETI is 2 machine cycles");
    assert_eq!(mcu.pc, 0x1000, "RETI pops PC from stack");
    assert_eq!(mcu.irq_active_mask, 0, "RETI clears the active IRQ mask");
    assert!(mcu.irq_delay, "RETI must set the 1-instruction delay flag");
}

// ── IRQ not taken when EA=0 ───────────────────────────────────────────────

#[test]
fn no_irq_when_ea_disabled() {
    let mut mcu = Mcu::new();
    mcu.write_sfr(TCON, TCON_TF0 | TCON_TR0);
    // IE = ET0 only, EA=0
    mcu.write_sfr(IE, 0x02);

    mcu.pc = 0x100;
    mcu.check_interrupts();
    assert_eq!(mcu.pc, 0x100, "PC must not change when EA=0");
    assert_eq!(mcu.irq_active_mask, 0);
}

// ── UART TX completion sets TI flag ─────────────────────────────────────

#[test]
fn uart_tx_complete_sets_ti_flag() {
    let mut mcu = Mcu::new();
    // Configure UART Mode 1: SCON = 0x50 (REN=1, SMOD=0, RXEN, SMOD)
    mcu.write_sfr(SCON, 0x50);
    // Set up Timer 1 Mode 2 as baud-rate generator: TH1=0xFD (reload)
    mcu.write_sfr(0x89, 0x22); // TMOD: T1 Mode 2
    mcu.write_sfr(TH1, 0xFD);
    mcu.sfr[(TL1 - 0x80) as usize] = 0xFD;
    mcu.write_sfr(TCON, 0x40); // TR1 = start Timer 1

    // Write to SBUF to start TX
    mcu.write_sfr(SBUF, 0xAB);

    // Run enough cycles for TX to complete (10 bits × ~64 cycles/bit at 12MHz ≈ 640)
    for _ in 0..2000 {
        mcu.step();
    }

    let scon = mcu.read_sfr(SCON);
    assert_ne!(scon & 0x02, 0, "TI must be set after UART TX complete");
}

// ── PSW CY propagation through ADDC ───────────────────────────────────────

#[test]
fn addc_uses_prior_cy_flag() {
    let mut mcu = Mcu::new();
    // MOV A, #0x0F ; CLR C ; ADDC A, #0x01 → 0x10, CY=0
    mcu.rom[0] = 0x74;
    mcu.rom[1] = 0x0F;
    mcu.rom[2] = 0xC3; // CLR C
    mcu.rom[3] = 0x34;
    mcu.rom[4] = 0x01; // ADDC A, #0x01
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    mcu.step();
    assert_eq!(mcu.read_sfr(ACC), 0x10, "0x0F + 0x01 + CY(0) = 0x10");
    let psw = mcu.read_sfr(PSW);
    assert_eq!(psw & PSW_CY, 0, "No carry: 0x10 fits in 8 bits");
}

// ── ORL / ANL / XRL direct-target logic ───────────────────────────────────

#[test]
fn orl_dir_a_modifies_direct_byte() {
    let mut mcu = Mcu::new();
    mcu.iram[0x30] = 0x0F;
    mcu.rom[0] = 0x74;
    mcu.rom[1] = 0xF0; // MOV A, #0xF0
    mcu.rom[2] = 0x42;
    mcu.rom[3] = 0x30; // ORL 0x30, A → 0x0F | 0xF0 = 0xFF
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    assert_eq!(mcu.iram[0x30], 0xFF);
}

#[test]
fn anl_dir_imm_modifies_direct_byte() {
    let mut mcu = Mcu::new();
    mcu.iram[0x30] = 0xFF;
    mcu.rom[0] = 0x53;
    mcu.rom[1] = 0x30;
    mcu.rom[2] = 0x0F; // ANL 0x30, #0x0F
    mcu.pc = 0;
    let cycles = mcu.step();
    assert_eq!(cycles, 2, "ANL dir,#imm is 2 cycles");
    assert_eq!(mcu.iram[0x30], 0x0F);
}

// ── JZ / JNZ ──────────────────────────────────────────────────────────────

#[test]
fn jz_jumps_when_acc_zero() {
    let mut mcu = Mcu::new();
    // JZ +2 at PC=0: fetch opcode (PC→1), fetch rel (PC→2)
    // ACC=0 (initial) → JZ taken: PC = 2 + 2 = 4
    mcu.rom[0] = 0x60;
    mcu.rom[1] = 0x02; // JZ +2
    mcu.pc = 0;
    mcu.step();
    assert_eq!(mcu.pc, 0x04, "JZ must jump when ACC=0");
}

#[test]
fn jz_does_not_jump_when_acc_nonzero() {
    let mut mcu = Mcu::new();
    // MOV A, #0x01 at PC=0 (PC→2); JZ +2 at PC=2:
    //   fetch opcode (PC→3), fetch rel (PC→4); ACC≠0 → no jump, PC=4
    mcu.rom[0] = 0x74;
    mcu.rom[1] = 0x01;
    mcu.rom[2] = 0x60;
    mcu.rom[3] = 0x02;
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    assert_eq!(mcu.pc, 0x04, "JZ falls through when ACC≠0");
}

#[test]
fn jnz_jumps_when_acc_nonzero() {
    let mut mcu = Mcu::new();
    // MOV A, #0x01 at PC=0 (PC→2); JNZ +2 at PC=2:
    //   fetch opcode (PC→3), fetch rel (PC→4); ACC≠0 → jump: PC = 4+2 = 6
    mcu.rom[0] = 0x74;
    mcu.rom[1] = 0x01;
    mcu.rom[2] = 0x70;
    mcu.rom[3] = 0x02;
    mcu.pc = 0;
    mcu.step();
    mcu.step();
    assert_eq!(mcu.pc, 0x06, "JNZ jumps when ACC≠0");
}

// ── P3 read reflects external_in ──────────────────────────────────────────

#[test]
fn p3_read_reflects_external_in() {
    let mut mcu = Mcu::new();
    mcu.set_port_external_in(3, 0xF0);
    let p3 = mcu.read_sfr(P3);
    // P3 latch=0xFF, external_in=0xF0 → read_pin = 0xFF & 0xF0 = 0xF0
    assert_eq!(p3, 0xF0, "P3 must reflect external_in & latch");
}

// ── DJNZ loops and stops at zero ────────────────────────────────────────

#[test]
fn djnz_loops_until_zero() {
    let mut mcu = Mcu::new();
    // R0 = 3, DJNZ R0, -3 (loop back to DJNZ)
    mcu.iram[0x00] = 3;
    mcu.rom[0] = 0xD8;
    mcu.rom[1] = 0xFB; // DJNZ R0, rel=-5 (0xFB = -5)
    mcu.rom[2] = 0x00;
    mcu.pc = 0;
    // After 3 iterations R0=0, DJNZ falls through
    let mut steps = 0;
    while mcu.iram[0x00] > 0 {
        mcu.step();
        steps += 1;
        if steps > 10 {
            break;
        }
    }
    assert_eq!(mcu.iram[0x00], 0, "DJNZ must count down to 0");
}
