//! 外部双向总线器件（DS18B20 / AT24C02 / DS1302）。
//!
//! 设计要点：
//! - 器件挂在端口引脚上，采用**线与（open-drain）**模型：器件只能把线拉低，
//!   引脚电平 = 锁存器 & 外部输入 & 器件拉低掩码（见 `PortState::bus_in`）。
//! - 器件观察的是**主机驱动电平**（latch & external_in，不含器件自身的拉低），
//!   因此器件自己拉低 SDA / IO 时不会被误判为 START/STOP 等边沿。
//! - 惰性求值：每次端口锁存器写入、端口读取以及器件自身的定时截止点（`deadline`）
//!   到达时才推进器件状态机，未挂载器件时热路径零开销。
//! - 时间以纳秒计（由机器周期 × 每机器周期时钟数 / 晶振频率换算，余数累计无漂移），
//!   MCU 复位不清零器件时间（RTC 继续走时、EEPROM 内容保留）。

use core::fmt::Write as _;

const US: u64 = 1_000;
const MS: u64 = 1_000_000;
const SEC: u64 = 1_000_000_000;

/// 引脚引用：`P<port>.<bit>`
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PinRef {
    pub port: u8,
    pub bit: u8,
}

impl PinRef {
    #[inline(always)]
    pub fn mask(&self) -> u8 {
        1u8 << self.bit
    }

    /// 解析 `P3.7` / `p3.7` 形式的引脚描述
    pub fn parse(s: &str) -> Option<Self> {
        let b = s.trim().as_bytes();
        if b.len() != 4 || (b[0] != b'P' && b[0] != b'p') || b[2] != b'.' {
            return None;
        }
        let port = b[1].wrapping_sub(b'0');
        let bit = b[3].wrapping_sub(b'0');
        if port > 3 || bit > 7 {
            return None;
        }
        Some(Self { port, bit })
    }
}

// ───────────────────────── 通用工具 ─────────────────────────

/// Dallas/Maxim 1-Wire CRC8（多项式 x^8 + x^5 + x^4 + 1，反射形式 0x8C）
pub fn crc8_maxim(data: &[u8]) -> u8 {
    let mut crc = 0u8;
    for &byte in data {
        let mut b = byte;
        for _ in 0..8 {
            let mix = (crc ^ b) & 0x01;
            crc >>= 1;
            if mix != 0 {
                crc ^= 0x8C;
            }
            b >>= 1;
        }
    }
    crc
}

#[inline(always)]
fn to_bcd(v: u32) -> u8 {
    (((v / 10) % 10) << 4 | (v % 10)) as u8
}

#[inline(always)]
fn from_bcd(v: u8) -> u32 {
    ((v >> 4) as u32) * 10 + (v & 0x0F) as u32
}

/// Howard Hinnant 公历算法：(y, m, d) -> 自 1970-01-01 起天数
fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m as i64 + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// 天数 -> (y, m, d)
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

fn days_in_month(y: i64, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        _ => {
            if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 {
                29
            } else {
                28
            }
        }
    }
}

/// 周一 = 0 … 周日 = 6（1970-01-01 为周四）
#[inline(always)]
fn weekday_mon0(days: i64) -> i64 {
    (days + 3).rem_euclid(7)
}

fn push_hex(out: &mut String, data: &[u8]) {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    for &b in data {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0F) as usize] as char);
    }
}

// ───────────────────────── DS18B20 ─────────────────────────

