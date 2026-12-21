use pulse_core::arch::PinLevel;
use pulse_core::events::{EventKind, EventV2};

use super::{Esp32C3Peripherals, ESP32C3_PIN_COUNT};

impl Esp32C3Peripherals {
    pub fn set_pin_input(&mut self, pin_id: u16, level: PinLevel) {
        let pin = pin_id as usize;
        if pin >= ESP32C3_PIN_COUNT {
            return;
        }
        let bit = 1u32 << pin;
        let dir = self.gpio_enable & 0x003F_FFFF;
        let old_high = (((self.gpio_out & dir) | (self.gpio_ext_in & !dir)) & bit) != 0;
        match level {
            PinLevel::High | PinLevel::Floating => self.gpio_ext_in |= bit,
            PinLevel::Low => self.gpio_ext_in &= !bit,
            PinLevel::Analog(mv) => {
                self.analog_mv[pin] = mv.min(3300);
            }
        }
        let new_high = (((self.gpio_out & dir) | (self.gpio_ext_in & !dir)) & bit) != 0;
        let cfg = self.gpio_pin_cfg[pin];
        let int_type = (cfg >> 7) & 0x07;
        let int_ena = (cfg >> 13) & 0x1F;
        if int_ena != 0 && int_type != 0 {
            let triggered = match int_type {
                1 => !old_high && new_high,
                2 => old_high && !new_high,
                3 => old_high != new_high,
                4 => !new_high,
                5 => new_high,
                _ => false,
            };
            if triggered {
                self.gpio_status |= bit;
                self.pending_src_mask |= 1u64 << 16; // GPIO_INTR_PRO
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

    pub(super) fn peek_gpio(&self, off: u32) -> u32 {
        match off {
            0x04 => self.gpio_out,
            0x20 => self.gpio_enable,
            0x3C => {
                let dir = self.gpio_enable & 0x003F_FFFF;
                (self.gpio_out & dir) | (self.gpio_ext_in & !dir)
            }
            0x44 => self.gpio_status,
            off if (0x74..0xCC).contains(&off) => {
                let idx = ((off - 0x74) / 4) as usize;
                self.gpio_pin_cfg.get(idx).copied().unwrap_or(0)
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
        }
    }

    pub(super) fn write_gpio(&mut self, off: u32, val: u32, cyc_off: u32) {
        match off {
            0x04 => self.update_gpio_out(val, cyc_off),
            0x08 => self.update_gpio_out(self.gpio_out | val, cyc_off),
            0x0C => self.update_gpio_out(self.gpio_out & !val, cyc_off),
            0x20 => self.gpio_enable = val,
            0x24 => self.gpio_enable |= val,
            0x28 => self.gpio_enable &= !val,
            0x44 => self.gpio_status = val & 0x003F_FFFF,
            0x48 => self.gpio_status |= val & 0x003F_FFFF,
            0x4C => {
                self.gpio_status &= !val;
                if self.gpio_status == 0 {
                    self.pending_src_mask &= !(1u64 << 16);
                }
            }
            off if (0x74..0xCC).contains(&off) => {
                let idx = ((off - 0x74) / 4) as usize;
                if let Some(slot) = self.gpio_pin_cfg.get_mut(idx) {
                    *slot = val;
                }
            }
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
        }
    }

    pub(super) fn peek_io_mux(&self, addr: u32) -> u32 {
        if addr == 0x6000_9000 {
            self.io_mux_pin_ctrl
        } else {
            let idx = (((addr - 0x6000_9004) / 4) as usize).min(ESP32C3_PIN_COUNT - 1);
            self.io_mux[idx]
        }
    }

    pub(super) fn write_io_mux(&mut self, addr: u32, val: u32) {
        if addr == 0x6000_9000 {
            self.io_mux_pin_ctrl = val;
        } else {
            let idx = (((addr - 0x6000_9004) / 4) as usize).min(ESP32C3_PIN_COUNT - 1);
            self.io_mux[idx] = val;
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
