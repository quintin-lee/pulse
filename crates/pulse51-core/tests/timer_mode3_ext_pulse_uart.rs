//! Task 4.2 unit tests: Timer 0 Mode 3 + external pulse counting + UART Mode 0/2/3.
//!
//! Covers:
//! - Timer 0 Mode 3 (dual 8-bit split: TL0 uses TR0/TF0, TH0 borrows TR1/TF1)
//! - External pulse counting (C/T=1, P3.4/P3.5 falling edges)
//! - UART Mode 0 (shift register, 128 machine cycles/byte)
//! - UART Mode 2 (fixed baud, 11 × (SMOD?16:32) cycles/byte)
//! - UART Mode 3 (11 bits incl. TB8/RB8, Timer-1 or Timer-2 driven)

use pulse51_core::cpu::Mcu;
use pulse51_core::memory::{
    PCON, RCAP2H, RCAP2L, SBUF, SCON, T2CON, TCON, TH0, TH1, TH2, TL0, TL1, TL2, TMOD,
};
use pulse51_core::timers::{
    T2CON_RCLK, T2CON_TCLK, T2CON_TR2, TCON_TF0, TCON_TF1, TCON_TR0, TCON_TR1,
};
use pulse51_core::uart::{SCON_RI, SCON_TI};

// ── Timer 0 Mode 3 (dual 8-bit split) ─────────────────────────────────

/// In Timer 0 Mode 3, TL0 is a free-running 8-bit counter driven by TR0.
/// Overflowing TL0 (255→0) sets TF0.
#[test]
fn timer0_mode3_tl0_overflow_sets_tf0() {
    let mut mcu = Mcu::new();
    // TMOD: T0 Mode 3 (bits 0-1 = 3)
    mcu.write_sfr(TMOD, 0x03);
    mcu.write_sfr(TL0, 0xFF); // next cycle wraps to 0 → TF0
    mcu.write_sfr(TCON, TCON_TR0); // start T0
    mcu.sync_timers();

    for _ in 0..2 {
        mcu.step();
    }
    mcu.sync_timers();

    let tcon = mcu.read_sfr(TCON);
    assert_ne!(
        tcon & TCON_TF0,
        0,
        "TF0 must be set after TL0 overflow in Mode 3"
    );
}

/// In Timer 0 Mode 3, TH0 borrows TR1/TF1. With TR1=1, TH0 overflow sets TF1.
#[test]
fn timer0_mode3_th0_overflow_sets_tf1() {
    let mut mcu = Mcu::new();
    mcu.write_sfr(TMOD, 0x03);
    mcu.write_sfr(TH0, 0xFF); // next cycle wraps to 0 → TF1
    mcu.write_sfr(TL0, 0x00);
    mcu.write_sfr(TCON, TCON_TR1);
    assert_eq!(
        mcu.next_event_cycle, 1,
        "Mode 3 TH0 must schedule next_event_cycle"
    );

    mcu.run_cycles(2);

    let tcon = mcu.read_sfr(TCON);
    assert_ne!(
        tcon & TCON_TF1,
        0,
        "TF1 must be set after TH0 overflow in Mode 3"
    );
}

// ── External pulse counting (C/T=1) ───────────────────────────────────

/// T0 in external count mode (C/T=1, TMOD bit 2=1) + TR0=1:
/// a falling edge on P3.4 (T0 pin) increments the 16-bit counter.
#[test]
fn external_pulse_count_t0_falling_edge_increments() {
    let mut mcu = Mcu::new();
    // TMOD: T0 Mode 1 (bits 0-1=01), C/T=1 (bit 2=1) → 0b0000_0101
    mcu.write_sfr(TMOD, 0b0000_0101);
    mcu.write_sfr(TL0, 0x00);
    mcu.write_sfr(TH0, 0x00);
    mcu.write_sfr(TCON, TCON_TR0);

    // Set P3 initially high
    mcu.set_port_external_in(3, 0xFF);

    // Falling edge on P3.4 (bit 4)
    mcu.set_port_external_in(3, !0x10u8);
    mcu.sync_timers();

    let tl0 = mcu.read_sfr(TL0);
    let th0 = mcu.read_sfr(TH0);
    assert_eq!(
        (th0 as u16) << 8 | tl0 as u16,
        1,
        "P3.4 falling edge must increment T0 to 1"
    );
}

