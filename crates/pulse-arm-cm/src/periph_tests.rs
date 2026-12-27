use pulse_core::arch::{ArchFeatures, ArmCmFeatures};
use pulse_core::events::EventKind;

use crate::profiles::{PROFILE_STM32F030, PROFILE_STM32F103C8T6, PROFILE_STM32F407ZET6};
use crate::ArmCmMcu;

fn stm32f0() -> ArmCmMcu {
    ArmCmMcu::with_profile(&PROFILE_STM32F030)
}

fn stm32f1() -> ArmCmMcu {
    ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6)
}

fn stm32f4() -> ArmCmMcu {
    ArmCmMcu::with_profile(&PROFILE_STM32F407ZET6)
}

#[test]
fn pwr_bkp_flash_fsmc_behaviors() {
    // F4 PWR VOSRDY + CWUF/CSBF + BRE/BRR
    let mut f4 = stm32f4();
    assert_eq!(f4.bus_read32(0x4000_7004) & (1 << 14), 1 << 14);
    f4.periph.pwr.set_wakeup_flag();
    f4.periph.pwr.set_standby_flag();
    assert_eq!(f4.bus_read32(0x4000_7004) & 0x03, 0x03);
    f4.bus_write32(0x4000_7000, (1 << 2) | (1 << 3) | (1 << 8) | (1 << 14));
    assert_eq!(f4.bus_read32(0x4000_7004) & 0x03, 0);
    assert!(f4.periph.pwr.dbp_enabled());
    f4.bus_write32(0x4000_7004, 1 << 9); // BRE
    assert_ne!(f4.bus_read32(0x4000_7004) & (1 << 3), 0); // BRR

    // F4 FLASH unlock + STRT -> EOP + OPTKEYR
    assert!(f4.periph.flash.is_locked());
    f4.bus_write32(0x4002_3C10, 1 << 16); // ignored while locked
    assert_eq!(f4.bus_read32(0x4002_3C0C) & 1, 0);
    f4.bus_write32(0x4002_3C04, 0x4567_0123);
    f4.bus_write32(0x4002_3C04, 0xCDEF_89AB);
    assert!(!f4.periph.flash.is_locked());
    f4.bus_write32(0x4002_3C10, 1 << 16); // STRT
    assert_eq!(f4.bus_read32(0x4002_3C0C) & 1, 1); // EOP
    assert_eq!(f4.bus_read32(0x4002_3C10) & (1 << 16), 0); // auto-cleared
    f4.bus_write32(0x4002_3C0C, 1); // W1C
    assert_eq!(f4.bus_read32(0x4002_3C0C) & 1, 0);

    // F4 FSMC BCR/BTR/BWTR
    assert_eq!(f4.bus_read32(0xA000_0000), 0x0000_30DB);
    f4.bus_write32(0xA000_0004, 0x0010_0402);
    f4.bus_write32(0xA000_0104, 0x0020_0503);
    assert_eq!(f4.bus_read32(0xA000_0004), 0x0010_0402);
    assert_eq!(f4.bus_read32(0xA000_0104), 0x0020_0503);

    // F1 BKP persistence across reset
    let mut f1 = stm32f1();
    f1.bus_write32(0x4000_6C04, 0xBEEF); // DR1
    f1.bus_write32(0x4000_6C40, 0xCAFE); // DR11
    f1.reset();
    assert_eq!(f1.bus_read32(0x4000_6C04), 0xBEEF);
    assert_eq!(f1.bus_read32(0x4000_6C40), 0xCAFE);

    // F1 FLASH unlock + STRT
    assert!(f1.periph.flash.is_locked());
    f1.bus_write32(0x4002_2004, 0x4567_0123);
    f1.bus_write32(0x4002_2004, 0xCDEF_89AB);
    assert!(!f1.periph.flash.is_locked());
    f1.bus_write32(0x4002_2010, 1 << 6); // STRT
    assert_ne!(f1.bus_read32(0x4002_200C) & (1 << 5), 0); // EOP
}

#[test]
fn crc32_and_f4_rng_work() {
    let mut f1 = stm32f1();
    // Standard STM32 MPEG-2 CRC-32 for single word 0x12345678
    f1.bus_write32(0x4002_3000, 0x1234_5678);
    assert_eq!(f1.bus_read32(0x4002_3000), 0xDF8A_8A2B);
    f1.bus_write32(0x4002_3004, 0xAB);
    assert_eq!(f1.bus_read32(0x4002_3004), 0xAB);
    f1.bus_write32(0x4002_3008, 1); // RESET
    assert_eq!(f1.bus_read32(0x4002_3000), 0xFFFF_FFFF);

    // F0 CRC REV_IN / REV_OUT and custom INIT
    let mut f0 = stm32f0();
    f0.bus_write32(0x4002_3010, 0x1122_3344);
    f0.bus_write32(0x4002_3008, 1 | (1 << 5) | (1 << 7));
    assert_eq!(f0.periph.crc.dr, 0x1122_3344);
    f0.bus_write32(0x4002_3000, 0x0102_0304);
    assert_ne!(f0.bus_read32(0x4002_3000), 0x1122_3344);

    // F4 RNG
    let mut f4 = stm32f4();
    assert_eq!(f4.bus_read32(0x5006_0804) & 1, 0);
    f4.bus_write32(0x5006_0800, (1 << 2) | (1 << 3)); // RNGEN | IE
    assert_eq!(f4.bus_read32(0x5006_0804) & 1, 1); // DRDY
    assert!(f4.periph.nvic.is_pending(80));
    let v1 = f4.bus_read32(0x5006_0808);
    let v2 = f4.bus_read32(0x5006_0808);
    assert_ne!(v1, v2);
    assert_eq!(f4.peek8(0x5006_0808), v2 as u8);
}

#[test]
fn dac_adc_loopback_and_multichannel_scan() {
    let mut f4 = stm32f4();
    // Direct DAC1 update (EN1=1, TEN1=0) -> PA4 (ADC ch4)
    f4.bus_write32(0x4000_7400, 1);
    f4.bus_write32(0x4000_7408, 2048); // DHR12R1
    assert_eq!(f4.bus_read32(0x4000_742C), 2048); // DOR1

    // Dual register DHR12RD with software trigger on ch2
    f4.bus_write32(0x4000_7400, 1 | (1 << 16) | (1 << 18) | (7 << 19));
    f4.bus_write32(0x4000_7420, 1024 | (3072 << 16));
    assert_eq!(f4.bus_read32(0x4000_742C), 1024);
    assert_eq!(f4.bus_read32(0x4000_7430), 0); // waiting for SWTRIG2
    f4.bus_write32(0x4000_7404, 1 << 1); // SWTRIG2
    assert_eq!(f4.bus_read32(0x4000_7430), 3072);

    // 8-bit and 12-bit left aligned writes on ch1
    f4.bus_write32(0x4000_740C, 0x0ABC << 4);
    assert_eq!(f4.bus_read32(0x4000_742C), 0x0ABC);
    f4.bus_write32(0x4000_7410, 0x7F);
    assert_eq!(f4.bus_read32(0x4000_742C), 0x7F);

    // Restore DAC1 = 2048 (~1650mV) and sample via ADC1 ch4
    f4.bus_write32(0x4000_7408, 2048);
    f4.bus_write32(0x4001_2034, 4); // SQ1 = ch4
    f4.bus_write32(0x4001_2008, 1 | (1 << 30)); // ADON | SWSTART
    let sampled_pa4 = f4.bus_read32(0x4001_204C);
    assert!((2040..=2055).contains(&sampled_pa4), "got {sampled_pa4}");

    // Internal VREFINT channel 17 (~1200mV -> ~1489) on ADC2
    f4.bus_write32(0x4001_2134, 17);
    f4.bus_write32(0x4001_2108, 1 | (1 << 30));
    let vref = f4.bus_read32(0x4001_214C);
    assert!((1480..=1500).contains(&vref), "got {vref}");

    // Multi-channel SCAN on ADC3: L=1 (2 channels), SQ1=ch4, SQ2=ch17
    f4.bus_write32(0x4001_222C, 1 << 20);
    f4.bus_write32(0x4001_2234, 4 | (17 << 5));
    f4.bus_write32(0x4001_2204, 1 << 8); // SCAN
    f4.bus_write32(0x4001_2208, 1 | (1 << 30));
    let s1 = f4.bus_read32(0x4001_224C);
    let s2 = f4.bus_read32(0x4001_224C);
    assert!((2040..=2055).contains(&s1));
    assert!((1480..=1500).contains(&s2));

    // ADC common control register
    f4.bus_write32(0x4001_2304, 0x0080_0000); // TSVREFE
    assert_eq!(f4.bus_read32(0x4001_2304), 0x0080_0000);
}

#[test]
fn wwdg_window_refresh_early_reset_and_ewi() {
    // 1. Valid refresh inside window prevents reset
    let mut mcu = stm32f1();
    mcu.bus_write32(0x4000_2C04, 0x60 | (1 << 9)); // W=0x60, EWI=1, WDGTB=0 (div 4096)
    mcu.bus_write32(0x4000_2C00, 0x80 | 0x70); // enable with T=0x70
    mcu.total_cycles = 4096 * 20; // T becomes 0x5C (<= 0x60)
    mcu.bus_write32(0x4000_2C00, 0x80 | 0x70); // valid refresh
    assert_eq!(mcu.total_cycles, 4096 * 20); // did NOT reset
    assert_eq!(mcu.periph.wwdg.cr & 0x7F, 0x70);

    // 2. Early refresh (T > W) causes immediate reset
    mcu.bus_write32(0x4000_2C00, 0x80 | 0x70);
    assert_eq!(mcu.total_cycles, 0);

    // 3. Countdown to 0x40 sets EWIF + IRQ 0, then dropping below 0x40 resets
    mcu.bus_write32(0x4000_2C04, 0x60 | (1 << 9));
    mcu.bus_write32(0x4000_2C00, 0x80 | 0x42);
    mcu.total_cycles = 4096 * 2;
    mcu.periph.sync_all(mcu.total_cycles);
    assert_eq!(mcu.bus_read32(0x4000_2C08) & 1, 1);
    assert!(mcu.periph.nvic.is_pending(0));
    mcu.total_cycles = 4096 * 3;
    mcu.periph.sync_all(mcu.total_cycles);
    assert!(mcu.periph.wwdg.take_reset_requested());
}

#[test]
fn bxcan_loopback_filter_and_f4_cross_delivery() {
    let mut f4 = stm32f4();
    // Enable CAN1 TX/RX0 IRQs and configure loopback + 32-bit mask filter for STID 0x123
    f4.bus_write32(0x4000_6400, 1); // INRQ=1
    assert_eq!(f4.bus_read32(0x4000_6404) & 1, 1); // INAK=1
    f4.bus_write32(0x4000_641C, 1 << 30); // LBKM
    f4.bus_write32(0x4000_6414, 1 | (1 << 1)); // TMEIE | FMPIE0
    f4.bus_write32(0x4000_6600, 1); // FINIT
    f4.bus_write32(0x4000_660C, 1); // FS1R bank 0 = 32-bit
    f4.bus_write32(0x4000_6640, 0x123 << 21); // FR1
    f4.bus_write32(0x4000_6644, 0x7FF << 21); // FR2 mask
    f4.bus_write32(0x4000_661C, 1); // FA1R bank 0 active
    f4.bus_write32(0x4000_6600, 0);
    f4.bus_write32(0x4000_6400, 0); // Normal mode

    // Configure CAN2 filter bank 0 -> FIFO1 accepting STID 0x123
    f4.bus_write32(0x4000_6814, 1 << 4); // FMPIE1
    f4.bus_write32(0x4000_6A0C, 1); // FS1R bank 0
    f4.bus_write32(0x4000_6A14, 1); // FFA1R bank 0 -> FIFO1
    f4.bus_write32(0x4000_6A40, 0x123 << 21);
    f4.bus_write32(0x4000_6A44, 0x7FF << 21);
    f4.bus_write32(0x4000_6A1C, 1);

    // Transmit frame on CAN1 mailbox 0
    f4.bus_write32(0x4000_6584, 4); // DLC = 4
    f4.bus_write32(0x4000_6588, 0x4433_2211);
    f4.bus_write32(0x4000_658C, 0);
    f4.bus_write32(0x4000_6580, (0x123 << 21) | 1); // TXRQ

    assert_ne!(f4.bus_read32(0x4000_6408) & 0x03, 0); // RQCP0 | TXOK0
    assert!(f4.periph.nvic.is_pending(19)); // CAN1 TX
    assert!(f4.periph.nvic.is_pending(20)); // CAN1 RX0
    assert!(f4.periph.nvic.is_pending(65)); // CAN2 RX1
    assert_eq!(f4.bus_read32(0x4000_640C) & 3, 1); // CAN1 FIFO0 count = 1
    assert_eq!(f4.bus_read32(0x4000_65B8), 0x4433_2211);
    f4.bus_write32(0x4000_640C, 1 << 5); // RFOM0 pop
    assert_eq!(f4.bus_read32(0x4000_640C) & 3, 0);

    // CAN2 FIFO1 received cross-delivered frame
    assert_eq!(f4.bus_read32(0x4000_6810) & 3, 1);
    assert_eq!(f4.bus_read32(0x4000_69C8), 0x4433_2211);
    f4.bus_write32(0x4000_6810, 1 << 5);
    assert_eq!(f4.bus_read32(0x4000_6810) & 3, 0);
}

#[test]
fn expanded_timers_comm_and_rtc_irqs() {
    // F4 TIM1 advanced MOE gating + down-counting + CC1IF
    let mut f4 = stm32f4();
    f4.bus_write32(0x4001_002C, 100); // ARR
    f4.bus_write32(0x4001_0020, 1); // CC1E
    f4.bus_write32(0x4001_0034, 25); // CCR1 = 25 (MOE=0 -> no PWM event)
    assert!(f4
        .events
        .as_slice()
        .iter()
        .all(|e| e.kind != EventKind::PwmDuty));
    f4.bus_write32(0x4001_0044, 1 << 15); // BDTR.MOE = 1 -> emits PWM event
    assert!(f4
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::PwmDuty && e.channel == 1 && e.value == 250));
    f4.bus_write32(0x4001_000C, 1 << 1); // CC1IE
    f4.bus_write32(0x4001_0024, 30); // CNT
    f4.bus_write32(0x4001_0000, 1 | (1 << 4)); // CEN | DIR (down)
    f4.total_cycles = 10;
    f4.periph.sync_all(f4.total_cycles);
    assert_ne!(f4.bus_read32(0x4001_0010) & (1 << 1), 0); // CC1IF
    assert!(f4.periph.nvic.is_pending(25)); // TIM1 IRQ

    // F4 TIM5 32-bit, TIM6/7/8, USART6, UART4/5, I2C2/3, SPI3
    f4.bus_write32(0x4000_0C2C, 0x1234_5678);
    assert_eq!(f4.bus_read32(0x4000_0C2C), 0x1234_5678);
    f4.bus_write32(0x4000_102C, 500);
    assert_eq!(f4.bus_read32(0x4000_102C), 500);
    f4.bus_write32(0x4000_142C, 600);
    assert_eq!(f4.bus_read32(0x4000_142C), 600);
    f4.bus_write32(0x4001_042C, 700);
    assert_eq!(f4.bus_read32(0x4001_042C), 700);

    // F4 USART6 TX
    f4.events.clear();
    f4.bus_write32(0x4001_1404, b'Z' as u32);
    assert!(f4
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::UartTx && e.channel == 5 && e.value == b'Z' as u32));

    // F4 I2C2 OAR/CCR/TRISE + EV IRQ + I2C3 channel tag
    f4.bus_write32(0x4000_5808, 0x4020);
    f4.bus_write32(0x4000_581C, 0x00A0);
    f4.bus_write32(0x4000_5820, 0x002B);
    assert_eq!(f4.bus_read32(0x4000_5808), 0x4020);
    assert_eq!(f4.bus_read32(0x4000_581C), 0x00A0);
    assert_eq!(f4.bus_read32(0x4000_5820), 0x002B);
    f4.bus_write32(0x4000_5804, 1 << 9); // ITEVTEN
    f4.bus_write32(0x4000_5800, 1 | (1 << 8)); // PE | START
    assert!(f4.periph.nvic.is_pending(33)); // I2C2_EV

    // F4 SPI3 TXEIE & CRCPR/I2SCFGR
    f4.bus_write32(0x4000_3C10, 0x1021);
    f4.bus_write32(0x4000_3C1C, 0x0200);
    assert_eq!(f4.bus_read32(0x4000_3C10), 0x1021);
    assert_eq!(f4.bus_read32(0x4000_3C1C), 0x0200);
    f4.bus_write32(0x4000_3C04, 1 << 7); // TXEIE
    f4.bus_write32(0x4000_3C0C, 0x55);
    assert!(f4.periph.nvic.is_pending(51));

    // F4 RTC BKP0R persistence + WPR unlock + Alarm A IRQ
    f4.bus_write32(0x4000_2824, 0xCA);
    f4.bus_write32(0x4000_2824, 0x53);
    assert!(f4.periph.rtc.f4_wpr_unlocked);
    f4.bus_write32(0x4000_2850, 0xDEAD_BEEF);
    f4.reset();
    assert_eq!(f4.bus_read32(0x4000_2850), 0xDEAD_BEEF);
    f4.bus_write32(0x4000_2800, 0x0000_0000); // 00:00:00
    f4.bus_write32(0x4000_281C, (1 << 31) | 0x0000_0001); // Alarm at xx:xx:01
    f4.bus_write32(0x4000_2808, (1 << 8) | (1 << 12)); // ALRAE | ALRAIE
    f4.total_cycles = f4.clock_hz as u64;
    f4.periph.sync_all(f4.total_cycles);
    assert_ne!(f4.bus_read32(0x4000_280C) & (1 << 8), 0); // ALRAF
    assert!(f4.periph.nvic.is_pending(41));

    // F1 RTC second & alarm IRQs
    let mut f1 = stm32f1();
    f1.bus_write32(0x4000_2820, 0); // ALRH = 0
    f1.bus_write32(0x4000_2824, 1); // ALRL = 1
    f1.bus_write32(0x4000_2800, 0x03); // SECIE | ALRIE
    f1.total_cycles = f1.clock_hz as u64;
    f1.periph.sync_all(f1.total_cycles);
    assert_eq!(f1.bus_read32(0x4000_2804) & 0x03, 0x03); // SECF | ALRF
    assert!(f1.periph.nvic.is_pending(3));

    // F0 TIM14/15/16/17 accessible
    let mut f0 = stm32f0();
    for base in [0x4000_2000, 0x4001_4000, 0x4001_4400, 0x4001_4800] {
        f0.bus_write32(base + 0x2C, 1234);
        assert_eq!(f0.bus_read32(base + 0x2C), 1234);
    }
}

#[test]
fn dbgmcu_and_factory_sys_rom_across_families() {
    // F0 DBGMCU @ 0x4001_5800 + UID @ 0x1FFF_F7AC + Flash KB @ 0x1FFF_F7CC
    let mut f0 = stm32f0();
    assert_eq!(f0.bus_read32(0x4001_5800), 0x1000_0440);
    f0.bus_write32(0x4001_5804, 0x0000_0007);
    assert_eq!(f0.bus_read32(0x4001_5804), 0x0000_0007);
    assert_eq!(f0.bus_read32(0x1FFF_F7AC), 0x5055_4C53);
    assert_eq!(f0.bus_read32(0x1FFF_F7B4), 0x0000_00F0);
    assert_eq!(f0.bus_read16(0x1FFF_F7CC), 64);

    // F1 DBGMCU @ 0xE004_2000 + Flash KB @ 0x1FFF_F7E0 + UID @ 0x1FFF_F7E8
    let mut f1 = stm32f1();
    assert_eq!(f1.bus_read32(0xE004_2000), 0x1003_6410);
    f1.bus_write32(0xE004_2004, 0x0000_0100);
    assert_eq!(f1.bus_read32(0xE004_2004), 0x0000_0100);
    assert_eq!(f1.bus_read16(0x1FFF_F7E0), 64);
    assert_eq!(f1.bus_read32(0x1FFF_F7E8), 0x5055_4C53);
    assert_eq!(f1.bus_read32(0x1FFF_F7F0), 0x0000_00F1);

    // F4 DBGMCU @ 0xE004_2000 + UID @ 0x1FFF_7A10 + Flash KB @ 0x1FFF_7A22 + cal values
    let mut f4 = stm32f4();
    assert_eq!(f4.bus_read32(0xE004_2000), 0x1007_6413);
    f4.bus_write32(0xE004_2008, 0x0000_1800);
    assert_eq!(f4.bus_read32(0xE004_2008), 0x0000_1800);
    assert_eq!(f4.bus_read32(0x1FFF_7A10), 0x5055_4C53);
    assert_eq!(f4.bus_read32(0x1FFF_7A18), 0x0000_00F4);
    assert_eq!(f4.bus_read16(0x1FFF_7A22), 512);
    assert_eq!(f4.bus_read16(0x1FFF_7A2A), 1500);
    assert_eq!(f4.bus_read16(0x1FFF_7A2C), 943);
    assert_eq!(f4.bus_read16(0x1FFF_7A2E), 1220);
    assert_eq!(f4.peek8(0x1FFF_7A10), 0x53);
}

#[test]
fn f4_tim12_13_14_and_timer_capture_and_encoder() {
    let mut f4 = stm32f4();
    // F4 TIM12/13/14 @ 0x4000_1800 / 1C00 / 2000 with IRQs 43/44/45
    for (base, irq) in [(0x4000_1800u32, 43u8), (0x4000_1C00, 44), (0x4000_2000, 45)] {
        f4.bus_write32(base + 0x2C, 5); // ARR = 5
        f4.bus_write32(base + 0x0C, 1); // UIE
        f4.bus_write32(base, 1); // CEN
        f4.total_cycles += 10;
        f4.periph.sync_all(f4.total_cycles);
        assert_ne!(f4.bus_read32(base + 0x10) & 1, 0);
        assert!(f4.periph.nvic.is_pending(irq));
    }

    // Input capture on TIM3 (0x4000_0400, IRQ 29)
    let tim3 = 0x4000_0400u32;
    f4.bus_write32(tim3 + 0x2C, 1000); // ARR
    f4.bus_write32(tim3 + 0x18, 0x0001); // CCMR1 CC1S = TI1 (input)
    f4.bus_write32(tim3 + 0x20, 0x0001); // CCER CC1E = 1
    f4.bus_write32(tim3 + 0x0C, 1 << 1); // DIER CC1IE = 1
    f4.bus_write32(tim3 + 0x24, 321); // CNT = 321
    f4.periph.tim[1].trigger_capture(0, f4.total_cycles, &mut f4.periph.nvic);
    assert_eq!(f4.bus_read32(tim3 + 0x34), 321);
    assert_ne!(f4.bus_read32(tim3 + 0x10) & (1 << 1), 0); // CC1IF
    assert!(f4.periph.nvic.is_pending(29));
    // Overcapture sets CC1OF (bit 9)
    f4.bus_write32(tim3 + 0x24, 456);
    f4.periph.tim[1].trigger_capture(0, f4.total_cycles, &mut f4.periph.nvic);
    assert_eq!(f4.bus_read32(tim3 + 0x34), 456);
    assert_ne!(f4.bus_read32(tim3 + 0x10) & (1 << 9), 0); // CC1OF
                                                          // EGR.CC1G software capture latches current CNT
    f4.bus_write32(tim3 + 0x24, 789);
    f4.bus_write32(tim3 + 0x14, 1 << 1);
    assert_eq!(f4.bus_read32(tim3 + 0x34), 789);

    // Quadrature encoder mode on TIM4 (0x4000_0800, IRQ 30)
    let tim4 = 0x4000_0800u32;
    f4.bus_write32(tim4 + 0x2C, 99); // ARR = 99 (period 100)
    f4.bus_write32(tim4 + 0x08, 3); // SMCR SMS = 3 (encoder mode 3)
    f4.bus_write32(tim4 + 0x0C, 1); // UIE
    f4.bus_write32(tim4, 1); // CEN
                             // Internal clock must NOT advance CNT in encoder mode
    f4.total_cycles += 500;
    f4.periph.sync_all(f4.total_cycles);
    assert_eq!(f4.bus_read32(tim4 + 0x24), 0);
    // Forward +5
    f4.periph.tim[2].encoder_step(5, &mut f4.periph.nvic);
    assert_eq!(f4.bus_read32(tim4 + 0x24), 5);
    assert_eq!(f4.bus_read32(tim4) & (1 << 4), 0); // DIR = up
                                                   // Backward -10 wraps to 95, sets DIR=down and UIF + IRQ 30
    f4.periph.tim[2].encoder_step(-10, &mut f4.periph.nvic);
    assert_eq!(f4.bus_read32(tim4 + 0x24), 95);
    assert_ne!(f4.bus_read32(tim4) & (1 << 4), 0);
    assert_ne!(f4.bus_read32(tim4 + 0x10) & 1, 0);
    assert!(f4.periph.nvic.is_pending(30));
}

#[test]
fn sdio_virtual_sdhc_init_write_read_and_irq() {
    let run_sdio_flow = |mcu: &mut ArmCmMcu, base: u32| {
        let send_cmd = |m: &mut ArmCmMcu, idx: u32, arg: u32, wait: u32| {
            m.bus_write32(base + 0x38, 0xFFFF_FFFF); // ICR clear
            m.bus_write32(base + 0x08, arg);
            m.bus_write32(base + 0x0C, (idx & 0x3F) | (wait << 6) | (1 << 10));
        };
        mcu.bus_write32(base, 0x03); // Power ON
        mcu.bus_write32(base + 0x3C, 1 << 8); // MASK DATAENDIE

        // SD v2.0 SDHC initialization sequence
        send_cmd(mcu, 0, 0, 0);
        assert_ne!(mcu.bus_read32(base + 0x34) & (1 << 7), 0); // CMDSENT
        send_cmd(mcu, 8, 0x1AA, 1);
        assert_eq!(mcu.bus_read32(base + 0x14), 0x1AA);
        send_cmd(mcu, 55, 0, 1);
        send_cmd(mcu, 41, 0x40FF_8000, 1);
        assert_eq!(mcu.bus_read32(base + 0x14), 0xC0FF_8000);
        send_cmd(mcu, 2, 0, 3);
        assert_eq!(mcu.bus_read32(base + 0x14), 0x0050_4C55);
        send_cmd(mcu, 3, 0, 1);
        assert_eq!(mcu.bus_read32(base + 0x14), 0x0001_0700);
        send_cmd(mcu, 9, 0x0001_0000, 3);
        assert_eq!(mcu.bus_read32(base + 0x14), 0x400E_0032);
        send_cmd(mcu, 7, 0x0001_0000, 1);
        send_cmd(mcu, 13, 0x0001_0000, 1);
        assert_eq!(mcu.bus_read32(base + 0x14), 0x0000_0900);

        // Write 512 bytes to sector 2 (CMD24)
        mcu.bus_write32(base + 0x28, 512);
        mcu.bus_write32(base + 0x2C, (9 << 4) | 1); // DTEN, write
        send_cmd(mcu, 24, 2, 1);
        for i in 0..128u32 {
            mcu.bus_write32(base + 0x80, 0xA500_0000 | i);
        }
        assert_ne!(mcu.bus_read32(base + 0x34) & (1 << 8), 0); // DATAEND
        assert!(mcu.periph.nvic.is_pending(49));

        // Read back 512 bytes from sector 2 (CMD17)
        mcu.bus_write32(base + 0x38, 0xFFFF_FFFF);
        mcu.bus_write32(base + 0x28, 512);
        send_cmd(mcu, 17, 2, 1);
        mcu.bus_write32(base + 0x2C, (9 << 4) | (1 << 1) | 1); // DTEN, read
        for i in 0..128u32 {
            assert_eq!(mcu.bus_read32(base + 0x80), 0xA500_0000 | i);
        }
        assert_ne!(mcu.bus_read32(base + 0x34) & (1 << 8), 0);
    };

    let mut f4 = stm32f4();
    run_sdio_flow(&mut f4, 0x4001_2C00);
    let mut f1 = stm32f1();
    run_sdio_flow(&mut f1, 0x4001_8000);
}

