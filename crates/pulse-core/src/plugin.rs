//! 插件式外设系统：零外部依赖、WASM 友好。
//!
//! 包含三部分：
//! 1. 通用元数据结构 [`PluginSlotSummary`]（供 CLI / WASM / Tauri 统一查询）；
//! 2. 全端声明式运行时外设（[`DeclarativeI2cSlave`]、[`DeclarativePinDevice`]），
//!    无需重编核心或加载原生动态库，即可在 Web WASM / 桌面 / CLI 上通过 JSON 或 spec 行动态挂载；
//! 3. 稳定 C-ABI v1 定义（[`abi`]），供原生端（`pulse-sim` 在非 `wasm32` 目标上）
//!    通过 `dlopen` / `LoadLibraryW` 运行时加载 `.so` / `.dylib` / `.dll` 外设插件。

use std::collections::BTreeMap;

use crate::bus::{BusPeripheral, PinRef};
use crate::i2c_bus::I2cSlave;

/// 已加载插件的统一摘要（供 JSON 列表与 UI 展示）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PluginSlotSummary {
    pub id: String,
    /// `"bus"` | `"i2c"`
    pub kind: String,
    /// `"declarative"` | `"native"` | `"custom"`
    pub transport: String,
    pub detail: String,
}

impl PluginSlotSummary {
    pub fn to_json(&self) -> String {
        format!(
            "{{\"id\":\"{}\",\"kind\":\"{}\",\"transport\":\"{}\",\"detail\":\"{}\"}}",
            escape_json(&self.id),
            escape_json(&self.kind),
            escape_json(&self.transport),
            escape_json(&self.detail)
        )
    }
}

pub fn plugin_summaries_to_json(list: &[PluginSlotSummary]) -> String {
    let mut out = String::from("[");
    for (i, item) in list.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str(&item.to_json());
    }
    out.push(']');
    out
}

pub fn escape_json(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out
}

// ───────────────────────── 零依赖紧凑 JSON 解析器 ─────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub enum JsonValue {
    Null,
    Bool(bool),
    Number(f64),
    String(String),
    Array(Vec<JsonValue>),
    Object(BTreeMap<String, JsonValue>),
}

impl JsonValue {
    pub fn as_object(&self) -> Option<&BTreeMap<String, JsonValue>> {
        match self {
            JsonValue::Object(m) => Some(m),
            _ => None,
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            JsonValue::String(s) => Some(s.as_str()),
            _ => None,
        }
    }

    pub fn as_array(&self) -> Option<&[JsonValue]> {
        match self {
            JsonValue::Array(a) => Some(a.as_slice()),
            _ => None,
        }
    }

    pub fn as_f64(&self) -> Option<f64> {
        match self {
            JsonValue::Number(n) => Some(*n),
            _ => None,
        }
    }

    pub fn as_bool(&self) -> Option<bool> {
        match self {
            JsonValue::Bool(b) => Some(*b),
            _ => None,
        }
    }

    pub fn as_u64_flexible(&self) -> Option<u64> {
        match self {
            JsonValue::Number(n) if *n >= 0.0 && n.is_finite() => Some(n.round() as u64),
            JsonValue::String(s) => parse_u64_flexible(s),
            _ => None,
        }
    }

    pub fn to_raw_json(&self) -> String {
        match self {
            JsonValue::Null => "null".to_string(),
            JsonValue::Bool(b) => b.to_string(),
            JsonValue::Number(n) => {
                if n.is_finite() && n.fract() == 0.0 && n.abs() < 9_007_199_254_740_992.0 {
                    format!("{}", *n as i64)
                } else {
                    n.to_string()
                }
            }
            JsonValue::String(s) => format!("\"{}\"", escape_json(s)),
            JsonValue::Array(items) => {
                let parts: Vec<String> = items.iter().map(JsonValue::to_raw_json).collect();
                format!("[{}]", parts.join(","))
            }
            JsonValue::Object(map) => {
                let parts: Vec<String> = map
                    .iter()
                    .map(|(k, v)| format!("\"{}\":{}", escape_json(k), v.to_raw_json()))
                    .collect();
                format!("{{{}}}", parts.join(","))
            }
        }
    }
}

/// 嵌套深度上限：声明式插件清单是扁平配置，深嵌套只可能是恶意或损坏输入
const MAX_JSON_DEPTH: usize = 64;

pub struct JsonParser<'a> {
    bytes: &'a [u8],
    pos: usize,
    depth: usize,
}

