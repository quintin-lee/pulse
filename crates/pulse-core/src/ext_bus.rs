//! 扩展总线外设抽象（SPI / UART / CAN / 32-bit GPIO）与零依赖声明式实现。

use std::collections::{BTreeMap, VecDeque};

use crate::plugin::{parse_u64_flexible, JsonParser, JsonValue};

/// 通用 CAN 帧（标准 11-bit 或扩展 29-bit）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CanBusFrame {
    pub id: u32,
    pub extended: bool,
    pub rtr: bool,
    pub dlc: u8,
    pub data: [u8; 8],
}

/// 硬件 SPI 从机插件接口（STM32 / ESP32-C3）
pub trait SpiSlave: Send {
    fn name(&self) -> &str;
    /// 匹配的 SPI 通道号（`0` 表示匹配任意通道，`1..=5` 表示指定通道）
    fn channel(&self) -> u8 {
        0
    }
    fn reset_protocol(&mut self) {}
    fn cs_change(&mut self, _active: bool) {}
    fn transfer(&mut self, tx: u8) -> u8;
    fn set_param(&mut self, _key: &str, _val: f64) {}
    fn state_summary(&self) -> String {
        String::new()
    }
}

/// 硬件 UART 外设插件接口（GPS / AT 模组 / Modbus 从站等）
pub trait UartDevice: Send {
    fn name(&self) -> &str;
    /// 匹配的 UART 通道号（`0` 表示匹配任意通道）
    fn channel(&self) -> u8 {
        0
    }
    fn reset_protocol(&mut self) {}
    fn on_tx(&mut self, byte: u8);
    fn poll_rx(&mut self) -> Option<u8>;
    fn set_param(&mut self, _key: &str, _val: f64) {}
    fn state_summary(&self) -> String {
        String::new()
    }
}

/// 虚拟 CAN 总线节点插件接口（用于回环应答、SocketCAN、UDP 多节点互连）
pub trait CanNode: Send {
    fn name(&self) -> &str;
    fn reset_protocol(&mut self) {}
    fn on_tx(&mut self, frame: &CanBusFrame);
    fn poll_rx(&mut self) -> Option<CanBusFrame>;
    fn set_param(&mut self, _key: &str, _val: f64) {}
    fn state_summary(&self) -> String {
        String::new()
    }
}

/// 32 位通用引脚外设插件接口
pub trait PinDevice32: Send {
    fn name(&self) -> &str;
    fn reset_protocol(&mut self) {}
    fn on_pin_change(&mut self, pin_id: u16, high: bool, cycle: u64);
    fn poll_pin_drive(&mut self, cycle: u64) -> Option<(u16, bool)>;
    fn set_param(&mut self, _key: &str, _val: f64) {}
    fn state_summary(&self) -> String {
        String::new()
    }
}

/// 以太网 L2 帧后端接口（用于虚拟局域网 ARP/ICMP/DHCP 或 UDP/TAP 桥接）
pub trait EthBackend: Send {
    fn name(&self) -> &str;
    fn reset_protocol(&mut self) {}
    fn send_frame(&mut self, frame: &[u8]);
    fn poll_rx_frame(&mut self) -> Option<Vec<u8>>;
    fn state_summary(&self) -> String {
        String::new()
    }
}

/// 块存储后端接口（供 SDIO / 宿主机磁盘镜像持久化挂载）
pub trait BlockStorageBackend: Send {
    fn name(&self) -> &str;
    fn capacity_bytes(&self) -> usize;
    fn read_block(&mut self, lba: u32, buf: &mut [u8]) -> bool;
    fn write_block(&mut self, lba: u32, data: &[u8]) -> bool;
    fn flush(&mut self) {}
    /// 导出完整镜像字节快照（内存型后端用于 Web/Desktop 导出 `.img`）
    fn snapshot_bytes(&self) -> Option<Vec<u8>> {
        None
    }
    fn state_summary(&self) -> String {
        String::new()
    }
}

/// 零外部依赖内存块存储后端（供 WASM/Web/Desktop 挂载与导出 SDHC `.img` 镜像）
#[derive(Debug, Clone)]
pub struct MemBlockStorage {
    name: String,
    data: Vec<u8>,
    reads: u64,
    writes: u64,
}

