mod analog_ctrl;
mod comm;
mod core_periph;
mod gpio;
mod rcc;
mod timer;
mod usart;

pub use analog_ctrl::{Adc1, Dma1, Dma2, Dma2Stream, DmaChannel, Exti, Iwdg, Stm32Rtc};
pub use comm::{I2c1, Spi};
pub use core_periph::{Nvic, Scb, SysTick};
pub use gpio::GpioBank;
pub use rcc::Rcc;
pub use timer::BasicTimer;
pub use usart::Usart;

use pulse_core::arch::PinLevel;
use pulse_core::display::SpiTftBinding;
use pulse_core::events::EventV2Buffer;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stm32Variant {
    F0,
    F1,
    F4,
}

/// STM32F0 / STM32F1 / STM32F4 统一外设总成
#[derive(Debug, Clone)]
pub struct Stm32Peripherals {
    pub variant: Stm32Variant,
    pub systick: SysTick,
    pub nvic: Nvic,
    pub scb: Scb,
    pub rcc: Rcc,
    pub flash_acr: u32,
    pub afio_regs: [u32; 8],
    pub exti: Exti,
    pub gpio: Vec<GpioBank>,
    pub usart: [Usart; 3],
    pub tim: [BasicTimer; 3],
    pub rtc: Stm32Rtc,
    pub i2c1: I2c1,
    pub adc1: Adc1,
    pub spi1: Spi,
    pub spi2: Spi,
    pub iwdg: Iwdg,
    pub dma1: Dma1,
    pub dma1_f4: Dma2,
    pub dma2: Dma2,
    pub tft: Option<SpiTftBinding>,
}

pub type Stm32F0Peripherals = Stm32Peripherals;

impl Stm32Peripherals {
    pub fn new(clock_hz: u32, flash_base: u32, variant: Stm32Variant) -> Self {
        let is_f1_or_f4 = matches!(variant, Stm32Variant::F1 | Stm32Variant::F4);
        let (u1_irq, u2_irq, t2_irq, t3_irq, spi1_irq, spi2_irq) = if is_f1_or_f4 {
            (37, 38, 28, 29, 35, 36)
        } else {
            (27, 28, 15, 16, 25, 26)
        };
        let gpio_count = if variant == Stm32Variant::F4 { 9 } else { 3 };
        let gpio = (0..gpio_count).map(|i| GpioBank::new(i, variant)).collect();
        Self {
            variant,
            systick: SysTick::new(clock_hz),
            nvic: Nvic::new(),
            scb: Scb::new(flash_base, variant),
            rcc: Rcc::new(variant),
            flash_acr: 0,
            afio_regs: [0; 8],
            exti: Exti::new(variant),
            gpio,
            usart: [
                Usart::new(0, u1_irq, variant),
                Usart::new(1, u2_irq, variant),
                Usart::new(2, 39, variant),
            ],
            tim: [
                BasicTimer::new(2, t2_irq, variant != Stm32Variant::F1),
                BasicTimer::new(3, t3_irq, false),
                BasicTimer::new(4, 30, false),
            ],
            rtc: Stm32Rtc::new(variant, clock_hz),
            i2c1: I2c1::new(variant),
            adc1: Adc1::new(variant),
            spi1: Spi::new(0, spi1_irq),
            spi2: Spi::new(1, spi2_irq),
            iwdg: Iwdg::new(clock_hz),
            dma1: Dma1::new(variant),
            dma1_f4: Dma2::new_dma1(),
            dma2: Dma2::new(),
            tft: None,
        }
    }

    pub fn reset(&mut self, clock_hz: u32, flash_base: u32) {
        self.systick.reset(clock_hz);
        self.nvic.reset();
        self.scb.reset(flash_base);
        self.rcc.reset();
        self.flash_acr = 0;
        self.afio_regs = [0; 8];
        self.exti.reset();
        for g in &mut self.gpio {
            g.reset();
        }
        for u in &mut self.usart {
            u.reset();
        }
        for t in &mut self.tim {
            t.reset();
        }
        self.rtc.reset(clock_hz);
        self.i2c1.reset();
        self.adc1.reset();
        self.spi1.reset();
        self.spi2.reset();
        self.iwdg.reset(clock_hz);
        self.dma1.reset();
        self.dma1_f4.reset();
        self.dma2.reset();
        if let Some(tft) = &mut self.tft {
            tft.display.reset();
        }
    }

