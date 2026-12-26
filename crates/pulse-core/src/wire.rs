use crate::arch::McuArch;
use crate::events::{EventKind, EventV2, MAX_FRAME_EVENTS_V2};

pub const WIRE_V2_MAGIC: [u8; 2] = *b"P2";
pub const WIRE_V2_VERSION: u8 = 2;
pub const WIRE_V2_HEADER_BYTES: usize = 32;
pub const EVENT_V2_BYTES: usize = 12;

/// Wire v2 TLV 段类型标识
#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TlvType {
    CoreRegsMcs51 = 0x01,
    CoreRegsArmCm = 0x02,
    CoreRegsRiscv32 = 0x03,
    CoreRegsXtensa = 0x04,
    FpuRegsArmCm = 0x05,
    GpioSnapshot = 0x10,
    NetStatus = 0x20,
}

impl TlvType {
    pub const fn from_u8(v: u8) -> Option<Self> {
        match v {
            0x01 => Some(TlvType::CoreRegsMcs51),
            0x02 => Some(TlvType::CoreRegsArmCm),
            0x03 => Some(TlvType::CoreRegsRiscv32),
            0x04 => Some(TlvType::CoreRegsXtensa),
            0x05 => Some(TlvType::FpuRegsArmCm),
            0x10 => Some(TlvType::GpioSnapshot),
            0x20 => Some(TlvType::NetStatus),
            _ => None,
        }
    }
}

/// Wire v2 32 字节固定公共头
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WireV2Header {
    pub arch_id: u8,
    pub pc: u32,
    pub total_cycles: u64,
    pub run_status: u8,
    pub irq_active_mask: u8,
    pub tlv_count: u16,
    pub events_offset: u32,
    pub event_count: u32,
    pub flags: u32,
}

/// Wire v2 帧编码构建器（小端序：32B 公共头 + TLV 列表 + N×12B 事件流）
pub struct WireV2Builder {
    buf: Vec<u8>,
    tlv_count: u16,
    events: Vec<EventV2>,
    dropped_events: u32,
}

impl WireV2Builder {
    pub fn new(
        arch: McuArch,
        pc: u32,
        total_cycles: u64,
        run_status: u8,
        irq_active_mask: u8,
        flags: u32,
    ) -> Self {
        let mut buf = Vec::with_capacity(512);
        buf.extend_from_slice(&WIRE_V2_MAGIC);
        buf.push(WIRE_V2_VERSION);
        buf.push(arch.arch_id());
        buf.extend_from_slice(&pc.to_le_bytes());
        buf.extend_from_slice(&total_cycles.to_le_bytes());
        buf.push(run_status);
        buf.push(irq_active_mask);
        buf.extend_from_slice(&0u16.to_le_bytes()); // tlv_count placeholder
        buf.extend_from_slice(&0u32.to_le_bytes()); // events_offset placeholder
        buf.extend_from_slice(&0u32.to_le_bytes()); // event_count placeholder
        buf.extend_from_slice(&flags.to_le_bytes());
        debug_assert_eq!(buf.len(), WIRE_V2_HEADER_BYTES);
        Self {
            buf,
            tlv_count: 0,
            events: Vec::new(),
            dropped_events: 0,
        }
    }

    /// 追加一段 TLV（[0] type, [1] reserved=0, [2..4] len LE, [4..] payload）
    pub fn push_tlv(&mut self, tlv_type: TlvType, payload: &[u8]) {
        assert!(payload.len() <= u16::MAX as usize);
        self.buf.push(tlv_type as u8);
        self.buf.push(0);
        self.buf
            .extend_from_slice(&(payload.len() as u16).to_le_bytes());
        self.buf.extend_from_slice(payload);
        self.tlv_count = self.tlv_count.saturating_add(1);
    }

    /// 便捷编码 GpioSnapshot TLV：[0..2] pin_count, [2..4] reserved, [4..] levels + dirs
    pub fn push_gpio_snapshot(&mut self, pin_count: u16, levels: &[u8], dirs: &[u8]) {
        let mut payload = Vec::with_capacity(4 + levels.len() + dirs.len());
        payload.extend_from_slice(&pin_count.to_le_bytes());
        payload.extend_from_slice(&((levels.len() as u16) & 0xFF).to_le_bytes());
        payload.extend_from_slice(levels);
        payload.extend_from_slice(dirs);
        self.push_tlv(TlvType::GpioSnapshot, &payload);
    }