impl<'a> JsonParser<'a> {
    pub fn new(input: &'a str) -> Self {
        Self {
            bytes: input.as_bytes(),
            pos: 0,
            depth: 0,
        }
    }

    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len()
            && matches!(self.bytes[self.pos], b' ' | b'\t' | b'\r' | b'\n')
        {
            self.pos += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    pub fn parse_root(mut self) -> Result<JsonValue, String> {
        self.skip_ws();
        let val = self.parse_value()?;
        self.skip_ws();
        if self.pos != self.bytes.len() {
            return Err(format!("JSON 末尾存在多余字符 (offset {})", self.pos));
        }
        Ok(val)
    }

    fn parse_value(&mut self) -> Result<JsonValue, String> {
        self.skip_ws();
        match self.peek() {
            Some(b'{') => self.parse_object(),
            Some(b'[') => self.parse_array(),
            Some(b'"') => self.parse_string().map(JsonValue::String),
            Some(b't') => self.expect_literal(b"true", JsonValue::Bool(true)),
            Some(b'f') => self.expect_literal(b"false", JsonValue::Bool(false)),
            Some(b'n') => self.expect_literal(b"null", JsonValue::Null),
            Some(b'-') | Some(b'0'..=b'9') => self.parse_number().map(JsonValue::Number),
            Some(c) => Err(format!(
                "非法 JSON 字符 '{}' (offset {})",
                c as char, self.pos
            )),
            None => Err("JSON 意外结束".into()),
        }
    }

    fn expect_literal(&mut self, lit: &[u8], val: JsonValue) -> Result<JsonValue, String> {
        if self.bytes[self.pos..].starts_with(lit) {
            self.pos += lit.len();
            Ok(val)
        } else {
            Err(format!("JSON 字面量错误 (offset {})", self.pos))
        }
    }

    fn parse_string(&mut self) -> Result<String, String> {
        if self.peek() != Some(b'"') {
            return Err(format!("预期 '\"' (offset {})", self.pos));
        }
        self.pos += 1;
        let start = self.pos;
        let mut out = String::new();
        let mut escaped = false;
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            if b == b'"' {
                if !escaped {
                    let s = std::str::from_utf8(&self.bytes[start..self.pos])
                        .map_err(|_| "JSON 字符串非合法 UTF-8".to_string())?;
                    self.pos += 1;
                    return Ok(s.to_string());
                }
                self.pos += 1;
                return Ok(out);
            }
            if b == b'\\' {
                if !escaped {
                    let prefix = std::str::from_utf8(&self.bytes[start..self.pos])
                        .map_err(|_| "JSON 字符串非合法 UTF-8".to_string())?;
                    out.push_str(prefix);
                    escaped = true;
                }
                self.pos += 1;
                let esc = *self
                    .bytes
                    .get(self.pos)
                    .ok_or_else(|| "JSON 转义序列未结束".to_string())?;
                self.pos += 1;
                match esc {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'/' => out.push('/'),
                    b'b' => out.push('\u{0008}'),
                    b'f' => out.push('\u{000C}'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    b'u' => {
                        if self.pos + 4 > self.bytes.len() {
                            return Err("JSON \\u 转义长度不足".into());
                        }
                        let hex = std::str::from_utf8(&self.bytes[self.pos..self.pos + 4])
                            .map_err(|_| "JSON \\u 转义非 ASCII".to_string())?;
                        let code =
                            u16::from_str_radix(hex, 16).map_err(|_| format!("非法 \\u{hex}"))?;
                        self.pos += 4;
                        match code {
                            // UTF-16 代理对：高代理项必须与紧跟的 \uDC00..\uDFFF 配对后
                            // 合成一个码点，孤立代理项是损坏输入，报错而非静默丢字符
                            0xD800..=0xDBFF => {
                                if !matches!(
                                    self.bytes.get(self.pos..self.pos + 2),
                                    Some([b'\\', b'u'])
                                ) {
                                    return Err(format!(
                                        "JSON \\u{code:04X} 高代理项后缺少配对的低代理项"
                                    ));
                                }
                                self.pos += 2;
                                if self.pos + 4 > self.bytes.len() {
                                    return Err("JSON \\u 转义长度不足".into());
                                }
                                let lo_hex =
                                    std::str::from_utf8(&self.bytes[self.pos..self.pos + 4])
                                        .map_err(|_| "JSON \\u 转义非 ASCII".to_string())?;
                                let lo = u16::from_str_radix(lo_hex, 16)
                                    .map_err(|_| format!("非法 \\u{lo_hex}"))?;
                                self.pos += 4;
                                if !(0xDC00..=0xDFFF).contains(&lo) {
                                    return Err(format!(
                                        "JSON \\u{code:04X} 的配对项 \\u{lo:04X} 不是低代理项"
                                    ));
                                }
                                let cp = 0x1_0000
                                    + (((code as u32 - 0xD800) << 10) | (lo as u32 - 0xDC00));
                                out.push(char::from_u32(cp).ok_or_else(|| {
                                    format!("JSON 代理对合成非法码点 U+{cp:04X}")
                                })?);
                            }
                            0xDC00..=0xDFFF => {
                                return Err(format!("JSON \\u{code:04X} 是孤立的低代理项"));
                            }
                            _ => out.push(
                                char::from_u32(code as u32)
                                    .ok_or_else(|| format!("JSON \\u{code:04X} 不是合法标量值"))?,
                            ),
                        }
                    }
                    other => return Err(format!("不支持的 JSON 转义 \\{}", other as char)),
                }
                continue;
            }
            if escaped {
                let s = std::str::from_utf8(&self.bytes[self.pos..])
                    .map_err(|_| "JSON 字符串非合法 UTF-8".to_string())?;
                let ch = s
                    .chars()
                    .next()
                    .ok_or_else(|| "JSON 字符串意外结束".to_string())?;
                out.push(ch);
                self.pos += ch.len_utf8();
            } else {
                self.pos += 1;
            }
        }
        Err("JSON 字符串缺少闭合引号".into())
    }

    fn parse_number(&mut self) -> Result<f64, String> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        while let Some(b'0'..=b'9') = self.peek() {
            self.pos += 1;
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            while let Some(b'0'..=b'9') = self.peek() {
                self.pos += 1;
            }
        }
        if matches!(self.peek(), Some(b'e') | Some(b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+') | Some(b'-')) {
                self.pos += 1;
            }
            while let Some(b'0'..=b'9') = self.peek() {
                self.pos += 1;
            }
        }
        let s = std::str::from_utf8(&self.bytes[start..self.pos])
            .map_err(|_| "JSON 数字编码错误".to_string())?;
        s.parse::<f64>().map_err(|_| format!("非法 JSON 数字: {s}"))
    }

    fn parse_array(&mut self) -> Result<JsonValue, String> {
        self.pos += 1; // '['
        self.depth += 1;
        if self.depth > MAX_JSON_DEPTH {
            return Err(format!("JSON 嵌套深度超过 {MAX_JSON_DEPTH}"));
        }
        let result = self.parse_array_body();
        self.depth -= 1;
        result
    }

    fn parse_array_body(&mut self) -> Result<JsonValue, String> {
        let mut items = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(JsonValue::Array(items));
        }
        loop {
            items.push(self.parse_value()?);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => {
                    self.pos += 1;
                    return Ok(JsonValue::Array(items));
                }
                _ => return Err(format!("JSON 数组缺少 ',' 或 ']' (offset {})", self.pos)),
            }
        }
    }

    fn parse_object(&mut self) -> Result<JsonValue, String> {
        self.pos += 1; // '{'
        self.depth += 1;
        if self.depth > MAX_JSON_DEPTH {
            return Err(format!("JSON 嵌套深度超过 {MAX_JSON_DEPTH}"));
        }
        let result = self.parse_object_body();
        self.depth -= 1;
        result
    }

    fn parse_object_body(&mut self) -> Result<JsonValue, String> {
        let mut map = BTreeMap::new();
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(JsonValue::Object(map));
        }
        loop {
            self.skip_ws();
            let key = self.parse_string()?;
            self.skip_ws();
            if self.peek() != Some(b':') {
                return Err(format!("JSON 对象缺少 ':' (offset {})", self.pos));
            }
            self.pos += 1;
            let val = self.parse_value()?;
            map.insert(key, val);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(JsonValue::Object(map));
                }
                _ => return Err(format!("JSON 对象缺少 ',' 或 '}}' (offset {})", self.pos)),
            }
        }
    }
}

/// 拆分 `PATH[:SPEC]` 形式的插件参数，返回 `(path, spec)`。
///
/// 适配层（CLI / MCP）此前各自实现一份，各自要处理 Windows 盘符冒号（`C:\foo.dll`）。
pub fn split_plugin_spec(raw: &str) -> (&str, &str) {
    let search_from = if raw.len() >= 2 && raw.as_bytes()[1] == b':' {
        2
    } else {
        0
    };
    match raw[search_from..].find(':') {
        Some(rel) => {
            let idx = search_from + rel;
            (&raw[..idx], &raw[idx + 1..])
        }
        None => (raw, ""),
    }
}

pub fn parse_u64_flexible(s: &str) -> Option<u64> {
    let t = s.trim();
    if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        u64::from_str_radix(hex, 16).ok()
    } else if let Some(bin) = t.strip_prefix("0b").or_else(|| t.strip_prefix("0B")) {
        u64::from_str_radix(bin, 2).ok()
    } else {
        t.parse::<u64>().ok()
    }
}

fn parse_hex_byte(s: &str) -> Option<u8> {
    let t = s.trim();
    let hex = t
        .strip_prefix("0x")
        .or_else(|| t.strip_prefix("0X"))
        .unwrap_or(t);
    u8::from_str_radix(hex, 16).ok()
}

// ───────────────────────── 声明式 I2C 从机外设 ─────────────────────────

/// 声明式运行时 I2C 从机外设（支持 `regmap` 寄存器表模式与 `raw` 单字节/流模式）
#[derive(Debug, Clone)]
pub struct DeclarativeI2cSlave {
    pub name: String,
    pub addr7: u8,
    pub raw_mode: bool,
    pub regs: [u8; 256],
    initial_regs: [u8; 256],
    pub ro_mask: [bool; 256],
    pub pointer: u8,
    write_idx: u8,
}

impl DeclarativeI2cSlave {
    pub fn new(name: impl Into<String>, addr7: u8, raw_mode: bool, default_val: u8) -> Self {
        let regs = [default_val; 256];
        Self {
            name: name.into(),
            addr7: addr7 & 0x7F,
            raw_mode,
            regs,
            initial_regs: regs,
            ro_mask: [false; 256],
            pointer: 0,
            write_idx: 0,
        }
    }

