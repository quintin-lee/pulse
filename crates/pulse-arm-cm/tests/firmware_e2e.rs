use std::path::PathBuf;

use pulse_arm_cm::{
    ArmCmMcu, PROFILE_STM32C031C6T6, PROFILE_STM32F030, PROFILE_STM32F103C8T6,
    PROFILE_STM32F407ZET6, PROFILE_STM32G071RBT6, PROFILE_STM32H743VIT6, PROFILE_STM32L476RGT6,
    PROFILE_STM32WB55RGV6,
};
use pulse_core::events::{EventKind, EventV2};
use pulse_core::firmware::FirmwareImage;
use pulse_core::machine::McuCore;

const TEST_MAGIC: u32 = 0x5055_4C53;

fn firmware_bin(name: &str) -> Vec<u8> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../tests/firmware/stm32/bin")
        .join(name);
    std::fs::read(&path).unwrap_or_else(|e| panic!("failed to read {}: {e}", path.display()))
}

fn run_firmware_until_mailbox(
    mcu: &mut ArmCmMcu,
    mbox_addr: u32,
    max_cycles: u64,
) -> (u32, u32, u32, Vec<EventV2>) {
    let mut events = Vec::new();
    let mut ran = 0u64;
    while ran < max_cycles {
        let _ = mcu.run_cycles(500);
        events.extend_from_slice(mcu.events.as_slice());
        ran += 500;
        if mcu.bus_read32(mbox_addr) == TEST_MAGIC {
            let status = mcu.bus_read32(mbox_addr + 4);
            let d0 = mcu.bus_read32(mbox_addr + 8);
            let d1 = mcu.bus_read32(mbox_addr + 12);
            return (status, d0, d1, events);
        }
    }
    panic!(
        "firmware did not write mailbox at {mbox_addr:#010x} within {max_cycles} cycles (pc={:#010x})",
        mcu.regs.r[15]
    );
}

#[test]
fn e2e_f030_gpio_tim_irq() {
    let bin = firmware_bin("f030_gpio_tim_irq.bin");
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F030);
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();

    let mbox = 0x2000_0000 + (8 * 1024) - 256;
    let (status, d0, _d1, events) = run_firmware_until_mailbox(&mut mcu, mbox, 200_000);
    assert_eq!(
        status, 1,
        "expected PASS status, got {status:#x} (d0={d0:#x})"
    );
    assert!(d0 >= 5, "expected at least 5 TIM2 IRQs, got {d0}");
    assert!(
        events
            .iter()
            .any(|e| e.kind == EventKind::PinChange && e.channel == 0 && e.pin_or_sub == 0),
        "expected PinChange event on PA0"
    );
}

#[test]
fn e2e_f103_uart_spi_i2c_instant_and_cycle_accurate() {
    let bin = firmware_bin("f103_uart_spi_i2c.bin");
    let mbox = 0x2000_0000 + (20 * 1024) - 256;
    let mut cycles = [0u64; 2];

    for (idx, cycle_accurate) in [false, true].into_iter().enumerate() {
        let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F103C8T6);
        mcu.load_firmware(FirmwareImage::RawBin {
            data: &bin,
            base_addr: 0x0800_0000,
        })
        .unwrap();
        mcu.periph.spi1.inject_rx(0x5A);
        mcu.set_cycle_accurate_timing(cycle_accurate);

        let (status, d0, d1, events) = run_firmware_until_mailbox(&mut mcu, mbox, 200_000);
        assert_eq!(
            status, 1,
            "cycle_accurate={cycle_accurate}: expected PASS, got {status:#x} (d0={d0:#x})"
        );
        assert_eq!(d0, 0x5A);
        assert_eq!(d1, 2);

        let uart_tx: Vec<u8> = events
            .iter()
            .filter(|e| e.kind == EventKind::UartTx)
            .map(|e| (e.value & 0xFF) as u8)
            .collect();
        assert_eq!(uart_tx, b"OK", "cycle_accurate={cycle_accurate}");
        assert!(events
            .iter()
            .any(|e| e.kind == EventKind::SpiXfer && (e.value & 0xFF) == 0xA5));
        assert!(events
            .iter()
            .any(|e| e.kind == EventKind::I2cTx && (e.value & 0xFF) == 0x7E));
        cycles[idx] = mcu.total_cycles;
    }

    assert!(
        cycles[1] > cycles[0],
        "expected cycle-accurate mode to consume more cycles ({} vs {})",
        cycles[1],
        cycles[0]
    );
}

