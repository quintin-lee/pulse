use pulse51_core::memory::{
    IE, IP, IPH, P0, P1, P2, PCON, PCON_IDL, PCON_PD, TCON, TH0, TL0, TMOD, WDT_CONTR_STC12,
    WDT_CONTR_STC89,
};
use pulse51_core::Mcu;

#[test]
fn stc89_and_stc12_wdt_feed_and_timeout_reset() {
    // 1. STC89C52RC (12T): WDT_CONTR @ 0xE1, PS=0 -> period = 1 * 32768 * 2 = 65536 cycles
    let mut mcu = Mcu::from_model_id("stc89c52rc").unwrap();
    // 0000: NOP ... loop at 0003: SJMP -2
    mcu.rom[0x0000] = 0x75; // MOV P1, #0x55
    mcu.rom[0x0001] = P1;
    mcu.rom[0x0002] = 0x55;
    mcu.rom[0x0003] = 0x80; // SJMP -2
    mcu.rom[0x0004] = 0xFE;

    mcu.run_cycles(2);
    assert_eq!(mcu.ports[1].latch, 0x55);

    // 使能 WDT (EN_WDT=0x20, CLR_WDT=0x10, PS=0)
    mcu.write_sfr(WDT_CONTR_STC89, 0x30);
    assert!(mcu.wdt_enabled);
    assert_eq!(mcu.read_sfr(WDT_CONTR_STC89) & 0x30, 0x20); // CLR_WDT 自动清零
    assert_eq!(mcu.wdt_period_cycles(), 65536);

    // 尝试软件清除 EN_WDT=0 应被硬件锁存忽略
    mcu.write_sfr(WDT_CONTR_STC89, 0x00);
    assert!(mcu.wdt_enabled);
    assert_ne!(mcu.read_sfr(WDT_CONTR_STC89) & 0x20, 0);

    // 跑 50000 周期未超时，喂狗后计数器清零可再存活 50000 周期
    mcu.run_cycles(50_000);
    assert_eq!(mcu.pc, 0x0003);
    mcu.write_sfr(WDT_CONTR_STC89, 0x30);
    mcu.run_cycles(50_000);
    assert_eq!(mcu.pc, 0x0003);

    // 再跑 20000 周期 (> 65536) 触发看门狗复位：PC 归零，WDT_FLAG (0x80) 置位
    mcu.run_cycles(20_000);
    assert_eq!(mcu.ports[1].latch, 0x55); // 复位后从 0x0000 重新执行 MOV P1, #0x55
    assert!(!mcu.wdt_enabled);
    assert_ne!(mcu.read_sfr(WDT_CONTR_STC89) & 0x80, 0);

    // 2. STC12C5A60S2 (1T): WDT_CONTR @ 0xC1, PS=0 -> period = 12 * 32768 * 2 = 786432 cycles
    let mut stc12 = Mcu::from_model_id("stc12c5a60s2").unwrap();
    stc12.write_sfr(WDT_CONTR_STC12, 0x20);
    assert!(stc12.wdt_enabled);
    assert_eq!(stc12.wdt_period_cycles(), 786_432);

    // 3. AT89C51 无 WDT，写 0xE1 不会启用看门狗
    let mut at89 = Mcu::from_model_id("at89c51").unwrap();
    at89.write_sfr(WDT_CONTR_STC89, 0x20);
    assert!(!at89.wdt_enabled);
    assert_eq!(at89.wdt_sfr_addr(), None);
}

