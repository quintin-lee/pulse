mod analog_rmt;
mod comm;
mod gpio;
mod intc;
mod timer;

use std::collections::VecDeque;

use pulse_core::display::SpiTftBinding;
use pulse_core::events::{EventV2, MAX_FRAME_EVENTS_V2};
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
    pub spi_plugins: Vec<Box<dyn pulse_core::ext_bus::SpiSlave>>,
    pub uart_plugins: Vec<Box<dyn pulse_core::ext_bus::UartDevice>>,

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
            spi_plugins: Vec::new(),
            uart_plugins: Vec::new(),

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

    fn recompute_schedule(&mut self) {
        self.scheduler.clear();
        if self.systimer_next_cycle != u64::MAX && (self.systimer_int_ena & 1) != 0 {
            self.scheduler.schedule(self.systimer_next_cycle);
        }
        if self.timg0_next_cycle != u64::MAX && (self.timg0_int_ena & 1) != 0 {
            self.scheduler.schedule(self.timg0_next_cycle);
        }
    }

    /// 无副作用只读访问 ESP32-C3 外设寄存器（供调试器 / SVD 视图 / GDB 使用）
    pub fn peek32(&self, addr: u32) -> u32 {
        match addr {
            0x6000_0000..=0x6000_03FF => self.peek_uart0(addr & 0xFF),
            0x6000_4000..=0x6000_4FFF => self.peek_gpio(addr & 0xFFF),
            0x6000_8000..=0x6000_8FFF => self.peek_rtc_cntl(addr & 0xFFF),
            0x6000_9000..=0x6000_9FFF => self.peek_io_mux(addr),
            0x6001_0000..=0x6001_0FFF => self.peek_uart1(addr & 0xFF),
            0x6001_3000..=0x6001_3FFF => self.peek_i2c0(addr & 0xFF),
            0x6001_6000..=0x6001_6FFF => self.peek_rmt(addr & 0xFFF),
            0x6001_9000..=0x6001_9FFF => self.peek_ledc(addr & 0xFF),
            0x6001_F000..=0x6001_FFFF => self.peek_timg0(addr & 0xFFF),
            0x6002_3000..=0x6002_3FFF => self.peek_systimer(addr & 0xFFF),
            0x6002_4000..=0x6002_4FFF => self.peek_spi2(addr & 0xFFF),
            0x6003_F000..=0x6003_FFFF => self.peek_gdma(addr & 0xFFF),
            0x6004_0000..=0x6004_0FFF => self.peek_adc(addr & 0xFF),
            0x6004_3000..=0x6004_3FFF => self.peek_usb_jtag(addr & 0xFF),
            0x600C_0000..=0x600C_0FFF => self.peek_system(addr & 0xFFF),
            0x600C_2000..=0x600C_2FFF => self.peek_intc(addr & 0xFFF),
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
            0x6000_0000..=0x6000_03FF => self.write_uart0(addr & 0xFF, val, cyc_off),
            0x6000_4000..=0x6000_4FFF => self.write_gpio(addr & 0xFFF, val, cyc_off),
            0x6000_8000..=0x6000_8FFF => self.write_rtc_cntl(addr & 0xFFF, val),
            0x6000_9000..=0x6000_9FFF => self.write_io_mux(addr, val),
            0x6001_0000..=0x6001_0FFF => self.write_uart1(addr & 0xFF, val, cyc_off),
            0x6001_3000..=0x6001_3FFF => self.write_i2c0(addr & 0xFF, val, cyc_off),
            0x6001_6000..=0x6001_6FFF => self.write_rmt(addr & 0xFFF, val, cyc_off),
            0x6001_9000..=0x6001_9FFF => self.write_ledc(addr & 0xFF, val, cyc_off),
            0x6001_F000..=0x6001_FFFF => self.write_timg0(addr & 0xFFF, val, now),
            0x6002_3000..=0x6002_3FFF => self.write_systimer(addr & 0xFFF, val, now),
            0x6002_4000..=0x6002_4FFF => self.write_spi2(addr & 0xFFF, val, cyc_off),
            0x6003_F000..=0x6003_FFFF => self.write_gdma(addr & 0xFFF, val),
            0x6004_3000..=0x6004_3FFF => self.write_usb_jtag(addr & 0xFF, val, cyc_off),
            0x600C_0000..=0x600C_0FFF => self.write_system(addr & 0xFFF, val),
            0x600C_2000..=0x600C_2FFF => self.write_intc(addr & 0xFFF, val),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pulse_core::arch::PinLevel;
    use pulse_core::events::EventKind;

    #[test]
    fn i2c0_write_and_read_roundtrip_with_at24c02_slave() {
        let mut p = Esp32C3Peripherals::new();
        // Set target address to AT24C02 (0x50)
        p.write32(0x6001_30F8, 0x50, 0, 0);
        // Write memory offset 0x04 followed by two data bytes 0xAB, 0xCD
        p.write32(0x6001_301C, 0x04, 1, 0);
        p.write32(0x6001_301C, 0xAB, 2, 0);
        p.write32(0x6001_301C, 0xCD, 3, 0);
        p.write32(0x6001_3004, 1 << 5, 4, 0); // TRANS_START

        assert_eq!(
            p.events
                .iter()
                .filter(|e| e.kind == EventKind::I2cTx)
                .count(),
            3
        );
        // Verify first byte carries START marker (0x100)
        assert_eq!(p.events[0].value, 0x104);

        // Set read cursor back to 0x04 via write
        p.write32(0x6001_301C, 0x04, 5, 0);
        p.write32(0x6001_3004, 1 << 5, 6, 0);

        // Program I2C command 0: opcode=3 (READ), count=2
        p.write32(0x6001_3058, (3 << 11) | 2, 7, 0);
        p.write32(0x6001_3004, 1 << 5, 8, 0);

        assert_eq!(p.peek32(0x6001_3058) & (1 << 31), 1 << 31); // COMMAND_DONE
        assert_eq!(p.read32(0x6001_301C, 9), 0xAB);
        assert_eq!(p.read32(0x6001_301C, 10), 0xCD);
    }

    #[test]
    fn ledc_adc_and_rmt_ws2812_emit_expected_events() {
        let mut p = Esp32C3Peripherals::new();

        // LEDC ch1 duty = 500 permille (shifted left by 4)
        p.write32(0x6001_9014 + 0x08, 500 << 4, 10, 0);
        assert!(p
            .events
            .iter()
            .any(|e| e.kind == EventKind::PwmDuty && e.channel == 1 && e.value == 500));

        // SAR-ADC ch2 analog conversion (1650mV -> ~2047)
        p.set_pin_input(2, PinLevel::Analog(1650));
        assert_eq!(p.peek32(0x6004_0008), (1650 * 4095) / 3300);

        // RMT WS2812 pulse encode: 0xA5 = 0b1010_0101
        let byte: u8 = 0xA5;
        for i in 0..8 {
            let bit = (byte >> (7 - i)) & 1;
            let sym = if bit == 1 {
                (800u32) | (450u32 << 16)
            } else {
                (400u32) | (850u32 << 16)
            };
            p.write32(0x6001_6800 + (i * 4), sym, 20 + i as u64, 0);
        }
        p.write32(0x6001_6020, 1, 30, 0); // start RMT TX

        assert!(p
            .events
            .iter()
            .any(|e| e.kind == EventKind::SpiXfer && e.channel == 3 && e.value == 0xA5));
        assert_eq!(p.peek32(0x6001_6038) & 1, 1); // CH0_TX_END
    }
}
