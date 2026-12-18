use std::collections::HashSet;

use pulse51_core::disasm::disasm_at_for_profile;
use pulse51_core::memory::{
    AUXR, AUXR1, DPH, DPL, IE, P1, SBUF, SCON, T2CON, TCON, TH0, TH1, TH2, TL0, TL1, TL2, TMOD,
    WDT_CONTR_STC12, WDT_CONTR_STC89,
};
use pulse51_core::timers::{T2CON_TF2, T2CON_TR2, TCON_TR0, TCON_TR1};
use pulse51_core::uart::SCON_TI;
use pulse51_core::{
    find_mcu_profile, profiles_json, ClockMode, EventKind, Mcu, Simulator, MCU_PROFILES,
};

#[test]
fn registry_ids_are_unique_and_aliases_resolve() {
    let mut seen = HashSet::new();
    for p in MCU_PROFILES {
        assert!(seen.insert(p.id), "duplicate MCU profile id: {}", p.id);
    }

    assert_eq!(find_mcu_profile("8051").unwrap().id, "at89c51");
    assert_eq!(find_mcu_profile("8052").unwrap().id, "stc89c52rc");
    assert_eq!(find_mcu_profile("stc89c52").unwrap().id, "stc89c52rc");
    assert_eq!(find_mcu_profile("STC12C5A60S2").unwrap().id, "stc12c5a60s2");
    assert_eq!(find_mcu_profile("mcs51").unwrap().id, "generic-8052");
    assert!(find_mcu_profile("unknown-mcu").is_none());

    let json = profiles_json();
    assert!(json.starts_with('[') && json.ends_with(']'));
    assert!(json.contains("\"id\":\"stc89c52rc\""));
    assert!(json.contains("\"id\":\"stc12c5a60s2\""));
    assert!(json.contains("\"clockMode\":\"1T\""));
}

#[test]
fn at89c51_disables_timer2_and_upper_iram() {
    let profile = find_mcu_profile("at89c51").unwrap();
    let mut mcu = Mcu::with_profile(profile);

    // AT89C51 无 Timer 2：读返回 0xFF，写忽略，不产生中断
    assert_eq!(mcu.read_sfr(T2CON), 0xFF);
    assert_eq!(mcu.read_sfr(TL2), 0xFF);
    assert_eq!(mcu.read_sfr(TH2), 0xFF);

    mcu.write_sfr(TH2, 0xFF);
    mcu.write_sfr(TL2, 0xFE);
    mcu.write_sfr(IE, 0x80 | 0x20); // EA + ET2
    mcu.write_sfr(T2CON, T2CON_TR2);
    assert_eq!(mcu.peek_sfr(T2CON), 0xFF);
    assert_eq!(mcu.next_event_cycle, u64::MAX);

    // Timer 2 ISR 入口 @ 0x002B：MOV P1, #0x55; RETI
    mcu.rom[0x002B] = 0x75;
    mcu.rom[0x002C] = P1;
    mcu.rom[0x002D] = 0x55;
    mcu.rom[0x002E] = 0x32;
    // 主程序 @ 0x0000: SJMP $
    mcu.rom[0x0000] = 0x80;
    mcu.rom[0x0001] = 0xFE;
    mcu.run_cycles(20);
    assert_eq!(mcu.ports[1].latch, 0xFF, "AT89C51 不应触发 Timer 2 中断");

    // 无高 128B 间接 IRAM：写 0x80..=0xFF 忽略，读返回 0xFF
    mcu.write_indirect(0x80, 0x42);
    assert_eq!(mcu.read_indirect(0x80), 0xFF);
    // 低 128B 正常工作
    mcu.write_indirect(0x7F, 0x5A);
    assert_eq!(mcu.read_indirect(0x7F), 0x5A);

    // 反汇编器在 AT89C51 下不把 0xC8 显示成 T2CON
    let mut rom = [0u8; 65536];
    rom[0] = 0xE5; // MOV A, direct
    rom[1] = T2CON;
    let line = disasm_at_for_profile(&rom, 0, profile);
    assert_eq!(line.operands, "A, C8H");
}

#[test]
fn stc89c52rc_supports_dual_dptr_upper_iram_and_sfrs() {
    let profile = find_mcu_profile("stc89c52rc").unwrap();
    let mut mcu = Mcu::with_profile(profile);

    // 支持高 128B 间接 IRAM
    mcu.write_indirect(0x80, 0x33);
    assert_eq!(mcu.read_indirect(0x80), 0x33);

    // 支持双 DPTR (AUXR1.DPS)
    mcu.write_sfr(DPH, 0x12);
    mcu.write_sfr(DPL, 0x34);
    mcu.write_sfr(AUXR1, 0x01); // 切到 DPTR1（初始 0000）
    assert_eq!(mcu.read_sfr(DPH), 0x00);
    assert_eq!(mcu.read_sfr(DPL), 0x00);
    mcu.write_sfr(DPH, 0xAB);
    mcu.write_sfr(DPL, 0xCD);
    mcu.write_sfr(AUXR1, 0x00); // 切回 DPTR0
    assert_eq!(mcu.read_sfr(DPH), 0x12);
    assert_eq!(mcu.read_sfr(DPL), 0x34);
    mcu.write_sfr(AUXR1, 0x01); // 再切回 DPTR1
    assert_eq!(mcu.read_sfr(DPH), 0xAB);
    assert_eq!(mcu.read_sfr(DPL), 0xCD);

    // STC89 反汇编器识别 AUXR 与 WDT_CONTR(0xE1)
    let mut rom = [0u8; 65536];
    rom[0] = 0xE5;
    rom[1] = AUXR;
    rom[2] = 0xE5;
    rom[3] = WDT_CONTR_STC89;
    assert_eq!(disasm_at_for_profile(&rom, 0, profile).operands, "A, AUXR");
    assert_eq!(
        disasm_at_for_profile(&rom, 2, profile).operands,
        "A, WDT_CONTR"
    );

    // Timer 2 TF2 溢出正常置位
    mcu.write_sfr(TH2, 0xFF);
    mcu.write_sfr(TL2, 0xFE);
    mcu.write_sfr(T2CON, T2CON_TR2);
    mcu.run_cycles(5);
    assert_ne!(mcu.read_sfr(T2CON) & T2CON_TF2, 0);
}

