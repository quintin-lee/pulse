use std::collections::VecDeque;

use pulse_core::arch::PinLevel;
use pulse_core::events::{EventKind, EventV2, MAX_FRAME_EVENTS_V2};
use pulse_core::scheduler::EventScheduler;

pub const ESP32C3_PIN_COUNT: usize = 22;

const WDT_UNLOCK_KEY: u32 = 0x50D8_3AA1;

pub struct Esp32C3Peripherals {
    // GPIO (0x6000_4000)
    pub gpio_out: u32,
    pub gpio_enable: u32,
    pub gpio_ext_in: u32,
    pub gpio_func_in_sel: [u32; 128],
    pub gpio_func_out_sel: [u32; ESP32C3_PIN_COUNT],
    pub analog_mv: [u16; ESP32C3_PIN_COUNT],
    pub io_mux: [u32; ESP32C3_PIN_COUNT],

    // UART0 (0x6000_0000)
    pub uart0_rx: VecDeque<u8>,
    pub uart0_int_raw: u32,
    pub uart0_int_ena: u32,
    pub uart0_clkdiv: u32,
    pub uart0_conf0: u32,

    // USB-Serial/JTAG (0x6004_3000)
    pub usb_jtag_rx: VecDeque<u8>,
    pub usb_jtag_int_raw: u32,
    pub usb_jtag_int_ena: u32,

    // SYSTIMER (0x6002_3000): 16MHz (160MHz / 10)
    pub systimer_conf: u32,
    pub systimer_latched: u64,
    pub systimer_target0: u64,
    pub systimer_target0_conf: u32,
    pub systimer_int_ena: u32,
    pub systimer_int_raw: u32,
    systimer_next_cycle: u64,

    // TIMG0 (0x6001_F000) + WDT
    pub timg0_config: u32,
    pub timg0_latched: u64,
    pub timg0_alarm: u64,
    pub timg0_wdt_config0: u32,
    pub timg0_wdt_protect: u32,
    pub timg0_int_ena: u32,
    pub timg0_int_raw: u32,

    // INTERRUPT_MATRIX (0x600C_2000)
    pub irq_map: [u8; 64], // peripheral src -> CPU IRQ line (1..31)
    pub cpu_int_enable: u32,
    pub cpu_int_type: u32,
    pub cpu_int_prio: [u32; 32],
    pending_src_mask: u64,

    // SYSTEM (0x600C_0000) & RTC_CNTL (0x6000_8000)
    pub system_cpu_per_conf: u32,
    pub system_perip_clk_en0: u32,
    pub system_perip_rst_en0: u32,
    pub rtc_cntl_wdt_config0: u32,
    pub rtc_cntl_wdt_protect: u32,

    // I2C0 (0x6001_3000)
    pub i2c0_ctr: u32,
    pub i2c0_fifo: VecDeque<u8>,
    pub i2c0_target_addr: u16,

    // LEDC PWM (0x6001_9000)
    pub ledc_duty: [u32; 6],
    pub ledc_conf0: [u32; 6],

    pub events: Vec<EventV2>,
    pub scheduler: EventScheduler,
}

impl Default for Esp32C3Peripherals {
    fn default() -> Self {
        Self::new()
    }
}

impl Esp32C3Peripherals {
    pub fn new() -> Self {
        Self {
            gpio_out: 0,
            gpio_enable: 0,
            gpio_ext_in: 0x003F_FFFF,
            gpio_func_in_sel: [0; 128],
            gpio_func_out_sel: [0x80; ESP32C3_PIN_COUNT],
            analog_mv: [1650; ESP32C3_PIN_COUNT],
            io_mux: [0; ESP32C3_PIN_COUNT],

            uart0_rx: VecDeque::new(),
            uart0_int_raw: 0,
            uart0_int_ena: 0,
            uart0_clkdiv: 1389,
            uart0_conf0: 0x1C,

            usb_jtag_rx: VecDeque::new(),
            usb_jtag_int_raw: 0,
            usb_jtag_int_ena: 0,

            systimer_conf: 0x8000_0000,
            systimer_latched: 0,
            systimer_target0: 0,
            systimer_target0_conf: 0,
            systimer_int_ena: 0,
            systimer_int_raw: 0,
            systimer_next_cycle: u64::MAX,

            timg0_config: 0,
            timg0_latched: 0,
            timg0_alarm: 0,
            timg0_wdt_config0: 0,
            timg0_wdt_protect: WDT_UNLOCK_KEY,
            timg0_int_ena: 0,
            timg0_int_raw: 0,

            irq_map: [0; 64],
            cpu_int_enable: 0,
            cpu_int_type: 0,
            cpu_int_prio: [1; 32],
            pending_src_mask: 0,

            system_cpu_per_conf: 1, // 160MHz PLL
            system_perip_clk_en0: 0xFFFF_FFFF,
            system_perip_rst_en0: 0,
            rtc_cntl_wdt_config0: 0,
            rtc_cntl_wdt_protect: WDT_UNLOCK_KEY,

            i2c0_ctr: 0,
            i2c0_fifo: VecDeque::new(),
            i2c0_target_addr: 0x3C,

            ledc_duty: [0; 6],
            ledc_conf0: [0; 6],

            events: Vec::new(),
            scheduler: EventScheduler::new(),
        }
    }

