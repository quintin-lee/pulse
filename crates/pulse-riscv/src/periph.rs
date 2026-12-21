use std::collections::VecDeque;

use pulse_core::arch::PinLevel;
use pulse_core::display::SpiTftBinding;
use pulse_core::events::{EventKind, EventV2, MAX_FRAME_EVENTS_V2};
use pulse_core::i2c_bus::I2cSlaveBus;
use pulse_core::scheduler::EventScheduler;

pub const ESP32C3_PIN_COUNT: usize = 22;

const WDT_UNLOCK_KEY: u32 = 0x50D8_3AA1;

pub struct Esp32C3Peripherals {
    // GPIO (0x6000_4000)
    pub gpio_out: u32,
    pub gpio_enable: u32,
    pub gpio_ext_in: u32,
    pub gpio_status: u32,
    pub gpio_pin_cfg: [u32; ESP32C3_PIN_COUNT],
    pub gpio_func_in_sel: [u32; 128],
    pub gpio_func_out_sel: [u32; ESP32C3_PIN_COUNT],
    pub analog_mv: [u16; ESP32C3_PIN_COUNT],
    pub io_mux_pin_ctrl: u32,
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
    pub timg0_load: u64,
    timg0_base_cycle: u64,
    timg0_base_ticks: u64,
    timg0_next_cycle: u64,
    pub timg0_wdt_config0: u32,
    pub timg0_wdt_protect: u32,
    pub timg0_int_ena: u32,
    pub timg0_int_raw: u32,

    // INTERRUPT_MATRIX (0x600C_2000)
    pub irq_map: [u8; 64], // peripheral src -> CPU IRQ line (1..31)
    pub cpu_int_enable: u32,
    pub cpu_int_type: u32,
    pub cpu_int_prio: [u32; 32],
    pub cpu_int_thresh: u32,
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
    pub i2c0_rx_fifo: VecDeque<u8>,
    pub i2c0_cmd: [u32; 8],
    pub i2c0_target_addr: u16,
    pub i2c0_bus: I2cSlaveBus,

    // LEDC PWM (0x6001_9000)
    pub ledc_duty: [u32; 6],
    pub ledc_conf0: [u32; 6],

    // SPI2 / GPSPI2 (0x6002_4000)
    pub spi2_cmd: u32,
    pub spi2_addr: u32,
    pub spi2_ctrl: u32,
    pub spi2_clock: u32,
    pub spi2_user: u32,
    pub spi2_user1: u32,
    pub spi2_user2: u32,
    pub spi2_ms_dlen: u32,
    pub spi2_misc: u32,
    pub spi2_int_ena: u32,
    pub spi2_int_raw: u32,
    pub spi2_w: [u32; 16],
    pub spi2_rx_fifo: VecDeque<u8>,
    pub gdma_out_conf0: u32,
    pub gdma_out_link: u32,
    pub gdma_out_peri_sel: u32,
    pub gdma_int_raw: u32,
    gdma_tx_pending: Option<u32>,
    pub uart1_int_raw: u32,
    pub uart1_int_ena: u32,
    pub uart1_rx: VecDeque<u8>,
    pub rmt_conf0: u32,
    pub rmt_int_raw: u32,
    pub rmt_ram: [u32; 48],
    pub tft: Option<SpiTftBinding>,

    pub events: Vec<EventV2>,
    pub events_dropped: u32,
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
            gpio_status: 0,
            gpio_pin_cfg: [0; ESP32C3_PIN_COUNT],
            gpio_func_in_sel: [0; 128],
            gpio_func_out_sel: [0x80; ESP32C3_PIN_COUNT],
            analog_mv: [1650; ESP32C3_PIN_COUNT],
            io_mux_pin_ctrl: 0,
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
            timg0_load: 0,
            timg0_base_cycle: 0,
            timg0_base_ticks: 0,
            timg0_next_cycle: u64::MAX,
            timg0_wdt_config0: 0,
            timg0_wdt_protect: WDT_UNLOCK_KEY,
            timg0_int_ena: 0,
            timg0_int_raw: 0,

            irq_map: [0; 64],
            cpu_int_enable: 0,
            cpu_int_type: 0,
            cpu_int_prio: [1; 32],
            cpu_int_thresh: 0,
            pending_src_mask: 0,

            system_cpu_per_conf: 1, // 160MHz PLL
            system_perip_clk_en0: 0xFFFF_FFFF,
            system_perip_rst_en0: 0,
            rtc_cntl_wdt_config0: 0,
            rtc_cntl_wdt_protect: WDT_UNLOCK_KEY,