    /// 便捷编码 NetStatus TLV (16B): [0] connected, [1] link_up, [2..6] ip, [6..8] reserved, [8..12] rx, [12..16] tx
    pub fn push_net_status(
        &mut self,
        connected: bool,
        link_up: bool,
        ip: [u8; 4],
        rx_packets: u32,
        tx_packets: u32,
    ) {
        let mut payload = Vec::with_capacity(16);
        payload.push(connected as u8);
        payload.push(link_up as u8);
        payload.extend_from_slice(&ip);
        payload.extend_from_slice(&0u16.to_le_bytes());
        payload.extend_from_slice(&rx_packets.to_le_bytes());
        payload.extend_from_slice(&tx_packets.to_le_bytes());
        self.push_tlv(TlvType::NetStatus, &payload);
    }

    pub fn push_event(&mut self, ev: EventV2) {
        if self.events.len() < MAX_FRAME_EVENTS_V2 {
            self.events.push(ev);
        } else {
            self.dropped_events = self.dropped_events.saturating_add(1);
        }
    }

    pub fn extend_events(&mut self, events: &[EventV2]) {
        for &ev in events {
            self.push_event(ev);
        }
    }

    pub fn finish(mut self) -> Vec<u8> {
        let events_offset = self.buf.len() as u32;
        let event_count = self.events.len() as u32;
        self.buf[18..20].copy_from_slice(&self.tlv_count.to_le_bytes());
        self.buf[20..24].copy_from_slice(&events_offset.to_le_bytes());
        self.buf[24..28].copy_from_slice(&event_count.to_le_bytes());
        if self.dropped_events > 0 {
            let flags =
                u32::from_le_bytes([self.buf[28], self.buf[29], self.buf[30], self.buf[31]]);
            self.buf[28..32].copy_from_slice(&(flags | 0x01).to_le_bytes());
        }

        self.buf.reserve(self.events.len() * EVENT_V2_BYTES);
        for ev in self.events {
            self.buf.extend_from_slice(&ev.cycle_offset.to_le_bytes());
            self.buf.push(ev.kind as u8);
            self.buf.push(ev.channel);
            self.buf.extend_from_slice(&ev.pin_or_sub.to_le_bytes());
            self.buf.extend_from_slice(&ev.value.to_le_bytes());
        }
        self.buf
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WireV2Tlv<'a> {
    pub raw_type: u8,
    pub payload: &'a [u8],
}

#[derive(Debug, PartialEq, Eq)]
pub struct WireV2Decoded<'a> {
    pub header: WireV2Header,
    pub tlvs: Vec<WireV2Tlv<'a>>,
    pub events: Vec<EventV2>,
}

/// 快速判定字节切片是否为 Wire v2 帧
#[inline(always)]
pub fn is_wire_v2(buf: &[u8]) -> bool {
    buf.len() >= WIRE_V2_HEADER_BYTES && buf[0..2] == WIRE_V2_MAGIC && buf[2] == WIRE_V2_VERSION
}