    pub fn push_event(&mut self, ev: EventV2) {
        if self.events.len() < MAX_FRAME_EVENTS_V2 {
            self.events.push(ev);
        }
    }

    pub fn set_pin_input(&mut self, pin_id: u16, level: PinLevel) {
        let pin = pin_id as usize;
        if pin >= ESP32C3_PIN_COUNT {
            return;
        }
        match level {
            PinLevel::High | PinLevel::Floating => self.gpio_ext_in |= 1 << pin,
            PinLevel::Low => self.gpio_ext_in &= !(1 << pin),
            PinLevel::Analog(mv) => {
                self.analog_mv[pin] = mv.min(3300);
            }
        }
    }

    pub fn gpio_levels_bytes(&self) -> [u8; 3] {
        let dir = self.gpio_enable & 0x003F_FFFF;
        let combined = (self.gpio_out & dir) | (self.gpio_ext_in & !dir);
        [
            (combined & 0xFF) as u8,
            ((combined >> 8) & 0xFF) as u8,
            ((combined >> 16) & 0x3F) as u8,
        ]
    }

    pub fn gpio_dirs_bytes(&self) -> [u8; 3] {
        let dir = self.gpio_enable & 0x003F_FFFF;
        [
            (dir & 0xFF) as u8,
            ((dir >> 8) & 0xFF) as u8,
            ((dir >> 16) & 0x3F) as u8,
        ]
    }

    pub fn sync_to_cycle(&mut self, now: u64, frame_start: u64) {
        if now >= self.systimer_next_cycle {
            self.systimer_int_raw |= 1;
            if (self.systimer_int_ena & 1) != 0 {
                self.pending_src_mask |= 1 << 37;
            }
            if (self.systimer_target0_conf & (1 << 30)) != 0 {
                let period_ticks = (self.systimer_target0_conf & 0x03FF_FFFF).max(1) as u64;
                self.systimer_next_cycle = now.saturating_add(period_ticks * 10);
            } else {
                self.systimer_next_cycle = u64::MAX;
            }
            let _ = frame_start;
        }
        self.recompute_schedule();
    }

    fn recompute_schedule(&mut self) {
        self.scheduler.clear();
        if self.systimer_next_cycle != u64::MAX && (self.systimer_int_ena & 1) != 0 {
            self.scheduler.schedule(self.systimer_next_cycle);
        }
    }

    pub fn highest_pending_cpu_irq(&self) -> Option<u8> {
        let mut active_lines: u32 = 0;
        for (src, &line) in self.irq_map.iter().enumerate() {
            if (self.pending_src_mask & (1u64 << src)) != 0 && line > 0 && line < 32 {
                active_lines |= 1u32 << line;
            }
        }
        let enabled = active_lines & self.cpu_int_enable;
        if enabled == 0 {
            return None;
        }
        (1..32u8).find(|&line| (enabled & (1u32 << line)) != 0)
    }

