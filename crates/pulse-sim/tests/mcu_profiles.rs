use std::collections::HashSet;

use pulse_sim::disasm::disasm_at_for_profile;
use pulse_sim::memory::{
    AUXR, AUXR1, DPH, DPL, IE, P1, SBUF, SCON, T2CON, TCON, TH0, TH1, TH2, TL0, TL1, TL2, TMOD,
    WDT_CONTR_STC12, WDT_CONTR_STC89,
};
use pulse_sim::timers::{T2CON_TF2, T2CON_TR2, TCON_TR0, TCON_TR1};
use pulse_sim::uart::SCON_TI;
use pulse_sim::{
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
    assert_eq!(find_mcu_profile("stc89c51").unwrap().id, "stc89c51rc");
    assert_eq!(find_mcu_profile("stc89c516rd+").unwrap().id, "stc89c516rdp");
    assert_eq!(find_mcu_profile("stc90c516").unwrap().id, "stc90c516rdp");
    assert_eq!(find_mcu_profile("stc12c2052").unwrap().id, "stc12c2052ad");
    assert_eq!(find_mcu_profile("stc15").unwrap().id, "stc15f2k60s2");
    assert_eq!(find_mcu_profile("stc8a").unwrap().id, "stc8a8k64d4");
    assert_eq!(find_mcu_profile("stc8g").unwrap().id, "stc8g1k08");
    assert_eq!(find_mcu_profile("stc8h").unwrap().id, "stc8h8k64u");
    assert_eq!(
        find_mcu_profile("stm32f407zet6").unwrap().id,
        "stm32f407zet6"
    );
    assert_eq!(find_mcu_profile("stm32f407").unwrap().id, "stm32f407zet6");
    assert_eq!(find_mcu_profile("stm32f4").unwrap().id, "stm32f407zet6");
    assert_eq!(
        find_mcu_profile("stm32f103zet6").unwrap().id,
        "stm32f103zet6"
    );
    assert_eq!(find_mcu_profile("stm32f103ze").unwrap().id, "stm32f103zet6");
    assert_eq!(
        find_mcu_profile("stm32f401ccu6").unwrap().id,
        "stm32f401ccu6"
    );
    assert_eq!(find_mcu_profile("stm32f401").unwrap().id, "stm32f401ccu6");
    assert_eq!(
        find_mcu_profile("blackpill-f401").unwrap().id,
        "stm32f401ccu6"
    );
    assert_eq!(
        find_mcu_profile("stm32f411ceu6").unwrap().id,
        "stm32f411ceu6"
    );
    assert_eq!(find_mcu_profile("stm32f411").unwrap().id, "stm32f411ceu6");
    assert_eq!(find_mcu_profile("blackpill").unwrap().id, "stm32f411ceu6");
    assert_eq!(find_mcu_profile("stm32c031").unwrap().id, "stm32c031c6t6");
    assert_eq!(find_mcu_profile("stm32c0").unwrap().id, "stm32c031c6t6");
    assert_eq!(find_mcu_profile("stm32g071").unwrap().id, "stm32g071rbt6");
    assert_eq!(
        find_mcu_profile("nucleo-g071rb").unwrap().id,
        "stm32g071rbt6"
    );
    assert_eq!(find_mcu_profile("stm32l476").unwrap().id, "stm32l476rgt6");
    assert_eq!(
        find_mcu_profile("nucleo-l476rg").unwrap().id,
        "stm32l476rgt6"
    );
    assert_eq!(find_mcu_profile("stm32h743").unwrap().id, "stm32h743vit6");
    assert_eq!(find_mcu_profile("stm32h7").unwrap().id, "stm32h743vit6");
    assert_eq!(find_mcu_profile("stm32wb55").unwrap().id, "stm32wb55rgv6");
    assert_eq!(
        find_mcu_profile("p-nucleo-wb55").unwrap().id,
        "stm32wb55rgv6"
    );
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
        .any(|e| e.kind == EventKind::UartTx && e.value == b'K' as u32));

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

#[test]
fn sim_session_trait_v2_raw_bin_and_pin_input() {
    use pulse_sim::wire_v2::decode_wire_v2;
    use pulse_sim::{FirmwareImage, PinLevel, SimSession};

    let mut session: Box<dyn SimSession + Send> = Box::new(Simulator::new());
    // 0000: MOV A, #0x42 (74 42); 0002: SJMP -2 (80 FE)
    let bin = [0x74u8, 0x42, 0x80, 0xFE];
    let loaded = session
        .load_firmware(FirmwareImage::RawBin {
            data: &bin,
            base_addr: 0,
        })
        .expect("RawBin 加载应成功");
    assert_eq!(loaded, 4);

    session.set_pin_input(8, PinLevel::Low); // P1.0 = 0
    session.run_frame(8);
    assert_eq!(session.pc(), 0x0002);

    let v2 = session.take_frame();
    let dec = decode_wire_v2(&v2).expect("Wire v2 解码应成功");
    assert_eq!(dec.header.pc, 0x0002);
    assert_eq!(dec.header.arch_id, 1);
    assert_eq!(dec.tlvs.len(), 2);
}