    pub fn set_initial_reg(&mut self, offset: u8, value: u8) {
        self.regs[offset as usize] = value;
        self.initial_regs[offset as usize] = value;
    }

    pub fn set_read_only(&mut self, offset: u8, ro: bool) {
        self.ro_mask[offset as usize] = ro;
    }

    /// 解析 spec 行：
    /// `i2c-plugin name=bme280 addr=0x76 [mode=regmap|raw] [regs=D0:60,F7:80] [ro=D0,D1] [default=00]`
    pub fn from_spec_line(line: &str) -> Result<Self, String> {
        let mut it = line.split_whitespace();
        let kind = it
            .next()
            .ok_or_else(|| "i2c-plugin 规格行为空".to_string())?;
        if !kind.eq_ignore_ascii_case("i2c-plugin") {
            return Err(format!("预期 i2c-plugin 开头，实际为 {kind}"));
        }
        let mut name: Option<String> = None;
        let mut addr: Option<u8> = None;
        let mut raw_mode = false;
        let mut default_val = 0u8;
        let mut regs_spec: Vec<(u8, u8)> = Vec::new();
        let mut ro_spec: Vec<u8> = Vec::new();

        for tok in it {
            let Some((k, v)) = tok.split_once('=') else {
                continue;
            };
            if k.eq_ignore_ascii_case("name") {
                name = Some(v.trim().to_string());
            } else if k.eq_ignore_ascii_case("addr") {
                let a = parse_u64_flexible(v).ok_or_else(|| format!("无效 I2C 地址: {v}"))?;
                if a > 0x7F {
                    return Err(format!("I2C 7-bit 地址超出范围 (0x00..0x7F): {v}"));
                }
                addr = Some(a as u8);
            } else if k.eq_ignore_ascii_case("mode") {
                raw_mode = v.trim().eq_ignore_ascii_case("raw");
            } else if k.eq_ignore_ascii_case("default") {
                default_val = parse_hex_byte(v).ok_or_else(|| format!("无效 default 字节: {v}"))?;
            } else if k.eq_ignore_ascii_case("regs") {
                for pair in v.split(',') {
                    let pair = pair.trim();
                    if pair.is_empty() {
                        continue;
                    }
                    let (rk, rv) = pair
                        .split_once(':')
                        .ok_or_else(|| format!("无效寄存器赋值 {pair}（应为 HEX:HEX）"))?;
                    let off = parse_hex_byte(rk).ok_or_else(|| format!("无效寄存器偏移: {rk}"))?;
                    let val = parse_hex_byte(rv).ok_or_else(|| format!("无效寄存器初值: {rv}"))?;
                    regs_spec.push((off, val));
                }
            } else if k.eq_ignore_ascii_case("ro") {
                for r in v.split(',') {
                    let r = r.trim();
                    if r.is_empty() {
                        continue;
                    }
                    let off =
                        parse_hex_byte(r).ok_or_else(|| format!("无效只读寄存器偏移: {r}"))?;
                    ro_spec.push(off);
                }
            }
        }

        let name = name.unwrap_or_else(|| "i2c-plugin".into());
        let addr = addr.ok_or_else(|| "i2c-plugin 缺少 addr=<0xNN> 参数".to_string())?;
        let mut dev = Self::new(name, addr, raw_mode, default_val);
        for (off, val) in regs_spec {
            dev.set_initial_reg(off, val);
        }
        for off in ro_spec {
            dev.set_read_only(off, true);
        }
        Ok(dev)
    }

    fn from_json_obj(obj: &BTreeMap<String, JsonValue>) -> Result<Self, String> {
        let name = obj
            .get("name")
            .and_then(JsonValue::as_str)
            .ok_or_else(|| "声明式 I2C 插件缺少字符串字段 name".to_string())?;
        let addr_raw = obj
            .get("addr")
            .and_then(JsonValue::as_u64_flexible)
            .ok_or_else(|| "声明式 I2C 插件缺少有效字段 addr (0..0x7F)".to_string())?;
        if addr_raw > 0x7F {
            return Err(format!("I2C 7-bit 地址超出范围 (0..0x7F): {addr_raw}"));
        }
        let raw_mode = obj
            .get("mode")
            .and_then(JsonValue::as_str)
            .map(|m| m.eq_ignore_ascii_case("raw"))
            .unwrap_or(false);
        let default_val = obj
            .get("defaultValue")
            .and_then(JsonValue::as_u64_flexible)
            .map(|v| (v & 0xFF) as u8)
            .unwrap_or(0);

        let mut dev = Self::new(name, addr_raw as u8, raw_mode, default_val);
        if let Some(regs) = obj.get("regs").and_then(JsonValue::as_object) {
            for (k, v) in regs {
                let off = parse_u64_flexible(k)
                    .ok_or_else(|| format!("regs 键不是合法寄存器偏移: {k}"))?;
                if off > 0xFF {
                    return Err(format!("regs 偏移超出 0x00..0xFF: {k}"));
                }
                let val = v
                    .as_u64_flexible()
                    .ok_or_else(|| format!("regs[{k}] 不是合法字节值"))?;
                dev.set_initial_reg(off as u8, (val & 0xFF) as u8);
            }
        }
        if let Some(ro_list) = obj.get("ro").and_then(JsonValue::as_array) {
            for item in ro_list {
                let off = item
                    .as_u64_flexible()
                    .ok_or_else(|| "ro 数组元素必须是寄存器偏移".to_string())?;
                if off <= 0xFF {
                    dev.set_read_only(off as u8, true);
                }
            }
        }
        Ok(dev)
    }

    pub fn from_json(json: &str) -> Result<Self, String> {
        let root = JsonParser::new(json).parse_root()?;
        let obj = root
            .as_object()
            .ok_or_else(|| "声明式插件 JSON 顶层必须是对象".to_string())?;
        Self::from_json_obj(obj)
    }

    fn apply_scoped_param(&mut self, key: &str, value: f64) -> bool {
        if let Some(hex) = key.strip_prefix("reg:") {
            if let Some(off) = parse_hex_byte(hex) {
                self.regs[off as usize] = (value.round() as i64 & 0xFF) as u8;
                return true;
            }
            return false;
        }
        if let Some(hex) = key.strip_prefix("reg16:") {
            if let Some(off) = parse_hex_byte(hex) {
                let raw = (value.round() as i64 & 0xFFFF) as u16;
                self.regs[off as usize] = (raw >> 8) as u8;
                self.regs[off.wrapping_add(1) as usize] = (raw & 0xFF) as u8;
                return true;
            }
            return false;
        }
        if key == "reset" && value > 0.0 {
            self.regs = self.initial_regs;
            self.pointer = 0;
            self.write_idx = 0;
            return true;
        }
        false
    }
}

impl I2cSlave for DeclarativeI2cSlave {
    fn name(&self) -> &str {
        &self.name
    }

    fn addr7(&self) -> u8 {
        self.addr7
    }

    fn reset_protocol(&mut self) {
        self.pointer = 0;
        self.write_idx = 0;
    }

    fn begin_write(&mut self) {
        self.write_idx = 0;
    }

    fn write_byte(&mut self, byte: u8) {
        if self.raw_mode {
            let idx = self.write_idx as usize;
            if !self.ro_mask[idx] {
                self.regs[idx] = byte;
            }
            self.write_idx = self.write_idx.wrapping_add(1);
            return;
        }
        if self.write_idx == 0 {
            self.pointer = byte;
        } else {
            let idx = self.pointer as usize;
            if !self.ro_mask[idx] {
                self.regs[idx] = byte;
            }
            self.pointer = self.pointer.wrapping_add(1);
        }
        self.write_idx = self.write_idx.wrapping_add(1);
    }