    pub fn read32(&mut self, addr: u32, now: u64) -> u32 {
        match addr {
            // UART0
            0x6000_0000..=0x6000_03FF => match addr & 0xFF {
                0x00 => self.uart0_rx.pop_front().unwrap_or(0) as u32,
                0x04 => self.uart0_int_raw,
                0x08 => self.uart0_int_raw & self.uart0_int_ena,
                0x0C => self.uart0_int_ena,
                0x14 => self.uart0_clkdiv,
                0x1C => (self.uart0_rx.len() as u32) & 0xFF, // RXFIFO_CNT
                0x20 => self.uart0_conf0,
                _ => 0,
            },
            // GPIO
            0x6000_4000..=0x6000_4FFF => match addr & 0xFFF {
                0x04 => self.gpio_out,
                0x20 => self.gpio_enable,
                0x3C => {
                    let dir = self.gpio_enable & 0x003F_FFFF;
                    (self.gpio_out & dir) | (self.gpio_ext_in & !dir)
                }
                off if (0x154..0x354).contains(&off) => {
                    let idx = ((off - 0x154) / 4) as usize;
                    self.gpio_func_in_sel.get(idx).copied().unwrap_or(0)
                }
                off if (0x554..0x5AC).contains(&off) => {
                    let idx = ((off - 0x554) / 4) as usize;
                    self.gpio_func_out_sel.get(idx).copied().unwrap_or(0)
                }
                _ => 0,
            },
            // RTC_CNTL (clocks ready + unlocked)
            0x6000_8000..=0x6000_8FFF => match addr & 0xFFF {
                0x00 => 0,
                0x90 => self.rtc_cntl_wdt_config0,
                0xA8 => self.rtc_cntl_wdt_protect,
                _ => 0x8000_0000,
            },
            // IO_MUX
            0x6000_9000..=0x6000_9FFF => {
                let idx = (((addr - 0x6000_9004) / 4) as usize).min(ESP32C3_PIN_COUNT - 1);
                self.io_mux[idx]
            }
            // I2C0
            0x6001_3000..=0x6001_3FFF => match addr & 0xFF {
                0x04 => self.i2c0_ctr,
                0x08 => 0x0000_0004, // ACK_REC=0, BUS_BUSY=0, TX_FIFO_CNT=0
                0x1C => self.i2c0_fifo.pop_front().unwrap_or(0) as u32,
                _ => 0,
            },
            // LEDC PWM
            0x6001_9000..=0x6001_9FFF => {
                let off = addr & 0xFF;
                let ch = ((off / 0x14) as usize).min(5);
                match off % 0x14 {
                    0x00 => self.ledc_conf0[ch],
                    0x08 => self.ledc_duty[ch],
                    _ => 0,
                }
            }
            // TIMG0
            0x6001_F000..=0x6001_FFFF => match addr & 0xFFF {
                0x00 => self.timg0_config,
                0x04 => self.timg0_latched as u32,
                0x08 => (self.timg0_latched >> 32) as u32,
                0x48 => self.timg0_wdt_config0,
                0x64 => self.timg0_wdt_protect,
                0x70 => self.timg0_int_ena,
                0x74 => self.timg0_int_raw,
                0x78 => self.timg0_int_raw & self.timg0_int_ena,
                _ => 0,
            },
            // SYSTIMER
            0x6002_3000..=0x6002_3FFF => match addr & 0xFFF {
                0x00 => self.systimer_conf,
                0x04 => 1 << 29, // UNIT0_VALUE_VALID always ready after latch
                0x1C => (self.systimer_target0 >> 32) as u32,
                0x20 => self.systimer_target0 as u32,
                0x34 => self.systimer_target0_conf,
                0x40 => (self.systimer_latched >> 32) as u32,
                0x44 => self.systimer_latched as u32,
                0x64 => self.systimer_int_ena,
                0x68 => self.systimer_int_raw,
                0x70 => self.systimer_int_raw & self.systimer_int_ena,
                _ => 0,
            },
            // SAR_ADC (12-bit analog millivolts reading)
            0x6004_0000..=0x6004_0FFF => {
                let ch = (((addr & 0xFF) / 4) as usize).min(5);
                let mv = self.analog_mv[ch] as u32;
                ((mv * 4095) / 3300) & 0x0FFF
            }
            // USB-Serial/JTAG
            0x6004_3000..=0x6004_3FFF => match addr & 0xFF {
                0x00 => self.usb_jtag_rx.pop_front().unwrap_or(0) as u32,
                0x04 => {
                    let rx_avail = if self.usb_jtag_rx.is_empty() {
                        0
                    } else {
                        1 << 2
                    };
                    0x02 | rx_avail // WR_DONE + TX_FIFO_EMPTY_READY + RX_AVAIL
                }
                0x08 => self.usb_jtag_int_raw,
                0x0C => self.usb_jtag_int_raw & self.usb_jtag_int_ena,
                0x10 => self.usb_jtag_int_ena,
                _ => 0,
            },
            // SYSTEM
            0x600C_0000..=0x600C_0FFF => match addr & 0xFFF {
                0x08 => self.system_cpu_per_conf,
                0x10 => self.system_perip_clk_en0,
                0x18 => self.system_perip_rst_en0,
                _ => 0,
            },
            // INTERRUPT_MATRIX
            0x600C_2000..=0x600C_2FFF => {
                let off = addr & 0xFFF;
                if off < 0x100 {
                    let src = (off / 4) as usize;
                    self.irq_map.get(src).copied().unwrap_or(0) as u32
                } else if off == 0x104 {
                    self.cpu_int_enable
                } else if off == 0x108 {
                    self.cpu_int_type
                } else if (0x118..0x198).contains(&off) {
                    let line = ((off - 0x118) / 4) as usize;
                    self.cpu_int_prio[line & 31]
                } else {
                    let _ = now;
                    0
                }
            }
            _ => 0,
        }
    }

