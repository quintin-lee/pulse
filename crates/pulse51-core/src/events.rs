#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EventKind {
    None = 0,
    PinChange = 1,
    UartTx = 2,
    BreakpointHit = 3,
}

/// 8 字节紧凑事件，方便后续直接按二进制传给 WASM / Tauri 前端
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
