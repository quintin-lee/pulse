import { ARM_CAP } from "../mcu";
import type { SvdPeripheralGroup } from "./types";
import { STM32_SHARED_GROUPS } from "./stm32Shared";
import {
  buildAdcV2Group,
  buildCrcGroup,
  buildDacGroup,
  buildDbgMcuGroup,
  buildDmaChannelGroup,
  buildDmamuxGroup,
  buildExtiGroup,
  buildFlashBasicGroup,
  buildGpioModerGroup,
  buildI2cV2Group,
  buildPwrGroup,
  buildRccBasicGroup,
  buildRtcBcdGroup,
  buildScbM0PlusGroup,
  buildSpiGroup,
  buildSyscfgGroup,
  buildTimAdvGroup,
  buildTimGpGroup,
  buildUsartV2Group,
  buildUsbPdGroup,
} from "./stm32Builders";

const SYSTICK_GROUP = STM32_SHARED_GROUPS[4];
const IWDG_GROUP = STM32_SHARED_GROUPS[6];
const WWDG_GROUP = STM32_SHARED_GROUPS[9];

export const STM32G0_GROUPS: readonly SvdPeripheralGroup[] = [
  buildRccBasicGroup("rcc_g0", 0x4002_1000, { hsiMhz: 16, hasLse: true, hasCss: true }),
  buildGpioModerGroup("gpioa_g0", "GPIOA (IOPORT)", 0x5000_0000),
  buildGpioModerGroup("gpiob_g0", "GPIOB (IOPORT)", 0x5000_0400),
  buildSyscfgGroup("syscfg_g0", 0x4001_0000),
  buildExtiGroup("exti_g0", 0x4002_1800),
  buildDmaChannelGroup("dma1_g0", "DMA1", 0x4002_0000),
  buildDmamuxGroup("dmamux_g0", 0x4002_0800),
  buildUsartV2Group("usart1_g0", "USART1", 0x4001_3800),
  buildUsartV2Group("usart2_g0", "USART2", 0x4000_4400),
  buildI2cV2Group("i2c1_g0", "I2C1", 0x4000_5400),
  buildI2cV2Group("i2c2_g0", "I2C2", 0x4000_5800),
  buildSpiGroup("spi1_g0", "SPI1", 0x4001_3000),
  buildSpiGroup("spi2_g0", "SPI2", 0x4000_3800),
  buildAdcV2Group("adc1_g0", "ADC1", 0x4001_2400),
  buildDacGroup("dac_g0", 0x4000_7400),
  buildUsbPdGroup("ucpd1_g0", "UCPD1", 0x4000_a000, ARM_CAP.USBPD),
  buildTimAdvGroup("tim1_g0", "TIM1", 0x4001_2c00),
  buildTimGpGroup("tim2_g0", "TIM2", 0x4000_0000, true),
  buildTimGpGroup("tim3_g0", "TIM3", 0x4000_0400),
  buildTimAdvGroup("tim14_g0", "TIM14", 0x4000_2000),
  buildTimAdvGroup("tim15_g0", "TIM15", 0x4001_4000, ARM_CAP.TIM15_17),
  buildTimAdvGroup("tim16_g0", "TIM16", 0x4001_4400),
  buildTimAdvGroup("tim17_g0", "TIM17", 0x4001_4800),
  buildRtcBcdGroup("rtc_g0", 0x4000_2800),
  buildPwrGroup("pwr_g0", 0x4000_7000),
  buildCrcGroup("crc_g0", 0x4002_3000, true),
  IWDG_GROUP,
  WWDG_GROUP,
  buildFlashBasicGroup("flash_g0", 0x4002_2000),
  buildDbgMcuGroup("dbgmcu_g0", 0x4001_5800),
  buildScbM0PlusGroup("scb_g0"),
  SYSTICK_GROUP,
];