    fn read_byte(&mut self) -> u8 {
        if self.raw_mode {
            return self.regs[0];
        }
        let val = self.regs[self.pointer as usize];
        self.pointer = self.pointer.wrapping_add(1);
        val
    }

    fn set_param(&mut self, key: &str, value: f64) -> bool {
        if let Some(rest) = key
            .strip_prefix(&self.name)
            .and_then(|s| s.strip_prefix('.'))
        {
            return self.apply_scoped_param(rest, value);
        }
        // 未带前缀的 reg:/reg16: 键仅在通用广播场景下直接生效
        self.apply_scoped_param(key, value)
    }

    fn state_summary(&self) -> String {
        format!(
            "ptr=0x{:02X};r0=0x{:02X};r1=0x{:02X}",
            self.pointer, self.regs[0], self.regs[1]
        )
    }
}

// ───────────────────────── 声明式引脚总线外设 ─────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PinRule {
    /// p0 为高时拉低 p1（反相器）
    Invert,
    /// p0 为低时拉低 p1（跟随器）
    Echo,
    /// p0 & p1 均为低时拉低 p2
    And,
    /// p0 & p1 均为高时拉低 p2
    Nand,
    /// 检测 p0 下降沿后拉低 p1 持续 `pulse_ns`
    LowPulse { pulse_ns: u64 },
    /// 由外部参数 `pull_mask` 直接控制拉低位掩码
    Manual,
}

impl PinRule {
    fn parse(raw: &str, pulse_us: u64) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "invert" | "not" => Ok(Self::Invert),
            "echo" | "follow" | "buffer" => Ok(Self::Echo),
            "and" => Ok(Self::And),
            "nand" => Ok(Self::Nand),
            "low_pulse" | "low-pulse" | "pulse" => Ok(Self::LowPulse {
                pulse_ns: pulse_us.max(1).saturating_mul(1_000),
            }),
            "manual" => Ok(Self::Manual),
            other => Err(format!("不支持的引脚插件规则: {other}")),
        }
    }

    fn as_str(&self) -> &'static str {
        match self {
            Self::Invert => "invert",
            Self::Echo => "echo",
            Self::And => "and",
            Self::Nand => "nand",
            Self::LowPulse { .. } => "low_pulse",
            Self::Manual => "manual",
        }
    }
}

/// 声明式 8051 引脚级开漏总线外设
#[derive(Debug, Clone)]
pub struct DeclarativePinDevice {
    pub name: String,
    pub pins: [Option<PinRef>; 3],
    pub rule: PinRule,
    last_levels: u8,
    manual_pull: u8,
    current_pull: u8,
    pulse_until_ns: Option<u64>,
}

impl DeclarativePinDevice {
    pub fn new(name: impl Into<String>, pins: [Option<PinRef>; 3], rule: PinRule) -> Self {
        Self {
            name: name.into(),
            pins,
            rule,
            last_levels: 0x07,
            manual_pull: 0,
            current_pull: 0,
            pulse_until_ns: None,
        }
    }

    /// 解析 spec 行：
    /// `pin-plugin name=inv p0=P3.2 p1=P3.3 [p2=P3.4] rule=invert [pulse_us=50]`
    pub fn from_spec_line(line: &str) -> Result<Self, String> {
        let mut it = line.split_whitespace();
        let kind = it
            .next()
            .ok_or_else(|| "pin-plugin 规格行为空".to_string())?;
        if !kind.eq_ignore_ascii_case("pin-plugin") {
            return Err(format!("预期 pin-plugin 开头，实际为 {kind}"));
        }
        let mut name: Option<String> = None;
        let mut pins: [Option<PinRef>; 3] = [None; 3];
        let mut rule_str: Option<String> = None;
        let mut pulse_us = 50u64;

        for tok in it {
            let Some((k, v)) = tok.split_once('=') else {
                continue;
            };
            if k.eq_ignore_ascii_case("name") {
                name = Some(v.trim().to_string());
            } else if k.eq_ignore_ascii_case("p0") {
                pins[0] = PinRef::parse(v);
            } else if k.eq_ignore_ascii_case("p1") {
                pins[1] = PinRef::parse(v);
            } else if k.eq_ignore_ascii_case("p2") {
                pins[2] = PinRef::parse(v);
            } else if k.eq_ignore_ascii_case("rule") {
                rule_str = Some(v.trim().to_string());
            } else if k.eq_ignore_ascii_case("pulse_us") {
                pulse_us = v.trim().parse::<u64>().unwrap_or(50);
            }
        }
        if pins.iter().all(Option::is_none) {
            return Err("pin-plugin 至少需要一个有效引脚（如 p0=P3.2）".into());
        }
        let rule = PinRule::parse(rule_str.as_deref().unwrap_or("manual"), pulse_us)?;
        Ok(Self::new(
            name.unwrap_or_else(|| "pin-plugin".into()),
            pins,
            rule,
        ))
    }

    fn from_json_obj(obj: &BTreeMap<String, JsonValue>) -> Result<Self, String> {
        let name = obj
            .get("name")
            .and_then(JsonValue::as_str)
            .ok_or_else(|| "声明式引脚插件缺少字符串字段 name".to_string())?;
        let pins_obj = obj
            .get("pins")
            .and_then(JsonValue::as_object)
            .ok_or_else(|| "声明式引脚插件缺少对象字段 pins".to_string())?;
        let mut pins: [Option<PinRef>; 3] = [None; 3];
        for (idx, key) in ["p0", "p1", "p2"].iter().enumerate() {
            if let Some(raw) = pins_obj.get(*key).and_then(JsonValue::as_str) {
                pins[idx] = Some(
                    PinRef::parse(raw)
                        .ok_or_else(|| format!("无效 8051 引脚名 pins.{key}={raw}"))?,
                );
            }
        }
        if pins.iter().all(Option::is_none) {
            return Err("声明式引脚插件至少需要 pins.p0".into());
        }
        let rule_str = obj
            .get("rule")
            .and_then(JsonValue::as_str)
            .unwrap_or("manual");
        let pulse_us = obj
            .get("pulseUs")
            .and_then(JsonValue::as_f64)
            .map(|v| v.max(1.0).round() as u64)
            .unwrap_or(50);
        let rule = PinRule::parse(rule_str, pulse_us)?;
        Ok(Self::new(name, pins, rule))
    }

    pub fn from_json(json: &str) -> Result<Self, String> {
        let root = JsonParser::new(json).parse_root()?;
        let obj = root
            .as_object()
            .ok_or_else(|| "声明式插件 JSON 顶层必须是对象".to_string())?;
        Self::from_json_obj(obj)
    }
}

impl BusPeripheral for DeclarativePinDevice {
    fn kind(&self) -> &str {
        &self.name
    }

    fn pins(&self) -> [Option<PinRef>; 3] {
        self.pins
    }

    fn reset_protocol(&mut self) {
        self.last_levels = 0x07;
        self.pulse_until_ns = None;
        self.current_pull = if matches!(self.rule, PinRule::Manual) {
            self.manual_pull
        } else {
            0
        };
    }