    pub fn set_pin_input(
        &mut self,
        bank: usize,
        bit: u8,
        level: PinLevel,
        events: &mut EventV2Buffer,
        cycle_offset: u32,
    ) {
        if bank >= self.gpio.len() || bit >= 16 {
            return;
        }
        if let PinLevel::Analog(mv) = level {
            if let Some(ch) = Adc1::pin_to_channel(bank as u8, bit) {
                self.adc1.set_channel_mv(ch, mv);
            }
        }
        let mask = 1u16 << bit;
        let old_high = (self.gpio[bank].compute_pins() & mask) != 0;
        self.gpio[bank].set_pin_input(bit, level, events, cycle_offset);
        let new_high = (self.gpio[bank].compute_pins() & mask) != 0;
        let exticr: [u32; 4] = [
            self.afio_regs[2],
            self.afio_regs[3],
            self.afio_regs[4],
            self.afio_regs[5],
        ];
        self.exti
            .on_pin_change(bank as u8, bit, old_high, new_high, &exticr, &mut self.nvic);
    }

    pub fn sync_all(&mut self, now: u64) {
        if self.systick.sync(now) {
            self.scb.pend_systick();
        }
        for t in &mut self.tim {
            t.sync(now, &mut self.nvic);
        }
        let _ = self.iwdg.sync(now);
    }

    pub fn next_deadline(&self, now: u64) -> u64 {
        let mut d = self.systick.next_deadline(now);
        for t in &self.tim {
            d = d.min(t.next_deadline(now));
        }
        d.min(self.iwdg.next_deadline(now))
    }