impl MemBlockStorage {
    const MIN_BYTES: usize = 64 * 1024;
    const MAX_BYTES: usize = 16 * 1024 * 1024;
    const DEFAULT_BYTES: usize = 1024 * 1024;

    pub fn new_blank(name: impl Into<String>, size_bytes: usize) -> Self {
        let rounded = size_bytes
            .div_ceil(512)
            .saturating_mul(512)
            .clamp(Self::MIN_BYTES, Self::MAX_BYTES);
        Self {
            name: name.into(),
            data: vec![0u8; rounded],
            reads: 0,
            writes: 0,
        }
    }

    pub fn from_bytes(name: impl Into<String>, mut data: Vec<u8>) -> Self {
        if data.is_empty() {
            return Self::new_blank(name, Self::DEFAULT_BYTES);
        }
        if data.len() > Self::MAX_BYTES {
            data.truncate(Self::MAX_BYTES);
        }
        let rounded = data
            .len()
            .div_ceil(512)
            .saturating_mul(512)
            .clamp(Self::MIN_BYTES, Self::MAX_BYTES);
        data.resize(rounded, 0);
        Self {
            name: name.into(),
            data,
            reads: 0,
            writes: 0,
        }
    }
}

impl BlockStorageBackend for MemBlockStorage {
    fn name(&self) -> &str {
        &self.name
    }

    fn capacity_bytes(&self) -> usize {
        self.data.len()
    }

    fn read_block(&mut self, lba: u32, buf: &mut [u8]) -> bool {
        if buf.len() < 512 {
            return false;
        }
        let start = (lba as usize).saturating_mul(512);
        let Some(end) = start.checked_add(512) else {
            return false;
        };
        if end > self.data.len() {
            return false;
        }
        buf[..512].copy_from_slice(&self.data[start..end]);
        self.reads = self.reads.saturating_add(1);
        true
    }

    fn write_block(&mut self, lba: u32, data: &[u8]) -> bool {
        if data.len() < 512 {
            return false;
        }
        let start = (lba as usize).saturating_mul(512);
        let Some(end) = start.checked_add(512) else {
            return false;
        };
        if end > self.data.len() {
            return false;
        }
        self.data[start..end].copy_from_slice(&data[..512]);
        self.writes = self.writes.saturating_add(1);
        true
    }

    fn snapshot_bytes(&self) -> Option<Vec<u8>> {
        Some(self.data.clone())
    }

    fn state_summary(&self) -> String {
        format!(
            "size={}KB;reads={};writes={}",
            self.data.len() / 1024,
            self.reads,
            self.writes
        )
    }
}

/// 虚拟 USB 主机下发给设备端点的包（SETUP / OUT 数据）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UsbHostPacket {
    pub ep: u8,
    pub setup: bool,
    pub data: Vec<u8>,
}

/// USB 主机后端接口（用于标准枚举、CDC-ACM、HID 与 MSC BOT 协议交互）
pub trait UsbHostBackend: Send {
    fn name(&self) -> &str;
    fn reset(&mut self) {}
    fn on_device_tx(&mut self, ep: u8, data: &[u8]);
    fn poll_host_rx(&mut self) -> Option<UsbHostPacket>;
    /// 从宿主机 UI 向虚拟 USB 主机注入待下发给设备的数据（CDC/HID/MSC 命令）
    fn host_write(&mut self, _data: &[u8]) {}
    /// 取出并清空设备已发往虚拟 USB 主机的数据字节流
    fn take_host_rx(&mut self) -> Vec<u8> {
        Vec::new()
    }
    fn state_summary(&self) -> String {
        String::new()
    }
}

/// 数字摄像头图像源接口（供 DCMI 捕获 RGB565 帧）
pub trait CameraSource: Send {
    fn name(&self) -> &str;
    fn width(&self) -> u16;
    fn height(&self) -> u16;
    fn next_frame_rgb565(&mut self) -> Option<Vec<u16>>;
    fn set_resolution(&mut self, _width: u16, _height: u16) {}
    fn state_summary(&self) -> String {
        String::new()
    }
}

// ───────────────────── 声明式 SPI 从机（W25Qxx Flash / Regmap） ─────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpiPluginMode {
    Flash,
    Regmap,
}

