//! 32 位硬件 I2C 外设共享虚拟从机总线（零外部依赖 / WASM 友好）。
//!
//! 目前内置两类经典 I2C 器件，供 STM32 `I2C1` 与 ESP32-C3 `I2C0` 进行真实双向读写：
//! - **AT24C02**（7-bit 地址 `0x50`）：256B 非易失 EEPROM，支持 8 字节页回卷写与跨 MCU 复位持久化；
//! - **LM75**（7-bit 地址 `0x48`）：9-bit 左对齐二补码温度传感器（默认 +25.0°C，支持正负温度及配置/阈值寄存器）。

use crate::at24c02::At24c02Core;

/// AT24C02 256B I2C EEPROM（7-bit 地址默认 0x50）
#[derive(Debug, Clone)]
pub struct At24c02Slave {
    pub addr7: u8,
    pub core: At24c02Core,
}

impl Default for At24c02Slave {
    fn default() -> Self {
        Self::new(0x50)
    }
}

impl At24c02Slave {
    pub fn new(addr7: u8) -> Self {
        Self {
            addr7,
            core: At24c02Core::new(),
        }
    }

    /// 复位协议握手状态（保留 EEPROM 存储内容以模拟掉电不丢失）
    pub fn reset_protocol(&mut self) {
        self.core.reset_protocol();
    }

    pub fn begin_write(&mut self) {
        self.core.begin_write();
    }

    pub fn write_byte(&mut self, byte: u8) {
        self.core.write_byte(byte);
    }

    pub fn read_byte(&mut self) -> u8 {
        self.core.read_byte()
    }
}

/// LM75 数字温度传感器（7-bit 地址默认 0x48，精度 0.5°C）
#[derive(Debug, Clone)]
pub struct Lm75Slave {
    pub addr7: u8,
    pub temp_mc: i32,
    pub pointer: u8,
    pub config: u8,
    pub thyst_raw: u16,
    pub tos_raw: u16,
    write_idx: u8,
    read_phase: u8,
}

impl Default for Lm75Slave {
    fn default() -> Self {
        Self::new(0x48)
    }
}

impl Lm75Slave {
    pub fn new(addr7: u8) -> Self {
        Self {
            addr7,
            temp_mc: 25_000,
            pointer: 0,
            config: 0,
            thyst_raw: 0x4B00, // +75.0°C
            tos_raw: 0x5000,   // +80.0°C
            write_idx: 0,
            read_phase: 0,
        }
    }

    pub fn reset_protocol(&mut self) {
        self.write_idx = 0;
        self.read_phase = 0;
    }

    pub fn begin_write(&mut self) {
        self.write_idx = 0;
    }

    pub fn write_byte(&mut self, byte: u8) {
        match (self.write_idx, self.pointer) {
            (0, _) => self.pointer = byte & 0x03,
            (1, 1) => self.config = byte,
            (1, 2) => self.thyst_raw = (self.thyst_raw & 0x00FF) | ((byte as u16) << 8),
            (2, 2) => self.thyst_raw = (self.thyst_raw & 0xFF00) | (byte as u16),
            (1, 3) => self.tos_raw = (self.tos_raw & 0x00FF) | ((byte as u16) << 8),
            (2, 3) => self.tos_raw = (self.tos_raw & 0xFF00) | (byte as u16),
            _ => {}
        }
        self.write_idx = self.write_idx.saturating_add(1);
    }

    pub fn begin_read(&mut self) {
        self.read_phase = 0;
    }

    /// 9-bit 左对齐二补码温度寄存器编码（LSB = 0.5°C，bit7..15 有效）
    pub fn raw_temp_reg(&self) -> u16 {
        let half_c = (self.temp_mc * 2) / 1000;
        ((half_c as i16) << 7) as u16
    }

    pub fn read_byte(&mut self) -> u8 {
        if self.pointer == 1 {
            return self.config;
        }
        let raw = match self.pointer {
            2 => self.thyst_raw,
            3 => self.tos_raw,
            _ => self.raw_temp_reg(),
        };
        let b = if self.read_phase == 0 {
            (raw >> 8) as u8
        } else {
            (raw & 0xFF) as u8
        };
        self.read_phase ^= 1;
        b
    }
}