#[test]
fn usb_f1_fs_dev_and_f4_otg_fs_hs_transfers() {
    // F1 USB FS @ 0x4000_5C00 + PMA @ 0x4000_6000
    let mut f1 = stm32f1();
    let usb = 0x4000_5C00u32;
    let pma = 0x4000_6000u32;
    // Enable CTRM (15) | RESETM (10) while clearing FRES (0)
    f1.bus_write32(usb + 0x40, (1 << 15) | (1 << 10));
    assert_ne!(f1.bus_read32(usb + 0x44) & (1 << 10), 0); // ISTR.RESET
    assert!(f1.periph.nvic.is_pending(20));
    f1.bus_write32(usb + 0x44, !(1 << 10)); // rc_w0 clear RESET

    // Setup EP0 buffer descriptor table at PMA offset 0: ADDR_TX=0x40, COUNT_TX=4, ADDR_RX=0x80
    f1.bus_write32(pma, 0x0040);
    f1.bus_write32(pma + 4, 4);
    f1.bus_write32(pma + 8, 0x0080);
    f1.bus_write32(pma + 12, 0x8400);
    // Write 4 bytes "Hi!!" into PMA @ 0x40 (APB offset 0x80)
    f1.bus_write32(pma + 0x80, u16::from_le_bytes(*b"Hi") as u32);
    f1.bus_write32(pma + 0x84, u16::from_le_bytes(*b"!!") as u32);
    // Toggle STAT_TX from 00 to 11 (VALID) and keep CTR bits high (1)
    f1.bus_write32(usb, 0x80B0);
    let (ep, pkt) = f1
        .periph
        .usb_fs
        .tx_packets
        .pop_front()
        .expect("F1 USB TX packet");
    assert_eq!(ep, 0);
    assert_eq!(pkt, b"Hi!!");
    assert_ne!(f1.bus_read32(usb) & (1 << 7), 0); // CTR_TX

    // Host injects SETUP packet on EP0
    let setup = [0x80, 0x06, 0x00, 0x01, 0x00, 0x00, 0x12, 0x00];
    f1.periph
        .usb_fs
        .inject_rx(0, true, &setup, &mut f1.periph.nvic);
    assert_ne!(f1.bus_read32(usb) & (1 << 15), 0); // CTR_RX
    assert_ne!(f1.bus_read32(usb) & (1 << 11), 0); // SETUP
    assert_eq!(f1.bus_read32(pma + 12) & 0x3FF, 8);

    // F4 USB OTG FS @ 0x5000_0000 (IRQ 67) & HS @ 0x4004_0000 (IRQ 77)
    let mut f4 = stm32f4();
    let otg_fs = 0x5000_0000u32;
    let otg_hs = 0x4004_0000u32;
    assert_eq!(f4.bus_read32(otg_hs + 0x03C), 0x0000_1200); // CID
    f4.bus_write32(otg_fs + 0x010, 1); // CSRST
    assert_eq!(f4.bus_read32(otg_fs + 0x010) & 1, 0); // auto-cleared
    assert_ne!(f4.bus_read32(otg_fs + 0x010) & (1 << 31), 0); // AHBIDL
    f4.bus_write32(otg_fs + 0x008, 1); // GAHBCFG.GINT
    f4.bus_write32(otg_fs + 0x018, (1 << 18) | (1 << 19) | (1 << 4)); // IEPINT|OEPINT|RXFLVL

    // IN EP1 TX 4 bytes via FIFO
    f4.bus_write32(otg_fs + 0x920 + 0x10, 4); // DIEPTSIZ1 = 4 bytes
    f4.bus_write32(otg_fs + 0x920, 1 << 31); // DIEPCTL1.EPENA
    f4.bus_write32(otg_fs + 0x2000, u32::from_le_bytes(*b"PING"));
    let (ep_fs, pkt_fs) = f4
        .periph
        .usb_otg_fs
        .tx_packets
        .pop_front()
        .expect("OTG FS TX packet");
    assert_eq!(ep_fs, 1);
    assert_eq!(pkt_fs, b"PING");
    assert_ne!(f4.bus_read32(otg_fs + 0x928) & 1, 0); // XFRC
    assert_ne!(f4.bus_read32(otg_fs + 0x014) & (1 << 18), 0); // IEPINT
    assert!(f4.periph.nvic.is_pending(67));

    // Host injects OUT packet on EP1
    f4.periph
        .usb_otg_fs
        .inject_rx_packet(1, 2, b"PONG", &mut f4.periph.nvic);
    let grxsts = f4.bus_read32(otg_fs + 0x020); // GRXSTSP pop
    assert_eq!(grxsts & 0x0F, 1);
    assert_eq!((grxsts >> 4) & 0x7FF, 4);
    assert_eq!(f4.bus_read32(otg_fs + 0x1000), u32::from_le_bytes(*b"PONG"));
}

#[test]
fn f4_eth_mdio_phy_and_dma_loopback_and_dcmi() {
    let mut f4 = stm32f4();
    let eth = 0x4002_8000u32;

    // MDIO read of virtual PHY BMSR (reg 1)
    f4.bus_write32(eth + 0x0010, (1 << 6) | 1); // reg=1, read, MB=1
    assert_eq!(f4.bus_read32(eth + 0x0010) & 1, 0); // MB auto-cleared
    assert_eq!(f4.bus_read32(eth + 0x0014), 0x782D); // Link up

    // Prepare TX & RX descriptors and buffers in SRAM
    let tx_desc = 0x2000_0100u32;
    let rx_desc = 0x2000_0200u32;
    let tx_buf = 0x2000_0300u32;
    let rx_buf = 0x2000_0400u32;
    let frame = b"\xFF\xFF\xFF\xFF\xFF\xFF\x00\x11\x22\x33\x44\x55\x08\x00HELLO";
    for (i, &b) in frame.iter().enumerate() {
        f4.bus_write8(tx_buf + i as u32, b);
    }
    // TDES0: OWN (31) | TER (21)
    f4.bus_write32(tx_desc, (1 << 31) | (1 << 21));
    f4.bus_write32(tx_desc + 4, frame.len() as u32);
    f4.bus_write32(tx_desc + 8, tx_buf);
    f4.bus_write32(tx_desc + 12, 0);
    // RDES0: OWN (31), RDES1: RER (15) | cap=1500
    f4.bus_write32(rx_desc, 1 << 31);
    f4.bus_write32(rx_desc + 4, (1 << 15) | 1500);
    f4.bus_write32(rx_desc + 8, rx_buf);
    f4.bus_write32(rx_desc + 12, 0);

    f4.bus_write32(eth + 0x1010, tx_desc); // DMATDLAR
    f4.bus_write32(eth + 0x100C, rx_desc); // DMARDLAR
    f4.bus_write32(eth + 0x101C, (1 << 16) | (1 << 6) | 1); // NISE | RIE | TIE
    f4.bus_write32(eth, (1 << 12) | (1 << 3) | (1 << 2)); // LM | TE | RE
    f4.bus_write32(eth + 0x1018, (1 << 13) | (1 << 1)); // ST | SR
    f4.bus_write32(eth + 0x1004, 1); // DMATPDR -> triggers TX + loopback RX

    assert_eq!(f4.bus_read32(tx_desc) & (1 << 31), 0); // TX OWN cleared
    let rdes0 = f4.bus_read32(rx_desc);
    assert_eq!(rdes0 & (1 << 31), 0); // RX OWN cleared
    assert_eq!((rdes0 >> 16) & 0x3FFF, frame.len() as u32);
    for (i, &b) in frame.iter().enumerate() {
        assert_eq!(f4.bus_read8(rx_buf + i as u32), b);
    }
    assert!(f4.periph.nvic.is_pending(61));

    // DCMI @ 0x5005_0000 (IRQ 78)
    let dcmi = 0x5005_0000u32;
    f4.bus_write32(dcmi + 0x0C, 1); // IER.FRAME_IE
    f4.bus_write32(dcmi, (1 << 14) | (1 << 1) | 1); // ENABLE | CM (snapshot) | CAPTURE
    assert_eq!(f4.bus_read32(dcmi) & 1, 0); // CAPTURE auto-cleared in snapshot mode
    assert_ne!(f4.bus_read32(dcmi + 0x04) & (1 << 2), 0); // SR.FNE
    assert_eq!(f4.bus_read32(dcmi + 0x28), 0x55AA_0001);
    assert_ne!(f4.bus_read32(dcmi + 0x08) & 1, 0); // RIS.FRAME_RIS
    assert!(f4.periph.nvic.is_pending(78));
    // Custom frame injection
    f4.periph
        .dcmi
        .inject_frame(&[0xDEAD_BEEF], &mut f4.periph.nvic);
    assert_eq!(f4.bus_read32(dcmi + 0x28), 0x55AA_0002);
}

#[test]
fn f4_fsmc_external_sram_and_dma2_double_buffer() {
    let mut f4 = stm32f4();
    let ext = 0x6800_0000u32; // FSMC Bank1 NE3 external SRAM
    f4.bus_write32(ext, 0x1234_5678);
    f4.bus_write16(ext + 4, 0xABCD);
    f4.bus_write8(ext + 6, 0xEF);
    assert_eq!(f4.bus_read32(ext), 0x1234_5678);
    assert_eq!(f4.bus_read16(ext + 4), 0xABCD);
    assert_eq!(f4.bus_read8(ext + 6), 0xEF);
    assert_eq!(f4.peek8(ext), 0x78);
    f4.reset();
    assert_eq!(f4.bus_read32(ext), 0);

    // DMA2 Stream 0 double-buffer mode (DBM = bit 18)
    let src = 0x2000_0100u32;
    let dst0 = 0x2000_0200u32;
    let dst1 = 0x2000_0300u32;
    f4.bus_write32(src, 0x1122_3344);
    let st0 = 0x4002_6410u32;
    f4.bus_write32(st0 + 0x04, 1); // NDTR = 1
    f4.bus_write32(st0 + 0x08, src); // PAR
    f4.bus_write32(st0 + 0x0C, dst0); // M0AR
    f4.bus_write32(st0 + 0x10, dst1); // M1AR
                                      // M2M (10<<6) | PSIZE=32 (2<<11) | MSIZE=32 (2<<13) | DBM (1<<18) | EN (1)
    let cr_base = (2 << 6) | (2 << 11) | (2 << 13) | (1 << 18);
    f4.bus_write32(st0, cr_base | 1);
    assert_eq!(f4.bus_read32(dst0), 0x1122_3344);
    assert_eq!(f4.bus_read32(st0 + 0x04), 1); // NDTR preserved in DBM
    assert_ne!(f4.bus_read32(st0) & (1 << 19), 0); // CT flipped 0 -> 1

    // Trigger second transfer targeting M1AR (CT=1)
    f4.bus_write32(src, 0x5566_7788);
    f4.bus_write32(st0, cr_base | (1 << 19)); // drop EN while keeping CT=1
    f4.bus_write32(st0, cr_base | (1 << 19) | 1); // re-enable
    assert_eq!(f4.bus_read32(dst1), 0x5566_7788);
    assert_eq!(f4.bus_read32(st0) & (1 << 19), 0); // CT flipped 1 -> 0
}

#[test]
fn bit_banding_sram_and_peripheral_f1_f4_only() {
    let sram_alias = |byte_addr: u32, bit: u32| -> u32 {
        0x2200_0000 + (byte_addr - 0x2000_0000) * 32 + bit * 4
    };
    let periph_alias = |byte_addr: u32, bit: u32| -> u32 {
        0x4200_0000 + (byte_addr - 0x4000_0000) * 32 + bit * 4
    };

    // F1 SRAM bit-band (32/16/8-bit) and peripheral bit-band on GPIOA ODR (PA5)
    let mut f1 = stm32f1();
    f1.bus_write32(0x2000_0010, 0);
    f1.bus_write32(sram_alias(0x2000_0010, 3), 1);
    f1.bus_write16(sram_alias(0x2000_0010, 7), 1);
    f1.bus_write8(sram_alias(0x2000_0011, 2), 1);
    assert_eq!(f1.bus_read32(0x2000_0010), 0x0000_0488);
    assert_eq!(f1.bus_read32(sram_alias(0x2000_0010, 3)), 1);
    assert_eq!(f1.bus_read16(sram_alias(0x2000_0010, 7)), 1);
    assert_eq!(f1.bus_read8(sram_alias(0x2000_0011, 2)), 1);
    assert_eq!(f1.peek8(sram_alias(0x2000_0010, 3)), 1);
    // Non-aligned byte/halfword alias returns 0 and ignores writes
    assert_eq!(f1.bus_read8(sram_alias(0x2000_0010, 0) + 1), 0);
    f1.bus_write8(sram_alias(0x2000_0010, 0) + 1, 1);
    assert_eq!(f1.bus_read32(0x2000_0010), 0x0000_0488);
    // Clear bit 3
    f1.bus_write32(sram_alias(0x2000_0010, 3), 0);
    assert_eq!(f1.bus_read32(0x2000_0010), 0x0000_0480);

    // F1 GPIOA CRL: PA5 push-pull output (MODE5=11, CNF5=00 -> 0x3 << 20)
    f1.bus_write32(0x4001_0800, 0x3 << 20);
    f1.events.clear();
    let f1_pa5_alias = periph_alias(0x4001_080C, 5);
    f1.bus_write32(f1_pa5_alias, 1);
    assert_eq!(f1.bus_read32(0x4001_080C) & (1 << 5), 1 << 5);
    assert_eq!(f1.bus_read32(f1_pa5_alias), 1);
    assert!(f1
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::PinChange && e.pin_or_sub == 5 && e.value == 1));
    f1.bus_write32(f1_pa5_alias, 0);
    assert_eq!(f1.bus_read32(0x4001_080C) & (1 << 5), 0);

    // F4 SRAM + GPIOA ODR (PA5) bit-band
    let mut f4 = stm32f4();
    f4.bus_write32(0x2000_0020, 0);
    f4.bus_write32(sram_alias(0x2000_0022, 6), 1);
    assert_eq!(f4.bus_read32(0x2000_0020), 0x0040_0000);
    assert_eq!(f4.peek8(sram_alias(0x2000_0022, 6)), 1);

    f4.bus_write32(0x4002_0000, 0x1 << 10); // PA5 output
    f4.events.clear();
    let f4_pa5_alias = periph_alias(0x4002_0014, 5);
    f4.bus_write32(f4_pa5_alias, 1);
    assert_eq!(f4.bus_read32(0x4002_0014) & (1 << 5), 1 << 5);
    assert_eq!(f4.bus_read32(f4_pa5_alias), 1);
    assert!(f4
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::PinChange && e.pin_or_sub == 5 && e.value == 1));
    f4.bus_write32(f4_pa5_alias, 0);
    assert_eq!(f4.bus_read32(0x4002_0014) & (1 << 5), 0);

    // F0 (Cortex-M0) has no bit-banding
    let mut f0 = stm32f0();
    f0.bus_write32(0x2000_0010, 0);
    f0.bus_write32(sram_alias(0x2000_0010, 0), 1);
    assert_eq!(f0.bus_read32(0x2000_0010), 0);
    assert_eq!(f0.bus_read32(sram_alias(0x2000_0010, 0)), 0);
    // TIM2 CR1 @ 0x4000_0000 (within peripheral bit-band range)
    f0.bus_write32(periph_alias(0x4000_0000, 0), 1);
    assert_eq!(f0.bus_read32(0x4000_0000), 0);
    assert_eq!(f0.bus_read32(periph_alias(0x4000_0000, 0)), 0);
}

#[test]
fn core_debug_dwt_cyccnt_and_itm_swo() {
    const DEMCR: u32 = 0xE000_EDFC;
    const DWT_CTRL: u32 = 0xE000_1000;
    const DWT_CYCCNT: u32 = 0xE000_1004;
    const ITM_STIM0: u32 = 0xE000_0000;
    const ITM_TER: u32 = 0xE000_0E00;
    const ITM_TCR: u32 = 0xE000_0E80;
    const ITM_LAR: u32 = 0xE000_0FB0;
    const ITM_LSR: u32 = 0xE000_0FB4;

    let mut f4 = stm32f4();
    // NUMCOMP = 4
    assert_eq!(f4.bus_read32(DWT_CTRL), 0x4000_0000);
    // Without DEMCR.TRCENA, CYCCNT must not advance
    f4.bus_write32(DWT_CTRL, 1);
    f4.total_cycles = 100;
    assert_eq!(f4.bus_read32(DWT_CYCCNT), 0);
    // Enable TRCENA -> starts counting from cycle 100
    f4.bus_write32(DEMCR, 1 << 24);
    f4.total_cycles = 150;
    assert_eq!(f4.bus_read32(DWT_CYCCNT), 50);
    // Reset CYCCNT to 0
    f4.bus_write32(DWT_CYCCNT, 0);
    f4.total_cycles = 175;
    assert_eq!(f4.bus_read32(DWT_CYCCNT), 25);
    // Disable TRCENA -> freezes CYCCNT
    f4.bus_write32(DEMCR, 0);
    f4.total_cycles = 300;
    assert_eq!(f4.bus_read32(DWT_CYCCNT), 25);
    // Re-enable TRCENA -> resumes from 25
    f4.bus_write32(DEMCR, 1 << 24);
    f4.total_cycles = 310;
    assert_eq!(f4.bus_read32(DWT_CYCCNT), 35);
    // Disable CYCCNTENA -> freezes CYCCNT
    f4.bus_write32(DWT_CTRL, 0);
    f4.total_cycles = 400;
    assert_eq!(f4.bus_read32(DWT_CYCCNT), 35);

    // ITM disabled before TCR/TER enabled
    assert_eq!(f4.bus_read32(ITM_STIM0), 0);
    // Lock/unlock via LAR/LSR
    assert_eq!(f4.bus_read32(ITM_LSR), 0x01);
    f4.bus_write32(ITM_LAR, 0); // lock
    assert_eq!(f4.bus_read32(ITM_LSR), 0x03);
    f4.bus_write32(ITM_TCR, 1);
    assert_eq!(f4.bus_read32(ITM_TCR), 0); // ignored while locked
    f4.bus_write32(ITM_LAR, 0xC5AC_CE55); // unlock
    assert_eq!(f4.bus_read32(ITM_LSR), 0x01);
    f4.bus_write32(ITM_TCR, 1);
    f4.bus_write32(ITM_TER, 1);
    assert_eq!(f4.bus_read32(ITM_STIM0), 1);

    f4.events.clear();
    f4.bus_write8(ITM_STIM0, b'H');
    f4.bus_write32(ITM_STIM0, b'i' as u32);
    assert_eq!(f4.periph.itm.swo_tx, b"Hi");
    let swo_events: Vec<_> = f4
        .events
        .as_slice()
        .iter()
        .filter(|e| e.kind == EventKind::Swo)
        .collect();
    assert_eq!(swo_events.len(), 2);
    assert_eq!(swo_events[0].channel, 0);
    assert_eq!(swo_events[0].value, b'H' as u32);
    assert_eq!(swo_events[1].value, b'i' as u32);

    // F1 also has CoreDebug/DWT/ITM
    let mut f1 = stm32f1();
    f1.bus_write32(DEMCR, 1 << 24);
    f1.bus_write32(DWT_CTRL, 1);
    f1.total_cycles = 42;
    assert_eq!(f1.bus_read32(DWT_CYCCNT), 42);

    // F0 has no DWT/ITM
    let mut f0 = stm32f0();
    f0.bus_write32(DEMCR, 1 << 24);
    f0.bus_write32(DWT_CTRL, 1);
    f0.total_cycles = 50;
    assert_eq!(f0.bus_read32(DWT_CTRL), 0);
    assert_eq!(f0.bus_read32(DWT_CYCCNT), 0);
    assert_eq!(f0.bus_read32(ITM_STIM0), 0);
}

#[test]
fn f4_mpu_permissions_xn_subregion_and_memmanage_escalation() {
    use pulse_core::machine::McuCore;

    const MPU_TYPE: u32 = 0xE000_ED90;
    const MPU_CTRL: u32 = 0xE000_ED94;
    const MPU_RNR: u32 = 0xE000_ED98;
    const MPU_RBAR: u32 = 0xE000_ED9C;
    const MPU_RASR: u32 = 0xE000_EDA0;
    const SCB_SHCSR: u32 = 0xE000_ED24;
    const SCB_CFSR: u32 = 0xE000_ED28;
    const SCB_HFSR: u32 = 0xE000_ED2C;
    const SCB_MMFAR: u32 = 0xE000_ED34;

    // F0/F1 do not implement MPU
    assert_eq!(stm32f0().bus_read32(MPU_TYPE), 0);
    assert_eq!(stm32f1().bus_read32(MPU_TYPE), 0);

    let mut f4 = stm32f4();
    assert_eq!(f4.bus_read32(MPU_TYPE), 0x0000_0800);

    // Region 0: 4KB @ 0x2000_2000, AP=110 (RO), SRD=bit 1 (disable 0x2000_2200..0x2000_23FF), ENABLE=1
    // SIZE=11 -> 2^(11+1) = 4096 bytes
    f4.bus_write32(MPU_RNR, 0);
    f4.bus_write32(MPU_RBAR, 0x2000_2000);
    f4.bus_write32(MPU_RASR, (0b110 << 24) | (1 << 9) | (11 << 1) | 1);
    f4.bus_write32(MPU_CTRL, (1 << 2) | 1); // PRIVDEFENA | ENABLE

    // Direct write to RO region fails, records DACCVIOL | MMARVALID and MMFAR
    f4.bus_write32(0x2000_2000, 0xDEAD_BEEF);
    assert_eq!(f4.bus_read32(0x2000_2000), 0);
    assert_eq!(f4.bus_read32(SCB_CFSR) & 0xFF, 0x82); // DACCVIOL | MMARVALID
    assert_eq!(f4.bus_read32(SCB_MMFAR), 0x2000_2000);
    f4.pending_mem_fault = None;
    f4.bus_write32(SCB_CFSR, 0xFF); // W1C
    assert_eq!(f4.bus_read32(SCB_CFSR), 0);

    // Disabled subregion 1 (0x2000_2200) falls through to PRIVDEFENA -> write succeeds
    f4.bus_write32(0x2000_2200, 0x1234_5678);
    assert_eq!(f4.bus_read32(0x2000_2200), 0x1234_5678);

    // Helper: set vector table entry directly in flash
    let set_vec = |mcu: &mut ArmCmMcu, exc: usize, handler: u32| {
        let off = exc * 4;
        mcu.flash[off..off + 4].copy_from_slice(&handler.to_le_bytes());
    };
    let set_insn16 = |mcu: &mut ArmCmMcu, addr: u32, insn: u16| {
        let off = (addr - mcu.profile.flash_base) as usize;
        mcu.flash[off..off + 2].copy_from_slice(&insn.to_le_bytes());
    };

    // Setup vector table: HardFault (3) -> 0x0800_0201, MemManage (4) -> 0x0800_0101
    set_vec(&mut f4, 0, 0x2001_0000);
    set_vec(&mut f4, 1, 0x0800_0041);
    set_vec(&mut f4, 3, 0x0800_0201);
    set_vec(&mut f4, 4, 0x0800_0101);
    // STR r1, [r0, #0] -> 0x6001
    set_insn16(&mut f4, 0x0800_0040, 0x6001);
    f4.regs.set_sp(0x2001_0000);
    f4.regs.set_pc(0x0800_0040);
    f4.regs.r[0] = 0x2000_2000;
    f4.regs.r[1] = 0xCAFE_BABE;

    // 1. With MEMFAULTENA=1 -> enters MemManage (exc = 4)
    f4.bus_write32(SCB_SHCSR, 1 << 16);
    f4.step();
    assert_eq!(f4.regs.current_exception(), 4);
    assert_eq!(f4.regs.pc(), 0x0800_0100);
    assert_eq!(f4.bus_read32(SCB_CFSR) & 0xFF, 0x82);
    assert_eq!(f4.bus_read32(SCB_MMFAR), 0x2000_2000);
    // Stacked PC is the faulting store instruction
    assert_eq!(f4.bus_read32(f4.regs.sp() + 24), 0x0800_0040);

    // 2. With MEMFAULTENA=0 -> escalates to HardFault (exc = 3) with HFSR.FORCED (bit 30)
    f4.reset();
    set_vec(&mut f4, 3, 0x0800_0201);
    set_vec(&mut f4, 4, 0x0800_0101);
    f4.bus_write32(MPU_RNR, 0);
    f4.bus_write32(MPU_RBAR, 0x2000_2000);
    f4.bus_write32(MPU_RASR, (0b110 << 24) | (11 << 1) | 1);
    f4.bus_write32(MPU_CTRL, (1 << 2) | 1);
    f4.regs.r[0] = 0x2000_2000;
    f4.regs.r[1] = 0x1122_3344;
    f4.step();
    assert_eq!(f4.regs.current_exception(), 3);
    assert_eq!(f4.regs.pc(), 0x0800_0200);
    assert_ne!(f4.bus_read32(SCB_HFSR) & (1 << 30), 0);

    // 3. XN region triggers IACCVIOL on fetch and enters MemManage
    f4.reset();
    set_vec(&mut f4, 4, 0x0800_0101);
    set_insn16(&mut f4, 0x0800_0040, 0xBF00); // NOP
    f4.bus_write32(MPU_RNR, 1);
    f4.bus_write32(MPU_RBAR, 0x0800_0000);
    // 4KB @ 0x0800_0000, AP=011 (RW), XN=1, ENABLE=1
    f4.bus_write32(MPU_RASR, (1 << 28) | (0b011 << 24) | (11 << 1) | 1);
    f4.bus_write32(MPU_CTRL, (1 << 2) | 1);
    f4.bus_write32(SCB_SHCSR, 1 << 16);
    f4.step();
    assert_eq!(f4.regs.current_exception(), 4);
    assert_eq!(f4.regs.pc(), 0x0800_0100);
    assert_eq!(f4.bus_read32(SCB_CFSR) & 0xFF, 0x81); // IACCVIOL | MMARVALID
    assert_eq!(f4.bus_read32(SCB_MMFAR), 0x0800_0040);

    // 4. Unprivileged access to AP=001 (Priv RW, Unpriv No) fails while privileged succeeds
    f4.reset();
    f4.bus_write32(MPU_RNR, 2);
    f4.bus_write32(MPU_RBAR, 0x2000_4000);
    f4.bus_write32(MPU_RASR, (0b001 << 24) | (11 << 1) | 1);
    f4.bus_write32(MPU_CTRL, (1 << 2) | 1);
    f4.bus_write32(0x2000_4000, 0xABCD_1234); // privileged OK
    assert_eq!(f4.bus_read32(0x2000_4000), 0xABCD_1234);
    f4.regs.control |= 1; // unprivileged
    assert_eq!(f4.bus_read32(0x2000_4000), 0); // blocked
    f4.regs.control &= !1; // switch back to privileged to inspect SCB fault regs
    assert_eq!(f4.bus_read32(SCB_CFSR) & 0xFF, 0x82);
    assert_eq!(f4.bus_read32(SCB_MMFAR), 0x2000_4000);
}

#[test]
fn f4_backup_sram_and_f103zet6_high_density() {
    use crate::profiles::PROFILE_STM32F103ZET6;

    // F4 Backup SRAM (4KB @ 0x4002_4000..=0x4002_4FFF) persists across reset
    let mut f4 = stm32f4();
    let bkp = 0x4002_4000u32;
    f4.bus_write32(bkp, 0xDEAD_BEEF);
    f4.bus_write16(bkp + 4, 0xCAFE);
    f4.bus_write8(bkp + 6, 0x5A);
    f4.bus_write32(bkp + 0xFFC, 0x1234_5678);
    assert_eq!(f4.bus_read32(bkp), 0xDEAD_BEEF);
    assert_eq!(f4.bus_read16(bkp + 4), 0xCAFE);
    assert_eq!(f4.bus_read8(bkp + 6), 0x5A);
    assert_eq!(f4.peek8(bkp), 0xEF);
    f4.reset();
    assert_eq!(f4.bus_read32(bkp), 0xDEAD_BEEF);
    assert_eq!(f4.bus_read16(bkp + 4), 0xCAFE);
    assert_eq!(f4.bus_read8(bkp + 6), 0x5A);
    assert_eq!(f4.bus_read32(bkp + 0xFFC), 0x1234_5678);

    // STM32F103C8T6 stays medium-density (3 GPIO banks, IDCODE 0x1003_6410)
    let mut c8 = stm32f1();
    assert_eq!(c8.periph.gpio.len(), 3);
    assert_eq!(c8.bus_read32(0xE004_2000), 0x1003_6410);
    c8.bus_write32(0x4001_140C, 0x1234); // GPIOD ODR ignored
    assert_eq!(c8.bus_read32(0x4001_140C), 0);

    // STM32F103ZET6 high-density (512KB Flash, 64KB SRAM, GPIOA-G, DMA2, FSMC)
    let mut ze = ArmCmMcu::with_profile(&PROFILE_STM32F103ZET6);
    assert_eq!(ze.flash.len(), 512 * 1024);
    assert_eq!(ze.sram.len(), 64 * 1024);
    assert_eq!(ze.bus_read16(0x1FFF_F7E0), 512);
    assert_eq!(ze.bus_read32(0xE004_2000), 0x1003_6414);

    // GPIOD (0x4001_1400) .. GPIOG (0x4001_2000)
    for base in [0x4001_1400u32, 0x4001_1800, 0x4001_1C00, 0x4001_2000] {
        ze.bus_write32(base + 0x0C, 0xA55A);
        assert_eq!(ze.bus_read32(base + 0x0C) & 0xFFFF, 0xA55A);
    }

    // F1 DMA2 Channel 1 (0x4002_0400) mem-to-mem transfer + IRQ 56 pending
    let src = 0x2000_0100u32;
    let dst = 0x2000_0200u32;
    ze.bus_write32(src, 0x55AA_1122);
    ze.bus_write32(0x4002_0408 + 0x08, src); // CPAR1
    ze.bus_write32(0x4002_0408 + 0x0C, dst); // CMAR1
    ze.bus_write32(0x4002_0408 + 0x04, 1); // CNDTR1
                                           // PSIZE=32 (2<<8) | MSIZE=32 (2<<10) | MEM2MEM (1<<14) | TCIE (1<<1) | EN (1)
    ze.bus_write32(0x4002_0408, (2 << 8) | (2 << 10) | (1 << 14) | (1 << 1) | 1);
    assert_eq!(ze.bus_read32(dst), 0x55AA_1122);
    assert!(ze.periph.nvic.is_pending(56));

    // F1 FSMC control registers + external SRAM
    assert_eq!(ze.bus_read32(0xA000_0000), 0x0000_30DB);
    ze.bus_write32(0x6000_0000, 0xCAFE_F00D);
    assert_eq!(ze.bus_read32(0x6000_0000), 0xCAFE_F00D);
}