            i2c0_ctr: 0,
            i2c0_fifo: VecDeque::new(),
            i2c0_rx_fifo: VecDeque::new(),
            i2c0_cmd: [0; 8],
            i2c0_target_addr: 0x3C,
            i2c0_bus: I2cSlaveBus::default(),

            ledc_duty: [0; 6],
            ledc_conf0: [0; 6],

            spi2_cmd: 0,
            spi2_addr: 0,
            spi2_ctrl: 0,
            spi2_clock: 0,
            spi2_user: 0,
            spi2_user1: 0,
            spi2_user2: 0,
            spi2_ms_dlen: 0,
            spi2_misc: 0,
            spi2_int_ena: 0,
            spi2_int_raw: 0,
            spi2_w: [0; 16],
            spi2_rx_fifo: VecDeque::new(),
            gdma_out_conf0: 0,
            gdma_out_link: 0,
            gdma_out_peri_sel: 0,
            gdma_int_raw: 0,
            gdma_tx_pending: None,
            uart1_int_raw: 0,
            uart1_int_ena: 0,
            uart1_rx: VecDeque::new(),
            rmt_conf0: 0,
            rmt_int_raw: 0,
            rmt_ram: [0; 48],
            tft: None,

            events: Vec::new(),
            events_dropped: 0,
            scheduler: EventScheduler::new(),
        }
    }

    pub fn push_event(&mut self, ev: EventV2) {
        if self.events.len() < MAX_FRAME_EVENTS_V2 {
            self.events.push(ev);
        } else {
            self.events_dropped = self.events_dropped.saturating_add(1);
        }
    }

    pub fn clear_events(&mut self) {
        self.events.clear();
        self.events_dropped = 0;
    }

    pub fn inject_spi2_rx(&mut self, byte: u8) {
        if self.spi2_rx_fifo.len() < 128 {
            self.spi2_rx_fifo.push_back(byte);
        }
    }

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

    fn recompute_schedule(&mut self) {
        self.scheduler.clear();
        if self.systimer_next_cycle != u64::MAX && (self.systimer_int_ena & 1) != 0 {
            self.scheduler.schedule(self.systimer_next_cycle);
        }
        if self.timg0_next_cycle != u64::MAX && (self.timg0_int_ena & 1) != 0 {
            self.scheduler.schedule(self.timg0_next_cycle);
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
        let mut best: Option<(u32, u8)> = None;
        for line in 1..32u8 {
            if (enabled & (1u32 << line)) == 0 {
                continue;
            }
            let prio = self.cpu_int_prio[line as usize] & 0x0F;
            if prio == 0 || (self.cpu_int_thresh > 0 && prio < (self.cpu_int_thresh & 0x0F)) {
                continue;
            }
            let cand = (prio, line);
            if best.is_none_or(|cur| cand > cur) {
                best = Some(cand);
            }
        }
        best.map(|(_, line)| line)
    }

    /// 无副作用只读访问 ESP32-C3 外设寄存器（供调试器 / SVD 视图 / GDB 使用）
    pub fn peek32(&self, addr: u32) -> u32 {
        match addr {
            0x6000_0000..=0x6000_03FF => match addr & 0xFF {
                0x00 => self.uart0_rx.front().copied().unwrap_or(0) as u32,
                0x04 => self.uart0_int_raw,
                0x08 => self.uart0_int_raw & self.uart0_int_ena,
                0x0C => self.uart0_int_ena,
                0x14 => self.uart0_clkdiv,
                0x1C => (self.uart0_rx.len() as u32) & 0xFF,
                0x20 => self.uart0_conf0,
                _ => 0,
            },
            0x6000_4000..=0x6000_4FFF => match addr & 0xFFF {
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
            },
            0x6000_8000..=0x6000_8FFF => match addr & 0xFFF {
                0x00 => 0,
                0x90 => self.rtc_cntl_wdt_config0,
                0xA8 => self.rtc_cntl_wdt_protect,
                _ => 0x8000_0000,
            },
            0x6000_9000 => self.io_mux_pin_ctrl,
            0x6000_9004..=0x6000_9FFF => {
                let idx = (((addr - 0x6000_9004) / 4) as usize).min(ESP32C3_PIN_COUNT - 1);
                self.io_mux[idx]
            }
            0x6001_3000..=0x6001_3FFF => match addr & 0xFF {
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
            },
            0x6001_9000..=0x6001_9FFF => {
                let off = addr & 0xFF;
                let ch = ((off / 0x14) as usize).min(5);
                match off % 0x14 {
                    0x00 => self.ledc_conf0[ch],
                    0x08 => self.ledc_duty[ch],
                    _ => 0,
                }
            }
            0x6001_F000..=0x6001_FFFF => match addr & 0xFFF {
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
            },
            0x6002_3000..=0x6002_3FFF => match addr & 0xFFF {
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
            },
            0x6002_4000..=0x6002_4FFF => match addr & 0xFFF {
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
            },
            0x6004_0000..=0x6004_0FFF => {
                let ch = (((addr & 0xFF) / 4) as usize).min(5);
                let mv = self.analog_mv[ch] as u32;
                ((mv * 4095) / 3300) & 0x0FFF
            }
            0x6004_3000..=0x6004_3FFF => match addr & 0xFF {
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
            },
            0x6001_0000..=0x6001_0FFF => match addr & 0xFF {
                0x00 => self.uart1_rx.front().copied().unwrap_or(0) as u32,
                0x04 => self.uart1_int_raw,
                0x08 => self.uart1_int_raw & self.uart1_int_ena,
                0x0C => self.uart1_int_ena,
                0x1C => (self.uart1_rx.len() as u32) & 0x3FF,
                _ => 0,
            },
            0x6001_6000..=0x6001_6FFF => {
                let off = addr & 0xFFF;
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
            0x6003_F000..=0x6003_FFFF => match addr & 0xFFF {
                0x00 => self.gdma_int_raw,
                0x60 => self.gdma_out_conf0,
                0x80 => self.gdma_out_link,
                0xA0 => self.gdma_out_peri_sel,
                _ => 0,
            },
            0x600C_0000..=0x600C_0FFF => match addr & 0xFFF {
                0x08 => self.system_cpu_per_conf,
                0x10 => self.system_perip_clk_en0,
                0x18 => self.system_perip_rst_en0,
                _ => 0,
            },
            0x600C_2000..=0x600C_2FFF => {
                let off = addr & 0xFFF;
                if off < 0x100 {
                    let src = (off / 4) as usize;
                    self.irq_map.get(src).copied().unwrap_or(0) as u32
                } else if off == 0x104 {
                    self.cpu_int_enable
                } else if off == 0x108 {
                    self.cpu_int_type
                } else if (0x118..0x194).contains(&off) {
                    let line = 1 + ((off - 0x118) / 4) as usize;
                    self.cpu_int_prio[line]
                } else if off == 0x194 {
                    self.cpu_int_thresh
                } else {
                    0
                }
            }
            _ => 0,
        }
    }

    pub fn read32(&mut self, addr: u32, now: u64) -> u32 {
        let _ = now;
        match addr {
            0x6000_0000..=0x6000_03FF if (addr & 0xFF) == 0x00 => {
                self.uart0_rx.pop_front().unwrap_or(0) as u32
            }
            0x6001_0000..=0x6001_0FFF if (addr & 0xFF) == 0x00 => {
                self.uart1_rx.pop_front().unwrap_or(0) as u32
            }
            0x6001_3000..=0x6001_3FFF if (addr & 0xFF) == 0x1C => {
                self.i2c0_rx_fifo
                    .pop_front()
                    .or_else(|| self.i2c0_fifo.pop_front())
                    .unwrap_or(0) as u32
            }
            0x6004_3000..=0x6004_3FFF if (addr & 0xFF) == 0x00 => {
                self.usb_jtag_rx.pop_front().unwrap_or(0) as u32
            }
            _ => self.peek32(addr),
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
            0x6000_9000 => self.io_mux_pin_ctrl = val,
            0x6000_9004..=0x6000_9FFF => {
                let idx = (((addr - 0x6000_9004) / 4) as usize).min(ESP32C3_PIN_COUNT - 1);
                self.io_mux[idx] = val;
            }
            // I2C0
            0x6001_3000..=0x6001_3FFF => match addr & 0xFF {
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
            // SPI2 (GPSPI2)
            0x6002_4000..=0x6002_4FFF => match addr & 0xFFF {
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
            // UART1
            0x6001_0000..=0x6001_0FFF => match addr & 0xFF {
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
            },
            // RMT (Ch0 TX -> WS2812 脉冲解码)
            0x6001_6000..=0x6001_6FFF => {
                let off = addr & 0xFFF;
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
            // GDMA (Ch0 TX -> GPSPI2)
            0x6003_F000..=0x6003_FFFF => match addr & 0xFFF {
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
                } else if (0x118..0x194).contains(&off) {
                    let line = 1 + ((off - 0x118) / 4) as usize;
                    self.cpu_int_prio[line] = val;
                } else if off == 0x194 {
                    self.cpu_int_thresh = val;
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

    pub fn take_gdma_tx_pending(&mut self) -> Option<u32> {
        self.gdma_tx_pending.take()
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