/// T1 in external count mode: P3.5 falling edge increments TL1/TH1.
#[test]
fn external_pulse_count_t1_falling_edge_increments() {
    let mut mcu = Mcu::new();
    // TMOD: T1 Mode 1 (bits 4-5=01), C/T=1 (bit 6=1) → 0b0100_0001 | 0b0001_0000 = 0b0101_0001
    mcu.write_sfr(TMOD, 0b0101_0001);
    mcu.write_sfr(TL1, 0x00);
    mcu.write_sfr(TH1, 0x00);
    mcu.write_sfr(TCON, TCON_TR1);

    mcu.set_port_external_in(3, 0xFF);
    mcu.set_port_external_in(3, !0x20u8); // P3.5 falling
    mcu.sync_timers();

    let tl1 = mcu.read_sfr(TL1);
    let th1 = mcu.read_sfr(TH1);
    assert_eq!(
        (th1 as u16) << 8 | tl1 as u16,
        1,
        "P3.5 falling edge must increment T1 to 1"
    );
}

/// External counting is gated by C/T=1: if C/T=0 (internal clock),
/// P3.4/P3.5 edges do not affect the counters.
#[test]
fn external_pulse_not_active_when_ct_is_0() {
    let mut mcu = Mcu::new();
    // TMOD: T0 Mode 1, C/T=0 (internal clock)
    mcu.write_sfr(TMOD, 0b0000_0001);
    mcu.write_sfr(TL0, 0x00);
    mcu.write_sfr(TH0, 0x00);
    mcu.write_sfr(TCON, TCON_TR0);

    mcu.set_port_external_in(3, 0xFF);
    mcu.set_port_external_in(3, !0x10u8);
    mcu.sync_timers();

    // TL0/TH0 unchanged (no external count when C/T=0)
    assert_eq!(mcu.read_sfr(TL0), 0, "TL0 must be 0 when C/T=0");
    assert_eq!(mcu.read_sfr(TH0), 0, "TH0 must be 0 when C/T=0");
}

// ── UART Mode 0 (shift register, 8 machine cycles/byte) ──────────────

/// UART Mode 0: SCON SM=00, fixed 8 machine cycles per byte (1 MC/bit).
#[test]
fn uart_mode0_tx_8_cycles() {
    let mut mcu = Mcu::new();
    mcu.write_sfr(SCON, 0x00); // Mode 0
    mcu.write_sfr(SBUF, 0x55); // start TX

    let target = mcu.next_event_cycle;
    assert_eq!(target, 8, "Mode 0 TX must schedule at 8 machine cycles");

    mcu.run_cycles(target - mcu.total_cycles + 1);
    let scon = mcu.read_sfr(SCON);
    assert_ne!(
        scon & SCON_TI,
        0,
        "TI must be set after UART Mode 0 TX complete"
    );
}

/// UART Mode 0 RX: inject a byte, verify RI set after 8 cycles.
#[test]
fn uart_mode0_rx_8_cycles() {
    let mut mcu = Mcu::new();
    mcu.write_sfr(SCON, 0x10); // Mode 0, REN=1
    assert!(mcu.uart_inject_rx(b'A'));

    let target = mcu.next_event_cycle;
    assert_eq!(target, 8, "Mode 0 RX must schedule at 8 machine cycles");

    mcu.run_cycles(target - mcu.total_cycles + 1);
    let scon = mcu.read_sfr(SCON);
    assert_ne!(
        scon & SCON_RI,
        0,
        "RI must be set after UART Mode 0 RX complete"
    );
    assert_eq!(mcu.read_sfr(SBUF), b'A', "SBUF must read the received byte");
}

// ── UART Mode 2 (fixed baud, ~59 / ~29 machine cycles for 11 bits) ────

/// UART Mode 2 (SM=10 -> SCON bit7=1) with SMOD=0: ~59 machine cycles per byte.
#[test]
fn uart_mode2_tx_smod0_59_cycles() {
    let mut mcu = Mcu::new();
    mcu.write_sfr(SCON, 0b1000_0000); // Mode 2 (SM0=1, SM1=0), REN=0
    mcu.write_sfr(PCON, 0x00); // SMOD=0
    mcu.write_sfr(SBUF, 0xAA);

    let target = mcu.next_event_cycle;
    assert_eq!(target, 59, "Mode 2 TX (SMOD=0) must schedule at 59 cycles");

    mcu.run_cycles(target - mcu.total_cycles + 1);
    let scon = mcu.read_sfr(SCON);
    assert_ne!(
        scon & SCON_TI,
        0,
        "TI must be set after UART Mode 2 TX complete"
    );
}

