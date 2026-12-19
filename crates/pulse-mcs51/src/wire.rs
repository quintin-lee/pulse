use pulse_core::arch::McuArch;
use pulse_core::events::EventV2;
use pulse_core::wire::{TlvType, WireV2Builder};

use crate::cpu::Mcu;

pub const SNAPSHOT_BYTES: usize = 404;

/// 打包 Wire v1 单帧数据（兼容旧前端/测试）：[0..404] 状态快照 + [404..] 8 字节/条的事件流
pub fn pack_frame(mcu: &mut Mcu, last_status: u8) -> Vec<u8> {
    mcu.sync_timers();
    let events = mcu.events.as_slice();
    let mut out = Vec::with_capacity(SNAPSHOT_BYTES + events.len() * 8);

    out.extend_from_slice(&mcu.pc.to_le_bytes());
    out.extend_from_slice(&mcu.total_cycles.to_le_bytes());
    for port in &mcu.ports {
        out.push(port.read_pin());
    }
    for port in &mcu.ports {
        out.push(port.latch);
    }
    out.push(last_status);
    out.push(mcu.irq_active_mask);
    out.extend_from_slice(&mcu.iram);
    let mut sfr_snap = mcu.sfr;
    sfr_snap[0x00] = mcu.ports[0].read_pin();
    sfr_snap[0x10] = mcu.ports[1].read_pin();
    sfr_snap[0x20] = mcu.ports[2].read_pin();
    sfr_snap[0x30] = mcu.ports[3].read_pin();
    sfr_snap[0x19] = mcu.uart.rx_buf;
    out.extend_from_slice(&sfr_snap);

    for ev in events {
        out.extend_from_slice(&ev.cycle_offset.to_le_bytes());
        out.push(ev.kind as u8);
        out.push(ev.port);
        out.push(ev.value);
        out.push(0);
    }
    out
}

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

    for ev in mcu.events.as_slice() {
        builder.push_event(EventV2 {
            cycle_offset: ev.cycle_offset,
            kind: ev.kind,
            channel: ev.port,
            pin_or_sub: ev.port as u16,
            value: ev.value as u32,
        });
    }

    builder.finish()
}
