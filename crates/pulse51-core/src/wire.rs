use crate::cpu::Mcu;

pub const SNAPSHOT_BYTES: usize = 404;

/// 打包单帧数据：[0..404] 状态快照 + [404..] 8 字节/条的事件流
/// 快照布局（小端序）：
///   [0..2]   pc
///   [2..10]  total_cycles
///   [10..14] pins P0..P3
///   [14..18] latches P0..P3
///   [18]     last_status
///   [19]     irq_active_mask
///   [20..276] iram (256B)
///   [276..404] sfr (128B，偏移 0 对应 0x80)
/// 每条事件 8 字节：
///   [0..4]  cycle_offset (u32 LE)
///   [4]     kind (EventKind as u8)
///   [5]     port
///   [6]     value
///   [7]     pad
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