#[test]
fn real_flash_erase_and_program_f1_f4() {
    use crate::profiles::PROFILE_STM32F103ZET6;

    // F1 medium-density (1KB page): unlock -> PG -> halfword write -> NOR check -> PER -> reprogram
    let mut f1 = stm32f1();
    const F1_FLASH: u32 = 0x4002_2000;
    let addr = 0x0800_F000u32;
    f1.bus_write32(addr, 0x1234_5678); // ignored while locked
    assert_eq!(f1.bus_read32(addr), 0xFFFF_FFFF);

    f1.bus_write32(F1_FLASH + 0x04, 0x4567_0123);
    f1.bus_write32(F1_FLASH + 0x04, 0xCDEF_89AB);
    f1.bus_write32(F1_FLASH + 0x10, (1 << 12) | 1); // EOPIE | PG
    f1.bus_write16(addr, 0x1234);
    assert_eq!(f1.bus_read16(addr), 0x1234);
    assert_ne!(f1.bus_read32(F1_FLASH + 0x0C) & (1 << 5), 0); // EOP
    assert!(f1.periph.nvic.is_pending(4));

    // Overwriting 0->1 without erase sets PGERR (bit 2) and preserves data
    f1.bus_write32(F1_FLASH + 0x0C, 1 << 5);
    f1.bus_write16(addr, 0xFFFF);
    assert_eq!(f1.bus_read16(addr), 0x1234);
    assert_ne!(f1.bus_read32(F1_FLASH + 0x0C) & (1 << 2), 0); // PGERR
    f1.bus_write32(F1_FLASH + 0x0C, 1 << 2);

    // Put sentinel in same page and next page, then PER erase 1KB page
    f1.bus_write16(addr + 0x3FE, 0x55AA);
    f1.bus_write16(addr + 0x400, 0xAA55);
    f1.bus_write32(F1_FLASH + 0x14, addr); // AR
    f1.bus_write32(F1_FLASH + 0x10, (1 << 1) | (1 << 6)); // PER | STRT
    assert_eq!(f1.bus_read16(addr), 0xFFFF);
    assert_eq!(f1.bus_read16(addr + 0x3FE), 0xFFFF);
    assert_eq!(f1.bus_read16(addr + 0x400), 0xAA55); // next page intact

    // Reprogram after erase
    f1.bus_write32(F1_FLASH + 0x10, 1); // PG
    f1.bus_write16(addr, 0xBEEF);
    assert_eq!(f1.bus_read16(addr), 0xBEEF);

    // F1 high-density (2KB page erase)
    let mut ze = ArmCmMcu::with_profile(&PROFILE_STM32F103ZET6);
    ze.bus_write32(F1_FLASH + 0x04, 0x4567_0123);
    ze.bus_write32(F1_FLASH + 0x04, 0xCDEF_89AB);
    ze.bus_write32(F1_FLASH + 0x10, 1); // PG
    ze.bus_write16(0x0800_8000, 0x1111);
    ze.bus_write16(0x0800_87FE, 0x2222);
    ze.bus_write16(0x0800_8800, 0x3333);
    ze.bus_write32(F1_FLASH + 0x14, 0x0800_8000);
    ze.bus_write32(F1_FLASH + 0x10, (1 << 1) | (1 << 6)); // PER | STRT
    assert_eq!(ze.bus_read16(0x0800_8000), 0xFFFF);
    assert_eq!(ze.bus_read16(0x0800_87FE), 0xFFFF);
    assert_eq!(ze.bus_read16(0x0800_8800), 0x3333);

    // F4: PSIZE=32-bit program + PGPERR + Sector 4 (64KB) erase keeping Sector 3 intact
    let mut f4 = stm32f4();
    const F4_FLASH: u32 = 0x4002_3C00;
    f4.bus_write32(F4_FLASH + 0x04, 0x4567_0123);
    f4.bus_write32(F4_FLASH + 0x04, 0xCDEF_89AB);
    f4.bus_write32(F4_FLASH + 0x10, (2 << 8) | 1); // PSIZE=2 (32-bit) | PG
    f4.bus_write32(0x0800_C000, 0x1122_3344); // Sector 3
    f4.bus_write32(0x0801_0000, 0xCAFE_BABE); // Sector 4
    assert_eq!(f4.bus_read32(0x0801_0000), 0xCAFE_BABE);

    // Mismatched 8-bit write with PSIZE=2 triggers PGPERR (bit 6)
    f4.bus_write8(0x0801_0004, 0x12);
    assert_ne!(f4.bus_read32(F4_FLASH + 0x0C) & (1 << 6), 0);
    assert_eq!(f4.bus_read8(0x0801_0004), 0xFF);

    // SER Sector 4 (SNB=4)
    f4.bus_write32(F4_FLASH + 0x10, (4 << 3) | (1 << 1) | (1 << 16));
    assert_eq!(f4.bus_read32(0x0801_0000), 0xFFFF_FFFF);
    assert_eq!(f4.bus_read32(0x0800_C000), 0x1122_3344); // Sector 3 intact
}

#[test]
fn rcc_clock_tree_timer_scaling_and_rstr_resets() {
    // F4: HSE=8MHz, PLLM=8, PLLN=336, PLLP=2, HPRE=/1, PPRE1=/4, PPRE2=/2, SW=PLL
    let mut f4 = stm32f4();
    const F4_RCC: u32 = 0x4002_3800;
    f4.bus_write32(F4_RCC + 0x04, 8 | (336 << 6) | (1 << 22));
    f4.bus_write32(F4_RCC + 0x08, (5 << 10) | (4 << 13) | 2);
    let tree = f4.periph.rcc.clock_tree();
    assert_eq!(tree.sysclk_hz, 168_000_000);
    assert_eq!(tree.hclk_hz, 168_000_000);
    assert_eq!(tree.pclk1_hz, 42_000_000);
    assert_eq!(tree.pclk2_hz, 84_000_000);
    assert_eq!(tree.tim1_hz, 84_000_000);
    assert_eq!(tree.tim2_hz, 168_000_000);
    assert_eq!(f4.clock_hz, 168_000_000);
    assert_eq!(f4.periph.tim[0].bus_div, 2);
    assert_eq!(f4.periph.tim1.bus_div, 1);

    // TIM2 counts at half the rate of TIM1 when both have PSC=0
    f4.bus_write32(0x4000_002C, 1000); // TIM2 ARR
    f4.bus_write32(0x4001_002C, 1000); // TIM1 ARR
    f4.bus_write32(0x4000_0000, 1); // TIM2 CEN
    f4.bus_write32(0x4001_0000, 1); // TIM1 CEN
    f4.total_cycles += 100;
    assert_eq!(f4.bus_read32(0x4000_0024), 50); // TIM2 CNT
    assert_eq!(f4.bus_read32(0x4001_0024), 100); // TIM1 CNT

    // F4 RSTR: reset TIM2 (APB1RSTR bit 0) and GPIOA (AHB1RSTR bit 0)
    f4.bus_write32(0x4002_0014, 0x00A5); // GPIOA ODR
    f4.bus_write32(F4_RCC + 0x20, 1); // APB1RSTR TIM2RST
    f4.bus_write32(F4_RCC + 0x20, 0);
    assert_eq!(f4.bus_read32(0x4000_002C), 0xFFFF_FFFF);
    assert_eq!(f4.periph.tim[0].bus_div, 2); // RCC bus_div preserved
    f4.bus_write32(F4_RCC + 0x10, 1); // AHB1RSTR GPIOARST
    f4.bus_write32(F4_RCC + 0x10, 0);
    assert_eq!(f4.bus_read32(0x4002_0014), 0);

    // F1: HSE=8MHz, PLLMUL=9 (7<<18), PLLSRC=1 (bit 16), PPRE1=/2 (4<<8), SW=PLL
    let mut f1 = stm32f1();
    const F1_RCC: u32 = 0x4002_1000;
    f1.bus_write32(F1_RCC + 0x04, (7 << 18) | (1 << 16) | (4 << 8) | 2);
    let t1 = f1.periph.rcc.clock_tree();
    assert_eq!(t1.sysclk_hz, 72_000_000);
    assert_eq!(t1.pclk1_hz, 36_000_000);
    assert_eq!(t1.tim1_hz, 72_000_000);
    assert_eq!(t1.pclk2_hz, 72_000_000);

    // F1 RSTR: reset GPIOA (APB2RSTR bit 2) and TIM2 (APB1RSTR bit 0)
    f1.bus_write32(0x4001_080C, 0x005A);
    f1.bus_write32(F1_RCC + 0x0C, 1 << 2);
    f1.bus_write32(F1_RCC + 0x0C, 0);
    assert_eq!(f1.bus_read32(0x4001_080C), 0);
    f1.bus_write32(0x4000_002C, 123);
    f1.bus_write32(F1_RCC + 0x10, 1);
    f1.bus_write32(F1_RCC + 0x10, 0);
    assert_eq!(f1.bus_read32(0x4000_002C), 0xFFFF);

    // F0: HSI/2 = 4MHz, PLLMUL=12 (10<<18), SW=PLL
    let mut f0 = stm32f0();
    f0.bus_write32(0x4002_1004, (10 << 18) | 2);
    assert_eq!(f0.periph.rcc.clock_tree().sysclk_hz, 48_000_000);
}

#[test]
fn pwr_sleep_stop_and_standby_modes() {
    use crate::periph::LowPowerMode;
    use pulse_core::arch::PinLevel;
    use pulse_core::machine::McuCore;

    const SCB_SCR: u32 = 0xE000_ED10;
    const PWR_CR: u32 = 0x4000_7000;
    const PWR_CSR: u32 = 0x4000_7004;
    const EXTI_IMR: u32 = 0x4001_3C00;
    const EXTI_RTSR: u32 = 0x4001_3C08;
    const NVIC_ISER0: u32 = 0xE000_E100;

    let setup_wfi = |mcu: &mut ArmCmMcu| {
        let base = mcu.profile.flash_base;
        let set_vec = |m: &mut ArmCmMcu, exc: usize, addr: u32| {
            let off = exc * 4;
            m.flash[off..off + 4].copy_from_slice(&addr.to_le_bytes());
        };
        set_vec(mcu, 0, 0x2001_0000);
        set_vec(mcu, 1, base + 0x41);
        set_vec(mcu, 16 + 6, base + 0x101); // EXTI0 ISR
        let off = 0x40usize;
        mcu.flash[off..off + 2].copy_from_slice(&0xBF30u16.to_le_bytes()); // WFI
        mcu.flash[off + 2..off + 4].copy_from_slice(&0xE7FEu16.to_le_bytes()); // B .
        mcu.flash[0x100..0x102].copy_from_slice(&0xE7FEu16.to_le_bytes()); // EXTI0 loop
        mcu.reset();
    };

    // 1. Stop mode: freezes SysTick/TIM2, wakes on EXTI0 rising edge on PA0
    let mut f4 = stm32f4();
    setup_wfi(&mut f4);
    f4.bus_write32(0xE000_E014, 1000); // SysTick RVR
    f4.bus_write32(0xE000_E010, 0x07); // ENABLE | TICKINT | CLKSOURCE
    f4.bus_write32(0x4000_002C, 5000); // TIM2 ARR
    f4.bus_write32(0x4000_0000, 1); // TIM2 CEN
    f4.bus_write32(EXTI_IMR, 1); // EXTI0
    f4.bus_write32(EXTI_RTSR, 1); // rising
    f4.bus_write32(NVIC_ISER0, 1 << 6); // enable EXTI0 IRQ
    f4.bus_write32(SCB_SCR, 1 << 2); // SLEEPDEEP
    f4.bus_write32(PWR_CR, 0); // PDDS = 0 -> Stop
    f4.step(); // execute WFI
    assert_eq!(f4.power_mode, LowPowerMode::Stop);
    let tim_cnt_before = f4.periph.tim[0].cnt;
    f4.run_cycles(5000);
    assert_eq!(f4.power_mode, LowPowerMode::Stop);
    assert_eq!(f4.periph.tim[0].cnt, tim_cnt_before); // TIM2 stayed frozen
    assert_eq!(f4.periph.systick.csr & (1 << 16), 0); // SysTick did not wrap
                                                      // Rising edge on PA0 wakes Stop and enters EXTI0 ISR
    f4.set_pin_input(0, PinLevel::Low);
    f4.set_pin_input(0, PinLevel::High);
    assert_eq!(f4.power_mode, LowPowerMode::Active);
    assert_eq!(f4.bus_read32(0xE000_E010) & (1 << 16), 0); // resynced after Stop
    f4.step();
    assert_eq!(f4.regs.current_exception(), 16 + 6);

    // 2. Standby mode: EWUP wake on PA0 resets SRAM, preserves Backup SRAM, sets SBF|WUF
    let mut f4 = stm32f4();
    setup_wfi(&mut f4);
    f4.bus_write32(0x2000_0100, 0xAAAA_5555); // SRAM sentinel
    f4.bus_write32(0x4002_4000, 0x1234_5678); // Backup SRAM sentinel
    f4.bus_write32(PWR_CSR, 1 << 8); // EWUP
    f4.bus_write32(PWR_CR, 1 << 1); // PDDS = 1 -> Standby
    f4.bus_write32(SCB_SCR, 1 << 2); // SLEEPDEEP
    f4.step(); // WFI
    assert_eq!(f4.power_mode, LowPowerMode::Standby);
    f4.run_cycles(1000);
    assert_eq!(f4.power_mode, LowPowerMode::Standby);
    f4.set_pin_input(0, PinLevel::Low);
    f4.set_pin_input(0, PinLevel::High);
    assert_eq!(f4.power_mode, LowPowerMode::Active);
    assert_eq!(f4.regs.pc(), 0x0800_0040); // reset vector reloaded
    assert_eq!(f4.bus_read32(0x2000_0100), 0); // SRAM cleared
    assert_eq!(f4.bus_read32(0x4002_4000), 0x1234_5678); // Backup SRAM kept
    assert_eq!(f4.bus_read32(PWR_CSR) & 0x03, 0x03); // SBF | WUF

    // 3. Standby wake via RTC Alarm A (F4)
    let mut f4 = stm32f4();
    setup_wfi(&mut f4);
    f4.periph.rtc.set_clock_hz(100);
    f4.bus_write32(0x4002_4000, 0xCAFE_BABE);
    // Unlock RTC WPR and program Alarm A for 00:00:01 (date masked)
    f4.bus_write32(0x4000_2824, 0xCA);
    f4.bus_write32(0x4000_2824, 0x53);
    f4.bus_write32(0x4000_281C, (1 << 31) | 0x01); // ALRMAR: MSK4 | sec=1
    f4.bus_write32(0x4000_2808, (1 << 12) | (1 << 8)); // ALRAIE | ALRAE
    f4.bus_write32(PWR_CR, 1 << 1); // PDDS = 1
    f4.bus_write32(SCB_SCR, 1 << 2); // SLEEPDEEP
    f4.step();
    assert_eq!(f4.power_mode, LowPowerMode::Standby);
    // After entering Standby, simulate reset firmware path that stays awake (B .)
    f4.flash[0x40..0x42].copy_from_slice(&0xE7FEu16.to_le_bytes());
    f4.run_cycles(500);
    assert_eq!(f4.power_mode, LowPowerMode::Active);
    assert_eq!(f4.regs.pc(), 0x0800_0040);
    assert_eq!(f4.bus_read32(0x4002_4000), 0xCAFE_BABE);
    assert_eq!(f4.bus_read32(PWR_CSR) & 0x03, 0x03);
}

#[test]
fn dma_hardware_request_pacing_htif_circ_and_f4_fifo() {
    // F4 USART1 RX -> DMA2 Stream 2 CH4 (PAR=0x4001_1004)
    let mut f4 = stm32f4();
    const USART1_DR: u32 = 0x4001_1004;
    const USART1_CR3: u32 = 0x4001_1014;
    const DMA2_LISR: u32 = 0x4002_6400;
    const DMA2_LIFCR: u32 = 0x4002_6408;
    const ST2: u32 = 0x4002_6410 + 2 * 0x18;
    let buf = 0x2000_0400u32;

    // FCR reset value is 0x21 (FS=100 empty, FTH=01) and FS bits[5:3] are read-only
    assert_eq!(f4.bus_read32(ST2 + 0x14), 0x21);
    f4.bus_write32(ST2 + 0x14, 0x07); // DMDIS=1, FTH=11, try clearing FS
    assert_eq!(f4.bus_read32(ST2 + 0x14), 0x27);

    f4.bus_write32(USART1_CR3, 1 << 6); // DMAR=1
    f4.bus_write32(ST2 + 0x04, 4); // NDTR=4
    f4.bus_write32(ST2 + 0x08, USART1_DR);
    f4.bus_write32(ST2 + 0x0C, buf);
    // CHSEL=4 (4<<25) | MINC (1<<10) | CIRC (1<<8) | TCIE (1<<4) | HTIE (1<<3) | EN (1)
    f4.bus_write32(
        ST2,
        (4 << 25) | (1 << 10) | (1 << 8) | (1 << 4) | (1 << 3) | 1,
    );
    // Hardware-paced: must NOT transfer on enable
    assert_eq!(f4.bus_read32(ST2 + 0x04), 4);
    assert_eq!(f4.bus_read32(DMA2_LISR), 0);

    // Inject 2 bytes -> HTIF2 (bit 20) + IRQ 58
    f4.usart_inject_rx(0, b'A');
    f4.usart_inject_rx(0, b'B');
    assert_eq!(f4.bus_read32(ST2 + 0x04), 2);
    assert_ne!(f4.bus_read32(DMA2_LISR) & (1 << 20), 0);
    assert!(f4.periph.nvic.is_pending(58));
    f4.bus_write32(DMA2_LIFCR, 0x3F << 16);
    f4.periph.nvic.clear_pend(58);

    // Inject 2 more -> TCIF2 (bit 21), buffer="ABCD", CIRC reloads NDTR=4
    f4.usart_inject_rx(0, b'C');
    f4.usart_inject_rx(0, b'D');
    assert_eq!(
        [
            f4.bus_read8(buf),
            f4.bus_read8(buf + 1),
            f4.bus_read8(buf + 2),
            f4.bus_read8(buf + 3)
        ],
        *b"ABCD"
    );
    assert_ne!(f4.bus_read32(DMA2_LISR) & (1 << 21), 0);
    assert!(f4.periph.nvic.is_pending(58));
    assert_eq!(f4.bus_read32(ST2 + 0x04), 4);
    assert_eq!(f4.bus_read32(ST2) & 1, 1);

    // 5th byte wraps to start of buffer
    f4.usart_inject_rx(0, b'E');
    assert_eq!(f4.bus_read8(buf), b'E');

    // F1 ADC1 -> DMA1 Channel 1 (CR2.DMA = bit 8)
    let mut f1 = stm32f1();
    const F1_ADC1: u32 = 0x4001_2400;
    const F1_DMA1: u32 = 0x4002_0000;
    let adc_buf = 0x2000_0500u32;
    f1.periph.adc1.set_channel_mv(0, 1650);
    f1.bus_write32(F1_ADC1 + 0x08, (1 << 8) | 1); // DMA | ADON
    f1.bus_write32(F1_DMA1 + 0x08 + 0x08, F1_ADC1 + 0x4C); // CPAR1 = ADC1_DR
    f1.bus_write32(F1_DMA1 + 0x08 + 0x0C, adc_buf); // CMAR1
    f1.bus_write32(F1_DMA1 + 0x08 + 0x04, 2); // CNDTR1 = 2
                                              // PSIZE=16 (1<<8) | MSIZE=16 (1<<10) | MINC (1<<7) | HTIE (1<<2) | TCIE (1<<1) | EN (1)
    f1.bus_write32(
        F1_DMA1 + 0x08,
        (1 << 8) | (1 << 10) | (1 << 7) | (1 << 2) | (1 << 1) | 1,
    );
    assert_eq!(f1.bus_read32(F1_DMA1 + 0x08 + 0x04), 2);
    // 1st conversion -> HTIF1 (bit 2) + IRQ 11
    f1.bus_write32(F1_ADC1 + 0x08, (1 << 22) | (1 << 8) | 1);
    assert_eq!(f1.bus_read32(F1_DMA1 + 0x08 + 0x04), 1);
    assert_ne!(f1.bus_read32(F1_DMA1) & (1 << 2), 0);
    assert!(f1.periph.nvic.is_pending(11));
    // 2nd conversion -> TCIF1 (bit 1), both samples stored
    f1.periph.adc1.set_channel_mv(0, 3300);
    f1.bus_write32(F1_ADC1 + 0x08, (1 << 22) | (1 << 8) | 1);
    assert_eq!(f1.bus_read32(F1_DMA1 + 0x08 + 0x04), 0);
    assert_ne!(f1.bus_read32(F1_DMA1) & (1 << 1), 0);
    assert!(f1.bus_read16(adc_buf) > 2000 && f1.bus_read16(adc_buf) < 2100);
    assert_eq!(f1.bus_read16(adc_buf + 2), 4095);
}

#[test]
fn timer_center_aligned_rcr_break_and_master_slave_chaining() {
    let mut f4 = stm32f4();
    const TIM2: u32 = 0x4000_0000;
    const TIM3: u32 = 0x4000_0400;
    const TIM1: u32 = 0x4001_0000;

    // 1. Center-aligned mode (CMS=3, ARR=10)
    f4.bus_write32(TIM2 + 0x2C, 10);
    f4.bus_write32(TIM2, (3 << 5) | 1); // CMS=3 | CEN
    f4.total_cycles += 10;
    assert_eq!(f4.bus_read32(TIM2 + 0x24), 10);
    assert_ne!(f4.bus_read32(TIM2) & (1 << 4), 0); // DIR=1 (down)
    f4.total_cycles += 5;
    assert_eq!(f4.bus_read32(TIM2 + 0x24), 5);
    f4.total_cycles += 5;
    assert_eq!(f4.bus_read32(TIM2 + 0x24), 0);
    assert_eq!(f4.bus_read32(TIM2) & (1 << 4), 0); // DIR=0 (up)
    assert_ne!(f4.bus_read32(TIM2 + 0x10) & 1, 0); // UIF

    // 2. TIM1 advanced RCR=2, ARR=9: UIF only fires on 3rd overflow
    f4.bus_write32(TIM1 + 0x2C, 9);
    f4.bus_write32(TIM1 + 0x30, 2); // RCR=2
    f4.bus_write32(TIM1 + 0x0C, 1); // UIE
    f4.bus_write32(TIM1, 1); // CEN
    f4.total_cycles += 10;
    assert_eq!(f4.bus_read32(TIM1 + 0x10) & 1, 0);
    f4.total_cycles += 10;
    assert_eq!(f4.bus_read32(TIM1 + 0x10) & 1, 0);
    f4.total_cycles += 10;
    assert_ne!(f4.bus_read32(TIM1 + 0x10) & 1, 0);
    assert!(f4.periph.nvic.is_pending(25)); // TIM1_UP

    // 3. TIM1 dead-time formula & Break IRQ (24) + AOE auto re-enable
    f4.bus_write32(TIM1 + 0x44, (1 << 15) | (1 << 14) | (1 << 12) | 0x80); // MOE|AOE|BKE|DTG=0x80 -> 128
    assert_eq!(f4.periph.tim1.deadtime_cycles(), 128);
    f4.bus_write32(TIM1 + 0x44, (1 << 15) | (1 << 14) | (1 << 12) | 0xFF);
    assert_eq!(f4.periph.tim1.deadtime_cycles(), 1008);
    f4.bus_write32(TIM1 + 0x0C, (1 << 7) | 1); // BIE | UIE
    f4.periph.tim1.trigger_break(&mut f4.periph.nvic);
    assert_eq!(f4.bus_read32(TIM1 + 0x44) & (1 << 15), 0); // MOE cleared
    assert_ne!(f4.bus_read32(TIM1 + 0x10) & (1 << 7), 0); // BIF
    assert!(f4.periph.nvic.is_pending(24)); // TIM1_BRK
                                            // Next update event (3 overflows since RCR=2) re-enables MOE via AOE
    f4.total_cycles += 30;
    f4.periph.sync_all(f4.total_cycles);
    assert_ne!(f4.bus_read32(TIM1 + 0x44) & (1 << 15), 0);

    // 4. Master-slave chaining: TIM2 (MMS=2, ARR=9) -> TIM3 (ITR1=TIM2, SMS=7)
    let mut f4 = stm32f4();
    f4.bus_write32(TIM2 + 0x2C, 9);
    f4.bus_write32(TIM2 + 0x04, 2 << 4); // CR2.MMS = Update
    f4.bus_write32(TIM3 + 0x08, (1 << 4) | 7); // SMCR: TS=1 (ITR1=TIM2) | SMS=7
    f4.bus_write32(TIM3, 1); // TIM3 CEN
    f4.bus_write32(TIM2, 1); // TIM2 CEN
    f4.total_cycles += 30;
    f4.periph.sync_all(f4.total_cycles);
    assert_eq!(f4.bus_read32(TIM3 + 0x24), 3);
}

#[test]
fn adc_injected_awd_cont_multi_and_dac_wave_timer_trigger() {
    let mut f4 = stm32f4();
    const ADC1: u32 = 0x4001_2000;
    const ADC2: u32 = 0x4001_2100;
    const ADC_COMMON: u32 = 0x4001_2300;
    const DAC: u32 = 0x4000_7400;
    const TIM6: u32 = 0x4000_1000;

    // 1. Injected group: JL=1 (2 convs: slots 2 & 3 -> ch1 & ch2), JOFR1=100
    f4.periph.adc1.set_channel_mv(1, 1650); // ~2047
    f4.periph.adc1.set_channel_mv(2, 3300); // 4095
    f4.bus_write32(ADC1 + 0x14, 100); // JOFR1
    f4.bus_write32(ADC1 + 0x38, (1 << 20) | (1 << 10) | (2 << 15)); // JSQR
    f4.bus_write32(ADC1 + 0x04, 1 << 7); // JEOCIE
    f4.bus_write32(ADC1 + 0x08, (1 << 22) | 1); // JSWSTART | ADON
    let jdr1 = f4.bus_read32(ADC1 + 0x3C);
    let jdr2 = f4.bus_read32(ADC1 + 0x40);
    assert!(jdr1 > 1900 && jdr1 < 2000);
    assert_eq!(jdr2, 4095);
    assert_ne!(f4.bus_read32(ADC1) & (1 << 2), 0); // JEOC
    assert!(f4.periph.nvic.is_pending(18));

    // 2. AWD (HTR=2000, LTR=500, AWDEN|AWDIE)
    f4.periph.nvic.clear_pend(18);
    f4.periph.adc1.set_channel_mv(0, 3000); // ~3722 > 2000
    f4.bus_write32(ADC1 + 0x24, 2000); // HTR
    f4.bus_write32(ADC1 + 0x28, 500); // LTR
    f4.bus_write32(ADC1 + 0x04, (1 << 23) | (1 << 6)); // AWDEN | AWDIE
    f4.bus_write32(ADC1 + 0x34, 0); // SQR3 = ch0
    f4.bus_write32(ADC1 + 0x08, (1 << 30) | (1 << 1) | 1); // SWSTART | CONT | ADON
    assert_ne!(f4.bus_read32(ADC1) & 1, 0); // AWD
    assert!(f4.periph.nvic.is_pending(18));

    // 3. CONT mode keeps EOC=1 after reading DR
    let dr1 = f4.bus_read32(ADC1 + 0x4C);
    assert!(dr1 > 3600);
    assert_ne!(f4.bus_read32(ADC1) & (1 << 1), 0); // EOC still set

    // 4. Dual ADC simultaneous mode (CCR.MULTI = 6)
    f4.periph.adc2.set_channel_mv(0, 1650);
    f4.bus_write32(ADC2 + 0x34, 0);
    f4.bus_write32(ADC2 + 0x08, 1); // ADON
    f4.bus_write32(ADC_COMMON + 0x04, 6); // dual regular simultaneous
    f4.bus_write32(ADC1 + 0x08, (1 << 30) | 1);
    let cdr = f4.bus_read32(ADC_COMMON + 0x08);
    let cdr_lo = cdr & 0xFFFF;
    let cdr_hi = (cdr >> 16) & 0xFFFF;
    assert!(cdr_lo > 3600);
    assert!(cdr_hi > 2000 && cdr_hi < 2100);
    assert_ne!(f4.bus_read32(ADC_COMMON) & (1 << 9), 0); // CSR.EOC2

    // 5. DAC1 Triangle wave driven by TIM6 TRGO + PA4->ADC ch4 loopback + DMAUDR1
    f4.bus_write32(DAC + 0x08, 100); // DHR12R1 = 100
                                     // DMAEN1 (1<<12) | MAMP1=2 (2<<8, amp=7) | WAVE1=2 (2<<6) | TSEL1=0 (TIM6) | TEN1 (1<<2) | EN1 (1)
    f4.bus_write32(DAC, (1 << 12) | (2 << 8) | (2 << 6) | (1 << 2) | 1);
    f4.bus_write32(TIM6 + 0x2C, 9);
    f4.bus_write32(TIM6 + 0x04, 2 << 4); // CR2.MMS = Update
    f4.bus_write32(TIM6, 1); // CEN
    f4.total_cycles += 30;
    f4.periph.sync_all(f4.total_cycles);
    assert_eq!(f4.bus_read32(DAC + 0x2C), 102); // 100 + tri(0,1,2)
    assert_ne!(f4.bus_read32(DAC + 0x34) & (1 << 13), 0); // DMAUDR1 (no DHR rewrite between pulses)
    assert!(f4.periph.adc1.analog_mv[4] > 75 && f4.periph.adc1.analog_mv[4] < 90);
}

