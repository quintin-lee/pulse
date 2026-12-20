use core::fmt::Write as _;

use super::{
    civil_from_days, days_from_civil, days_in_month, from_bcd, push_hex, to_bcd, weekday_mon0,
    PinRef, SEC,
};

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

pub(super) const DS1302_DEFAULT_EPOCH: i64 = 1_767_225_600; // 2026-01-01 00:00:00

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

    pub(super) fn reset_protocol(&mut self) {
        self.prev = 0b111;
        self.active = false;
        self.io_low = false;
        self.bitn = 0;
    }

    pub(super) fn advance(&mut self, now: u64) {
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

    pub(super) fn step(&mut self, now: u64, levels: u8) {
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

    pub(super) fn pull_mask(&self) -> u8 {
        if self.active && self.io_low {
            0b100
        } else {
            0
        }
    }

    pub(super) fn set_param(&mut self, key: &str, value: f64) {
        if key == "epoch" && value.is_finite() {
            self.set_epoch(value as i64);
        }
    }

    pub(super) fn state_str(&self) -> String {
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
