#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EventKind {
    None = 0,
    PinChange = 1,
    UartTx = 2,
    BreakpointHit = 3,
    I2cTx = 4,
    SpiXfer = 5,
    PwmDuty = 6,
    WifiEvent = 7,
    Fault = 8,
}

impl EventKind {
    pub const fn from_u8(v: u8) -> Self {
        match v {
            1 => EventKind::PinChange,
            2 => EventKind::UartTx,
            3 => EventKind::BreakpointHit,
            4 => EventKind::I2cTx,
            5 => EventKind::SpiXfer,
            6 => EventKind::PwmDuty,
            7 => EventKind::WifiEvent,
            8 => EventKind::Fault,
            _ => EventKind::None,
        }
    }
}

/// Wire v1 8 字节紧凑事件（向后兼容 8051）
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SimEvent {
    pub cycle_offset: u32,
    pub kind: EventKind,
    pub port: u8,
    pub value: u8,
    pub _pad: u8,
}

impl SimEvent {
    pub const EMPTY: Self = Self {
        cycle_offset: 0,
        kind: EventKind::None,
        port: 0,
        value: 0,
        _pad: 0,
    };
}

pub const MAX_FRAME_EVENTS: usize = 4096;

pub struct EventRingBuffer {
    buf: [SimEvent; MAX_FRAME_EVENTS],
    len: usize,
    pub dropped: u32,
}

impl EventRingBuffer {
    pub const fn new() -> Self {
        Self {
            buf: [SimEvent::EMPTY; MAX_FRAME_EVENTS],
            len: 0,
            dropped: 0,
        }
    }

    #[inline(always)]
    pub fn push(&mut self, cycle_offset: u32, kind: EventKind, port: u8, value: u8) {
        if self.len < MAX_FRAME_EVENTS {
            self.buf[self.len] = SimEvent {
                cycle_offset,
                kind,
                port,
                value,
                _pad: 0,
            };
            self.len += 1;
        } else {
            self.dropped = self.dropped.saturating_add(1);
        }
    }

    #[inline(always)]
    pub fn as_slice(&self) -> &[SimEvent] {
        &self.buf[..self.len]
    }

    #[inline(always)]
    pub fn clear(&mut self) {
        self.len = 0;
        self.dropped = 0;
    }
}

impl Default for EventRingBuffer {
    fn default() -> Self {
        Self::new()
    }
}

/// Wire v2 12 字节通用事件：支持 16-bit PinId、多通道 UART/I2C/SPI 与 32-bit 负载
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EventV2 {
    pub cycle_offset: u32,
    pub kind: EventKind,
    pub channel: u8,
    pub pin_or_sub: u16,
    pub value: u32,
}

impl EventV2 {
    pub const EMPTY: Self = Self {
        cycle_offset: 0,
        kind: EventKind::None,
        channel: 0,
        pin_or_sub: 0,
        value: 0,
    };
}

pub const MAX_FRAME_EVENTS_V2: usize = 8192;

pub struct EventV2Buffer {
    buf: Vec<EventV2>,
    pub dropped: u32,
}

impl EventV2Buffer {
    pub fn new() -> Self {
        Self {
            buf: Vec::with_capacity(256),
            dropped: 0,
        }
    }

    #[inline(always)]
    pub fn push(
        &mut self,
        cycle_offset: u32,
        kind: EventKind,
        channel: u8,
        pin_or_sub: u16,
        value: u32,
    ) {
        if self.buf.len() < MAX_FRAME_EVENTS_V2 {
            self.buf.push(EventV2 {
                cycle_offset,
                kind,
                channel,
                pin_or_sub,
                value,
            });
        } else {
            self.dropped = self.dropped.saturating_add(1);
        }
    }

    #[inline(always)]
    pub fn as_slice(&self) -> &[EventV2] {
        &self.buf
    }

    #[inline(always)]
    pub fn clear(&mut self) {
        self.buf.clear();
        self.dropped = 0;
    }
}

impl Default for EventV2Buffer {
    fn default() -> Self {
        Self::new()
    }
}