#[test]
fn rtc_alarm_b_wakeup_timer_ssr_and_leap_year_rollover() {
    let mut f4 = stm32f4();
    const RTC: u32 = 0x4000_2800;
    f4.periph.rtc.set_clock_hz(100);
    // Unlock RTC WPR
    f4.bus_write32(RTC + 0x24, 0xCA);
    f4.bus_write32(RTC + 0x24, 0x53);

    // 1. Sub-seconds SSR counts down from PREDIV_S (255) toward 0 within a second
    let ssr0 = f4.bus_read32(RTC + 0x28);
    f4.total_cycles = 50;
    let ssr50 = f4.bus_read32(RTC + 0x28);
    assert_eq!(ssr0, 255);
    assert!(ssr50 < ssr0 && ssr50 > 100);

    // 2. Alarm B (ALRMBR, ALRBE|ALRBIE) sets ISR.ALRBF (bit 9) and pends IRQ 41
    f4.bus_write32(RTC + 0x20, (1 << 31) | 0x01); // MSK4 | sec=01
    f4.bus_write32(RTC + 0x08, (1 << 13) | (1 << 9)); // ALRBIE | ALRBE
    f4.total_cycles = 100;
    f4.periph.sync_all(f4.total_cycles);
    assert_ne!(f4.bus_read32(RTC + 0x0C) & (1 << 9), 0); // ALRBF
    assert!(f4.periph.nvic.is_pending(41));

    // 3. Wakeup timer (WUCKSEL=4, WUTR=1 -> 2s, WUTE|WUTIE) sets WUTF, EXTI22, IRQ 3
    f4.bus_write32(RTC + 0x14, 1); // WUTR = 1
    f4.bus_write32(RTC + 0x08, (1 << 14) | (1 << 10) | 4); // WUTIE | WUTE | WUCKSEL=4
    f4.total_cycles = 299;
    f4.periph.sync_all(f4.total_cycles);
    assert_eq!(f4.bus_read32(RTC + 0x0C) & (1 << 10), 0);
    f4.total_cycles = 300;
    f4.periph.sync_all(f4.total_cycles);
    assert_ne!(f4.bus_read32(RTC + 0x0C) & (1 << 10), 0); // WUTF
    assert_ne!(f4.bus_read32(0x4001_3C14) & (1 << 22), 0); // EXTI.PR bit 22
    assert!(f4.periph.nvic.is_pending(3)); // RTC_WKUP

    // 4. Leap-year calendar rollover: 2024-02-28 (Wed=3) 23:59:59 -> 2024-02-29 (Thu=4) -> 2024-03-01 (Fri=5)
    let mut f4 = stm32f4();
    f4.periph.rtc.set_clock_hz(1);
    f4.bus_write32(RTC + 0x04, 0x0024_6228); // 2024-02-28 Wed
    f4.bus_write32(RTC, 0x0023_5959); // 23:59:59
    f4.total_cycles = 1;
    assert_eq!(f4.bus_read32(RTC + 0x04), 0x0024_8229); // 2024-02-29 Thu
    f4.total_cycles = 1 + 86_400;
    assert_eq!(f4.bus_read32(RTC + 0x04), 0x0024_A301); // 2024-03-01 Fri

    // Non-leap year: 2025-02-28 (Fri=5) 23:59:59 -> 2025-03-01 (Sat=6)
    f4.total_cycles = 0;
    f4.bus_write32(RTC + 0x04, 0x0025_A228);
    f4.bus_write32(RTC, 0x0023_5959);
    f4.total_cycles = 1;
    assert_eq!(f4.bus_read32(RTC + 0x04), 0x0025_C301);
}

#[test]
fn usart_idle_errors_9bit_and_cts_flow_control() {
    let mut f4 = stm32f4();
    const U1: u32 = 0x4001_1000;

    // 1. IDLE interrupt & SR->DR clear sequence
    f4.bus_write32(U1 + 0x0C, 1 << 4); // CR1.IDLEIE
    f4.periph.usart[0].trigger_idle(&mut f4.periph.nvic);
    assert_ne!(f4.bus_read32(U1) & (1 << 4), 0); // SR read arms clear
    assert!(f4.periph.nvic.is_pending(37));
    let _ = f4.bus_read32(U1 + 0x04); // DR read clears IDLE
    assert_eq!(f4.bus_read32(U1) & (1 << 4), 0);

    // 2. FE | PE errors + EIE/PEIE + SR->DR clear
    f4.periph.nvic.clear_pend(37);
    f4.bus_write32(U1 + 0x0C, 1 << 8); // PEIE
    f4.bus_write32(U1 + 0x14, 1); // EIE
    f4.periph.usart[0].inject_rx_error(0x03, &mut f4.periph.nvic); // PE | FE
    assert_eq!(f4.bus_read32(U1) & 0x03, 0x03);
    assert!(f4.periph.nvic.is_pending(37));
    let _ = f4.bus_read32(U1 + 0x04);
    assert_eq!(f4.bus_read32(U1) & 0x03, 0);

    // ORE on FIFO overflow (65th byte)
    f4.periph.nvic.clear_pend(37);
    for i in 0..64u8 {
        assert!(f4.periph.usart[0].inject_rx(i, &mut f4.periph.nvic));
    }
    assert!(!f4.periph.usart[0].inject_rx(99, &mut f4.periph.nvic));
    assert_ne!(f4.bus_read32(U1) & (1 << 3), 0); // ORE
    assert!(f4.periph.nvic.is_pending(37));
    // Drain FIFO
    for _ in 0..64 {
        let _ = f4.bus_read32(U1 + 0x04);
    }

    // 3. 9-bit frames (CR1.M bit 12)
    f4.events.clear();
    f4.bus_write32(U1 + 0x0C, 1 << 12);
    assert!(f4.periph.usart[0].inject_rx9(0x1AB, &mut f4.periph.nvic));
    assert_eq!(f4.bus_read32(U1 + 0x04), 0x1AB);
    f4.bus_write32(U1 + 0x04, 0x155);
    assert!(f4
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::UartTx && e.value == 0x155));

    // 4. CTSE | CTSIE flow control
    f4.events.clear();
    f4.periph.nvic.clear_pend(37);
    f4.bus_write32(U1 + 0x14, (1 << 9) | (1 << 10)); // CTSE | CTSIE
    f4.periph.usart[0].set_cts(true, &mut f4.periph.nvic, &mut f4.events, 0);
    assert_ne!(f4.bus_read32(U1) & (1 << 9), 0); // CTS flag
    assert!(f4.periph.nvic.is_pending(37));
    f4.bus_write32(U1 + 0x04, b'X' as u32);
    f4.bus_write32(U1 + 0x04, b'Y' as u32);
    assert!(f4
        .events
        .as_slice()
        .iter()
        .all(|e| e.kind != EventKind::UartTx));
    assert_eq!(f4.periph.usart[0].pending_tx.len(), 2);
    f4.periph.usart[0].set_cts(false, &mut f4.periph.nvic, &mut f4.events, 1);
    let tx: Vec<u32> = f4
        .events
        .as_slice()
        .iter()
        .filter(|e| e.kind == EventKind::UartTx)
        .map(|e| e.value)
        .collect();
    assert_eq!(tx, vec![b'X' as u32, b'Y' as u32]);

    // 5. Baud rate calculation (OVER8=0 and OVER8=1)
    f4.bus_write32(U1 + 0x0C, 0); // OVER8=0
    f4.bus_write32(U1 + 0x08, 0x02D9); // 729 -> 84MHz / 729 = 115226
    assert_eq!(f4.periph.usart[0].baud_rate(84_000_000), 115_226);
    f4.bus_write32(U1 + 0x0C, 1 << 15); // OVER8=1
    f4.bus_write32(U1 + 0x08, 0x05B2); // div = (0x5B0 >> 1) | 2 = 730 -> 168M/730 = 230136
    assert_eq!(f4.periph.usart[0].baud_rate(84_000_000), 230_136);
}

#[test]
fn i2c_strict_ev_state_machine_nack_10bit_pec_and_slave() {
    let mut f4 = stm32f4();
    const I2C1: u32 = 0x4000_5400;

    // 1. EV5 (START -> SB) -> EV6 (DR=0xA0 -> ADDR|TXE, TRA=1) -> SR1+SR2 clears ADDR -> EV8 (TXE|BTF)
    f4.bus_write32(I2C1 + 0x04, 1 << 9); // ITEVTEN
    f4.bus_write32(I2C1, (1 << 8) | 1); // START | PE
    assert_eq!(f4.bus_read32(I2C1 + 0x14) & 1, 1); // SB
    assert_eq!(f4.bus_read32(I2C1 + 0x18) & 0x03, 0x03); // MSL | BUSY
    f4.bus_write32(I2C1 + 0x10, 0xA0); // AT24C02 (0x50) write
    let sr1 = f4.bus_read32(I2C1 + 0x14);
    assert_ne!(sr1 & (1 << 1), 0); // ADDR
    assert_ne!(sr1 & (1 << 7), 0); // TXE
    let sr2 = f4.bus_read32(I2C1 + 0x18);
    assert_ne!(sr2 & (1 << 2), 0); // TRA
    assert_eq!(f4.bus_read32(I2C1 + 0x14) & (1 << 1), 0); // ADDR cleared
    f4.bus_write32(I2C1 + 0x10, 0x12);
    assert_ne!(f4.bus_read32(I2C1 + 0x14) & ((1 << 7) | (1 << 2)), 0); // TXE | BTF
    f4.bus_write32(I2C1, (1 << 9) | 1); // STOP

    // 2. strict_ack NACK on missing slave 0x22 -> AF + I2C1_ER IRQ (32)
    f4.periph.i2c1.strict_ack = true;
    f4.bus_write32(I2C1 + 0x04, (1 << 8) | (1 << 9)); // ITERREN | ITEVTEN
    f4.bus_write32(I2C1, (1 << 8) | 1); // START
    f4.bus_write32(I2C1 + 0x10, 0x44); // 0x22 << 1 (absent)
    assert_ne!(f4.bus_read32(I2C1 + 0x14) & (1 << 10), 0); // AF
    assert!(f4.periph.nvic.is_pending(32)); // I2C1_ER
    f4.bus_write32(I2C1 + 0x14, !(1 << 10)); // rc_w0 clear AF
    assert_eq!(f4.bus_read32(I2C1 + 0x14) & (1 << 10), 0);

    // AT24C02 (0x50) ACKs cleanly
    f4.bus_write32(I2C1, (1 << 8) | 1);
    f4.bus_write32(I2C1 + 0x10, 0xA0);
    assert_eq!(f4.bus_read32(I2C1 + 0x14) & (1 << 10), 0);
    assert_ne!(f4.bus_read32(I2C1 + 0x14) & (1 << 1), 0);
    f4.bus_write32(I2C1, (1 << 9) | 1);

    // 3. 10-bit addressing (0xF2, 0x34 -> 0x134)
    f4.bus_write32(I2C1, (1 << 8) | 1);
    f4.bus_write32(I2C1 + 0x10, 0xF2);
    assert_ne!(f4.bus_read32(I2C1 + 0x14) & (1 << 3), 0); // ADD10
    f4.bus_write32(I2C1 + 0x10, 0x34);
    assert_eq!(f4.periph.i2c1.target_addr, 0x134);
    assert_ne!(f4.bus_read32(I2C1 + 0x14) & (1 << 1), 0); // ADDR
    f4.bus_write32(I2C1, (1 << 9) | 1);

    // 4. SMBus CRC-8 PEC
    let crc8 = |bytes: &[u8]| -> u8 {
        let mut crc = 0u8;
        for &b in bytes {
            crc ^= b;
            for _ in 0..8 {
                crc = if (crc & 0x80) != 0 {
                    (crc << 1) ^ 0x07
                } else {
                    crc << 1
                };
            }
        }
        crc
    };
    f4.bus_write32(I2C1, (1 << 8) | (1 << 5) | 1); // START | ENPEC | PE
    f4.bus_write32(I2C1 + 0x10, 0xA0);
    f4.bus_write32(I2C1 + 0x10, 0x55);
    assert_eq!((f4.bus_read32(I2C1 + 0x18) >> 8) as u8, crc8(&[0xA0, 0x55]));

    // 5. Slave mode receive
    let mut f4 = stm32f4();
    f4.bus_write32(I2C1 + 0x08, 0x2A << 1); // OAR1
    f4.bus_write32(I2C1 + 0x04, 1 << 9); // ITEVTEN
    assert!(f4
        .periph
        .i2c1
        .inject_slave_rx(0x2A, &[0xDE, 0xAD], &mut f4.periph.nvic));
    let sr1 = f4.bus_read32(I2C1 + 0x14);
    assert_ne!(sr1 & (1 << 1), 0); // ADDR
    assert_ne!(sr1 & (1 << 6), 0); // RXNE
    assert_ne!(sr1 & (1 << 4), 0); // STOPF
    assert_eq!(f4.bus_read32(I2C1 + 0x18) & 0x01, 0); // MSL=0
    assert_eq!(f4.bus_read32(I2C1 + 0x10), 0xDE);
    assert_eq!(f4.bus_read32(I2C1 + 0x10), 0xAD);
}

#[test]
fn spi_hardware_crc_slave_mode_and_i2s_audio_streaming() {
    let mut f4 = stm32f4();
    const SPI1: u32 = 0x4001_3000;
    const SPI2: u32 = 0x4000_3800;
    const I2S2EXT: u32 = 0x4000_3400;

    // 1. SPI1 8-bit hardware CRC
    let crc8 = |bytes: &[u8], poly: u8| -> u8 {
        let mut crc = 0u8;
        for &b in bytes {
            crc ^= b;
            for _ in 0..8 {
                crc = if (crc & 0x80) != 0 {
                    (crc << 1) ^ poly
                } else {
                    crc << 1
                };
            }
        }
        crc
    };
    f4.bus_write32(SPI1 + 0x10, 0x07); // CRCPR
    f4.bus_write32(SPI1 + 0x04, 1 << 5); // CR2.ERRIE
    f4.bus_write32(SPI1, (1 << 13) | (1 << 6) | (1 << 2)); // CRCEN | SPE | MSTR
    f4.bus_write32(SPI1 + 0x0C, 0xA5);
    f4.bus_write32(SPI1 + 0x0C, 0x5A);
    assert_eq!(f4.bus_read32(SPI1 + 0x18) as u8, crc8(&[0xA5, 0x5A], 0x07));
    // Trigger CRC phase with mismatched RX CRC -> CRCERR + IRQ 35
    f4.periph.spi1.inject_rx(0x00);
    f4.bus_write32(SPI1, (1 << 13) | (1 << 12) | (1 << 6) | (1 << 2)); // CRCNEXT
    f4.bus_write32(SPI1 + 0x0C, 0x00);
    assert_ne!(f4.bus_read32(SPI1 + 0x08) & (1 << 4), 0); // CRCERR
    assert!(f4.periph.nvic.is_pending(35));
    f4.bus_write32(SPI1 + 0x08, 0); // clear CRCERR
    assert_eq!(f4.bus_read32(SPI1 + 0x08) & (1 << 4), 0);
    // Disable CRCEN resets TXCRCR/RXCRCR
    f4.bus_write32(SPI1, (1 << 6) | (1 << 2));
    assert_eq!(f4.bus_read32(SPI1 + 0x18), 0);
    assert_eq!(f4.bus_read32(SPI1 + 0x14), 0);

    // 2. SPI2 slave mode
    f4.bus_write32(SPI2 + 0x04, 1 << 6); // RXNEIE
    f4.bus_write32(SPI2, 1 << 6); // SPE=1, MSTR=0
    f4.bus_write32(SPI2 + 0x0C, 0x55); // preload TX
    let out = f4.periph.spi2.slave_transfer(0xAA, &mut f4.periph.nvic);
    assert_eq!(out, 0x55);
    assert_eq!(f4.bus_read32(SPI2 + 0x0C), 0xAA);
    assert!(f4.periph.nvic.is_pending(36));

    // 3. F4 I2S2 TX stereo + I2S2ext RX stereo
    f4.bus_write32(SPI2 + 0x1C, (1 << 11) | (1 << 10)); // I2SMOD | I2SE
    let ch0 = f4.bus_read32(SPI2 + 0x08) & (1 << 2);
    f4.bus_write32(SPI2 + 0x0C, 1000u16 as u32);
    let ch1 = f4.bus_read32(SPI2 + 0x08) & (1 << 2);
    assert_ne!(ch0, ch1);
    f4.bus_write32(SPI2 + 0x0C, (-1000i16 as u16) as u32);
    assert_eq!(f4.periph.spi2.take_i2s_tx_samples(), vec![1000, -1000]);

    f4.bus_write32(I2S2EXT + 0x1C, (1 << 11) | (1 << 10));
    f4.periph
        .i2s2ext
        .inject_i2s_rx(&[200, -200], &mut f4.periph.nvic);
    assert_eq!(f4.bus_read32(I2S2EXT + 0x0C) as u16 as i16, 200);
    assert_eq!(f4.bus_read32(I2S2EXT + 0x0C) as u16 as i16, -200);
}

#[test]
fn fsmc_configurable_tft_rs_and_nand_flash_ecc() {
    let mut f4 = stm32f4();
    const FSMC: u32 = 0xA000_0000;
    const NAND_DATA: u32 = 0x7000_0000;
    const NAND_CMD: u32 = 0x7001_0000;
    const NAND_ADDR: u32 = 0x7002_0000;

    // 1. Configurable TFT RS line preserved across reset
    f4.periph.fsmc.set_tft_rs_addr_line(10, true); // A10 in 16-bit mode -> 0x800
    assert_eq!(f4.periph.fsmc.tft_rs_mask, 0x800);
    f4.reset();
    assert_eq!(f4.periph.fsmc.tft_rs_mask, 0x800);

    // 2. NAND Read ID & Status
    f4.bus_write8(NAND_CMD, 0x90);
    f4.bus_write8(NAND_ADDR, 0x00);
    let id = [
        f4.bus_read8(NAND_DATA),
        f4.bus_read8(NAND_DATA),
        f4.bus_read8(NAND_DATA),
        f4.bus_read8(NAND_DATA),
    ];
    assert_eq!(id, [0xEC, 0xF1, 0x00, 0x95]);
    f4.bus_write8(NAND_CMD, 0x70);
    assert_eq!(f4.bus_read8(NAND_DATA), 0xE0);

    // 3. Program Page 2 with hardware ECC enabled, then read back and match ECCR2
    f4.bus_write32(FSMC + 0x60, 0x18 | (1 << 6)); // PCR2.ECCEN = 1
    f4.bus_write8(NAND_CMD, 0x80);
    f4.bus_write8(NAND_ADDR, 0x00);
    f4.bus_write8(NAND_ADDR, 0x00);
    f4.bus_write8(NAND_ADDR, 0x02); // page 2
    f4.bus_write8(NAND_ADDR, 0x00);
    for b in [0x11u8, 0x22, 0x33, 0x44] {
        f4.bus_write8(NAND_DATA, b);
    }
    f4.bus_write8(NAND_CMD, 0x10);
    let write_ecc = f4.bus_read32(FSMC + 0x74);
    assert_ne!(write_ecc, 0);

    // Reset ECCEN clears ECCR2
    f4.bus_write32(FSMC + 0x60, 0x18);
    assert_eq!(f4.bus_read32(FSMC + 0x74), 0);

    // Re-enable ECCEN and read back Page 2
    f4.bus_write32(FSMC + 0x60, 0x18 | (1 << 6));
    f4.bus_write8(NAND_CMD, 0x00);
    f4.bus_write8(NAND_ADDR, 0x00);
    f4.bus_write8(NAND_ADDR, 0x00);
    f4.bus_write8(NAND_ADDR, 0x02);
    f4.bus_write8(NAND_ADDR, 0x00);
    f4.bus_write8(NAND_CMD, 0x30);
    let read_back = [
        f4.bus_read8(NAND_DATA),
        f4.bus_read8(NAND_DATA),
        f4.bus_read8(NAND_DATA),
        f4.bus_read8(NAND_DATA),
    ];
    assert_eq!(read_back, [0x11, 0x22, 0x33, 0x44]);
    assert_eq!(f4.bus_read32(FSMC + 0x74), write_ecc);

    // 4. Block erase clears Page 2 back to 0xFF
    f4.bus_write8(NAND_CMD, 0x60);
    f4.bus_write8(NAND_ADDR, 0x00); // block 0
    f4.bus_write8(NAND_ADDR, 0x00);
    f4.bus_write8(NAND_CMD, 0xD0);
    f4.bus_write8(NAND_CMD, 0x00);
    f4.bus_write8(NAND_ADDR, 0x00);
    f4.bus_write8(NAND_ADDR, 0x00);
    f4.bus_write8(NAND_ADDR, 0x02);
    f4.bus_write8(NAND_ADDR, 0x00);
    f4.bus_write8(NAND_CMD, 0x30);
    assert_eq!(f4.bus_read8(NAND_DATA), 0xFF);

    // 5. Bank4 PCCARD registers
    f4.bus_write32(FSMC + 0xA8, 0x0403_0201); // PMEM4
    f4.bus_write32(FSMC + 0xB0, 0x0807_0605); // PIO4
    assert_eq!(f4.bus_read32(FSMC + 0xA8), 0x0403_0201);
    assert_eq!(f4.bus_read32(FSMC + 0xB0), 0x0807_0605);
}

#[test]
fn usb_otg_6ep_dma_host_channels_and_virtual_enumerator() {
    let mut f4 = stm32f4();
    const OTG_FS: u32 = 0x5000_0000;

    // 1. 6 IN/OUT endpoints, DIEPTXF5 (0x114), and DMA registers (reg 0x14)
    f4.bus_write32(OTG_FS + 0x114, 0x0100_0A00);
    assert_eq!(f4.bus_read32(OTG_FS + 0x114), 0x0100_0A00);

    // IN EP5 (0x9A0) DMA and TX FIFO (0x6000)
    f4.bus_write32(OTG_FS + 0x9A0 + 0x14, 0x2000_4000);
    assert_eq!(f4.bus_read32(OTG_FS + 0x9A0 + 0x14), 0x2000_4000);
    f4.bus_write32(OTG_FS + 0x9A0 + 0x10, 4); // tsiz = 4 bytes
    f4.bus_write32(OTG_FS + 0x9A0, 1 << 31); // EPENA
    f4.bus_write32(OTG_FS + 0x6000, 0x4433_2211);
    assert_eq!(
        f4.periph.usb_otg_fs.host_pop_tx_packet(),
        Some((5, vec![0x11, 0x22, 0x33, 0x44]))
    );
    assert_ne!(f4.bus_read32(OTG_FS + 0x818) & (1 << 5), 0); // DAINT IEPINT5

    // OUT EP5 (0xBA0) DMA and RX injection
    f4.bus_write32(OTG_FS + 0xBA0 + 0x14, 0x2000_5000);
    assert_eq!(f4.bus_read32(OTG_FS + 0xBA0 + 0x14), 0x2000_5000);
    f4.periph
        .usb_otg_fs
        .host_send_cdc_rx(5, &[0xDE, 0xAD], &mut f4.periph.nvic);
    assert_ne!(f4.bus_read32(OTG_FS + 0x818) & (1 << (16 + 5)), 0); // DAINT OEPINT5
    assert_eq!(f4.bus_read32(OTG_FS + 0x020) & 0x0F, 5); // GRXSTSP ep=5
    assert_eq!(f4.bus_read32(OTG_FS + 0x1000) & 0xFFFF, 0xADDE);

    // 2. Host mode port & channels
    assert_eq!(f4.bus_read32(OTG_FS + 0x404), 0xEA60); // HFIR reset default
    assert_eq!(f4.bus_read32(OTG_FS + 0x410), 0x0008_0100); // HPTXSTS
    f4.bus_write32(OTG_FS + 0x008, 1); // GINTMSK global enable
    f4.bus_write32(OTG_FS + 0x018, (1 << 24) | (1 << 25)); // HPRTINT | HCINT
    f4.periph
        .usb_otg_fs
        .connect_host_device(1, &mut f4.periph.nvic); // FS
    let hprt = f4.bus_read32(OTG_FS + 0x440);
    assert_ne!(hprt & (1 << 0), 0); // PCSTS
    assert_ne!(hprt & (1 << 1), 0); // PCDET
    assert_eq!((hprt >> 17) & 0x03, 1); // FS
    assert!(f4.periph.nvic.is_pending(67));

    // W1C PCDET & assert PRST enables port
    f4.bus_write32(OTG_FS + 0x440, (1 << 1) | (1 << 8));
    let hprt = f4.bus_read32(OTG_FS + 0x440);
    assert_eq!(hprt & (1 << 1), 0); // PCDET cleared
    assert_ne!(hprt & (1 << 2), 0); // PENA set
    assert_ne!(hprt & (1 << 3), 0); // PENCHNG set
                                    // Clear PRST and PENCHNG; PENA remains set
    f4.bus_write32(OTG_FS + 0x440, 1 << 3);
    let hprt = f4.bus_read32(OTG_FS + 0x440);
    assert_eq!(hprt & ((1 << 3) | (1 << 8)), 0);
    assert_ne!(hprt & (1 << 2), 0);

    // Host channel 3 transfer completes & auto-clears CHENA
    f4.bus_write32(OTG_FS + 0x560 + 0x10, 8); // HCTSIZ3
    f4.bus_write32(OTG_FS + 0x560 + 0x14, 0x2000_6000); // HCDMA3
    assert_eq!(f4.bus_read32(OTG_FS + 0x560 + 0x14), 0x2000_6000);
    f4.bus_write32(OTG_FS + 0x560, 1 << 31); // HCCHAR3.CHENA
    assert_eq!(f4.bus_read32(OTG_FS + 0x560) & (1 << 31), 0); // auto-cleared
    assert_eq!(f4.bus_read32(OTG_FS + 0x560 + 0x08) & 0x03, 0x03); // XFRC | CHH
    assert_ne!(f4.bus_read32(OTG_FS + 0x414) & (1 << 3), 0); // HAINT ch3
    assert_ne!(f4.bus_read32(OTG_FS + 0x014) & (1 << 25), 0); // GINTSTS.HCINT
    f4.bus_write32(OTG_FS + 0x560 + 0x08, 0x03); // W1C HCINT3
    assert_eq!(f4.bus_read32(OTG_FS + 0x414) & (1 << 3), 0);

    // 3. Virtual enumerator helpers
    f4.periph
        .usb_otg_fs
        .host_get_device_descriptor(18, &mut f4.periph.nvic);
    assert_eq!((f4.bus_read32(OTG_FS + 0x020) >> 17) & 0x0F, 6); // SETUP
    assert_eq!(f4.bus_read32(OTG_FS + 0x1000), 0x0100_0680);
    assert_eq!(f4.bus_read32(OTG_FS + 0x1000), 0x0012_0000);

    f4.periph
        .usb_otg_fs
        .host_set_address(7, &mut f4.periph.nvic);
    assert_eq!((f4.bus_read32(OTG_FS + 0x020) >> 17) & 0x0F, 6);
    assert_eq!(f4.bus_read32(OTG_FS + 0x1000), 0x0007_0500);
    assert_eq!(f4.bus_read32(OTG_FS + 0x1000), 0);

    f4.periph
        .usb_otg_fs
        .host_set_configuration(1, &mut f4.periph.nvic);
    assert_eq!((f4.bus_read32(OTG_FS + 0x020) >> 17) & 0x0F, 6);
    assert_eq!(f4.bus_read32(OTG_FS + 0x1000), 0x0001_0900);
    assert_eq!(f4.bus_read32(OTG_FS + 0x1000), 0);
}