    /// 无副作用只读访问外设寄存器（供调试器 / SVD 视图 / GDB 内存读取使用）
    pub fn peek32(&self, addr: u32) -> u32 {
        if self.variant == Stm32Variant::F4 {
            return match addr {
                0xE000_E010..=0xE000_E01F => self.systick.peek32(addr - 0xE000_E010),
                0xE000_E100..=0xE000_E4FF => self.nvic.read32(addr - 0xE000_E100),
                0xE000_ED00..=0xE000_ED8F => self.scb.read32(addr - 0xE000_ED00),
                0xE000_EF30..=0xE000_EF4F => self.scb.read_fpu_sysreg(addr - 0xE000_EF30),
                0x4002_0000..=0x4002_23FF => {
                    let bank = ((addr - 0x4002_0000) / 0x400) as usize;
                    let off = (addr - 0x4002_0000) % 0x400;
                    if bank < self.gpio.len() && off <= 0xFF {
                        self.gpio[bank].read32(off)
                    } else {
                        0
                    }
                }
                0x4002_3800..=0x4002_38FF => self.rcc.read32(addr - 0x4002_3800),
                0x4002_3C00 => self.flash_acr,
                0x4002_6000..=0x4002_60FF => self.dma1_f4.peek32(addr - 0x4002_6000),
                0x4002_6400..=0x4002_64FF => self.dma2.peek32(addr - 0x4002_6400),
                0x4000_0000..=0x4000_00FF => self.tim[0].peek32(addr - 0x4000_0000),
                0x4000_0400..=0x4000_04FF => self.tim[1].peek32(addr - 0x4000_0400),
                0x4000_0800..=0x4000_08FF => self.tim[2].peek32(addr - 0x4000_0800),
                0x4000_2800..=0x4000_28FF => self.rtc.read32(addr - 0x4000_2800, 0),
                0x4000_3000..=0x4000_300F => self.iwdg.peek32(addr - 0x4000_3000),
                0x4000_4400..=0x4000_44FF => self.usart[1].peek32(addr - 0x4000_4400),
                0x4000_4800..=0x4000_48FF => self.usart[2].peek32(addr - 0x4000_4800),
                0x4000_5400..=0x4000_54FF => self.i2c1.peek32(addr - 0x4000_5400),
                0x4001_1000..=0x4001_10FF => self.usart[0].peek32(addr - 0x4001_1000),
                0x4001_2000..=0x4001_20FF => self.adc1.peek32(addr - 0x4001_2000),
                0x4001_3000..=0x4001_30FF => self.spi1.peek32(addr - 0x4001_3000),
                0x4000_3800..=0x4000_38FF => self.spi2.peek32(addr - 0x4000_3800),
                0x4001_3800..=0x4001_381C => self.afio_regs[((addr - 0x4001_3800) >> 2) as usize],
                0x4001_3C00..=0x4001_3C1C => self.exti.read32(addr - 0x4001_3C00),
                _ => 0,
            };
        }
        match addr {
            0xE000_E010..=0xE000_E01F => self.systick.peek32(addr - 0xE000_E010),
            0xE000_E100..=0xE000_E4FF => self.nvic.read32(addr - 0xE000_E100),
            0xE000_ED00..=0xE000_ED8F => self.scb.read32(addr - 0xE000_ED00),
            0x4002_0000..=0x4002_00FF => self.dma1.peek32(addr - 0x4002_0000),
            0x4002_1000..=0x4002_10FF => self.rcc.read32(addr - 0x4002_1000),
            0x4002_2000 => self.flash_acr,
            0x4000_2800..=0x4000_28FF => self.rtc.read32(addr - 0x4000_2800, 0),
            0x4000_3000..=0x4000_300F => self.iwdg.peek32(addr - 0x4000_3000),
            0x4001_3800..=0x4001_38FF => self.usart[0].peek32(addr - 0x4001_3800),
            0x4000_4400..=0x4000_44FF => self.usart[1].peek32(addr - 0x4000_4400),
            0x4000_4800..=0x4000_48FF => self.usart[2].peek32(addr - 0x4000_4800),
            0x4000_0000..=0x4000_00FF => self.tim[0].peek32(addr - 0x4000_0000),
            0x4000_0400..=0x4000_04FF => self.tim[1].peek32(addr - 0x4000_0400),
            0x4000_0800..=0x4000_08FF => self.tim[2].peek32(addr - 0x4000_0800),
            0x4000_5400..=0x4000_54FF => self.i2c1.peek32(addr - 0x4000_5400),
            0x4001_2400..=0x4001_24FF => self.adc1.peek32(addr - 0x4001_2400),
            0x4001_3000..=0x4001_30FF => self.spi1.peek32(addr - 0x4001_3000),
            0x4000_3800..=0x4000_38FF => self.spi2.peek32(addr - 0x4000_3800),
            0x4001_0000..=0x4001_001C => self.afio_regs[((addr - 0x4001_0000) >> 2) as usize],
            0x4001_0400..=0x4001_041C => self.exti.read32(addr - 0x4001_0400),
            0x4800_0000..=0x4800_00FF if self.variant == Stm32Variant::F0 => {
                self.gpio[0].read32(addr - 0x4800_0000)
            }
            0x4800_0400..=0x4800_04FF if self.variant == Stm32Variant::F0 => {
                self.gpio[1].read32(addr - 0x4800_0400)
            }
            0x4800_0800..=0x4800_08FF if self.variant == Stm32Variant::F0 => {
                self.gpio[2].read32(addr - 0x4800_0800)
            }
            0x4001_0800..=0x4001_08FF if self.variant == Stm32Variant::F1 => {
                self.gpio[0].read32(addr - 0x4001_0800)
            }
            0x4001_0C00..=0x4001_0CFF if self.variant == Stm32Variant::F1 => {
                self.gpio[1].read32(addr - 0x4001_0C00)
            }
            0x4001_1000..=0x4001_10FF if self.variant == Stm32Variant::F1 => {
                self.gpio[2].read32(addr - 0x4001_1000)
            }
            _ => 0,
        }
    }

