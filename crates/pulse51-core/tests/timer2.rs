//! 8052 Timer 2 (Task 4.1) unit tests.
//!
//! Covers:
//! - Timer 2 16-bit auto-reload overflow sets TF2 (T2CON bit 7)
//! - Timer 2 interrupt fires at vector 0x002B (ET2)
//! - Timer 2 as UART baud-rate generator (Mode 1, TX + RX)

use pulse51_core::cpu::Mcu;
use pulse51_core::memory::{IE, PCON, RCAP2H, RCAP2L, SBUF, SCON, T2CON, TCON, TH2, TL2};
use pulse51_core::timers::{
    T2CON_CPRL, T2CON_EXEN2, T2CON_EXF2, T2CON_RCLK, T2CON_T2C, T2CON_TCLK, T2CON_TF2, T2CON_TR2,
    TCON_TF0, TCON_TR0,
};
use pulse51_core::uart::{SCON_RI, SCON_TI};

// ── Timer 2 16-bit auto-reload overflow sets TF2 ───────────────────────

#[test]
fn timer2_mode2_auto_reload_sets_tf2() {
    let mut mcu = Mcu::new();
    // T2CON: TR2=1, CP/RL=0 (auto-reload mode). RCAP2H:RCAP2L = reload value.
    // TL2=TH2=0xFFFF → overflows after 2 machine cycles, reloads to RCAP2.
    mcu.write_sfr(RCAP2H, 0xFF);
    mcu.write_sfr(RCAP2L, 0xFE); // period = 65536 - 0xFFFE = 2 cycles
    mcu.write_sfr(TH2, 0xFF);
    mcu.write_sfr(TL2, 0xFF);
    mcu.write_sfr(T2CON, T2CON_TR2); // start Timer 2, CP/RL=0

    // Step 2 machine cycles to trigger overflow
    for _ in 0..2 {
        mcu.step();
    }
    mcu.sync_timers();

    let t2con = mcu.read_sfr(T2CON);
    assert_ne!(
        t2con & T2CON_TF2,
        0,
        "TF2 must be set after Timer 2 16-bit auto-reload overflow"
    );
}

#[test]
fn timer2_auto_reload_advances_to_rcap2_plus_delta() {
    let mut mcu = Mcu::new();
    // Auto-reload: TL2/TH2 start at 0xFF, RCAP2 = 0xFF00 → period = 65536 - 0xFF00 = 256 cycles
    mcu.write_sfr(RCAP2H, 0xFF);
    mcu.write_sfr(RCAP2L, 0x00);
    mcu.write_sfr(TH2, 0xFF);
    mcu.write_sfr(TL2, 0xFF);
    mcu.write_sfr(T2CON, T2CON_TR2);

    // Advance exactly 256 cycles: first overflow after 1 cycle reloads to 0xFF00,
    // then 255 more cycles advance the counter to 0xFF00 + 255 = 0xFFFF.
    for _ in 0..256 {
        mcu.step();
    }
    mcu.sync_timers();

    let tl2 = mcu.read_sfr(TL2);
    let th2 = mcu.read_sfr(TH2);
    assert_eq!(
        tl2, 0xFF,
        "TL2 must be at 0xFF after RCAP2(0xFF00)+255 cycles"
    );
    assert_eq!(
        th2, 0xFF,
        "TH2 must be at 0xFF after RCAP2(0xFF00)+255 cycles"
    );
    assert_ne!(mcu.read_sfr(T2CON) & T2CON_TF2, 0, "TF2 must be set");
}