#[test]
fn stc89_four_level_interrupt_preemption_via_iph() {
    let mut mcu = Mcu::from_model_id("stc89c52rc").unwrap();
    // 0000: LJMP 0040
    mcu.rom[0x0000..0x0003].copy_from_slice(&[0x02, 0x00, 0x40]);

    // Timer 0 (prio 0) @ 000B: 触发 INT0 (prio 1)，最后写 P2=#0xAA, RETI
    mcu.rom[0x000B..0x0013].copy_from_slice(&[
        0xC2, 0xB2, // CLR P3.2 (拉低外部引脚直接置位 IE0，因 IT0=0 电平触发)
        0x75, P2, 0xAA, // MOV P2, #0xAA
        0x32, // RETI
        0x00, 0x00,
    ]);

    // INT0 (prio 1) @ 0003: 拉高 P3.2、触发 INT1 (prio 3)，然后读取 P0 输出到 P1（若被立即抢占则此时 P0 已被改为 0x33），最后 RETI
    mcu.rom[0x0003..0x000B].copy_from_slice(&[
        0xD2, 0xB2, // SETB P3.2
        0xC2, 0xB3, // CLR P3.3 (触发 INT1，优先级 3 > 1 应抢占 INT0)
        0x85, P0, P1,   // MOV P1, P0
        0x32, // RETI
    ]);

    // INT1 (prio 3) @ 0013: 拉高 P3.3、记录标志 P0=#0x33，RETI
    mcu.rom[0x0013..0x0019].copy_from_slice(&[
        0xD2, 0xB3, // SETB P3.3
        0x75, P0, 0x33, // MOV P0, #0x33
        0x32, // RETI
    ]);

    // Main @ 0040: SJMP -2
    mcu.rom[0x0040..0x0042].copy_from_slice(&[0x80, 0xFE]);

    // 配置优先级：T0=0 (IPH.1=0, IP.1=0), INT0=1 (IPH.0=0, IP.0=1), INT1=3 (IPH.2=1, IP.2=1)
    mcu.write_sfr(IP, 0x05);
    mcu.write_sfr(IPH, 0x04);
    // 使能 EA=1 | EX0(0x01) | ET0(0x02) | EX1(0x04) = 0x87
    mcu.write_sfr(IE, 0x87);
    // T0 Mode 1 即将溢出
    mcu.write_sfr(TMOD, 0x01);
    mcu.write_sfr(TH0, 0xFF);
    mcu.write_sfr(TL0, 0xFD);
    mcu.write_sfr(TCON, 0x10); // TR0=1

    mcu.run_cycles(60);

    // P1 == 0x33 证明 INT1 在 INT0 执行 MOV P1, P0 之前已完成抢占并写入 P0
    assert_eq!(mcu.ports[0].latch, 0x33);
    assert_eq!(mcu.ports[1].latch, 0x33);
    assert_eq!(mcu.ports[2].latch, 0xAA);
    assert_eq!(mcu.irq_active_mask, 0);
    assert_eq!(mcu.pc, 0x0040);

    // 对比：AT89C52 无 IPH（即使写入 0xB7 也不启用 4 级优先级，INT0 与 INT1 同级不能互相抢占）
    let mut at52 = Mcu::from_model_id("at89c52").unwrap();
    at52.rom[0x0000..0x0003].copy_from_slice(&[0x02, 0x00, 0x40]);
    at52.rom[0x0003..0x000B].copy_from_slice(&[0xD2, 0xB2, 0xC2, 0xB3, 0x85, P0, P1, 0x32]);
    at52.rom[0x0013..0x0019].copy_from_slice(&[0xD2, 0xB3, 0x75, P0, 0x33, 0x32]);
    at52.rom[0x0040..0x0042].copy_from_slice(&[0x80, 0xFE]);
    at52.write_sfr(IP, 0x05);
    at52.write_sfr(IPH, 0x04);
    at52.write_sfr(TCON, 0x01); // IT0=1 下降沿触发，避免外部强拉低重复进入 INT0
    at52.write_sfr(IE, 0x85);
    at52.set_port_external_in(3, 0xFB); // INT0 下降沿
    at52.set_port_external_in(3, 0xFF); // 释放外部引脚
    at52.run_cycles(40);
    assert_eq!(at52.ports[0].latch, 0x33);
    assert_eq!(at52.ports[1].latch, 0xFF); // 未发生抢占，MOV P1, P0 读到的是旧的 P0=0xFF
}