#[test]
fn eth_checksum_offload_mac_filtering_and_ptp() {
    let mut f4 = stm32f4();
    const ETH: u32 = 0x4002_8000;
    const TX_DESC: u32 = 0x2000_2000;
    const TX_BUF: u32 = 0x2000_2100;
    const RX_DESC: u32 = 0x2000_2200;
    const RX_BUF: u32 = 0x2000_2300;

    // 1. IEEE 1588 PTP init & update (digital rollover TSCTRLSSR=1)
    f4.bus_write32(ETH + 0x0710, 100); // PTPTSHUR
    f4.bus_write32(ETH + 0x0714, 900_000_000); // PTPTSLUR
    f4.bus_write32(ETH + 0x0700, (1 << 9) | (1 << 2) | 1); // TSCTRLSSR | TSSTI | TSE
    assert_eq!(f4.bus_read32(ETH + 0x0700) & (1 << 2), 0); // TSSTI auto-cleared
    assert_eq!(f4.bus_read32(ETH + 0x0708), 100);
    assert_eq!(f4.bus_read32(ETH + 0x070C), 900_000_000);

    // Add 1s + 200ms -> 102s + 100ms
    f4.bus_write32(ETH + 0x0710, 1);
    f4.bus_write32(ETH + 0x0714, 200_000_000);
    f4.bus_write32(ETH + 0x0700, (1 << 9) | (1 << 3) | 1); // TSSTU
    assert_eq!(f4.bus_read32(ETH + 0x0700) & (1 << 3), 0); // TSSTU auto-cleared
    assert_eq!(f4.bus_read32(ETH + 0x0708), 102);
    assert_eq!(f4.bus_read32(ETH + 0x070C), 100_000_000);

    // 2. TX checksum offload (IPv4 + UDP) via TDES0.CIC = 3
    let mut pkt = [0u8; 14 + 20 + 8 + 4];
    // Ethernet header
    pkt[0..6].copy_from_slice(&[0xFF; 6]);
    pkt[6..12].copy_from_slice(&[0x00, 0x80, 0xE1, 0x01, 0x02, 0x03]);
    pkt[12..14].copy_from_slice(&[0x08, 0x00]); // IPv4
                                                // IPv4 header (total len = 32, proto = 17 UDP)
    pkt[14] = 0x45;
    pkt[16..18].copy_from_slice(&32u16.to_be_bytes());
    pkt[22] = 64;
    pkt[23] = 17;
    pkt[26..30].copy_from_slice(&[192, 168, 1, 10]);
    pkt[30..34].copy_from_slice(&[192, 168, 1, 20]);
    // UDP header (len = 12) + 4B payload
    pkt[34..36].copy_from_slice(&1234u16.to_be_bytes());
    pkt[36..38].copy_from_slice(&5678u16.to_be_bytes());
    pkt[38..40].copy_from_slice(&12u16.to_be_bytes());
    pkt[42..46].copy_from_slice(&[0xDE, 0xAD, 0xBE, 0xEF]);

    for (i, &b) in pkt.iter().enumerate() {
        f4.bus_write8(TX_BUF + i as u32, b);
    }
    // TDES0: OWN (31) | CIC=3 (23:22) | TER (21)
    f4.bus_write32(TX_DESC, (1 << 31) | (3 << 22) | (1 << 21));
    f4.bus_write32(TX_DESC + 4, pkt.len() as u32);
    f4.bus_write32(TX_DESC + 8, TX_BUF);
    f4.bus_write32(ETH + 0x1010, TX_DESC); // DMATDLAR
    f4.bus_write32(ETH, 1 << 3); // MACCR.TE
    f4.bus_write32(ETH + 0x1018, 1 << 13); // DMAOMR.ST
    f4.bus_write32(ETH + 0x1004, 1); // DMATPDR
    let sent = f4.periph.eth.tx_frames.pop_front().unwrap();
    let ip_ck = u16::from_be_bytes([sent[24], sent[25]]);
    let udp_ck = u16::from_be_bytes([sent[40], sent[41]]);
    assert_ne!(ip_ck, 0);
    assert_ne!(udp_ck, 0);
    // Verify IPv4 header checksum sums to 0xFFFF
    let mut sum = 0u32;
    let (chunks, _) = sent[14..34].as_chunks::<2>();
    for &chunk in chunks {
        sum += u16::from_be_bytes(chunk) as u32;
    }
    while (sum >> 16) != 0 {
        sum = (sum & 0xFFFF) + (sum >> 16);
    }
    assert_eq!(sum as u16, 0xFFFF);

    // 3. MAC address filtering: unicast MACA0, MACA1, broadcast BFD, multicast hash HM
    f4.bus_write32(ETH + 0x0044, 0x01E1_8000); // MACA0LR -> 00:80:E1:01
    f4.bus_write32(ETH + 0x0040, 0x0000_0302); // MACA0HR -> 02:03
    f4.bus_write32(ETH + 0x004C, 0x3322_11AA); // MACA1LR -> AA:11:22:33
    f4.bus_write32(ETH + 0x0048, (1 << 31) | 0x0000_5544); // MACA1HR AE=1 -> 44:55
    let mcast = [0x01u8, 0x00, 0x5E, 0x01, 0x02, 0x03];
    let idx = crate::periph::EthMac::multicast_hash_index(&mcast);
    if idx >= 32 {
        f4.bus_write32(ETH + 0x0008, 1 << (idx - 32));
    } else {
        f4.bus_write32(ETH + 0x000C, 1 << idx);
    }
    // BFD=1 (drop broadcast), HM=1 (multicast hash filter)
    f4.bus_write32(ETH + 0x0004, (1 << 5) | (1 << 2));

    let wrong_ucast = vec![
        0x02, 0x00, 0x00, 0x00, 0x00, 0x99, 0, 0, 0, 0, 0, 0, 0x08, 0x00,
    ];
    let bcast = vec![
        0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0, 0, 0, 0, 0, 0, 0x08, 0x00,
    ];
    let maca1 = vec![
        0xAA, 0x11, 0x22, 0x33, 0x44, 0x55, 0, 0, 0, 0, 0, 0, 0x08, 0x00,
    ];
    let good_mcast = vec![
        0x01, 0x00, 0x5E, 0x01, 0x02, 0x03, 0, 0, 0, 0, 0, 0, 0x08, 0x00,
    ];
    assert!(!f4.periph.eth.frame_passes_filter(&wrong_ucast));
    assert!(!f4.periph.eth.frame_passes_filter(&bcast));
    assert!(f4.periph.eth.frame_passes_filter(&maca1));
    assert!(f4.periph.eth.frame_passes_filter(&good_mcast));

    // Push wrong_ucast ahead of maca1; RX ring must skip wrong_ucast and deliver maca1
    f4.periph.eth.inject_rx_frame(wrong_ucast);
    f4.periph.eth.inject_rx_frame(bcast);
    f4.periph.eth.inject_rx_frame(maca1);
    f4.bus_write32(RX_DESC, 1 << 31); // OWN
    f4.bus_write32(RX_DESC + 4, (1 << 15) | 128); // RER | cap=128
    f4.bus_write32(RX_DESC + 8, RX_BUF);
    f4.bus_write32(ETH + 0x100C, RX_DESC); // DMARDLAR
    f4.bus_write32(ETH, 1 << 2); // MACCR.RE
    f4.bus_write32(ETH + 0x1018, 1 << 1); // DMAOMR.SR
    f4.bus_write32(ETH + 0x1008, 1); // DMARPDR
    assert_eq!(f4.bus_read32(RX_DESC) & (1 << 31), 0); // descriptor consumed by maca1
    assert_eq!(f4.bus_read8(RX_BUF), 0xAA);
    assert_eq!(f4.bus_read8(RX_BUF + 5), 0x55);
}

#[test]
fn sdio_dma2_multiblock_transfer_and_image_import_export() {
    let mut f4 = stm32f4();
    const SDIO: u32 = 0x4001_2C00;
    const SDIO_FIFO: u32 = SDIO + 0x80;
    const DMA2_S3: u32 = 0x4002_6400 + 0x10 + 3 * 0x18;
    const DMA2_S6: u32 = 0x4002_6400 + 0x10 + 6 * 0x18;
    const TX_BUF: u32 = 0x2000_3000;
    const RX_BUF: u32 = 0x2000_3800;

    // 1. Image import pads to 512B and clamps to [64KB, 16MB]
    f4.periph.sdio.load_image(vec![0xAB; 100]);
    assert_eq!(f4.periph.sdio.capacity_bytes(), 64 * 1024);
    assert_eq!(f4.periph.sdio.sector_count(), 128);
    let mut img = vec![0u8; 70 * 1024 + 17];
    img[0] = 0x5A;
    f4.periph.sdio.load_image(img);
    assert_eq!(f4.periph.sdio.capacity_bytes(), 70 * 1024 + 512);
    assert_eq!(f4.periph.sdio.export_image()[0], 0x5A);

    // 2. Multi-block (2 sectors = 1024B = 256 words) write via DMA2 Stream 6 (ch 4)
    for w in 0u32..256 {
        f4.bus_write32(TX_BUF + w * 4, 0x1000_0000 + w);
    }
    f4.bus_write32(SDIO + 0x08, 4); // LBA 4
    f4.bus_write32(SDIO + 0x28, 1024); // DLEN = 1024
    f4.bus_write32(SDIO + 0x0C, 25 | (1 << 10)); // CMD25 WRITE_MULTIPLE_BLOCK | CPSMEN
    f4.bus_write32(SDIO + 0x2C, (1 << 0) | (1 << 3)); // DTEN | DMAEN (host -> card)
                                                      // Configure DMA2 Stream 6: CH=4, M2P (DIR=1), MINC, PSIZE=32, MSIZE=32, EN
    f4.bus_write32(DMA2_S6 + 0x04, 256); // NDTR
    f4.bus_write32(DMA2_S6 + 0x08, SDIO_FIFO); // PAR
    f4.bus_write32(DMA2_S6 + 0x0C, TX_BUF); // M0AR
    f4.bus_write32(
        DMA2_S6,
        (4 << 25) | (2 << 13) | (2 << 11) | (1 << 10) | (1 << 6) | 1,
    );
    assert_eq!(f4.bus_read32(DMA2_S6 + 0x04), 0); // DMA completed
    assert_ne!(f4.bus_read32(SDIO + 0x34) & (1 << 8), 0); // STA_DATAEND
    let exported = f4.periph.sdio.export_image();
    let off = 4 * 512;
    assert_eq!(
        u32::from_le_bytes(exported[off..off + 4].try_into().unwrap()),
        0x1000_0000
    );
    assert_eq!(
        u32::from_le_bytes(exported[off + 1020..off + 1024].try_into().unwrap()),
        0x1000_00FF
    );

    // 3. Multi-block read back via DMA2 Stream 3 (ch 4)
    f4.bus_write32(SDIO + 0x38, 0xFFFF_FFFF); // ICR
    f4.bus_write32(SDIO + 0x08, 4); // LBA 4
    f4.bus_write32(SDIO + 0x28, 1024); // DLEN = 1024
    f4.bus_write32(SDIO + 0x0C, 18 | (1 << 10)); // CMD18 READ_MULTIPLE_BLOCK | CPSMEN
                                                 // Configure DMA2 Stream 3: CH=4, P2M (DIR=0), MINC, PSIZE=32, MSIZE=32, EN
    f4.bus_write32(DMA2_S3 + 0x04, 256); // NDTR
    f4.bus_write32(DMA2_S3 + 0x08, SDIO_FIFO); // PAR
    f4.bus_write32(DMA2_S3 + 0x0C, RX_BUF); // M0AR
    f4.bus_write32(DMA2_S3, (4 << 25) | (2 << 13) | (2 << 11) | (1 << 10) | 1);
    // Start SDIO read AFTER arming DMA2 Stream 3
    f4.bus_write32(SDIO + 0x2C, (1 << 0) | (1 << 1) | (1 << 3)); // DTEN | DTDIR | DMAEN
    assert_eq!(f4.bus_read32(DMA2_S3 + 0x04), 0); // DMA completed
    assert_ne!(f4.bus_read32(SDIO + 0x34) & (1 << 8), 0); // STA_DATAEND
    assert_eq!(f4.bus_read32(RX_BUF), 0x1000_0000);
    assert_eq!(f4.bus_read32(RX_BUF + 1020), 0x1000_00FF);
}

#[test]
fn can_can2sb_shared_filters_busoff_and_dcmi_crop_dma2() {
    let mut f4 = stm32f4();
    const CAN1: u32 = 0x4000_6400;
    const CAN2: u32 = 0x4000_6800;
    const DCMI: u32 = 0x5005_0000;
    const DMA2_S1: u32 = 0x4002_6400 + 0x10 + 0x18;
    const IMG_BUF: u32 = 0x2000_4000;

    // 1. FMR.CAN2SB = 14 shared filter split: bank 0 for CAN1 (0x100), bank 14 for CAN2 (0x200)
    f4.bus_write32(CAN1, 0); // leave sleep
    f4.bus_write32(CAN2, 0);
    f4.bus_write32(CAN1 + 0x200, (14 << 8) | 1); // FINIT | CAN2SB=14
    f4.bus_write32(CAN1 + 0x20C, (1 << 0) | (1 << 14)); // FS1R 32-bit
    f4.bus_write32(CAN1 + 0x240, 0x100 << 21); // bank 0 FR1
    f4.bus_write32(CAN1 + 0x244, 0x7FF << 21); // bank 0 FR2
    f4.bus_write32(CAN1 + 0x240 + 14 * 8, 0x200 << 21); // bank 14 FR1
    f4.bus_write32(CAN1 + 0x240 + 14 * 8 + 4, 0x7FF << 21); // bank 14 FR2
    f4.bus_write32(CAN1 + 0x21C, (1 << 0) | (1 << 14)); // FA1R
    f4.bus_write32(CAN1 + 0x200, 14 << 8); // clear FINIT

    f4.bus_write32(CAN1 + 0x184, 4); // DLC=4
    f4.bus_write32(CAN1 + 0x188, 0xAABB_CCDD);
    f4.bus_write32(CAN1 + 0x180, (0x200 << 21) | 1); // TXRQ STID 0x200
    assert_eq!(f4.bus_read32(CAN2 + 0x0C) & 3, 1); // CAN2 FIFO0 received STID 0x200
    assert_eq!(f4.bus_read32(CAN2 + 0x1B8), 0xAABB_CCDD);

    // CAN1 itself rejects STID 0x200 (belongs to bank 14 >= CAN2SB) and accepts 0x100
    f4.bus_write32(CAN1 + 0x1C, 1 << 30); // loopback
    f4.bus_write32(CAN1 + 0x180, (0x200 << 21) | 1);
    assert_eq!(f4.bus_read32(CAN1 + 0x0C) & 3, 0);
    f4.bus_write32(CAN1 + 0x180, (0x100 << 21) | 1);
    assert_eq!(f4.bus_read32(CAN1 + 0x0C) & 3, 1);

    // 2. CAN error counters -> EWGF / EPVF / BOFF + err_irq (22) + ABOM recovery
    f4.bus_write32(CAN1 + 0x14, (1 << 15) | (1 << 10) | (1 << 9) | (1 << 8));
    f4.periph.can1.record_tx_error(100, 3, &mut f4.periph.nvic);
    assert_eq!(f4.periph.can1.tec(), 100);
    assert_ne!(f4.bus_read32(CAN1 + 0x18) & 1, 0); // EWGF
    assert!(f4.periph.nvic.is_pending(22));
    f4.periph.nvic.clear_pend(22);
    f4.periph.can1.record_tx_error(40, 3, &mut f4.periph.nvic);
    assert_ne!(f4.bus_read32(CAN1 + 0x18) & 2, 0); // EPVF
    f4.periph.can1.record_tx_error(120, 3, &mut f4.periph.nvic);
    assert!(f4.periph.can1.is_bus_off());
    assert_ne!(f4.bus_read32(CAN1 + 0x18) & 4, 0); // BOFF

    // TX blocked while Bus-Off without ABOM
    f4.bus_write32(CAN1 + 0x08, 1); // clear RQCP0/TXOK0/TERR0
    f4.bus_write32(CAN1 + 0x180, (0x100 << 21) | 1);
    assert_eq!(f4.bus_read32(CAN1 + 0x08) & (1 << 1), 0); // TXOK0 == 0
    assert_ne!(f4.bus_read32(CAN1 + 0x08) & (1 << 3), 0); // TERR0 == 1

    // Enable ABOM (MCR bit 6) -> auto-recovers on next TX
    f4.bus_write32(CAN1, 1 << 6);
    f4.bus_write32(CAN1 + 0x180, (0x100 << 21) | 1);
    assert!(!f4.periph.can1.is_bus_off());
    assert_ne!(f4.bus_read32(CAN1 + 0x08) & (1 << 1), 0); // TXOK0 == 1

    // 3. DCMI 2x2 crop of a 4x4 RGB565 image streamed via DMA2 Stream 1 (ch 1)
    let pixels: Vec<u16> = (0..16).map(|i| 0x1000 + i).collect();
    // 8-bit EDM=0 -> 2 PCLKs/px: start (1,1) => HOFFCNT=2, VST=1; size 2x2 => CAPCNT=3, VLINE=1
    f4.bus_write32(DCMI + 0x20, (1 << 16) | 2); // CWSTRT
    f4.bus_write32(DCMI + 0x24, (1 << 16) | 3); // CWSIZE
    f4.bus_write32(DCMI, (1 << 14) | (1 << 2)); // ENABLE | CROP
                                                // Arm DMA2 Stream 1: CH=1, P2M (DIR=0), MINC, PSIZE=32, MSIZE=32, EN
    f4.bus_write32(DMA2_S1 + 0x04, 2); // 2 words (4 pixels)
    f4.bus_write32(DMA2_S1 + 0x08, DCMI + 0x28); // DR
    f4.bus_write32(DMA2_S1 + 0x0C, IMG_BUF);
    f4.bus_write32(DMA2_S1, (1 << 25) | (2 << 13) | (2 << 11) | (1 << 10) | 1);
    f4.dcmi_inject_rgb565(4, 4, &pixels);
    assert_eq!(f4.bus_read32(DMA2_S1 + 0x04), 0); // DMA drained all 2 words
                                                  // Cropped rows: (1,1)=0x1005, (2,1)=0x1006, (1,2)=0x1009, (2,2)=0x100A
    assert_eq!(f4.bus_read32(IMG_BUF), 0x1006_1005);
    assert_eq!(f4.bus_read32(IMG_BUF + 4), 0x100A_1009);
}

#[test]
fn stm32f401_and_f411_black_pill_profiles_and_idcodes() {
    let mut f401 = ArmCmMcu::with_profile(&crate::profiles::PROFILE_STM32F401CCU6);
    assert_eq!(f401.profile.default_clock_hz, 84_000_000);
    assert_eq!(f401.flash.len(), 256 * 1024);
    assert_eq!(f401.sram.len(), 64 * 1024);
    assert_eq!(f401.ccm.len(), 0);
    assert!(!f401.periph.has_fsmc);
    assert_eq!(f401.periph.dbgmcu.idcode(), 0x1000_6423);
    assert_eq!(f401.bus_read32(0xE004_2000), 0x1000_6423);

    let mut f411 = ArmCmMcu::with_profile(&crate::profiles::PROFILE_STM32F411CEU6);
    assert_eq!(f411.profile.default_clock_hz, 100_000_000);
    assert_eq!(f411.flash.len(), 512 * 1024);
    assert_eq!(f411.sram.len(), 128 * 1024);
    assert_eq!(f411.ccm.len(), 0);
    assert!(!f411.periph.has_fsmc);
    assert_eq!(f411.periph.dbgmcu.idcode(), 0x1000_6431);
    f411.reset();
    assert_eq!(f411.bus_read32(0xE004_2000), 0x1000_6431);
}

#[test]
fn caps_mask_per_profile() {
    use crate::periph::caps::*;
    assert_eq!(
        PROFILE_STM32F407ZET6.features,
        ArchFeatures::ArmCm(ArmCmFeatures {
            has_fpu: true,
            has_dma: true,
            has_ccm_ram: true,
            has_iwdg: true,
            caps: CAP_ETH
                | CAP_DCMI
                | CAP_CAN
                | CAP_RNG
                | CAP_OTG_HS
                | CAP_FSMC
                | CAP_P2P
                | CAP_TIM15_17
                | CAP_SPI4
                | CAP_SPI5
                | CAP_I2C4
                | CAP_I2C5
                | CAP_USBPD
                | CAP_LSE
                | CAP_CSS,
        })
    );
    let f401 = crate::profiles::PROFILE_STM32F401CCU6;
    let f411 = crate::profiles::PROFILE_STM32F411CEU6;
    let superset =
        CAP_TIM15_17 | CAP_SPI4 | CAP_SPI5 | CAP_I2C4 | CAP_I2C5 | CAP_USBPD | CAP_LSE | CAP_CSS;
    for p in [f401, f411] {
        match p.features {
            ArchFeatures::ArmCm(f) => assert_eq!(f.caps, superset),
            _ => panic!("expected arm-cm"),
        }
    }
    match PROFILE_STM32F103C8T6.features {
        ArchFeatures::ArmCm(f) => assert_eq!(f.caps, CAP_LSE | CAP_CSS),
        _ => panic!("expected arm-cm"),
    }
    match crate::profiles::PROFILE_STM32F103ZET6.features {
        ArchFeatures::ArmCm(f) => assert_eq!(f.caps, CAP_LSE | CAP_CSS),
        _ => panic!("expected arm-cm"),
    }
    match PROFILE_STM32F030.features {
        ArchFeatures::ArmCm(f) => assert_eq!(f.caps, 0),
        _ => panic!("expected arm-cm"),
    }
    match crate::profiles::PROFILE_STM32C031C6T6.features {
        ArchFeatures::ArmCm(f) => assert_eq!(f.caps, CAP_LSE),
        _ => panic!("expected arm-cm"),
    }
    match crate::profiles::PROFILE_STM32G071RBT6.features {
        ArchFeatures::ArmCm(f) => {
            assert_eq!(f.caps, CAP_LSE | CAP_CSS | CAP_USBPD | CAP_TIM15_17)
        }
        _ => panic!("expected arm-cm"),
    }
    match crate::profiles::PROFILE_STM32L476RGT6.features {
        ArchFeatures::ArmCm(f) => {
            assert_eq!(f.caps, CAP_RNG | CAP_CAN | CAP_LSE | CAP_CSS | CAP_TIM15_17)
        }
        _ => panic!("expected arm-cm"),
    }
    match crate::profiles::PROFILE_STM32H743VIT6.features {
        ArchFeatures::ArmCm(f) => {
            assert_eq!(
                f.caps,
                CAP_ETH
                    | CAP_DCMI
                    | CAP_CAN
                    | CAP_RNG
                    | CAP_OTG_HS
                    | CAP_TIM15_17
                    | CAP_LSE
                    | CAP_CSS
            );
            assert_eq!(f.caps & CAP_FSMC, 0, "H7 has no mapped FSMC/FMC");
        }
        _ => panic!("expected arm-cm"),
    }
    match crate::profiles::PROFILE_STM32WB55RGV6.features {
        ArchFeatures::ArmCm(f) => {
            assert_eq!(f.caps, CAP_RNG | CAP_LSE | CAP_CSS | CAP_TIM15_17)
        }
        _ => panic!("expected arm-cm"),
    }
}

#[test]
fn stm32f0_vtor_is_raz_wi_and_vectors_stay_at_flash_base() {
    // F0 (Cortex-M0): SCB.VTOR is RAZ/WI and exception vectors remain at 0x0800_0000
    let mut f0 = stm32f0();
    assert_eq!(f0.bus_read32(0xE000_ED08), 0);
    f0.bus_write32(0xE000_ED08, 0x0800_1000);
    assert_eq!(f0.bus_read32(0xE000_ED08), 0);
    assert_eq!(f0.periph.scb.vtor, 0x0800_0000);
    f0.flash[0..4].copy_from_slice(&0x2000_1FF0u32.to_le_bytes());
    f0.flash[15 * 4..15 * 4 + 4].copy_from_slice(&0x0800_0201u32.to_le_bytes());
    f0.flash[0x1000 + 15 * 4..0x1000 + 15 * 4 + 4].copy_from_slice(&0x0800_1201u32.to_le_bytes());
    f0.regs.set_sp(0x2000_1FF0);
    f0.periph.scb.pend_systick();
    assert!(crate::thumb::check_and_enter_exception(&mut f0));
    assert_eq!(f0.regs.pc(), 0x0800_0200);

    // C0/G0 (Cortex-M0+): SCB.VTOR is writable and redirects exception vectors
    for profile in [
        &crate::profiles::PROFILE_STM32C031C6T6,
        &crate::profiles::PROFILE_STM32G071RBT6,
    ] {
        let mut m = ArmCmMcu::with_profile(profile);
        assert_eq!(m.bus_read32(0xE000_ED08), 0x0800_0000);
        m.bus_write32(0xE000_ED08, 0x0800_1000);
        assert_eq!(m.bus_read32(0xE000_ED08), 0x0800_1000);
        m.flash[15 * 4..15 * 4 + 4].copy_from_slice(&0x0800_0201u32.to_le_bytes());
        m.flash[0x1000 + 15 * 4..0x1000 + 15 * 4 + 4]
            .copy_from_slice(&0x0800_1201u32.to_le_bytes());
        m.regs.set_sp(0x2000_2000);
        m.periph.scb.pend_systick();
        assert!(crate::thumb::check_and_enter_exception(&mut m));
        assert_eq!(m.regs.pc(), 0x0800_1200, "{}", profile.id);
    }
}

#[test]
fn all_stm32_profiles_caps_fpu_and_mmio_consistency() {
    use crate::periph::caps::*;
    for profile in crate::profiles::ARM_CM_PROFILES {
        let mut mcu = ArmCmMcu::with_profile(profile);
        let features = match profile.features {
            ArchFeatures::ArmCm(f) => f,
            _ => panic!("expected arm-cm"),
        };
        assert_eq!(
            features.has_fpu,
            mcu.periph.variant.has_fpu(),
            "{}: has_fpu mismatch",
            profile.id
        );
        assert_eq!(mcu.periph.caps, features.caps, "{}", profile.id);
        if features.has_fpu {
            assert_eq!(mcu.bus_read32(0xE000_EF40), 0x1011_0021, "{}", profile.id);
            assert_eq!(mcu.bus_read32(0xE000_EF44), 0x1100_0011, "{}", profile.id);
            assert_eq!(mcu.bus_read32(0xE000_EF48), 0x0000_0000, "{}", profile.id);
            assert_eq!(mcu.bus_read32(0xE000_ED90), 0x0000_0800, "{}", profile.id);
        } else {
            assert_eq!(mcu.bus_read32(0xE000_EF40), 0, "{}", profile.id);
            assert_eq!(mcu.bus_read32(0xE000_ED90), 0, "{}", profile.id);
        }
        if profile.id == "stm32h743vit6" {
            assert_eq!(features.caps & CAP_FSMC, 0);
            assert_eq!(mcu.bus_read32(0xA000_0000), 0);
            assert!(!mcu.periph.has_fsmc);
        }
    }
}

#[test]
fn stm32c031_combined_gpio_exti_adc_usart_tim_dma() {
    let mut c0 = ArmCmMcu::with_profile(&crate::profiles::PROFILE_STM32C031C6T6);
    c0.bus_write32(0x5000_0000, 1); // PA0 output
    c0.bus_write32(0x5000_0014, 1);
    assert_eq!(c0.bus_read32(0x5000_0010) & 1, 1);
    // EXTI @ 0x4002_1800 SWIER (Pulse unified register map: 0x00=IMR, 0x10=SWIER, 0x14=PR)
    c0.bus_write32(0x4002_1800, 1); // IMR
    c0.bus_write32(0x4002_1810, 1); // SWIER
    assert_ne!(c0.bus_read32(0x4002_1814) & 1, 0); // PR
                                                   // ADC1 v2 CHSELR=ch2
    c0.periph.adc1.set_channel_mv(2, 1650);
    c0.bus_write32(0x4001_2428, 1 << 2);
    c0.bus_write32(0x4001_2408, 1 | (1 << 2)); // ADEN | ADSTART
    let dr = c0.bus_read32(0x4001_2440);
    assert!((dr as i32 - 2047).abs() <= 2, "unexpected ADC ch2 dr={dr}");
    // DMA1 M2M
    c0.bus_write32(0x2000_0100, 0xCAFE_1234);
    c0.bus_write32(0x4002_000C, 4); // CNDTR1
    c0.bus_write32(0x4002_0010, 0x2000_0100); // CPAR1
    c0.bus_write32(0x4002_0014, 0x2000_0200); // CMAR1
    c0.bus_write32(0x4002_0008, (1 << 14) | (1 << 7) | (1 << 6) | 1); // MEM2MEM|MINC|PINC|EN
    assert_eq!(c0.bus_read32(0x2000_0200), 0xCAFE_1234);
    // USART1 v2 TX + TIM3 IRQ16
    c0.events.clear();
    c0.bus_write32(0x4001_3828, b'C' as u32);
    assert!(c0
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::UartTx && e.value == b'C' as u32));
    c0.bus_write32(0x4000_042C, 9);
    c0.bus_write32(0x4000_040C, 1);
    c0.bus_write32(0x4000_0400, 1);
    c0.periph.sync_all(20);
    assert!(c0.periph.nvic.is_pending(16));
}

#[test]
fn stm32g071_combined_ucpd_dac_adc_tim15_uart_irq() {
    use crate::periph::usbpd::{STS_PD_READY, STS_TX_DONE};
    let mut g0 = ArmCmMcu::with_profile(&crate::profiles::PROFILE_STM32G071RBT6);
    g0.bus_write32(0x5000_0000, 1);
    g0.bus_write32(0x5000_0014, 1);
    assert_eq!(g0.bus_read32(0x5000_0010) & 1, 1);
    // DAC -> DOR1
    g0.bus_write32(0x4000_7400, 1);
    g0.bus_write32(0x4000_7408, 0x0AAA);
    assert_eq!(g0.bus_read32(0x4000_742C), 0x0AAA);
    // ADC ch1
    g0.periph.adc1.set_channel_mv(1, 3300);
    g0.bus_write32(0x4001_2428, 1 << 1);
    g0.bus_write32(0x4001_2408, 1 | (1 << 2));
    assert!(g0.bus_read32(0x4001_2440) >= 4090);
    // UCPD1 IRQ 8
    g0.bus_write32(0x4000_A024, STS_PD_READY | STS_TX_DONE);
    g0.bus_write32(0x4000_A014, 1);
    assert!(g0.periph.nvic.is_pending(8));
    // TIM15 IRQ 20
    g0.bus_write32(0x4001_402C, 9);
    g0.bus_write32(0x4001_400C, 1);
    g0.bus_write32(0x4001_4000, 1);
    g0.periph.sync_all(20);
    assert!(g0.periph.nvic.is_pending(20));
    // USART1 TX
    g0.events.clear();
    g0.bus_write32(0x4001_3828, b'G' as u32);
    assert!(g0
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::UartTx && e.value == b'G' as u32));
}

#[test]
fn stm32l476_combined_fpu_sram2_lpuart_can_rng_tim15_mpu() {
    let mut l4 = ArmCmMcu::with_profile(&crate::profiles::PROFILE_STM32L476RGT6);
    l4.bus_write32(0xE000_ED88, 0x00F0_0000);
    assert!(l4.periph.scb.fpu_enabled());
    // MPU enabled on L4
    l4.bus_write32(0xE000_ED98, 0);
    l4.bus_write32(0xE000_ED9C, 0x1000_0000);
    l4.bus_write32(0xE000_EDA0, (0b011 << 24) | (11 << 1) | 1);
    l4.bus_write32(0xE000_ED94, (1 << 2) | 1);
    assert!(l4.periph.mpu.is_enabled());
    // SRAM2
    l4.bus_write32(0x1000_0000, 0x55AA_33CC);
    assert_eq!(l4.bus_read32(0x1000_0000), 0x55AA_33CC);
    // DWT reachable on L4
    l4.bus_write32(0xE000_EDFC, 1 << 24);
    assert_ne!(l4.bus_read32(0xE000_EDFC) & (1 << 24), 0);
    // CAN1 @ 0x4000_6400 loopback
    const CAN1: u32 = 0x4000_6400;
    l4.bus_write32(CAN1 + 0x200, 1);
    l4.bus_write32(CAN1 + 0x20C, 1);
    l4.bus_write32(CAN1 + 0x21C, 1);
    l4.bus_write32(CAN1 + 0x200, 0);
    l4.bus_write32(CAN1 + 0x00C, 0);
    l4.bus_write32(CAN1 + 0x1C, 1 << 30); // BTR LBKM
    l4.bus_write32(CAN1 + 0x184, 2);
    l4.bus_write32(CAN1 + 0x188, 0xBEEF);
    l4.bus_write32(CAN1 + 0x180, (0x123 << 21) | 1);
    assert_eq!(l4.bus_read32(CAN1 + 0x0C) & 3, 1);
    // RNG + LPUART1 + TIM15 IRQ24 + ADC v2 ch3
    l4.bus_write32(0x5006_0800, 1 << 2);
    assert_eq!(l4.bus_read32(0x5006_0804) & 1, 1);
    l4.periph.adc1.set_channel_mv(3, 1650);
    l4.bus_write32(0x5004_0028, 1 << 3);
    l4.bus_write32(0x5004_0008, 1 | (1 << 2));
    assert!((l4.bus_read32(0x5004_0040) as i32 - 2047).abs() <= 2);
    l4.events.clear();
    l4.bus_write32(0x4000_8028, b'L' as u32);
    assert!(l4
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::UartTx && e.value == b'L' as u32));
    l4.bus_write32(0x4001_402C, 9);
    l4.bus_write32(0x4001_400C, 1);
    l4.bus_write32(0x4001_4000, 1);
    l4.periph.sync_all(20);
    assert!(l4.periph.nvic.is_pending(24));
}