    fn step(&mut self, now_ns: u64, levels: u8) {
        let p0_high = (levels & 0x01) != 0;
        let p1_high = (levels & 0x02) != 0;
        let prev_p0_high = (self.last_levels & 0x01) != 0;
        self.last_levels = levels;

        self.current_pull = match self.rule {
            PinRule::Invert => {
                if p0_high {
                    0x02
                } else {
                    0
                }
            }
            PinRule::Echo => {
                if !p0_high {
                    0x02
                } else {
                    0
                }
            }
            PinRule::And => {
                if !p0_high && !p1_high {
                    0x04
                } else {
                    0
                }
            }
            PinRule::Nand => {
                if p0_high && p1_high {
                    0x04
                } else {
                    0
                }
            }
            PinRule::LowPulse { pulse_ns } => {
                if prev_p0_high && !p0_high {
                    self.pulse_until_ns = Some(now_ns.saturating_add(pulse_ns));
                }
                if let Some(until) = self.pulse_until_ns {
                    if now_ns < until {
                        0x02
                    } else {
                        self.pulse_until_ns = None;
                        0
                    }
                } else {
                    0
                }
            }
            PinRule::Manual => self.manual_pull & 0x07,
        };
    }

    fn pull_mask(&self, now_ns: u64) -> u8 {
        if let PinRule::LowPulse { .. } = self.rule {
            return match self.pulse_until_ns {
                Some(until) if now_ns < until => 0x02,
                _ => 0,
            };
        }
        self.current_pull
    }

    fn next_deadline(&self, now_ns: u64) -> u64 {
        match self.pulse_until_ns {
            Some(until) if until > now_ns => until,
            _ => u64::MAX,
        }
    }

    fn set_param(&mut self, key: &str, value: f64) {
        if key == "pull_mask" || key == "manual_pull" {
            self.manual_pull = (value.round() as u8) & 0x07;
            if matches!(self.rule, PinRule::Manual) {
                self.current_pull = self.manual_pull;
            }
        }
    }

    fn state(&mut self, now_ns: u64) -> String {
        format!(
            "rule={};pull=0x{:X};levels=0x{:X}",
            self.rule.as_str(),
            self.pull_mask(now_ns),
            self.last_levels
        )
    }
}

/// 声明式外设插件统一解析结果
#[derive(Debug, Clone)]
pub enum DeclarativePlugin {
    I2c(Box<DeclarativeI2cSlave>),
    Pin(DeclarativePinDevice),
    Spi(Box<crate::ext_bus::DeclarativeSpiSlave>),
    Uart(Box<crate::ext_bus::DeclarativeUartDevice>),
    Can(Box<crate::ext_bus::DeclarativeCanNode>),
}

/// 从 JSON 清单解析声明式外设插件（`kind`: `"i2c"` / `"pin"` / `"spi"` / `"uart"` / `"can"`）
pub fn parse_declarative_plugin_json(json: &str) -> Result<DeclarativePlugin, String> {
    let root = JsonParser::new(json).parse_root()?;
    let obj = root
        .as_object()
        .ok_or_else(|| "声明式插件 JSON 顶层必须是对象".to_string())?;
    let kind = obj
        .get("kind")
        .and_then(JsonValue::as_str)
        .ok_or_else(|| "声明式插件缺少字符串字段 kind（i2c|pin|spi|uart|can）".to_string())?;
    match kind.trim().to_ascii_lowercase().as_str() {
        "i2c" => {
            DeclarativeI2cSlave::from_json_obj(obj).map(|d| DeclarativePlugin::I2c(Box::new(d)))
        }
        "pin" | "bus" => DeclarativePinDevice::from_json_obj(obj).map(DeclarativePlugin::Pin),
        "spi" => crate::ext_bus::DeclarativeSpiSlave::from_json_obj(obj)
            .map(|d| DeclarativePlugin::Spi(Box::new(d))),
        "uart" => crate::ext_bus::DeclarativeUartDevice::from_json_obj(obj)
            .map(|d| DeclarativePlugin::Uart(Box::new(d))),
        "can" => crate::ext_bus::DeclarativeCanNode::from_json_obj(obj)
            .map(|d| DeclarativePlugin::Can(Box::new(d))),
        other => Err(format!(
            "不支持的声明式插件类型 kind={other}（仅支持 i2c / pin / spi / uart / can）"
        )),
    }
}

// ───────────────────────── 稳定 C-ABI v1 接口 ─────────────────────────

pub mod abi {
    //! 原生外设动态库 C-ABI v1 契约。
    //!
    //! 外部 `cdylib` 需导出符号 `pulse_peripheral_plugin_v1`：
    //! ```ignore
    //! #[no_mangle]
    //! pub extern "C" fn pulse_peripheral_plugin_v1() -> *const PulsePluginDescriptor { ... }
    //! ```

    use std::any::Any;
    use std::ffi::c_void;
    use std::sync::Arc;

    use crate::bus::{BusPeripheral, PinRef};
    use crate::i2c_bus::I2cSlave;

    pub const PULSE_PLUGIN_ABI_VERSION: u32 = 1;
    pub const PULSE_PLUGIN_ENTRY_SYMBOL: &[u8] = b"pulse_peripheral_plugin_v1\0";
    pub const PULSE_PLUGIN_KIND_BUS: u32 = 1;
    pub const PULSE_PLUGIN_KIND_I2C: u32 = 2;

    #[repr(C)]
    #[derive(Debug, Clone, Copy, Default)]
    pub struct PulsePinRef {
        pub valid: u8,
        pub port: u8,
        pub bit: u8,
        pub _pad: u8,
    }

    #[repr(C)]
    pub struct PulseBusVTable {
        pub abi_version: u32,
        pub create: unsafe extern "C" fn(spec_ptr: *const u8, spec_len: usize) -> *mut c_void,
        pub destroy: unsafe extern "C" fn(instance: *mut c_void),
        pub pins: unsafe extern "C" fn(instance: *const c_void, out_pins: *mut PulsePinRef),
        pub reset_protocol: unsafe extern "C" fn(instance: *mut c_void),
        pub step: unsafe extern "C" fn(instance: *mut c_void, now_ns: u64, levels: u8),
        pub pull_mask: unsafe extern "C" fn(instance: *const c_void, now_ns: u64) -> u8,
        pub next_deadline:
            Option<unsafe extern "C" fn(instance: *const c_void, now_ns: u64) -> u64>,
        pub set_param: Option<
            unsafe extern "C" fn(
                instance: *mut c_void,
                key_ptr: *const u8,
                key_len: usize,
                value: f64,
            ),
        >,
        pub state: Option<
            unsafe extern "C" fn(
                instance: *mut c_void,
                now_ns: u64,
                out_ptr: *mut u8,
                out_cap: usize,
            ) -> usize,
        >,
    }

    #[repr(C)]
    pub struct PulseI2cVTable {
        pub abi_version: u32,
        pub create: unsafe extern "C" fn(spec_ptr: *const u8, spec_len: usize) -> *mut c_void,
        pub destroy: unsafe extern "C" fn(instance: *mut c_void),
        pub addr7: unsafe extern "C" fn(instance: *const c_void) -> u8,
        pub reset_protocol: unsafe extern "C" fn(instance: *mut c_void),
        pub begin_write: unsafe extern "C" fn(instance: *mut c_void),
        pub write_byte: unsafe extern "C" fn(instance: *mut c_void, byte: u8),
        pub begin_read: unsafe extern "C" fn(instance: *mut c_void),
        pub read_byte: unsafe extern "C" fn(instance: *mut c_void) -> u8,
        pub set_param: Option<
            unsafe extern "C" fn(
                instance: *mut c_void,
                key_ptr: *const u8,
                key_len: usize,
                value: f64,
            ) -> u8,
        >,
        pub state: Option<
            unsafe extern "C" fn(
                instance: *const c_void,
                out_ptr: *mut u8,
                out_cap: usize,
            ) -> usize,
        >,
    }

    #[repr(C)]
    pub struct PulsePluginDescriptor {
        pub abi_version: u32,
        pub plugin_kind: u32,
        pub name_ptr: *const u8,
        pub name_len: usize,
        pub bus_vtable: *const PulseBusVTable,
        pub i2c_vtable: *const PulseI2cVTable,
    }

