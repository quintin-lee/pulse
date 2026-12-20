use pulse_core::arch::McuArch;
use pulse_core::wire::{TlvType, WireV2Builder};

use crate::cpu::Mcu;

/// 打包 Wire v2 单帧数据（32B 公共头 + CoreRegsMcs51/GpioSnapshot TLV + 12B EventV2 流）
pub fn pack_frame_v2(mcu: &mut Mcu, last_status: u8) -> Vec<u8> {
    mcu.sync_timers();

    let pins = [
        mcu.ports[0].read_pin(),
        mcu.ports[1].read_pin(),
        mcu.ports[2].read_pin(),
        mcu.ports[3].read_pin(),
    ];
    let latches = [
        mcu.ports[0].latch,
        mcu.ports[1].latch,
        mcu.ports[2].latch,
        mcu.ports[3].latch,
    ];

    let mut sfr_snap = mcu.sfr;
    sfr_snap[0x00] = pins[0];
    sfr_snap[0x10] = pins[1];
    sfr_snap[0x20] = pins[2];
    sfr_snap[0x30] = pins[3];
    sfr_snap[0x19] = mcu.uart.rx_buf;

    let mut regs_payload = Vec::with_capacity(4 + 4 + 256 + 128);
    regs_payload.extend_from_slice(&pins);
    regs_payload.extend_from_slice(&latches);
    regs_payload.extend_from_slice(&mcu.iram);
    regs_payload.extend_from_slice(&sfr_snap);

    let mut builder = WireV2Builder::new(
        McuArch::Mcs51,
        mcu.pc as u32,
        mcu.total_cycles,
        last_status,
        mcu.irq_active_mask,
        0,
    );
    builder.push_tlv(TlvType::CoreRegsMcs51, &regs_payload);
    builder.push_gpio_snapshot(32, &pins, &latches);
    builder.extend_events(mcu.events.as_slice());

    builder.finish()
}