#[test]
fn simulator_stm32f030_cross_arch_switch_and_wire_v2() {
    use pulse_sim::wire_v2::{decode_wire_v2, TlvType};
    use pulse_sim::{EventKind, FirmwareImage, McuArch};

    let mut sim = Simulator::new();
    let hex_8051 = ":0300000080FE007F\n:00000001FF\n";
    sim.load_hex(hex_8051).unwrap();
    assert_eq!(sim.profile().arch, McuArch::Mcs51);

    // 跨架构切换到 STM32F030 不应因旧 8051 固件报错
    let stm = sim
        .select_mcu("stm32f030")
        .expect("切换到 STM32F030 应成功");
    assert_eq!(stm.arch, McuArch::ArmCortexM);
    assert_eq!(sim.rom_bytes(), 0);

    // 构造极简 STM32F030 固件: 配置 PC13 输出高电平并写 USART1 TDR = 'S'
    let mut bin = vec![0xFFu8; 0x200];
    bin[0..4].copy_from_slice(&0x2000_2000u32.to_le_bytes());
    bin[4..8].copy_from_slice(&0x0800_0101u32.to_le_bytes());
    let mut code = Vec::new();
    let push16 = |b: &mut Vec<u8>, ins: u16| b.extend_from_slice(&ins.to_le_bytes());
    let ldr_pool = |code: &mut Vec<u8>, rt: u16, pool_off: usize| {
        let pc_aligned = (0x100 + code.len() + 4) & !3;
        let diff = pool_off - pc_aligned;
        push16(code, 0x4800 | (rt << 8) | ((diff / 4) as u16));
    };
    ldr_pool(&mut code, 0, 0x140); // GPIOC
    ldr_pool(&mut code, 1, 0x144); // 1<<26
    push16(&mut code, 0x6001); // STR R1, [R0, #0] (MODER)
    ldr_pool(&mut code, 1, 0x148); // 1<<13
    push16(&mut code, 0x6181); // STR R1, [R0, #0x18] (BSRR)
    ldr_pool(&mut code, 0, 0x14C); // USART1
    push16(&mut code, 0x2153); // MOVS R1, #'S'
    push16(&mut code, 0x6281); // STR R1, [R0, #0x28] (TDR)
    push16(&mut code, 0xE7FE); // B .
    bin[0x100..0x100 + code.len()].copy_from_slice(&code);
    bin[0x140..0x144].copy_from_slice(&0x4800_0800u32.to_le_bytes());
    bin[0x144..0x148].copy_from_slice(&(1u32 << 26).to_le_bytes());
    bin[0x148..0x14C].copy_from_slice(&(1u32 << 13).to_le_bytes());
    bin[0x14C..0x150].copy_from_slice(&0x4001_3800u32.to_le_bytes());

    sim.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    sim.run_frame(30);

    let frame = sim.take_frame();
    let dec = decode_wire_v2(&frame).expect("STM32 take_frame 应输出 Wire v2");
    assert_eq!(dec.header.arch_id, McuArch::ArmCortexM.arch_id());
    assert_eq!(dec.tlvs[0].raw_type, TlvType::CoreRegsArmCm as u8);
    assert_eq!(dec.tlvs[1].raw_type, TlvType::GpioSnapshot as u8);
    assert!(dec
        .events
        .iter()
        .any(|e| e.kind == EventKind::PinChange && e.pin_or_sub == 45 && e.value == 1));
    assert!(dec
        .events
        .iter()
        .any(|e| e.kind == EventKind::UartTx && e.value == b'S' as u32));

    // 切回 STC89C52RC 无异常
    let mcs = sim
        .select_mcu("stc89c52rc")
        .expect("切回 STC89C52RC 应成功");
    assert_eq!(mcs.arch, McuArch::Mcs51);
}

#[test]
fn extended_stc_profiles_expose_accurate_memory_and_wdt_sfr() {
    let cases = [
        (
            "stc89c51rc",
            4 * 1024,
            256,
            ClockMode::T12,
            Some(WDT_CONTR_STC89),
        ),
        (
            "stc89c516rdp",
            64 * 1024,
            1024,
            ClockMode::T12,
            Some(WDT_CONTR_STC89),
        ),
        (
            "stc90c516rdp",
            64 * 1024,
            1024,
            ClockMode::T12,
            Some(WDT_CONTR_STC89),
        ),
        (
            "stc12c2052ad",
            2 * 1024,
            0,
            ClockMode::T1,
            Some(WDT_CONTR_STC12),
        ),
        (
            "stc15f2k60s2",
            60 * 1024,
            1792,
            ClockMode::T1,
            Some(WDT_CONTR_STC12),
        ),
        (
            "stc8a8k64d4",
            64 * 1024,
            8192,
            ClockMode::T1,
            Some(WDT_CONTR_STC12),
        ),
        (
            "stc8g1k08",
            8 * 1024,
            1024,
            ClockMode::T1,
            Some(WDT_CONTR_STC12),
        ),
        (
            "stc8h8k64u",
            64 * 1024,
            8192,
            ClockMode::T1,
            Some(WDT_CONTR_STC12),
        ),
    ];
    for (id, rom, xram, mode, wdt_addr) in cases {
        let prof = find_mcu_profile(id).expect(id);
        assert_eq!(prof.vendor, "STC", "{id}");
        assert_eq!(prof.rom_size, rom, "{id}");
        assert_eq!(prof.xram_size, xram, "{id}");
        assert_eq!(prof.clock_mode, mode, "{id}");
        let mcu = Mcu::with_profile(prof);
        assert_eq!(mcu.wdt_sfr_addr(), wdt_addr, "{id}");
    }
    let mut stc12_2052 = Mcu::with_profile(find_mcu_profile("stc12c2052ad").unwrap());
    assert_eq!(stc12_2052.read_sfr(T2CON), 0xFF);
}
