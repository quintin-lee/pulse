use pulse_core::events::{EventKind, EventV2};

use super::Esp32C3Peripherals;

impl Esp32C3Peripherals {
    pub fn inject_spi2_rx(&mut self, byte: u8) {
        if self.spi2_rx_fifo.len() < 128 {
            self.spi2_rx_fifo.push_back(byte);
        }
    }

    pub fn take_gdma_tx_pending(&mut self) -> Option<u32> {
        self.gdma_tx_pending.take()
    }

    pub(super) fn peek_uart0(&self, off: u32) -> u32 {
        match off {
            0x00 => self.uart0_rx.front().copied().unwrap_or(0) as u32,
            0x04 => self.uart0_int_raw,
            0x08 => self.uart0_int_raw & self.uart0_int_ena,
            0x0C => self.uart0_int_ena,
            0x14 => self.uart0_clkdiv,
            0x1C => (self.uart0_rx.len() as u32) & 0xFF,
            0x20 => self.uart0_conf0,
            _ => 0,
        }
    }

    pub(super) fn write_uart0(&mut self, off: u32, val: u32, cyc_off: u32) {
        match off {
            0x00 => {
                let b = (val & 0xFF) as u8;
                self.push_event(EventV2 {
                    cycle_offset: cyc_off,
                    kind: EventKind::UartTx,
                    channel: 0,
                    pin_or_sub: 0,
                    value: b as u32,
                });
                if !self.uart_plugins.is_empty() {
                    let mut rx_pending = Vec::new();
                    for dev in &mut self.uart_plugins {
                        let ch = dev.channel();
                        if ch == 0 || ch == 1 {
                            dev.on_tx(b);
                            while let Some(rb) = dev.poll_rx() {
                                rx_pending.push(rb);
                            }
                        }
                    }
                    for rb in rx_pending {
                        if self.uart0_rx.len() < 256 {
                            self.uart0_rx.push_back(rb);
                            self.uart0_int_raw |= 1;
                        }
                    }
                }
            }
            0x0C => self.uart0_int_ena = val,
            0x10 => self.uart0_int_raw &= !val,
            0x14 => self.uart0_clkdiv = val,
            0x20 => self.uart0_conf0 = val,
            _ => {}
        }
    }

    pub(super) fn peek_uart1(&self, off: u32) -> u32 {
        match off {
            0x00 => self.uart1_rx.front().copied().unwrap_or(0) as u32,
            0x04 => self.uart1_int_raw,
            0x08 => self.uart1_int_raw & self.uart1_int_ena,
            0x0C => self.uart1_int_ena,
            0x1C => (self.uart1_rx.len() as u32) & 0x3FF,
            _ => 0,
        }
    }

    pub(super) fn write_uart1(&mut self, off: u32, val: u32, cyc_off: u32) {
        match off {
            0x00 => {
                self.push_event(EventV2 {
                    cycle_offset: cyc_off,
                    kind: EventKind::UartTx,
                    channel: 2,
                    pin_or_sub: 0,
                    value: val & 0xFF,
                });
                self.uart1_int_raw |= 1 << 14;
            }
            0x0C => self.uart1_int_ena = val,
            0x10 => self.uart1_int_raw &= !val,
            _ => {}
        }
    }

    pub(super) fn peek_usb_jtag(&self, off: u32) -> u32 {
        match off {
            0x00 => self.usb_jtag_rx.front().copied().unwrap_or(0) as u32,
            0x04 => {
                let rx_avail = if self.usb_jtag_rx.is_empty() {
                    0
                } else {
                    1 << 2
                };
                0x02 | rx_avail
            }
            0x08 => self.usb_jtag_int_raw,
            0x0C => self.usb_jtag_int_raw & self.usb_jtag_int_ena,
            0x10 => self.usb_jtag_int_ena,
            _ => 0,
        }
    }

    pub(super) fn write_usb_jtag(&mut self, off: u32, val: u32, cyc_off: u32) {
        match off {
            0x00 => {
                self.push_event(EventV2 {
                    cycle_offset: cyc_off,
                    kind: EventKind::UartTx,
                    channel: 1,
                    pin_or_sub: 0,
                    value: val & 0xFF,
                });
            }
            0x10 => self.usb_jtag_int_ena = val,
            0x14 => self.usb_jtag_int_raw &= !val,
            _ => {}
        }
    }