    pub fn read32(&mut self, addr: u32, now: u64) -> u32 {
        if self.variant == Stm32Variant::F4 {
            return match addr {
                0xE000_E010..=0xE000_E01F => {
                    self.systick.read32(addr - 0xE000_E010, now, &mut self.scb)
                }
                0xE000_E100..=0xE000_E4FF => self.nvic.read32(addr - 0xE000_E100),
                0xE000_ED00..=0xE000_ED8F => self.scb.read32(addr - 0xE000_ED00),
                0xE000_EF30..=0xE000_EF4F => self.scb.read_fpu_sysreg(addr - 0xE000_EF30),
                0x4002_0000..=0x4002_23FF => {
                    let bank = ((addr - 0x4002_0000) / 0x400) as usize;
                    let off = (addr - 0x4002_0000) % 0x400;
                    if bank < self.gpio.len() && off <= 0xFF {
                        self.gpio[bank].read32(off)
                    } else {
                        0
                    }
                }
                0x4002_3800..=0x4002_38FF => self.rcc.read32(addr - 0x4002_3800),
                0x4002_3C00 => self.flash_acr,
                0x4002_6000..=0x4002_60FF => self.dma1_f4.read32(addr - 0x4002_6000),
                0x4002_6400..=0x4002_64FF => self.dma2.read32(addr - 0x4002_6400),
                0x4000_0000..=0x4000_00FF => {
                    self.tim[0].read32(addr - 0x4000_0000, now, &mut self.nvic)
                }
                0x4000_0400..=0x4000_04FF => {
                    self.tim[1].read32(addr - 0x4000_0400, now, &mut self.nvic)
                }
                0x4000_0800..=0x4000_08FF => {
                    self.tim[2].read32(addr - 0x4000_0800, now, &mut self.nvic)
                }
                0x4000_2800..=0x4000_28FF => self.rtc.read32(addr - 0x4000_2800, now),
                0x4000_3000..=0x4000_300F => self.iwdg.read32(addr - 0x4000_3000),
                0x4000_4400..=0x4000_44FF => self.usart[1].read32(addr - 0x4000_4400),
                0x4000_4800..=0x4000_48FF => self.usart[2].read32(addr - 0x4000_4800),
                0x4000_5400..=0x4000_54FF => self.i2c1.read32(addr - 0x4000_5400),
                0x4001_1000..=0x4001_10FF => self.usart[0].read32(addr - 0x4001_1000),
                0x4001_2000..=0x4001_20FF => self.adc1.read32(addr - 0x4001_2000),
                0x4001_3000..=0x4001_30FF => self.spi1.read32(addr - 0x4001_3000),
                0x4000_3800..=0x4000_38FF => self.spi2.read32(addr - 0x4000_3800),
                0x4001_3800..=0x4001_381C => self.afio_regs[((addr - 0x4001_3800) >> 2) as usize],
                0x4001_3C00..=0x4001_3C1C => self.exti.read32(addr - 0x4001_3C00),
                _ => 0,
            };
        }
        match addr {
            0xE000_E010..=0xE000_E01F => {
                self.systick.read32(addr - 0xE000_E010, now, &mut self.scb)
            }
            0xE000_E100..=0xE000_E4FF => self.nvic.read32(addr - 0xE000_E100),
            0xE000_ED00..=0xE000_ED8F => self.scb.read32(addr - 0xE000_ED00),
            0x4002_0000..=0x4002_00FF => self.dma1.read32(addr - 0x4002_0000),
            0x4002_1000..=0x4002_10FF => self.rcc.read32(addr - 0x4002_1000),
            0x4002_2000 => self.flash_acr,
            0x4000_2800..=0x4000_28FF => self.rtc.read32(addr - 0x4000_2800, now),
            0x4000_3000..=0x4000_300F => self.iwdg.read32(addr - 0x4000_3000),
            0x4001_3800..=0x4001_38FF => self.usart[0].read32(addr - 0x4001_3800),
            0x4000_4400..=0x4000_44FF => self.usart[1].read32(addr - 0x4000_4400),
            0x4000_4800..=0x4000_48FF => self.usart[2].read32(addr - 0x4000_4800),
            0x4000_0000..=0x4000_00FF => {
                self.tim[0].read32(addr - 0x4000_0000, now, &mut self.nvic)
            }
            0x4000_0400..=0x4000_04FF => {
                self.tim[1].read32(addr - 0x4000_0400, now, &mut self.nvic)
            }
            0x4000_0800..=0x4000_08FF => {
                self.tim[2].read32(addr - 0x4000_0800, now, &mut self.nvic)
            }
            0x4000_5400..=0x4000_54FF => self.i2c1.read32(addr - 0x4000_5400),
            0x4001_2400..=0x4001_24FF => self.adc1.read32(addr - 0x4001_2400),
            0x4001_3000..=0x4001_30FF => self.spi1.read32(addr - 0x4001_3000),
            0x4000_3800..=0x4000_38FF => self.spi2.read32(addr - 0x4000_3800),
            // AFIO (F1) / SYSCFG (F0) & EXTI (F0/F1 共用)
            0x4001_0000..=0x4001_001C => self.afio_regs[((addr - 0x4001_0000) >> 2) as usize],
            0x4001_0400..=0x4001_041C => self.exti.read32(addr - 0x4001_0400),
            // STM32F0 GPIO
            0x4800_0000..=0x4800_00FF if self.variant == Stm32Variant::F0 => {
                self.gpio[0].read32(addr - 0x4800_0000)
            }
            0x4800_0400..=0x4800_04FF if self.variant == Stm32Variant::F0 => {
                self.gpio[1].read32(addr - 0x4800_0400)
            }
            0x4800_0800..=0x4800_08FF if self.variant == Stm32Variant::F0 => {
                self.gpio[2].read32(addr - 0x4800_0800)
            }
            // STM32F1 GPIO
            0x4001_0800..=0x4001_08FF if self.variant == Stm32Variant::F1 => {
                self.gpio[0].read32(addr - 0x4001_0800)
            }
            0x4001_0C00..=0x4001_0CFF if self.variant == Stm32Variant::F1 => {
                self.gpio[1].read32(addr - 0x4001_0C00)
            }
            0x4001_1000..=0x4001_10FF if self.variant == Stm32Variant::F1 => {
                self.gpio[2].read32(addr - 0x4001_1000)
            }
            _ => 0,
        }
    }