#[test]
fn timer2_16bit_count_mode_single_overflow() {
    let mut mcu = Mcu::new();
    // 16-bit count mode: CP/RL=1, TL2=TH2=0xFF → overflow on first cycle, then keep counting
    mcu.write_sfr(TH2, 0xFF);
    mcu.write_sfr(TL2, 0xFF);
    mcu.write_sfr(T2CON, T2CON_TR2 | T2CON_CPRL);

    mcu.step();
    mcu.sync_timers();

    assert_ne!(
        mcu.read_sfr(T2CON) & T2CON_TF2,
        0,
        "TF2 must be set after Timer 2 16-bit count overflow"
    );
    assert_eq!(mcu.read_sfr(TL2), 0);
    assert_eq!(mcu.read_sfr(TH2), 0);

    for _ in 0..4 {
        mcu.step();
    }
    mcu.sync_timers();
    assert_eq!(
        mcu.read_sfr(TL2),
        4,
        "Timer 2 must continue counting after wrap"
    );
    assert_eq!(mcu.read_sfr(TH2), 0);

    // Large run_cycles span across 16-bit overflow preserves remainder
    let mut mcu2 = Mcu::new();
    mcu2.write_sfr(TH2, 0xFF);
    mcu2.write_sfr(TL2, 0xFE);
    mcu2.write_sfr(T2CON, T2CON_TR2 | T2CON_CPRL);
    mcu2.run_cycles(5);
    mcu2.sync_timers();
    assert_ne!(mcu2.read_sfr(T2CON) & T2CON_TF2, 0);
    assert_eq!(mcu2.read_sfr(TH2), 0x00);
    assert_eq!(mcu2.read_sfr(TL2), 0x03);
}

#[test]
fn timer2_external_counter_p1_0_falling_edge() {
    let mut mcu = Mcu::new();
    mcu.write_sfr(RCAP2H, 0x12);
    mcu.write_sfr(RCAP2L, 0x34);
    mcu.write_sfr(TH2, 0xFF);
    mcu.write_sfr(TL2, 0xFE);
    mcu.write_sfr(T2CON, T2CON_TR2 | T2CON_T2C);

    // P1.0 first falling edge: 0xFFFE -> 0xFFFF (no overflow yet)
    mcu.set_port_external_in(1, 0xFE);
    assert_eq!(mcu.read_sfr(TH2), 0xFF);
    assert_eq!(mcu.read_sfr(TL2), 0xFF);
    assert_eq!(mcu.read_sfr(T2CON) & T2CON_TF2, 0);

    // Rising edge does not increment
    mcu.set_port_external_in(1, 0xFF);
    assert_eq!(mcu.read_sfr(TL2), 0xFF);

    // P1.0 second falling edge: 0xFFFF -> overflow -> reload 0x1234 and set TF2
    mcu.set_port_external_in(1, 0xFE);
    assert_eq!(mcu.read_sfr(TH2), 0x12);
    assert_eq!(mcu.read_sfr(TL2), 0x34);
    assert_ne!(mcu.read_sfr(T2CON) & T2CON_TF2, 0);
}

#[test]
fn timer2_t2ex_capture_and_reload_sets_exf2() {
    // Capture mode (TR2 | EXEN2 | CPRL): P1.1 falling edge captures TH2:TL2 into RCAP2H:RCAP2L
    let mut mcu = Mcu::new();
    mcu.write_sfr(TH2, 0xAB);
    mcu.write_sfr(TL2, 0xCD);
    mcu.write_sfr(T2CON, T2CON_TR2 | T2CON_EXEN2 | T2CON_CPRL);

    mcu.set_port_external_in(1, 0xFD); // P1.1 falling edge
    assert_ne!(
        mcu.read_sfr(T2CON) & T2CON_EXF2,
        0,
        "EXF2 must be set on T2EX falling edge"
    );
    assert_eq!(mcu.read_sfr(RCAP2H), 0xAB);
    assert_eq!(mcu.read_sfr(RCAP2L), 0xCD);

    // Auto-reload mode (TR2 | EXEN2, CP/RL=0): P1.1 falling edge reloads RCAP2 -> TH2:TL2
    let mut mcu2 = Mcu::new();
    mcu2.write_sfr(RCAP2H, 0x55);
    mcu2.write_sfr(RCAP2L, 0xAA);
    mcu2.write_sfr(TH2, 0x00);
    mcu2.write_sfr(TL2, 0x01);
    mcu2.write_sfr(T2CON, T2CON_TR2 | T2CON_EXEN2);

    mcu2.set_port_external_in(1, 0xFD); // P1.1 falling edge
    assert_ne!(mcu2.read_sfr(T2CON) & T2CON_EXF2, 0);
    assert_eq!(mcu2.read_sfr(TH2), 0x55);
    assert_eq!(mcu2.read_sfr(TL2), 0xAA);
}