    pub fn write32(&mut self, addr: u32, val: u32, now: u64, frame_start: u64) {
        let cyc_off = now.saturating_sub(frame_start) as u32;
        match addr {
            // UART0
            0x6000_0000..=0x6000_03FF => match addr & 0xFF {
                0x00 => {
                    self.push_event(EventV2 {
                        cycle_offset: cyc_off,
                        kind: EventKind::UartTx,
                        channel: 0,
                        pin_or_sub: 0,
                        value: val & 0xFF,
                    });
                }
                0x0C => self.uart0_int_ena = val,
                0x10 => self.uart0_int_raw &= !val,
                0x14 => self.uart0_clkdiv = val,
                0x20 => self.uart0_conf0 = val,
                _ => {}
            },
            // GPIO
            0x6000_4000..=0x6000_4FFF => match addr & 0xFFF {
                0x04 => self.update_gpio_out(val, cyc_off),
                0x08 => self.update_gpio_out(self.gpio_out | val, cyc_off),
                0x0C => self.update_gpio_out(self.gpio_out & !val, cyc_off),
                0x20 => self.gpio_enable = val,
                0x24 => self.gpio_enable |= val,
                0x28 => self.gpio_enable &= !val,
                off if (0x154..0x354).contains(&off) => {
                    let idx = ((off - 0x154) / 4) as usize;
                    if let Some(slot) = self.gpio_func_in_sel.get_mut(idx) {
                        *slot = val;
                    }
                }
                off if (0x554..0x5AC).contains(&off) => {
                    let idx = ((off - 0x554) / 4) as usize;
                    if let Some(slot) = self.gpio_func_out_sel.get_mut(idx) {
                        *slot = val;
                    }
                }
                _ => {}
            },
            // RTC_CNTL
            0x6000_8000..=0x6000_8FFF => match addr & 0xFFF {
                0x90 if self.rtc_cntl_wdt_protect == WDT_UNLOCK_KEY => {
                    self.rtc_cntl_wdt_config0 = val;
                }
                0xA8 => self.rtc_cntl_wdt_protect = val,
                _ => {}
            },
            // IO_MUX
            0x6000_9000..=0x6000_9FFF => {
                let idx = (((addr - 0x6000_9004) / 4) as usize).min(ESP32C3_PIN_COUNT - 1);
                self.io_mux[idx] = val;
            }
            // I2C0
            0x6001_3000..=0x6001_3FFF => match addr & 0xFF {
                0x04 => {
                    self.i2c0_ctr = val;
                    // TRANS_START (bit 5): flush queued FIFO bytes as I2cTx events
                    if (val & (1 << 5)) != 0 {
                        if let Some(first) = self.i2c0_fifo.front().copied() {
                            // Standard ESP-IDF puts 7-bit addr<<1 in first byte when writing raw cmd FIFO
                            let maybe_addr = (first >> 1) as u16;
                            if maybe_addr > 0 {
                                self.i2c0_target_addr = maybe_addr;
                            }
                        }
                        while let Some(byte) = self.i2c0_fifo.pop_front() {
                            let target = self.i2c0_target_addr;
                            self.push_event(EventV2 {
                                cycle_offset: cyc_off,
                                kind: EventKind::I2cTx,
                                channel: 0,
                                pin_or_sub: target,
                                value: byte as u32,
                            });
                        }
                    }
                }
                0x1C => {
                    let b = (val & 0xFF) as u8;
                    if self.i2c0_fifo.len() < 32 {
                        self.i2c0_fifo.push_back(b);
                    }
                }
                0xF8 => {
                    self.i2c0_target_addr = (val & 0x7F) as u16;
                }
                _ => {}
            },
            // LEDC PWM
            0x6001_9000..=0x6001_9FFF => {
                let off = addr & 0xFF;
                let ch = ((off / 0x14) as usize).min(5);
                match off % 0x14 {
                    0x00 => self.ledc_conf0[ch] = val,
                    0x08 => {
                        self.ledc_duty[ch] = val;
                        let duty_permille = ((val >> 4) & 0x3FF).min(1000);
                        self.push_event(EventV2 {
                            cycle_offset: cyc_off,
                            kind: EventKind::PwmDuty,
                            channel: ch as u8,
                            pin_or_sub: 0,
                            value: duty_permille,
                        });
                    }
                    _ => {}
                }
            }
            // TIMG0
            0x6001_F000..=0x6001_FFFF => match addr & 0xFFF {
                0x00 => self.timg0_config = val,
                0x0C => self.timg0_latched = now,
                0x48 if self.timg0_wdt_protect == WDT_UNLOCK_KEY => {
                    self.timg0_wdt_config0 = val;
                }
                0x64 => self.timg0_wdt_protect = val,
                0x70 => self.timg0_int_ena = val,
                0x7C => self.timg0_int_raw &= !val,
                _ => {}
            },
            // SYSTIMER
            0x6002_3000..=0x6002_3FFF => match addr & 0xFFF {
                0x00 => self.systimer_conf = val,
                0x04 if (val & (1 << 30)) != 0 => {
                    self.systimer_latched = now / 10;
                }
                0x1C => {
                    self.systimer_target0 =
                        (self.systimer_target0 & 0xFFFF_FFFF) | ((val as u64 & 0xFFFFF) << 32);
                }
                0x20 => {
                    self.systimer_target0 = (self.systimer_target0 & !0xFFFF_FFFF) | (val as u64);
                }
                0x34 => self.systimer_target0_conf = val,
                0x50 if (val & 1) != 0 => {
                    let cur_ticks = now / 10;
                    let delta = if (self.systimer_target0_conf & (1 << 30)) != 0 {
                        (self.systimer_target0_conf & 0x03FF_FFFF).max(1) as u64
                    } else {
                        self.systimer_target0.saturating_sub(cur_ticks).max(1)
                    };
                    self.systimer_next_cycle = now.saturating_add(delta.saturating_mul(10));
                    self.recompute_schedule();
                }
                0x64 => {
                    self.systimer_int_ena = val;
                    self.recompute_schedule();
                }
                0x6C => {
                    self.systimer_int_raw &= !val;
                    if (self.systimer_int_raw & 1) == 0 {
                        self.pending_src_mask &= !(1u64 << 37);
                    }
                }
                _ => {}
            },
            // USB-Serial/JTAG
            0x6004_3000..=0x6004_3FFF => match addr & 0xFF {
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
            },
            // SYSTEM
            0x600C_0000..=0x600C_0FFF => match addr & 0xFFF {
                0x08 => self.system_cpu_per_conf = val,
                0x10 => self.system_perip_clk_en0 = val,
                0x18 => self.system_perip_rst_en0 = val,
                _ => {}
            },
            // INTERRUPT_MATRIX
            0x600C_2000..=0x600C_2FFF => {
                let off = addr & 0xFFF;
                if off < 0x100 {
                    let src = (off / 4) as usize;
                    if let Some(slot) = self.irq_map.get_mut(src) {
                        *slot = (val & 0x1F) as u8;
                    }
                } else if off == 0x104 {
                    self.cpu_int_enable = val;
                } else if off == 0x108 {
                    self.cpu_int_type = val;
                } else if (0x118..0x198).contains(&off) {
                    let line = ((off - 0x118) / 4) as usize;
                    self.cpu_int_prio[line & 31] = val;
                }
            }
            _ => {}
        }
    }

    fn update_gpio_out(&mut self, next_out: u32, cyc_off: u32) {
        let masked_next = next_out & 0x003F_FFFF;
        let diff = (masked_next ^ self.gpio_out) & self.gpio_enable;
        self.gpio_out = masked_next;
        if diff == 0 {
            return;
        }
        for pin in 0..ESP32C3_PIN_COUNT {
            let bit = 1u32 << pin;
            if (diff & bit) != 0 {
                self.push_event(EventV2 {
                    cycle_offset: cyc_off,
                    kind: EventKind::PinChange,
                    channel: (pin / 8) as u8,
                    pin_or_sub: pin as u16,
                    value: u32::from((masked_next & bit) != 0),
                });
            }
        }
    }
}
