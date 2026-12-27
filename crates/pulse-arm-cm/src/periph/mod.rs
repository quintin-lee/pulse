mod adc;
mod can;
pub mod caps;
mod comm;
mod core_periph;
mod crc_rng;
mod dac;
mod dbg_sys;
mod dcmi;
mod dma;
mod eth;
mod exti;
mod gpio;
pub mod pinmap;
mod pwr_bkp;
pub mod rcc;
mod rtc_wdt;
mod sdio;
mod timer;
mod usart;
mod usb;
pub mod usbpd;
pub mod wb_ipc;
mod wwdg;

pub use adc::{Adc1, AdcCommon};
pub use can::{CanController, CanFrame};
pub use caps::{
    CAP_CAN, CAP_CSS, CAP_DCMI, CAP_ETH, CAP_FSMC, CAP_I2C4, CAP_I2C5, CAP_LSE, CAP_OTG_HS,
    CAP_P2P, CAP_RNG, CAP_SPI4, CAP_SPI5, CAP_TIM15_17, CAP_USBPD,
};
pub use comm::{I2c, I2c1, Spi};
pub use core_periph::{CoreDebug, Dwt, Itm, Mpu, Nvic, Scb, SysTick};
pub use crc_rng::{CrcUnit, RngUnit};
pub use dac::Dac;
pub use dbg_sys::{read_sys_rom8, DbgMcu};
pub use dcmi::Dcmi;
pub use dma::{
    Dma1, Dma2, Dma2Stream, DmaChannel, DmaRequest, P2pHandoff, P2pLink, DMA_ELEM_CYCLES,
    DMA_P2P_HANDOFF_CYCLES,
};
pub use eth::EthMac;
pub use exti::Exti;
pub use gpio::GpioBank;
use pulse_core::arch::PinLevel;
use pulse_core::display::SpiTftBinding;
use pulse_core::events::EventV2Buffer;
pub use pwr_bkp::{Bkp, FlashCtrl, FlashOp, FsmcCtrl, LowPowerMode, Pwr};
pub use rcc::{ClockTree, Rcc};
pub use rtc_wdt::{Iwdg, Stm32Rtc};
pub use sdio::{sd_crc7, SdCardState, Sdio};
pub use timer::BasicTimer;
pub use usart::Usart;
pub use usb::{UsbFsDev, UsbOtg};
pub use usbpd::UsbPd;
pub use wwdg::Wwdg;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stm32Variant {
    F0,
    F1,
    F4,
    C0,
    G0,
    L4,
    H7,
    Wb,
}

impl Stm32Variant {
    #[inline(always)]
    pub const fn is_cortex_m0_class(self) -> bool {
        matches!(self, Self::F0 | Self::C0 | Self::G0)
    }

    #[inline(always)]
    pub const fn has_vtor(self) -> bool {
        !matches!(self, Self::F0)
    }

    #[inline(always)]
    pub const fn has_fpu(self) -> bool {
        matches!(self, Self::F4 | Self::L4 | Self::H7 | Self::Wb)
    }

    #[inline(always)]
    pub const fn has_mpu(self) -> bool {
        matches!(self, Self::F4 | Self::L4 | Self::H7 | Self::Wb)
    }

    /// USART CR1/ISR/RDR/TDR, I2C TIMINGR/CR2/ISR/TXDR/RXDR, ADC CHSELR/DR, CRC INIT/REV
    #[inline(always)]
    pub const fn uses_v2_comm(self) -> bool {
        matches!(
            self,
            Self::F0 | Self::C0 | Self::G0 | Self::L4 | Self::H7 | Self::Wb
        )
    }

    #[inline(always)]
    pub const fn uses_moder_gpio(self) -> bool {
        !matches!(self, Self::F1)
    }

    #[inline(always)]
    pub const fn uses_f4_dma(self) -> bool {
        matches!(self, Self::F4 | Self::H7)
    }

    #[inline(always)]
    pub const fn uses_f4_rcc_layout(self) -> bool {
        matches!(self, Self::F4 | Self::H7)
    }

    #[inline(always)]
    pub const fn uses_f4_pwr_flash(self) -> bool {
        matches!(self, Self::F4 | Self::H7)
    }
}

/// STM32F0 / STM32F1 / STM32F4 统一外设总成
pub struct Stm32Peripherals {
    pub variant: Stm32Variant,
    pub has_fsmc: bool,
    pub caps: u64,
    pub cycle_accurate_timing: bool,
    /// DMA 周期级推进（逐元素按 `DMA_ELEM_CYCLES` 占用总线周期，默认 false 为即时整段搬运）
    pub dma_cycle_accurate: bool,
    /// CSSI 向量号：仅 F401/F411（Some(2)）；F407 slot2=TSC、F1/F0 无 CSSI → None
    pub cssi_irq: Option<u8>,
    pub systick: SysTick,
    pub nvic: Nvic,
    pub scb: Scb,
    pub mpu: Mpu,
    pub core_debug: CoreDebug,
    pub dwt: Dwt,
    pub itm: Itm,
    pub rcc: Rcc,
    pub flash: FlashCtrl,
    pub pwr: Pwr,
    pub bkp: Bkp,
    pub fsmc: FsmcCtrl,
    pub crc: CrcUnit,
    pub rng: RngUnit,
    pub dbgmcu: DbgMcu,
    pub afio_regs: [u32; 8],
    pub dmamux_regs: [u32; 16],
    pub qspi_regs: [u32; 16],
    pub exti: Exti,
    pub gpio: Vec<GpioBank>,
    /// USART1..3, UART4, UART5, USART6
    pub usart: [Usart; 6],
    /// TIM2, TIM3, TIM4
    pub tim: [BasicTimer; 3],
    pub tim1: BasicTimer,
    pub tim5: BasicTimer,
    pub tim6: BasicTimer,
    pub tim7: BasicTimer,
    pub tim8: BasicTimer,
    pub tim12: BasicTimer,
    pub tim13: BasicTimer,
    pub tim14: BasicTimer,
    pub tim15: BasicTimer,
    pub tim16: BasicTimer,
    pub tim17: BasicTimer,
    /// F0: TIM14/15/16/17; F4: TIM9/10/11
    pub tim_ext: [BasicTimer; 4],
    pub rtc: Stm32Rtc,
    pub i2c1: I2c1,
    pub i2c2: I2c1,
    pub i2c3: I2c1,
    pub i2c4: I2c1,
    pub i2c5: I2c1,
    pub adc1: Adc1,
    pub adc2: Adc1,
    pub adc3: Adc1,
    pub adc_common: AdcCommon,
    pub dac: Dac,
    pub spi1: Spi,
    pub spi2: Spi,
    pub spi3: Spi,
    pub spi4: Spi,
    pub spi5: Spi,
    pub i2s2ext: Spi,
    pub i2s3ext: Spi,
    pub can1: CanController,
    pub can2: CanController,
    pub sdio: Sdio,
    pub usb_fs: UsbFsDev,
    pub usb_otg_fs: UsbOtg,
    pub usb_otg_hs: UsbOtg,
    pub eth: EthMac,
    pub dcmi: Dcmi,
    pub usbpd: UsbPd,
    pub ipcc: wb_ipc::Ipcc,
    pub hsem: wb_ipc::Hsem,
    pub iwdg: Iwdg,
    pub wwdg: Wwdg,
    pub dma1: Dma1,
    pub dma2_f1: Dma1,
    pub dma1_f4: Dma2,
    pub dma2: Dma2,
    pub pending_dma_requests: Vec<DmaRequest>,
    pub pending_trgo: Vec<(u8, u32)>,
    pub tft: Option<SpiTftBinding>,
    pub spi_plugins: Vec<Box<dyn pulse_core::ext_bus::SpiSlave>>,
    pub uart_plugins: Vec<Box<dyn pulse_core::ext_bus::UartDevice>>,
    pub can_plugins: Vec<Box<dyn pulse_core::ext_bus::CanNode>>,
    pub pin32_plugins: Vec<Box<dyn pulse_core::ext_bus::PinDevice32>>,
    pub eth_backend: Option<Box<dyn pulse_core::ext_bus::EthBackend>>,
    pub usb_host_backend: Option<Box<dyn pulse_core::ext_bus::UsbHostBackend>>,
}

impl std::fmt::Debug for Stm32Peripherals {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Stm32Peripherals")
            .field("variant", &self.variant)
            .field("caps", &self.caps)
            .field("spi_plugins", &self.spi_plugins.len())
            .field("uart_plugins", &self.uart_plugins.len())
            .field("can_plugins", &self.can_plugins.len())
            .field("pin32_plugins", &self.pin32_plugins.len())
            .field("eth_backend", &self.eth_backend.as_ref().map(|b| b.name()))
            .field(
                "usb_host_backend",
                &self.usb_host_backend.as_ref().map(|b| b.name()),
            )
            .finish()
    }
}

pub type Stm32F0Peripherals = Stm32Peripherals;

#[derive(Clone, Copy)]
enum PeriphTarget {
    SysTick,
    Nvic,
    Scb,
    Mpu,
    CoreDebug,
    Dwt,
    Itm,
    FpuSysReg,
    Gpio(usize),
    Rcc,
    Flash,
    Pwr,
    Bkp,
    Fsmc,
    Crc,
    Rng,
    DbgMcu,
    Dma1,
    Dma2F1,
    Dma1F4,
    Dma2,
    Dma1P2p,
    Tim(usize),
    Tim1,
    Tim5,
    Tim6,
    Tim7,
    Tim8,
    Tim12,
    Tim13,
    Tim14,
    Tim15,
    Tim16,
    Tim17,
    TimExt(usize),
    Rtc,
    Iwdg,
    Wwdg,
    Usart(usize),
    I2c(usize),
    Adc(usize),
    AdcCommon,
    Dac,
    Spi(usize),
    I2sExt(usize),
    Can(usize),
    Sdio,
    UsbFs,
    UsbFsPma,
    UsbOtg(usize),
    Eth,
    Dcmi,
    UsbPd,
    Ipcc,
    Hsem,
    Afio(usize),
    DmaMux(usize),
    Qspi(usize),
    Exti,
}

impl Stm32Peripherals {
    pub fn new(clock_hz: u32, flash_base: u32, variant: Stm32Variant) -> Self {
        Self::new_with_config(
            clock_hz,
            flash_base,
            variant,
            if variant == Stm32Variant::F4 { 9 } else { 3 },
            variant == Stm32Variant::F4,
            false,
            0,
        )
    }

    pub fn new_with_config(
        clock_hz: u32,
        flash_base: u32,
        variant: Stm32Variant,
        gpio_count: usize,
        has_fsmc: bool,
        high_density: bool,
        caps: u64,
    ) -> Self {
        let is_f1_or_f4 = matches!(
            variant,
            Stm32Variant::F1
                | Stm32Variant::F4
                | Stm32Variant::L4
                | Stm32Variant::H7
                | Stm32Variant::Wb
        );
        let (u1_irq, u2_irq, t1_irq, t2_irq, t3_irq, spi1_irq, spi2_irq) = if is_f1_or_f4 {
            (37, 38, 25, 28, 29, 35, 36)
        } else {
            (27, 28, 13, 15, 16, 25, 26)
        };
        let (i2c1_irq, i2c2_irq, i2c3_irq) = if variant.is_cortex_m0_class() {
            (23, 24, 24)
        } else {
            (31, 33, 72)
        };
        let (tim_ext0_irq, tim_ext1_irq, tim_ext2_irq, tim_ext3_irq) =
            if variant.is_cortex_m0_class() {
                (19, 20, 21, 22) // TIM14/15/16/17
            } else {
                (24, 25, 26, 27) // F4 TIM9/10/11
            };
        let gpio = (0..gpio_count)
            .map(|i| GpioBank::new(i as u8, variant))
            .collect();
        Self {
            variant,
            has_fsmc,
            caps,
            cycle_accurate_timing: false,
            dma_cycle_accurate: false,
            cssi_irq: None,
            systick: SysTick::new(clock_hz),
            nvic: Nvic::new(),
            scb: Scb::new(flash_base, variant),
            mpu: Mpu::new(variant),
            core_debug: CoreDebug::new(),
            dwt: Dwt::new(),
            itm: Itm::new(),
            rcc: {
                let mut r = Rcc::new(variant);
                r.caps = caps;
                r
            },
            flash: FlashCtrl::new(variant),
            pwr: Pwr::new(variant),
            bkp: Bkp::new(),
            fsmc: FsmcCtrl::new(),
            crc: CrcUnit::new(variant),
            rng: RngUnit::new(),
            dbgmcu: DbgMcu::new_with_density(variant, high_density),
            afio_regs: [0; 8],
            dmamux_regs: [0; 16],
            qspi_regs: [0; 16],
            exti: Exti::new(variant),
            gpio,
            usart: [
                Usart::new(0, u1_irq, variant),
                Usart::new(1, u2_irq, variant),
                Usart::new(2, 39, variant),
                Usart::new(3, 52, variant), // UART4
                Usart::new(4, 53, variant), // UART5
                Usart::new(
                    5,
                    if variant == Stm32Variant::L4 { 70 } else { 71 },
                    variant,
                ), // USART6 (F4) / LPUART1 (L4)
            ],
            tim: [
                BasicTimer::new(2, t2_irq, variant != Stm32Variant::F1),
                BasicTimer::new(3, t3_irq, false),
                BasicTimer::new(4, 30, false),
            ],
            tim1: if variant.is_cortex_m0_class() {
                BasicTimer::new_advanced_with_brk(1, t1_irq, 13)
            } else {
                BasicTimer::new_advanced(1, t1_irq)
            },
            tim5: BasicTimer::new(5, 50, true),
            tim6: BasicTimer::new(6, 54, false),
            tim7: BasicTimer::new(7, 55, false),
            tim8: BasicTimer::new_advanced(8, 44),
            tim12: BasicTimer::new(12, 43, false),
            tim13: BasicTimer::new(13, 44, false),
            tim14: BasicTimer::new(14, 45, false),
            tim15: BasicTimer::new_general_with_bdtr(
                15,
                if variant == Stm32Variant::L4 { 24 } else { 76 },
                if variant == Stm32Variant::L4 { 24 } else { 76 },
                2,
            ),
            tim16: BasicTimer::new_general_with_bdtr(
                16,
                if matches!(variant, Stm32Variant::L4 | Stm32Variant::Wb) {
                    25
                } else {
                    74
                },
                if matches!(variant, Stm32Variant::L4 | Stm32Variant::Wb) {
                    25
                } else {
                    74
                },
                1,
            ),
            tim17: BasicTimer::new_general_with_bdtr(
                17,
                if matches!(variant, Stm32Variant::L4 | Stm32Variant::Wb) {
                    26
                } else {
                    75
                },
                if matches!(variant, Stm32Variant::L4 | Stm32Variant::Wb) {
                    26
                } else {
                    75
                },
                1,
            ),
            tim_ext: if variant.is_cortex_m0_class() {
                [
                    BasicTimer::new(14, tim_ext0_irq, false),
                    BasicTimer::new_general_with_bdtr(15, tim_ext1_irq, tim_ext1_irq, 2),
                    BasicTimer::new_general_with_bdtr(16, tim_ext2_irq, tim_ext2_irq, 1),
                    BasicTimer::new_general_with_bdtr(17, tim_ext3_irq, tim_ext3_irq, 1),
                ]
            } else {
                [
                    BasicTimer::new(14, tim_ext0_irq, false),
                    BasicTimer::new(15, tim_ext1_irq, false),
                    BasicTimer::new(16, tim_ext2_irq, false),
                    BasicTimer::new(17, tim_ext3_irq, false),
                ]
            },
            rtc: Stm32Rtc::new(variant, clock_hz),
            i2c1: I2c1::new_channel(variant, 1, i2c1_irq),
            i2c2: I2c1::new_channel(variant, 2, i2c2_irq),
            i2c3: I2c1::new_channel(variant, 3, i2c3_irq),
            i2c4: I2c1::new_channel(variant, 4, 72), // 虚拟超集：复用 I2C3 EV=72/ER=73
            i2c5: I2c1::new_channel(variant, 5, 72),
            adc1: Adc1::new(variant),
            adc2: Adc1::new_with_irq(variant, 18),
            adc3: Adc1::new_with_irq(variant, if variant == Stm32Variant::F4 { 18 } else { 47 }),
            adc_common: AdcCommon::default(),
            dac: Dac::new(),
            spi1: Spi::new(0, spi1_irq),
            spi2: Spi::new(1, spi2_irq),
            spi3: Spi::new(2, 51),
            spi4: Spi::new(5, 51), // 虚拟超集：复用 SPI3 IRQ
            spi5: Spi::new(6, 51),
            i2s2ext: Spi::new(3, spi2_irq),
            i2s3ext: Spi::new(4, 51),
            can1: CanController::new(19, 20, 21),
            can2: CanController::new(63, 64, 65),
            sdio: Sdio::new(),
            usb_fs: UsbFsDev::new(),
            usb_otg_fs: UsbOtg::new(67),
            usb_otg_hs: UsbOtg::new(77),
            eth: EthMac::new(),
            dcmi: Dcmi::new(),
            usbpd: UsbPd::new_with_irq(if variant == Stm32Variant::G0 { 8 } else { 82 }),
            ipcc: wb_ipc::Ipcc::new(44, 45),
            hsem: wb_ipc::Hsem::new(46),
            iwdg: Iwdg::new(clock_hz),
            wwdg: Wwdg::new(),
            dma1: Dma1::new(variant),
            dma2_f1: Dma1::new_f1_dma2(),
            dma1_f4: Dma2::new_dma1(),
            dma2: Dma2::new(),
            pending_dma_requests: Vec::new(),
            pending_trgo: Vec::new(),
            tft: None,
            spi_plugins: Vec::new(),
            uart_plugins: Vec::new(),
            can_plugins: Vec::new(),
            pin32_plugins: Vec::new(),
            eth_backend: None,
            usb_host_backend: None,
        }
    }

