use pulse51_core::wire_v2::decode_wire_v2;
use pulse51_core::{EventKind, FirmwareImage, PinLevel, Simulator};

fn collect_uart(events: &[pulse51_core::EventV2], channel: u8) -> String {
    let mut s = String::new();
    for ev in events {
        if ev.kind == EventKind::UartTx && ev.channel == channel {
            s.push((ev.value & 0xFF) as u8 as char);
        }
    }
    s
}

#[test]
fn example_stm32f030_blink_uart_runs_cleanly() {
    let bin = include_bytes!("../../../examples/firmware/stm32f030_blink_uart.bin");
    let mut sim = Simulator::new();
    sim.select_mcu("stm32f030").unwrap();
    sim.load_firmware(FirmwareImage::RawBin {
        data: bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();

    sim.run_frame(5_000);
    let frame = sim.take_frame_v2();
    let dec = decode_wire_v2(&frame).unwrap();
    assert_eq!(collect_uart(&dec.events, 0), "Hello STM32F030!\r\n");
    assert!(dec
        .events
        .iter()
        .any(|e| e.kind == EventKind::PinChange && e.pin_or_sub == 0 && e.value == 1));
}

#[test]
fn example_stm32f103_bluepill_oled_pwm_runs_cleanly() {
    let bin = include_bytes!("../../../examples/firmware/stm32f103_bluepill_oled_pwm.bin");
    let mut sim = Simulator::new();
    sim.select_mcu("stm32f103c8t6").unwrap();
    sim.load_firmware(FirmwareImage::RawBin {
        data: bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();

    sim.run_frame(10_000);
    let frame = sim.take_frame_v2();
    let dec = decode_wire_v2(&frame).unwrap();
    assert_eq!(collect_uart(&dec.events, 0), "Blue Pill M3 Ready!\r\n");

    let i2c_events: Vec<u32> = dec
        .events
        .iter()
        .filter(|e| e.kind == EventKind::I2cTx && e.pin_or_sub == 0x3C)
        .map(|e| e.value)
        .collect();
    // 11 条 init 命令 + 1 控制字节(0x40) + 256 像素字节 = 268 事件，且含 0x100 START 标记
    assert_eq!(i2c_events.len(), 268);
    assert_eq!(i2c_events[0], 0x100);
    assert_eq!(i2c_events[11], 0x140);
    assert!(dec.events.iter().any(|e| e.kind == EventKind::PwmDuty));
}

#[test]
fn example_stm32f407_explorer_demo_runs_and_tracks_adc() {
    let bin = include_bytes!("../../../examples/firmware/stm32f407_explorer_demo.bin");
    let mut sim = Simulator::new();
    sim.select_mcu("stm32f407zet6").unwrap();
    sim.load_firmware(FirmwareImage::RawBin {
        data: bin,
        base_addr: 0x0800_0000,
    })
    .unwrap();

    sim.run_frame(10_000);
    let frame = sim.take_frame_v2();
    let dec = decode_wire_v2(&frame).unwrap();
    assert_eq!(collect_uart(&dec.events, 0), "STM32F407 M4 Ready!\r\n");

    let i2c_events: Vec<u32> = dec
        .events
        .iter()
        .filter(|e| e.kind == EventKind::I2cTx && e.pin_or_sub == 0x3C)
        .map(|e| e.value)
        .collect();
    // 11 条 init 命令 + 1 控制字节(0x40) + 256 像素字节 = 268 事件，且含 0x100 START 标记
    assert_eq!(i2c_events.len(), 268);
    assert_eq!(i2c_events[0], 0x100);
    assert_eq!(i2c_events[11], 0x140);

    // GPIOF PF0 (pin_id = 5 * 16 = 80) 低电平点亮
    assert!(dec
        .events
        .iter()
        .any(|e| e.kind == EventKind::PinChange && e.pin_or_sub == 80 && e.value == 0));

    // 调整 ADC1_IN0 (PA0) 电位器滑块至 2475mV (~75% -> 749‰) 并运行下一帧验证 TIM2 PWM 随动
    sim.set_pin_input(0, PinLevel::Analog(2475));
    sim.run_frame(400_000);
    let frame2 = sim.take_frame_v2();
    let dec2 = decode_wire_v2(&frame2).unwrap();
    assert!(
        dec2.events.iter().any(|e| e.kind == EventKind::PwmDuty
            && e.channel == 2
            && (740..=760).contains(&e.value)),
        "调整 ADC1 后 TIM2 PWM 应随动变化至 ~749‰"
    );
}

#[test]
fn example_esp32c3_oled_rgb_adc_responds_to_slider() {
    let bin = include_bytes!("../../../examples/firmware/esp32c3_oled_rgb_adc.bin");
    let mut sim = Simulator::new();
    sim.select_mcu("esp32-c3").unwrap();
    sim.load_firmware(FirmwareImage::RawBin {
        data: bin,
        base_addr: 0x4200_0000,
    })
    .unwrap();

    sim.run_frame(10_000);
    let frame = sim.take_frame_v2();
    let dec = decode_wire_v2(&frame).unwrap();
    assert_eq!(collect_uart(&dec.events, 0), "Hello ESP32-C3 RV32IMC!\r\n");
    assert_eq!(collect_uart(&dec.events, 1), "USB-JTAG OK\r\n");

    let i2c_events: Vec<u32> = dec
        .events
        .iter()
        .filter(|e| e.kind == EventKind::I2cTx && e.pin_or_sub == 0x3C)
        .map(|e| e.value)
        .collect();
    assert_eq!(i2c_events.len(), 283);
    assert_eq!(i2c_events[0], 0x100);

    // 调整 ADC0 电位器滑块至 2475mV (~75% -> 749‰) 并运行下一帧验证动态 PWM 响应
    sim.set_pin_input(0, PinLevel::Analog(2475));
    sim.run_frame(350_000);
    let frame2 = sim.take_frame_v2();
    let dec2 = decode_wire_v2(&frame2).unwrap();
    assert!(
        dec2.events
            .iter()
            .any(|e| e.kind == EventKind::PwmDuty && (740..=760).contains(&e.value)),
        "调整 ADC 后 LEDC PWM 应随动变化至 ~749‰"
    );
}