#[test]
fn pcon_idle_and_powerdown_wakeup() {
    // 1. PCON.IDL: CPU 停止取指，Timer 0 继续运行并在溢出时唤醒 CPU
    let mut mcu = Mcu::from_model_id("stc89c52rc").unwrap();
    // 0000: LJMP 0030
    mcu.rom[0x0000..0x0003].copy_from_slice(&[0x02, 0x00, 0x30]);
    // 000B (T0 ISR): MOV P1, #0xA5 ; RETI
    mcu.rom[0x000B..0x000F].copy_from_slice(&[0x75, P1, 0xA5, 0x32]);
    // 0030: MOV PCON, #0x01 (进入 IDL) ; MOV P2, #0x5A ; SJMP -2
    mcu.rom[0x0030..0x0038].copy_from_slice(&[0x75, PCON, PCON_IDL, 0x75, P2, 0x5A, 0x80, 0xFE]);

    mcu.write_sfr(TMOD, 0x01);
    mcu.write_sfr(TH0, 0xFF);
    mcu.write_sfr(TL0, 0xF0);
    mcu.write_sfr(IE, 0x82); // EA=1, ET0=1
    mcu.write_sfr(TCON, 0x10); // TR0=1

    // 跑 6 个周期进入 IDL 停在 0x0033（MOV P2 未执行）
    mcu.run_cycles(6);
    assert_ne!(mcu.read_sfr(PCON) & PCON_IDL, 0);
    assert_eq!(mcu.pc, 0x0033);
    assert_eq!(mcu.ports[2].latch, 0xFF);

    // 推进到 T0 溢出：硬件进入 0x000B 清除 IDL，RETI 后执行 MOV P2, #0x5A
    mcu.run_cycles(30);
    assert_eq!(mcu.read_sfr(PCON) & PCON_IDL, 0);
    assert_eq!(mcu.ports[1].latch, 0xA5);
    assert_eq!(mcu.ports[2].latch, 0x5A);

    // IDLE_WDT 门控：PCON.IDL 下仅当 WDT_CONTR.3 (IDLE_WDT) 置位时 WDT 才计数
    let mut idle_wdt = Mcu::from_model_id("stc89c52rc").unwrap();
    idle_wdt.write_sfr(WDT_CONTR_STC89, 0x20); // IDLE_WDT=0
    idle_wdt.write_sfr(PCON, PCON_IDL);
    assert!(!idle_wdt.wdt_is_ticking());
    idle_wdt.write_sfr(WDT_CONTR_STC89, 0x28); // IDLE_WDT=1
    assert!(idle_wdt.wdt_is_ticking());

    // 2. PCON.PD: 掉电模式下主时钟与 Timer 0 均停止，仅外部中断 INT0 可唤醒
    let mut pd = Mcu::from_model_id("stc89c52rc").unwrap();
    pd.rom[0x0000..0x0003].copy_from_slice(&[0x02, 0x00, 0x30]);
    pd.rom[0x0003..0x0007].copy_from_slice(&[0x75, P1, 0x7E, 0x32]); // INT0 ISR
    pd.rom[0x0030..0x0038].copy_from_slice(&[0x75, PCON, PCON_PD, 0x75, P2, 0x3C, 0x80, 0xFE]);

    pd.write_sfr(TMOD, 0x01);
    pd.write_sfr(TH0, 0xFF);
    pd.write_sfr(TL0, 0xFA);
    pd.write_sfr(IE, 0x83); // EA=1, EX0=1, ET0=1
    pd.write_sfr(TCON, 0x11); // TR0=1, IT0=1 下降沿触发

    pd.run_cycles(20);
    assert_ne!(pd.read_sfr(PCON) & PCON_PD, 0);
    assert_eq!(pd.read_sfr(TL0), 0xFC); // 刚跑完 LJMP(2)+MOV(2) 后即进入 PD，Timer0 停止计数不再溢出

    // 外部拉低 P3.2 (INT0) 下降沿唤醒掉电模式
    pd.set_port_external_in(3, 0xFB);
    pd.run_cycles(15);
    assert_eq!(pd.read_sfr(PCON) & PCON_PD, 0);
    assert_eq!(pd.ports[1].latch, 0x7E);
    assert_eq!(pd.ports[2].latch, 0x3C);
}