    pub fn reset(&mut self, clock_hz: u32, flash_base: u32) {
        self.systick.reset(clock_hz);
        self.nvic.reset();
        self.scb.reset(flash_base);
        self.mpu.reset();
        self.core_debug.reset();
        self.dwt.reset();
        self.itm.reset();
        self.rcc.reset();
        self.rcc.caps = self.caps; // Rcc::reset 以 Self::new 重建，需重注入 caps
        self.flash.reset();
        self.pwr.reset();
        self.bkp.reset();
        self.fsmc.reset();
        self.crc.reset();
        self.rng.reset();
        self.dbgmcu.reset();
        self.afio_regs = [0; 8];
        self.dmamux_regs = [0; 16];
        self.qspi_regs = [0; 16];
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
        self.tim1.reset();
        self.tim5.reset();
        self.tim6.reset();
        self.tim7.reset();
        self.tim8.reset();
        self.tim12.reset();
        self.tim13.reset();
        self.tim14.reset();
        self.tim15.reset();
        self.tim16.reset();
        self.tim17.reset();
        for t in &mut self.tim_ext {
            t.reset();
        }
        self.rtc.reset(clock_hz);
        self.i2c1.reset();
        self.i2c2.reset();
        self.i2c3.reset();
        self.i2c4.reset();
        self.i2c5.reset();
        self.adc1.reset();
        self.adc2.reset();
        self.adc3.reset();
        self.adc_common.reset();
        self.dac.reset();
        self.spi1.reset();
        self.spi2.reset();
        self.spi3.reset();
        self.spi4.reset();
        self.spi5.reset();
        self.i2s2ext.reset();
        self.i2s3ext.reset();
        self.can1.reset();
        self.can2.reset();
        self.sdio.reset();
        self.usb_fs.reset();
        self.usb_otg_fs.reset();
        self.usb_otg_hs.reset();
        self.eth.reset();
        self.dcmi.reset();
        self.usbpd.reset();
        self.ipcc.reset();
        self.hsem.reset();
        self.iwdg.reset(clock_hz);
        self.wwdg.reset();
        self.dma1.reset();
        self.dma2_f1.reset();
        self.dma1_f4.reset();
        self.dma2.reset();
        self.pending_dma_requests.clear();
        self.pending_trgo.clear();
        if let Some(tft) = &mut self.tft {
            tft.display.reset();
        }
        for s in &mut self.spi_plugins {
            s.reset_protocol();
        }
        for u in &mut self.uart_plugins {
            u.reset_protocol();
        }
        for c in &mut self.can_plugins {
            c.reset_protocol();
        }
        for p in &mut self.pin32_plugins {
            p.reset_protocol();
        }
        if let Some(b) = &mut self.eth_backend {
            b.reset_protocol();
        }
        if let Some(u) = &mut self.usb_host_backend {
            u.reset();
        }
    }