// ── Timer 2 interrupt fires at vector 0x002B ───────────────────────────

#[test]
fn timer2_irq_enters_vector_0x2b() {
    let mut mcu = Mcu::new();
    // Manually set TF2 (T2CON bit 7)
    mcu.write_sfr(T2CON, T2CON_TF2);
    // Enable EA + ET2 (IE bit 5 = 0x20)
    mcu.write_sfr(IE, 0x80 | 0x20);

    mcu.pc = 0x100;
    mcu.check_interrupts();
    assert_eq!(mcu.pc, 0x002B, "Timer 2 must vector to 0x002B");
    // TF2 is software-cleared (not hardware-cleared on entry)
    assert_ne!(
        mcu.read_sfr(T2CON) & T2CON_TF2,
        0,
        "TF2 must NOT be hardware-cleared on ISR entry"
    );
}

#[test]
fn timer2_exf2_triggers_irq() {
    let mut mcu = Mcu::new();
    // Manually set EXF2 (T2CON bit 6)
    mcu.write_sfr(T2CON, T2CON_EXF2);
    // Enable EA + ET2
    mcu.write_sfr(IE, 0x80 | 0x20);

    mcu.pc = 0x200;
    mcu.check_interrupts();
    assert_eq!(mcu.pc, 0x002B, "EXF2 must also vector to 0x002B");
}

#[test]
fn no_timer2_irq_when_ea_disabled() {
    let mut mcu = Mcu::new();
    mcu.write_sfr(T2CON, T2CON_TF2);
    // IE = ET2 only, EA=0
    mcu.write_sfr(IE, 0x20);

    mcu.pc = 0x100;
    mcu.check_interrupts();
    assert_eq!(mcu.pc, 0x100, "PC must not change when EA=0");
    assert_eq!(mcu.irq_active_mask, 0);
}

// ── Timer 2 as UART baud-rate generator (Mode 1, TX + RX) ─────────────

#[test]
fn timer2_baud_gen_uart_tx_sets_ti() {
    let mut mcu = Mcu::new();
    // Configure Timer 2 as UART TX baud-rate generator:
    // T2CON = TR2 | TCLK (CP/RL=0, auto-reload). RCAP2 = 0xFF00 (period = 256 cycles).
    mcu.write_sfr(RCAP2H, 0xFF);
    mcu.write_sfr(RCAP2L, 0x00);
    mcu.write_sfr(TH2, 0xFF);
    mcu.write_sfr(TL2, 0xFF);
    // SCON = 0x50 (Mode 1, REN=1, SMOD=0)
    mcu.write_sfr(SCON, 0x50);
    // Start Timer 2 in baud-gen mode: TR2 | TCLK
    mcu.write_sfr(T2CON, T2CON_TR2 | T2CON_TCLK);

    // TX requires 10 bits * 16 ovf/bit = 160 overflows (independent of SMOD),
    // and Timer 2 baud gen runs at 6 ticks/cycle and must NOT set TF2.
    mcu.write_sfr(PCON, 0x80); // SMOD=1 must not alter Timer 2 baud rate
    mcu.write_sfr(SBUF, 0xAB);

    let target = mcu.next_event_cycle;
    assert!(
        target > 0 && target < u64::MAX,
        "next_event_cycle must be scheduled"
    );
    assert!(target < 10_000, "Timer 2 runs at fosc/2 (6 ticks/cycle)");

    // Run enough cycles for TX to complete
    mcu.run_cycles(target - mcu.total_cycles + 1);
    let scon = mcu.read_sfr(SCON);
    assert_ne!(
        scon & SCON_TI,
        0,
        "TI must be set after UART TX complete (Timer 2 baud gen)"
    );
    assert_eq!(
        mcu.read_sfr(T2CON) & T2CON_TF2,
        0,
        "Baud gen mode must NOT set TF2"
    );
}