#[test]
fn e2e_f407_fpu_ccm_dma() {
    let bin = firmware_bin("f407_fpu_ccm_dma.bin");
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F407ZET6);
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();

    let mbox = 0x2000_0000 + (128 * 1024) - 256;
    let (status, d0, d1, _events) = run_firmware_until_mailbox(&mut mcu, mbox, 200_000);
    assert_eq!(status, 1, "expected PASS, got {status:#x} (d0={d0:#x})");
    assert_eq!(d0, 0x4104_0000); // 8.25f
    assert_eq!(d1, 0xCAFE_BABE);
    assert_eq!(mcu.periph.dma1_f4.p2p_last_hops, 2);
}

#[test]
fn e2e_f407_adc_pwm_tim15() {
    let bin = firmware_bin("f407_adc_pwm_exti.bin");
    let mbox = 0x2000_0000 + (128 * 1024) - 256;

    for cycle_accurate in [false, true] {
        let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F407ZET6);
        mcu.load_firmware(FirmwareImage::RawBin {
            data: &bin,
            base_addr: 0x0800_0000,
        })
        .unwrap();
        mcu.periph.adc1.set_channel_mv(0, 1650);
        mcu.set_cycle_accurate_timing(cycle_accurate);

        let (status, d0, d1, events) = run_firmware_until_mailbox(&mut mcu, mbox, 200_000);
        assert_eq!(
            status, 1,
            "cycle_accurate={cycle_accurate}: expected PASS, got {status:#x} (d0={d0:#x})"
        );
        assert!(
            (d0 as i32 - 2047).abs() <= 2,
            "cycle_accurate={cycle_accurate}: unexpected ADC sample {d0}"
        );
        assert_eq!(d1 >> 16, 1, "PA6 high edge not observed");
        assert_eq!((d1 >> 8) & 0xFF, 1, "PA6 low edge not observed");
        assert!((d1 & 0xFF) >= 2, "TIM15 IRQ76 count too low: {}", d1 & 0xFF);
        assert!(events
            .iter()
            .any(|e| e.kind == EventKind::PwmDuty && e.channel == 3));
        assert!(events
            .iter()
            .any(|e| e.kind == EventKind::PinChange && e.channel == 0 && e.pin_or_sub == 6));
    }
}

#[test]
fn e2e_f407_eth_sdio_usbpd() {
    let bin = firmware_bin("f407_eth_sdio_usbpd.bin");
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F407ZET6);
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();

    let mbox = 0x2000_0000 + (128 * 1024) - 256;
    let (status, d0, d1, _events) = run_firmware_until_mailbox(&mut mcu, mbox, 200_000);
    assert_eq!(status, 1, "expected PASS, got {status:#x} (d0={d0:#x})");
    assert_eq!(d0, 0x88E1_5112);
    assert_eq!(d1 >> 16, 1, "SDIO block readback mismatch");
    assert!(
        (d1 & 0xFFFF) >= 2,
        "USB-PD IRQ82 count too low: {}",
        d1 & 0xFFFF
    );
    assert_eq!(mcu.periph.usbpd.pop_tx_msg(), Some(0xCAFE_1234));
}

#[test]
fn e2e_c031_ioport_vtor_uart() {
    let bin = firmware_bin("c031_ioport_vtor_uart.bin");
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32C031C6T6);
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    let mbox = 0x2000_0000 + (12 * 1024) - 256;
    let (status, d0, d1, events) = run_firmware_until_mailbox(&mut mcu, mbox, 200_000);
    assert_eq!(status, 1, "expected PASS, got {status:#x} (d0={d0:#x})");
    assert_eq!(d0, 0x0800_1000);
    assert!(d1 >= 3, "expected >= 3 TIM3 IRQs, got {d1}");
    let uart: Vec<u8> = events
        .iter()
        .filter(|e| e.kind == EventKind::UartTx)
        .map(|e| (e.value & 0xFF) as u8)
        .collect();
    assert_eq!(uart, b"C0");
}

#[test]
fn e2e_g071_ucpd_dac_tim15() {
    let bin = firmware_bin("g071_ucpd_dac_tim15.bin");
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32G071RBT6);
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    let mbox = 0x2000_0000 + (36 * 1024) - 256;
    let (status, d0, d1, events) = run_firmware_until_mailbox(&mut mcu, mbox, 200_000);
    assert_eq!(status, 1, "expected PASS, got {status:#x} (d0={d0:#x})");
    assert_eq!(d0, 0x0AAA);
    assert!((d1 >> 16) >= 1, "expected UCPD1 IRQ8");
    assert!((d1 & 0xFFFF) >= 2, "expected >= 2 TIM15 IRQ20");
    let uart: Vec<u8> = events
        .iter()
        .filter(|e| e.kind == EventKind::UartTx)
        .map(|e| (e.value & 0xFF) as u8)
        .collect();
    assert_eq!(uart, b"G0");
}