    pub type PulsePluginEntryFn = unsafe extern "C" fn() -> *const PulsePluginDescriptor;

    /// C-ABI v1 总线外设的安全 Rust 包装。
    ///
    /// 字段析构顺序保证：先在 `Drop::drop` 调用 `vtable.destroy(instance)`，
    /// 再由 Rust 自动释放 `_keep_alive`（卸载动态库句柄）。
    pub struct CAbiBusPeripheral {
        name: String,
        instance: *mut c_void,
        vtable: &'static PulseBusVTable,
        _keep_alive: Option<Arc<dyn Any + Send + Sync>>,
    }

    // SAFETY: C-ABI 插件契约要求插件实例可跨线程移动（与 McuCore: Send 对齐）。
    unsafe impl Send for CAbiBusPeripheral {}

    impl CAbiBusPeripheral {
        /// # Safety
        /// 调用方须确保 `vtable`、`instance` 满足 C-ABI v1 契约，且在 `_keep_alive` 存活期内保持有效。
        pub unsafe fn from_raw(
            name: String,
            instance: *mut c_void,
            vtable: &'static PulseBusVTable,
            keep_alive: Option<Arc<dyn Any + Send + Sync>>,
        ) -> Result<Self, String> {
            if vtable.abi_version != PULSE_PLUGIN_ABI_VERSION {
                return Err(format!(
                    "插件 {name} 的 BusVTable ABI 版本不匹配: {} != {}",
                    vtable.abi_version, PULSE_PLUGIN_ABI_VERSION
                ));
            }
            if instance.is_null() {
                return Err(format!("插件 {name} create() 返回空指针"));
            }
            Ok(Self {
                name,
                instance,
                vtable,
                _keep_alive: keep_alive,
            })
        }
    }

    impl Drop for CAbiBusPeripheral {
        fn drop(&mut self) {
            if !self.instance.is_null() {
                // SAFETY: 此时 _keep_alive 尚未 drop，动态库代码段仍有效。
                unsafe {
                    (self.vtable.destroy)(self.instance);
                }
                self.instance = std::ptr::null_mut();
            }
        }
    }

    impl BusPeripheral for CAbiBusPeripheral {
        fn kind(&self) -> &str {
            &self.name
        }

        fn pins(&self) -> [Option<PinRef>; 3] {
            let mut raw = [PulsePinRef::default(); 3];
            unsafe {
                (self.vtable.pins)(self.instance, raw.as_mut_ptr());
            }
            let mut out = [None; 3];
            for (i, r) in raw.iter().enumerate() {
                if r.valid != 0 && r.port <= 3 && r.bit <= 7 {
                    out[i] = Some(PinRef {
                        port: r.port,
                        bit: r.bit,
                    });
                }
            }
            out
        }

        fn reset_protocol(&mut self) {
            unsafe {
                (self.vtable.reset_protocol)(self.instance);
            }
        }

        fn step(&mut self, now_ns: u64, levels: u8) {
            unsafe {
                (self.vtable.step)(self.instance, now_ns, levels);
            }
        }

        fn pull_mask(&self, now_ns: u64) -> u8 {
            unsafe { (self.vtable.pull_mask)(self.instance, now_ns) }
        }

        fn next_deadline(&self, now_ns: u64) -> u64 {
            match self.vtable.next_deadline {
                Some(f) => unsafe { f(self.instance, now_ns) },
                None => u64::MAX,
            }
        }

        fn set_param(&mut self, key: &str, value: f64) {
            if let Some(f) = self.vtable.set_param {
                unsafe {
                    f(self.instance, key.as_ptr(), key.len(), value);
                }
            }
        }

        fn state(&mut self, now_ns: u64) -> String {
            let Some(f) = self.vtable.state else {
                return String::new();
            };
            let mut buf = [0u8; 512];
            let n = unsafe { f(self.instance, now_ns, buf.as_mut_ptr(), buf.len()) };
            let clamped = n.min(buf.len());
            String::from_utf8_lossy(&buf[..clamped]).into_owned()
        }
    }

    /// C-ABI v1 I2C 从机外设的安全 Rust 包装。
    pub struct CAbiI2cSlave {
        name: String,
        instance: *mut c_void,
        vtable: &'static PulseI2cVTable,
        _keep_alive: Option<Arc<dyn Any + Send + Sync>>,
    }

    // SAFETY: C-ABI 插件契约要求插件实例可跨线程移动。
    unsafe impl Send for CAbiI2cSlave {}

    impl CAbiI2cSlave {
        /// # Safety
        /// 调用方须确保 `vtable`、`instance` 满足 C-ABI v1 契约，且在 `_keep_alive` 存活期内保持有效。
        pub unsafe fn from_raw(
            name: String,
            instance: *mut c_void,
            vtable: &'static PulseI2cVTable,
            keep_alive: Option<Arc<dyn Any + Send + Sync>>,
        ) -> Result<Self, String> {
            if vtable.abi_version != PULSE_PLUGIN_ABI_VERSION {
                return Err(format!(
                    "插件 {name} 的 I2cVTable ABI 版本不匹配: {} != {}",
                    vtable.abi_version, PULSE_PLUGIN_ABI_VERSION
                ));
            }
            if instance.is_null() {
                return Err(format!("插件 {name} create() 返回空指针"));
            }
            Ok(Self {
                name,
                instance,
                vtable,
                _keep_alive: keep_alive,
            })
        }
    }

    impl Drop for CAbiI2cSlave {
        fn drop(&mut self) {
            if !self.instance.is_null() {
                // SAFETY: 此时 _keep_alive 尚未 drop，动态库代码段仍有效。
                unsafe {
                    (self.vtable.destroy)(self.instance);
                }
                self.instance = std::ptr::null_mut();
            }
        }
    }

    impl I2cSlave for CAbiI2cSlave {
        fn name(&self) -> &str {
            &self.name
        }

        fn addr7(&self) -> u8 {
            unsafe { (self.vtable.addr7)(self.instance) & 0x7F }
        }

        fn reset_protocol(&mut self) {
            unsafe {
                (self.vtable.reset_protocol)(self.instance);
            }
        }

        fn begin_write(&mut self) {
            unsafe {
                (self.vtable.begin_write)(self.instance);
            }
        }

        fn write_byte(&mut self, byte: u8) {
            unsafe {
                (self.vtable.write_byte)(self.instance, byte);
            }
        }

        fn begin_read(&mut self) {
            unsafe {
                (self.vtable.begin_read)(self.instance);
            }
        }

        fn read_byte(&mut self) -> u8 {
            unsafe { (self.vtable.read_byte)(self.instance) }
        }

        fn set_param(&mut self, key: &str, value: f64) -> bool {
            match self.vtable.set_param {
                Some(f) => unsafe { f(self.instance, key.as_ptr(), key.len(), value) != 0 },
                None => false,
            }
        }

        fn state_summary(&self) -> String {
            let Some(f) = self.vtable.state else {
                return String::new();
            };
            let mut buf = [0u8; 512];
            let n = unsafe { f(self.instance, buf.as_mut_ptr(), buf.len()) };
            let clamped = n.min(buf.len());
            String::from_utf8_lossy(&buf[..clamped]).into_owned()
        }
    }

    // ───────────────────── 稳定 C-ABI v2 扩展（SPI / UART / CAN / Pin32） ─────────────────────

    use crate::ext_bus::{CanBusFrame, CanNode, PinDevice32, SpiSlave, UartDevice};