#[test]
fn stm32h743_combined_axi_itcm_eth_dcmi_sdio_fdcan_fpu() {
    let mut h7 = ArmCmMcu::with_profile(&crate::profiles::PROFILE_STM32H743VIT6);
    assert_eq!(h7.bus_read32(0xE000_EF40), 0x1011_0021);
    assert_eq!(h7.bus_read32(0xE000_EF48), 0); // MVFR2 = 0 (no FPv5-DP)
    h7.bus_write32(0xE000_ED88, 0x00F0_0000);
    assert!(h7.periph.scb.fpu_enabled());
    // AXI SRAM & ITCM
    h7.bus_write32(0x2400_0000, 0x1122_3344);
    assert_eq!(h7.bus_read32(0x2400_0000), 0x1122_3344);
    h7.bus_write32(0x0000_0000, 0xAABB_CCDD);
    assert_eq!(h7.bus_read32(0x0000_0000), 0xAABB_CCDD);
    // ETH MDIO
    h7.bus_write32(0x4002_8010, (2 << 6) | 1);
    assert_eq!(h7.bus_read32(0x4002_8014), 0x88E1);
    // DCMI snapshot capture
    h7.attach_camera_source(Box::new(pulse_core::camera::ColorBarCamera::new(8, 2)));
    h7.bus_write32(0x4802_0000, (1 << 14) | (1 << 1) | 1);
    let _px = h7.bus_read32(0x4802_0028);
    // SDMMC1 @ 0x5200_7000
    h7.bus_write32(0x5200_7008, 0);
    h7.bus_write32(0x5200_700C, 0x0400); // CMD0
    assert_ne!(h7.bus_read32(0x5200_7034) & (1 << 7), 0); // CMDSENT
                                                          // FDCAN1 @ 0x4000_A000
    h7.bus_write32(0x4000_A200, 1);
    h7.bus_write32(0x4000_A20C, 1);
    h7.bus_write32(0x4000_A21C, 1);
    h7.bus_write32(0x4000_A200, 0);
    h7.bus_write32(0x4000_A01C, 1 << 30);
    h7.bus_write32(0x4000_A184, 1);
    h7.bus_write32(0x4000_A188, 0x42);
    h7.bus_write32(0x4000_A180, (0x321 << 21) | 1);
    assert_eq!(h7.bus_read32(0x4000_A00C) & 3, 1);
    // RNG & unmapped FSMC
    h7.bus_write32(0x4802_1800, 1 << 2);
    assert_eq!(h7.bus_read32(0x4802_1804) & 1, 1);
    h7.bus_write32(0xA000_0000, 0xDEAD_BEEF);
    assert_eq!(h7.bus_read32(0xA000_0000), 0);
}

#[test]
fn stm32wb55_combined_ipcc_hsem_usbfs_lpuart_rng_fpu() {
    let mut wb = ArmCmMcu::with_profile(&crate::profiles::PROFILE_STM32WB55RGV6);
    wb.bus_write32(0xE000_ED88, 0x00F0_0000);
    assert!(wb.periph.scb.fpu_enabled());
    // HSEM lock/unlock IRQ46
    assert_ne!(wb.bus_read32(0x5800_1480) & (1 << 31), 0);
    wb.bus_write32(0x5800_1500, 1);
    wb.bus_write32(0x5800_1400, 4 << 8);
    assert!(wb.periph.nvic.is_pending(46));
    // IPCC virtual CPU2 ACK + IRQ44/45
    wb.bus_write32(0x5800_0C04, 0);
    wb.bus_write32(0x5800_0C00, 1 | (1 << 16));
    wb.bus_write32(0x5800_0C08, 1 << 16);
    assert!(wb.periph.nvic.is_pending(44));
    assert!(wb.periph.nvic.is_pending(45));
    // USB FS device @ 0x4000_6800 + virtual host pump path
    wb.attach_usb_host(Box::new(pulse_core::VirtualUsbHost::new_cdc_acm(
        1, 1, true,
    )));
    wb.bus_write32(0x4000_6840, 0x8000); // CTRM=1, FRES=0
    assert_ne!(wb.bus_read32(0x4000_6800) & 0x8000, 0); // CTR_RX SETUP received on EP0
                                                        // TIM16 IRQ 25 & TIM17 IRQ 26 (fits within irq_count=63)
    wb.bus_write32(0x4001_442C, 9);
    wb.bus_write32(0x4001_440C, 1);
    wb.bus_write32(0x4001_4400, 1);
    wb.bus_write32(0x4001_482C, 9);
    wb.bus_write32(0x4001_480C, 1);
    wb.bus_write32(0x4001_4800, 1);
    wb.periph.sync_all(20);
    assert!(wb.periph.nvic.is_pending(25));
    assert!(wb.periph.nvic.is_pending(26));
    // RNG & LPUART1
    wb.bus_write32(0x5800_1000, 1 << 2);
    assert_eq!(wb.bus_read32(0x5800_1004) & 1, 1);
    wb.events.clear();
    wb.bus_write32(0x4000_8028, b'W' as u32);
    assert!(wb
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::UartTx && e.value == b'W' as u32));
}

#[test]
fn f4_model_gating_unmapped_peripherals() {
    // F401/F411：真实硅片不存在的外设地址 → unmapped（读 0、写丢弃）
    for profile in [
        &crate::profiles::PROFILE_STM32F401CCU6,
        &crate::profiles::PROFILE_STM32F411CEU6,
    ] {
        let mut mcu = ArmCmMcu::with_profile(profile);
        for addr in [
            0x4002_8000u32, // ETH MACCR
            0x5005_0000,    // DCMI CR
            0x4000_6400,    // CAN1 MCR
            0x5006_0800,    // RNG CR
            0x4004_0000,    // USB OTG HS
            0xA000_0000,    // FSMC BCR1
        ] {
            mcu.bus_write32(addr, 0xDEAD_BEEF);
            assert_eq!(
                mcu.bus_read32(addr),
                0,
                "{profile:#?} addr {addr:#010x} should be unmapped"
            );
        }
    }
    // F407：同址活跃
    let mut f4 = stm32f4();
    f4.bus_write32(0x4002_8000, 0x0000_1234); // ETH MACCR
    assert_eq!(f4.bus_read32(0x4002_8000), 0x1234);
    f4.bus_write32(0x5006_0800, (1 << 2) | (1 << 3)); // RNGEN | IE
    assert_eq!(f4.bus_read32(0x5006_0804) & 1, 1); // DRDY
    assert_eq!(f4.bus_read32(0xA000_0000), 0x0000_30DB); // FSMC BCR1 复位值
}

#[test]
fn f4_tim15_16_17_up_cc_irqs() {
    let mut f4 = stm32f4();
    const TIM15: u32 = 0x4000_6C00;
    const TIM16: u32 = 0x4000_6D00;
    const TIM17: u32 = 0x4000_6E00;

    // TIM15：寄存器写读回 + UP 中断（IRQ76）
    f4.bus_write32(TIM15 + 0x2C, 99); // ARR
    f4.bus_write32(TIM15 + 0x18, (1 << 0) | (1 << 3)); // CCMR1: OC1PE 等
    f4.bus_write32(TIM15 + 0x34, 0x0001); // CCR1 写读回
    assert_eq!(f4.bus_read32(TIM15 + 0x34) & 0xFFFF, 1);
    f4.bus_write32(TIM15 + 0x0C, 0x0001); // DIER: UIE
    f4.bus_write32(TIM15, 1 << 0); // CR1 CEN
    f4.periph.sync_all(10_000_000); // 推进时间 → UP
    assert!(f4.periph.nvic.is_pending(76)); // TIM15 UP

    // TIM16/TIM17 UP → IRQ74/75
    f4.bus_write32(TIM16 + 0x0C, 0x0001); // DIER UIE
    f4.bus_write32(TIM16, 1 << 0); // CEN
    f4.bus_write32(TIM17 + 0x0C, 0x0001);
    f4.bus_write32(TIM17, 1 << 0);
    f4.periph.sync_all(20_000_000);
    assert!(f4.periph.nvic.is_pending(74));
    assert!(f4.periph.nvic.is_pending(75));

    // F401 上同址可用（CAP_TIM15_17 全 F4）
    let mut f401 = ArmCmMcu::with_profile(&crate::profiles::PROFILE_STM32F401CCU6);
    f401.bus_write32(TIM15 + 0x0C, 0x0001); // DIER UIE
    f401.bus_write32(TIM15, 1 << 0); // CEN
    f401.periph.sync_all(10_000_000);
    assert!(f401.periph.nvic.is_pending(76));
}

#[test]
fn rcc_lse_and_css_fallback() {
    // F401：LSEON → LSERDY 自动置位；LSEDRIVE/LSECS 保存
    let mut f401 = ArmCmMcu::with_profile(&crate::profiles::PROFILE_STM32F401CCU6);
    const RCC4: u32 = 0x4002_3800;
    f401.bus_write32(RCC4 + 0x70, 1 << 8); // BDCR LSEON
    let bdcr = f401.bus_read32(RCC4 + 0x70);
    assert_ne!(bdcr & (1 << 4), 0); // LSERDY
    f401.bus_write32(RCC4 + 0x70, (1 << 8) | (3 << 10) | (3 << 12)); // LSEON|LSEDRIVE|LSECS
    let bdcr = f401.bus_read32(RCC4 + 0x70);
    assert_eq!((bdcr >> 10) & 3, 3);
    assert_eq!((bdcr >> 12) & 3, 3);

    // F401：HSE 使能 → CSSM=3 → simulate_hse_loss → CSSD、HSERDY 清、SWS=HSI、IRQ2 pending
    f401.bus_write32(RCC4, 1 << 16); // CR HSEON（项目虚拟位：HSE=16/17）
    assert_ne!(f401.bus_read32(RCC4) & (1 << 17), 0); // HSERDY
    f401.bus_write32(RCC4, (1 << 16) | (3 << 21)); // + CSSM=3（虚拟位 CSSM=22:21）
    f401.simulate_hse_loss();
    let cr = f401.bus_read32(RCC4);
    assert_ne!(cr & (1 << 20), 0); // CSSD（虚拟位 bit20）
    assert_eq!(cr & (1 << 16), 0); // HSEON 清
    assert_eq!(cr & (1 << 17), 0); // HSERDY 清
    assert_eq!(f401.bus_read32(RCC4 + 0x08) & 0x03, 0); // CFGR SWS=HSI
    assert!(f401.periph.nvic.is_pending(2)); // CSSI（F401/F411 = IRQ2）
    assert_eq!(f401.clock_hz, 16_000_000); // F4 HSI 回退

    // F407：HSE 丢失但无 CSSI 向量（slot2=TSC）→ 仅锁存 CSSD
    let mut f4 = stm32f4();
    f4.bus_write32(RCC4, 1 << 16);
    f4.bus_write32(RCC4, (1 << 16) | (3 << 21));
    f4.simulate_hse_loss();
    let cr = f4.bus_read32(RCC4);
    assert_ne!(cr & (1 << 20), 0); // CSSD
    assert!(!f4.periph.nvic.is_pending(2)); // 无 CSSI pending

    // F1：CSSD + NSSI（虚拟位 bit23）锁存、无 pending；HSI 8MHz 回退
    let mut f1 = stm32f1();
    const RCC1: u32 = 0x4002_1000;
    f1.bus_write32(RCC1, 1 << 16); // HSEON
    f1.bus_write32(RCC1, (1 << 16) | (3 << 21)); // CSSM=3
    f1.simulate_hse_loss();
    let cr = f1.bus_read32(RCC1);
    assert_ne!(cr & (1 << 20), 0); // CSSD
    assert_ne!(cr & (1 << 23), 0); // NSSI（F1）
    assert!(!f1.periph.nvic.is_pending(2));
    assert_eq!(f1.clock_hz, 8_000_000); // F1 HSI

    // F030：无 CAP_LSE → LSEON 不置位 LSERDY
    let mut f0 = stm32f0();
    f0.bus_write32(0x4002_1020, 1 << 8); // F0 BDCR@RCC+0x20
    assert_eq!(f0.bus_read32(0x4002_1020) & (1 << 4), 0);
}

#[test]
fn eth_phy_full_registers() {
    let mut f4 = stm32f4();
    const ETH: u32 = 0x4002_8000;
    // MDIO 读：MACMIIAR = (reg << 6) | MB(1)，随后读 MACMIIDR@0x14
    let mdio_read = |mcu: &mut ArmCmMcu, reg: u32| -> u32 {
        mcu.bus_write32(ETH + 0x10, (reg << 6) | 1);
        mcu.bus_read32(ETH + 0x14)
    };
    assert_eq!(mdio_read(&mut f4, 0), 0x3140); // PHY_BSCR
    assert_eq!(mdio_read(&mut f4, 1), 0x782D); // BMSR（不变）
    assert_eq!(mdio_read(&mut f4, 2), 0x88E1); // PHYID1（Marvell 88E1112）
    assert_eq!(mdio_read(&mut f4, 3), 0x5112); // PHYID2
    assert_eq!(mdio_read(&mut f4, 4), 0x01E1); // ANAR
    assert_eq!(mdio_read(&mut f4, 5), 0x0330); // ANLPAR
    assert_eq!(mdio_read(&mut f4, 6), 0x0001); // ANER
    assert_eq!(mdio_read(&mut f4, 7), 0x0000); // MISC 保留 0
                                               // MDIO 写回读：MB=1 即触发执行——写数据到 MACMIIDR 后单次 write+MB
    f4.bus_write32(ETH + 0x14, 0xBEEF);
    f4.bus_write32(ETH + 0x10, (7 << 6) | (1 << 1) | 1); // reg7|write|MB
    assert_eq!(mdio_read(&mut f4, 7), 0xBEEF);
}

#[test]
fn dma1_p2p_stream_chaining() {
    let mut f4 = stm32f4();
    const DMA1: u32 = 0x4002_6000;
    const SRC: u32 = 0x2000_0000;
    const SCRATCH: u32 = 0x2000_2000;
    const DST: u32 = 0x2000_1000;
    f4.bus_write32(SRC, 0xDEAD_BEEF);
    f4.bus_write32(SRC + 4, 0x1234_5678);

    // 目标流 1：预配置（EN=0，M2M + MINC，2 字）
    f4.bus_write32(DMA1 + 0x2C, 2); // stream1 NDTR
    f4.bus_write32(DMA1 + 0x30, SRC); // stream1 PAR
    f4.bus_write32(DMA1 + 0x34, DST); // stream1 M0AR
                                      // stream1 CCR：M2M|PINC|MINC|PSIZE=word|MSIZE=word，EN=0
    f4.bus_write32(
        DMA1 + 0x28,
        (2 << 6) | (1 << 9) | (1 << 10) | (2 << 11) | (2 << 13),
    );

    // P2P 链接：stream0 TC → 自动启动 stream1（EN=bit4，目标=bits[3:0]）
    f4.bus_write32(DMA1 + 0xD0, 1 | (1 << 4));

    // 源流 0：M2M 2 字到 SCRATCH（非 DST——DST 数据只能来自 P2P 链），EN 0→1 触发执行
    f4.bus_write32(DMA1 + 0x14, 2); // stream0 NDTR
    f4.bus_write32(DMA1 + 0x18, SRC); // stream0 PAR
    f4.bus_write32(DMA1 + 0x1C, SCRATCH); // stream0 M0AR
                                          // CCR：M2M|PINC|MINC|PSIZE=word|MSIZE=word|EN → 同步执行（after_mmio_write）
    f4.bus_write32(
        DMA1 + 0x10,
        (2 << 6) | (1 << 9) | (1 << 10) | (2 << 11) | (2 << 13) | 1,
    );

    // 源流落地 SCRATCH
    assert_eq!(f4.bus_read32(SCRATCH), 0xDEAD_BEEF);
    // 目标流搬运完成（只有 P2P 链才可能）
    assert_eq!(f4.bus_read32(DST), 0xDEAD_BEEF);
    assert_eq!(f4.bus_read32(DST + 4), 0x1234_5678);
    // 目标流 1 无 HT/TC 中断挂起（dma1 stream1 → IRQ12）
    assert!(!f4.periph.nvic.is_pending(12));
    // 源流 0 TCIF 已置位（lisr bit5，st<4）
    assert_ne!(f4.periph.dma1_f4.lisr & 0x20, 0);

    // F401：P2P 偏移 unmapped（无 CAP_P2P）
    let mut f401 = ArmCmMcu::with_profile(&crate::profiles::PROFILE_STM32F401CCU6);
    assert_eq!(f401.bus_read32(DMA1 + 0xD0), 0);
    f401.bus_write32(DMA1 + 0xD0, 0x11);
    assert_eq!(f401.bus_read32(DMA1 + 0xD0), 0);
}

#[test]
fn dma_p2p_handoff_deadline_and_cycle_guard_in_accurate_mode() {
    use pulse_core::machine::McuCore;

    fn install_b_loop(mcu: &mut ArmCmMcu) {
        let base = mcu.profile.flash_base;
        mcu.flash[0..4].copy_from_slice(&0x2000_2000u32.to_le_bytes());
        mcu.flash[4..8].copy_from_slice(&(base + 0x101).to_le_bytes());
        mcu.flash[0x100..0x102].copy_from_slice(&0xE7FEu16.to_le_bytes());
        mcu.reset();
    }

    const DMA1: u32 = 0x4002_6000;
    const SRC: u32 = 0x2000_0000;
    const BUF1: u32 = 0x2000_0100;
    const BUF2: u32 = 0x2000_0200;
    const BUF3: u32 = 0x2000_0300;
    let cfg = (2u32 << 6) | (1 << 9) | (1 << 10) | (2 << 11) | (2 << 13); // M2M|PINC|MINC|word

    // 1. 三跳 DAG：stream0 → stream1 (quiet) → stream2 (NOTIFY_IRQ)，逐拍校验握手延迟
    let mut f4 = stm32f4();
    install_b_loop(&mut f4);
    f4.bus_write32(SRC, 0xCAFE_BABE);
    f4.bus_write32(SRC + 4, 0x0123_4567);
    f4.set_dma_cycle_accurate_timing(true);

    // stream1: BUF1 -> BUF2 (EN=0，待 P2P 自动启动)，TCIE=1 但静默
    f4.bus_write32(DMA1 + 0x2C, 2);
    f4.bus_write32(DMA1 + 0x30, BUF1);
    f4.bus_write32(DMA1 + 0x34, BUF2);
    f4.bus_write32(DMA1 + 0x28, cfg | (1 << 4));
    // stream2: BUF2 -> BUF3 (EN=0)，NOTIFY_IRQ
    f4.bus_write32(DMA1 + 0x44, 2);
    f4.bus_write32(DMA1 + 0x48, BUF2);
    f4.bus_write32(DMA1 + 0x4C, BUF3);
    f4.bus_write32(DMA1 + 0x40, cfg | (1 << 4));
    // P2P 链: stream0 -> stream1 (quiet) -> stream2 (NOTIFY_IRQ)
    f4.bus_write32(DMA1 + 0xD0, 1 | (1 << 4));
    f4.bus_write32(DMA1 + 0xD4, 2 | (1 << 4) | (1 << 5));
    // 启动 stream0: SRC -> BUF1
    f4.bus_write32(DMA1 + 0x14, 2);
    f4.bus_write32(DMA1 + 0x18, SRC);
    f4.bus_write32(DMA1 + 0x1C, BUF1);
    f4.bus_write32(DMA1 + 0x10, cfg | 1);

    // cycle 2: stream0 首元素落地，BUF2 仍空
    f4.run_cycles(2);
    assert_eq!(f4.bus_read32(BUF1), 0xCAFE_BABE);
    assert_eq!(f4.bus_read32(BUF2), 0);
    assert_eq!(f4.bus_read32(DMA1 + 0x28) & 1, 0); // stream1 尚未被自动使能
                                                   // cycle 4: stream0 完成并 TCIF，握手 deadline = 6，stream1 仍未启动
    f4.run_cycles(2);
    assert_ne!(f4.bus_read32(DMA1) & 0x20, 0); // TCIF0
    assert_eq!(f4.bus_read32(BUF1 + 4), 0x0123_4567);
    assert_eq!(f4.bus_read32(DMA1 + 0x28) & 1, 0);
    assert_eq!(f4.bus_read32(DMA1 + 0x2C), 2); // stream1 NDTR 未动
                                               // cycle 6: 握手到期 → stream1 EN 置位、快照启动，首元素定在 cycle 8
    f4.run_cycles(2);
    assert_eq!(f4.bus_read32(DMA1 + 0x28) & 1, 1);
    assert_eq!(f4.bus_read32(DMA1 + 0x2C), 2);
    assert_eq!(f4.bus_read32(BUF2), 0);
    // cycle 8 / 10: stream1 两元素落地并完成，握手 deadline = 12
    f4.run_cycles(2);
    assert_eq!(f4.bus_read32(BUF2), 0xCAFE_BABE);
    f4.run_cycles(2);
    assert_eq!(f4.bus_read32(BUF2 + 4), 0x0123_4567);
    assert_eq!(f4.periph.dma1_f4.p2p_last_hops, 2);
    assert!(!f4.periph.nvic.is_pending(12)); // stream1 quiet
    assert!(!f4.periph.nvic.is_pending(13)); // stream2 尚未启动
                                             // cycle 12: 握手到期 → stream2 启动；cycle 14/16 搬运完成并挂 IRQ13
    f4.run_cycles(2);
    assert_eq!(f4.bus_read32(DMA1 + 0x40) & 1, 1);
    assert_eq!(f4.bus_read32(BUF3), 0);
    f4.run_cycles(4);
    assert_eq!(f4.bus_read32(BUF3), 0xCAFE_BABE);
    assert_eq!(f4.bus_read32(BUF3 + 4), 0x0123_4567);
    assert!(!f4.periph.nvic.is_pending(12));
    assert!(f4.periph.nvic.is_pending(13)); // stream2 NOTIFY_IRQ

    // 2. 成环防护：stream0 (CIRC=1) -> stream1 -> stream0
    let mut f4c = stm32f4();
    install_b_loop(&mut f4c);
    f4c.bus_write32(SRC, 0xAAAA_5555);
    f4c.set_dma_cycle_accurate_timing(true);
    f4c.bus_write32(DMA1 + 0x2C, 1);
    f4c.bus_write32(DMA1 + 0x30, BUF1);
    f4c.bus_write32(DMA1 + 0x34, BUF2);
    f4c.bus_write32(DMA1 + 0x28, cfg);
    f4c.bus_write32(DMA1 + 0xD0, 1 | (1 << 4));
    f4c.bus_write32(DMA1 + 0xD4, 1 << 4); // 指向 stream0
    f4c.bus_write32(DMA1 + 0x14, 1);
    f4c.bus_write32(DMA1 + 0x18, SRC);
    f4c.bus_write32(DMA1 + 0x1C, BUF1);
    f4c.bus_write32(DMA1 + 0x10, cfg | (1 << 8) | 1); // CIRC=1 | EN=1
    f4c.run_cycles(12);
    assert!(f4c.periph.dma1_f4.p2p_cycle_aborted);
    assert_eq!(f4c.periph.dma1_f4.p2p_last_hops, 1);
    assert_eq!(f4c.bus_read32(BUF2), 0xAAAA_5555);
}

#[test]
fn dma1_p2p_multi_hop_dag_and_cycle_guard() {
    let mut f4 = stm32f4();
    const DMA1: u32 = 0x4002_6000;
    const SRC: u32 = 0x2000_0000;
    const BUF1: u32 = 0x2000_0100;
    const BUF2: u32 = 0x2000_0200;
    const BUF3: u32 = 0x2000_0300;
    f4.bus_write32(SRC, 0xCAFE_BABE);
    f4.bus_write32(SRC + 4, 0x0123_4567);

    let cfg = (2u32 << 6) | (1 << 9) | (1 << 10) | (2 << 11) | (2 << 13); // M2M|PINC|MINC|word
                                                                          // stream1: BUF1 -> BUF2, TCIE=1 (静默，不挂 IRQ12)
    f4.bus_write32(DMA1 + 0x2C, 2);
    f4.bus_write32(DMA1 + 0x30, BUF1);
    f4.bus_write32(DMA1 + 0x34, BUF2);
    f4.bus_write32(DMA1 + 0x28, cfg | (1 << 4));
    // stream2: BUF2 -> BUF3, TCIE=1 (NOTIFY_IRQ bit5=1，允许挂 IRQ13)
    f4.bus_write32(DMA1 + 0x44, 2);
    f4.bus_write32(DMA1 + 0x48, BUF2);
    f4.bus_write32(DMA1 + 0x4C, BUF3);
    f4.bus_write32(DMA1 + 0x40, cfg | (1 << 4));

    // P2P 链: stream0 -> stream1 (quiet) -> stream2 (NOTIFY_IRQ)
    f4.bus_write32(DMA1 + 0xD0, 1 | (1 << 4));
    f4.bus_write32(DMA1 + 0xD4, 2 | (1 << 4) | (1 << 5));

    // 启动 stream0: SRC -> BUF1
    f4.bus_write32(DMA1 + 0x14, 2);
    f4.bus_write32(DMA1 + 0x18, SRC);
    f4.bus_write32(DMA1 + 0x1C, BUF1);
    f4.bus_write32(DMA1 + 0x10, cfg | 1);

    assert_eq!(f4.bus_read32(BUF1), 0xCAFE_BABE);
    assert_eq!(f4.bus_read32(BUF2), 0xCAFE_BABE);
    assert_eq!(f4.bus_read32(BUF3), 0xCAFE_BABE);
    assert_eq!(f4.bus_read32(BUF3 + 4), 0x0123_4567);
    assert_eq!(f4.periph.dma1_f4.p2p_last_hops, 2);
    assert!(!f4.periph.dma1_f4.p2p_cycle_aborted);
    assert!(!f4.periph.nvic.is_pending(12)); // stream1 quiet
    assert!(f4.periph.nvic.is_pending(13)); // stream2 NOTIFY_IRQ

    // 成环防护：stream0 (CIRC=1) -> stream1 -> stream0
    let mut f4c = stm32f4();
    f4c.bus_write32(SRC, 0xAAAA_5555);
    f4c.bus_write32(DMA1 + 0x2C, 1);
    f4c.bus_write32(DMA1 + 0x30, BUF1);
    f4c.bus_write32(DMA1 + 0x34, BUF2);
    f4c.bus_write32(DMA1 + 0x28, cfg);
    f4c.bus_write32(DMA1 + 0xD0, 1 | (1 << 4));
    f4c.bus_write32(DMA1 + 0xD4, 1 << 4); // 指向 stream0
    f4c.bus_write32(DMA1 + 0x14, 1);
    f4c.bus_write32(DMA1 + 0x18, SRC);
    f4c.bus_write32(DMA1 + 0x1C, BUF1);
    f4c.bus_write32(DMA1 + 0x10, cfg | (1 << 8) | 1); // CIRC=1 | EN=1
    assert!(f4c.periph.dma1_f4.p2p_cycle_aborted);
    assert_eq!(f4c.periph.dma1_f4.p2p_last_hops, 1);
    assert_eq!(f4c.bus_read32(BUF2), 0xAAAA_5555);
}