    pub(super) fn peek_i2c0(&self, off: u32) -> u32 {
        match off {
            0x04 => self.i2c0_ctr,
            0x08 => {
                0x0000_0004
                    | (((self.i2c0_rx_fifo.len() as u32) & 0x3F) << 8)
                    | (((self.i2c0_fifo.len() as u32) & 0x3F) << 18)
            }
            0x1C => self
                .i2c0_rx_fifo
                .front()
                .or_else(|| self.i2c0_fifo.front())
                .copied()
                .unwrap_or(0) as u32,
            off @ 0x58..=0x74 => self.i2c0_cmd[((off - 0x58) / 4) as usize],
            0xF8 => self.i2c0_target_addr as u32,
            _ => 0,
        }
    }

    pub(super) fn write_i2c0(&mut self, off: u32, val: u32, cyc_off: u32) {
        match off {
            0x04 => {
                self.i2c0_ctr = val;
                // TRANS_START (bit 5): flush queued TX FIFO and execute READ commands against I2cSlaveBus
                if (val & (1 << 5)) != 0 {
                    let target = self.i2c0_target_addr;
                    if !self.i2c0_fifo.is_empty() {
                        self.i2c0_bus.begin_write(target);
                        let mut first_in_tx = true;
                        while let Some(byte) = self.i2c0_fifo.pop_front() {
                            self.i2c0_bus.write_byte(target, byte);
                            let payload = if first_in_tx {
                                first_in_tx = false;
                                (byte as u32) | 0x100
                            } else {
                                byte as u32
                            };
                            self.push_event(EventV2 {
                                cycle_offset: cyc_off,
                                kind: EventKind::I2cTx,
                                channel: 0,
                                pin_or_sub: target,
                                value: payload,
                            });
                        }
                    }
                    let mut read_started = false;
                    for cmd in &mut self.i2c0_cmd {
                        if *cmd == 0 {
                            continue;
                        }
                        let opcode = (*cmd >> 11) & 0x07;
                        if opcode == 3 {
                            let count = (*cmd & 0xFF) as usize;
                            if !read_started {
                                self.i2c0_bus.begin_read(target);
                                read_started = true;
                            }
                            for _ in 0..count {
                                if self.i2c0_rx_fifo.len() < 32 {
                                    let b = self.i2c0_bus.read_byte(target);
                                    self.i2c0_rx_fifo.push_back(b);
                                }
                            }
                        }
                        *cmd |= 1 << 31; // COMMAND_DONE
                    }
                }
            }
            0x1C => {
                let b = (val & 0xFF) as u8;
                if self.i2c0_fifo.len() < 32 {
                    self.i2c0_fifo.push_back(b);
                }
            }
            off @ 0x58..=0x74 => {
                self.i2c0_cmd[((off - 0x58) / 4) as usize] = val;
            }
            0xF8 => {
                self.i2c0_target_addr = (val & 0x7F) as u16;
            }
            _ => {}
        }
    }

    pub(super) fn peek_spi2(&self, off: u32) -> u32 {
        match off {
            0x000 => self.spi2_cmd,
            0x004 => self.spi2_addr,
            0x008 => self.spi2_ctrl,
            0x00C => self.spi2_clock,
            0x010 => self.spi2_user,
            0x014 => self.spi2_user1,
            0x018 => self.spi2_user2,
            0x01C => self.spi2_ms_dlen,
            0x020 => self.spi2_misc,
            0x034 => self.spi2_int_ena,
            0x03C => self.spi2_int_raw,
            0x040 => self.spi2_int_raw & self.spi2_int_ena,
            off @ 0x098..=0x0D4 => self.spi2_w[((off - 0x098) / 4) as usize],
            _ => 0,
        }
    }

    pub(super) fn write_spi2(&mut self, off: u32, val: u32, cyc_off: u32) {
        match off {
            0x000 => {
                self.spi2_cmd = val & !(1 << 24);
                if (val & (1 << 24)) != 0 {
                    self.execute_spi2_transfer(cyc_off);
                }
            }
            0x004 => self.spi2_addr = val,
            0x008 => self.spi2_ctrl = val,
            0x00C => self.spi2_clock = val,
            0x010 => self.spi2_user = val,
            0x014 => self.spi2_user1 = val,
            0x018 => self.spi2_user2 = val,
            0x01C => self.spi2_ms_dlen = val,
            0x020 => self.spi2_misc = val,
            0x034 => self.spi2_int_ena = val,
            0x038 => {
                self.spi2_int_raw &= !val;
                if (self.spi2_int_raw & (1 << 12)) == 0 {
                    self.pending_src_mask &= !(1u64 << 19);
                }
            }
            off @ 0x098..=0x0D4 => {
                self.spi2_w[((off - 0x098) / 4) as usize] = val;
            }
            _ => {}
        }
    }

