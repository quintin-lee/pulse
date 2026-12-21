use super::{Esp32C3Peripherals, WDT_UNLOCK_KEY};

impl Esp32C3Peripherals {
    #[inline]
    fn timg0_cycles_per_tick(&self) -> u64 {
        let div = ((self.timg0_config >> 13) & 0xFFFF) as u64;
        // APB=80MHz (160MHz/2), divider=0 硬件等价 65536，常规最小按 2 计
        let effective = if div == 0 { 65536 } else { div.max(2) };
        effective * 2
    }

    fn timg0_current_ticks(&self, now: u64) -> u64 {
        if (self.timg0_config & (1 << 31)) == 0 {
            return self.timg0_base_ticks;
        }
        let step_cycles = self.timg0_cycles_per_tick();
        let delta_ticks = now.saturating_sub(self.timg0_base_cycle) / step_cycles;
        if (self.timg0_config & (1 << 30)) != 0 {
            self.timg0_base_ticks.wrapping_add(delta_ticks)
        } else {
            self.timg0_base_ticks.saturating_sub(delta_ticks)
        }
    }

    fn timg0_recompute_alarm(&mut self, now: u64) {
        let enabled = (self.timg0_config & (1 << 31)) != 0;
        let alarm_en = (self.timg0_config & (1 << 10)) != 0;
        if !enabled || !alarm_en {
            self.timg0_next_cycle = u64::MAX;
            return;
        }
        let cur = self.timg0_current_ticks(now);
        let inc = (self.timg0_config & (1 << 30)) != 0;
        let delta_ticks = if inc {
            self.timg0_alarm.saturating_sub(cur).max(1)
        } else {
            cur.saturating_sub(self.timg0_alarm).max(1)
        };
        let cyc = delta_ticks.saturating_mul(self.timg0_cycles_per_tick());
        self.timg0_next_cycle = now.saturating_add(cyc);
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
        if now >= self.timg0_next_cycle {
            self.timg0_int_raw |= 1;
            if (self.timg0_int_ena & 1) != 0 {
                self.pending_src_mask |= 1u64 << 32; // TG0_T0_LEVEL_INT
            }
            if (self.timg0_config & (1 << 29)) != 0 {
                self.timg0_base_ticks = self.timg0_load;
                self.timg0_base_cycle = now;
                self.timg0_recompute_alarm(now);
            } else {
                self.timg0_config &= !(1 << 10); // 清除 ALARM_EN
                self.timg0_next_cycle = u64::MAX;
            }
        }
        self.recompute_schedule();
    }

    pub(super) fn peek_rtc_cntl(&self, off: u32) -> u32 {
        match off {
            0x00 => 0,
            0x90 => self.rtc_cntl_wdt_config0,
            0xA8 => self.rtc_cntl_wdt_protect,
            _ => 0x8000_0000,
        }
    }

    pub(super) fn write_rtc_cntl(&mut self, off: u32, val: u32) {
        match off {
            0x90 if self.rtc_cntl_wdt_protect == WDT_UNLOCK_KEY => {
                self.rtc_cntl_wdt_config0 = val;
            }
            0xA8 => self.rtc_cntl_wdt_protect = val,
            _ => {}
        }
    }

    pub(super) fn peek_timg0(&self, off: u32) -> u32 {
        match off {
            0x00 => self.timg0_config,
            0x04 => self.timg0_latched as u32,
            0x08 => (self.timg0_latched >> 32) as u32,
            0x10 => self.timg0_alarm as u32,
            0x14 => (self.timg0_alarm >> 32) as u32,
            0x18 => self.timg0_load as u32,
            0x1C => (self.timg0_load >> 32) as u32,
            0x48 => self.timg0_wdt_config0,
            0x64 => self.timg0_wdt_protect,
            0x70 => self.timg0_int_ena,
            0x74 => self.timg0_int_raw,
            0x78 => self.timg0_int_raw & self.timg0_int_ena,
            _ => 0,
        }
    }

    pub(super) fn write_timg0(&mut self, off: u32, val: u32, now: u64) {
        match off {
            0x00 => {
                self.timg0_base_ticks = self.timg0_current_ticks(now);
                self.timg0_base_cycle = now;
                self.timg0_config = val;
                self.timg0_recompute_alarm(now);
                self.recompute_schedule();
            }
            0x0C => self.timg0_latched = self.timg0_current_ticks(now),
            0x10 => {
                self.timg0_alarm = (self.timg0_alarm & !0xFFFF_FFFF) | (val as u64);
                self.timg0_recompute_alarm(now);
                self.recompute_schedule();
            }
            0x14 => {
                self.timg0_alarm = (self.timg0_alarm & 0xFFFF_FFFF) | ((val as u64) << 32);
                self.timg0_recompute_alarm(now);
                self.recompute_schedule();
            }
            0x18 => self.timg0_load = (self.timg0_load & !0xFFFF_FFFF) | (val as u64),
            0x1C => self.timg0_load = (self.timg0_load & 0xFFFF_FFFF) | ((val as u64) << 32),
            0x20 => {
                self.timg0_base_ticks = self.timg0_load;
                self.timg0_base_cycle = now;
                self.timg0_recompute_alarm(now);
                self.recompute_schedule();
            }
            0x48 if self.timg0_wdt_protect == WDT_UNLOCK_KEY => {
                self.timg0_wdt_config0 = val;
            }
            0x64 => self.timg0_wdt_protect = val,
            0x70 => {
                self.timg0_int_ena = val;
                self.recompute_schedule();
            }
            0x7C => {
                self.timg0_int_raw &= !val;
                if (self.timg0_int_raw & 1) == 0 {
                    self.pending_src_mask &= !(1u64 << 32);
                }
            }
            _ => {}
        }
    }

    pub(super) fn peek_systimer(&self, off: u32) -> u32 {
        match off {
            0x00 => self.systimer_conf,
            0x04 => 1 << 29,
            0x1C => (self.systimer_target0 >> 32) as u32,
            0x20 => self.systimer_target0 as u32,
            0x34 => self.systimer_target0_conf,
            0x40 => (self.systimer_latched >> 32) as u32,
            0x44 => self.systimer_latched as u32,
            0x64 => self.systimer_int_ena,
            0x68 => self.systimer_int_raw,
            0x70 => self.systimer_int_raw & self.systimer_int_ena,
            _ => 0,
        }
    }

    pub(super) fn write_systimer(&mut self, off: u32, val: u32, now: u64) {
        match off {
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
        }
    }
}