#[test]
fn stc12c5a60s2_timer_12t_compat_and_1t_mode_and_uart() {
    let profile = find_mcu_profile("stc12c5a60s2").unwrap();
    assert_eq!(profile.clock_mode, ClockMode::T1);

    // 1. 默认 AUXR.T0x12 = 0 -> Timer 0 按 12 周期计 1 tick
    let mut mcu = Mcu::with_profile(profile);
    mcu.write_sfr(TMOD, 0x01); // Mode 1
    mcu.write_sfr(TH0, 0x00);
    mcu.write_sfr(TL0, 0x00);
    mcu.write_sfr(TCON, TCON_TR0);

    // 推进 24 个 NOP (24 个 1T 周期) -> TL0 = 2
    mcu.run_cycles(24);
    assert_eq!(mcu.read_sfr(TL0), 2);

    // 2. 开启 AUXR.T0x12 (bit 7) -> 每 1 周期计 1 tick
    mcu.write_sfr(AUXR, 0x80);
    mcu.run_cycles(10);
    assert_eq!(mcu.read_sfr(TL0), 12);

    // 3. 标准 UART Mode 1 波特率（T1x12=0，TH1=0xFD -> 周期 3 * 32 * 10 * 12 = 11520 1T 周期）
    let mut uart_mcu = Mcu::with_profile(profile);
    uart_mcu.write_sfr(TMOD, 0x20); // T1 Mode 2
    uart_mcu.write_sfr(TH1, 0xFD);
    uart_mcu.write_sfr(TL1, 0xFD);
    uart_mcu.write_sfr(SCON, 0x50);
    uart_mcu.write_sfr(TCON, TCON_TR1);
    uart_mcu.write_sfr(SBUF, b'K');
    assert_eq!(uart_mcu.next_event_cycle, 11_520);

    uart_mcu.run_cycles(11_519);
    assert_eq!(uart_mcu.read_sfr(SCON) & SCON_TI, 0);

    uart_mcu.run_cycles(1);
    assert_ne!(uart_mcu.read_sfr(SCON) & SCON_TI, 0);
    assert!(uart_mcu
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::UartTx && e.value == b'K'));

    // 4. STC12 反汇编识别 WDT_CONTR(0xC1)
    let mut rom = [0u8; 65536];
    rom[0] = 0xE5;
    rom[1] = WDT_CONTR_STC12;
    assert_eq!(
        disasm_at_for_profile(&rom, 0, profile).operands,
        "A, WDT_CONTR"
    );
}

#[test]
fn simulator_select_mcu_preserves_firmware_and_resets() {
    // 0000: MOV A, #0x11; 0002: MOV P1, A; 0004: SJMP -2
    let hex = ":060000007411F59080FE72\n:00000001FF\n";
    let mut sim = Simulator::new();
    assert_eq!(sim.profile().id, "stc89c52rc");

    let loaded = sim.load_hex(hex).expect("HEX 解析成功");
    assert_eq!(loaded, 6);
    sim.run_frame(10);
    assert_ne!(sim.pc(), 0);
    assert!(sim.total_cycles() > 0);

    // 切换到 STC12C5A60S2：保留固件、复位 PC 与周期数，并重新运行
    let next = sim.select_mcu("stc12c5a60s2").expect("切换型号成功");
    assert_eq!(next.id, "stc12c5a60s2");
    assert_eq!(sim.pc(), 0);
    assert_eq!(sim.total_cycles(), 0);
    assert_eq!(sim.rom_bytes(), 6);
    sim.run_frame(10);
    assert_eq!(sim.pc(), 0x0004);

    // write_register_or_mem / read_memory 边界安全
    sim.write_register_or_mem(0, 0x7F, 0xAB);
    sim.write_register_or_mem(0, 0xFFFF, 0xCD);
    sim.write_register_or_mem(2, 0x0010, 0x5A);
    assert_eq!(sim.read_memory(0, 0, 2), vec![0x74, 0x11]);
    assert_eq!(sim.read_memory(1, 0x0010, 1), vec![0x5A]);
    assert_eq!(sim.read_memory(0, 0xFFF0, 32).len(), 16);
    assert!(sim.read_memory(9, 0, 8).is_empty());

    assert!(sim.select_mcu("non-existent-chip").is_err());
}
