use super::{
    crc8_maxim, PinRef, MS, OW_PRESENCE_LEN, OW_PRESENCE_WAIT, OW_READ0_HOLD, OW_RESET_MIN,
    OW_WRITE1_MAX,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OwMode {
    /// 等待复位：读时隙返回 1
    Idle,
    RomCmd,
    MatchRom,
    FuncCmd,
    WriteScratch,
    /// 发送 buf[..len]，结束后进入 Idle
    Tx,
    /// CONVERT T 后读时隙：转换中返回 0，完成后返回 1
    ConvertPoll,
    /// SEARCH ROM：phase 0 发位、1 发反码、2 收主机方向位
    Search,
}

pub struct Ds18b20 {
    pub pin: PinRef,
    pub rom: [u8; 8],
    pub temp_mc: i32,
    pub scratch: [u8; 9],
    pub eeprom: [u8; 3],
    conv_end: Option<u64>,
    // 协议状态
    prev_level: bool,
    low_start: u64,
    mode: OwMode,
    shift: u8,
    bitn: u8,
    buf: [u8; 9],
    buf_len: u8,
    buf_pos: u8,
    search_bit: u8,
    search_phase: u8,
    /// READ ROM 发送完毕后进入功能命令阶段（否则进入 Idle）
    after_tx_func: bool,
    pull_until: u64,
    presence_start: u64,
    presence_end: u64,
}

impl Ds18b20 {
    pub fn new(pin: PinRef, index: usize) -> Self {
        let mut rom: [u8; 8] = [0x28, 0x5F, 0x1C, 0x77, 0x91, 0x0A, 0x02, 0x00];
        rom[1] = rom[1].wrapping_add(index as u8);
        rom[7] = crc8_maxim(&rom[..7]);
        let mut s = Self {
            pin,
            rom,
            temp_mc: 25_000,
            // 上电默认：+85°C、TH=75、TL=70、12 位
            scratch: [0x50, 0x05, 0x4B, 0x46, 0x7F, 0xFF, 0x0C, 0x10, 0x00],
            eeprom: [0x4B, 0x46, 0x7F],
            conv_end: None,
            prev_level: true,
            low_start: 0,
            mode: OwMode::Idle,
            shift: 0,
            bitn: 0,
            buf: [0; 9],
            buf_len: 0,
            buf_pos: 0,
            search_bit: 0,
            search_phase: 0,
            after_tx_func: false,
            pull_until: 0,
            presence_start: 0,
            presence_end: 0,
        };
        s.update_crc();
        s
    }

    fn update_crc(&mut self) {
        self.scratch[8] = crc8_maxim(&self.scratch[..8]);
    }

    pub fn resolution(&self) -> u8 {
        9 + ((self.scratch[4] >> 5) & 0x03)
    }

    pub(super) fn conv_time_ns(&self) -> u64 {
        // 93.75 / 187.5 / 375 / 750 ms
        (750 * MS) >> (12 - self.resolution())
    }

    pub(super) fn raw_temp(&self) -> u16 {
        let t = self.temp_mc as i64 * 16;
        let raw = if t >= 0 {
            (t + 500) / 1000
        } else {
            (t - 500) / 1000
        };
        let clear = (1i64 << (12 - self.resolution())) - 1;
        ((raw & !clear) as i16) as u16
    }

    pub(super) fn finish_conversion(&mut self, now: u64) {
        if let Some(end) = self.conv_end {
            if now >= end {
                let raw = self.raw_temp();
                self.scratch[0] = raw as u8;
                self.scratch[1] = (raw >> 8) as u8;
                self.update_crc();
                self.conv_end = None;
            }
        }
    }

    pub(super) fn reset_protocol(&mut self) {
        self.prev_level = true;
        self.mode = OwMode::Idle;
        self.shift = 0;
        self.bitn = 0;
        self.pull_until = 0;
        self.presence_start = 0;
        self.presence_end = 0;
    }

    fn start_rx(&mut self, mode: OwMode) {
        self.mode = mode;
        self.shift = 0;
        self.bitn = 0;
        self.buf_pos = 0;
    }

    fn start_tx(&mut self, data: &[u8]) {
        self.buf[..data.len()].copy_from_slice(data);
        self.buf_len = data.len() as u8;
        self.buf_pos = 0;
        self.bitn = 0;
        self.mode = OwMode::Tx;
    }

    #[inline(always)]
    fn rom_bit(&self, i: u8) -> bool {
        (self.rom[(i >> 3) as usize] >> (i & 7)) & 1 != 0
    }

    fn on_byte(&mut self, byte: u8, now: u64) {
        match self.mode {
            OwMode::RomCmd => match byte {
                0x33 => {
                    let rom = self.rom;
                    self.start_tx(&rom);
                    // READ ROM 发完后进入功能命令阶段
                    self.after_tx_func = true;
                }
                0xCC => self.start_rx(OwMode::FuncCmd),
                0x55 => self.start_rx(OwMode::MatchRom),
                0xF0 => {
                    self.mode = OwMode::Search;
                    self.search_bit = 0;
                    self.search_phase = 0;
                }
                _ => self.mode = OwMode::Idle,
            },
            OwMode::MatchRom => {
                self.buf[self.buf_pos as usize] = byte;
                self.buf_pos += 1;
                if self.buf_pos == 8 {
                    if self.buf[..8] == self.rom {
                        self.start_rx(OwMode::FuncCmd);
                    } else {
                        self.mode = OwMode::Idle;
                    }
                }
            }
            OwMode::FuncCmd => match byte {
                0x44 => {
                    self.conv_end = Some(now + self.conv_time_ns());
                    self.mode = OwMode::ConvertPoll;
                }
                0xBE => {
                    self.finish_conversion(now);
                    let sp = self.scratch;
                    self.start_tx(&sp);
                }
                0x4E => self.start_rx(OwMode::WriteScratch),
                0x48 => {
                    self.eeprom.copy_from_slice(&self.scratch[2..5]);
                    self.mode = OwMode::Idle;
                }
                0xB8 => {
                    let e = self.eeprom;
                    self.scratch[2..5].copy_from_slice(&e);
                    self.update_crc();
                    self.mode = OwMode::Idle;
                }
                // READ POWER SUPPLY：外部供电，读时隙返回 1
                _ => self.mode = OwMode::Idle,
            },
            OwMode::WriteScratch => {
                let idx = 2 + self.buf_pos as usize;
                self.scratch[idx] = if idx == 4 { (byte & 0x60) | 0x1F } else { byte };
                self.buf_pos += 1;
                self.update_crc();
                if self.buf_pos == 3 {
                    self.mode = OwMode::Idle;
                }
            }
            _ => {}
        }
    }

    fn rx_bit(&mut self, bit: bool, now: u64) {
        if bit {
            self.shift |= 1 << self.bitn;
        }
        self.bitn += 1;
        if self.bitn == 8 {
            let byte = self.shift;
            self.shift = 0;
            self.bitn = 0;
            self.on_byte(byte, now);
        }
    }

    fn on_falling(&mut self, now: u64) {
        self.low_start = now;
        let send_zero = match self.mode {
            OwMode::Tx => {
                let bit = (self.buf[self.buf_pos as usize] >> self.bitn) & 1;
                self.bitn += 1;
                if self.bitn == 8 {
                    self.bitn = 0;
                    self.buf_pos += 1;
                    if self.buf_pos >= self.buf_len {
                        if self.after_tx_func {
                            self.after_tx_func = false;
                            self.start_rx(OwMode::FuncCmd);
                        } else {
                            self.mode = OwMode::Idle;
                        }
                    }
                }
                bit == 0
            }
            OwMode::ConvertPoll => self.conv_end.is_some_and(|end| now < end),
            OwMode::Search if self.search_phase < 2 => {
                let b = self.rom_bit(self.search_bit);
                let out = if self.search_phase == 0 { b } else { !b };
                self.search_phase += 1;
                !out
            }
            _ => false,
        };
        if send_zero {
            self.pull_until = now + OW_READ0_HOLD;
        }
    }

    fn on_rising(&mut self, now: u64) {
        let low = now.saturating_sub(self.low_start);
        if low >= OW_RESET_MIN {
            // 复位脉冲：等待 15..60µs 后回应存在脉冲
            self.presence_start = now + OW_PRESENCE_WAIT;
            self.presence_end = self.presence_start + OW_PRESENCE_LEN;
            self.pull_until = 0;
            self.after_tx_func = false;
            self.start_rx(OwMode::RomCmd);
            return;
        }
        let bit = low < OW_WRITE1_MAX;
        match self.mode {
            OwMode::RomCmd | OwMode::MatchRom | OwMode::FuncCmd | OwMode::WriteScratch => {
                self.rx_bit(bit, now)
            }
            OwMode::Search if self.search_phase == 2 => {
                if bit != self.rom_bit(self.search_bit) {
                    self.mode = OwMode::Idle;
                } else {
                    self.search_phase = 0;
                    self.search_bit += 1;
                    if self.search_bit == 64 {
                        self.start_rx(OwMode::FuncCmd);
                    }
                }
            }
            _ => {}
        }
    }

    pub(super) fn step(&mut self, now: u64, levels: u8) {
        self.finish_conversion(now);
        let level = levels & 1 != 0;
        if level != self.prev_level {
            self.prev_level = level;
            if level {
                self.on_rising(now);
            } else {
                self.on_falling(now);
            }
        }
    }

    pub(super) fn pull_mask(&self, now: u64) -> u8 {
        let presence = now >= self.presence_start && now < self.presence_end;
        (presence || now < self.pull_until) as u8
    }

    pub(super) fn next_deadline(&self, now: u64) -> u64 {
        let mut d = u64::MAX;
        for t in [self.presence_start, self.presence_end, self.pull_until] {
            if t > now && t < d {
                d = t;
            }
        }
        d
    }

    pub(super) fn set_param(&mut self, key: &str, value: f64) {
        if key == "temp_mc" && value.is_finite() {
            let v = value as i64;
            self.temp_mc = v.clamp(-55_000, 125_000) as i32;
        }
    }

    pub(super) fn state(&self, now: u64) -> String {
        let converting = self.conv_end.is_some_and(|e| now < e) as u8;
        format!(
            "type=ds18b20;temp_mc={};res={};converting={}",
            self.temp_mc,
            self.resolution(),
            converting
        )
    }
}

// ───────────────────────── AT24C02 ─────────────────────────
