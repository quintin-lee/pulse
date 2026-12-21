use pulse_core::events::{EventKind, EventV2};

use super::Esp32C3Peripherals;

impl Esp32C3Peripherals {
    pub(super) fn peek_ledc(&self, off: u32) -> u32 {
        let ch = ((off / 0x14) as usize).min(5);
        match off % 0x14 {
            0x00 => self.ledc_conf0[ch],
            0x08 => self.ledc_duty[ch],
            _ => 0,
        }
    }

    pub(super) fn write_ledc(&mut self, off: u32, val: u32, cyc_off: u32) {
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

    pub(super) fn peek_adc(&self, off: u32) -> u32 {
        let ch = ((off / 4) as usize).min(5);
        let mv = self.analog_mv[ch] as u32;
        ((mv * 4095) / 3300) & 0x0FFF
    }

    pub(super) fn peek_rmt(&self, off: u32) -> u32 {
        if (0x800..0x8C0).contains(&off) {
            self.rmt_ram[((off - 0x800) / 4) as usize]
        } else {
            match off {
                0x20 => self.rmt_conf0,
                0x38 => self.rmt_int_raw,
                _ => 0,
            }
        }
    }

    pub(super) fn write_rmt(&mut self, off: u32, val: u32, cyc_off: u32) {
        if (0x800..0x8C0).contains(&off) {
            self.rmt_ram[((off - 0x800) / 4) as usize] = val;
        } else if off == 0x20 {
            self.rmt_conf0 = val;
            if (val & 1) != 0 {
                self.decode_rmt_ws2812(cyc_off);
            }
        } else if off == 0x44 {
            self.rmt_int_raw &= !val;
        }
    }

    /// 解析 ESP32-C3 RMT RAM 符号（16-bit duration0 + level0 | 16-bit duration1 + level1），
    /// 按 WS2812 脉宽（duration0 > duration1 => 1，否则 0）每 8 bit 打包发出 `SpiXfer` (channel 3)
    fn decode_rmt_ws2812(&mut self, cyc_off: u32) {
        let mut cur_byte = 0u8;
        let mut bit_cnt = 0u8;
        for &sym in &self.rmt_ram.clone() {
            let d0 = sym & 0x7FFF;
            let d1 = (sym >> 16) & 0x7FFF;
            if d0 == 0 && d1 == 0 {
                break;
            }
            let bit = u8::from(d0 > d1);
            cur_byte = (cur_byte << 1) | bit;
            bit_cnt += 1;
            if bit_cnt == 8 {
                self.push_event(EventV2 {
                    cycle_offset: cyc_off,
                    kind: EventKind::SpiXfer,
                    channel: 3,
                    pin_or_sub: 0,
                    value: cur_byte as u32,
                });
                cur_byte = 0;
                bit_cnt = 0;
            }
        }
        self.rmt_int_raw |= 1; // CH0_TX_END
    }
}