#[test]
fn e2e_l476_fpu_sram2_lpuart() {
    let bin = firmware_bin("l476_fpu_sram2_lpuart.bin");
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32L476RGT6);
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    let mbox = 0x2000_0000 + (96 * 1024) - 256;
    let (status, d0, d1, events) = run_firmware_until_mailbox(&mut mcu, mbox, 200_000);
    assert_eq!(status, 1, "expected PASS, got {status:#x} (d0={d0:#x})");
    assert_eq!(d0, 0x4104_0000);
    assert!(d1 >= 2, "expected >= 2 TIM15 IRQ24");
    let uart: Vec<u8> = events
        .iter()
        .filter(|e| e.kind == EventKind::UartTx)
        .map(|e| (e.value & 0xFF) as u8)
        .collect();
    assert_eq!(uart, b"L4");
}

#[test]
fn e2e_h743_axi_itcm_fpu_eth() {
    let bin = firmware_bin("h743_axi_itcm_fpu_eth.bin");
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32H743VIT6);
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    let mbox = 0x2000_0000 + (128 * 1024) - 256;
    let (status, d0, d1, events) = run_firmware_until_mailbox(&mut mcu, mbox, 200_000);
    assert_eq!(status, 1, "expected PASS, got {status:#x} (d0={d0:#x})");
    assert_eq!(d0, 0x4104_0000);
    assert_eq!(d1, 0x88E1);
    let uart: Vec<u8> = events
        .iter()
        .filter(|e| e.kind == EventKind::UartTx)
        .map(|e| (e.value & 0xFF) as u8)
        .collect();
    assert_eq!(uart, b"H7");
}

#[test]
fn e2e_wb55_ipcc_hsem_lpuart() {
    let bin = firmware_bin("wb55_ipcc_hsem_lpuart.bin");
    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32WB55RGV6);
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();
    let mbox = 0x2000_0000 + (192 * 1024) - 256;
    let (status, d0, d1, events) = run_firmware_until_mailbox(&mut mcu, mbox, 200_000);
    assert_eq!(status, 1, "expected PASS, got {status:#x} (d0={d0:#x})");
    assert!((d0 >> 16) >= 1, "expected IPCC RX IRQ44");
    assert!(((d0 >> 8) & 0xFF) >= 1, "expected IPCC TX IRQ45");
    assert!((d0 & 0xFF) >= 1, "expected HSEM IRQ46");
    assert_eq!(d1, 1);
    let uart: Vec<u8> = events
        .iter()
        .filter(|e| e.kind == EventKind::UartTx)
        .map(|e| (e.value & 0xFF) as u8)
        .collect();
    assert_eq!(uart, b"WB");
}

/// 真实厂商 STM32Cube HAL 固件（非手写寄存器壳）：
/// `HAL_Init` + `SystemClock_Config`（HSE→PLL 168MHz）+ `HAL_GPIO_Init` +
/// `HAL_GPIO_WritePin` 在 PF9/PF10 上持续翻转，并在 SRAM 顶部写入启动完成标记。
/// 语料与重建说明见 `tests/firmware/stm32/hal/README.md`。
#[test]
fn e2e_f407_cubemx_hal_boots_and_toggles_pins() {
    let bin = std::fs::read(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../tests/firmware/stm32/hal/hal_gpio_toggle.bin"),
    )
    .expect("HAL corpus firmware missing");

    let mut mcu = ArmCmMcu::with_profile(&PROFILE_STM32F407ZET6);
    mcu.load_firmware(FirmwareImage::RawBin {
        data: &bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();

    const MARKER_ADDR: u32 = 0x2001_FF00;
    const MARKER_MAGIC: u32 = 0x5041_4C48; // "PALH"

    let mut events = Vec::new();
    let mut ran = 0u64;
    let mut saw_marker = false;
    while ran < 400_000 {
        let _ = mcu.run_cycles(500);
        events.extend_from_slice(mcu.events.as_slice());
        ran += 500;
        if mcu.bus_read32(MARKER_ADDR) == MARKER_MAGIC {
            saw_marker = true;
            break;
        }
    }
    assert!(
        saw_marker,
        "HAL startup never reached the marker write within {ran} cycles (pc={:#010x})",
        mcu.regs.r[15]
    );

    // GPIOF 是 bank 5（GPIOA=0），PF9/PF10 的 pin_id 为 5*16+9 / 5*16+10
    let toggle_pins: Vec<u16> = events
        .iter()
        .filter(|e| e.kind == EventKind::PinChange && e.channel == 5)
        .map(|e| e.pin_or_sub)
        .filter(|p| *p == 5 * 16 + 9 || *p == 5 * 16 + 10)
        .collect();
    assert!(
        toggle_pins.len() >= 2,
        "expected HAL_GPIO_WritePin to toggle PF9/PF10, saw {} events",
        toggle_pins.len()
    );
    assert!(
        !events.iter().any(|e| e.kind == EventKind::Fault),
        "HAL boot produced a Fault event"
    );
}
