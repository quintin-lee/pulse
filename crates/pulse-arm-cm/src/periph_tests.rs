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