/// CST816S I2C 电容触摸屏控制器（7-bit 地址默认 0x15）
///
/// 寄存器映射（支持从任意偏移连续读出）：
/// - `0x01`: GestureID (0x00=无, 0x05=单指触控)
/// - `0x02`: FingerNum (0 或 1)
/// - `0x03`: EventFlag[7:6] (0=按下, 1=抬起) | XposH[3:0]
/// - `0x04`: XposL[7:0]
/// - `0x05`: YposH[3:0]
/// - `0x06`: YposL[7:0]
/// - `0xA7`: ChipID (`0xB5`)
#[derive(Debug, Clone)]
pub struct Cst816sSlave {
    pub addr7: u8,
    pub pressed: bool,
    pub x: u16,
    pub y: u16,
    /// 锁存尚未被固件读走的短点击，防止同帧内按下+抬起导致固件漏读
    pending_tap: Option<(u16, u16)>,
    pub reg_ptr: u8,
}

impl Default for Cst816sSlave {
    fn default() -> Self {
        Self::new(0x15)
    }
}

impl Cst816sSlave {
    pub fn new(addr7: u8) -> Self {
        Self {
            addr7,
            pressed: false,
            x: 0,
            y: 0,
            pending_tap: None,
            reg_ptr: 0x01,
        }
    }

    pub fn reset_protocol(&mut self) {
        self.reg_ptr = 0x01;
    }

    pub fn set_touch(&mut self, pressed: bool, x: u16, y: u16) {
        let cx = x & 0x0FFF;
        let cy = y & 0x0FFF;
        let was_pressed = self.pressed;
        self.pressed = pressed;
        if pressed {
            self.x = cx;
            self.y = cy;
            if !was_pressed || self.pending_tap.is_some() {
                self.pending_tap = Some((cx, cy));
            }
        } else if self.pending_tap.is_none() {
            self.x = cx;
            self.y = cy;
        }
    }

    pub fn write_byte(&mut self, byte: u8) {
        self.reg_ptr = byte;
    }

    pub fn read_byte(&mut self) -> u8 {
        let (active, rx, ry) = if self.pressed {
            (true, self.x, self.y)
        } else if let Some((px, py)) = self.pending_tap {
            (true, px, py)
        } else {
            (false, self.x, self.y)
        };
        let cur_reg = self.reg_ptr;
        let val = match cur_reg {
            0x01 => u8::from(active) * 0x05,
            0x02 => u8::from(active),
            0x03 => {
                let ev = if active { 0x00 } else { 0x40 };
                ev | (((rx >> 8) as u8) & 0x0F)
            }
            0x04 => (rx & 0xFF) as u8,
            0x05 => ((ry >> 8) as u8) & 0x0F,
            0x06 => (ry & 0xFF) as u8,
            0xA7 => 0xB5,
            _ => 0x00,
        };
        if cur_reg == 0x06 {
            self.pending_tap = None;
        }
        self.reg_ptr = cur_reg.wrapping_add(1);
        val
    }
}

/// 开放 I2C 从机外设 Trait：供声明式寄存器表外设及原生 C-ABI 动态库插件实现。
pub trait I2cSlave: Send {
    fn name(&self) -> &str;
    fn addr7(&self) -> u8;
    fn reset_protocol(&mut self);
    fn begin_write(&mut self) {}
    fn write_byte(&mut self, byte: u8);
    fn begin_read(&mut self) {}
    fn read_byte(&mut self) -> u8;
    fn set_param(&mut self, _key: &str, _value: f64) -> bool {
        false
    }
    fn state_summary(&self) -> String {
        String::new()
    }
}

/// 32 位外设共享 I2C 从机总线
#[derive(Default)]
pub struct I2cSlaveBus {
    pub eeprom: At24c02Slave,
    pub temp_sensor: Lm75Slave,
    pub touch: Cst816sSlave,
    /// 运行时动态挂载的 I2C 从机插件（优先按 `addr7` 匹配，可覆盖内置地址）
    pub plugins: Vec<Box<dyn I2cSlave>>,
}

impl std::fmt::Debug for I2cSlaveBus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let plugin_list: Vec<String> = self
            .plugins
            .iter()
            .map(|p| format!("{}@0x{:02X}", p.name(), p.addr7()))
            .collect();
        f.debug_struct("I2cSlaveBus")
            .field("eeprom", &self.eeprom)
            .field("temp_sensor", &self.temp_sensor)
            .field("touch", &self.touch)
            .field("plugins", &plugin_list)
            .finish()
    }
}

impl I2cSlaveBus {
    /// 挂载一个 I2C 从机插件（若已存在相同 7-bit 地址插件则替换并返回原索引）
    pub fn attach_slave(&mut self, slave: Box<dyn I2cSlave>) -> usize {
        let target = slave.addr7() & 0x7F;
        if let Some(idx) = self
            .plugins
            .iter()
            .position(|p| (p.addr7() & 0x7F) == target)
        {
            self.plugins[idx] = slave;
            return idx;
        }
        let idx = self.plugins.len();
        self.plugins.push(slave);
        idx
    }

