//! AT24C02 256B I2C EEPROM 共享核心存储状态机（零外部依赖 / `no_std` 友好）。
//!
//! 物理层（8051 引脚 bit-bang `bus::At24c02` 与 32 位硬件 I2C 事务 `i2c_bus::At24c02Slave`）
//! 统一委托本模块处理地址锁存、8 字节页内回卷写、顺序读、擦除与十六进制状态导出。

use core::fmt::Write as _;

#[derive(Debug, Clone)]
pub struct At24c02Core {
    pub mem: [u8; 256],
    pub cursor: u8,
    expect_mem_addr: bool,
}

impl Default for At24c02Core {
    fn default() -> Self {
        Self::new()
    }
}

impl At24c02Core {
    pub const fn new() -> Self {
        Self {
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

    pub fn set_cursor(&mut self, addr: u8) {
        self.cursor = addr;
        self.expect_mem_addr = false;
    }

    pub fn write_byte(&mut self, byte: u8) {
        if self.expect_mem_addr {
            self.cursor = byte;
            self.expect_mem_addr = false;
        } else {
            self.write_data_byte(byte);
        }
    }

    /// 直接写入数据字节并执行 8 字节页内回卷
    pub fn write_data_byte(&mut self, byte: u8) {
        self.mem[self.cursor as usize] = byte;
        self.cursor = (self.cursor & 0xF8) | ((self.cursor.wrapping_add(1)) & 0x07);
    }

    pub fn read_byte(&mut self) -> u8 {
        let v = self.mem[self.cursor as usize];
        self.cursor = self.cursor.wrapping_add(1);
        v
    }

    pub fn clear(&mut self) {
        self.mem.fill(0xFF);
    }

    pub fn push_mem_hex(&self, out: &mut String) {
        for b in &self.mem {
            let _ = write!(out, "{b:02X}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_wrap_write_and_sequential_read() {
        let mut core = At24c02Core::new();
        core.begin_write();
        core.write_byte(0x06); // page 0, offset 6
        core.write_byte(0x11); // 0x06
        core.write_byte(0x22); // 0x07
        core.write_byte(0x33); // wraps to 0x00

        core.reset_protocol();
        core.set_cursor(0x00);
        assert_eq!(core.read_byte(), 0x33);
        core.set_cursor(0x06);
        assert_eq!(core.read_byte(), 0x11);
        assert_eq!(core.read_byte(), 0x22);
        assert_eq!(core.read_byte(), 0xFF);

        core.clear();
        assert_eq!(core.mem[0x00], 0xFF);
    }
}