pub fn decode_wire_v2(buf: &[u8]) -> Result<WireV2Decoded<'_>, &'static str> {
    if buf.len() < WIRE_V2_HEADER_BYTES {
        return Err("wire v2 buffer shorter than 32B header");
    }
    if buf[0..2] != WIRE_V2_MAGIC {
        return Err("invalid wire v2 magic");
    }
    if buf[2] != WIRE_V2_VERSION {
        return Err("unsupported wire v2 version");
    }

    let arch_id = buf[3];
    let pc = u32::from_le_bytes([buf[4], buf[5], buf[6], buf[7]]);
    let total_cycles = u64::from_le_bytes([
        buf[8], buf[9], buf[10], buf[11], buf[12], buf[13], buf[14], buf[15],
    ]);
    let run_status = buf[16];
    let irq_active_mask = buf[17];
    let tlv_count = u16::from_le_bytes([buf[18], buf[19]]);
    let events_offset = u32::from_le_bytes([buf[20], buf[21], buf[22], buf[23]]);
    let event_count = u32::from_le_bytes([buf[24], buf[25], buf[26], buf[27]]);
    let flags = u32::from_le_bytes([buf[28], buf[29], buf[30], buf[31]]);

    let ev_off = events_offset as usize;
    if ev_off < WIRE_V2_HEADER_BYTES || ev_off > buf.len() {
        return Err("invalid wire v2 events_offset");
    }
    let expected_ev_bytes = (event_count as usize)
        .checked_mul(EVENT_V2_BYTES)
        .ok_or("event byte count overflow")?;
    if ev_off.saturating_add(expected_ev_bytes) > buf.len() {
        return Err("truncated wire v2 events section");
    }

    // TLV 头至少 4 字节：按剩余字节上限预分配，避免 16 字节输入声明 65535 个 TLV 造成内存放大
    let max_tlvs = (ev_off - WIRE_V2_HEADER_BYTES) / 4;
    let mut tlvs = Vec::with_capacity((tlv_count as usize).min(max_tlvs));
    let mut cursor = WIRE_V2_HEADER_BYTES;
    for _ in 0..tlv_count {
        if cursor + 4 > ev_off {
            return Err("truncated wire v2 TLV header");
        }
        let raw_type = buf[cursor];
        let len = u16::from_le_bytes([buf[cursor + 2], buf[cursor + 3]]) as usize;
        cursor += 4;
        if cursor + len > ev_off {
            return Err("truncated wire v2 TLV payload");
        }
        tlvs.push(WireV2Tlv {
            raw_type,
            payload: &buf[cursor..cursor + len],
        });
        cursor += len;
    }

    let mut events = Vec::with_capacity(event_count as usize);
    for i in 0..event_count as usize {
        let base = ev_off + i * EVENT_V2_BYTES;
        let cycle_offset =
            u32::from_le_bytes([buf[base], buf[base + 1], buf[base + 2], buf[base + 3]]);
        let kind = EventKind::from_u8(buf[base + 4]);
        let channel = buf[base + 5];
        let pin_or_sub = u16::from_le_bytes([buf[base + 6], buf[base + 7]]);
        let value =
            u32::from_le_bytes([buf[base + 8], buf[base + 9], buf[base + 10], buf[base + 11]]);
        events.push(EventV2 {
            cycle_offset,
            kind,
            channel,
            pin_or_sub,
            value,
        });
    }

    Ok(WireV2Decoded {
        header: WireV2Header {
            arch_id,
            pc,
            total_cycles,
            run_status,
            irq_active_mask,
            tlv_count,
            events_offset,
            event_count,
            flags,
        },
        tlvs,
        events,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wire_v2_round_trip_and_tlv_decode() {
        assert_eq!(TlvType::from_u8(0x05), Some(TlvType::FpuRegsArmCm));
        let mut b = WireV2Builder::new(McuArch::ArmCortexM, 0x0800_0123, 987_654_321, 1, 0x0A, 0);
        b.push_tlv(TlvType::CoreRegsArmCm, &[1, 2, 3, 4]);
        let fpu_stub = [0xAAu8; 136];
        b.push_tlv(TlvType::FpuRegsArmCm, &fpu_stub);
        b.push_gpio_snapshot(32, &[0xAA, 0x55, 0x00, 0xFF], &[0xFF, 0x00, 0xFF, 0x00]);
        b.push_net_status(true, true, [10, 0, 2, 15], 12, 34);
        b.push_event(EventV2 {
            cycle_offset: 42,
            kind: EventKind::PinChange,
            channel: 0,
            pin_or_sub: 5,
            value: 1,
        });
        b.push_event(EventV2 {
            cycle_offset: 100,
            kind: EventKind::UartTx,
            channel: 1,
            pin_or_sub: 0,
            value: b'H' as u32,
        });

        let raw = b.finish();
        assert!(is_wire_v2(&raw));
        let dec = decode_wire_v2(&raw).expect("decode wire v2");
        assert_eq!(dec.header.arch_id, McuArch::ArmCortexM.arch_id());
        assert_eq!(dec.header.pc, 0x0800_0123);
        assert_eq!(dec.header.total_cycles, 987_654_321);
        assert_eq!(dec.header.run_status, 1);
        assert_eq!(dec.header.irq_active_mask, 0x0A);
        assert_eq!(dec.header.tlv_count, 4);
        assert_eq!(dec.header.event_count, 2);
        assert_eq!(dec.tlvs.len(), 4);
        assert_eq!(dec.tlvs[0].raw_type, TlvType::CoreRegsArmCm as u8);
        assert_eq!(dec.tlvs[0].payload, &[1, 2, 3, 4]);
        assert_eq!(dec.tlvs[1].raw_type, TlvType::FpuRegsArmCm as u8);
        assert_eq!(dec.tlvs[1].payload.len(), 136);
        assert_eq!(dec.events[0].pin_or_sub, 5);
        assert_eq!(dec.events[1].kind, EventKind::UartTx);
        assert_eq!(dec.events[1].channel, 1);
        assert_eq!(dec.events[1].value, b'H' as u32);
    }

    #[test]
    fn wire_v2_rejects_corrupted_bounds() {
        let b = WireV2Builder::new(McuArch::Mcs51, 0, 0, 0, 0, 0);
        let mut raw = b.finish();
        raw[0] = b'X';
        assert!(!is_wire_v2(&raw));
        assert!(decode_wire_v2(&raw).is_err());
        assert!(decode_wire_v2(&[0u8; 10]).is_err());
    }
}