    pub const PULSE_PLUGIN_ABI_VERSION_V2: u32 = 2;
    pub const PULSE_PLUGIN_ENTRY_SYMBOL_V2: &[u8] = b"pulse_peripheral_plugin_v2\0";
    pub const PULSE_PLUGIN_KIND_SPI: u32 = 3;
    pub const PULSE_PLUGIN_KIND_UART: u32 = 4;
    pub const PULSE_PLUGIN_KIND_CAN: u32 = 5;
    pub const PULSE_PLUGIN_KIND_PIN32: u32 = 6;

    #[repr(C)]
    #[derive(Debug, Clone, Copy, Default)]
    pub struct PulseCanFrameC {
        pub id: u32,
        pub extended: u8,
        pub rtr: u8,
        pub dlc: u8,
        pub _pad: u8,
        pub data: [u8; 8],
    }

    #[repr(C)]
    pub struct PulseSpiVTable {
        pub abi_version: u32,
        pub create: unsafe extern "C" fn(spec_ptr: *const u8, spec_len: usize) -> *mut c_void,
        pub destroy: unsafe extern "C" fn(inst: *mut c_void),
        pub channel: unsafe extern "C" fn(inst: *const c_void) -> u8,
        pub reset_protocol: unsafe extern "C" fn(inst: *mut c_void),
        pub cs_change: unsafe extern "C" fn(inst: *mut c_void, active: u8),
        pub transfer: unsafe extern "C" fn(inst: *mut c_void, tx: u8) -> u8,
    }

    #[repr(C)]
    pub struct PulseUartVTable {
        pub abi_version: u32,
        pub create: unsafe extern "C" fn(spec_ptr: *const u8, spec_len: usize) -> *mut c_void,
        pub destroy: unsafe extern "C" fn(inst: *mut c_void),
        pub channel: unsafe extern "C" fn(inst: *const c_void) -> u8,
        pub reset_protocol: unsafe extern "C" fn(inst: *mut c_void),
        pub on_tx: unsafe extern "C" fn(inst: *mut c_void, byte: u8),
        pub poll_rx: unsafe extern "C" fn(inst: *mut c_void, out_byte: *mut u8) -> u8,
    }

    #[repr(C)]
    pub struct PulseCanVTable {
        pub abi_version: u32,
        pub create: unsafe extern "C" fn(spec_ptr: *const u8, spec_len: usize) -> *mut c_void,
        pub destroy: unsafe extern "C" fn(inst: *mut c_void),
        pub reset_protocol: unsafe extern "C" fn(inst: *mut c_void),
        pub on_tx: unsafe extern "C" fn(inst: *mut c_void, frame: *const PulseCanFrameC),
        pub poll_rx: unsafe extern "C" fn(inst: *mut c_void, out_frame: *mut PulseCanFrameC) -> u8,
    }

    #[repr(C)]
    pub struct PulsePin32VTable {
        pub abi_version: u32,
        pub create: unsafe extern "C" fn(spec_ptr: *const u8, spec_len: usize) -> *mut c_void,
        pub destroy: unsafe extern "C" fn(inst: *mut c_void),
        pub reset_protocol: unsafe extern "C" fn(inst: *mut c_void),
        pub on_pin_change:
            unsafe extern "C" fn(inst: *mut c_void, pin_id: u16, high: u8, cycle: u64),
        pub poll_pin_drive: unsafe extern "C" fn(
            inst: *mut c_void,
            cycle: u64,
            out_pin: *mut u16,
            out_high: *mut u8,
        ) -> u8,
    }

    #[repr(C)]
    pub struct PulsePluginDescriptorV2 {
        pub abi_version: u32,
        pub plugin_kind: u32,
        pub name_ptr: *const u8,
        pub name_len: usize,
        pub spi_vtable: *const PulseSpiVTable,
        pub uart_vtable: *const PulseUartVTable,
        pub can_vtable: *const PulseCanVTable,
        pub pin32_vtable: *const PulsePin32VTable,
    }

    pub type PulsePluginEntryFnV2 = unsafe extern "C" fn() -> *const PulsePluginDescriptorV2;

    macro_rules! impl_cabi_v2_wrapper {
        ($wrapper:ident, $vtable:ident) => {
            pub struct $wrapper {
                name: String,
                instance: *mut c_void,
                vtable: &'static $vtable,
                _lib: Option<Arc<dyn Any + Send + Sync>>,
            }
            unsafe impl Send for $wrapper {}
            impl $wrapper {
                /// # Safety
                /// 调用方需保证 `instance` 由 `vtable.create` 返回且 `vtable` 在 `_lib` 存活期间有效。
                pub unsafe fn from_raw(
                    name: String,
                    instance: *mut c_void,
                    vtable: &'static $vtable,
                    lib: Option<Arc<dyn Any + Send + Sync>>,
                ) -> Result<Self, String> {
                    if instance.is_null() {
                        return Err(format!("插件 {name} create() 返回空指针"));
                    }
                    if vtable.abi_version != PULSE_PLUGIN_ABI_VERSION_V2 {
                        (vtable.destroy)(instance);
                        return Err(format!(
                            "插件 {name} vtable ABI 版本不兼容: {}",
                            vtable.abi_version
                        ));
                    }
                    Ok(Self {
                        name,
                        instance,
                        vtable,
                        _lib: lib,
                    })
                }
            }
            impl Drop for $wrapper {
                fn drop(&mut self) {
                    if !self.instance.is_null() {
                        unsafe { (self.vtable.destroy)(self.instance) };
                        self.instance = std::ptr::null_mut();
                    }
                }
            }
        };
    }

    impl_cabi_v2_wrapper!(CAbiSpiSlave, PulseSpiVTable);
    impl_cabi_v2_wrapper!(CAbiUartDevice, PulseUartVTable);
    impl_cabi_v2_wrapper!(CAbiCanNode, PulseCanVTable);
    impl_cabi_v2_wrapper!(CAbiPinDevice32, PulsePin32VTable);

    impl SpiSlave for CAbiSpiSlave {
        fn name(&self) -> &str {
            &self.name
        }
        fn channel(&self) -> u8 {
            unsafe { (self.vtable.channel)(self.instance) }
        }
        fn reset_protocol(&mut self) {
            unsafe { (self.vtable.reset_protocol)(self.instance) }
        }
        fn cs_change(&mut self, active: bool) {
            unsafe { (self.vtable.cs_change)(self.instance, active as u8) }
        }
        fn transfer(&mut self, tx: u8) -> u8 {
            unsafe { (self.vtable.transfer)(self.instance, tx) }
        }
    }

    impl UartDevice for CAbiUartDevice {
        fn name(&self) -> &str {
            &self.name
        }
        fn channel(&self) -> u8 {
            unsafe { (self.vtable.channel)(self.instance) }
        }
        fn reset_protocol(&mut self) {
            unsafe { (self.vtable.reset_protocol)(self.instance) }
        }
        fn on_tx(&mut self, byte: u8) {
            unsafe { (self.vtable.on_tx)(self.instance, byte) }
        }
        fn poll_rx(&mut self) -> Option<u8> {
            let mut b = 0u8;
            let ok = unsafe { (self.vtable.poll_rx)(self.instance, &mut b) };
            (ok != 0).then_some(b)
        }
    }