    pub(super) fn peek_gdma(&self, off: u32) -> u32 {
        match off {
            0x00 => self.gdma_int_raw,
            0x60 => self.gdma_out_conf0,
            0x80 => self.gdma_out_link,
            0xA0 => self.gdma_out_peri_sel,
            _ => 0,
        }
    }

    pub(super) fn write_gdma(&mut self, off: u32, val: u32) {
        match off {
            0x0C => self.gdma_int_raw &= !val,
            0x60 => self.gdma_out_conf0 = val,
            0x80 => {
                self.gdma_out_link = val;
                if (val & (1 << 29)) != 0 {
                    // OUTLINK_START: 低 20 位为内部 SRAM 描述符偏移
                    self.gdma_tx_pending = Some(0x3FC8_0000 | (val & 0x000F_FFFF));
                }
            }
            0xA0 => self.gdma_out_peri_sel = val,
            _ => {}
        }
    }

    /// GDMA 链表传输完成后将字节流直接推送到 GPSPI2 / 绑定的 TFT
    pub fn push_spi2_dma_bytes(&mut self, bytes: &[u8], cyc_off: u32) {
        let gpio_out = self.gpio_out;
        for &b in bytes {
            self.push_event(EventV2 {
                cycle_offset: cyc_off,
                kind: EventKind::SpiXfer,
                channel: 2,
                pin_or_sub: 0,
                value: b as u32,
            });
            if let Some(tft) = &mut self.tft {
                if tft.spi_channel == 0 || tft.spi_channel == 2 {
                    tft.on_spi_tx_byte(b, |p| (gpio_out & (1u32 << (p & 31))) != 0);
                }
            }
        }
        // OUT_DONE (bit 2) | OUT_EOF (bit 3) | OUT_TOTAL_EOF (bit 8)
        self.gdma_int_raw |= (1 << 2) | (1 << 3) | (1 << 8);
    }

    fn execute_spi2_transfer(&mut self, cyc_off: u32) {
        let byte_len = (((self.spi2_ms_dlen & 0x3_FFFF) + 1).div_ceil(8) as usize).min(64);
        let do_mosi = (self.spi2_user & (1 << 27)) != 0 || self.spi2_user == 0;
        let do_miso = (self.spi2_user & (1 << 28)) != 0;

        if do_mosi {
            let gpio_out = self.gpio_out;
            for i in 0..byte_len {
                let word = self.spi2_w[i / 4];
                let tx_byte = (word >> ((i % 4) * 8)) & 0xFF;
                self.push_event(EventV2 {
                    cycle_offset: cyc_off,
                    kind: EventKind::SpiXfer,
                    channel: 2,
                    pin_or_sub: 0,
                    value: tx_byte,
                });
                if let Some(tft) = &mut self.tft {
                    tft.on_spi_tx_byte(tx_byte as u8, |p| (gpio_out & (1u32 << p)) != 0);
                }
                if !self.spi_plugins.is_empty() {
                    let mut plugin_rx = None;
                    for slave in &mut self.spi_plugins {
                        let ch = slave.channel();
                        if ch == 0 || ch == 2 {
                            plugin_rx = Some(slave.transfer(tx_byte as u8));
                        }
                    }
                    if let Some(rb) = plugin_rx {
                        self.spi2_rx_fifo.push_back(rb);
                    }
                }
            }
        }
        if do_miso {
            for i in 0..byte_len {
                let rx_byte = self.spi2_rx_fifo.pop_front().unwrap_or(0xFF) as u32;
                let shift = (i % 4) * 8;
                self.spi2_w[i / 4] = (self.spi2_w[i / 4] & !(0xFF << shift)) | (rx_byte << shift);
            }
        }
        self.spi2_int_raw |= 1 << 12; // TRANS_DONE_INT_RAW
        if (self.spi2_int_ena & (1 << 12)) != 0 {
            self.pending_src_mask |= 1u64 << 19; // SPI2_INTR_2
        }
    }
}