    pub fn write32(
        &mut self,
        addr: u32,
        val: u32,
        now: u64,
        events: &mut EventV2Buffer,
        cycle_offset: u32,
    ) {
        if self.variant == Stm32Variant::F4 {
            if (0x6C00_0000..=0x6FFF_FFFF).contains(&addr) {
                self.write_fsmc_tft16(addr, val as u16);
                return;
            }
            match addr {
                0xE000_E010..=0xE000_E01F => {
                    self.systick
                        .write32(addr - 0xE000_E010, val, now, &mut self.scb)
                }
                0xE000_E100..=0xE000_E4FF => self.nvic.write32(addr - 0xE000_E100, val),
                0xE000_ED00..=0xE000_ED8F => self.scb.write32(addr - 0xE000_ED00, val),
                0xE000_EF30..=0xE000_EF4F => self.scb.write_fpu_sysreg(addr - 0xE000_EF30, val),
                0x4002_0000..=0x4002_23FF => {
                    let bank = ((addr - 0x4002_0000) / 0x400) as usize;
                    let off = (addr - 0x4002_0000) % 0x400;
                    if bank < self.gpio.len() && off <= 0xFF {
                        self.gpio[bank].write32(off, val, events, cycle_offset);
                    }
                }
                0x4002_3800..=0x4002_38FF => self.rcc.write32(addr - 0x4002_3800, val),
                0x4002_3C00 => self.flash_acr = val,
                0x4002_6000..=0x4002_60FF => self.dma1_f4.write32(addr - 0x4002_6000, val),
                0x4002_6400..=0x4002_64FF => self.dma2.write32(addr - 0x4002_6400, val),
                0x4000_0000..=0x4000_00FF => self.tim[0].write32(
                    addr - 0x4000_0000,
                    val,
                    now,
                    &mut self.nvic,
                    events,
                    cycle_offset,
                ),
                0x4000_0400..=0x4000_04FF => self.tim[1].write32(
                    addr - 0x4000_0400,
                    val,
                    now,
                    &mut self.nvic,
                    events,
                    cycle_offset,
                ),
                0x4000_0800..=0x4000_08FF => self.tim[2].write32(
                    addr - 0x4000_0800,
                    val,
                    now,
                    &mut self.nvic,
                    events,
                    cycle_offset,
                ),
                0x4000_2800..=0x4000_28FF => self.rtc.write32(addr - 0x4000_2800, val, now),
                0x4000_3000..=0x4000_300F => self.iwdg.write32(addr - 0x4000_3000, val, now),
                0x4000_4400..=0x4000_44FF => self.usart[1].write32(
                    addr - 0x4000_4400,
                    val,
                    &mut self.nvic,
                    events,
                    cycle_offset,
                ),
                0x4000_4800..=0x4000_48FF => self.usart[2].write32(
                    addr - 0x4000_4800,
                    val,
                    &mut self.nvic,
                    events,
                    cycle_offset,
                ),
                0x4000_5400..=0x4000_54FF => {
                    self.i2c1
                        .write32(addr - 0x4000_5400, val, events, cycle_offset)
                }
                0x4001_1000..=0x4001_10FF => self.usart[0].write32(
                    addr - 0x4001_1000,
                    val,
                    &mut self.nvic,
                    events,
                    cycle_offset,
                ),
                0x4001_2000..=0x4001_20FF => {
                    self.adc1.write32(addr - 0x4001_2000, val, &mut self.nvic)
                }
                0x4001_3000..=0x4001_30FF => {
                    let off = addr - 0x4001_3000;
                    self.spi1
                        .write32(off, val, &mut self.nvic, events, cycle_offset);
                    if off == 0x0C {
                        self.forward_spi_to_tft(1, val);
                    }
                }
                0x4000_3800..=0x4000_38FF => {
                    let off = addr - 0x4000_3800;
                    self.spi2
                        .write32(off, val, &mut self.nvic, events, cycle_offset);
                    if off == 0x0C {
                        self.forward_spi_to_tft(2, val);
                    }
                }
                0x4001_3800..=0x4001_381C => {
                    self.afio_regs[((addr - 0x4001_3800) >> 2) as usize] = val;
                }
                0x4001_3C00..=0x4001_3C1C => {
                    self.exti.write32(addr - 0x4001_3C00, val, &mut self.nvic);
                }
                _ => {}
            }
            return;
        }
        match addr {
            0xE000_E010..=0xE000_E01F => {
                self.systick
                    .write32(addr - 0xE000_E010, val, now, &mut self.scb)
            }
            0xE000_E100..=0xE000_E4FF => self.nvic.write32(addr - 0xE000_E100, val),
            0xE000_ED00..=0xE000_ED8F => self.scb.write32(addr - 0xE000_ED00, val),
            0x4002_0000..=0x4002_00FF => self.dma1.write32(addr - 0x4002_0000, val),
            0x4002_1000..=0x4002_10FF => self.rcc.write32(addr - 0x4002_1000, val),
            0x4002_2000 => self.flash_acr = val,
            0x4000_2800..=0x4000_28FF => self.rtc.write32(addr - 0x4000_2800, val, now),
            0x4000_3000..=0x4000_300F => self.iwdg.write32(addr - 0x4000_3000, val, now),
            0x4001_3800..=0x4001_38FF => self.usart[0].write32(
                addr - 0x4001_3800,
                val,
                &mut self.nvic,
                events,
                cycle_offset,
            ),
            0x4000_4400..=0x4000_44FF => self.usart[1].write32(
                addr - 0x4000_4400,
                val,
                &mut self.nvic,
                events,
                cycle_offset,
            ),
            0x4000_4800..=0x4000_48FF => self.usart[2].write32(
                addr - 0x4000_4800,
                val,
                &mut self.nvic,
                events,
                cycle_offset,
            ),
            0x4000_0000..=0x4000_00FF => self.tim[0].write32(
                addr - 0x4000_0000,
                val,
                now,
                &mut self.nvic,
                events,
                cycle_offset,
            ),
            0x4000_0400..=0x4000_04FF => self.tim[1].write32(
                addr - 0x4000_0400,
                val,
                now,
                &mut self.nvic,
                events,
                cycle_offset,
            ),
            0x4000_0800..=0x4000_08FF => self.tim[2].write32(
                addr - 0x4000_0800,
                val,
                now,
                &mut self.nvic,
                events,
                cycle_offset,
            ),
            0x4000_5400..=0x4000_54FF => {
                self.i2c1
                    .write32(addr - 0x4000_5400, val, events, cycle_offset)
            }
            0x4001_2400..=0x4001_24FF => self.adc1.write32(addr - 0x4001_2400, val, &mut self.nvic),
            0x4001_3000..=0x4001_30FF => {
                let off = addr - 0x4001_3000;
                self.spi1
                    .write32(off, val, &mut self.nvic, events, cycle_offset);
                if off == 0x0C {
                    self.forward_spi_to_tft(1, val);
                }
            }
            0x4000_3800..=0x4000_38FF => {
                let off = addr - 0x4000_3800;
                self.spi2
                    .write32(off, val, &mut self.nvic, events, cycle_offset);
                if off == 0x0C {
                    self.forward_spi_to_tft(2, val);
                }
            }
            0x4001_0000..=0x4001_001C => {
                self.afio_regs[((addr - 0x4001_0000) >> 2) as usize] = val;
            }
            0x4001_0400..=0x4001_041C => {
                self.exti.write32(addr - 0x4001_0400, val, &mut self.nvic);
            }
            0x4800_0000..=0x4800_00FF if self.variant == Stm32Variant::F0 => {
                self.gpio[0].write32(addr - 0x4800_0000, val, events, cycle_offset)
            }
            0x4800_0400..=0x4800_04FF if self.variant == Stm32Variant::F0 => {
                self.gpio[1].write32(addr - 0x4800_0400, val, events, cycle_offset)
            }
            0x4800_0800..=0x4800_08FF if self.variant == Stm32Variant::F0 => {
                self.gpio[2].write32(addr - 0x4800_0800, val, events, cycle_offset)
            }
            0x4001_0800..=0x4001_08FF if self.variant == Stm32Variant::F1 => {
                self.gpio[0].write32(addr - 0x4001_0800, val, events, cycle_offset)
            }
            0x4001_0C00..=0x4001_0CFF if self.variant == Stm32Variant::F1 => {
                self.gpio[1].write32(addr - 0x4001_0C00, val, events, cycle_offset)
            }
            0x4001_1000..=0x4001_10FF if self.variant == Stm32Variant::F1 => {
                self.gpio[2].write32(addr - 0x4001_1000, val, events, cycle_offset)
            }
            _ => {}
        }
    }