    impl CanNode for CAbiCanNode {
        fn name(&self) -> &str {
            &self.name
        }
        fn reset_protocol(&mut self) {
            unsafe { (self.vtable.reset_protocol)(self.instance) }
        }
        fn on_tx(&mut self, frame: &CanBusFrame) {
            let c = PulseCanFrameC {
                id: frame.id,
                extended: frame.extended as u8,
                rtr: frame.rtr as u8,
                dlc: frame.dlc,
                _pad: 0,
                data: frame.data,
            };
            unsafe { (self.vtable.on_tx)(self.instance, &c) }
        }
        fn poll_rx(&mut self) -> Option<CanBusFrame> {
            let mut c = PulseCanFrameC::default();
            let ok = unsafe { (self.vtable.poll_rx)(self.instance, &mut c) };
            (ok != 0).then_some(CanBusFrame {
                id: c.id,
                extended: c.extended != 0,
                rtr: c.rtr != 0,
                dlc: c.dlc.min(8),
                data: c.data,
            })
        }
    }

    impl PinDevice32 for CAbiPinDevice32 {
        fn name(&self) -> &str {
            &self.name
        }
        fn reset_protocol(&mut self) {
            unsafe { (self.vtable.reset_protocol)(self.instance) }
        }
        fn on_pin_change(&mut self, pin_id: u16, high: bool, cycle: u64) {
            unsafe { (self.vtable.on_pin_change)(self.instance, pin_id, high as u8, cycle) }
        }
        fn poll_pin_drive(&mut self, cycle: u64) -> Option<(u16, bool)> {
            let mut pin = 0u16;
            let mut high = 0u8;
            let ok =
                unsafe { (self.vtable.poll_pin_drive)(self.instance, cycle, &mut pin, &mut high) };
            (ok != 0).then_some((pin, high != 0))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn declarative_i2c_regmap_and_ro_mask() {
        let manifest = r#"{
            "kind": "i2c",
            "name": "bme280",
            "addr": "0x76",
            "mode": "regmap",
            "defaultValue": 0,
            "regs": { "0xD0": 96, "0xF7": "0x80" },
            "ro": ["0xD0"]
        }"#;
        let DeclarativePlugin::I2c(mut dev) = parse_declarative_plugin_json(manifest).unwrap()
        else {
            panic!("expected I2C plugin");
        };
        assert_eq!(dev.name(), "bme280");
        assert_eq!(dev.addr7(), 0x76);

        // Read chip ID 0xD0 -> 0x60 (96)
        dev.begin_write();
        dev.write_byte(0xD0);
        dev.begin_read();
        assert_eq!(dev.read_byte(), 0x60);

        // Attempt write to RO register 0xD0 must be ignored
        dev.begin_write();
        dev.write_byte(0xD0);
        dev.write_byte(0xFF);
        dev.begin_write();
        dev.write_byte(0xD0);
        assert_eq!(dev.read_byte(), 0x60);

        // Write RW register 0x20 and read back
        dev.begin_write();
        dev.write_byte(0x20);
        dev.write_byte(0xAB);
        dev.begin_write();
        dev.write_byte(0x20);
        assert_eq!(dev.read_byte(), 0xAB);

        // Dynamic parameter update (scoped & reg16)
        assert!(dev.set_param("bme280.reg:10", 0x42 as f64));
        assert!(dev.set_param("reg16:12", 0x1234 as f64));
        assert_eq!(dev.regs[0x10], 0x42);
        assert_eq!(dev.regs[0x12], 0x12);
        assert_eq!(dev.regs[0x13], 0x34);
        assert!(dev.set_param("reset", 1.0));
        assert_eq!(dev.regs[0x20], 0x00);
    }

    #[test]
    fn declarative_i2c_raw_and_spec_line() {
        let mut dev = DeclarativeI2cSlave::from_spec_line(
            "i2c-plugin name=pcf8574 addr=0x20 mode=raw regs=00:A5 ro=01",
        )
        .unwrap();
        assert_eq!(dev.addr7(), 0x20);
        assert_eq!(dev.read_byte(), 0xA5);
        dev.begin_write();
        dev.write_byte(0x5A);
        assert_eq!(dev.read_byte(), 0x5A);
        assert!(DeclarativeI2cSlave::from_spec_line("i2c-plugin name=bad addr=0x99").is_err());
        assert!(DeclarativeI2cSlave::from_spec_line("i2c-plugin name=no_addr").is_err());
    }

    #[test]
    fn declarative_pin_rules_and_low_pulse_deadline() {
        let json = r#"{
            "kind": "pin",
            "name": "inv_dev",
            "pins": { "p0": "P3.2", "p1": "P3.3" },
            "rule": "invert"
        }"#;
        let DeclarativePlugin::Pin(mut inv) = parse_declarative_plugin_json(json).unwrap() else {
            panic!("expected Pin plugin");
        };
        inv.step(0, 0x01);
        assert_eq!(inv.pull_mask(0), 0x02);
        inv.step(10, 0x00);
        assert_eq!(inv.pull_mask(10), 0x00);

        let mut pulse = DeclarativePinDevice::from_spec_line(
            "pin-plugin name=p p0=P3.2 p1=P3.3 rule=low_pulse pulse_us=50",
        )
        .unwrap();
        pulse.step(0, 0x01);
        assert_eq!(pulse.pull_mask(0), 0);
        pulse.step(1_000, 0x00); // falling edge on p0
        assert_eq!(pulse.pull_mask(1_000), 0x02);
        assert_eq!(pulse.next_deadline(1_000), 51_000);
        pulse.step(51_000, 0x00);
        assert_eq!(pulse.pull_mask(51_000), 0);

        let mut manual =
            DeclarativePinDevice::from_spec_line("pin-plugin name=m p0=P1.0 rule=manual").unwrap();
        manual.set_param("pull_mask", 1.0);
        manual.step(0, 0x01);
        assert_eq!(manual.pull_mask(0), 0x01);
        assert!(manual.state(0).contains("rule=manual"));
    }

    #[test]
    fn summary_json_escapes_special_chars() {
        let list = vec![PluginSlotSummary {
            id: "a\"b".into(),
            kind: "i2c".into(),
            transport: "declarative".into(),
            detail: "line1\nline2".into(),
        }];
        let json = plugin_summaries_to_json(&list);
        assert!(json.contains("\"id\":\"a\\\"b\""));
        assert!(json.contains("line1\\nline2"));
    }

    fn parse_json_str(literal: &str) -> Result<String, String> {
        match JsonParser::new(literal).parse_root()? {
            JsonValue::String(s) => Ok(s),
            other => Err(format!("expected string, got {other:?}")),
        }
    }

    #[test]
    fn json_unicode_escape_bmp_and_surrogate_pair() {
        // BMP 范围：\u00e9 = é，\ufffd = �
        assert_eq!(parse_json_str(r#""caf\u00e9""#).unwrap(), "café");
        assert_eq!(parse_json_str(r#""\ufffd""#).unwrap(), "\u{fffd}");
        // 代理对：U+1F600 😀 = \uD83D\uDE00
        assert_eq!(parse_json_str(r#""\uD83D\uDE00""#).unwrap(), "😀");
        // 混合：代理对夹在普通字符与转义之间
        assert_eq!(
            parse_json_str(r#""a\u4E2D\uD83D\uDE00\nb""#).unwrap(),
            "a中😀\nb"
        );
    }

    #[test]
    fn json_unicode_escape_rejects_orphan_surrogates() {
        // 孤立高代理项：后随字符而非 \u 低代理项
        assert!(parse_json_str(r#""\uD83D""#).is_err());
        assert!(parse_json_str(r#""\uD83Dx""#).is_err());
        // 高代理项后跟非低代理项的 \u 转义
        assert!(parse_json_str(r#""\uD83D\u0041""#).is_err());
        // 孤立低代理项：无前导高代理项
        assert!(parse_json_str(r#""\uDE00""#).is_err());
        // 截断的配对序列（第二段 \u 不完整）
        assert!(parse_json_str(r#""\uD83D\u12""#).is_err());
    }
}
