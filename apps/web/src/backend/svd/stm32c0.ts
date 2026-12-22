import type { SvdPeripheralGroup } from "./types";
import { STM32_SHARED_GROUPS } from "./stm32Shared";
import {
  buildAdcV2Group,
  buildCrcGroup,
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
} from "./stm32Builders";

const SYSTICK_GROUP = STM32_SHARED_GROUPS[4];
const IWDG_GROUP = STM32_SHARED_GROUPS[6];
const WWDG_GROUP = STM32_SHARED_GROUPS[9];

export const STM32C0_GROUPS: readonly SvdPeripheralGroup[] = [
  buildRccBasicGroup("rcc_c0", 0x4002_1000, { hsiMhz: 48, hasLse: true, hasCss: false }),
  buildGpioModerGroup("gpioa_c0", "GPIOA (IOPORT)", 0x5000_0000),
  buildGpioModerGroup("gpiob_c0", "GPIOB (IOPORT)", 0x5000_0400),
  buildSyscfgGroup("syscfg_c0", 0x4001_0000),
  buildExtiGroup("exti_c0", 0x4002_1800),
  buildDmaChannelGroup("dma1_c0", "DMA1", 0x4002_0000),
  buildDmamuxGroup("dmamux_c0", 0x4002_0800),
  buildUsartV2Group("usart1_c0", "USART1", 0x4001_3800),
  buildUsartV2Group("usart2_c0", "USART2", 0x4000_4400),
  buildI2cV2Group("i2c1_c0", "I2C1", 0x4000_5400),
  buildSpiGroup("spi1_c0", "SPI1", 0x4001_3000),
  buildAdcV2Group("adc1_c0", "ADC1", 0x4001_2400),
  buildTimAdvGroup("tim1_c0", "TIM1", 0x4001_2c00),
  buildTimGpGroup("tim3_c0", "TIM3", 0x4000_0400),
  buildTimAdvGroup("tim14_c0", "TIM14", 0x4000_2000),
  buildTimAdvGroup("tim16_c0", "TIM16", 0x4001_4400),
  buildTimAdvGroup("tim17_c0", "TIM17", 0x4001_4800),
  buildRtcBcdGroup("rtc_c0", 0x4000_2800),
  buildPwrGroup("pwr_c0", 0x4000_7000),
  buildCrcGroup("crc_c0", 0x4002_3000, true),
  IWDG_GROUP,
  WWDG_GROUP,
  buildFlashBasicGroup("flash_c0", 0x4002_2000),
  buildDbgMcuGroup("dbgmcu_c0", 0x4001_5800),
  buildScbM0PlusGroup("scb_c0"),
  SYSTICK_GROUP,
];