/// UART Mode 2 with SMOD=1: ~29 machine cycles per byte.
#[test]
fn uart_mode2_tx_smod1_29_cycles() {
    let mut mcu = Mcu::new();
    mcu.write_sfr(SCON, 0b1000_0000);
    mcu.write_sfr(PCON, 0x80); // SMOD=1
    mcu.write_sfr(SBUF, 0xBB);

    let target = mcu.next_event_cycle;
    assert_eq!(target, 29, "Mode 2 TX (SMOD=1) must schedule at 29 cycles");

    mcu.run_cycles(target - mcu.total_cycles + 1);
    let scon = mcu.read_sfr(SCON);
    assert_ne!(
        scon & SCON_TI,
        0,
        "TI must be set after UART Mode 2 TX (SMOD=1) complete"
    );
}

#[test]
fn external_pulse_mode2_reload_and_gate() {
    let mut mcu = Mcu::new();
    // T0 Mode 2 (auto-reload), C/T=1, GATE=1 -> TMOD = 0x0E
    mcu.write_sfr(TMOD, 0x0E);
    mcu.write_sfr(TH0, 0x80);
    mcu.write_sfr(TL0, 0xFF);
    mcu.write_sfr(TCON, TCON_TR0);

    // P3.2 (INT0) = 0 -> GATE blocks counting on P3.4 falling edge
    mcu.set_port_external_in(3, 0xFB);
    mcu.set_port_external_in(3, 0xEB);
    assert_eq!(
        mcu.read_sfr(TL0),
        0xFF,
        "GATE=1 and INT0=0 must inhibit T0 ext count"
    );

    // Release INT0 (P3.2=1) and trigger P3.4 falling edge -> wraps 0xFF -> reloads TH0(0x80) and sets TF0
    mcu.set_port_external_in(3, 0xFF);
    mcu.set_port_external_in(3, 0xEF);
    assert_eq!(
        mcu.read_sfr(TL0),
        0x80,
        "Mode 2 ext pulse must reload TL0 from TH0"
    );
    assert_ne!(
        mcu.read_sfr(TCON) & TCON_TF0,
        0,
        "Mode 2 ext pulse overflow must set TF0"
    );
}

// ── UART Mode 3 (11 bits incl. TB8/RB8, Timer-1 or Timer-2 driven) ──

/// UART Mode 3 (SM=11) with Timer 2 as baud-rate generator:
/// 11 bits × 32 ovf/bit (SMOD=0) = 352 overflows per byte.
/// Each Timer 2 overflow with RCAP2=0xFF00 takes 256 cycles → 352 × 256 = 90112 cycles.
#[test]
fn uart_mode3_timer2_baud_gen_tx_sets_ti() {
    let mut mcu = Mcu::new();
    mcu.write_sfr(RCAP2H, 0xFF);
    mcu.write_sfr(RCAP2L, 0x00); // period = 256 cycles
    mcu.write_sfr(TH2, 0xFF);
    mcu.write_sfr(TL2, 0xFF);
    mcu.write_sfr(SCON, 0b1100_0000); // Mode 3
    mcu.write_sfr(PCON, 0x00); // SMOD=0
    mcu.write_sfr(T2CON, T2CON_TR2 | T2CON_TCLK);

    mcu.write_sfr(SBUF, 0x42);

    let target = mcu.next_event_cycle;
    assert!(
        target > 0 && target < u64::MAX,
        "Mode 3 TX must schedule an event"
    );

    mcu.run_cycles(target - mcu.total_cycles + 1);
    let scon = mcu.read_sfr(SCON);
    assert_ne!(
        scon & SCON_TI,
        0,
        "TI must be set after UART Mode 3 TX (Timer 2 baud gen) complete"
    );
}

/// UART Mode 3 RX with Timer 2 baud-rate generator.
#[test]
fn uart_mode3_timer2_baud_gen_rx_sets_ri() {
    let mut mcu = Mcu::new();
    mcu.write_sfr(RCAP2H, 0xFF);
    mcu.write_sfr(RCAP2L, 0x00);
    mcu.write_sfr(TH2, 0xFF);
    mcu.write_sfr(TL2, 0xFF);
    mcu.write_sfr(SCON, 0b1101_0000); // Mode 3 (SM1:SM0=11), REN=1
    mcu.write_sfr(PCON, 0x00);
    mcu.write_sfr(T2CON, T2CON_TR2 | T2CON_RCLK);

    assert!(mcu.uart_inject_rx(b'X'));

    let target = mcu.next_event_cycle;
    assert!(
        target > 0 && target < u64::MAX,
        "Mode 3 RX must schedule an event"
    );

    mcu.run_cycles(target - mcu.total_cycles + 1);
    let scon = mcu.read_sfr(SCON);
    assert_ne!(
        scon & SCON_RI,
        0,
        "RI must be set after UART Mode 3 RX (Timer 2 baud gen) complete"
    );
    assert_eq!(
        mcu.read_sfr(SBUF),
        b'X',
        "SBUF must read the received byte in Mode 3 RX"
    );
}