    /// STM32F407 FSMC Bank1 NE4 16-bit 8080 并口 TFT 快速写入。
    ///
    /// 默认按正点原子 Explorer 约定使用地址线 A6（16-bit 模式下字节偏移 bit 7 = `0x80`）：
    /// - `0x6C00_0000` (A6 = 0): 命令寄存器 (`write_cmd`)
    /// - `0x6C00_0080` (A6 = 1): 数据寄存器 (`write_data16`)
    pub fn write_fsmc_tft16(&mut self, addr: u32, val: u16) {
        if self.variant != Stm32Variant::F4 {
            return;
        }
        let Some(tft) = &mut self.tft else {
            return;
        };
        if (addr & 0x80) != 0 {
            tft.display.write_data16(val);
        } else {
            tft.display.write_cmd((val & 0xFF) as u8);
        }
    }

    fn read_flat_pin(gpio: &[GpioBank], pin: u8) -> bool {
        let bank = (pin / 16) as usize;
        let bit = pin % 16;
        gpio.get(bank)
            .map(|g| (g.odr & (1 << bit)) != 0)
            .unwrap_or(false)
    }

    fn forward_spi_to_tft(&mut self, bus: u8, val: u32) {
        let Some(tft) = &mut self.tft else {
            return;
        };
        let matches_bus = match bus {
            1 => tft.spi_channel == 0 || tft.spi_channel == 1,
            2 => tft.spi_channel == 2,
            _ => false,
        };
        if !matches_bus {
            return;
        }
        let gpio = &self.gpio;
        let cr1 = if bus == 2 {
            self.spi2.cr1
        } else {
            self.spi1.cr1
        };
        let dff_16bit = (cr1 & (1 << 11)) != 0;
        if dff_16bit {
            tft.on_spi_tx_byte(((val >> 8) & 0xFF) as u8, |p| Self::read_flat_pin(gpio, p));
            tft.on_spi_tx_byte((val & 0xFF) as u8, |p| Self::read_flat_pin(gpio, p));
        } else {
            tft.on_spi_tx_byte((val & 0xFF) as u8, |p| Self::read_flat_pin(gpio, p));
        }
    }
}