#[test]
fn timer2_baud_gen_uart_rx_sets_ri() {
    let mut mcu = Mcu::new();
    // Configure Timer 2 as UART RX baud-rate generator:
    // T2CON = TR2 | RCLK. RCAP2 = 0xFF00 (period = 256 cycles).
    mcu.write_sfr(RCAP2H, 0xFF);
    mcu.write_sfr(RCAP2L, 0x00);
    mcu.write_sfr(TH2, 0xFF);
    mcu.write_sfr(TL2, 0xFF);
    mcu.write_sfr(SCON, 0x50); // Mode 1, REN=1
    mcu.write_sfr(T2CON, T2CON_TR2 | T2CON_RCLK);

    // Inject an RX byte
    assert!(mcu.uart_inject_rx(b'Z'));

    // RX requires 10 bits * 32 ovf/bit = 320 overflows = 320 * 256 = 81920 cycles.
    let target = mcu.next_event_cycle;
    assert!(
        target > 0 && target < u64::MAX,
        "next_event_cycle must be scheduled for RX"
    );

    mcu.run_cycles(target - mcu.total_cycles + 1);
    let scon = mcu.read_sfr(SCON);
    assert_ne!(
        scon & SCON_RI,
        0,
        "RI must be set after UART RX complete (Timer 2 baud gen)"
    );
    assert_eq!(mcu.read_sfr(SBUF), b'Z', "SBUF must read the received byte");
}

#[test]
fn timer2_baud_gen_not_active_when_neither_tx_nor_rx() {
    let mut mcu = Mcu::new();
    // Timer 2 in baud-gen mode but no TX/RX active → next_event_cycle must be u64::MAX
    mcu.write_sfr(RCAP2H, 0xFF);
    mcu.write_sfr(RCAP2L, 0x00);
    mcu.write_sfr(TH2, 0xFF);
    mcu.write_sfr(TL2, 0xFF);
    mcu.write_sfr(SCON, 0x40); // Mode 1, REN=0 → no RX
    mcu.write_sfr(T2CON, T2CON_TR2 | T2CON_TCLK);

    // No TX/RX active → no UART event scheduled
    assert_eq!(
        mcu.next_event_cycle,
        u64::MAX,
        "No UART event when TX/RX idle"
    );
}

// ── Timer 2 high-priority preemption ───────────────────────────────────

#[test]
fn timer2_high_priority_preempts_low_priority() {
    let mut mcu = Mcu::new();
    // PT2 = 1 (IP bit 5 = 0x20): Timer 2 high priority
    mcu.write_sfr(0xB8, 0x20);
    // Enable EA + ET0 (IE bit 1 = 0x02) + ET2 (IE bit 5 = 0x20)
    mcu.write_sfr(IE, 0x80 | 0x02 | 0x20);

    // Simulate: T0 low-priority ISR already running
    mcu.irq_active_mask = 0x01;
    // Set TF2 pending
    mcu.write_sfr(T2CON, T2CON_TF2);
    // Set TF0 pending too
    mcu.write_sfr(TCON, TCON_TF0 | TCON_TR0);

    mcu.check_interrupts();
    // T2 (high) must preempt T0 (low): PC → 0x002B
    assert_eq!(
        mcu.pc, 0x002B,
        "High-priority T2 must preempt low-priority T0 ISR"
    );
}
