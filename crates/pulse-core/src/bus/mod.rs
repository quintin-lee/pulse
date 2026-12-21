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

mod at24c02;
mod ds1302;
mod ds18b20;

pub use at24c02::At24c02;
pub use ds1302::Ds1302;
pub use ds18b20::Ds18b20;

pub(super) const US: u64 = 1_000;
pub(super) const MS: u64 = 1_000_000;
pub(super) const SEC: u64 = 1_000_000_000;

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
pub(super) fn to_bcd(v: u32) -> u8 {
    (((v / 10) % 10) << 4 | (v % 10)) as u8
}

#[inline(always)]
pub(super) fn from_bcd(v: u8) -> u32 {
    ((v >> 4) as u32) * 10 + (v & 0x0F) as u32
}

/// Howard Hinnant 公历算法：(y, m, d) -> 自 1970-01-01 起天数
pub(super) fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m as i64 + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// 天数 -> (y, m, d)
pub(super) fn civil_from_days(z: i64) -> (i64, u32, u32) {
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

pub(super) fn days_in_month(y: i64, m: u32) -> u32 {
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
pub(super) fn weekday_mon0(days: i64) -> i64 {
    (days + 3).rem_euclid(7)
}

pub(super) fn push_hex(out: &mut String, data: &[u8]) {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    for &b in data {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0F) as usize] as char);
    }
}

// ───────────────────────── DS18B20 ─────────────────────────

/// 1-Wire 时序阈值（宽松容差，兼容 12T@11.0592MHz 的 SDCC 延时循环）
pub(super) const OW_RESET_MIN: u64 = 380 * US; // 规格 ≥480µs，放宽
pub(super) const OW_WRITE1_MAX: u64 = 30 * US; // 低电平短于采样点（典型 30µs）视为写 1
pub(super) const OW_PRESENCE_WAIT: u64 = 30 * US; // 15..60µs
pub(super) const OW_PRESENCE_LEN: u64 = 120 * US; // 60..240µs
pub(super) const OW_READ0_HOLD: u64 = 45 * US; // 读 0 时器件保持拉低的时长（自下降沿起）

/// 开放总线外设 Trait：供内置外设、声明式引脚插件及原生 C-ABI 动态库插件实现。
pub trait BusPeripheral: Send {
    fn kind(&self) -> &str;
    fn pins(&self) -> [Option<PinRef>; 3];
    fn reset_protocol(&mut self);
    fn step(&mut self, now_ns: u64, levels: u8);
    fn pull_mask(&self, now_ns: u64) -> u8;
    fn next_deadline(&self, _now_ns: u64) -> u64 {
        u64::MAX
    }
    fn set_param(&mut self, _key: &str, _value: f64) {}
    fn state(&mut self, _now_ns: u64) -> String {
        String::new()
    }
}

pub enum BusDevice {
    /// 无法解析的行占位（保持行号与器件索引一致）
    Invalid,
    Ds18b20(Box<Ds18b20>),
    At24c02(Box<At24c02>),
    Ds1302(Box<Ds1302>),
    /// 运行时动态挂载的自定义外设（声明式或原生 C-ABI 插件）
    Custom(Box<dyn BusPeripheral>),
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
        } else if kind.eq_ignore_ascii_case("pin-plugin") {
            match crate::plugin::DeclarativePinDevice::from_spec_line(line) {
                Ok(dev) => Self::Custom(Box::new(dev)),
                Err(_) => Self::Invalid,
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
            Self::Custom(d) => d.pins(),
        }
    }

    fn reset_protocol(&mut self) {
        match self {
            Self::Invalid => {}
            Self::Ds18b20(d) => d.reset_protocol(),
            Self::At24c02(d) => d.reset_protocol(),
            Self::Ds1302(d) => d.reset_protocol(),
            Self::Custom(d) => d.reset_protocol(),
        }
    }

    fn step(&mut self, now: u64, levels: u8) {
        match self {
            Self::Invalid => {}
            Self::Ds18b20(d) => d.step(now, levels),
            Self::At24c02(d) => d.step(levels),
            Self::Ds1302(d) => d.step(now, levels),
            Self::Custom(d) => d.step(now, levels),
        }
    }

    fn pull_mask(&self, now: u64) -> u8 {
        match self {
            Self::Invalid => 0,
            Self::Ds18b20(d) => d.pull_mask(now),
            Self::At24c02(d) => (d.sda_low as u8) << 1,
            Self::Ds1302(d) => d.pull_mask(),
            Self::Custom(d) => d.pull_mask(now),
        }
    }

    fn next_deadline(&self, now: u64) -> u64 {
        match self {
            Self::Ds18b20(d) => d.next_deadline(now),
            Self::Custom(d) => d.next_deadline(now),
            _ => u64::MAX,
        }
    }

    fn set_param(&mut self, key: &str, value: f64) {
        match self {
            Self::Invalid => {}
            Self::Ds18b20(d) => d.set_param(key, value),
            Self::At24c02(d) => d.set_param(key, value),
            Self::Ds1302(d) => d.set_param(key, value),
            Self::Custom(d) => d.set_param(key, value),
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
            Self::Custom(d) => d.state(now),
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
    /// 创建空总线系统（用于动态挂载插件外设）
    pub fn new_empty() -> Self {
        Self {
            devices: Vec::new(),
            now_ns: 0,
            last_cycle: 0,
            ns_frac: 0,
            port_mask: 0,
        }
    }

    /// 根据当前全部器件引脚重新计算占用端口掩码
    pub fn recompute_port_mask(&mut self) {
        let mut port_mask = 0u8;
        for d in &self.devices {
            for p in d.pins().into_iter().flatten() {
                port_mask |= 1 << p.port;
            }
        }
        self.port_mask = port_mask;
    }

    /// 动态追加总线器件并更新 `port_mask`，返回器件索引
    pub fn push_device(&mut self, dev: BusDevice) -> usize {
        for p in dev.pins().into_iter().flatten() {
            self.port_mask |= 1 << p.port;
        }
        let idx = self.devices.len();
        self.devices.push(dev);
        idx
    }

    /// 列出所有已挂载的自定义插件外设摘要 `(index, kind)`
    pub fn custom_plugin_summaries(&self) -> Vec<(usize, String)> {
        self.devices
            .iter()
            .enumerate()
            .filter_map(|(i, d)| match d {
                BusDevice::Custom(p) => Some((i, p.kind().to_string())),
                _ => None,
            })
            .collect()
    }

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
    use super::ds1302::DS1302_DEFAULT_EPOCH;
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