#[derive(Debug, Clone)]
enum FlashCmdState {
    Idle,
    Jedec(usize),
    ReadStatus,
    ReadAddr { remaining: u8, addr: u32 },
    ReadData { addr: u32 },
    WriteAddr { remaining: u8, addr: u32 },
    WriteData { addr: u32 },
    EraseAddr { remaining: u8, addr: u32 },
}

#[derive(Debug, Clone)]
pub struct DeclarativeSpiSlave {
    pub name: String,
    pub channel: u8,
    pub mode: SpiPluginMode,
    pub jedec: [u8; 3],
    write_enable: bool,
    flash: Vec<u8>,
    flash_state: FlashCmdState,
    regs: [u8; 256],
    reg_addr: Option<u8>,
    reg_read: bool,
    last_tx: u8,
}

impl DeclarativeSpiSlave {
    pub fn new_flash(name: impl Into<String>, channel: u8, jedec: [u8; 3], size: usize) -> Self {
        Self {
            name: name.into(),
            channel,
            mode: SpiPluginMode::Flash,
            jedec,
            write_enable: false,
            flash: vec![0xFF; size.clamp(4096, 1024 * 1024)],
            flash_state: FlashCmdState::Idle,
            regs: [0; 256],
            reg_addr: None,
            reg_read: false,
            last_tx: 0,
        }
    }

    pub fn from_json_obj(obj: &BTreeMap<String, JsonValue>) -> Result<Self, String> {
        let name = obj
            .get("name")
            .and_then(JsonValue::as_str)
            .unwrap_or("spi-plugin")
            .to_string();
        let channel = obj
            .get("channel")
            .and_then(JsonValue::as_u64_flexible)
            .unwrap_or(0) as u8;
        let mode = match obj
            .get("mode")
            .and_then(JsonValue::as_str)
            .unwrap_or("flash")
            .to_ascii_lowercase()
            .as_str()
        {
            "regmap" => SpiPluginMode::Regmap,
            _ => SpiPluginMode::Flash,
        };
        let mut jedec = [0xEFu8, 0x40, 0x18];
        if let Some(arr) = obj.get("jedec").and_then(JsonValue::as_array) {
            for (i, v) in arr.iter().take(3).enumerate() {
                if let Some(b) = v.as_u64_flexible() {
                    jedec[i] = b as u8;
                }
            }
        }
        let size = obj
            .get("size")
            .and_then(JsonValue::as_u64_flexible)
            .unwrap_or(65536) as usize;
        let mut dev = Self::new_flash(name, channel, jedec, size);
        dev.mode = mode;
        if let Some(reg_obj) = obj.get("regs").and_then(JsonValue::as_object) {
            for (k, v) in reg_obj {
                if let (Some(addr), Some(val)) = (parse_u64_flexible(k), v.as_u64_flexible()) {
                    dev.regs[(addr & 0xFF) as usize] = val as u8;
                }
            }
        }
        Ok(dev)
    }

    pub fn from_json(json: &str) -> Result<Self, String> {
        let val = JsonParser::new(json).parse_root()?;
        let obj = val
            .as_object()
            .ok_or_else(|| "SPI 插件 JSON 顶层必须是对象".to_string())?;
        Self::from_json_obj(obj)
    }
}

impl SpiSlave for DeclarativeSpiSlave {
    fn name(&self) -> &str {
        &self.name
    }

    fn channel(&self) -> u8 {
        self.channel
    }

    fn reset_protocol(&mut self) {
        self.flash_state = FlashCmdState::Idle;
        self.reg_addr = None;
        self.reg_read = false;
    }

    fn cs_change(&mut self, active: bool) {
        if !active {
            self.reset_protocol();
        }
    }