/// 1-Wire 时序阈值（宽松容差，兼容 12T@11.0592MHz 的 SDCC 延时循环）
const OW_RESET_MIN: u64 = 380 * US; // 规格 ≥480µs，放宽
const OW_WRITE1_MAX: u64 = 30 * US; // 低电平短于采样点（典型 30µs）视为写 1
const OW_PRESENCE_WAIT: u64 = 30 * US; // 15..60µs
const OW_PRESENCE_LEN: u64 = 120 * US; // 60..240µs
const OW_READ0_HOLD: u64 = 45 * US; // 读 0 时器件保持拉低的时长（自下降沿起）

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

    fn conv_time_ns(&self) -> u64 {
        // 93.75 / 187.5 / 375 / 750 ms
        (750 * MS) >> (12 - self.resolution())
    }

    fn raw_temp(&self) -> u16 {
        let t = self.temp_mc as i64 * 16;
        let raw = if t >= 0 {
            (t + 500) / 1000
        } else {
            (t - 500) / 1000
        };
        let clear = (1i64 << (12 - self.resolution())) - 1;
        ((raw & !clear) as i16) as u16
    }

    fn finish_conversion(&mut self, now: u64) {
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

    fn reset_protocol(&mut self) {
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

    fn step(&mut self, now: u64, levels: u8) {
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

    fn pull_mask(&self, now: u64) -> u8 {
        let presence = now >= self.presence_start && now < self.presence_end;
        (presence || now < self.pull_until) as u8
    }

    fn next_deadline(&self, now: u64) -> u64 {
        let mut d = u64::MAX;
        for t in [self.presence_start, self.presence_end, self.pull_until] {
            if t > now && t < d {
                d = t;
            }
        }
        d
    }

    fn set_param(&mut self, key: &str, value: f64) {
        if key == "temp_mc" && value.is_finite() {
            let v = value as i64;
            self.temp_mc = v.clamp(-55_000, 125_000) as i32;
        }
    }

    fn state(&self, now: u64) -> String {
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum I2cState {
    Idle,
    RxAddr,
    RxWord,
    RxData,
    Tx,
}

pub struct At24c02 {
    pub scl: PinRef,
    pub sda: PinRef,
    pub addr: u8,
    pub mem: [u8; 256],
    pub ptr: u8,
    prev: u8,
    state: I2cState,
    bit: u8,
    shift: u8,
    tx_byte: u8,
    sda_low: bool,
    ack_phase: bool,
    ack_then_tx: bool,
    master_ack: bool,
}

impl At24c02 {
    pub fn new(scl: PinRef, sda: PinRef, addr: u8) -> Self {
        Self {
            scl,
            sda,
            addr: addr & 0x07,
            mem: [0xFF; 256],
            ptr: 0,
            prev: 0b11,
            state: I2cState::Idle,
            bit: 0,
            shift: 0,
            tx_byte: 0xFF,
            sda_low: false,
            ack_phase: false,
            ack_then_tx: false,
            master_ack: false,
        }
    }

    fn reset_protocol(&mut self) {
        self.prev = 0b11;
        self.state = I2cState::Idle;
        self.sda_low = false;
        self.ack_phase = false;
        self.ack_then_tx = false;
    }

    fn load_tx(&mut self) {
        self.tx_byte = self.mem[self.ptr as usize];
        self.ptr = self.ptr.wrapping_add(1);
        self.bit = 0;
        self.sda_low = self.tx_byte & 0x80 == 0;
    }

    fn on_sda_edge(&mut self, sda: bool) {
        if sda {
            // STOP
            self.state = I2cState::Idle;
            self.sda_low = false;
            self.ack_phase = false;
        } else {
            // START / 重复 START
            self.state = I2cState::RxAddr;
            self.bit = 0;
            self.shift = 0;
            self.sda_low = false;
            self.ack_phase = false;
            self.ack_then_tx = false;
        }
    }

    fn on_scl_rising(&mut self, sda: bool) {
        match self.state {
            I2cState::RxAddr | I2cState::RxWord | I2cState::RxData if !self.ack_phase => {
                self.shift = (self.shift << 1) | sda as u8;
                self.bit += 1;
            }
            I2cState::Tx if self.ack_phase => self.master_ack = !sda,
            _ => {}
        }
    }

    fn on_scl_falling(&mut self) {
        match self.state {
            I2cState::Idle => {}
            I2cState::Tx => {
                if self.ack_phase {
                    self.ack_phase = false;
                    if self.master_ack {
                        self.load_tx();
                    } else {
                        self.state = I2cState::Idle;
                        self.sda_low = false;
                    }
                } else {
                    self.bit += 1;
                    if self.bit < 8 {
                        self.sda_low = (self.tx_byte >> (7 - self.bit)) & 1 == 0;
                    } else {
                        self.sda_low = false;
                        self.ack_phase = true;
                    }
                }
            }
            _ => {
                if self.ack_phase {
                    // ACK 时钟结束：释放 SDA
                    self.ack_phase = false;
                    self.sda_low = false;
                    self.bit = 0;
                    self.shift = 0;
                    if self.ack_then_tx {
                        self.ack_then_tx = false;
                        self.state = I2cState::Tx;
                        self.load_tx();
                    }
                } else if self.bit >= 8 {
                    let byte = self.shift;
                    let ack = match self.state {
                        I2cState::RxAddr => {
                            if (byte >> 1) == (0x50 | self.addr) {
                                if byte & 1 != 0 {
                                    self.ack_then_tx = true;
                                } else {
                                    self.state = I2cState::RxWord;
                                }
                                true
                            } else {
                                false
                            }
                        }
                        I2cState::RxWord => {
                            self.ptr = byte;
                            self.state = I2cState::RxData;
                            true
                        }
                        _ => {
                            self.mem[self.ptr as usize] = byte;
                            // 页写：低 3 位在 8 字节页内回绕
                            self.ptr = (self.ptr & 0xF8) | (self.ptr.wrapping_add(1) & 0x07);
                            true
                        }
                    };
                    if ack {
                        self.sda_low = true;
                        self.ack_phase = true;
                    } else {
                        self.state = I2cState::Idle;
                    }
                }
            }
        }
    }

    fn step(&mut self, levels: u8) {
        let changed = levels ^ self.prev;
        if changed == 0 {
            return;
        }
        let scl = levels & 1 != 0;
        let sda = levels & 2 != 0;
        let prev_scl = self.prev & 1 != 0;
        self.prev = levels;
        let scl_changed = changed & 1 != 0;
        let sda_changed = changed & 2 != 0;
        if scl_changed && !scl {
            // SCL 下降：先处理时钟再处理数据变化（数据在低电平期间改变是合法的）
            self.on_scl_falling();
        } else if sda_changed && prev_scl && scl == prev_scl {
            self.on_sda_edge(sda);
        }
        if scl_changed && scl {
            self.on_scl_rising(sda);
        }
    }

    fn set_param(&mut self, key: &str, _value: f64) {
        if key == "clear" {
            self.mem.fill(0xFF);
        }
    }

    fn state_str(&self) -> String {
        let mut s = format!("type=at24c02;addr={};ptr={};mem=", self.addr, self.ptr);
        push_hex(&mut s, &self.mem);
        s
    }
}

// ───────────────────────── DS1302 ─────────────────────────

pub struct Ds1302 {
    pub rst: PinRef,
    pub sclk: PinRef,
    pub io: PinRef,
    /// 朴素（无时区）Unix 秒
    secs: i64,
    sub_ns: u64,
    last_ns: u64,
    pub halted: bool,
    pub h12: bool,
    /// 星期寄存器相对 ISO 星期（周一=1）的偏移
    dow_off: i64,
    pub wp: bool,
    pub trickle: u8,
    pub ram: [u8; 31],
    // 协议
    prev: u8,
    active: bool,
    bitn: u16,
    cmd: u8,
    shift: u8,
    out_count: u16,
    snap: [u8; 9],
    io_low: bool,
}

const DS1302_DEFAULT_EPOCH: i64 = 1_767_225_600; // 2026-01-01 00:00:00

/// DS1302 日历/时钟拆分字段。
#[derive(Clone, Copy)]
struct RtcFields {
    y: i64,
    mo: u32,
    d: u32,
    h: u32,
    mi: u32,
    s: u32,
    dow: u32,
}

impl Ds1302 {
    pub fn new(rst: PinRef, sclk: PinRef, io: PinRef) -> Self {
        Self {
            rst,
            sclk,
            io,
            secs: DS1302_DEFAULT_EPOCH,
            sub_ns: 0,
            last_ns: 0,
            halted: false,
            h12: false,
            dow_off: 0,
            wp: false,
            trickle: 0x5C,
            ram: [0; 31],
            prev: 0b010,
            active: false,
            bitn: 0,
            cmd: 0,
            shift: 0,
            out_count: 0,
            snap: [0; 9],
            io_low: false,
        }
    }

    fn reset_protocol(&mut self) {
        self.prev = 0b111;
        self.active = false;
        self.io_low = false;
        self.bitn = 0;
    }

    fn advance(&mut self, now: u64) {
        let dt = now.saturating_sub(self.last_ns);
        self.last_ns = now;
        if !self.halted {
            self.sub_ns += dt;
            if self.sub_ns >= SEC {
                self.secs += (self.sub_ns / SEC) as i64;
                self.sub_ns %= SEC;
            }
        }
    }

    /// (year, month, date, hour24, min, sec, dow 1..7)
    fn fields(&self) -> RtcFields {
        let days = self.secs.div_euclid(86_400);
        let sod = self.secs.rem_euclid(86_400) as u32;
        let (y, m, d) = civil_from_days(days);
        let dow = (weekday_mon0(days) + self.dow_off).rem_euclid(7) as u32 + 1;
        RtcFields {
            y,
            mo: m,
            d,
            h: sod / 3600,
            mi: (sod / 60) % 60,
            s: sod % 60,
            dow,
        }
    }

    fn set_fields(&mut self, f: RtcFields) {
        let mo = f.mo.clamp(1, 12);
        let d = f.d.clamp(1, days_in_month(f.y, mo));
        let days = days_from_civil(f.y, mo, d);
        self.secs = days * 86_400 + (f.h.min(23) * 3600 + f.mi.min(59) * 60 + f.s.min(59)) as i64;
        self.dow_off = (f.dow.clamp(1, 7) as i64 - 1) - weekday_mon0(days);
    }

    pub fn set_epoch(&mut self, epoch: i64) {
        self.secs = epoch;
        self.sub_ns = 0;
        self.dow_off = 0;
        self.halted = false;
    }

    fn read_reg(&self, idx: u8) -> u8 {
        let f = self.fields();
        match idx {
            0 => to_bcd(f.s) | ((self.halted as u8) << 7),
            1 => to_bcd(f.mi),
            2 => {
                if self.h12 {
                    let pm = f.h >= 12;
                    let h12 = if f.h.is_multiple_of(12) { 12 } else { f.h % 12 };
                    0x80 | ((pm as u8) << 5) | to_bcd(h12)
                } else {
                    to_bcd(f.h)
                }
            }
            3 => to_bcd(f.d),
            4 => to_bcd(f.mo),
            5 => f.dow as u8,
            6 => to_bcd(f.y.rem_euclid(100) as u32),
            7 => (self.wp as u8) << 7,
            8 => self.trickle,
            _ => 0,
        }
    }

    fn write_reg(&mut self, idx: u8, v: u8) {
        if self.wp && idx != 7 {
            return;
        }
        let mut f = self.fields();
        match idx {
            0 => {
                self.halted = v & 0x80 != 0;
                f.s = from_bcd(v & 0x7F);
                self.sub_ns = 0;
            }
            1 => f.mi = from_bcd(v & 0x7F),
            2 => {
                if v & 0x80 != 0 {
                    self.h12 = true;
                    let hh = from_bcd(v & 0x1F).clamp(1, 12) % 12;
                    f.h = hh + if v & 0x20 != 0 { 12 } else { 0 };
                } else {
                    self.h12 = false;
                    f.h = from_bcd(v & 0x3F);
                }
            }
            3 => f.d = from_bcd(v & 0x3F),
            4 => f.mo = from_bcd(v & 0x1F),
            5 => f.dow = (v & 0x07) as u32,
            6 => f.y = 2000 + from_bcd(v) as i64,
            7 => {
                self.wp = v & 0x80 != 0;
                return;
            }
            8 => {
                self.trickle = v;
                return;
            }
            _ => return,
        }
        self.set_fields(f);
    }

    fn cmd_is_ram(&self) -> bool {
        self.cmd & 0x40 != 0
    }

    fn cmd_index(&self) -> u8 {
        (self.cmd >> 1) & 0x1F
    }

    fn commit_byte(&mut self, k: u16, v: u8) {
        let idx = self.cmd_index();
        let burst = idx == 31;
        if self.cmd_is_ram() {
            let a = if burst {
                k as usize
            } else if k == 0 {
                idx as usize
            } else {
                return;
            };
            if a < 31 && !self.wp {
                self.ram[a] = v;
            }
        } else if burst {
            if k < 8 {
                self.write_reg(k as u8, v);
            }
        } else if k == 0 {
            self.write_reg(idx, v);
        }
    }

    fn out_byte(&self, k: u16) -> Option<u8> {
        let idx = self.cmd_index();
        let burst = idx == 31;
        if self.cmd_is_ram() {
            let a = if burst {
                k as usize
            } else if k == 0 {
                idx as usize
            } else {
                return None;
            };
            self.ram.get(a).copied()
        } else if burst {
            (k < 8).then(|| self.snap[k as usize])
        } else if k == 0 {
            Some(self.snap[idx.min(8) as usize])
        } else {
            None
        }
    }

    fn step(&mut self, now: u64, levels: u8) {
        self.advance(now);
        let changed = levels ^ self.prev;
        if changed == 0 {
            return;
        }
        self.prev = levels;
        let ce = levels & 1 != 0;
        let sclk = levels & 2 != 0;
        let io = levels & 4 != 0;
        if changed & 1 != 0 && ce {
            // CE 上升：开始新事务
            self.active = true;
            self.bitn = 0;
            self.cmd = 0;
            self.shift = 0;
            self.out_count = 0;
            self.io_low = false;
        }
        if self.active && changed & 2 != 0 {
            let reading = self.cmd & 0x01 != 0;
            if sclk {
                // 上升沿：主机写入位（LSB 先行）
                if self.bitn < 8 {
                    if io {
                        self.cmd |= 1 << self.bitn;
                    }
                    self.bitn += 1;
                    if self.bitn == 8 {
                        if self.cmd & 0x80 == 0 {
                            self.active = false;
                        } else if self.cmd & 0x01 != 0 && !self.cmd_is_ram() {
                            // 读时钟寄存器：锁存一份副本，保证突发读一致
                            for i in 0..9u8 {
                                self.snap[i as usize] = self.read_reg(i);
                            }
                        }
                    }
                } else if !reading {
                    let pos = self.bitn - 8;
                    if io {
                        self.shift |= 1 << (pos % 8);
                    }
                    self.bitn += 1;
                    if pos % 8 == 7 {
                        let v = self.shift;
                        self.shift = 0;
                        self.commit_byte(pos / 8, v);
                    }
                }
            } else if reading && self.bitn >= 8 {
                // 下降沿：器件输出数据位（LSB 先行）
                let k = self.out_count / 8;
                let b = self.out_count % 8;
                self.io_low = match self.out_byte(k) {
                    Some(v) => (v >> b) & 1 == 0,
                    None => false,
                };
                self.out_count = self.out_count.saturating_add(1);
            }
        }
        if changed & 1 != 0 && !ce {
            self.active = false;
            self.io_low = false;
        }
    }

    fn pull_mask(&self) -> u8 {
        if self.active && self.io_low {
            0b100
        } else {
            0
        }
    }

    fn set_param(&mut self, key: &str, value: f64) {
        if key == "epoch" && value.is_finite() {
            self.set_epoch(value as i64);
        }
    }

    fn state_str(&self) -> String {
        let f = self.fields();
        let mut out = String::with_capacity(120);
        let _ = write!(
            out,
            "type=ds1302;time={:04}-{:02}-{:02} {:02}:{:02}:{:02};halt={};wp={};ram=",
            f.y, f.mo, f.d, f.h, f.mi, f.s, self.halted as u8, self.wp as u8
        );
        push_hex(&mut out, &self.ram);
        out
    }
}

// ───────────────────────── 统一封装 ─────────────────────────

pub enum BusDevice {
    /// 无法解析的行占位（保持行号与器件索引一致）
    Invalid,
    Ds18b20(Box<Ds18b20>),
    At24c02(Box<At24c02>),
    Ds1302(Box<Ds1302>),
}

impl BusDevice {
    /// 解析单行器件描述：`ds18b20 dq=P3.7` / `at24c02 scl=P2.1 sda=P2.0 addr=0` /
    /// `ds1302 rst=P3.5 sclk=P3.6 io=P3.4`
    pub fn parse_line(line: &str, index: usize) -> Self {
        let mut it = line.split_whitespace();
        let Some(kind) = it.next() else {
            return Self::Invalid;
        };
        let mut pins: [(&str, Option<PinRef>); 3] = [("", None); 3];
        let mut addr = 0u8;
        let mut n = 0usize;
        for tok in it {
            let Some((k, v)) = tok.split_once('=') else {
                continue;
            };
            if k.eq_ignore_ascii_case("addr") {
                addr = v.trim().parse::<u8>().unwrap_or(0) & 0x07;
            } else if n < 3 {
                pins[n] = (k, PinRef::parse(v));
                n += 1;
            }
        }
        let find = |name: &str| {
            pins.iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(name))
                .and_then(|(_, p)| *p)
        };
        if kind.eq_ignore_ascii_case("ds18b20") {
            match find("dq") {
                Some(dq) => Self::Ds18b20(Box::new(Ds18b20::new(dq, index))),
                None => Self::Invalid,
            }
        } else if kind.eq_ignore_ascii_case("at24c02") {
            match (find("scl"), find("sda")) {
                (Some(scl), Some(sda)) if scl != sda => {
                    Self::At24c02(Box::new(At24c02::new(scl, sda, addr)))
                }
                _ => Self::Invalid,
            }
        } else if kind.eq_ignore_ascii_case("ds1302") {
            match (find("rst"), find("sclk"), find("io")) {
                (Some(r), Some(c), Some(io)) if r != c && c != io && r != io => {
                    Self::Ds1302(Box::new(Ds1302::new(r, c, io)))
                }
                _ => Self::Invalid,
            }
        } else {
            Self::Invalid
        }
    }

    pub fn pins(&self) -> [Option<PinRef>; 3] {
        match self {
            Self::Invalid => [None; 3],
            Self::Ds18b20(d) => [Some(d.pin), None, None],
            Self::At24c02(d) => [Some(d.scl), Some(d.sda), None],
            Self::Ds1302(d) => [Some(d.rst), Some(d.sclk), Some(d.io)],
        }
    }

    fn reset_protocol(&mut self) {
        match self {
            Self::Invalid => {}
            Self::Ds18b20(d) => d.reset_protocol(),
            Self::At24c02(d) => d.reset_protocol(),
            Self::Ds1302(d) => d.reset_protocol(),
        }
    }

    fn step(&mut self, now: u64, levels: u8) {
        match self {
            Self::Invalid => {}
            Self::Ds18b20(d) => d.step(now, levels),
            Self::At24c02(d) => d.step(levels),
            Self::Ds1302(d) => d.step(now, levels),
        }
    }

    fn pull_mask(&self, now: u64) -> u8 {
        match self {
            Self::Invalid => 0,
            Self::Ds18b20(d) => d.pull_mask(now),
            Self::At24c02(d) => (d.sda_low as u8) << 1,
            Self::Ds1302(d) => d.pull_mask(),
        }
    }

    fn next_deadline(&self, now: u64) -> u64 {
        match self {
            Self::Ds18b20(d) => d.next_deadline(now),
            _ => u64::MAX,
        }
    }

    fn set_param(&mut self, key: &str, value: f64) {
        match self {
            Self::Invalid => {}
            Self::Ds18b20(d) => d.set_param(key, value),
            Self::At24c02(d) => d.set_param(key, value),
            Self::Ds1302(d) => d.set_param(key, value),
        }
    }

    fn state(&mut self, now: u64) -> String {
        match self {
            Self::Invalid => String::new(),
            Self::Ds18b20(d) => {
                d.finish_conversion(now);
                d.state(now)
            }
            Self::At24c02(d) => d.state_str(),
            Self::Ds1302(d) => {
                d.advance(now);
                d.state_str()
            }
        }
    }
}

/// 一组挂载在 MCU 端口上的总线器件与其共享时间基准
pub struct BusSystem {
    pub devices: Vec<BusDevice>,
    /// 器件时间（纳秒），跨 MCU 复位单调递增
    pub now_ns: u64,
    /// 上次同步时 MCU 的 total_cycles
    last_cycle: u64,
    /// 周期→纳秒换算余数（分子，单位 1/clock_hz ns）
    ns_frac: u64,
    /// 被器件占用的端口位掩码（bit p = 端口 p 至少有一根线挂了器件）
    pub port_mask: u8,
}

impl BusSystem {
    /// 解析多行器件描述，空串返回 None
    pub fn from_spec(spec: &str) -> Option<Self> {
        let mut devices = Vec::new();
        for line in spec.lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            devices.push(BusDevice::parse_line(line, devices.len()));
        }
        if devices.is_empty() {
            return None;
        }
        let mut port_mask = 0u8;
        for d in &devices {
            for p in d.pins().into_iter().flatten() {
                port_mask |= 1 << p.port;
            }
        }
        Some(Self {
            devices,
            now_ns: 0,
            last_cycle: 0,
            ns_frac: 0,
            port_mask,
        })
    }

    /// 将器件时间推进到 MCU 当前周期（total_cycles 回退视为 MCU 复位后的新起点）
    pub fn advance_to(&mut self, cycle: u64, cpm: u8, clock_hz: u32) {
        let hz = clock_hz.max(1) as u128;
        let delta = cycle.saturating_sub(self.last_cycle);
        self.last_cycle = cycle;
        if delta == 0 {
            return;
        }
        let num = delta as u128 * cpm as u128 * SEC as u128 + self.ns_frac as u128;
        self.now_ns = self.now_ns.saturating_add((num / hz) as u64);
        self.ns_frac = (num % hz) as u64;
    }

    /// 仅将 last_cycle 对齐到 MCU 当前周期（不推进 now_ns）
    pub fn align_cycle(&mut self, cycle: u64) {
        self.last_cycle = cycle;
    }

    /// MCU 复位 / 换核：协议状态机复位，器件存储与时间保留
    pub fn on_mcu_reset(&mut self) {
        self.last_cycle = 0;
        for d in &mut self.devices {
            d.reset_protocol();
        }
    }

    /// 以主机驱动电平推进所有器件，返回每个端口的器件拉低结果（1 = 未拉低）
    pub fn evaluate(&mut self, master: &[u8; 4]) -> [u8; 4] {
        let now = self.now_ns;
        let mut bus_in = [0xFFu8; 4];
        for d in &mut self.devices {
            let pins = d.pins();
            let mut levels = 0u8;
            for (i, p) in pins.iter().enumerate() {
                if let Some(p) = p {
                    if master[p.port as usize] & p.mask() != 0 {
                        levels |= 1 << i;
                    }
                }
            }
            d.step(now, levels);
            let pull = d.pull_mask(now);
            for (i, p) in pins.iter().enumerate() {
                if let Some(p) = p {
                    if pull & (1 << i) != 0 {
                        bus_in[p.port as usize] &= !p.mask();
                    }
                }
            }
        }
        bus_in
    }

    /// 最近一次器件自发电平变化对应的 MCU 绝对周期（无则 u64::MAX）
    pub fn deadline_cycle(&self, cycle: u64, cpm: u8, clock_hz: u32) -> u64 {
        let now = self.now_ns;
        let mut d = u64::MAX;
        for dev in &self.devices {
            d = d.min(dev.next_deadline(now));
        }
        if d == u64::MAX {
            return u64::MAX;
        }
        let rem_ns = (d - now) as u128;
        // ceil(rem_ns * hz / (cpm * 1e9))
        let den = cpm.max(1) as u128 * SEC as u128;
        let cycles = (rem_ns * clock_hz.max(1) as u128).div_ceil(den).max(1);
        cycle.saturating_add(cycles.min(u64::MAX as u128) as u64)
    }

    pub fn set_param(&mut self, index: usize, key: &str, value: f64) {
        if let Some(d) = self.devices.get_mut(index) {
            d.set_param(key, value);
        }
    }

    pub fn state(&mut self, index: usize) -> String {
        let now = self.now_ns;
        match self.devices.get_mut(index) {
            Some(d) => d.state(now),
            None => String::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc8_known_vector() {
        // Maxim AN27 示例 ROM：02 1C B8 01 00 00 00 -> CRC A2
        assert_eq!(
            crc8_maxim(&[0x02, 0x1C, 0xB8, 0x01, 0x00, 0x00, 0x00]),
            0xA2
        );
    }

    #[test]
    fn civil_roundtrip_and_weekday() {
        let d = days_from_civil(2026, 12, 18);
        assert_eq!(civil_from_days(d), (2026, 12, 18));
        assert_eq!(weekday_mon0(d), 4); // 周五
        assert_eq!(days_from_civil(2026, 1, 1) * 86_400, DS1302_DEFAULT_EPOCH);
    }

    #[test]
    fn parse_spec_lines() {
        let bus = BusSystem::from_spec(
            "ds18b20 dq=P3.7\nat24c02 scl=P2.1 sda=P2.0 addr=0\nbogus\nds1302 rst=P3.5 sclk=P3.6 io=P3.4\n",
        )
        .unwrap();
        assert_eq!(bus.devices.len(), 4);
        assert!(matches!(bus.devices[0], BusDevice::Ds18b20(_)));
        assert!(matches!(bus.devices[1], BusDevice::At24c02(_)));
        assert!(matches!(bus.devices[2], BusDevice::Invalid));
        assert!(matches!(bus.devices[3], BusDevice::Ds1302(_)));
        assert_eq!(bus.port_mask, 0b1100);
        assert!(BusSystem::from_spec("  \n").is_none());
    }

    #[test]
    fn ds18b20_temp_encoding() {
        let mut d = Ds18b20::new(PinRef { port: 3, bit: 7 }, 0);
        d.temp_mc = 25_062;
        assert_eq!(d.raw_temp(), 401);
        d.temp_mc = -10_125;
        assert_eq!(d.raw_temp(), 0xFF5E);
        d.scratch[4] = 0x1F; // 9 位
        d.temp_mc = 25_062;
        assert_eq!(d.raw_temp(), 400);
        assert_eq!(d.conv_time_ns(), 93_750_000);
    }
}