    fn sync_dac_to_adc(&mut self) {
        // PA4 = ADC channel 4 (DAC1_OUT), PA5 = ADC channel 5 (DAC2_OUT)
        for (ch, adc_ch) in [(0usize, 4usize), (1usize, 5usize)] {
            if let Some(mv) = self.dac.channel_mv(ch) {
                self.adc1.set_channel_mv(adc_ch, mv);
                self.adc2.set_channel_mv(adc_ch, mv);
                self.adc3.set_channel_mv(adc_ch, mv);
            }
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
                self.adc2.set_channel_mv(ch, mv);
                self.adc3.set_channel_mv(ch, mv);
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
        self.update_timer_clock_divs(0);
    }

    pub fn set_dma_cycle_accurate_timing(&mut self, enabled: bool) {
        self.dma_cycle_accurate = enabled;
        if !enabled {
            self.dma1.clear_accurate();
            self.dma2_f1.clear_accurate();
            self.dma1_f4.clear_accurate();
            self.dma2.clear_accurate();
        }
    }

    pub fn set_cycle_accurate_timing(&mut self, enabled: bool) {
        self.cycle_accurate_timing = enabled;
        for u in &mut self.usart {
            u.cycle_accurate = enabled;
        }
        self.spi1.cycle_accurate = enabled;
        self.spi2.cycle_accurate = enabled;
        self.spi3.cycle_accurate = enabled;
        self.spi4.cycle_accurate = enabled;
        self.spi5.cycle_accurate = enabled;
        self.i2c1.cycle_accurate = enabled;
        self.i2c2.cycle_accurate = enabled;
        self.i2c3.cycle_accurate = enabled;
        self.i2c4.cycle_accurate = enabled;
        self.i2c5.cycle_accurate = enabled;
        self.adc1.cycle_accurate = enabled;
        self.adc2.cycle_accurate = enabled;
        self.adc3.cycle_accurate = enabled;
    }

    pub fn sync_all(&mut self, now: u64) {
        let mut scratch = EventV2Buffer::new();
        self.sync_all_with_events(now, &mut scratch, 0);
    }

    pub fn sync_all_with_events(&mut self, now: u64, events: &mut EventV2Buffer, frame_start: u64) {
        if self.systick.sync(now) {
            self.scb.pend_systick();
        }
        self.dwt.sync(now, self.core_debug.trcena());
        self.tim1.sync(now, &mut self.nvic);
        for t in &mut self.tim {
            t.sync(now, &mut self.nvic);
        }
        self.tim5.sync(now, &mut self.nvic);
        self.tim6.sync(now, &mut self.nvic);
        self.tim7.sync(now, &mut self.nvic);
        self.tim8.sync(now, &mut self.nvic);
        self.tim12.sync(now, &mut self.nvic);
        self.tim13.sync(now, &mut self.nvic);
        self.tim14.sync(now, &mut self.nvic);
        self.tim15.sync(now, &mut self.nvic);
        self.tim16.sync(now, &mut self.nvic);
        self.tim17.sync(now, &mut self.nvic);
        for t in &mut self.tim_ext {
            t.sync(now, &mut self.nvic);
        }
        self.rtc.sync(now, &mut self.nvic);
        if self.rtc.exti_wkup_pending {
            self.rtc.exti_wkup_pending = false;
            self.exti.pr |= 1 << 22;
        }
        let _ = self.iwdg.sync(now);
        self.wwdg.sync(now, &mut self.nvic);
        if self.cycle_accurate_timing {
            for u in &mut self.usart {
                u.sync(now, &mut self.nvic, Some((events, frame_start)));
            }
            self.spi1
                .sync(now, &mut self.nvic, Some((events, frame_start)));
            self.spi2
                .sync(now, &mut self.nvic, Some((events, frame_start)));
            self.spi3
                .sync(now, &mut self.nvic, Some((events, frame_start)));
            self.spi4
                .sync(now, &mut self.nvic, Some((events, frame_start)));
            self.spi5
                .sync(now, &mut self.nvic, Some((events, frame_start)));
            self.i2c1
                .sync(now, &mut self.nvic, Some((events, frame_start)));
            self.i2c2
                .sync(now, &mut self.nvic, Some((events, frame_start)));
            self.i2c3
                .sync(now, &mut self.nvic, Some((events, frame_start)));
            self.i2c4
                .sync(now, &mut self.nvic, Some((events, frame_start)));
            self.i2c5
                .sync(now, &mut self.nvic, Some((events, frame_start)));
            let d0 = self.adc1.sync(now, &mut self.nvic);
            let d1 = self.adc2.sync(now, &mut self.nvic);
            let d2 = self.adc3.sync(now, &mut self.nvic);
            if d0 {
                self.push_dma_request(DmaRequest::Adc(0));
            }
            if d1 {
                self.push_dma_request(DmaRequest::Adc(1));
            }
            if d2 {
                self.push_dma_request(DmaRequest::Adc(2));
            }
            if (d0 || d1) && self.variant == Stm32Variant::F4 && (self.adc_common.ccr & 0x1F) != 0 {
                self.adc_common.cdr = (self.adc1.dr & 0xFFFF) | ((self.adc2.dr & 0xFFFF) << 16);
            }
        }
        self.route_timer_events(now);
        self.sync_timer_pwm_pins(Some((events, now.saturating_sub(frame_start) as u32)));
        self.poll_can_plugins();
        if let Some(b) = self.eth_backend.as_mut() {
            while let Some(frame) = b.poll_rx_frame() {
                self.eth.inject_rx_frame(frame);
            }
        }
        self.pump_usb_host();
    }

    /// 推送设备 IN 端点数据到虚拟 USB 主机，并在 RX 空闲时注入下一包 SETUP/OUT 数据
    pub fn pump_usb_host(&mut self) {
        let Some(host) = self.usb_host_backend.as_mut() else {
            return;
        };
        if matches!(self.variant, Stm32Variant::F1 | Stm32Variant::Wb) {
            while let Some((ep, pkt)) = self.usb_fs.tx_packets.pop_front() {
                host.on_device_tx(ep, &pkt);
            }
            if (self.usb_fs.cntr & 1) == 0 && (self.usb_fs.epr[0] & 0x8000) == 0 {
                if let Some(pkt) = host.poll_host_rx() {
                    let ep_idx = (pkt.ep as usize).min(7);
                    if (self.usb_fs.epr[ep_idx] & 0x8000) == 0 {
                        self.usb_fs
                            .inject_rx(pkt.ep, pkt.setup, &pkt.data, &mut self.nvic);
                    }
                }
            }
        } else {
            while let Some((ep, pkt)) = self.usb_otg_fs.tx_packets.pop_front() {
                host.on_device_tx(ep, &pkt);
            }
            while let Some((ep, pkt)) = self.usb_otg_hs.tx_packets.pop_front() {
                host.on_device_tx(ep, &pkt);
            }
            let use_fs = (self.usb_otg_fs.gahbcfg & 1) != 0
                || (self.usb_otg_fs.gccfg & (1 << 16)) != 0
                || (self.usb_otg_hs.gahbcfg & 1) == 0;
            let otg = if use_fs {
                &mut self.usb_otg_fs
            } else {
                &mut self.usb_otg_hs
            };
            if (otg.gintsts & (1 << 4)) == 0 {
                if let Some(pkt) = host.poll_host_rx() {
                    let pktsts = if pkt.setup { 6 } else { 2 };
                    otg.inject_rx_packet(pkt.ep, pktsts, &pkt.data, &mut self.nvic);
                }
            }
        }
    }

    /// 按引脚复用映射表将定时器输出比较/PWM 电平驱动至对应 GPIO AF 引脚，并更新 `pin_drive_mask`
    pub fn sync_timer_pwm_pins(&mut self, mut events: Option<(&mut EventV2Buffer, u32)>) {
        let variant = self.variant;
        let gpio = &mut self.gpio;
        let mut active_mask = [0u16; 9];
        let mut sync_one = |tim: &mut BasicTimer| {
            let mut new_mask = 0u8;
            for ch in 0..(tim.max_channels as usize) {
                let pins = pinmap::timer_channel_pins(variant, tim.channel, ch);
                for m in pins {
                    let bank_idx = m.bank as usize;
                    if bank_idx >= gpio.len() || bank_idx >= active_mask.len() {
                        continue;
                    }
                    if gpio[bank_idx].is_af_output(m.bit, m.af) {
                        new_mask |= 1u8 << ch;
                        if let Some(level) = tim.channel_output_level(ch) {
                            active_mask[bank_idx] |= 1u16 << m.bit;
                            let ev = events.as_mut().map(|(e, o)| (&mut **e, *o));
                            gpio[bank_idx].set_af_output(m.bit, level, ev);
                        }
                    }
                }
            }
            tim.pin_drive_mask = new_mask;
        };
        sync_one(&mut self.tim1);
        for t in &mut self.tim {
            sync_one(t);
        }
        sync_one(&mut self.tim5);
        sync_one(&mut self.tim8);
        sync_one(&mut self.tim15);
        sync_one(&mut self.tim16);
        sync_one(&mut self.tim17);
        if variant.is_cortex_m0_class() {
            for t in &mut self.tim_ext {
                sync_one(t);
            }
        }
        // 仅清除本轮未被任何匹配定时器通道驱动的 AF 输出位，避免复用引脚互相覆盖
        for (bank_idx, bank) in gpio.iter_mut().enumerate() {
            let keep = active_mask.get(bank_idx).copied().unwrap_or(0);
            let stale = bank.af_driven & !keep;
            if stale != 0 {
                for bit in 0..16u8 {
                    if (stale & (1u16 << bit)) != 0 {
                        let ev = events.as_mut().map(|(e, o)| (&mut **e, *o));
                        bank.clear_af_output(bit, ev);
                    }
                }
            }
        }
    }

    /// 收集定时器 TRGO 与 DMA 更新请求，并按 RM0090/RM0008 ITR 映射驱动从定时器
    pub fn route_timer_events(&mut self, now: u64) {
        let sources: [(u8, u32, u32); 11] = [
            (
                1,
                self.tim1.take_trgo_pulses(),
                self.tim1.take_dma_up_requests(),
            ),
            (
                2,
                self.tim[0].take_trgo_pulses(),
                self.tim[0].take_dma_up_requests(),
            ),
            (
                3,
                self.tim[1].take_trgo_pulses(),
                self.tim[1].take_dma_up_requests(),
            ),
            (
                4,
                self.tim[2].take_trgo_pulses(),
                self.tim[2].take_dma_up_requests(),
            ),
            (
                5,
                self.tim5.take_trgo_pulses(),
                self.tim5.take_dma_up_requests(),
            ),
            (
                6,
                self.tim6.take_trgo_pulses(),
                self.tim6.take_dma_up_requests(),
            ),
            (
                7,
                self.tim7.take_trgo_pulses(),
                self.tim7.take_dma_up_requests(),
            ),
            (
                8,
                self.tim8.take_trgo_pulses(),
                self.tim8.take_dma_up_requests(),
            ),
            (
                15,
                self.tim15.take_trgo_pulses(),
                self.tim15.take_dma_up_requests(),
            ),
            (16, 0, self.tim16.take_dma_up_requests()),
            (17, 0, self.tim17.take_dma_up_requests()),
        ];
        for (ch, trgo, dma_up) in sources {
            for _ in 0..dma_up.min(16) {
                self.push_dma_request(DmaRequest::TimUp(ch));
            }
            if trgo == 0 {
                continue;
            }
            let pulses = trgo.min(16);
            if self.pending_trgo.len() < 64 {
                self.pending_trgo.push((ch, pulses));
            }
            // Route master TRGO to slave timers via ITR0..ITR3
            for _ in 0..pulses {
                let ts = self.tim[0].ts();
                let m = match ts {
                    0 => 1,
                    1 => 8,
                    2 => 3,
                    3 => 4,
                    _ => 0,
                };
                if m == ch {
                    self.tim[0].on_trigger_input(now, &mut self.nvic);
                }
                let ts = self.tim[1].ts();
                let m = match ts {
                    0 => 1,
                    1 => 2,
                    2 => 5,
                    3 => 4,
                    _ => 0,
                };
                if m == ch {
                    self.tim[1].on_trigger_input(now, &mut self.nvic);
                }
                let ts = self.tim[2].ts();
                let m = match ts {
                    0 => 1,
                    1 => 2,
                    2 => 3,
                    3 => 8,
                    _ => 0,
                };
                if m == ch {
                    self.tim[2].on_trigger_input(now, &mut self.nvic);
                }
                let ts = self.tim5.ts();
                let m = match ts {
                    0 => 2,
                    1 => 3,
                    2 => 4,
                    3 => 8,
                    _ => 0,
                };
                if m == ch {
                    self.tim5.on_trigger_input(now, &mut self.nvic);
                }
                let ts = self.tim1.ts();
                let m = match ts {
                    0 => 5,
                    1 => 2,
                    2 => 3,
                    3 => 4,
                    _ => 0,
                };
                if m == ch {
                    self.tim1.on_trigger_input(now, &mut self.nvic);
                }
                let ts = self.tim15.ts();
                let m = match ts {
                    0 => 2,
                    1 => 3,
                    2 => 4,
                    3 => 1,
                    _ => 0,
                };
                if m == ch {
                    self.tim15.on_trigger_input(now, &mut self.nvic);
                }
                if self.variant.is_cortex_m0_class() {
                    let ts = self.tim_ext[1].ts();
                    let m = match ts {
                        0 => 2,
                        1 => 3,
                        2 => 4,
                        3 => 1,
                        _ => 0,
                    };
                    if m == ch {
                        self.tim_ext[1].on_trigger_input(now, &mut self.nvic);
                    }
                }
            }
        }
        if self.variant.is_cortex_m0_class() {
            let f0_ext_sources: [(u8, u32, u32); 3] = [
                (
                    15,
                    self.tim_ext[1].take_trgo_pulses(),
                    self.tim_ext[1].take_dma_up_requests(),
                ),
                (16, 0, self.tim_ext[2].take_dma_up_requests()),
                (17, 0, self.tim_ext[3].take_dma_up_requests()),
            ];
            for (ch, trgo, dma_up) in f0_ext_sources {
                for _ in 0..dma_up.min(16) {
                    self.push_dma_request(DmaRequest::TimUp(ch));
                }
                if trgo > 0 && self.pending_trgo.len() < 64 {
                    self.pending_trgo.push((ch, trgo.min(16)));
                }
            }
        }
        let mut trgos = std::mem::take(&mut self.pending_trgo);
        for (timer_ch, pulses) in trgos.drain(..) {
            for _ in 0..pulses {
                if self.adc1.on_timer_trgo_at(timer_ch, now, &mut self.nvic) {
                    self.push_dma_request(DmaRequest::Adc(0));
                }
                if self.adc2.on_timer_trgo_at(timer_ch, now, &mut self.nvic) {
                    self.push_dma_request(DmaRequest::Adc(1));
                }
                if self.adc3.on_timer_trgo_at(timer_ch, now, &mut self.nvic) {
                    self.push_dma_request(DmaRequest::Adc(2));
                }
                let (changed, dma_reqs) = self.dac.on_timer_trgo(timer_ch, &mut self.nvic);
                if changed {
                    self.sync_dac_to_adc();
                }
                for (ch, req) in dma_reqs.into_iter().enumerate() {
                    if req {
                        self.push_dma_request(DmaRequest::Dac(ch as u8));
                    }
                }
            }
        }
    }

    pub fn next_deadline(&self, now: u64) -> u64 {
        let mut d = self.systick.next_deadline(now);
        d = d.min(self.tim1.next_deadline(now));
        for t in &self.tim {
            d = d.min(t.next_deadline(now));
        }
        d = d.min(self.tim5.next_deadline(now));
        d = d.min(self.tim6.next_deadline(now));
        d = d.min(self.tim7.next_deadline(now));
        d = d.min(self.tim8.next_deadline(now));
        d = d.min(self.tim12.next_deadline(now));
        d = d.min(self.tim13.next_deadline(now));
        d = d.min(self.tim14.next_deadline(now));
        d = d.min(self.tim15.next_deadline(now));
        d = d.min(self.tim16.next_deadline(now));
        d = d.min(self.tim17.next_deadline(now));
        for t in &self.tim_ext {
            d = d.min(t.next_deadline(now));
        }
        d = d.min(self.rtc.next_deadline(now));
        d = d.min(self.iwdg.next_deadline(now));
        d = d.min(self.wwdg.next_deadline(now));
        if self.dma_cycle_accurate {
            d = d.min(self.dma1.next_accurate_deadline());
            d = d.min(self.dma2_f1.next_accurate_deadline());
            d = d.min(self.dma1_f4.next_accurate_deadline());
            d = d.min(self.dma2.next_accurate_deadline());
        }
        if self.cycle_accurate_timing {
            for u in &self.usart {
                d = d.min(u.next_deadline());
            }
            d = d.min(self.spi1.next_deadline());
            d = d.min(self.spi2.next_deadline());
            d = d.min(self.spi3.next_deadline());
            d = d.min(self.spi4.next_deadline());
            d = d.min(self.spi5.next_deadline());
            d = d.min(self.i2c1.next_deadline());
            d = d.min(self.i2c2.next_deadline());
            d = d.min(self.i2c3.next_deadline());
            d = d.min(self.i2c4.next_deadline());
            d = d.min(self.i2c5.next_deadline());
            d = d.min(self.adc1.next_deadline());
            d = d.min(self.adc2.next_deadline());
            d = d.min(self.adc3.next_deadline());
        }
        if self.eth_backend.is_some() || self.usb_host_backend.is_some() {
            d = d.min(now.saturating_add(10_000));
        }
        d
    }

    /// Stop/Standby 模式下仅同步保持运行域的外设（RTC 与 IWDG）
    pub fn sync_low_power(&mut self, now: u64) {
        self.rtc.sync(now, &mut self.nvic);
        if self.rtc.exti_wkup_pending {
            self.rtc.exti_wkup_pending = false;
            self.exti.pr |= 1 << 22;
        }
        let _ = self.iwdg.sync(now);
    }

    pub fn next_low_power_deadline(&self, now: u64) -> u64 {
        self.rtc
            .next_deadline(now)
            .min(self.iwdg.next_deadline(now))
    }

    /// 从 Stop 模式唤醒时重置被冻结时钟外设的同步基准，避免时间跳变
    pub fn resync_clocks_after_stop(&mut self, now: u64) {
        self.systick.last_sync = now;
        self.dwt.last_sync = now;
        self.wwdg.last_sync = now;
        self.tim1.last_sync = now;
        for t in &mut self.tim {
            t.last_sync = now;
        }
        self.tim5.last_sync = now;
        self.tim6.last_sync = now;
        self.tim7.last_sync = now;
        self.tim8.last_sync = now;
        self.tim12.last_sync = now;
        self.tim13.last_sync = now;
        self.tim14.last_sync = now;
        self.tim15.last_sync = now;
        self.tim16.last_sync = now;
        self.tim17.last_sync = now;
        for t in &mut self.tim_ext {
            t.last_sync = now;
        }
    }

    #[inline]
    pub fn has_stop_wakeup(&self) -> bool {
        self.exti.pr != 0
            || self.nvic.is_pending(self.rtc.irq_num)
            || self.nvic.is_pending(self.rtc.wkup_irq_num())
    }

    #[inline]
    fn decode_addr(
        variant: Stm32Variant,
        gpio_len: usize,
        has_fsmc: bool,
        caps: u64,
        addr: u32,
    ) -> Option<(PeriphTarget, u32)> {
        // Common Cortex-M core & shared APB1/APB2/AHB addresses
        match addr {
            0xE000_E010..=0xE000_E01F => return Some((PeriphTarget::SysTick, addr - 0xE000_E010)),
            0xE000_E100..=0xE000_E4FF => return Some((PeriphTarget::Nvic, addr - 0xE000_E100)),
            0xE000_ED00..=0xE000_ED8F => return Some((PeriphTarget::Scb, addr - 0xE000_ED00)),
            0x4000_0000..=0x4000_00FF => return Some((PeriphTarget::Tim(0), addr - 0x4000_0000)),
            0x4000_0400..=0x4000_04FF => return Some((PeriphTarget::Tim(1), addr - 0x4000_0400)),
            0x4000_0800..=0x4000_08FF => return Some((PeriphTarget::Tim(2), addr - 0x4000_0800)),
            0x4000_1000..=0x4000_10FF => return Some((PeriphTarget::Tim6, addr - 0x4000_1000)),
            0x4000_1400..=0x4000_14FF => return Some((PeriphTarget::Tim7, addr - 0x4000_1400)),
            0x4000_2800..=0x4000_28FF => return Some((PeriphTarget::Rtc, addr - 0x4000_2800)),
            0x4000_2C00..=0x4000_2CFF => return Some((PeriphTarget::Wwdg, addr - 0x4000_2C00)),
            0x4000_3000..=0x4000_300F => return Some((PeriphTarget::Iwdg, addr - 0x4000_3000)),
            0x4000_3800..=0x4000_38FF => return Some((PeriphTarget::Spi(1), addr - 0x4000_3800)),
            0x4000_4400..=0x4000_44FF => return Some((PeriphTarget::Usart(1), addr - 0x4000_4400)),
            0x4000_4800..=0x4000_48FF => return Some((PeriphTarget::Usart(2), addr - 0x4000_4800)),
            0x4000_5400..=0x4000_54FF => return Some((PeriphTarget::I2c(0), addr - 0x4000_5400)),
            0x4000_5800..=0x4000_58FF => return Some((PeriphTarget::I2c(1), addr - 0x4000_5800)),
            0x4000_7000..=0x4000_70FF => return Some((PeriphTarget::Pwr, addr - 0x4000_7000)),
            0x4001_3000..=0x4001_30FF => return Some((PeriphTarget::Spi(0), addr - 0x4001_3000)),
            0x4002_3000..=0x4002_30FF => return Some((PeriphTarget::Crc, addr - 0x4002_3000)),
            _ => {}
        }

        if !variant.is_cortex_m0_class() {
            match addr {
                0xE000_0000..=0xE000_0FFF => return Some((PeriphTarget::Itm, addr - 0xE000_0000)),
                0xE000_1000..=0xE000_1FFF => return Some((PeriphTarget::Dwt, addr - 0xE000_1000)),
                0xE000_EDF0..=0xE000_EDFF => {
                    return Some((PeriphTarget::CoreDebug, addr - 0xE000_EDF0))
                }
                _ => {}
            }
        }

        if variant == Stm32Variant::Wb {
            return match addr {
                0xE000_ED90..=0xE000_EDB8 => Some((PeriphTarget::Mpu, addr - 0xE000_ED90)),
                0xE000_EF30..=0xE000_EF4F => Some((PeriphTarget::FpuSysReg, addr - 0xE000_EF30)),
                0xE004_2000..=0xE004_200F => Some((PeriphTarget::DbgMcu, addr - 0xE004_2000)),
                0x4800_0000..=0x4800_13FF => {
                    let bank = ((addr - 0x4800_0000) / 0x400) as usize;
                    let off = (addr - 0x4800_0000) % 0x400;
                    if bank < gpio_len && off <= 0xFF {
                        Some((PeriphTarget::Gpio(bank), off))
                    } else {
                        None
                    }
                }
                0x5800_0000..=0x5800_00FF => Some((PeriphTarget::Rcc, addr - 0x5800_0000)),
                0x5800_0400..=0x5800_04FF => Some((PeriphTarget::Pwr, addr - 0x5800_0400)),
                0x5800_0800..=0x5800_089F => Some((PeriphTarget::Exti, addr - 0x5800_0800)),
                0x5800_0C00..=0x5800_0CFF => Some((PeriphTarget::Ipcc, addr - 0x5800_0C00)),
                0x5800_1000..=0x5800_10FF if caps & CAP_RNG != 0 => {
                    Some((PeriphTarget::Rng, addr - 0x5800_1000))
                }
                0x5800_1400..=0x5800_15FF => Some((PeriphTarget::Hsem, addr - 0x5800_1400)),
                0x5800_4000..=0x5800_40FF => Some((PeriphTarget::Flash, addr - 0x5800_4000)),
                0x4002_0000..=0x4002_00FF => Some((PeriphTarget::Dma1, addr - 0x4002_0000)),
                0x4002_0400..=0x4002_04FF => Some((PeriphTarget::Dma2F1, addr - 0x4002_0400)),
                0x4002_0800..=0x4002_083F => Some((
                    PeriphTarget::DmaMux(((addr - 0x4002_0800) >> 2) as usize),
                    0,
                )),
                0x4001_0000..=0x4001_001C => {
                    Some((PeriphTarget::Afio(((addr - 0x4001_0000) >> 2) as usize), 0))
                }
                0x4001_2C00..=0x4001_2CFF => Some((PeriphTarget::Tim1, addr - 0x4001_2C00)),
                0x4001_3800..=0x4001_38FF => Some((PeriphTarget::Usart(0), addr - 0x4001_3800)),
                0x4001_4400..=0x4001_44FF if caps & CAP_TIM15_17 != 0 => {
                    Some((PeriphTarget::Tim16, addr - 0x4001_4400))
                }
                0x4001_4800..=0x4001_48FF if caps & CAP_TIM15_17 != 0 => {
                    Some((PeriphTarget::Tim17, addr - 0x4001_4800))
                }
                0x4000_5C00..=0x4000_5CFF => Some((PeriphTarget::I2c(2), addr - 0x4000_5C00)),
                0x4000_6800..=0x4000_68FF => Some((PeriphTarget::UsbFs, addr - 0x4000_6800)),
                0x4000_8000..=0x4000_80FF => Some((PeriphTarget::Usart(5), addr - 0x4000_8000)),
                0x5004_0000..=0x5004_00FF => Some((PeriphTarget::Adc(0), addr - 0x5004_0000)),
                0xA000_1000..=0xA000_103F => {
                    Some((PeriphTarget::Qspi(((addr - 0xA000_1000) >> 2) as usize), 0))
                }
                _ => None,
            };
        }

        if variant == Stm32Variant::H7 {
            return match addr {
                0xE000_ED90..=0xE000_EDB8 => Some((PeriphTarget::Mpu, addr - 0xE000_ED90)),
                0xE000_EF30..=0xE000_EF4F => Some((PeriphTarget::FpuSysReg, addr - 0xE000_EF30)),
                0x5C00_1000..=0x5C00_100F => Some((PeriphTarget::DbgMcu, addr - 0x5C00_1000)),
                0x5802_0000..=0x5802_23FF => {
                    let bank = ((addr - 0x5802_0000) / 0x400) as usize;
                    let off = (addr - 0x5802_0000) % 0x400;
                    if bank < gpio_len && off <= 0xFF {
                        Some((PeriphTarget::Gpio(bank), off))
                    } else {
                        None
                    }
                }
                0x5802_4400..=0x5802_44FF => Some((PeriphTarget::Rcc, addr - 0x5802_4400)),
                0x5802_4800..=0x5802_48FF => Some((PeriphTarget::Pwr, addr - 0x5802_4800)),
                0x5802_4C00..=0x5802_4CFF => Some((PeriphTarget::Crc, addr - 0x5802_4C00)),
                0x5800_0000..=0x5800_009F => Some((PeriphTarget::Exti, addr - 0x5800_0000)),
                0x5800_0400..=0x5800_041C => {
                    Some((PeriphTarget::Afio(((addr - 0x5800_0400) >> 2) as usize), 0))
                }
                0x5800_4000..=0x5800_40FF => Some((PeriphTarget::Rtc, addr - 0x5800_4000)),
                0x5800_4800..=0x5800_480F => Some((PeriphTarget::Iwdg, addr - 0x5800_4800)),
                0x5200_2000..=0x5200_20FF => Some((PeriphTarget::Flash, addr - 0x5200_2000)),
                0x5200_5000..=0x5200_503F => {
                    Some((PeriphTarget::Qspi(((addr - 0x5200_5000) >> 2) as usize), 0))
                }
                0x5200_7000..=0x5200_70FF => Some((PeriphTarget::Sdio, addr - 0x5200_7000)),
                0x4802_0000..=0x4802_03FF if caps & CAP_DCMI != 0 => {
                    Some((PeriphTarget::Dcmi, addr - 0x4802_0000))
                }
                0x4802_1800..=0x4802_18FF if caps & CAP_RNG != 0 => {
                    Some((PeriphTarget::Rng, addr - 0x4802_1800))
                }
                0x4002_0000..=0x4002_00FF => Some((PeriphTarget::Dma1F4, addr - 0x4002_0000)),
                0x4002_0400..=0x4002_04FF => Some((PeriphTarget::Dma2, addr - 0x4002_0400)),
                0x4002_0800..=0x4002_083F => Some((
                    PeriphTarget::DmaMux(((addr - 0x4002_0800) >> 2) as usize),
                    0,
                )),
                0x4002_2000..=0x4002_20FF => Some((PeriphTarget::Adc(0), addr - 0x4002_2000)),
                0x4002_2100..=0x4002_21FF => Some((PeriphTarget::Adc(1), addr - 0x4002_2100)),
                0x4002_2300..=0x4002_230F => Some((PeriphTarget::AdcCommon, addr - 0x4002_2300)),
                0x4002_8000..=0x4002_93FF if caps & CAP_ETH != 0 => {
                    Some((PeriphTarget::Eth, addr - 0x4002_8000))
                }
                0x4004_0000..=0x4007_FFFF if caps & CAP_OTG_HS != 0 => {
                    Some((PeriphTarget::UsbOtg(1), addr - 0x4004_0000))
                }
                0x4008_0000..=0x400B_FFFF => Some((PeriphTarget::UsbOtg(0), addr - 0x4008_0000)),
                0x4000_0C00..=0x4000_0CFF => Some((PeriphTarget::Tim5, addr - 0x4000_0C00)),
                0x4000_3C00..=0x4000_3CFF => Some((PeriphTarget::Spi(2), addr - 0x4000_3C00)),
                0x4000_4C00..=0x4000_4CFF => Some((PeriphTarget::Usart(3), addr - 0x4000_4C00)),
                0x4000_5000..=0x4000_50FF => Some((PeriphTarget::Usart(4), addr - 0x4000_5000)),
                0x4000_5C00..=0x4000_5CFF => Some((PeriphTarget::I2c(2), addr - 0x4000_5C00)),
                0x4000_7400..=0x4000_74FF => Some((PeriphTarget::Dac, addr - 0x4000_7400)),
                0x4000_A000..=0x4000_A3FF if caps & CAP_CAN != 0 => {
                    Some((PeriphTarget::Can(0), addr - 0x4000_A000))
                }
                0x4000_A400..=0x4000_A7FF if caps & CAP_CAN != 0 => {
                    Some((PeriphTarget::Can(1), addr - 0x4000_A400))
                }
                0x4001_0000..=0x4001_00FF => Some((PeriphTarget::Tim1, addr - 0x4001_0000)),
                0x4001_0400..=0x4001_04FF => Some((PeriphTarget::Tim8, addr - 0x4001_0400)),
                0x4001_1000..=0x4001_10FF => Some((PeriphTarget::Usart(0), addr - 0x4001_1000)),
                0x4001_1400..=0x4001_14FF => Some((PeriphTarget::Usart(5), addr - 0x4001_1400)),
                0x4001_4000..=0x4001_40FF if caps & CAP_TIM15_17 != 0 => {
                    Some((PeriphTarget::Tim15, addr - 0x4001_4000))
                }
                0x4001_4400..=0x4001_44FF if caps & CAP_TIM15_17 != 0 => {
                    Some((PeriphTarget::Tim16, addr - 0x4001_4400))
                }
                0x4001_4800..=0x4001_48FF if caps & CAP_TIM15_17 != 0 => {
                    Some((PeriphTarget::Tim17, addr - 0x4001_4800))
                }
                _ => None,
            };
        }

        if variant == Stm32Variant::L4 {
            return match addr {
                0xE000_ED90..=0xE000_EDB8 => Some((PeriphTarget::Mpu, addr - 0xE000_ED90)),
                0xE000_EF30..=0xE000_EF4F => Some((PeriphTarget::FpuSysReg, addr - 0xE000_EF30)),
                0xE004_2000..=0xE004_200F => Some((PeriphTarget::DbgMcu, addr - 0xE004_2000)),
                0x4000_0C00..=0x4000_0CFF => Some((PeriphTarget::Tim5, addr - 0x4000_0C00)),
                0x4000_3C00..=0x4000_3CFF => Some((PeriphTarget::Spi(2), addr - 0x4000_3C00)),
                0x4000_4C00..=0x4000_4CFF => Some((PeriphTarget::Usart(3), addr - 0x4000_4C00)),
                0x4000_5000..=0x4000_50FF => Some((PeriphTarget::Usart(4), addr - 0x4000_5000)),
                0x4000_5C00..=0x4000_5CFF => Some((PeriphTarget::I2c(2), addr - 0x4000_5C00)),
                0x4000_6400..=0x4000_67FF if caps & CAP_CAN != 0 => {
                    Some((PeriphTarget::Can(0), addr - 0x4000_6400))
                }
                0x4000_7400..=0x4000_74FF => Some((PeriphTarget::Dac, addr - 0x4000_7400)),
                0x4000_8000..=0x4000_80FF => Some((PeriphTarget::Usart(5), addr - 0x4000_8000)), // LPUART1
                0x4001_0000..=0x4001_001C => {
                    Some((PeriphTarget::Afio(((addr - 0x4001_0000) >> 2) as usize), 0))
                }
                0x4001_0400..=0x4001_041C => Some((PeriphTarget::Exti, addr - 0x4001_0400)),
                0x4001_2C00..=0x4001_2CFF => Some((PeriphTarget::Tim1, addr - 0x4001_2C00)),
                0x4001_3400..=0x4001_34FF => Some((PeriphTarget::Tim8, addr - 0x4001_3400)),
                0x4001_3800..=0x4001_38FF => Some((PeriphTarget::Usart(0), addr - 0x4001_3800)),
                0x4001_4000..=0x4001_40FF if caps & CAP_TIM15_17 != 0 => {
                    Some((PeriphTarget::Tim15, addr - 0x4001_4000))
                }
                0x4001_4400..=0x4001_44FF if caps & CAP_TIM15_17 != 0 => {
                    Some((PeriphTarget::Tim16, addr - 0x4001_4400))
                }
                0x4001_4800..=0x4001_48FF if caps & CAP_TIM15_17 != 0 => {
                    Some((PeriphTarget::Tim17, addr - 0x4001_4800))
                }
                0x4002_0000..=0x4002_00FF => Some((PeriphTarget::Dma1, addr - 0x4002_0000)),
                0x4002_0400..=0x4002_04FF => Some((PeriphTarget::Dma2F1, addr - 0x4002_0400)),
                0x4002_0800..=0x4002_083F => Some((
                    PeriphTarget::DmaMux(((addr - 0x4002_0800) >> 2) as usize),
                    0,
                )),
                0x4002_1000..=0x4002_10FF => Some((PeriphTarget::Rcc, addr - 0x4002_1000)),
                0x4002_2000..=0x4002_20FF => Some((PeriphTarget::Flash, addr - 0x4002_2000)),
                0x4800_0000..=0x4800_1FFF => {
                    let bank = ((addr - 0x4800_0000) / 0x400) as usize;
                    let off = (addr - 0x4800_0000) % 0x400;
                    if bank < gpio_len && off <= 0xFF {
                        Some((PeriphTarget::Gpio(bank), off))
                    } else {
                        None
                    }
                }
                0x5000_0000..=0x5003_FFFF => Some((PeriphTarget::UsbOtg(0), addr - 0x5000_0000)),
                0x5004_0000..=0x5004_00FF => Some((PeriphTarget::Adc(0), addr - 0x5004_0000)),
                0x5004_0100..=0x5004_01FF => Some((PeriphTarget::Adc(1), addr - 0x5004_0100)),
                0x5004_0200..=0x5004_02FF => Some((PeriphTarget::Adc(2), addr - 0x5004_0200)),
                0x5004_0300..=0x5004_030F => Some((PeriphTarget::AdcCommon, addr - 0x5004_0300)),
                0x5006_0800..=0x5006_08FF if caps & CAP_RNG != 0 => {
                    Some((PeriphTarget::Rng, addr - 0x5006_0800))
                }
                0xA000_1000..=0xA000_103F => {
                    Some((PeriphTarget::Qspi(((addr - 0xA000_1000) >> 2) as usize), 0))
                }
                _ => None,
            };
        }

        if variant == Stm32Variant::F4 {
            return match addr {
                0xE000_ED90..=0xE000_EDB8 => Some((PeriphTarget::Mpu, addr - 0xE000_ED90)),
                0xE000_EF30..=0xE000_EF4F => Some((PeriphTarget::FpuSysReg, addr - 0xE000_EF30)),
                0xE004_2000..=0xE004_200F => Some((PeriphTarget::DbgMcu, addr - 0xE004_2000)),
                0x4000_0C00..=0x4000_0CFF => Some((PeriphTarget::Tim5, addr - 0x4000_0C00)),
                0x4000_1800..=0x4000_18FF => Some((PeriphTarget::Tim12, addr - 0x4000_1800)),
                0x4000_1C00..=0x4000_1CFF => Some((PeriphTarget::Tim13, addr - 0x4000_1C00)),
                0x4000_2000..=0x4000_20FF => Some((PeriphTarget::Tim14, addr - 0x4000_2000)),
                0x4000_3400..=0x4000_34FF => Some((PeriphTarget::I2sExt(0), addr - 0x4000_3400)),
                0x4000_3C00..=0x4000_3CFF => Some((PeriphTarget::Spi(2), addr - 0x4000_3C00)),
                0x4000_4000..=0x4000_40FF => Some((PeriphTarget::I2sExt(1), addr - 0x4000_4000)),
                0x4000_4C00..=0x4000_4CFF => Some((PeriphTarget::Usart(3), addr - 0x4000_4C00)),
                0x4000_5000..=0x4000_50FF => Some((PeriphTarget::Usart(4), addr - 0x4000_5000)),
                0x4000_5C00..=0x4000_5CFF => Some((PeriphTarget::I2c(2), addr - 0x4000_5C00)),
                0x4000_6400..=0x4000_67FF if caps & CAP_CAN != 0 => {
                    Some((PeriphTarget::Can(0), addr - 0x4000_6400))
                }
                0x4000_6800..=0x4000_6BFF if caps & CAP_CAN != 0 => {
                    Some((PeriphTarget::Can(1), addr - 0x4000_6800))
                }
                0x4000_6C00..=0x4000_6CFF if caps & CAP_TIM15_17 != 0 => {
                    Some((PeriphTarget::Tim15, addr - 0x4000_6C00))
                }
                0x4000_6D00..=0x4000_6DFF if caps & CAP_TIM15_17 != 0 => {
                    Some((PeriphTarget::Tim16, addr - 0x4000_6D00))
                }
                0x4000_6E00..=0x4000_6EFF if caps & CAP_TIM15_17 != 0 => {
                    Some((PeriphTarget::Tim17, addr - 0x4000_6E00))
                }
                0x4000_7400..=0x4000_74FF => Some((PeriphTarget::Dac, addr - 0x4000_7400)),
                0x4001_0000..=0x4001_00FF => Some((PeriphTarget::Tim1, addr - 0x4001_0000)),
                0x4001_0400..=0x4001_04FF => Some((PeriphTarget::Tim8, addr - 0x4001_0400)),
                0x4001_1000..=0x4001_10FF => Some((PeriphTarget::Usart(0), addr - 0x4001_1000)),
                0x4001_1400..=0x4001_14FF => Some((PeriphTarget::Usart(5), addr - 0x4001_1400)),
                0x4001_2000..=0x4001_20FF => Some((PeriphTarget::Adc(0), addr - 0x4001_2000)),
                0x4001_2100..=0x4001_21FF => Some((PeriphTarget::Adc(1), addr - 0x4001_2100)),
                0x4001_2200..=0x4001_22FF => Some((PeriphTarget::Adc(2), addr - 0x4001_2200)),
                0x4001_2300..=0x4001_230F => Some((PeriphTarget::AdcCommon, addr - 0x4001_2300)),
                0x4001_2C00..=0x4001_2CFF => Some((PeriphTarget::Sdio, addr - 0x4001_2C00)),
                0x4001_3800..=0x4001_381C => {
                    Some((PeriphTarget::Afio(((addr - 0x4001_3800) >> 2) as usize), 0))
                }
                0x4001_3C00..=0x4001_3C1C => Some((PeriphTarget::Exti, addr - 0x4001_3C00)),
                0x4001_4000..=0x4001_40FF => Some((PeriphTarget::TimExt(0), addr - 0x4001_4000)),
                0x4001_4400..=0x4001_44FF => Some((PeriphTarget::TimExt(1), addr - 0x4001_4400)),
                0x4001_4800..=0x4001_48FF => Some((PeriphTarget::TimExt(2), addr - 0x4001_4800)),
                0x4001_4C00..=0x4001_4CFF if caps & CAP_SPI4 != 0 => {
                    Some((PeriphTarget::Spi(3), addr - 0x4001_4C00))
                }
                0x4001_5000..=0x4001_50FF if caps & CAP_SPI5 != 0 => {
                    Some((PeriphTarget::Spi(4), addr - 0x4001_5000))
                }
                0x4001_5400..=0x4001_54FF if caps & CAP_I2C4 != 0 => {
                    Some((PeriphTarget::I2c(3), addr - 0x4001_5400))
                }
                0x4001_5800..=0x4001_58FF if caps & CAP_I2C5 != 0 => {
                    Some((PeriphTarget::I2c(4), addr - 0x4001_5800))
                }
                0x4002_0000..=0x4002_23FF => {
                    let bank = ((addr - 0x4002_0000) / 0x400) as usize;
                    let off = (addr - 0x4002_0000) % 0x400;
                    if bank < gpio_len && off <= 0xFF {
                        Some((PeriphTarget::Gpio(bank), off))
                    } else {
                        None
                    }
                }
                0x4002_3800..=0x4002_38FF => Some((PeriphTarget::Rcc, addr - 0x4002_3800)),
                0x4002_3C00..=0x4002_3CFF => Some((PeriphTarget::Flash, addr - 0x4002_3C00)),
                0x4002_60D0..=0x4002_60EF if caps & CAP_P2P != 0 => {
                    Some((PeriphTarget::Dma1P2p, addr - 0x4002_6000))
                }
                // 无 CAP_P2P 时 P2P 窗口（0xD0..0xEF）不映射（读 0、写丢弃）
                0x4002_6000..=0x4002_60CF | 0x4002_60F0..=0x4002_60FF => {
                    Some((PeriphTarget::Dma1F4, addr - 0x4002_6000))
                }
                0x4002_6400..=0x4002_64FF => Some((PeriphTarget::Dma2, addr - 0x4002_6400)),
                0x4002_8000..=0x4002_93FF if caps & CAP_ETH != 0 => {
                    Some((PeriphTarget::Eth, addr - 0x4002_8000))
                }
                0x4004_0000..=0x4007_FFFF if caps & CAP_OTG_HS != 0 => {
                    Some((PeriphTarget::UsbOtg(1), addr - 0x4004_0000))
                }
                0x5000_0000..=0x5003_FFFF => Some((PeriphTarget::UsbOtg(0), addr - 0x5000_0000)),
                0x5005_0000..=0x5005_03FF if caps & CAP_DCMI != 0 => {
                    Some((PeriphTarget::Dcmi, addr - 0x5005_0000))
                }
                0x5005_0400..=0x5005_04FF if caps & CAP_USBPD != 0 => {
                    Some((PeriphTarget::UsbPd, addr - 0x5005_0400))
                }
                0x5006_0800..=0x5006_08FF if caps & CAP_RNG != 0 => {
                    Some((PeriphTarget::Rng, addr - 0x5006_0800))
                }
                0xA000_0000..=0xA000_01FF if caps & CAP_FSMC != 0 => {
                    Some((PeriphTarget::Fsmc, addr - 0xA000_0000))
                }
                _ => None,
            };
        }

        // STM32F0 / STM32F1 shared + variant-specific bases
        match addr {
            0x4002_0000..=0x4002_00FF => Some((PeriphTarget::Dma1, addr - 0x4002_0000)),
            0x4002_1000..=0x4002_10FF => Some((PeriphTarget::Rcc, addr - 0x4002_1000)),
            0x4002_2000..=0x4002_20FF => Some((PeriphTarget::Flash, addr - 0x4002_2000)),
            0x4001_2C00..=0x4001_2CFF => Some((PeriphTarget::Tim1, addr - 0x4001_2C00)),
            0x4001_3800..=0x4001_38FF => Some((PeriphTarget::Usart(0), addr - 0x4001_3800)),
            0x4001_2400..=0x4001_24FF => Some((PeriphTarget::Adc(0), addr - 0x4001_2400)),
            // AFIO (F1) / SYSCFG (F0) & EXTI (F0/F1 共用)
            0x4001_0000..=0x4001_001C => {
                Some((PeriphTarget::Afio(((addr - 0x4001_0000) >> 2) as usize), 0))
            }
            0x4001_0400..=0x4001_041C => Some((PeriphTarget::Exti, addr - 0x4001_0400)),
            // STM32C0 / STM32G0 shared (IOPORT GPIO @ 0x5000_0000, EXTI @ 0x4002_1800, DMAMUX @ 0x4002_0800)
            0x4000_2000..=0x4000_20FF if matches!(variant, Stm32Variant::C0 | Stm32Variant::G0) => {
                Some((PeriphTarget::TimExt(0), addr - 0x4000_2000))
            }
            0x4000_4C00..=0x4000_4CFF if variant == Stm32Variant::G0 => {
                Some((PeriphTarget::Usart(3), addr - 0x4000_4C00))
            }
            0x4000_7400..=0x4000_74FF if variant == Stm32Variant::G0 => {
                Some((PeriphTarget::Dac, addr - 0x4000_7400))
            }
            0x4000_A000..=0x4000_A3FF if variant == Stm32Variant::G0 && caps & CAP_USBPD != 0 => {
                Some((PeriphTarget::UsbPd, addr - 0x4000_A000))
            }
            0x4001_4000..=0x4001_40FF
                if variant == Stm32Variant::G0 && caps & CAP_TIM15_17 != 0 =>
            {
                Some((PeriphTarget::TimExt(1), addr - 0x4001_4000))
            }
            0x4001_4400..=0x4001_44FF if matches!(variant, Stm32Variant::C0 | Stm32Variant::G0) => {
                Some((PeriphTarget::TimExt(2), addr - 0x4001_4400))
            }
            0x4001_4800..=0x4001_48FF if matches!(variant, Stm32Variant::C0 | Stm32Variant::G0) => {
                Some((PeriphTarget::TimExt(3), addr - 0x4001_4800))
            }
            0x4001_5800..=0x4001_580F if matches!(variant, Stm32Variant::C0 | Stm32Variant::G0) => {
                Some((PeriphTarget::DbgMcu, addr - 0x4001_5800))
            }
            0x4002_0800..=0x4002_083F if matches!(variant, Stm32Variant::C0 | Stm32Variant::G0) => {
                Some((
                    PeriphTarget::DmaMux(((addr - 0x4002_0800) >> 2) as usize),
                    0,
                ))
            }
            0x4002_1800..=0x4002_189F if matches!(variant, Stm32Variant::C0 | Stm32Variant::G0) => {
                Some((PeriphTarget::Exti, addr - 0x4002_1800))
            }
            0x5000_0000..=0x5000_17FF if matches!(variant, Stm32Variant::C0 | Stm32Variant::G0) => {
                let bank = ((addr - 0x5000_0000) / 0x400) as usize;
                let off = (addr - 0x5000_0000) % 0x400;
                if bank < gpio_len && off <= 0xFF {
                    Some((PeriphTarget::Gpio(bank), off))
                } else {
                    None
                }
            }
            // STM32F0 specific
            0x4000_2000..=0x4000_20FF if variant == Stm32Variant::F0 => {
                Some((PeriphTarget::TimExt(0), addr - 0x4000_2000))
            }
            0x4001_4000..=0x4001_40FF if variant == Stm32Variant::F0 => {
                Some((PeriphTarget::TimExt(1), addr - 0x4001_4000))
            }
            0x4001_4400..=0x4001_44FF if variant == Stm32Variant::F0 => {
                Some((PeriphTarget::TimExt(2), addr - 0x4001_4400))
            }
            0x4001_4800..=0x4001_48FF if variant == Stm32Variant::F0 => {
                Some((PeriphTarget::TimExt(3), addr - 0x4001_4800))
            }
            0x4001_5800..=0x4001_580F if variant == Stm32Variant::F0 => {
                Some((PeriphTarget::DbgMcu, addr - 0x4001_5800))
            }
            0x4800_0000..=0x4800_00FF if variant == Stm32Variant::F0 => {
                Some((PeriphTarget::Gpio(0), addr - 0x4800_0000))
            }
            0x4800_0400..=0x4800_04FF if variant == Stm32Variant::F0 => {
                Some((PeriphTarget::Gpio(1), addr - 0x4800_0400))
            }
            0x4800_0800..=0x4800_08FF if variant == Stm32Variant::F0 => {
                Some((PeriphTarget::Gpio(2), addr - 0x4800_0800))
            }
            // STM32F1 specific
            0x4000_0C00..=0x4000_0CFF if variant == Stm32Variant::F1 => {
                Some((PeriphTarget::Tim5, addr - 0x4000_0C00))
            }
            0x4000_3C00..=0x4000_3CFF if variant == Stm32Variant::F1 => {
                Some((PeriphTarget::Spi(2), addr - 0x4000_3C00))
            }
            0x4000_4C00..=0x4000_4CFF if variant == Stm32Variant::F1 => {
                Some((PeriphTarget::Usart(3), addr - 0x4000_4C00))
            }
            0x4000_5000..=0x4000_50FF if variant == Stm32Variant::F1 => {
                Some((PeriphTarget::Usart(4), addr - 0x4000_5000))
            }
            0x4000_5C00..=0x4000_5CFF if variant == Stm32Variant::F1 => {
                Some((PeriphTarget::UsbFs, addr - 0x4000_5C00))
            }
            0x4000_6000..=0x4000_63FF if variant == Stm32Variant::F1 => {
                Some((PeriphTarget::UsbFsPma, addr - 0x4000_6000))
            }
            0x4000_6400..=0x4000_67FF if variant == Stm32Variant::F1 => {
                Some((PeriphTarget::Can(0), addr - 0x4000_6400))
            }
            0x4000_6C00..=0x4000_6CFF if variant == Stm32Variant::F1 => {
                Some((PeriphTarget::Bkp, addr - 0x4000_6C00))
            }
            0x4000_7400..=0x4000_74FF if variant == Stm32Variant::F1 => {
                Some((PeriphTarget::Dac, addr - 0x4000_7400))
            }
            0x4001_0800..=0x4001_23FF if variant == Stm32Variant::F1 => {
                let bank = ((addr - 0x4001_0800) / 0x400) as usize;
                let off = (addr - 0x4001_0800) % 0x400;
                if bank < gpio_len && off <= 0xFF {
                    Some((PeriphTarget::Gpio(bank), off))
                } else {
                    None
                }
            }
            0x4002_0400..=0x4002_04FF if variant == Stm32Variant::F1 && has_fsmc => {
                Some((PeriphTarget::Dma2F1, addr - 0x4002_0400))
            }
            0xA000_0000..=0xA000_01FF if variant == Stm32Variant::F1 && has_fsmc => {
                Some((PeriphTarget::Fsmc, addr - 0xA000_0000))
            }
            0x4001_2800..=0x4001_28FF if variant == Stm32Variant::F1 => {
                Some((PeriphTarget::Adc(1), addr - 0x4001_2800))
            }
            0x4001_3400..=0x4001_34FF if variant == Stm32Variant::F1 => {
                Some((PeriphTarget::Tim8, addr - 0x4001_3400))
            }
            0x4001_3C00..=0x4001_3CFF if variant == Stm32Variant::F1 => {
                Some((PeriphTarget::Adc(2), addr - 0x4001_3C00))
            }
            0x4001_8000..=0x4001_80FF if variant == Stm32Variant::F1 => {
                Some((PeriphTarget::Sdio, addr - 0x4001_8000))
            }
            0xE004_2000..=0xE004_200F if variant == Stm32Variant::F1 => {
                Some((PeriphTarget::DbgMcu, addr - 0xE004_2000))
            }
            _ => None,
        }
    }

    fn i2c_ref(&self, idx: usize) -> &I2c1 {
        match idx {
            0 => &self.i2c1,
            1 => &self.i2c2,
            2 => &self.i2c3,
            3 => &self.i2c4,
            4 => &self.i2c5,
            _ => panic!("i2c index out of range"),
        }
    }

    fn i2c_mut(&mut self, idx: usize) -> &mut I2c1 {
        match idx {
            0 => &mut self.i2c1,
            1 => &mut self.i2c2,
            2 => &mut self.i2c3,
            3 => &mut self.i2c4,
            4 => &mut self.i2c5,
            _ => panic!("i2c index out of range"),
        }
    }

    fn adc_ref(&self, idx: usize) -> &Adc1 {
        match idx {
            0 => &self.adc1,
            1 => &self.adc2,
            _ => &self.adc3,
        }
    }

    fn adc_mut(&mut self, idx: usize) -> &mut Adc1 {
        match idx {
            0 => &mut self.adc1,
            1 => &mut self.adc2,
            _ => &mut self.adc3,
        }
    }

    fn spi_ref(&self, idx: usize) -> &Spi {
        match idx {
            0 => &self.spi1,
            1 => &self.spi2,
            2 => &self.spi3,
            3 => &self.spi4,
            4 => &self.spi5,
            _ => panic!("spi index out of range"),
        }
    }

    fn spi_mut(&mut self, idx: usize) -> &mut Spi {
        match idx {
            0 => &mut self.spi1,
            1 => &mut self.spi2,
            2 => &mut self.spi3,
            3 => &mut self.spi4,
            4 => &mut self.spi5,
            _ => panic!("spi index out of range"),
        }
    }

    /// 该地址是否落在当前型号已映射的外设窗口内。
    ///
    /// SVD 面板与积木代码生成器中的外设地址需要与内核路由保持一致，
    /// 供跨语言守卫测试（`tests/svd_address_consistency.rs`）校验。
    pub fn maps_address(&self, addr: u32) -> bool {
        Self::decode_addr(
            self.variant,
            self.gpio.len(),
            self.has_fsmc,
            self.caps,
            addr,
        )
        .is_some()
    }

    /// 无副作用只读访问外设寄存器（供调试器 / SVD 视图 / GDB 内存读取使用）
    pub fn peek32(&self, addr: u32) -> u32 {
        let Some((target, off)) = Self::decode_addr(
            self.variant,
            self.gpio.len(),
            self.has_fsmc,
            self.caps,
            addr,
        ) else {
            return 0;
        };
        match target {
            PeriphTarget::SysTick => self.systick.peek32(off),
            PeriphTarget::Nvic => self.nvic.read32(off),
            PeriphTarget::Scb => self.scb.read32(off),
            PeriphTarget::Mpu => self.mpu.read32(off),
            PeriphTarget::CoreDebug => self.core_debug.peek32(off),
            PeriphTarget::Dwt => self.dwt.peek32(off),
            PeriphTarget::Itm => self.itm.peek32(off, self.core_debug.trcena()),
            PeriphTarget::FpuSysReg => self.scb.read_fpu_sysreg(off),
            PeriphTarget::Gpio(bank) => self.gpio[bank].read32(off),
            PeriphTarget::Rcc => self.rcc.read32(off),
            PeriphTarget::Flash => self.flash.peek32(off),
            PeriphTarget::Pwr => self.pwr.peek32(off),
            PeriphTarget::Bkp => self.bkp.peek32(off),
            PeriphTarget::Fsmc => self.fsmc.peek32(off),
            PeriphTarget::Crc => self.crc.peek32(off),
            PeriphTarget::Rng => self.rng.peek32(off),
            PeriphTarget::DbgMcu => self.dbgmcu.peek32(off),
            PeriphTarget::Dma1 => self.dma1.peek32(off),
            PeriphTarget::Dma2F1 => self.dma2_f1.peek32(off),
            PeriphTarget::Dma1F4 => self.dma1_f4.peek32(off),
            PeriphTarget::Dma1P2p => self.dma1_f4.peek32(off),
            PeriphTarget::Dma2 => self.dma2.peek32(off),
            PeriphTarget::Tim(i) => self.tim[i].peek32(off),
            PeriphTarget::Tim1 => self.tim1.peek32(off),
            PeriphTarget::Tim5 => self.tim5.peek32(off),
            PeriphTarget::Tim6 => self.tim6.peek32(off),
            PeriphTarget::Tim7 => self.tim7.peek32(off),
            PeriphTarget::Tim8 => self.tim8.peek32(off),
            PeriphTarget::Tim12 => self.tim12.peek32(off),
            PeriphTarget::Tim13 => self.tim13.peek32(off),
            PeriphTarget::Tim14 => self.tim14.peek32(off),
            PeriphTarget::Tim15 => self.tim15.peek32(off),
            PeriphTarget::Tim16 => self.tim16.peek32(off),
            PeriphTarget::Tim17 => self.tim17.peek32(off),
            PeriphTarget::TimExt(i) => self.tim_ext[i].peek32(off),
            PeriphTarget::Rtc => self.rtc.read32(off, self.rtc.last_now),
            PeriphTarget::Iwdg => self.iwdg.peek32(off),
            PeriphTarget::Wwdg => self.wwdg.peek32(off),
            PeriphTarget::Usart(i) => self.usart[i].peek32(off),
            PeriphTarget::I2c(i) => self.i2c_ref(i).peek32(off),
            PeriphTarget::Adc(i) => self.adc_ref(i).peek32(off),
            PeriphTarget::AdcCommon => {
                if off == 0x00 {
                    (self.adc1.sr & 0xFF)
                        | ((self.adc2.sr & 0xFF) << 8)
                        | ((self.adc3.sr & 0xFF) << 16)
                } else {
                    self.adc_common.peek32(off)
                }
            }
            PeriphTarget::Dac => self.dac.peek32(off),
            PeriphTarget::Spi(i) => self.spi_ref(i).peek32(off),
            PeriphTarget::I2sExt(0) => self.i2s2ext.peek32(off),
            PeriphTarget::I2sExt(_) => self.i2s3ext.peek32(off),
            PeriphTarget::Can(0) => self.can1.peek32(off),
            PeriphTarget::Can(_) => self.can2.peek32(off),
            PeriphTarget::Sdio => self.sdio.peek32(off),
            PeriphTarget::UsbFs => self.usb_fs.peek32(off),
            PeriphTarget::UsbFsPma => self.usb_fs.read_pma32(off),
            PeriphTarget::UsbOtg(0) => self.usb_otg_fs.peek32(off),
            PeriphTarget::UsbOtg(_) => self.usb_otg_hs.peek32(off),
            PeriphTarget::Eth => self.eth.peek32(off),
            PeriphTarget::Dcmi => self.dcmi.peek32(off),
            PeriphTarget::UsbPd => self.usbpd.peek32(off),
            PeriphTarget::Ipcc => self.ipcc.peek32(off),
            PeriphTarget::Hsem => self.hsem.peek32(off),
            PeriphTarget::Afio(idx) => self.afio_regs[idx],
            PeriphTarget::DmaMux(idx) => self.dmamux_regs[idx],
            PeriphTarget::Qspi(idx) => self.qspi_regs[idx],
            PeriphTarget::Exti => self.exti.read32(off),
        }
    }

    pub fn read32(&mut self, addr: u32, now: u64) -> u32 {
        let Some((target, off)) = Self::decode_addr(
            self.variant,
            self.gpio.len(),
            self.has_fsmc,
            self.caps,
            addr,
        ) else {
            return 0;
        };
        match target {
            PeriphTarget::SysTick => self.systick.read32(off, now, &mut self.scb),
            PeriphTarget::Nvic => self.nvic.read32(off),
            PeriphTarget::Scb => self.scb.read32(off),
            PeriphTarget::Mpu => self.mpu.read32(off),
            PeriphTarget::CoreDebug => self.core_debug.read32(off),
            PeriphTarget::Dwt => self.dwt.read32(off, now, self.core_debug.trcena()),
            PeriphTarget::Itm => self.itm.read32(off, self.core_debug.trcena()),
            PeriphTarget::FpuSysReg => self.scb.read_fpu_sysreg(off),
            PeriphTarget::Gpio(bank) => self.gpio[bank].read32(off),
            PeriphTarget::Rcc => self.rcc.read32(off),
            PeriphTarget::Flash => self.flash.read32(off),
            PeriphTarget::Pwr => self.pwr.read32(off),
            PeriphTarget::Bkp => self.bkp.read32(off),
            PeriphTarget::Fsmc => self.fsmc.read32(off),
            PeriphTarget::Crc => self.crc.read32(off),
            PeriphTarget::Rng => self.rng.read32(off, now),
            PeriphTarget::DbgMcu => self.dbgmcu.read32(off),
            PeriphTarget::Dma1 => self.dma1.read32(off),
            PeriphTarget::Dma2F1 => self.dma2_f1.read32(off),
            PeriphTarget::Dma1F4 => self.dma1_f4.read32(off),
            PeriphTarget::Dma1P2p => self.dma1_f4.read32(off),
            PeriphTarget::Dma2 => self.dma2.read32(off),
            PeriphTarget::Tim(i) => self.tim[i].read32(off, now, &mut self.nvic),
            PeriphTarget::Tim1 => self.tim1.read32(off, now, &mut self.nvic),
            PeriphTarget::Tim5 => self.tim5.read32(off, now, &mut self.nvic),
            PeriphTarget::Tim6 => self.tim6.read32(off, now, &mut self.nvic),
            PeriphTarget::Tim7 => self.tim7.read32(off, now, &mut self.nvic),
            PeriphTarget::Tim8 => self.tim8.read32(off, now, &mut self.nvic),
            PeriphTarget::Tim12 => self.tim12.read32(off, now, &mut self.nvic),
            PeriphTarget::Tim13 => self.tim13.read32(off, now, &mut self.nvic),
            PeriphTarget::Tim14 => self.tim14.read32(off, now, &mut self.nvic),
            PeriphTarget::Tim15 => self.tim15.read32(off, now, &mut self.nvic),
            PeriphTarget::Tim16 => self.tim16.read32(off, now, &mut self.nvic),
            PeriphTarget::Tim17 => self.tim17.read32(off, now, &mut self.nvic),
            PeriphTarget::TimExt(i) => self.tim_ext[i].read32(off, now, &mut self.nvic),
            PeriphTarget::Rtc => {
                self.rtc.sync(now, &mut self.nvic);
                self.rtc.read32(off, now)
            }
            PeriphTarget::Iwdg => self.iwdg.read32(off),
            PeriphTarget::Wwdg => self.wwdg.read32(off, now, &mut self.nvic),
            PeriphTarget::Usart(i) => self.usart[i].read32(off),
            PeriphTarget::I2c(i) => self.i2c_mut(i).read32(off),
            PeriphTarget::Adc(i) => self.adc_mut(i).read32(off),
            PeriphTarget::AdcCommon => {
                if off == 0x00 {
                    (self.adc1.sr & 0xFF)
                        | ((self.adc2.sr & 0xFF) << 8)
                        | ((self.adc3.sr & 0xFF) << 16)
                } else {
                    self.adc_common.peek32(off)
                }
            }
            PeriphTarget::Dac => self.dac.read32(off),
            PeriphTarget::Spi(i) => self.spi_mut(i).read32(off),
            PeriphTarget::I2sExt(0) => self.i2s2ext.read32(off),
            PeriphTarget::I2sExt(_) => self.i2s3ext.read32(off),
            PeriphTarget::Can(0) => self.can1.read32(off),
            PeriphTarget::Can(_) => self.can2.read32(off),
            PeriphTarget::Sdio => self.sdio.read32(off, &mut self.nvic),
            PeriphTarget::UsbFs => self.usb_fs.read32(off),
            PeriphTarget::UsbFsPma => self.usb_fs.read_pma32(off),
            PeriphTarget::UsbOtg(0) => self.usb_otg_fs.read32(off),
            PeriphTarget::UsbOtg(_) => self.usb_otg_hs.read32(off),
            PeriphTarget::Eth => self.eth.read32(off),
            PeriphTarget::Dcmi => self.dcmi.read32(off),
            PeriphTarget::UsbPd => self.usbpd.read32(off),
            PeriphTarget::Ipcc => self.ipcc.read32(off),
            PeriphTarget::Hsem => self.hsem.read32(off),
            PeriphTarget::Afio(idx) => self.afio_regs[idx],
            PeriphTarget::DmaMux(idx) => self.dmamux_regs[idx],
            PeriphTarget::Qspi(idx) => self.qspi_regs[idx],
            PeriphTarget::Exti => self.exti.read32(off),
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
        if self.has_fsmc && (0x6C00_0000..=0x6FFF_FFFF).contains(&addr) {
            self.write_fsmc_tft16(addr, val as u16);
            return;
        }
        let Some((target, off)) = Self::decode_addr(
            self.variant,
            self.gpio.len(),
            self.has_fsmc,
            self.caps,
            addr,
        ) else {
            return;
        };
        match target {
            PeriphTarget::SysTick => self.systick.write32(off, val, now, &mut self.scb),
            PeriphTarget::Nvic => self.nvic.write32(off, val),
            PeriphTarget::Scb => self.scb.write32(off, val),
            PeriphTarget::Mpu => self.mpu.write32(off, val),
            PeriphTarget::CoreDebug => {
                if off == 0x0C {
                    let old = self.core_debug.trcena();
                    self.dwt.sync(now, old);
                }
                self.core_debug.write32(off, val);
            }
            PeriphTarget::Dwt => self.dwt.write32(off, val, now, self.core_debug.trcena()),
            PeriphTarget::Itm => {
                self.itm
                    .write32(off, val, self.core_debug.trcena(), events, cycle_offset)
            }
            PeriphTarget::FpuSysReg => self.scb.write_fpu_sysreg(off, val),
            PeriphTarget::Gpio(bank) => {
                self.gpio[bank].write32(off, val, events, cycle_offset);
                if matches!(
                    (self.variant.uses_moder_gpio(), off),
                    (true, 0x00 | 0x20 | 0x24) | (false, 0x00 | 0x04)
                ) {
                    self.sync_timer_pwm_pins(Some((events, cycle_offset)));
                }
            }
            PeriphTarget::Rcc => self.apply_rcc_write(off, val),
            PeriphTarget::Flash => self.flash.write32(off, val, &mut self.nvic),
            PeriphTarget::Pwr => self.pwr.write32(off, val),
            PeriphTarget::Bkp => self.bkp.write32(off, val),
            PeriphTarget::Fsmc => self.fsmc.write32(off, val),
            PeriphTarget::Crc => self.crc.write32(off, val),
            PeriphTarget::Rng => self.rng.write32(off, val, &mut self.nvic),
            PeriphTarget::DbgMcu => self.dbgmcu.write32(off, val),
            PeriphTarget::Dma1 => self.dma1.write32(off, val),
            PeriphTarget::Dma2F1 => self.dma2_f1.write32(off, val),
            PeriphTarget::Dma1F4 => self.dma1_f4.write32(off, val),
            PeriphTarget::Dma1P2p => self.dma1_f4.write32(off, val),
            PeriphTarget::Dma2 => self.dma2.write32(off, val),
            PeriphTarget::Tim(i) => {
                self.tim[i].write32(off, val, now, &mut self.nvic, events, cycle_offset);
                self.route_timer_events(now);
                self.sync_timer_pwm_pins(Some((events, cycle_offset)));
            }
            PeriphTarget::Tim1 => {
                self.tim1
                    .write32(off, val, now, &mut self.nvic, events, cycle_offset);
                self.route_timer_events(now);
                self.sync_timer_pwm_pins(Some((events, cycle_offset)));
            }
            PeriphTarget::Tim5 => {
                self.tim5
                    .write32(off, val, now, &mut self.nvic, events, cycle_offset);
                self.route_timer_events(now);
                self.sync_timer_pwm_pins(Some((events, cycle_offset)));
            }
            PeriphTarget::Tim6 => {
                self.tim6
                    .write32(off, val, now, &mut self.nvic, events, cycle_offset);
                self.route_timer_events(now);
            }
            PeriphTarget::Tim7 => {
                self.tim7
                    .write32(off, val, now, &mut self.nvic, events, cycle_offset);
                self.route_timer_events(now);
            }
            PeriphTarget::Tim8 => {
                self.tim8
                    .write32(off, val, now, &mut self.nvic, events, cycle_offset);
                self.route_timer_events(now);
                self.sync_timer_pwm_pins(Some((events, cycle_offset)));
            }
            PeriphTarget::Tim12 => {
                self.tim12
                    .write32(off, val, now, &mut self.nvic, events, cycle_offset)
            }
            PeriphTarget::Tim13 => {
                self.tim13
                    .write32(off, val, now, &mut self.nvic, events, cycle_offset)
            }
            PeriphTarget::Tim14 => {
                self.tim14
                    .write32(off, val, now, &mut self.nvic, events, cycle_offset)
            }
            PeriphTarget::Tim15 => {
                self.tim15
                    .write32(off, val, now, &mut self.nvic, events, cycle_offset);
                self.route_timer_events(now);
                self.sync_timer_pwm_pins(Some((events, cycle_offset)));
            }
            PeriphTarget::Tim16 => {
                self.tim16
                    .write32(off, val, now, &mut self.nvic, events, cycle_offset);
                self.route_timer_events(now);
                self.sync_timer_pwm_pins(Some((events, cycle_offset)));
            }
            PeriphTarget::Tim17 => {
                self.tim17
                    .write32(off, val, now, &mut self.nvic, events, cycle_offset);
                self.route_timer_events(now);
                self.sync_timer_pwm_pins(Some((events, cycle_offset)));
            }
            PeriphTarget::TimExt(i) => {
                self.tim_ext[i].write32(off, val, now, &mut self.nvic, events, cycle_offset);
                self.route_timer_events(now);
                if self.variant.is_cortex_m0_class() {
                    self.sync_timer_pwm_pins(Some((events, cycle_offset)));
                }
            }
            PeriphTarget::Rtc => self.rtc.write32(off, val, now),
            PeriphTarget::Iwdg => self.iwdg.write32(off, val, now),
            PeriphTarget::Wwdg => self.wwdg.write32(off, val, now, &mut self.nvic),
            PeriphTarget::Usart(i) => {
                self.usart[i].write32_at(off, val, now, &mut self.nvic, events, cycle_offset);
                let is_tx_reg = (self.variant.uses_v2_comm() && off == 0x28)
                    || (!self.variant.uses_v2_comm() && off == 0x04);
                if is_tx_reg && !self.uart_plugins.is_empty() {
                    let ch = (i + 1) as u8;
                    let tx_byte = (val & 0xFF) as u8;
                    let mut rx_pending = Vec::new();
                    for dev in &mut self.uart_plugins {
                        let dch = dev.channel();
                        if dch == 0 || dch == ch {
                            dev.on_tx(tx_byte);
                            while let Some(b) = dev.poll_rx() {
                                rx_pending.push(b);
                            }
                        }
                    }
                    for b in rx_pending {
                        let _ = self.usart[i].inject_rx(b, &mut self.nvic);
                    }
                }
            }
            PeriphTarget::I2c(0) => {
                self.i2c1
                    .write32_with_irq_at(off, val, now, &mut self.nvic, events, cycle_offset)
            }
            PeriphTarget::I2c(1) => {
                self.i2c2
                    .write32_with_irq_at(off, val, now, &mut self.nvic, events, cycle_offset)
            }
            PeriphTarget::I2c(2) => {
                self.i2c3
                    .write32_with_irq_at(off, val, now, &mut self.nvic, events, cycle_offset)
            }
            PeriphTarget::I2c(3) => {
                self.i2c4
                    .write32_with_irq_at(off, val, now, &mut self.nvic, events, cycle_offset)
            }
            PeriphTarget::I2c(4) => {
                self.i2c5
                    .write32_with_irq_at(off, val, now, &mut self.nvic, events, cycle_offset)
            }
            PeriphTarget::Adc(0) => {
                let prev_adon = (self.adc1.cr2 & 1) != 0;
                self.adc1.write32_at(off, val, now, &mut self.nvic);
                let triggered = off == 0x08
                    && match self.variant {
                        Stm32Variant::F4 => (val & 1) != 0 && (val & (1 << 30)) != 0,
                        Stm32Variant::F1 => (val & 1) != 0 && ((val & (1 << 22)) != 0 || prev_adon),
                        _ => (val & (1 << 2)) != 0 && (self.adc1.sr & 1) != 0,
                    };
                let deferred = self.adc1.next_deadline() != u64::MAX;
                if triggered && !deferred {
                    if self.variant == Stm32Variant::F4 && (self.adc_common.ccr & 0x1F) != 0 {
                        let multi = self.adc_common.ccr & 0x1F;
                        let _ = self.adc2.start_regular_conversion_at(now, &mut self.nvic);
                        if multi >= 0x10 {
                            let _ = self.adc3.start_regular_conversion_at(now, &mut self.nvic);
                        }
                        self.adc_common.cdr =
                            (self.adc1.dr & 0xFFFF) | ((self.adc2.dr & 0xFFFF) << 16);
                    }
                    if self.adc_dma_triggered(0, off, val, prev_adon) {
                        self.push_dma_request(DmaRequest::Adc(0));
                    }
                } else if triggered
                    && self.variant == Stm32Variant::F4
                    && (self.adc_common.ccr & 0x1F) != 0
                {
                    let multi = self.adc_common.ccr & 0x1F;
                    let _ = self.adc2.start_regular_conversion_at(now, &mut self.nvic);
                    if multi >= 0x10 {
                        let _ = self.adc3.start_regular_conversion_at(now, &mut self.nvic);
                    }
                }
            }
            PeriphTarget::Adc(1) => {
                let prev_adon = (self.adc2.cr2 & 1) != 0;
                self.adc2.write32_at(off, val, now, &mut self.nvic);
                if self.adc2.next_deadline() == u64::MAX
                    && self.adc_dma_triggered(1, off, val, prev_adon)
                {
                    self.push_dma_request(DmaRequest::Adc(1));
                }
            }
            PeriphTarget::Adc(_) => {
                let prev_adon = (self.adc3.cr2 & 1) != 0;
                self.adc3.write32_at(off, val, now, &mut self.nvic);
                if self.adc3.next_deadline() == u64::MAX
                    && self.adc_dma_triggered(2, off, val, prev_adon)
                {
                    self.push_dma_request(DmaRequest::Adc(2));
                }
            }
            PeriphTarget::AdcCommon => {
                self.adc_common.write32(off, val);
                if off == 0x04 {
                    let presc = (((val >> 16) & 0x03) + 1) * 2;
                    self.adc1.adc_prescaler = presc;
                    self.adc2.adc_prescaler = presc;
                    self.adc3.adc_prescaler = presc;
                }
            }
            PeriphTarget::Dac => {
                if self.dac.write32(off, val) {
                    self.sync_dac_to_adc();
                }
            }
            PeriphTarget::Spi(0) => {
                self.spi1
                    .write32_at(off, val, now, &mut self.nvic, events, cycle_offset);
                if off == 0x0C {
                    if let Some(rx) = self.dispatch_spi_plugins(1, (val & 0xFF) as u8) {
                        self.spi1.set_pending_rx_override(rx as u16);
                    }
                    self.forward_spi_to_tft(1, val);
                }
            }
            PeriphTarget::Spi(1) => {
                self.spi2
                    .write32_at(off, val, now, &mut self.nvic, events, cycle_offset);
                if off == 0x0C {
                    if let Some(rx) = self.dispatch_spi_plugins(2, (val & 0xFF) as u8) {
                        self.spi2.set_pending_rx_override(rx as u16);
                    }
                    self.forward_spi_to_tft(2, val);
                }
            }
            PeriphTarget::Spi(2) => {
                self.spi3
                    .write32_at(off, val, now, &mut self.nvic, events, cycle_offset);
                if off == 0x0C {
                    if let Some(rx) = self.dispatch_spi_plugins(3, (val & 0xFF) as u8) {
                        self.spi3.set_pending_rx_override(rx as u16);
                    }
                    self.forward_spi_to_tft(3, val);
                }
            }
            PeriphTarget::Spi(3) => {
                // 虚拟 SPI4：不接 TFT 转发、不接 DMA 请求
                self.spi4
                    .write32_at(off, val, now, &mut self.nvic, events, cycle_offset);
            }
            PeriphTarget::Spi(4) => {
                // 虚拟 SPI5：不接 TFT 转发、不接 DMA 请求
                self.spi5
                    .write32_at(off, val, now, &mut self.nvic, events, cycle_offset);
            }
            PeriphTarget::I2sExt(0) => {
                self.i2s2ext
                    .write32(off, val, &mut self.nvic, events, cycle_offset);
            }
            PeriphTarget::I2sExt(_) => {
                self.i2s3ext
                    .write32(off, val, &mut self.nvic, events, cycle_offset);
            }
            PeriphTarget::Can(0) => {
                if let Some(frame) = self.can1.write32(off, val, &mut self.nvic) {
                    if self.caps & CAP_CAN != 0 {
                        self.can2.receive_frame_with_shared_filters(
                            frame,
                            Some(&self.can1),
                            &mut self.nvic,
                        );
                    }
                    self.dispatch_can_plugins_tx(frame);
                }
            }
            PeriphTarget::Can(_) => {
                if let Some(frame) = self.can2.write32(off, val, &mut self.nvic) {
                    if self.caps & CAP_CAN != 0 {
                        self.can1
                            .receive_frame_with_shared_filters(frame, None, &mut self.nvic);
                    }
                    self.dispatch_can_plugins_tx(frame);
                }
            }
            PeriphTarget::Sdio => self.sdio.write32(off, val, &mut self.nvic),
            PeriphTarget::UsbFs => {
                self.usb_fs.write32(off, val, &mut self.nvic);
                self.pump_usb_host();
            }
            PeriphTarget::UsbFsPma => self.usb_fs.write_pma32(off, val),
            PeriphTarget::UsbOtg(0) => {
                self.usb_otg_fs.write32(off, val, &mut self.nvic);
                self.pump_usb_host();
            }
            PeriphTarget::UsbOtg(_) => {
                self.usb_otg_hs.write32(off, val, &mut self.nvic);
                self.pump_usb_host();
            }
            PeriphTarget::Eth => self.eth.write32(off, val, &mut self.nvic),
            PeriphTarget::Dcmi => self.dcmi.write32(off, val, &mut self.nvic),
            PeriphTarget::UsbPd => self.usbpd.write32_with_irq(off, val, &mut self.nvic),
            PeriphTarget::Ipcc => self.ipcc.write32(off, val, &mut self.nvic),
            PeriphTarget::Hsem => self.hsem.write32(off, val, &mut self.nvic),
            PeriphTarget::Afio(idx) => self.afio_regs[idx] = val,
            PeriphTarget::DmaMux(idx) => self.dmamux_regs[idx] = val,
            PeriphTarget::Qspi(idx) => self.qspi_regs[idx] = val,
            PeriphTarget::Exti => self.exti.write32(off, val, &mut self.nvic),
            // decode_addr 仅产生 I2c/Spi 索引 0..=4（0..=2 已由上方显式臂处理）
            PeriphTarget::I2c(_) | PeriphTarget::Spi(_) => {
                unreachable!("decode_addr 仅产生 I2c/Spi 索引 0..=4")
            }
        }
    }

    fn dispatch_spi_plugins(&mut self, channel: u8, tx: u8) -> Option<u8> {
        let mut out = None;
        for slave in &mut self.spi_plugins {
            let sch = slave.channel();
            if sch == 0 || sch == channel {
                out = Some(slave.transfer(tx));
            }
        }
        out
    }

    fn dispatch_can_plugins_tx(&mut self, frame: CanFrame) {
        if self.can_plugins.is_empty() {
            return;
        }
        let extended = (frame.id_reg & (1 << 2)) != 0;
        let id = if extended {
            (frame.id_reg >> 3) & 0x1FFF_FFFF
        } else {
            (frame.id_reg >> 21) & 0x7FF
        };
        let rtr = (frame.id_reg & (1 << 1)) != 0;
        let mut data = [0u8; 8];
        data[0..4].copy_from_slice(&frame.data_lo.to_le_bytes());
        data[4..8].copy_from_slice(&frame.data_hi.to_le_bytes());
        let bus_frame = pulse_core::ext_bus::CanBusFrame {
            id,
            extended,
            rtr,
            dlc: frame.dlc.min(8),
            data,
        };
        for node in &mut self.can_plugins {
            node.on_tx(&bus_frame);
        }
        self.poll_can_plugins();
    }

    fn poll_can_plugins(&mut self) {
        if self.can_plugins.is_empty() {
            return;
        }
        let mut rx_frames = Vec::new();
        for node in &mut self.can_plugins {
            while let Some(f) = node.poll_rx() {
                rx_frames.push(f);
            }
        }
        for bf in rx_frames {
            let mut id_reg = if bf.extended {
                ((bf.id & 0x1FFF_FFFF) << 3) | (1 << 2)
            } else {
                (bf.id & 0x7FF) << 21
            };
            if bf.rtr {
                id_reg |= 1 << 1;
            }
            let frame = CanFrame {
                id_reg,
                dlc: bf.dlc.min(8),
                fmi: 0,
                data_lo: u32::from_le_bytes([bf.data[0], bf.data[1], bf.data[2], bf.data[3]]),
                data_hi: u32::from_le_bytes([bf.data[4], bf.data[5], bf.data[6], bf.data[7]]),
            };
            let _ = self.can1.receive_frame(frame, &mut self.nvic);
        }
    }

    fn apply_rcc_write(&mut self, off: u32, val: u32) {
        let old = self.rcc.read32(off);
        self.rcc.write32(off, val);
        if self.variant == Stm32Variant::F1 && off == 0x04 {
            let presc = (((val >> 14) & 0x03) + 1) * 2;
            self.adc1.adc_prescaler = presc;
            self.adc2.adc_prescaler = presc;
            self.adc3.adc_prescaler = presc;
        }
        let rising = val & !old;
        if rising == 0 {
            return;
        }
        match self.variant {
            Stm32Variant::F4 | Stm32Variant::H7 => match off {
                0x10 => {
                    // AHB1RSTR
                    for i in 0..9usize {
                        if (rising & (1 << i)) != 0 && i < self.gpio.len() {
                            self.gpio[i].reset();
                        }
                    }
                    if (rising & (1 << 12)) != 0 {
                        self.crc.reset();
                    }
                    if (rising & (1 << 21)) != 0 {
                        self.dma1_f4.reset();
                    }
                    if (rising & (1 << 22)) != 0 {
                        self.dma2.reset();
                    }
                    if (rising & (1 << 25)) != 0 {
                        self.eth.reset();
                    }
                    if (rising & (1 << 29)) != 0 {
                        self.usb_otg_hs.reset();
                    }
                }
                0x14 => {
                    // AHB2RSTR
                    if (rising & (1 << 0)) != 0 {
                        self.dcmi.reset();
                    }
                    if (rising & (1 << 6)) != 0 {
                        self.rng.reset();
                    }
                    if (rising & (1 << 7)) != 0 {
                        self.usb_otg_fs.reset();
                    }
                }
                0x18 if (rising & 1) != 0 => {
                    self.fsmc.reset();
                }
                0x20 => {
                    // APB1RSTR
                    for (i, t) in self.tim.iter_mut().enumerate() {
                        if (rising & (1 << i)) != 0 {
                            t.reset();
                        }
                    }
                    if (rising & (1 << 3)) != 0 {
                        self.tim5.reset();
                    }
                    if (rising & (1 << 4)) != 0 {
                        self.tim6.reset();
                    }
                    if (rising & (1 << 5)) != 0 {
                        self.tim7.reset();
                    }
                    if (rising & (1 << 6)) != 0 {
                        self.tim12.reset();
                    }
                    if (rising & (1 << 7)) != 0 {
                        self.tim13.reset();
                    }
                    if (rising & (1 << 8)) != 0 {
                        self.tim14.reset();
                    }
                    if (rising & (1 << 11)) != 0 {
                        self.wwdg.reset();
                    }
                    if (rising & (1 << 14)) != 0 {
                        self.spi2.reset();
                    }
                    if (rising & (1 << 15)) != 0 {
                        self.spi3.reset();
                    }
                    for i in 0..4usize {
                        if (rising & (1 << (17 + i))) != 0 {
                            self.usart[1 + i].reset();
                        }
                    }
                    if (rising & (1 << 21)) != 0 {
                        self.i2c1.reset();
                    }
                    if (rising & (1 << 22)) != 0 {
                        self.i2c2.reset();
                    }
                    if (rising & (1 << 23)) != 0 {
                        self.i2c3.reset();
                    }
                    if (rising & (1 << 25)) != 0 {
                        self.can1.reset();
                    }
                    if (rising & (1 << 26)) != 0 {
                        self.can2.reset();
                    }
                    if (rising & (1 << 28)) != 0 {
                        self.pwr.reset();
                    }
                    if (rising & (1 << 29)) != 0 {
                        self.dac.reset();
                    }
                }
                0x24 => {
                    // APB2RSTR
                    if (rising & (1 << 0)) != 0 {
                        self.tim1.reset();
                    }
                    if (rising & (1 << 1)) != 0 {
                        self.tim8.reset();
                    }
                    if (rising & (1 << 4)) != 0 {
                        self.usart[0].reset();
                    }
                    if (rising & (1 << 5)) != 0 {
                        self.usart[5].reset();
                    }
                    if (rising & (1 << 8)) != 0 {
                        self.adc1.reset();
                        self.adc2.reset();
                        self.adc3.reset();
                        self.adc_common.reset();
                    }
                    if (rising & (1 << 11)) != 0 {
                        self.sdio.reset();
                    }
                    if (rising & (1 << 12)) != 0 {
                        self.spi1.reset();
                    }
                    if (rising & (1 << 14)) != 0 {
                        self.afio_regs = [0; 8];
                    }
                    for (i, t) in self.tim_ext.iter_mut().enumerate().take(3) {
                        if (rising & (1 << (16 + i))) != 0 {
                            t.reset();
                        }
                    }
                }
                0x70 if (rising & (1 << 16)) != 0 => {
                    self.rtc.reset_backup_domain();
                }
                _ => {}
            },
            Stm32Variant::F1 => match off {
                0x0C => {
                    // APB2RSTR
                    if (rising & (1 << 0)) != 0 {
                        self.afio_regs = [0; 8];
                    }
                    for i in 0..7usize {
                        if (rising & (1 << (2 + i))) != 0 && i < self.gpio.len() {
                            self.gpio[i].reset();
                        }
                    }
                    if (rising & (1 << 9)) != 0 {
                        self.adc1.reset();
                    }
                    if (rising & (1 << 10)) != 0 {
                        self.adc2.reset();
                    }
                    if (rising & (1 << 11)) != 0 {
                        self.tim1.reset();
                    }
                    if (rising & (1 << 12)) != 0 {
                        self.spi1.reset();
                    }
                    if (rising & (1 << 13)) != 0 {
                        self.tim8.reset();
                    }
                    if (rising & (1 << 14)) != 0 {
                        self.usart[0].reset();
                    }
                    if (rising & (1 << 15)) != 0 {
                        self.adc3.reset();
                    }
                }
                0x10 => {
                    // APB1RSTR
                    for (i, t) in self.tim.iter_mut().enumerate() {
                        if (rising & (1 << i)) != 0 {
                            t.reset();
                        }
                    }
                    if (rising & (1 << 3)) != 0 {
                        self.tim5.reset();
                    }
                    if (rising & (1 << 4)) != 0 {
                        self.tim6.reset();
                    }
                    if (rising & (1 << 5)) != 0 {
                        self.tim7.reset();
                    }
                    if (rising & (1 << 11)) != 0 {
                        self.wwdg.reset();
                    }
                    if (rising & (1 << 14)) != 0 {
                        self.spi2.reset();
                    }
                    if (rising & (1 << 15)) != 0 {
                        self.spi3.reset();
                    }
                    for i in 0..4usize {
                        if (rising & (1 << (17 + i))) != 0 {
                            self.usart[1 + i].reset();
                        }
                    }
                    if (rising & (1 << 21)) != 0 {
                        self.i2c1.reset();
                    }
                    if (rising & (1 << 22)) != 0 {
                        self.i2c2.reset();
                    }
                    if (rising & (1 << 23)) != 0 {
                        self.usb_fs.reset();
                    }
                    if (rising & (1 << 25)) != 0 {
                        self.can1.reset();
                    }
                    if (rising & (1 << 27)) != 0 {
                        self.bkp.reset();
                    }
                    if (rising & (1 << 28)) != 0 {
                        self.pwr.reset();
                    }
                    if (rising & (1 << 29)) != 0 {
                        self.dac.reset();
                    }
                }
                0x20 if (rising & (1 << 16)) != 0 => {
                    self.bkp.dr.fill(0);
                    self.rtc.reset_backup_domain();
                }
                _ => {}
            },
            Stm32Variant::F0
            | Stm32Variant::C0
            | Stm32Variant::G0
            | Stm32Variant::L4
            | Stm32Variant::Wb => {
                match off {
                    0x28 => {
                        // AHBRSTR
                        for i in 0..3usize {
                            if (rising & (1 << (17 + i))) != 0 && i < self.gpio.len() {
                                self.gpio[i].reset();
                            }
                        }
                    }
                    0x0C => {
                        // APB2RSTR
                        if (rising & (1 << 0)) != 0 {
                            self.afio_regs = [0; 8];
                        }
                        if (rising & (1 << 9)) != 0 {
                            self.adc1.reset();
                        }
                        if (rising & (1 << 11)) != 0 {
                            self.tim1.reset();
                        }
                        if (rising & (1 << 12)) != 0 {
                            self.spi1.reset();
                        }
                        if (rising & (1 << 14)) != 0 {
                            self.usart[0].reset();
                        }
                        for i in 0..3usize {
                            if (rising & (1 << (16 + i))) != 0 {
                                self.tim_ext[1 + i].reset();
                            }
                        }
                    }
                    0x10 => {
                        // APB1RSTR
                        if (rising & (1 << 1)) != 0 {
                            self.tim[1].reset();
                        }
                        if (rising & (1 << 4)) != 0 {
                            self.tim6.reset();
                        }
                        if (rising & (1 << 5)) != 0 {
                            self.tim7.reset();
                        }
                        if (rising & (1 << 8)) != 0 {
                            self.tim_ext[0].reset();
                        }
                        if (rising & (1 << 11)) != 0 {
                            self.wwdg.reset();
                        }
                        if (rising & (1 << 14)) != 0 {
                            self.spi2.reset();
                        }
                        if (rising & (1 << 17)) != 0 {
                            self.usart[1].reset();
                        }
                        if (rising & (1 << 21)) != 0 {
                            self.i2c1.reset();
                        }
                        if (rising & (1 << 22)) != 0 {
                            self.i2c2.reset();
                        }
                        if (rising & (1 << 28)) != 0 {
                            self.pwr.reset();
                        }
                    }
                    0x20 if (rising & (1 << 16)) != 0 => {
                        self.rtc.reset_backup_domain();
                    }
                    _ => {}
                }
            }
        }
    }

    pub fn update_timer_clock_divs(&mut self, now: u64) {
        let tree = self.rcc.clock_tree();
        let apb1_tim_div = (tree.hclk_hz / tree.tim1_hz.max(1)).max(1);
        let apb2_tim_div = (tree.hclk_hz / tree.tim2_hz.max(1)).max(1);
        for t in &mut self.tim {
            t.set_bus_div(apb1_tim_div, now, &mut self.nvic);
        }
        self.tim5.set_bus_div(apb1_tim_div, now, &mut self.nvic);
        self.tim6.set_bus_div(apb1_tim_div, now, &mut self.nvic);
        self.tim7.set_bus_div(apb1_tim_div, now, &mut self.nvic);
        self.tim12.set_bus_div(apb1_tim_div, now, &mut self.nvic);
        self.tim13.set_bus_div(apb1_tim_div, now, &mut self.nvic);
        self.tim14.set_bus_div(apb1_tim_div, now, &mut self.nvic);
        self.tim1.set_bus_div(apb2_tim_div, now, &mut self.nvic);
        self.tim8.set_bus_div(apb2_tim_div, now, &mut self.nvic);
        self.tim15.set_bus_div(apb2_tim_div, now, &mut self.nvic);
        self.tim16.set_bus_div(apb2_tim_div, now, &mut self.nvic);
        self.tim17.set_bus_div(apb2_tim_div, now, &mut self.nvic);
        if self.variant.is_cortex_m0_class() {
            self.tim_ext[0].set_bus_div(apb1_tim_div, now, &mut self.nvic);
            for t in &mut self.tim_ext[1..4] {
                t.set_bus_div(apb2_tim_div, now, &mut self.nvic);
            }
        } else {
            for t in &mut self.tim_ext {
                t.set_bus_div(apb2_tim_div, now, &mut self.nvic);
            }
        }
        let apb1_div = (tree.hclk_hz / tree.pclk1_hz.max(1)).max(1);
        let apb2_div = (tree.hclk_hz / tree.pclk2_hz.max(1)).max(1);
        for (i, u) in self.usart.iter_mut().enumerate() {
            let pclk = if self.variant.is_cortex_m0_class() || matches!(i, 1..=4) {
                tree.pclk1_hz
            } else {
                tree.pclk2_hz
            };
            u.set_clocks(pclk, tree.hclk_hz);
        }
        self.spi1.bus_div = apb2_div;
        self.spi2.bus_div = apb1_div;
        self.spi3.bus_div = apb1_div;
        self.spi4.bus_div = apb2_div;
        self.spi5.bus_div = apb2_div;
        self.i2c1.bus_div = apb1_div;
        self.i2c2.bus_div = apb1_div;
        self.i2c3.bus_div = apb1_div;
        self.i2c4.bus_div = apb1_div;
        self.i2c5.bus_div = apb1_div;
        self.adc1.bus_div = apb2_div;
        self.adc2.bus_div = apb2_div;
        self.adc3.bus_div = apb2_div;
    }

    pub fn push_dma_request(&mut self, req: DmaRequest) {
        if self.pending_dma_requests.len() < 2048 {
            self.pending_dma_requests.push(req);
        }
    }

    pub fn take_dma_requests(&mut self) -> Vec<DmaRequest> {
        std::mem::take(&mut self.pending_dma_requests)
    }

    fn adc_dma_triggered(&self, idx: usize, off: u32, val: u32, prev_adon: bool) -> bool {
        if off != 0x08 {
            return false;
        }
        let adc = self.adc_ref(idx);
        match self.variant {
            Stm32Variant::F4 => (val & 1) != 0 && (val & (1 << 30)) != 0 && (val & (1 << 8)) != 0,
            Stm32Variant::F1 => {
                (val & 1) != 0 && ((val & (1 << 22)) != 0 || prev_adon) && (val & (1 << 8)) != 0
            }
            _ => (val & (1 << 2)) != 0 && (adc.sr & 1) != 0 && (adc.sqr1 & 1) != 0,
        }
    }

    pub fn is_hw_paced_dma_target(&self, par: u32, dir_mem_to_periph: bool) -> bool {
        let Some((target, _)) =
            Self::decode_addr(self.variant, self.gpio.len(), self.has_fsmc, self.caps, par)
        else {
            return false;
        };
        match target {
            PeriphTarget::Usart(i) => !dir_mem_to_periph && self.usart[i].dmar_enabled(),
            PeriphTarget::Adc(i) => {
                if dir_mem_to_periph {
                    return false;
                }
                if self.variant.uses_v2_comm() {
                    (self.adc_ref(i).sqr1 & 1) != 0
                } else {
                    (self.adc_ref(i).cr2 & (1 << 8)) != 0
                }
            }
            PeriphTarget::Dac => dir_mem_to_periph && (self.dac.cr & ((1 << 12) | (1 << 28))) != 0,
            PeriphTarget::Dcmi => !dir_mem_to_periph && (self.dcmi.cr & ((1 << 14) | 1)) != 0,
            PeriphTarget::Sdio => (self.sdio.dctrl & (1 << 3)) != 0,
            _ => false,
        }
    }

    /// STM32F407 FSMC Bank1 NE4 16-bit 8080 并口 TFT 快速写入。
    ///
    /// 默认按正点原子 Explorer 约定使用地址线 A6（16-bit 模式下字节偏移 bit 7 = `0x80`）：
    /// - `0x6C00_0000` (A6 = 0): 命令寄存器 (`write_cmd`)
    /// - `0x6C00_0080` (A6 = 1): 数据寄存器 (`write_data16`)
    pub fn write_fsmc_tft16(&mut self, addr: u32, val: u16) {
        if !self.has_fsmc {
            return;
        }
        let Some(tft) = &mut self.tft else {
            return;
        };
        if (addr & self.fsmc.tft_rs_mask) != 0 {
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
            3 => tft.spi_channel == 3,
            _ => false,
        };
        if !matches_bus {
            return;
        }
        let gpio = &self.gpio;
        let cr1 = match bus {
            2 => self.spi2.cr1,
            3 => self.spi3.cr1,
            _ => self.spi1.cr1,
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