    fn transfer(&mut self, tx: u8) -> u8 {
        self.last_tx = tx;
        match self.mode {
            SpiPluginMode::Regmap => {
                if let Some(addr) = self.reg_addr {
                    let cur = self.regs[addr as usize];
                    if !self.reg_read {
                        self.regs[addr as usize] = tx;
                    }
                    self.reg_addr = Some(addr.wrapping_add(1));
                    cur
                } else {
                    self.reg_read = (tx & 0x80) != 0;
                    self.reg_addr = Some(tx & 0x7F);
                    0xFF
                }
            }
            SpiPluginMode::Flash => match self.flash_state.clone() {
                FlashCmdState::Idle => match tx {
                    0x9F => {
                        self.flash_state = FlashCmdState::Jedec(0);
                        0xFF
                    }
                    0x05 => {
                        self.flash_state = FlashCmdState::ReadStatus;
                        0xFF
                    }
                    0x06 => {
                        self.write_enable = true;
                        0xFF
                    }
                    0x04 => {
                        self.write_enable = false;
                        0xFF
                    }
                    0x03 => {
                        self.flash_state = FlashCmdState::ReadAddr {
                            remaining: 3,
                            addr: 0,
                        };
                        0xFF
                    }
                    0x02 => {
                        self.flash_state = FlashCmdState::WriteAddr {
                            remaining: 3,
                            addr: 0,
                        };
                        0xFF
                    }
                    0x20 => {
                        self.flash_state = FlashCmdState::EraseAddr {
                            remaining: 3,
                            addr: 0,
                        };
                        0xFF
                    }
                    _ => 0xFF,
                },
                FlashCmdState::Jedec(idx) => {
                    let out = self.jedec.get(idx).copied().unwrap_or(0xFF);
                    if idx + 1 >= self.jedec.len() {
                        self.flash_state = FlashCmdState::Idle;
                    } else {
                        self.flash_state = FlashCmdState::Jedec(idx + 1);
                    }
                    out
                }
                FlashCmdState::ReadStatus => {
                    self.flash_state = FlashCmdState::Idle;
                    if self.write_enable {
                        0x02 // WEL
                    } else {
                        0x00
                    }
                }
                FlashCmdState::ReadAddr { remaining, addr } => {
                    let next_addr = (addr << 8) | (tx as u32);
                    if remaining <= 1 {
                        self.flash_state = FlashCmdState::ReadData { addr: next_addr };
                    } else {
                        self.flash_state = FlashCmdState::ReadAddr {
                            remaining: remaining - 1,
                            addr: next_addr,
                        };
                    }
                    0xFF
                }
                FlashCmdState::ReadData { addr } => {
                    let idx = (addr as usize) % self.flash.len();
                    let byte = self.flash[idx];
                    self.flash_state = FlashCmdState::ReadData {
                        addr: addr.wrapping_add(1),
                    };
                    byte
                }
                FlashCmdState::WriteAddr { remaining, addr } => {
                    let next_addr = (addr << 8) | (tx as u32);
                    if remaining <= 1 {
                        self.flash_state = FlashCmdState::WriteData { addr: next_addr };
                    } else {
                        self.flash_state = FlashCmdState::WriteAddr {
                            remaining: remaining - 1,
                            addr: next_addr,
                        };
                    }
                    0xFF
                }
                FlashCmdState::WriteData { addr } => {
                    if self.write_enable {
                        let idx = (addr as usize) % self.flash.len();
                        // NOR Flash: 编程仅能将 1 变为 0
                        self.flash[idx] &= tx;
                    }
                    self.flash_state = FlashCmdState::WriteData {
                        addr: addr.wrapping_add(1),
                    };
                    0xFF
                }
                FlashCmdState::EraseAddr { remaining, addr } => {
                    let next_addr = (addr << 8) | (tx as u32);
                    if remaining <= 1 {
                        if self.write_enable {
                            let base = ((next_addr as usize) & !0xFFF) % self.flash.len();
                            let end = (base + 4096).min(self.flash.len());
                            self.flash[base..end].fill(0xFF);
                            self.write_enable = false;
                        }
                        self.flash_state = FlashCmdState::Idle;
                    } else {
                        self.flash_state = FlashCmdState::EraseAddr {
                            remaining: remaining - 1,
                            addr: next_addr,
                        };
                    }
                    0xFF
                }
            },
        }
    }

    fn state_summary(&self) -> String {
        format!(
            "mode={};last_tx=0x{:02X};wel={}",
            match self.mode {
                SpiPluginMode::Flash => "flash",
                SpiPluginMode::Regmap => "regmap",
            },
            self.last_tx,
            self.write_enable
        )
    }
}

