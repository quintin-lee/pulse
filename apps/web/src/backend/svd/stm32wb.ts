import { ARM_CAP } from "../mcu";
import type { SvdPeripheralGroup } from "./types";
import { STM32_SHARED_GROUPS } from "./stm32Shared";
import {
  buildAdcV2Group,
  buildCoreDebugGroup,
  buildCrcGroup,
  buildDbgMcuGroup,
  buildDmaChannelGroup,
  buildDmamuxGroup,
  buildExtiGroup,
  buildFlashBasicGroup,
  buildGpioModerGroup,
  buildI2cV2Group,
  buildMpuGroup,
  buildPwrGroup,
  buildQspiGroup,
  buildRccBasicGroup,
  buildRngGroup,
  buildRtcBcdGroup,
  buildScbFpuGroup,
  buildSpiGroup,
  buildSyscfgGroup,
  buildTimAdvGroup,
  buildTimGpGroup,
  buildUsartV2Group,
  buildUsbFsGroup,
} from "./stm32Builders";

const SYSTICK_GROUP = STM32_SHARED_GROUPS[4];
const IWDG_GROUP = STM32_SHARED_GROUPS[6];
const WWDG_GROUP = STM32_SHARED_GROUPS[9];

export const STM32WB_GROUPS: readonly SvdPeripheralGroup[] = [
  buildRccBasicGroup("rcc_wb", 0x5800_0000, { hsiMhz: 16, hasLse: true, hasCss: true }),
  buildGpioModerGroup("gpioa_wb", "GPIOA (AHB2)", 0x4800_0000),
  buildGpioModerGroup("gpiob_wb", "GPIOB (AHB2)", 0x4800_0400),
  {
    id: "ipcc_wb",
    name: "IPCC",
    baseAddr: 0x5800_0c00,
    registers: [
      {
        name: "C1CR",
        addr: 0x5800_0c00,
        desc: "CPU1 控制寄存器",
        fields: [
          { name: "RXOIE", lsb: 0, width: 1, desc: "RX 占用中断使能" },
          { name: "TXFIE", lsb: 16, width: 1, desc: "TX 空闲中断使能" },
        ],
      },
      {
        name: "C1MR",
        addr: 0x5800_0c04,
        desc: "CPU1 中断屏蔽寄存器",
        fields: [
          { name: "CHxOM", lsb: 0, width: 6, desc: "RX 占用屏蔽" },
          { name: "CHxFM", lsb: 16, width: 6, desc: "TX 空闲屏蔽" },
        ],
      },
      {
        name: "C1SCR",
        addr: 0x5800_0c08,
        desc: "CPU1 状态设置/清除",
        fields: [
          { name: "CHxC", lsb: 0, width: 6, desc: "清除 RX 标志" },
          { name: "CHxS", lsb: 16, width: 6, desc: "设置 TX 标志" },
        ],
      },
      {
        name: "C1TOC2SR",
        addr: 0x5800_0c0c,
        desc: "CPU1 到 CPU2 状态寄存器",
        fields: [{ name: "CHxF", lsb: 0, width: 6, desc: "通道占用位图" }],
      },
      {
        name: "C2TOC1SR",
        addr: 0x5800_0c10,
        desc: "CPU2 到 CPU1 状态寄存器",
        fields: [{ name: "CHxF", lsb: 0, width: 6, desc: "通道消息到达位图" }],
      },
    ],
  },
  {
    id: "hsem_wb",
    name: "HSEM",
    baseAddr: 0x5800_1400,
    registers: [
      {
        name: "R0",
        addr: 0x5800_1400,
        desc: "硬件信号量 0",
        fields: [
          { name: "PROCID", lsb: 0, width: 8, desc: "进程 ID" },
          { name: "COREID", lsb: 8, width: 4, desc: "核心 ID" },
          { name: "LOCK", lsb: 31, width: 1, desc: "锁定状态" },
        ],
      },
      {
        name: "R1",
        addr: 0x5800_1404,
        desc: "硬件信号量 1",
        fields: [
          { name: "PROCID", lsb: 0, width: 8, desc: "进程 ID" },
          { name: "COREID", lsb: 8, width: 4, desc: "核心 ID" },
          { name: "LOCK", lsb: 31, width: 1, desc: "锁定状态" },
        ],
      },
      {
        name: "C1IER",
        addr: 0x5800_1500,
        desc: "CPU1 中断使能寄存器",
        fields: [{ name: "ISE", lsb: 0, width: 32, desc: "通道 0..31 中断使能" }],
      },
      {
        name: "C1ISR",
        addr: 0x5800_1508,
        desc: "CPU1 中断状态寄存器",
        fields: [{ name: "ISF", lsb: 0, width: 32, desc: "通道 0..31 中断标志" }],
      },
      {
        name: "C1MISR",
        addr: 0x5800_150c,
        desc: "CPU1 屏蔽后中断状态",
        fields: [{ name: "MISF", lsb: 0, width: 32, desc: "待处理信号量中断" }],
      },
      {
        name: "CR",
        addr: 0x5800_1540,
        desc: "全局清除控制寄存器",
        fields: [
          { name: "COREID", lsb: 8, width: 4, desc: "目标核心 ID" },
          { name: "KEY", lsb: 16, width: 16, desc: "安全密钥" },
        ],
      },
      {
        name: "KEYR",
        addr: 0x5800_1544,
        desc: "安全密钥寄存器",
        fields: [{ name: "KEY", lsb: 16, width: 16, desc: "清除操作密钥" }],
      },
    ],
  },
  buildSyscfgGroup("syscfg_wb", 0x4001_0000),
  buildExtiGroup("exti_wb", 0x5800_0800),
  buildDmaChannelGroup("dma1_wb", "DMA1", 0x4002_0000),
  buildDmaChannelGroup("dma2_wb", "DMA2", 0x4002_0400),
  buildDmamuxGroup("dmamux_wb", 0x4002_0800),
  buildUsartV2Group("usart1_wb", "USART1", 0x4001_3800),
  buildUsartV2Group("lpuart1_wb", "LPUART1", 0x4000_8000),
  buildI2cV2Group("i2c1_wb", "I2C1", 0x4000_5400),
  buildI2cV2Group("i2c3_wb", "I2C3", 0x4000_5c00),
  buildSpiGroup("spi1_wb", "SPI1", 0x4001_3000),
  buildSpiGroup("spi2_wb", "SPI2", 0x4000_3800),
  buildAdcV2Group("adc1_wb", "ADC1", 0x5004_0000),
  buildTimAdvGroup("tim1_wb", "TIM1", 0x4001_2c00),
  buildTimGpGroup("tim2_wb", "TIM2", 0x4000_0000, true),
  buildTimAdvGroup("tim16_wb", "TIM16", 0x4001_4400, ARM_CAP.TIM15_17),
  buildTimAdvGroup("tim17_wb", "TIM17", 0x4001_4800, ARM_CAP.TIM15_17),
  buildUsbFsGroup("usb_wb", "USB", 0x4000_6800),
  buildQspiGroup("quadspi_wb", 0xa000_1000),
  buildRngGroup("rng_wb", 0x5800_1000, ARM_CAP.RNG),
  buildRtcBcdGroup("rtc_wb", 0x4000_2800),
  buildPwrGroup("pwr_wb", 0x5800_0400),
  buildCrcGroup("crc_wb", 0x4002_3000, true),
  IWDG_GROUP,
  WWDG_GROUP,
  buildFlashBasicGroup("flash_wb", 0x5800_4000),
  buildDbgMcuGroup("dbgmcu_wb", 0xe004_2000),
  buildScbFpuGroup("scb_fpu_wb"),
  buildMpuGroup("mpu_wb"),
  buildCoreDebugGroup("core_debug_wb"),
  SYSTICK_GROUP,
];
