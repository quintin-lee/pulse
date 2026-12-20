use pulse51_core::{EventKind, FirmwareImage, PinLevel, Simulator};

fn run_demo(model_id: &str, bin: &[u8], base_addr: u32, adc_pin: Option<(u16, u16)>) {
    let mut sim = Simulator::new();
    let prof = sim.select_mcu(model_id).expect("选择 MCU 型号失败");
    println!("\n=== {} ({}) ===", prof.name, prof.id);

    sim.load_firmware(FirmwareImage::RawBin {
        data: bin,
        base_addr,
    })
    .expect("加载示例固件失败");

    if let Some((pin, mv)) = adc_pin {
        sim.set_pin_input(pin, PinLevel::Analog(mv));
    }
    sim.run_frame(160_000);
    let frame = sim.take_frame_v2();
    let decoded = pulse51_core::wire_v2::decode_wire_v2(&frame).expect("解码 Wire v2 失败");

    let mut uart0 = String::new();
    let mut i2c_bytes = 0usize;
    let mut last_pwm = None;
    let mut pin_changes = 0usize;

    for ev in decoded.events {
        match ev.kind {
            EventKind::UartTx if ev.channel == 0 => uart0.push((ev.value & 0xFF) as u8 as char),
            EventKind::I2cTx => i2c_bytes += 1,
            EventKind::PwmDuty => last_pwm = Some(ev.value),
            EventKind::PinChange => pin_changes += 1,
            _ => {}
        }
    }

    println!(
        "PC=0x{:08X} | UART0={:?} | I2C bytes={} | PWM={:?}‰ | PinChange={}",
        decoded.header.pc,
        uart0.trim(),
        i2c_bytes,
        last_pwm,
        pin_changes
    );
}

fn main() {
    let f0 = include_bytes!("../../../examples/firmware/stm32f030_blink_uart.bin");
    let f1 = include_bytes!("../../../examples/firmware/stm32f103_bluepill_oled_pwm.bin");
    let f4 = include_bytes!("../../../examples/firmware/stm32f407_explorer_demo.bin");
    let c3 = include_bytes!("../../../examples/firmware/esp32c3_oled_rgb_adc.bin");

    run_demo("stm32f030", f0, 0x0800_0000, None);
    run_demo("stm32f103c8t6", f1, 0x0800_0000, None);
    run_demo("stm32f407zet6", f4, 0x0800_0000, Some((0, 2475)));
    run_demo("esp32-c3", c3, 0x4200_0000, Some((0, 2475)));
}