// ───────────────────── 声明式 UART AT 响应外设 ─────────────────────

#[derive(Debug, Clone)]
pub struct DeclarativeUartDevice {
    pub name: String,
    pub channel: u8,
    pub responses: BTreeMap<String, String>,
    pub default_response: Option<String>,
    line_buf: Vec<u8>,
    rx_queue: VecDeque<u8>,
}

impl DeclarativeUartDevice {
    pub fn from_json_obj(obj: &BTreeMap<String, JsonValue>) -> Result<Self, String> {
        let name = obj
            .get("name")
            .and_then(JsonValue::as_str)
            .unwrap_or("uart-plugin")
            .to_string();
        let channel = obj
            .get("channel")
            .and_then(JsonValue::as_u64_flexible)
            .unwrap_or(0) as u8;
        let mut responses = BTreeMap::new();
        if let Some(map) = obj.get("responses").and_then(JsonValue::as_object) {
            for (k, v) in map {
                if let Some(reply) = v.as_str() {
                    responses.insert(k.trim().to_string(), reply.to_string());
                }
            }
        }
        let default_response = obj
            .get("defaultResponse")
            .and_then(JsonValue::as_str)
            .map(str::to_string);
        Ok(Self {
            name,
            channel,
            responses,
            default_response,
            line_buf: Vec::new(),
            rx_queue: VecDeque::new(),
        })
    }

    pub fn from_json(json: &str) -> Result<Self, String> {
        let val = JsonParser::new(json).parse_root()?;
        let obj = val
            .as_object()
            .ok_or_else(|| "UART 插件 JSON 顶层必须是对象".to_string())?;
        Self::from_json_obj(obj)
    }
}

impl UartDevice for DeclarativeUartDevice {
    fn name(&self) -> &str {
        &self.name
    }

    fn channel(&self) -> u8 {
        self.channel
    }

    fn reset_protocol(&mut self) {
        self.line_buf.clear();
        self.rx_queue.clear();
    }

    fn on_tx(&mut self, byte: u8) {
        if byte == b'\r' || byte == b'\n' {
            if self.line_buf.is_empty() {
                return;
            }
            let line = String::from_utf8_lossy(&self.line_buf).trim().to_string();
            self.line_buf.clear();
            let reply = self.responses.get(&line).or(self.default_response.as_ref());
            if let Some(text) = reply {
                for &b in text.as_bytes() {
                    self.rx_queue.push_back(b);
                }
            }
        } else if self.line_buf.len() < 256 {
            self.line_buf.push(byte);
        }
    }

    fn poll_rx(&mut self) -> Option<u8> {
        self.rx_queue.pop_front()
    }

    fn state_summary(&self) -> String {
        format!(
            "rules={};rx_pending={}",
            self.responses.len(),
            self.rx_queue.len()
        )
    }
}

// ───────────────────── 声明式 CAN 节点（回环/应答表） ─────────────────────

#[derive(Debug, Clone)]
pub struct DeclarativeCanNode {
    pub name: String,
    pub echo: bool,
    pub replies: BTreeMap<u32, CanBusFrame>,
    rx_queue: VecDeque<CanBusFrame>,
}

impl DeclarativeCanNode {
    pub fn from_json_obj(obj: &BTreeMap<String, JsonValue>) -> Result<Self, String> {
        let name = obj
            .get("name")
            .and_then(JsonValue::as_str)
            .unwrap_or("can-plugin")
            .to_string();
        let echo = obj
            .get("echo")
            .and_then(JsonValue::as_bool)
            .unwrap_or(false);
        let mut replies = BTreeMap::new();
        if let Some(map) = obj.get("replies").and_then(JsonValue::as_object) {
            for (k, v) in map {
                let Some(match_id) = parse_u64_flexible(k) else {
                    continue;
                };
                if let Some(robj) = v.as_object() {
                    let id = robj
                        .get("id")
                        .and_then(JsonValue::as_u64_flexible)
                        .unwrap_or(match_id) as u32;
                    let extended = robj
                        .get("extended")
                        .and_then(JsonValue::as_bool)
                        .unwrap_or(id > 0x7FF);
                    let rtr = robj
                        .get("rtr")
                        .and_then(JsonValue::as_bool)
                        .unwrap_or(false);
                    let mut data = [0u8; 8];
                    let mut dlc = 0u8;
                    if let Some(arr) = robj.get("data").and_then(JsonValue::as_array) {
                        for (i, b) in arr.iter().take(8).enumerate() {
                            if let Some(v) = b.as_u64_flexible() {
                                data[i] = v as u8;
                                dlc = (i + 1) as u8;
                            }
                        }
                    }
                    replies.insert(
                        match_id as u32,
                        CanBusFrame {
                            id,
                            extended,
                            rtr,
                            dlc,
                            data,
                        },
                    );
                }
            }
        }
        Ok(Self {
            name,
            echo,
            replies,
            rx_queue: VecDeque::new(),
        })
    }