#[test]
fn dma_cycle_accurate_stream_and_channel_step_by_cycles() {
    use pulse_core::machine::McuCore;

    fn install_b_loop(mcu: &mut ArmCmMcu) {
        let base = mcu.profile.flash_base;
        mcu.flash[0..4].copy_from_slice(&0x2000_2000u32.to_le_bytes());
        mcu.flash[4..8].copy_from_slice(&(base + 0x101).to_le_bytes());
        mcu.flash[0x100..0x102].copy_from_slice(&0xE7FEu16.to_le_bytes());
        mcu.reset();
    }

    // 1. F4 stream：每元素按 DMA_ELEM_CYCLES 逐拍推进
    let mut f4 = stm32f4();
    install_b_loop(&mut f4);
    const DMA1: u32 = 0x4002_6000;
    const SRC: u32 = 0x2000_0000;
    const DST: u32 = 0x2000_0100;
    f4.bus_write32(SRC, 0xDEAD_BEEF);
    f4.bus_write32(SRC + 4, 0x1234_5678);
    assert!(!f4.dma_cycle_accurate_timing());
    f4.set_dma_cycle_accurate_timing(true);
    assert!(f4.dma_cycle_accurate_timing());

    f4.bus_write32(DMA1 + 0x14, 2); // NDTR
    f4.bus_write32(DMA1 + 0x18, SRC); // PAR
    f4.bus_write32(DMA1 + 0x1C, DST); // M0AR
    let cfg = (2u32 << 6) | (1 << 9) | (1 << 10) | (2 << 11) | (2 << 13); // M2M|PINC|MINC|word
    f4.bus_write32(DMA1 + 0x10, cfg | 1); // EN
                                          // 使能后首元素需 2 周期，尚未落地
    assert_eq!(f4.bus_read32(DST), 0);
    assert_eq!(f4.bus_read32(DMA1 + 0x14), 2);
    assert_eq!(f4.bus_read32(DMA1), 0); // 尚无 TCIF
    f4.run_cycles(2);
    assert_eq!(f4.bus_read32(DST), 0xDEAD_BEEF);
    assert_eq!(f4.bus_read32(DMA1 + 0x14), 1);
    f4.run_cycles(2);
    assert_eq!(f4.bus_read32(DST + 4), 0x1234_5678);
    assert_eq!(f4.bus_read32(DMA1 + 0x14), 0);
    assert_ne!(f4.bus_read32(DMA1) & 0x20, 0); // TCIF0
    assert_eq!(f4.bus_read32(DMA1 + 0x10) & 1, 0); // 完成后清 EN

    // 2. 关闭精确模式后清除未完成的调度，不再继续搬运
    let mut f4b = stm32f4();
    install_b_loop(&mut f4b);
    f4b.bus_write32(SRC, 0xAAAA_5555);
    f4b.set_dma_cycle_accurate_timing(true);
    f4b.bus_write32(DMA1 + 0x14, 1);
    f4b.bus_write32(DMA1 + 0x18, SRC);
    f4b.bus_write32(DMA1 + 0x1C, DST);
    f4b.bus_write32(DMA1 + 0x10, cfg | 1);
    f4b.set_dma_cycle_accurate_timing(false);
    f4b.run_cycles(10);
    assert_eq!(f4b.bus_read32(DST), 0);

    // 3. F1 通道：同样按周期推进
    let mut f1 = stm32f1();
    install_b_loop(&mut f1);
    const F1_DMA1: u32 = 0x4002_0000;
    f1.bus_write32(SRC, 0xCAFE_BABE);
    f1.set_dma_cycle_accurate_timing(true);
    f1.bus_write32(F1_DMA1 + 0x10, SRC); // CPAR
    f1.bus_write32(F1_DMA1 + 0x14, DST); // CMAR
    f1.bus_write32(F1_DMA1 + 0x0C, 1); // CNDTR
    f1.bus_write32(
        F1_DMA1 + 0x08,
        (1 << 14) | (2 << 10) | (2 << 8) | (1 << 7) | (1 << 6) | 1,
    ); // MEM2MEM|MSIZE32|PSIZE32|MINC|PINC|EN
    assert_eq!(f1.bus_read32(DST), 0);
    f1.run_cycles(2);
    assert_eq!(f1.bus_read32(DST), 0xCAFE_BABE);
    assert_eq!(f1.bus_read32(F1_DMA1 + 0x0C), 0);
    assert_ne!(f1.bus_read32(F1_DMA1) & 0x07, 0); // GIF|TCIF|HTIF
}

#[test]
fn cycle_accurate_usart_spi_i2c_adc_timing() {
    let mut f4 = stm32f4();
    // 默认关闭：即时模式
    assert!(!f4.periph.cycle_accurate_timing);
    f4.set_cycle_accurate_timing(true);

    // 1. USART1 (pclk2=16MHz, hclk=16MHz): BRR=139 -> ~115107 baud -> 10 bits ≈ 1390 cycles
    const USART1: u32 = 0x4001_1000;
    f4.bus_write32(USART1 + 0x08, 139); // BRR
    f4.bus_write32(USART1 + 0x0C, (1 << 13) | (1 << 3) | (1 << 6)); // UE | TE | TCIE
    f4.events.clear();
    f4.bus_write32(USART1 + 0x04, b'A' as u32);
    let expected_fc = f4.periph.usart[0].frame_cycles();
    assert!(expected_fc > 100);
    assert_eq!(f4.bus_read32(USART1) & (1 << 6), 0); // TC 尚未置位
    assert_eq!(f4.periph.next_deadline(0), expected_fc);
    assert!(f4
        .events
        .as_slice()
        .iter()
        .all(|e| e.kind != EventKind::UartTx));
    f4.periph
        .sync_all_with_events(expected_fc - 1, &mut f4.events, 0);
    assert_eq!(f4.bus_read32(USART1) & (1 << 6), 0);
    f4.periph
        .sync_all_with_events(expected_fc, &mut f4.events, 0);
    assert_ne!(f4.bus_read32(USART1) & (1 << 6), 0); // TC 置位
    assert!(f4.periph.nvic.is_pending(37)); // USART1 IRQ
    assert!(f4
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::UartTx && e.value == b'A' as u32));
    // IDLE 延迟 1 帧
    f4.bus_write32(USART1 + 0x0C, (1 << 13) | (1 << 2) | (1 << 4)); // UE | RE | IDLEIE
    f4.periph.nvic.clear_pend(37);
    assert!(f4.periph.usart[0].inject_rx9_at(b'Z' as u16, 2000, &mut f4.periph.nvic));
    assert_eq!(f4.bus_read32(USART1) & (1 << 4), 0); // IDLE 未到期
    f4.periph.sync_all(2000 + expected_fc);
    assert_ne!(f4.bus_read32(USART1) & (1 << 4), 0); // IDLE 到期置位

    // 2. SPI1: MSTR | SPE | BR=2 (/8) -> 8 * 8 = 64 cycles
    const SPI1: u32 = 0x4001_3000;
    f4.bus_write32(SPI1, (1 << 6) | (1 << 2) | (2 << 3)); // SPE | MSTR | BR=/8
    f4.periph.spi1.inject_rx(0x5A);
    f4.events.clear();
    f4.total_cycles = 10000;
    f4.bus_write32(SPI1 + 0x0C, 0xA5);
    assert_eq!(f4.periph.spi1.xfer_cycles(), 64);
    assert_ne!(f4.bus_read32(SPI1 + 0x08) & (1 << 7), 0); // BSY=1
    assert_eq!(f4.bus_read32(SPI1 + 0x08) & 1, 0); // RXNE=0
    f4.periph.sync_all_with_events(10063, &mut f4.events, 0);
    assert_ne!(f4.bus_read32(SPI1 + 0x08) & (1 << 7), 0);
    f4.periph.sync_all_with_events(10064, &mut f4.events, 0);
    assert_eq!(f4.bus_read32(SPI1 + 0x08) & (1 << 7), 0); // BSY=0
    assert_eq!(f4.bus_read32(SPI1 + 0x08) & 3, 3); // RXNE | TXE
    assert_eq!(f4.bus_read32(SPI1 + 0x0C), 0x5A);
    assert!(f4
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::SpiXfer && e.value == 0xA5));

    // 3. I2C1: CCR=40 -> scl_cycles=80
    const I2C1: u32 = 0x4000_5400;
    f4.total_cycles = 20000;
    f4.bus_write32(I2C1 + 0x1C, 40); // CCR
    f4.bus_write32(I2C1 + 0x04, 1 << 9); // ITEVTEN
    assert_eq!(f4.periph.i2c1.scl_cycles(), 80);
    f4.bus_write32(I2C1, (1 << 8) | 1); // START | PE
    assert_eq!(f4.bus_read32(I2C1 + 0x14) & 1, 0); // SB 未到期
    f4.periph.sync_all_with_events(20080, &mut f4.events, 0);
    assert_ne!(f4.bus_read32(I2C1 + 0x14) & 1, 0); // SB 已置位
    f4.total_cycles = 20080;
    f4.bus_write32(I2C1 + 0x10, 0xA0); // 7-bit addr
    assert_eq!(f4.bus_read32(I2C1 + 0x14) & (1 << 1), 0); // ADDR 未到期
    f4.periph
        .sync_all_with_events(20080 + 720, &mut f4.events, 0);
    assert_ne!(f4.bus_read32(I2C1 + 0x14) & (1 << 1), 0); // ADDR 已置位
    f4.total_cycles = 20800;
    f4.events.clear();
    f4.bus_write32(I2C1 + 0x10, 0x7E); // data byte
    assert_eq!(f4.bus_read32(I2C1 + 0x14) & (1 << 2), 0); // BTF 未到期
    f4.periph
        .sync_all_with_events(20800 + 720, &mut f4.events, 0);
    assert_ne!(f4.bus_read32(I2C1 + 0x14) & ((1 << 7) | (1 << 2)), 0);
    assert!(f4
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::I2cTx && (e.value & 0xFF) == 0x7E));

    // 4. ADC1: SMPR2 ch0 smp=3 (56 cycles on F4) + 12 bit = 68, presc=2 -> 136 cycles
    const ADC1: u32 = 0x4001_2000;
    f4.periph.adc1.set_channel_mv(0, 1650);
    f4.total_cycles = 30000;
    f4.bus_write32(ADC1 + 0x10, 3); // SMPR2 ch0 = 56 cycles
    f4.bus_write32(ADC1 + 0x04, 1 << 5); // CR1.EOCIE
    f4.periph.nvic.clear_pend(18);
    f4.bus_write32(ADC1 + 0x08, (1 << 30) | (1 << 8) | 1); // SWSTART | DMA | ADON
    assert_eq!(f4.periph.adc1.conv_cycles(0), 136);
    assert_eq!(f4.bus_read32(ADC1) & (1 << 1), 0); // EOC 尚未置位
    assert!(!f4.periph.nvic.is_pending(18));
    f4.periph.sync_all(30135);
    assert_eq!(f4.bus_read32(ADC1) & (1 << 1), 0);
    f4.periph.sync_all(30136);
    assert_ne!(f4.bus_read32(ADC1) & (1 << 1), 0); // EOC 置位
    assert!((f4.bus_read32(ADC1 + 0x4C) as i32 - 2047).abs() <= 2);
    assert!(f4.periph.nvic.is_pending(18));
    assert!(f4
        .periph
        .take_dma_requests()
        .contains(&crate::periph::DmaRequest::Adc(0)));
}

#[test]
fn pwm_drives_real_gpio_af_pin_levels() {
    let mut f4 = stm32f4();
    const GPIOA: u32 = 0x4002_0000;
    const TIM3: u32 = 0x4000_0400;
    const TIM1: u32 = 0x4001_0000;

    // PA6 配置为 AF2 (TIM3_CH1)
    let moder = f4.bus_read32(GPIOA);
    f4.bus_write32(GPIOA, (moder & !(3 << 12)) | (2 << 12));
    f4.bus_write32(GPIOA + 0x20, 2 << 24); // AFRL pin 6 = AF2

    // TIM3 CH1: PWM1 (OC1M=6), ARR=99, CCR1=30
    f4.bus_write32(TIM3 + 0x2C, 99);
    f4.bus_write32(TIM3 + 0x18, 6 << 4); // CCMR1 OC1M=PWM1
    f4.bus_write32(TIM3 + 0x20, 1); // CCER.CC1E
    f4.events.clear();
    f4.bus_write32(TIM3 + 0x34, 30); // CCR1 = 30 -> 仍上报 PwmDuty
    assert!(f4
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::PwmDuty && e.channel == 3));
    f4.bus_write32(TIM3, 1); // CEN=1

    // cnt=10 < 30 -> PA6 High
    f4.events.clear();
    f4.periph.sync_all_with_events(10, &mut f4.events, 0);
    assert_ne!(f4.bus_read32(GPIOA + 0x10) & (1 << 6), 0);

    // cnt=50 >= 30 -> PA6 Low + PinChange
    f4.events.clear();
    f4.periph.sync_all_with_events(50, &mut f4.events, 0);
    assert_eq!(f4.bus_read32(GPIOA + 0x10) & (1 << 6), 0);
    assert!(f4
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::PinChange
            && e.channel == 0
            && e.pin_or_sub == 6
            && e.value == 0));

    // wrap to cnt=10 < 30 -> PA6 High + PinChange
    f4.events.clear();
    f4.periph.sync_all_with_events(110, &mut f4.events, 0);
    assert_ne!(f4.bus_read32(GPIOA + 0x10) & (1 << 6), 0);
    assert!(f4
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::PinChange
            && e.channel == 0
            && e.pin_or_sub == 6
            && e.value == 1));

    // CC1P=1 极性反转 -> PA6 Low
    f4.bus_write32(TIM3 + 0x20, 1 | (1 << 1));
    assert_eq!(f4.bus_read32(GPIOA + 0x10) & (1 << 6), 0);

    // TIM1 CH1 on PA8 (AF1)：MOE=0 不驱动，MOE=1 驱动高电平
    let moder = f4.bus_read32(GPIOA);
    f4.bus_write32(GPIOA, (moder & !(3 << 16)) | (2 << 16));
    f4.bus_write32(GPIOA + 0x24, 1); // AFRH pin 8 = AF1
    f4.bus_write32(TIM1 + 0x2C, 99);
    f4.bus_write32(TIM1 + 0x34, 50);
    f4.bus_write32(TIM1 + 0x18, 6 << 4);
    f4.bus_write32(TIM1 + 0x20, 1); // CC1E
    assert_eq!(f4.bus_read32(GPIOA + 0x10) & (1 << 8), 0); // MOE=0
    f4.bus_write32(TIM1 + 0x44, 1 << 15); // MOE=1
    assert_ne!(f4.bus_read32(GPIOA + 0x10) & (1 << 8), 0); // cnt=0 < 50 -> High
}

#[test]
fn stm32c031_profile_ioport_vtor_and_peripherals() {
    let mut c0 = ArmCmMcu::with_profile(&crate::profiles::PROFILE_STM32C031C6T6);
    // Cortex-M0+ CPUID & writable VTOR
    assert_eq!(c0.bus_read32(0xE000_ED00), 0x410C_C601);
    c0.bus_write32(0xE000_ED08, 0x0800_1000);
    assert_eq!(c0.bus_read32(0xE000_ED08), 0x0800_1000);
    // DBGMCU IDCODE & sys ROM (Flash 32KB, UID)
    assert_eq!(c0.bus_read32(0x4001_5800), 0x1000_6443);
    assert_eq!(c0.bus_read16(0x1FFF_75E0), 32);
    assert_eq!(c0.bus_read32(0x1FFF_7590), 0x5055_4C53);
    // IOPORT GPIOA @ 0x5000_0000
    c0.bus_write32(0x5000_0000, 1); // PA0 output
    c0.bus_write32(0x5000_0014, 1); // ODR bit0 = 1
    assert_eq!(c0.bus_read32(0x5000_0010) & 1, 1);
    // DMAMUX @ 0x4002_0800 & EXTI @ 0x4002_1800
    c0.bus_write32(0x4002_0800, 0x32);
    assert_eq!(c0.bus_read32(0x4002_0800), 0x32);
    c0.bus_write32(0x4002_1800, 0x0001);
    assert_eq!(c0.bus_read32(0x4002_1800), 0x0001);
    // USART1 v2 TX & TIM3 IRQ 16
    c0.events.clear();
    c0.bus_write32(0x4001_3828, b'C' as u32);
    assert!(c0
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::UartTx && e.value == b'C' as u32));
    c0.bus_write32(0x4000_042C, 9);
    c0.bus_write32(0x4000_040C, 1);
    c0.bus_write32(0x4000_0400, 1);
    c0.periph.sync_all(20);
    assert!(c0.periph.nvic.is_pending(16));
}

#[test]
fn stm32g071_profile_ucpd_irq_dac_and_peripherals() {
    use crate::periph::usbpd::{STS_PD_READY, STS_TX_DONE};
    let mut g0 = ArmCmMcu::with_profile(&crate::profiles::PROFILE_STM32G071RBT6);
    assert_eq!(g0.bus_read32(0xE000_ED00), 0x410C_C601); // Cortex-M0+
    assert_eq!(g0.bus_read32(0x4001_5800), 0x1000_6460); // G071 IDCODE
    assert_eq!(g0.bus_read16(0x1FFF_75E0), 128);
    // IOPORT GPIOA
    g0.bus_write32(0x5000_0000, 1);
    g0.bus_write32(0x5000_0014, 1);
    assert_eq!(g0.bus_read32(0x5000_0010) & 1, 1);
    // DAC @ 0x4000_7400
    g0.bus_write32(0x4000_7400, 1); // EN1
    g0.bus_write32(0x4000_7408, 0x0800); // DHR12R1
    assert_eq!(g0.bus_read32(0x4000_742C), 0x0800); // DOR1
                                                    // Real UCPD1 @ 0x4000_A000 raises IRQ 8
    g0.bus_write32(0x4000_A024, STS_PD_READY | STS_TX_DONE);
    g0.bus_write32(0x4000_A014, 1); // PD_START
    assert!(g0.periph.nvic.is_pending(8));
    // TIM15 @ 0x4001_4000 (BDTR/RCR/IRQ 20)
    g0.bus_write32(0x4001_402C, 9);
    g0.bus_write32(0x4001_400C, 1);
    g0.bus_write32(0x4001_4000, 1);
    g0.periph.sync_all(20);
    assert!(g0.periph.nvic.is_pending(20));
}

#[test]
fn stm32l476_profile_fpu_sram2_lpuart_and_rng() {
    let mut l4 = ArmCmMcu::with_profile(&crate::profiles::PROFILE_STM32L476RGT6);
    assert_eq!(l4.bus_read32(0xE000_ED00), 0x410F_C241); // Cortex-M4
    assert_eq!(l4.bus_read32(0xE004_2000), 0x1007_6415); // L476 IDCODE
    assert_eq!(l4.bus_read16(0x1FFF_75E0), 1024);
    // FPU CPACR
    l4.bus_write32(0xE000_ED88, 0x00F0_0000);
    assert!(l4.periph.scb.fpu_enabled());
    // SRAM2 @ 0x1000_0000
    l4.bus_write32(0x1000_0000, 0x1234_ABCD);
    assert_eq!(l4.bus_read32(0x1000_0000), 0x1234_ABCD);
    // AHB2 GPIOA @ 0x4800_0000
    l4.bus_write32(0x4800_0000, 1);
    l4.bus_write32(0x4800_0014, 1);
    assert_eq!(l4.bus_read32(0x4800_0010) & 1, 1);
    // LPUART1 @ 0x4000_8000 (v2 TX + IRQ 70)
    l4.events.clear();
    l4.bus_write32(0x4000_8028, b'L' as u32);
    assert!(l4
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::UartTx && e.value == b'L' as u32));
    // RNG @ 0x5006_0800 & QSPI @ 0xA000_1000
    l4.bus_write32(0x5006_0800, 1 << 2);
    assert_eq!(l4.bus_read32(0x5006_0804) & 1, 1);
    l4.bus_write32(0xA000_1000, 0xCAFE_0001);
    assert_eq!(l4.bus_read32(0xA000_1000), 0xCAFE_0001);
    // TIM15 @ 0x4001_4000 IRQ 24
    l4.bus_write32(0x4001_402C, 9);
    l4.bus_write32(0x4001_400C, 1);
    l4.bus_write32(0x4001_4000, 1);
    l4.periph.sync_all(20);
    assert!(l4.periph.nvic.is_pending(24));
}

#[test]
fn stm32h743_profile_axi_sram_itcm_ahb4_gpio_and_peripherals() {
    let mut h7 = ArmCmMcu::with_profile(&crate::profiles::PROFILE_STM32H743VIT6);
    assert_eq!(h7.bus_read32(0xE000_ED00), 0x411F_C271); // Cortex-M7
    assert_eq!(h7.bus_read32(0x5C00_1000), 0x2003_6450); // H743 IDCODE
    assert_eq!(h7.bus_read16(0x1FF1_E880), 2048);
    assert_eq!(h7.bus_read32(0x1FF1_E800), 0x5055_4C53);
    // AXI SRAM @ 0x2400_0000 & ITCM @ 0x0000_0000 (intercepted before flash alias)
    h7.bus_write32(0x2400_0000, 0xDEAD_BEEF);
    assert_eq!(h7.bus_read32(0x2400_0000), 0xDEAD_BEEF);
    h7.bus_write32(0x0000_0000, 0xA55A_1234);
    assert_eq!(h7.bus_read32(0x0000_0000), 0xA55A_1234);
    // AHB4 GPIOA @ 0x5802_0000
    h7.bus_write32(0x5802_0000, 1);
    h7.bus_write32(0x5802_0014, 1);
    assert_eq!(h7.bus_read32(0x5802_0010) & 1, 1);
    // USART1 v2 TX @ 0x4001_1000
    h7.events.clear();
    h7.bus_write32(0x4001_1028, b'H' as u32);
    assert!(h7
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::UartTx && e.value == b'H' as u32));
    // ETH MDIO PHYID1 @ 0x4002_8000 & RNG @ 0x4802_1800
    h7.bus_write32(0x4002_8010, (2 << 6) | 1);
    assert_eq!(h7.bus_read32(0x4002_8014), 0x88E1);
    h7.bus_write32(0x4802_1800, 1 << 2);
    assert_eq!(h7.bus_read32(0x4802_1804) & 1, 1);
}

#[test]
fn stm32wb55_profile_ipcc_hsem_ble_stub_and_peripherals() {
    let mut wb = ArmCmMcu::with_profile(&crate::profiles::PROFILE_STM32WB55RGV6);
    assert_eq!(wb.bus_read32(0xE000_ED00), 0x410F_C241); // Cortex-M4
    assert_eq!(wb.bus_read32(0xE004_2000), 0x1007_6495); // WB55 IDCODE
                                                         // AHB2 GPIOA @ 0x4800_0000
    wb.bus_write32(0x4800_0000, 1);
    wb.bus_write32(0x4800_0014, 1);
    assert_eq!(wb.bus_read32(0x4800_0010) & 1, 1);
    // HSEM @ 0x5800_1400: 1-step RLR lock, unlock triggers IRQ 46
    let rlr = wb.bus_read32(0x5800_1480); // ch0
    assert_ne!(rlr & (1 << 31), 0);
    wb.bus_write32(0x5800_1500, 1); // C1IER ch0
    wb.bus_write32(0x5800_1400, 4 << 8); // unlock with CPU1_CORE_ID=4, PROCID=0
    assert!(wb.periph.nvic.is_pending(46));
    assert_eq!(wb.bus_read32(0x5800_1400) & (1 << 31), 0);
    // IPCC @ 0x5800_0C00: virtual CPU2 auto-ack + RX IRQ 44 / TX IRQ 45
    wb.bus_write32(0x5800_0C04, 0); // unmask all RX/TX channels
    wb.bus_write32(0x5800_0C00, 1 | (1 << 16)); // RXOIE | TXFIE
    wb.periph.nvic.clear_pend(44);
    wb.periph.nvic.clear_pend(45);
    wb.bus_write32(0x5800_0C08, 1 << 16); // CPU1 TX ch0
    assert_eq!(wb.periph.ipcc.last_cpu1_tx_mask, 1);
    assert_eq!(wb.bus_read32(0x5800_0C0C) & 1, 0); // auto-cleared by CPU2
    assert_ne!(wb.bus_read32(0x5800_0C1C) & 1, 0); // CPU2 RX response ready
    assert!(wb.periph.nvic.is_pending(44));
    assert!(wb.periph.nvic.is_pending(45));
    // Manual inject when auto_ack_cpu2 = false
    wb.bus_write32(0x5800_0C08, 1); // clear RX ch0
    wb.periph.nvic.clear_pend(44);
    wb.periph.ipcc.auto_ack_cpu2 = false;
    wb.periph.ipcc.inject_cpu2_rx(2, &mut wb.periph.nvic);
    assert_ne!(wb.bus_read32(0x5800_0C1C) & (1 << 2), 0);
    assert!(wb.periph.nvic.is_pending(44));
    // RNG @ 0x5800_1000 & LPUART1 @ 0x4000_8000
    wb.bus_write32(0x5800_1000, 1 << 2);
    assert_eq!(wb.bus_read32(0x5800_1004) & 1, 1);
    wb.events.clear();
    wb.bus_write32(0x4000_8028, b'W' as u32);
    assert!(wb
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::UartTx && e.value == b'W' as u32));
}

#[test]
fn f4_virtual_superset_spi45_i2c45_usbpd() {
    for profile in [
        &crate::profiles::PROFILE_STM32F401CCU6,
        &crate::profiles::PROFILE_STM32F411CEU6,
        &crate::profiles::PROFILE_STM32F407ZET6,
    ] {
        let mut mcu = ArmCmMcu::with_profile(profile);
        // SPI4/SPI5 寄存器写读回
        mcu.bus_write32(0x4001_4C00, 0x0040); // SPI4 CR1 SPE
        assert_eq!(mcu.bus_read32(0x4001_4C00), 0x0040);
        mcu.bus_write32(0x4001_5000, 0x0044); // SPI5 CR1 SPE|MSTR
        assert_eq!(mcu.bus_read32(0x4001_5000), 0x0044);
        assert_eq!(mcu.bus_read32(0x4001_5008) & 0x02, 0x02); // SPI5 SR TXE

        // I2C4 主发基本序列（镜像 i2c1 严格状态机）
        const I2C4: u32 = 0x4001_5400;
        mcu.bus_write32(I2C4 + 0x04, 1 << 9); // CR2 ITEVTEN
        mcu.bus_write32(I2C4, (1 << 8) | 1); // CR1 START | PE
        assert_ne!(mcu.bus_read32(I2C4 + 0x14) & 1, 0); // SR1 SB
        mcu.bus_write32(I2C4 + 0x10, 0xA0); // 地址
        let sr1 = mcu.bus_read32(I2C4 + 0x14);
        assert_ne!(sr1 & (1 << 1), 0); // ADDR
        assert_ne!(sr1 & (1 << 7), 0); // TXE
        mcu.bus_write32(I2C4 + 0x10, 0x5A); // 数据
        assert_ne!(mcu.bus_read32(I2C4 + 0x14) & ((1 << 7) | (1 << 2)), 0); // TXE | BTF
        mcu.bus_write32(I2C4, (1 << 9) | 1); // STOP

        // I2C5 寄存器写读回
        mcu.bus_write32(0x4001_5800, 1 << 8); // CR1 PE
        assert_eq!(mcu.bus_read32(0x4001_5800) & (1 << 8), 1 << 8);

        // USB-PD（虚拟超集）
        const USBPD: u32 = 0x5005_0400;
        assert_eq!(mcu.bus_read32(USBPD + 0x04) & 1, 1); // CAPR PD3.0 能力位
        mcu.bus_write32(USBPD, 0x0001); // CREG 写读回
        assert_eq!(mcu.bus_read32(USBPD), 0x0001);
        mcu.bus_write32(USBPD + 0x14, 1); // PDCNTL PD_START
        assert_ne!(mcu.bus_read32(USBPD + 0x18) & 1, 0); // PDCSTAT PD0_READY
        mcu.bus_write32(USBPD + 0x14, 2); // PDCNTL PD_OFF
        assert_eq!(mcu.bus_read32(USBPD + 0x18) & 0x7, 0); // PD0/1/2_READY 全清
        mcu.bus_write32(USBPD + 0x1C, 0x0000_1234); // EDC 浪涌限值
        assert_eq!(mcu.bus_read32(USBPD + 0x1C), 0x1234);
        mcu.periph.usbpd.set_vbus(1); // 测试钩子注入 VBUS
        assert_ne!(mcu.bus_read32(USBPD + 0x10) & 1, 0); // PWRSTAT VBUS 有效
    }
}

#[test]
fn tim15_irq_no_collision_with_i2c3_error() {
    // I2C3 错误路径仍占 73（I2C3_ER；虚拟 i2c4/5 复用同一向量）
    let mut m = stm32f4();
    const I2C3: u32 = 0x4000_5C00;
    m.periph.i2c3.strict_ack = true;
    m.bus_write32(I2C3 + 0x04, (1 << 8) | (1 << 9)); // ITERREN | ITEVTEN
    m.bus_write32(I2C3, (1 << 8) | 1); // START | PE
    m.bus_write32(I2C3 + 0x10, 0x44); // 0x22 << 1（无slave）
    assert_ne!(m.bus_read32(I2C3 + 0x14) & (1 << 10), 0); // AF
    assert!(m.periph.nvic.is_pending(73)); // I2C3_ER

    // TIM15 UP 必须占用独立向量 76，不与 I2C3_ER(73) 冲突
    let mut m2 = stm32f4();
    const TIM15: u32 = 0x4000_6C00;
    m2.bus_write32(TIM15 + 0x0C, 0x0001); // DIER: UIE
    m2.bus_write32(TIM15, 1 << 0); // CR1 CEN
    m2.periph.sync_all(10_000_000);
    assert!(m2.periph.nvic.is_pending(76)); // TIM15 UP → 76
    assert!(!m2.periph.nvic.is_pending(73)); // 73 保留给 I2C3_ER
}

