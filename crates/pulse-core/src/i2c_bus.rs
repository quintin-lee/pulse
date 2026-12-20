//! 32 位硬件 I2C 外设共享虚拟从机总线（零外部依赖 / `no_std` 友好）。
//!
//! 目前内置两类经典 I2C 器件，供 STM32 `I2C1` 与 ESP32-C3 `I2C0` 进行真实双向读写：
//! - **AT24C02**（7-bit 地址 `0x50`）：256B 非易失 EEPROM，支持 8 字节页回卷写与跨 MCU 复位持久化；
//! - **LM75**（7-bit 地址 `0x48`）：9-bit 左对齐二补码温度传感器（默认 +25.0°C，支持正负温度及配置/阈值寄存器）。

/// AT24C02 256B I2C EEPROM（7-bit 地址默认 0x50）
#[derive(Debug, Clone)]
pub struct At24c02Slave {
    pub addr7: u8,
    pub mem: [u8; 256],
    pub cursor: u8,
    expect_mem_addr: bool,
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
            mem: [0xFF; 256],
            cursor: 0,
            expect_mem_addr: false,
        }
    }

    /// 复位协议握手状态（保留 EEPROM 存储内容以模拟掉电不丢失）
    pub fn reset_protocol(&mut self) {
        self.expect_mem_addr = false;
    }

    pub fn begin_write(&mut self) {
        self.expect_mem_addr = true;
    }

    pub fn write_byte(&mut self, byte: u8) {
        if self.expect_mem_addr {
            self.cursor = byte;
            self.expect_mem_addr = false;
        } else {
            self.mem[self.cursor as usize] = byte;
            // AT24C02 8 字节页内回卷
            self.cursor = (self.cursor & 0xF8) | ((self.cursor.wrapping_add(1)) & 0x07);
        }
    }

    pub fn read_byte(&mut self) -> u8 {
        let v = self.mem[self.cursor as usize];
        self.cursor = self.cursor.wrapping_add(1);
        v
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

/// 32 位外设共享 I2C 从机总线
#[derive(Debug, Clone, Default)]
pub struct I2cSlaveBus {
    pub eeprom: At24c02Slave,
    pub temp_sensor: Lm75Slave,
}

impl I2cSlaveBus {
    pub fn reset_protocol(&mut self) {
        self.eeprom.reset_protocol();
        self.temp_sensor.reset_protocol();
    }

    pub fn begin_write(&mut self, addr7: u16) {
        let a = addr7 as u8;
        if a == self.eeprom.addr7 {
            self.eeprom.begin_write();
        } else if a == self.temp_sensor.addr7 {
            self.temp_sensor.begin_write();
        }
    }

    pub fn write_byte(&mut self, addr7: u16, byte: u8) {
        let a = addr7 as u8;
        if a == self.eeprom.addr7 {
            self.eeprom.write_byte(byte);
        } else if a == self.temp_sensor.addr7 {
            self.temp_sensor.write_byte(byte);
        }
    }

    pub fn begin_read(&mut self, addr7: u16) {
        let a = addr7 as u8;
        if a == self.eeprom.addr7 {
            self.eeprom.reset_protocol();
        } else if a == self.temp_sensor.addr7 {
            self.temp_sensor.begin_read();
        }
    }

    pub fn read_byte(&mut self, addr7: u16) -> u8 {
        let a = addr7 as u8;
        if a == self.eeprom.addr7 {
            self.eeprom.read_byte()
        } else if a == self.temp_sensor.addr7 {
            self.temp_sensor.read_byte()
        } else {
            0xFF
        }
    }

    pub fn set_device_param(&mut self, key: &str, value: f64) {
        match key {
            "temp_mc" => self.temp_sensor.temp_mc = value.round() as i32,
            "clear" if value > 0.0 => self.eeprom.mem.fill(0xFF),
            _ => {}
        }
    }

    pub fn state_summary(&self) -> String {
        let non_ff = self.eeprom.mem.iter().filter(|&&b| b != 0xFF).count();
        format!(
            "temp_mc={};eeprom_non_ff={non_ff};at24_addr=0x{:02X};lm75_addr=0x{:02X}",
            self.temp_sensor.temp_mc, self.eeprom.addr7, self.temp_sensor.addr7
        )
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
        assert_eq!(bus.eeprom.mem[0x06], 0xAA);
        assert_eq!(bus.eeprom.mem[0x07], 0xBB);
        assert_eq!(bus.eeprom.mem[0x00], 0xCC);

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
}