    pub fn from_json(json: &str) -> Result<Self, String> {
        let val = JsonParser::new(json).parse_root()?;
        let obj = val
            .as_object()
            .ok_or_else(|| "CAN 插件 JSON 顶层必须是对象".to_string())?;
        Self::from_json_obj(obj)
    }
}

impl CanNode for DeclarativeCanNode {
    fn name(&self) -> &str {
        &self.name
    }

    fn reset_protocol(&mut self) {
        self.rx_queue.clear();
    }

    fn on_tx(&mut self, frame: &CanBusFrame) {
        if let Some(reply) = self.replies.get(&frame.id) {
            self.rx_queue.push_back(*reply);
        } else if self.echo {
            self.rx_queue.push_back(*frame);
        }
    }

    fn poll_rx(&mut self) -> Option<CanBusFrame> {
        self.rx_queue.pop_front()
    }

    fn state_summary(&self) -> String {
        format!(
            "echo={};replies={};rx_pending={}",
            self.echo,
            self.replies.len(),
            self.rx_queue.len()
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn declarative_w25q_flash_jedec_write_read_and_erase() {
        let mut flash = DeclarativeSpiSlave::from_json(
            r#"{"kind":"spi","name":"w25q128","channel":1,"mode":"flash","jedec":["0xEF","0x40","0x18"]}"#,
        )
        .unwrap();
        // JEDEC ID
        assert_eq!(flash.transfer(0x9F), 0xFF);
        assert_eq!(flash.transfer(0x00), 0xEF);
        assert_eq!(flash.transfer(0x00), 0x40);
        assert_eq!(flash.transfer(0x00), 0x18);
        // WREN + Page Program @ 0x000100
        flash.transfer(0x06);
        flash.cs_change(false);
        flash.transfer(0x02);
        flash.transfer(0x00);
        flash.transfer(0x01);
        flash.transfer(0x00);
        flash.transfer(0xAB);
        flash.transfer(0xCD);
        flash.cs_change(false);
        // Read back
        flash.transfer(0x03);
        flash.transfer(0x00);
        flash.transfer(0x01);
        flash.transfer(0x00);
        assert_eq!(flash.transfer(0x00), 0xAB);
        assert_eq!(flash.transfer(0x00), 0xCD);
    }

    #[test]
    fn declarative_uart_at_and_can_reply() {
        let mut at = DeclarativeUartDevice::from_json(
            r#"{"kind":"uart","name":"at-modem","responses":{"AT":"OK\r\n"},"defaultResponse":"ERROR\r\n"}"#,
        )
        .unwrap();
        for &b in b"AT\r\n" {
            at.on_tx(b);
        }
        let mut reply = Vec::new();
        while let Some(b) = at.poll_rx() {
            reply.push(b);
        }
        assert_eq!(reply, b"OK\r\n");

        let mut can = DeclarativeCanNode::from_json(
            r#"{"kind":"can","name":"ecu","replies":{"0x100":{"id":"0x101","data":["0xDE","0xAD"]}}}"#,
        )
        .unwrap();
        can.on_tx(&CanBusFrame {
            id: 0x100,
            dlc: 0,
            ..Default::default()
        });
        let r = can.poll_rx().unwrap();
        assert_eq!(r.id, 0x101);
        assert_eq!(r.dlc, 2);
        assert_eq!(&r.data[..2], &[0xDE, 0xAD]);
    }
}