#[test]
fn tim15_16_17_bdtr_rcr_break_trgo_and_channel_limits() {
    let mut f4 = stm32f4();
    const TIM2: u32 = 0x4000_0000;
    const TIM15: u32 = 0x4000_6C00;
    const TIM16: u32 = 0x4000_6D00;
    const TIM17: u32 = 0x4000_6E00;

    // TIM15: 2 通道限制（CCR1/CCR2 可读写，CCR3 忽略并读 0）
    f4.bus_write32(TIM15 + 0x34, 11);
    f4.bus_write32(TIM15 + 0x38, 22);
    f4.bus_write32(TIM15 + 0x3C, 33);
    assert_eq!(f4.bus_read32(TIM15 + 0x34), 11);
    assert_eq!(f4.bus_read32(TIM15 + 0x38), 22);
    assert_eq!(f4.bus_read32(TIM15 + 0x3C), 0);

    // TIM15: RCR=2 须在第 3 次溢出才产生 UIF/IRQ76
    f4.bus_write32(TIM15 + 0x2C, 9); // ARR=9 (period=10)
    f4.bus_write32(TIM15 + 0x30, 2); // RCR=2
    f4.bus_write32(TIM15 + 0x0C, 1 | (1 << 7) | (1 << 8)); // UIE | BIE | UDE
    f4.bus_write32(TIM15 + 0x04, 2 << 4); // CR2.MMS=Update (TRGO)
    f4.bus_write32(TIM15, 1); // CEN
    f4.periph.sync_all(20); // 2 wraps → rep_left 2→1→0，无 UIF
    assert_eq!(f4.bus_read32(TIM15 + 0x10) & 1, 0);
    assert!(!f4.periph.nvic.is_pending(76));
    f4.periph.sync_all(30); // 第 3 次 wrap → UIF + IRQ76 + DMA UP
    assert_ne!(f4.bus_read32(TIM15 + 0x10) & 1, 0);
    assert!(f4.periph.nvic.is_pending(76));
    assert!(f4
        .periph
        .take_dma_requests()
        .contains(&crate::periph::DmaRequest::TimUp(15)));

    // TIM15: BDTR 死区/MOE 门控 PWM/刹车/AOE 自动恢复
    f4.bus_write32(TIM15 + 0x20, 1); // CCER.CC1E
    f4.bus_write32(TIM15 + 0x44, 0x0000_0020); // DTG=0x20, MOE=0
    assert_eq!(f4.periph.tim15.deadtime_cycles(), 0x20);
    f4.events.clear();
    f4.bus_write32(TIM15 + 0x34, 5); // MOE=0 时不应上报 PwmDuty
    assert!(f4
        .events
        .as_slice()
        .iter()
        .all(|e| e.kind != EventKind::PwmDuty));
    f4.bus_write32(TIM15 + 0x44, (1 << 15) | (1 << 14) | (1 << 12) | 0x20); // MOE|AOE|BKE|DTG
    assert!(f4
        .events
        .as_slice()
        .iter()
        .any(|e| e.kind == EventKind::PwmDuty && e.channel == 15));
    f4.periph.nvic.clear_pend(76);
    f4.periph.tim15.trigger_break(&mut f4.periph.nvic);
    assert_eq!(f4.bus_read32(TIM15 + 0x44) & (1 << 15), 0); // MOE 被清
    assert_ne!(f4.bus_read32(TIM15 + 0x10) & (1 << 7), 0); // BIF 置位
    assert!(f4.periph.nvic.is_pending(76));
    // AOE 在下一次更新事件自动恢复 MOE
    f4.bus_write32(TIM15 + 0x30, 0);
    f4.periph.sync_all(70);
    assert_ne!(f4.bus_read32(TIM15 + 0x44) & (1 << 15), 0);

    // TIM2 TRGO → TIM15 从模式 Trigger (SMS=6, TS=0 -> ITR0=TIM2)
    f4.bus_write32(TIM15, 0); // 停止 TIM15
    f4.bus_write32(TIM15 + 0x08, 6); // SMCR: SMS=6, TS=0
    f4.bus_write32(TIM2 + 0x2C, 4); // ARR=4 (period=5)
    f4.bus_write32(TIM2 + 0x04, 2 << 4); // MMS=Update
    f4.bus_write32(TIM2, 1); // CEN
    f4.periph.sync_all(80);
    assert_ne!(f4.bus_read32(TIM15) & 1, 0); // 被 TIM2 TRGO 自动启动

    // TIM16/TIM17: 1 通道限制 + BDTR + RCR + DMA UP
    for (base, ch_id, irq) in [(TIM16, 16u8, 74u8), (TIM17, 17u8, 75u8)] {
        f4.bus_write32(base + 0x34, 7);
        f4.bus_write32(base + 0x38, 9);
        assert_eq!(f4.bus_read32(base + 0x34), 7);
        assert_eq!(f4.bus_read32(base + 0x38), 0); // 仅 1 通道
        f4.bus_write32(base + 0x2C, 4);
        f4.bus_write32(base + 0x30, 1); // RCR=1
        f4.bus_write32(base + 0x0C, 1 | (1 << 7) | (1 << 8));
        f4.bus_write32(base + 0x44, (1 << 15) | (1 << 14) | (1 << 12));
        f4.bus_write32(base, 1);
        let t0 = f4.periph.tim16.last_sync.max(f4.periph.tim17.last_sync);
        f4.periph.sync_all(t0 + 10);
        assert!(f4.periph.nvic.is_pending(irq));
        assert!(f4
            .periph
            .take_dma_requests()
            .contains(&crate::periph::DmaRequest::TimUp(ch_id)));
    }
}

#[test]
fn usbpd_interrupts_and_message_fifos() {
    use crate::periph::usbpd::{STS_HRST_RX, STS_PD_READY, STS_RX_NE, STS_TX_DONE, STS_VBUS_CHG};
    const USBPD: u32 = 0x5005_0400;
    let mut f4 = stm32f4();

    // 默认 IMR=0：轮询模式兼容，不挂 IRQ82
    f4.bus_write32(USBPD + 0x14, 1); // PD_START
    f4.periph.usbpd.set_vbus_with_irq(1, &mut f4.periph.nvic);
    assert_ne!(f4.bus_read32(USBPD + 0x08) & STS_PD_READY, 0);
    assert_ne!(f4.bus_read32(USBPD + 0x08) & STS_VBUS_CHG, 0);
    assert!(!f4.periph.nvic.is_pending(82));

    // 使能 IMR 后，已锁存的 STS 位立即触发 IRQ82
    f4.bus_write32(USBPD + 0x24, STS_VBUS_CHG | STS_PD_READY);
    assert!(f4.periph.nvic.is_pending(82));

    // ICR (0x28) W1C 仅清除指定位
    f4.periph.nvic.clear_pend(82);
    f4.bus_write32(USBPD + 0x28, STS_VBUS_CHG);
    assert_eq!(f4.bus_read32(USBPD + 0x08) & STS_VBUS_CHG, 0);
    assert_ne!(f4.bus_read32(USBPD + 0x08) & STS_PD_READY, 0);
    f4.bus_write32(USBPD + 0x28, STS_PD_READY);
    assert_eq!(f4.bus_read32(USBPD + 0x08) & STS_PD_READY, 0);

    // RX FIFO 注入与弹出
    f4.bus_write32(USBPD + 0x24, STS_RX_NE | STS_TX_DONE | STS_HRST_RX);
    assert!(f4
        .periph
        .usbpd
        .inject_rx_msg(0x1122_3344, &mut f4.periph.nvic));
    assert!(f4
        .periph
        .usbpd
        .inject_rx_msg(0x5566_7788, &mut f4.periph.nvic));
    assert_eq!(f4.bus_read32(USBPD + 0x20), 2); // RECV 深度
    assert_ne!(f4.bus_read32(USBPD + 0x08) & STS_RX_NE, 0);
    assert!(f4.periph.nvic.is_pending(82));
    assert_eq!(f4.bus_read32(USBPD + 0x30), 0x1122_3344);
    assert_eq!(f4.bus_read32(USBPD + 0x20), 1);
    assert_ne!(f4.bus_read32(USBPD + 0x08) & STS_RX_NE, 0);
    assert_eq!(f4.bus_read32(USBPD + 0x30), 0x5566_7788);
    assert_eq!(f4.bus_read32(USBPD + 0x20), 0);
    assert_eq!(f4.bus_read32(USBPD + 0x08) & STS_RX_NE, 0);

    // TX FIFO 发送与 STS_TX_DONE 中断
    f4.periph.nvic.clear_pend(82);
    f4.bus_write32(USBPD + 0x2C, 0xAABB_CCDD);
    assert_ne!(f4.bus_read32(USBPD + 0x08) & STS_TX_DONE, 0);
    assert!(f4.periph.nvic.is_pending(82));
    assert_eq!(f4.periph.usbpd.pop_tx_msg(), Some(0xAABB_CCDD));

    // Hard Reset 清 PD ready 状态并挂中断
    f4.periph.nvic.clear_pend(82);
    f4.periph.usbpd.inject_hard_reset(&mut f4.periph.nvic);
    assert_eq!(f4.bus_read32(USBPD + 0x18) & 0x7, 0);
    assert_ne!(f4.bus_read32(USBPD + 0x08) & STS_HRST_RX, 0);
    assert!(f4.periph.nvic.is_pending(82));
}

#[test]
fn eth_virtual_lan_backend_arp_and_icmp_via_dma_rings() {
    const ETH: u32 = 0x4002_8000;
    const TDES: u32 = 0x2000_2000;
    const RDES: u32 = 0x2000_2020;
    const TX_BUF: u32 = 0x2000_2100;
    const RX_BUF: u32 = 0x2000_2800;

    let mut f4 = stm32f4();
    f4.attach_eth_backend(Box::new(pulse_core::VirtualLanResponder::new_default()));

    // Configure MAC (RE | TE) & DMA (SR | ST | RS/TS IRQ enable)
    f4.bus_write32(ETH, (1 << 3) | (1 << 2));
    f4.bus_write32(ETH + 0x1010, TDES);
    f4.bus_write32(ETH + 0x100C, RDES);
    f4.bus_write32(ETH + 0x101C, (1 << 16) | (1 << 6) | (1 << 0)); // NISE | RIE | TIE
    f4.bus_write32(ETH + 0x1018, (1 << 13) | (1 << 1)); // ST | SR

    let write_frame = |mcu: &mut ArmCmMcu, addr: u32, bytes: &[u8]| {
        for (i, &b) in bytes.iter().enumerate() {
            mcu.bus_write8(addr + i as u32, b);
        }
    };
    let mcu_mac = [0x02u8, 0x11, 0x22, 0x33, 0x44, 0x55];
    let mcu_ip = [192u8, 168, 1, 100];
    let gw_ip = [192u8, 168, 1, 1];
    let gw_mac = [0x02u8, 0x50, 0x55, 0x4C, 0x53, 0x01];

    // 1. Send ARP Request via TDES and kick DMATPDR
    let mut arp = [0u8; 60];
    arp[0..6].copy_from_slice(&[0xFF; 6]);
    arp[6..12].copy_from_slice(&mcu_mac);
    arp[12..14].copy_from_slice(&0x0806u16.to_be_bytes());
    arp[14..16].copy_from_slice(&1u16.to_be_bytes());
    arp[16..18].copy_from_slice(&0x0800u16.to_be_bytes());
    arp[18] = 6;
    arp[19] = 4;
    arp[20..22].copy_from_slice(&1u16.to_be_bytes());
    arp[22..28].copy_from_slice(&mcu_mac);
    arp[28..32].copy_from_slice(&mcu_ip);
    arp[38..42].copy_from_slice(&gw_ip);
    write_frame(&mut f4, TX_BUF, &arp);
    f4.bus_write32(TDES + 4, arp.len() as u32);
    f4.bus_write32(TDES + 8, TX_BUF);
    f4.bus_write32(TDES, (1 << 31) | (1 << 21)); // OWN | TER
    f4.bus_write32(RDES + 4, (1 << 15) | 1522); // RER
    f4.bus_write32(RDES + 8, RX_BUF);
    f4.bus_write32(RDES, 1 << 31); // OWN

    f4.bus_write32(ETH + 0x1004, 1); // DMATPDR
    let rdes0 = f4.bus_read32(RDES);
    assert_eq!(rdes0 & (1 << 31), 0, "RDES OWN should be cleared");
    assert_eq!((rdes0 >> 16) & 0x3FFF, 60);
    assert_ne!(f4.bus_read32(ETH + 0x1014) & (1 << 6), 0); // RS
    assert!(f4.periph.nvic.is_pending(61));
    let mut rx_eth = [0u8; 60];
    for (i, slot) in rx_eth.iter_mut().enumerate() {
        *slot = f4.bus_read8(RX_BUF + i as u32);
    }
    assert_eq!(&rx_eth[12..14], &0x0806u16.to_be_bytes());
    assert_eq!(&rx_eth[20..22], &2u16.to_be_bytes()); // ARP Reply
    assert_eq!(&rx_eth[22..28], &gw_mac);

    // 2. Send ICMP Echo Request (using TX checksum offload CIC=3)
    f4.bus_write32(ETH + 0x1014, 0xFFFF_FFFF); // clear DMASR
    f4.periph.nvic.clear_pend(61);
    let mut ping = vec![0u8; 46];
    ping[0..6].copy_from_slice(&gw_mac);
    ping[6..12].copy_from_slice(&mcu_mac);
    ping[12..14].copy_from_slice(&0x0800u16.to_be_bytes());
    ping[14] = 0x45;
    ping[16..18].copy_from_slice(&32u16.to_be_bytes());
    ping[22] = 64;
    ping[23] = 1; // ICMP
    ping[26..30].copy_from_slice(&mcu_ip);
    ping[30..34].copy_from_slice(&gw_ip);
    ping[34] = 8; // Echo Request
    ping[38..40].copy_from_slice(&0x0001u16.to_be_bytes());
    ping[40..42].copy_from_slice(&0x0002u16.to_be_bytes());
    ping[42..46].copy_from_slice(b"ABCD");
    write_frame(&mut f4, TX_BUF, &ping);
    f4.bus_write32(TDES + 4, ping.len() as u32);
    f4.bus_write32(TDES, (1 << 31) | (3 << 22) | (1 << 21)); // OWN | CIC=3 | TER
    f4.bus_write32(RDES, 1 << 31); // re-arm RDES

    f4.bus_write32(ETH + 0x1004, 1); // DMATPDR
    let rdes0 = f4.bus_read32(RDES);
    assert_eq!(rdes0 & (1 << 31), 0);
    assert!(f4.periph.nvic.is_pending(61));
    assert_eq!(f4.bus_read8(RX_BUF + 34), 0); // Echo Reply
    let mut back = [0u8; 4];
    for (i, slot) in back.iter_mut().enumerate() {
        *slot = f4.bus_read8(RX_BUF + 42 + i as u32);
    }
    assert_eq!(&back, b"ABCD");
}

#[test]
fn sdio_sdhc_state_machine_crc7_and_block_backend() {
    use crate::periph::{sd_crc7, SdCardState};
    struct MemBlockStore {
        data: Vec<u8>,
        flushed: usize,
    }
    impl pulse_core::ext_bus::BlockStorageBackend for MemBlockStore {
        fn name(&self) -> &str {
            "mem-sdhc"
        }
        fn capacity_bytes(&self) -> usize {
            self.data.len()
        }
        fn read_block(&mut self, lba: u32, buf: &mut [u8]) -> bool {
            let off = (lba as usize) * 512;
            let len = buf.len().min(512);
            if off + len > self.data.len() {
                return false;
            }
            buf[..len].copy_from_slice(&self.data[off..off + len]);
            true
        }
        fn write_block(&mut self, lba: u32, data: &[u8]) -> bool {
            let off = (lba as usize) * 512;
            let len = data.len().min(512);
            if off + len > self.data.len() {
                return false;
            }
            self.data[off..off + len].copy_from_slice(&data[..len]);
            true
        }
        fn flush(&mut self) {
            self.flushed += 1;
        }
    }

    // Standard SD spec CMD0 CRC7 vector: [0x40,0,0,0,0] -> 0x4A (byte 0x95)
    assert_eq!(sd_crc7(&[0x40, 0x00, 0x00, 0x00, 0x00]), 0x4A);

    const SDIO: u32 = 0x4001_2C00;
    let mut f4 = stm32f4();
    let mut store = MemBlockStore {
        data: vec![0u8; 4 * 1024 * 1024], // 4MB -> CSD v2.0 C_SIZE = 7
        flushed: 0,
    };
    store.data[512..516].copy_from_slice(&0x1234_5678u32.to_le_bytes());
    f4.attach_block_storage(Box::new(store));

    let send_cmd = |m: &mut ArmCmMcu, idx: u32, arg: u32| {
        m.bus_write32(SDIO + 0x08, arg);
        m.bus_write32(SDIO + 0x0C, (1 << 10) | (1 << 6) | idx);
    };

    send_cmd(&mut f4, 0, 0);
    assert_eq!(f4.periph.sdio.card_state, SdCardState::Idle);
    send_cmd(&mut f4, 8, 0x1AA);
    assert_eq!(f4.bus_read32(SDIO + 0x14), 0x1AA);
    send_cmd(&mut f4, 55, 0);
    send_cmd(&mut f4, 41, 0x4010_0000);
    assert_eq!(f4.periph.sdio.card_state, SdCardState::Ready);
    assert_eq!(f4.bus_read32(SDIO + 0x14), 0xC0FF_8000);
    send_cmd(&mut f4, 2, 0);
    assert_eq!(f4.periph.sdio.card_state, SdCardState::Ident);
    let cid = [
        f4.bus_read32(SDIO + 0x14),
        f4.bus_read32(SDIO + 0x18),
        f4.bus_read32(SDIO + 0x1C),
        f4.bus_read32(SDIO + 0x20),
    ];
    let mut cid_bytes = [0u8; 16];
    for (i, w) in cid.iter().enumerate() {
        cid_bytes[i * 4..i * 4 + 4].copy_from_slice(&w.to_be_bytes());
    }
    assert_eq!(cid_bytes[15], (sd_crc7(&cid_bytes[..15]) << 1) | 1);
    send_cmd(&mut f4, 3, 0);
    assert_eq!(f4.periph.sdio.card_state, SdCardState::Stby);
    assert_eq!(f4.bus_read32(SDIO + 0x14) >> 16, 1);

    // CSD v2.0 encodes 4MB (C_SIZE = 7) with valid CRC7
    send_cmd(&mut f4, 9, 1 << 16);
    let csd = [
        f4.bus_read32(SDIO + 0x14),
        f4.bus_read32(SDIO + 0x18),
        f4.bus_read32(SDIO + 0x1C),
        f4.bus_read32(SDIO + 0x20),
    ];
    let mut csd_bytes = [0u8; 16];
    for (i, w) in csd.iter().enumerate() {
        csd_bytes[i * 4..i * 4 + 4].copy_from_slice(&w.to_be_bytes());
    }
    assert_eq!(csd_bytes[0], 0x40);
    assert_eq!(csd_bytes[9], 7); // 4MB / 512KB - 1
    assert_eq!(csd_bytes[15], (sd_crc7(&csd_bytes[..15]) << 1) | 1);

    send_cmd(&mut f4, 7, 1 << 16);
    assert_eq!(f4.periph.sdio.card_state, SdCardState::Tran);
    send_cmd(&mut f4, 55, 1 << 16);
    send_cmd(&mut f4, 6, 2); // 4-bit mode
    assert!(f4.periph.sdio.bus_width_4bit);
    send_cmd(&mut f4, 55, 1 << 16);
    f4.bus_write32(SDIO + 0x28, 8);
    f4.bus_write32(SDIO + 0x2C, (1 << 1) | 1);
    send_cmd(&mut f4, 51, 0);
    assert_eq!(
        f4.bus_read32(SDIO + 0x80),
        u32::from_le_bytes([0x02, 0x35, 0x00, 0x00])
    );
    assert_eq!(f4.bus_read32(SDIO + 0x80), 0);

    // Block read LBA 1 from backend
    f4.bus_write32(SDIO + 0x28, 512);
    f4.bus_write32(SDIO + 0x2C, (1 << 1) | 1);
    send_cmd(&mut f4, 17, 1);
    assert_eq!(f4.bus_read32(SDIO + 0x80), 0x1234_5678);
    for _ in 1..128 {
        let _ = f4.bus_read32(SDIO + 0x80);
    }
    assert_eq!(f4.periph.sdio.card_state, SdCardState::Tran);

    // Block write LBA 2 and read back
    f4.bus_write32(SDIO + 0x28, 512);
    f4.bus_write32(SDIO + 0x2C, 1);
    send_cmd(&mut f4, 24, 2);
    for i in 0..128u32 {
        f4.bus_write32(SDIO + 0x80, 0xBEEF_0000 | i);
    }
    assert_eq!(f4.periph.sdio.card_state, SdCardState::Tran);
    f4.bus_write32(SDIO + 0x28, 512);
    f4.bus_write32(SDIO + 0x2C, (1 << 1) | 1);
    send_cmd(&mut f4, 17, 2);
    assert_eq!(f4.bus_read32(SDIO + 0x80), 0xBEEF_0000);
    assert_eq!(f4.bus_read32(SDIO + 0x80), 0xBEEF_0001);
}

#[test]
fn usb_otg_virtual_host_enumerates_and_echoes_cdc() {
    const OTG_FS: u32 = 0x5000_0000;
    let mut f4 = stm32f4();
    f4.attach_usb_host(Box::new(pulse_core::VirtualUsbHost::new_cdc_acm(
        1, 1, true,
    )));

    // Enable OTG FS global IRQ & RXFLVL mask -> triggers initial GET_DESCRIPTOR(DEVICE)
    f4.bus_write32(OTG_FS + 0x018, (1 << 4) | (1 << 18) | (1 << 19));
    f4.bus_write32(OTG_FS + 0x008, 1); // GAHBCFG.GINT

    let drain_rx = |m: &mut ArmCmMcu| -> (u32, Vec<u8>) {
        let sts = m.bus_read32(OTG_FS + 0x020);
        let bcnt = ((sts >> 4) & 0x7FF) as usize;
        let mut out = Vec::with_capacity(bcnt);
        for _ in 0..bcnt.div_ceil(4) {
            out.extend_from_slice(&m.bus_read32(OTG_FS + 0x1000).to_le_bytes());
        }
        out.truncate(bcnt);
        (sts, out)
    };
    let send_in = |m: &mut ArmCmMcu, ep: u32, data: &[u8]| {
        m.bus_write32(OTG_FS + 0x900 + ep * 0x20 + 0x10, data.len() as u32);
        m.bus_write32(OTG_FS + 0x900 + ep * 0x20, 1 << 31); // EPENA
        for chunk in data.chunks(4) {
            let mut b = [0u8; 4];
            b[..chunk.len()].copy_from_slice(chunk);
            m.bus_write32(OTG_FS + 0x1000 + ep * 0x1000, u32::from_le_bytes(b));
        }
    };

    // 1. GET_DESCRIPTOR(DEVICE)
    let (sts, pkt) = drain_rx(&mut f4);
    assert_eq!((sts >> 17) & 0xF, 6); // SETUP
    assert_eq!(pkt[1], 0x06);
    assert_eq!(pkt[3], 0x01);
    send_in(&mut f4, 0, &[18, 1, 0, 2, 2, 0, 0, 64]);

    // 2. SET_ADDRESS(1)
    let (_, pkt) = drain_rx(&mut f4);
    assert_eq!(pkt[1], 0x05);
    send_in(&mut f4, 0, &[]); // ZLP

    // 3. GET_DESCRIPTOR(CONFIG)
    let (_, pkt) = drain_rx(&mut f4);
    assert_eq!(pkt[1], 0x06);
    assert_eq!(pkt[3], 0x02);
    send_in(&mut f4, 0, &[9, 2, 9, 0, 1, 1, 0, 0x80, 50]);

    // 4. SET_CONFIGURATION(1)
    let (_, pkt) = drain_rx(&mut f4);
    assert_eq!(pkt[1], 0x09);
    assert_eq!(pkt[2], 1);
    send_in(&mut f4, 0, &[]); // ZLP

    // 5. Bulk CDC IN "PING" -> echoed back on EP1 OUT
    send_in(&mut f4, 1, b"PING");
    let (sts, echo) = drain_rx(&mut f4);
    assert_eq!(sts & 0xF, 1);
    assert_eq!((sts >> 17) & 0xF, 2); // OUT data
    assert_eq!(echo, b"PING");
}

#[test]
fn usb_fs_dev_virtual_host_enumerates_and_echoes_cdc() {
    const USB: u32 = 0x4000_5C00;
    const PMA: u32 = 0x4000_6000;
    let mut f1 = stm32f1();
    f1.attach_usb_host(Box::new(pulse_core::VirtualUsbHost::new_cdc_acm(
        1, 1, true,
    )));

    // Set BTABLE = 0, EP0 tx@0x40 rx@0x80, EP1 tx@0xC0 rx@0x100
    let write_pma_u16 = |m: &mut ArmCmMcu, byte_off: u32, v: u16| {
        m.bus_write32(PMA + byte_off * 2, v as u32);
    };
    write_pma_u16(&mut f1, 0, 0x40); // EP0 ADDR_TX
    write_pma_u16(&mut f1, 4, 0x80); // EP0 ADDR_RX
    write_pma_u16(&mut f1, 8, 0xC0); // EP1 ADDR_TX
    write_pma_u16(&mut f1, 12, 0x100); // EP1 ADDR_RX

    let read_pma_rx = |m: &mut ArmCmMcu, ep: u32| -> Vec<u8> {
        let addr = m.periph.usb_fs.pma[(ep * 8 + 4) as usize] as usize
            | ((m.periph.usb_fs.pma[(ep * 8 + 5) as usize] as usize) << 8);
        let cnt = (m.periph.usb_fs.pma[(ep * 8 + 6) as usize] as usize
            | ((m.periph.usb_fs.pma[(ep * 8 + 7) as usize] as usize) << 8))
            & 0x3FF;
        m.periph.usb_fs.pma[addr..addr + cnt].to_vec()
    };
    let clear_ctr_rx = |m: &mut ArmCmMcu, ep: u32| {
        // rc_w0 for CTR_RX (bit 15): write 0 to bit 15, 1 to bit 7, 0 to toggles
        let cur = m.bus_read32(USB + ep * 4) & 0x070F;
        m.bus_write32(USB + ep * 4, cur | 0x0080);
    };
    let send_ep_tx = |m: &mut ArmCmMcu, ep: u32, data: &[u8]| {
        let addr = m.periph.usb_fs.pma[(ep * 8) as usize] as usize
            | ((m.periph.usb_fs.pma[(ep * 8 + 1) as usize] as usize) << 8);
        m.periph.usb_fs.pma[addr..addr + data.len()].copy_from_slice(data);
        write_pma_u16(m, ep * 8 + 2, data.len() as u16);
        // Toggle STAT_TX from current to VALID (0b11)
        let raw = m.bus_read32(USB + ep * 4);
        let cur_stat = (raw >> 4) & 0x3;
        let tog = (cur_stat ^ 0x3) << 4;
        m.bus_write32(USB + ep * 4, (raw & 0x070F) | 0x8080 | tog);
    };

    // Release FRES -> pump_usb_host delivers GET_DESCRIPTOR(DEVICE) on EP0
    f1.bus_write32(USB + 0x40, 0x8000); // CTRM=1, FRES=0
    assert_ne!(f1.bus_read32(USB) & 0x8000, 0); // CTR_RX
    assert_ne!(f1.bus_read32(USB) & (1 << 11), 0); // SETUP
    let pkt = read_pma_rx(&mut f1, 0);
    assert_eq!(pkt[1], 0x06);
    clear_ctr_rx(&mut f1, 0);
    send_ep_tx(&mut f1, 0, &[18, 1, 0, 2, 2, 0, 0, 64]);

    // SET_ADDRESS
    assert_eq!(read_pma_rx(&mut f1, 0)[1], 0x05);
    clear_ctr_rx(&mut f1, 0);
    send_ep_tx(&mut f1, 0, &[]);

    // GET_DESCRIPTOR(CONFIG)
    assert_eq!(read_pma_rx(&mut f1, 0)[3], 0x02);
    clear_ctr_rx(&mut f1, 0);
    send_ep_tx(&mut f1, 0, &[9, 2, 9, 0, 1, 1, 0, 0x80, 50]);

    // SET_CONFIGURATION
    assert_eq!(read_pma_rx(&mut f1, 0)[1], 0x09);
    clear_ctr_rx(&mut f1, 0);
    send_ep_tx(&mut f1, 0, &[]);

    // Bulk EP1 IN -> echoed back on EP1 OUT
    send_ep_tx(&mut f1, 1, b"ECHO!");
    assert_ne!(f1.bus_read32(USB + 4) & 0x8000, 0);
    assert_eq!(read_pma_rx(&mut f1, 1), b"ECHO!");
}

#[test]
fn dcmi_camera_source_sccb_probe_crop_and_fcrc() {
    const DCMI: u32 = 0x5005_0000;
    let mut f4 = stm32f4();
    f4.periph
        .i2c1
        .bus
        .attach_slave(Box::new(pulse_core::camera::SccbCameraSlave::new_ov2640()));
    f4.attach_camera_source(Box::new(pulse_core::camera::ColorBarCamera::new(16, 4)));

    // Probe OV2640 SCCB over I2C1 slave bus (0x30, bank 1, reg 0x0A/0x0B -> 0x26/0x42)
    let bus = &mut f4.periph.i2c1.bus;
    assert!(bus.has_slave(0x30));
    bus.begin_write(0x30);
    bus.write_byte(0x30, 0xFF);
    bus.write_byte(0x30, 0x01);
    bus.begin_write(0x30);
    bus.write_byte(0x30, 0x0A);
    bus.begin_read(0x30);
    assert_eq!(bus.read_byte(0x30), 0x26);
    assert_eq!(bus.read_byte(0x30), 0x42);

    // Configure crop: EDM=0 (8-bit, 2 PCLK/px), start_x=2px (4 PCLK), width=4px (8 PCLK -> cwsize=7), start_y=1, height=2 (cwsize_y=1)
    f4.bus_write32(DCMI + 0x20, (1 << 16) | 4);
    f4.bus_write32(DCMI + 0x24, (1 << 16) | 7);
    // Snapshot mode (CM=bit1), CROP=bit2, ENABLE=bit14, CAPTURE=bit0
    f4.bus_write32(DCMI, (1 << 14) | (1 << 2) | (1 << 1) | 1);
    // Cropped region: x=[2..6] covers bar 1 (Yellow=0xFFE0, px 2..4) and bar 2 (Cyan=0x07FF, px 4..6)
    let w0 = f4.bus_read32(DCMI + 0x28);
    let w1 = f4.bus_read32(DCMI + 0x28);
    assert_eq!(w0, 0xFFE0 | (0xFFE0 << 16));
    assert_eq!(w1, 0x07FF | (0x07FF << 16));
    assert_eq!(f4.bus_read32(DCMI) & 1, 0, "snapshot clears CAPTURE");

    // Test FCRC=1 (every 2nd frame captured); frame_counter is already 1 after the snapshot above
    f4.periph.dcmi.fifo.clear();
    f4.bus_write32(DCMI, (1 << 14) | (1 << 8) | (1 << 1)); // FCRC=1
    assert!(!f4.periph.dcmi.capture_from_camera(&mut f4.periph.nvic)); // frame 2 -> skipped
    assert!(f4.periph.dcmi.capture_from_camera(&mut f4.periph.nvic)); // frame 3 -> captured
    f4.periph.dcmi.fifo.clear();
    assert!(!f4.periph.dcmi.capture_from_camera(&mut f4.periph.nvic)); // frame 4 -> skipped
}