    pub fn clear_plugins(&mut self) {
        self.plugins.clear();
    }

    pub fn plugin_count(&self) -> usize {
        self.plugins.len()
    }

    pub fn plugin_summaries(&self) -> Vec<(String, u8)> {
        self.plugins
            .iter()
            .map(|p| (p.name().to_string(), p.addr7()))
            .collect()
    }

    /// 解析 `spec` 中的 `i2c-plugin ...` 行替换当前声明式插件集合
    pub fn replace_plugins_from_spec(&mut self, spec: &str) {
        self.plugins.clear();
        for line in spec.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            if trimmed
                .split_whitespace()
                .next()
                .is_some_and(|k| k.eq_ignore_ascii_case("i2c-plugin"))
            {
                if let Ok(dev) = crate::plugin::DeclarativeI2cSlave::from_spec_line(trimmed) {
                    self.attach_slave(Box::new(dev));
                }
            }
        }
    }

    pub fn reset_protocol(&mut self) {
        self.eeprom.reset_protocol();
        self.temp_sensor.reset_protocol();
        self.touch.reset_protocol();
        for p in &mut self.plugins {
            p.reset_protocol();
        }
    }

    pub fn has_slave(&self, addr7: u16) -> bool {
        let a = (addr7 as u8) & 0x7F;
        self.plugins.iter().any(|p| (p.addr7() & 0x7F) == a)
            || a == self.eeprom.addr7
            || a == self.temp_sensor.addr7
            || a == self.touch.addr7
    }

    pub fn begin_write(&mut self, addr7: u16) {
        let a = (addr7 as u8) & 0x7F;
        if let Some(p) = self.plugins.iter_mut().find(|p| (p.addr7() & 0x7F) == a) {
            p.begin_write();
            return;
        }
        if a == self.eeprom.addr7 {
            self.eeprom.begin_write();
        } else if a == self.temp_sensor.addr7 {
            self.temp_sensor.begin_write();
        } else if a == self.touch.addr7 {
            self.touch.reset_protocol();
        }
    }

    pub fn write_byte(&mut self, addr7: u16, byte: u8) {
        let a = (addr7 as u8) & 0x7F;
        if let Some(p) = self.plugins.iter_mut().find(|p| (p.addr7() & 0x7F) == a) {
            p.write_byte(byte);
            return;
        }
        if a == self.eeprom.addr7 {
            self.eeprom.write_byte(byte);
        } else if a == self.temp_sensor.addr7 {
            self.temp_sensor.write_byte(byte);
        } else if a == self.touch.addr7 {
            self.touch.write_byte(byte);
        }
    }

    pub fn begin_read(&mut self, addr7: u16) {
        let a = (addr7 as u8) & 0x7F;
        if let Some(p) = self.plugins.iter_mut().find(|p| (p.addr7() & 0x7F) == a) {
            p.begin_read();
            return;
        }
        if a == self.eeprom.addr7 {
            self.eeprom.reset_protocol();
        } else if a == self.temp_sensor.addr7 {
            self.temp_sensor.begin_read();
        }
    }

    pub fn read_byte(&mut self, addr7: u16) -> u8 {
        let a = (addr7 as u8) & 0x7F;
        if let Some(p) = self.plugins.iter_mut().find(|p| (p.addr7() & 0x7F) == a) {
            return p.read_byte();
        }
        if a == self.eeprom.addr7 {
            self.eeprom.read_byte()
        } else if a == self.temp_sensor.addr7 {
            self.temp_sensor.read_byte()
        } else if a == self.touch.addr7 {
            self.touch.read_byte()
        } else {
            0xFF
        }
    }

    pub fn set_device_param(&mut self, key: &str, value: f64) {
        let mut handled = false;
        for p in &mut self.plugins {
            if p.set_param(key, value) {
                handled = true;
            }
        }
        if handled {
            return;
        }
        match key {
            "temp_mc" => self.temp_sensor.temp_mc = value.round() as i32,
            "clear" if value > 0.0 => self.eeprom.core.clear(),
            "touch_packed" => {
                let raw = value.max(0.0).round() as u32;
                let pressed = ((raw >> 24) & 1) != 0;
                let x = ((raw >> 12) & 0x0FFF) as u16;
                let y = (raw & 0x0FFF) as u16;
                self.touch.set_touch(pressed, x, y);
            }
            _ => {}
        }
    }

    pub fn state_summary(&self) -> String {
        let non_ff = self.eeprom.core.mem.iter().filter(|&&b| b != 0xFF).count();
        let mut summary = format!(
            "temp_mc={};eeprom_non_ff={non_ff};at24_addr=0x{:02X};lm75_addr=0x{:02X};touch={},({},{})",
            self.temp_sensor.temp_mc,
            self.eeprom.addr7,
            self.temp_sensor.addr7,
            u8::from(self.touch.pressed),
            self.touch.x,
            self.touch.y
        );
        if !self.plugins.is_empty() {
            summary.push_str(";plugins=[");
            for (i, p) in self.plugins.iter().enumerate() {
                if i > 0 {
                    summary.push(',');
                }
                summary.push_str(&format!(
                    "{}@0x{:02X}:{}",
                    p.name(),
                    p.addr7(),
                    p.state_summary()
                ));
            }
            summary.push(']');
        }
        summary
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn at24c02_write_page_wrap_and_non_volatile_read() {
        let mut bus = I2cSlaveBus::default();
        // Page write starting at 0x06 -> writes 0x06, 0x07, wraps to 0x00
        bus.begin_write(0x50);
        bus.write_byte(0x50, 0x06);
        bus.write_byte(0x50, 0xAA);
        bus.write_byte(0x50, 0xBB);
        bus.write_byte(0x50, 0xCC);
        assert_eq!(bus.eeprom.core.mem[0x06], 0xAA);
        assert_eq!(bus.eeprom.core.mem[0x07], 0xBB);
        assert_eq!(bus.eeprom.core.mem[0x00], 0xCC);

        // Protocol reset preserves EEPROM bytes
        bus.reset_protocol();
        bus.begin_write(0x50);
        bus.write_byte(0x50, 0x06);
        bus.begin_read(0x50);
        assert_eq!(bus.read_byte(0x50), 0xAA);
        assert_eq!(bus.read_byte(0x50), 0xBB);
    }

    #[test]
    fn lm75_positive_and_negative_temperature_readback() {
        let mut bus = I2cSlaveBus::default();
        bus.temp_sensor.temp_mc = 25_500;
        bus.begin_write(0x48);
        bus.write_byte(0x48, 0x00); // select Temp pointer
        bus.begin_read(0x48);
        let msb = bus.read_byte(0x48);
        let lsb = bus.read_byte(0x48);
        assert_eq!(((msb as u16) << 8) | (lsb as u16), 0x1980);

        bus.temp_sensor.temp_mc = -10_500;
        bus.begin_read(0x48);
        let msb = bus.read_byte(0x48);
        let lsb = bus.read_byte(0x48);
        assert_eq!(((msb as u16) << 8) | (lsb as u16), 0xF580);
    }

    #[test]
    fn cst816s_touch_readback_and_packed_param() {
        let mut bus = I2cSlaveBus::default();
        // pressed=1, x=180, y=210
        let packed = (1u32 << 24) | (180u32 << 12) | 210u32;
        bus.set_device_param("touch_packed", packed as f64);

        bus.begin_write(0x15);
        bus.write_byte(0x15, 0x01); // GestureID
        bus.begin_read(0x15);
        let gesture = bus.read_byte(0x15);
        let fingers = bus.read_byte(0x15);
        let xh = bus.read_byte(0x15);
        let xl = bus.read_byte(0x15);
        let yh = bus.read_byte(0x15);
        let yl = bus.read_byte(0x15);

        assert_eq!(gesture, 0x05);
        assert_eq!(fingers, 1);
        assert_eq!((((xh & 0x0F) as u16) << 8) | xl as u16, 180);
        assert_eq!((((yh & 0x0F) as u16) << 8) | yl as u16, 210);

        bus.begin_write(0x15);
        bus.write_byte(0x15, 0xA7);
        bus.begin_read(0x15);
        assert_eq!(bus.read_byte(0x15), 0xB5);
    }

    #[test]
    fn cst816s_hold_read_release_has_no_phantom_touch() {
        let mut touch = Cst816sSlave::default();
        touch.set_touch(true, 100, 120);
        touch.write_byte(0x01);
        assert_eq!(touch.read_byte(), 0x05); // GestureID
        assert_eq!(touch.read_byte(), 1); // FingerNum
        let _ = (
            touch.read_byte(),
            touch.read_byte(),
            touch.read_byte(),
            touch.read_byte(),
        );
        // Move while held after tap was already consumed should not re-arm pending_tap.
        touch.set_touch(true, 105, 125);
        touch.set_touch(false, 105, 125);
        touch.write_byte(0x01);
        assert_eq!(touch.read_byte(), 0x00);
        assert_eq!(touch.read_byte(), 0);
    }
}
