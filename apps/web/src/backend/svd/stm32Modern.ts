import type { SvdPeripheralGroup, SvdRegisterDesc } from "./types";
import { STM32_SHARED_GROUPS } from "./stm32Shared";

function timExtRegs(baseAddr: number): SvdRegisterDesc[] {
  return [
    {
      name: "CR1",
      addr: baseAddr + 0x00,
      desc: "控制寄存器 1",
      fields: [
        { name: "CEN", lsb: 0, width: 1, desc: "计数器使能" },
        { name: "OPM", lsb: 3, width: 1, desc: "单脉冲模式" },
        { name: "ARPE", lsb: 7, width: 1, desc: "ARR 自动重装预装载" },
      ],
    },
    {
      name: "CR2",
      addr: baseAddr + 0x04,
      desc: "控制寄存器 2",
      fields: [{ name: "MMS", lsb: 4, width: 3, desc: "主模式 TRGO 选择" }],
    },
    {
      name: "DIER",
      addr: baseAddr + 0x0c,
      desc: "DMA/中断使能寄存器",
      fields: [
        { name: "UIE", lsb: 0, width: 1, desc: "更新中断使能" },
        { name: "CC1IE", lsb: 1, width: 1, desc: "CC1 中断使能" },
        { name: "UDE", lsb: 8, width: 1, desc: "更新 DMA 请求使能" },
      ],
    },
    {
      name: "SR",
      addr: baseAddr + 0x10,
      desc: "状态寄存器",
      fields: [
        { name: "UIF", lsb: 0, width: 1, desc: "更新中断标志" },
        { name: "CC1IF", lsb: 1, width: 1, desc: "CC1 标志" },
        { name: "BIF", lsb: 7, width: 1, desc: "刹车中断标志" },
      ],
    },
    {
      name: "RCR",
      addr: baseAddr + 0x30,
      desc: "重复计数寄存器",
      fields: [{ name: "REP", lsb: 0, width: 8, desc: "重复计数值" }],
    },
    {
      name: "BDTR",
      addr: baseAddr + 0x44,
      desc: "刹车与死区寄存器",
      fields: [
        { name: "DTG", lsb: 0, width: 8, desc: "死区时间配置" },
        { name: "BKE", lsb: 12, width: 1, desc: "刹车输入使能" },
        { name: "MOE", lsb: 15, width: 1, desc: "主输出使能" },
      ],
    },
  ];
}

function ucpdGroup(id: string, baseAddr: number): SvdPeripheralGroup {
  return {
    id,
    name: "UCPD1",
    baseAddr,
    registers: [
      {
        name: "CFG1",
        addr: baseAddr + 0x00,
        desc: "配置寄存器 1",
        fields: [{ name: "HBITCLKDIV", lsb: 0, width: 6, desc: "半比特时钟分频" }],
      },
      {
        name: "CR",
        addr: baseAddr + 0x08,
        desc: "控制寄存器",
        fields: [
          { name: "TXSEND", lsb: 2, width: 1, desc: "发送 PD 消息" },
          { name: "ANAMODE", lsb: 9, width: 1, desc: "CC 模拟角色 (0=SRC,1=SNK)" },
        ],
      },
      {
        name: "IMR",
        addr: baseAddr + 0x0c,
        desc: "中断屏蔽寄存器",
        fields: [
          { name: "TXMSGSENTIE", lsb: 2, width: 1, desc: "发送完成中断使能" },
          { name: "RXMSGENDIE", lsb: 12, width: 1, desc: "接收完成中断使能" },
        ],
      },
      {
        name: "SR",
        addr: baseAddr + 0x14,
        desc: "状态寄存器",
        fields: [
          { name: "TXMSGSENT", lsb: 2, width: 1, desc: "消息发送完成" },
          { name: "RXMSGEND", lsb: 12, width: 1, desc: "消息接收完成" },
        ],
      },
    ],
  };
}

function gpioGroup(id: string, name: string, baseAddr: number): SvdPeripheralGroup {
  return {
    id,
    name,
    baseAddr,
    registers: [
      {
        name: "MODER",
        addr: baseAddr + 0x00,
        desc: "端口模式寄存器",
        fields: [{ name: "MODE0_15", lsb: 0, width: 32, desc: "每位2-bit: 00输入 01输出 10AF 11模拟" }],
      },
      {
        name: "IDR",
        addr: baseAddr + 0x10,
        desc: "输入数据寄存器",
        fields: [{ name: "ID", lsb: 0, width: 16, desc: "引脚实时输入电平" }],
      },
      {
        name: "ODR",
        addr: baseAddr + 0x14,
        desc: "输出数据寄存器",
        fields: [{ name: "OD", lsb: 0, width: 16, desc: "引脚输出锁存" }],
      },
    ],
  };
}

function dmamuxGroup(id: string, baseAddr: number): SvdPeripheralGroup {
  return {
    id,
    name: "DMAMUX1",
    baseAddr,
    registers: [
      {
        name: "C0CR",
        addr: baseAddr + 0x00,
        desc: "通道 0 请求映射",
        fields: [{ name: "DMAREQ_ID", lsb: 0, width: 8, desc: "外设 DMA 请求编号" }],
      },
      {
        name: "C1CR",
        addr: baseAddr + 0x04,
        desc: "通道 1 请求映射",
        fields: [{ name: "DMAREQ_ID", lsb: 0, width: 8, desc: "外设 DMA 请求编号" }],
      },
    ],
  };
}

function usartV2Group(id: string, name: string, baseAddr: number): SvdPeripheralGroup {
  return {
    id,
    name,
    baseAddr,
    registers: [
      {
        name: "CR1",
        addr: baseAddr + 0x00,
        desc: "控制寄存器 1",
        fields: [
          { name: "UE", lsb: 0, width: 1, desc: "USART 使能" },
          { name: "RE", lsb: 2, width: 1, desc: "接收使能" },
          { name: "TE", lsb: 3, width: 1, desc: "发送使能" },
          { name: "RXNEIE", lsb: 5, width: 1, desc: "接收中断使能" },
        ],
      },
      {
        name: "BRR",
        addr: baseAddr + 0x0c,
        desc: "波特率寄存器",
        fields: [{ name: "BRR", lsb: 0, width: 16, desc: "波特率分频值" }],
      },
      {
        name: "ISR",
        addr: baseAddr + 0x1c,
        desc: "中断与状态寄存器",
        fields: [
          { name: "RXNE", lsb: 5, width: 1, desc: "接收缓冲非空" },
          { name: "TC", lsb: 6, width: 1, desc: "发送完成" },
          { name: "TXE", lsb: 7, width: 1, desc: "发送缓冲空" },
        ],
      },
    ],
  };
}

function rccBasicGroup(id: string, baseAddr: number): SvdPeripheralGroup {
  return {
    id,
    name: "RCC",
    baseAddr,
    registers: [
      {
        name: "CR",
        addr: baseAddr + 0x00,
        desc: "时钟控制寄存器",
        fields: [
          { name: "HSION", lsb: 0, width: 1, desc: "HSI 使能" },
          { name: "HSIRDY", lsb: 1, width: 1, desc: "HSI 就绪" },
          { name: "HSEON", lsb: 16, width: 1, desc: "HSE 使能" },
          { name: "HSERDY", lsb: 17, width: 1, desc: "HSE 就绪" },
          { name: "PLLON", lsb: 24, width: 1, desc: "PLL 使能" },
          { name: "PLLRDY", lsb: 25, width: 1, desc: "PLL 就绪" },
        ],
      },
      {
        name: "CFGR",
        addr: baseAddr + 0x04,
        desc: "时钟配置寄存器",
        fields: [
          { name: "SW", lsb: 0, width: 2, desc: "系统时钟源" },
          { name: "SWS", lsb: 2, width: 2, desc: "当前时钟源状态" },
        ],
      },
    ],
  };
}

const SYSTICK_GROUP = STM32_SHARED_GROUPS[4];

export const STM32C0_GROUPS: readonly SvdPeripheralGroup[] = [
  rccBasicGroup("rcc_c0", 0x4002_1000),
  gpioGroup("gpioa_c0", "GPIOA (IOPORT)", 0x5000_0000),
  {
    id: "exti_c0",
    name: "EXTI",
    baseAddr: 0x4002_1800,
    registers: [
      {
        name: "RTSR1",
        addr: 0x4002_1800,
        desc: "上升沿触发选择",
        fields: [{ name: "RT", lsb: 0, width: 16, desc: "上升沿触发位图" }],
      },
      {
        name: "FTSR1",
        addr: 0x4002_1804,
        desc: "下降沿触发选择",
        fields: [{ name: "FT", lsb: 0, width: 16, desc: "下降沿触发位图" }],
      },
      {
        name: "IMR1",
        addr: 0x4002_1880,
        desc: "中断屏蔽寄存器",
        fields: [{ name: "IM", lsb: 0, width: 16, desc: "EXTI 中断使能掩码" }],
      },
    ],
  },
  dmamuxGroup("dmamux_c0", 0x4002_0800),
  usartV2Group("usart1_c0", "USART1", 0x4001_3800),
  { id: "tim16_c0", name: "TIM16", baseAddr: 0x4001_4400, registers: timExtRegs(0x4001_4400) },
  { id: "tim17_c0", name: "TIM17", baseAddr: 0x4001_4800, registers: timExtRegs(0x4001_4800) },
  SYSTICK_GROUP,
];

export const STM32G0_GROUPS: readonly SvdPeripheralGroup[] = [
  rccBasicGroup("rcc_g0", 0x4002_1000),
  gpioGroup("gpioa_g0", "GPIOA (IOPORT)", 0x5000_0000),
  dmamuxGroup("dmamux_g0", 0x4002_0800),
  usartV2Group("usart1_g0", "USART1", 0x4001_3800),
  ucpdGroup("ucpd1_g0", 0x4000_a000),
  { id: "tim15_g0", name: "TIM15", baseAddr: 0x4001_4000, registers: timExtRegs(0x4001_4000) },
  { id: "tim16_g0", name: "TIM16", baseAddr: 0x4001_4400, registers: timExtRegs(0x4001_4400) },
  { id: "tim17_g0", name: "TIM17", baseAddr: 0x4001_4800, registers: timExtRegs(0x4001_4800) },
  SYSTICK_GROUP,
];

export const STM32L4_GROUPS: readonly SvdPeripheralGroup[] = [
  rccBasicGroup("rcc_l4", 0x4002_1000),
  gpioGroup("gpioa_l4", "GPIOA (AHB2)", 0x4800_0000),
  dmamuxGroup("dmamux_l4", 0x4002_0800),
  usartV2Group("usart1_l4", "USART1", 0x4001_3800),
  usartV2Group("lpuart1_l4", "LPUART1", 0x4000_8000),
  { id: "tim15_l4", name: "TIM15", baseAddr: 0x4001_4000, registers: timExtRegs(0x4001_4000) },
  { id: "tim16_l4", name: "TIM16", baseAddr: 0x4001_4400, registers: timExtRegs(0x4001_4400) },
  { id: "tim17_l4", name: "TIM17", baseAddr: 0x4001_4800, registers: timExtRegs(0x4001_4800) },
  {
    id: "rng_l4",
    name: "RNG",
    baseAddr: 0x5006_0800,
    registers: [
      {
        name: "CR",
        addr: 0x5006_0800,
        desc: "随机数控制寄存器",
        fields: [{ name: "RNGEN", lsb: 2, width: 1, desc: "RNG 使能" }],
      },
      {
        name: "SR",
        addr: 0x5006_0804,
        desc: "随机数状态寄存器",
        fields: [{ name: "DRDY", lsb: 0, width: 1, desc: "数据就绪" }],
      },
      {
        name: "DR",
        addr: 0x5006_0808,
        desc: "32 位随机数数据",
        fields: [{ name: "RNDATA", lsb: 0, width: 32, desc: "随机数输出" }],
      },
    ],
  },
  SYSTICK_GROUP,
];

export const STM32H7_GROUPS: readonly SvdPeripheralGroup[] = [
  rccBasicGroup("rcc_h7", 0x5802_4400),
  gpioGroup("gpioa_h7", "GPIOA (AHB4)", 0x5802_0000),
  dmamuxGroup("dmamux_h7", 0x4002_0800),
  usartV2Group("usart1_h7", "USART1", 0x4001_1000),
  {
    id: "eth_h7",
    name: "ETH",
    baseAddr: 0x4002_8000,
    registers: [
      {
        name: "MACCR",
        addr: 0x4002_8000,
        desc: "MAC 配置寄存器",
        fields: [
          { name: "RE", lsb: 2, width: 1, desc: "接收使能" },
          { name: "TE", lsb: 3, width: 1, desc: "发送使能" },
        ],
      },
      {
        name: "DMASR",
        addr: 0x4002_9014,
        desc: "DMA 状态寄存器",
        fields: [
          { name: "TS", lsb: 0, width: 1, desc: "发送完成" },
          { name: "RS", lsb: 6, width: 1, desc: "接收完成" },
        ],
      },
    ],
  },
  {
    id: "dcmi_h7",
    name: "DCMI",
    baseAddr: 0x4802_0000,
    registers: [
      {
        name: "CR",
        addr: 0x4802_0000,
        desc: "DCMI 控制寄存器",
        fields: [
          { name: "CAPTURE", lsb: 0, width: 1, desc: "捕获使能" },
          { name: "CM", lsb: 1, width: 1, desc: "捕获模式 (1=快照)" },
          { name: "ENABLE", lsb: 14, width: 1, desc: "DCMI 外设使能" },
        ],
      },
      {
        name: "RIS",
        addr: 0x4802_0008,
        desc: "原始中断状态",
        fields: [{ name: "FRAME_RIS", lsb: 0, width: 1, desc: "帧捕获完成" }],
      },
    ],
  },
  {
    id: "sdmmc1_h7",
    name: "SDMMC1",
    baseAddr: 0x5200_7000,
    registers: [
      {
        name: "POWER",
        addr: 0x5200_7000,
        desc: "电源控制寄存器",
        fields: [{ name: "PWRCTRL", lsb: 0, width: 2, desc: "电源状态" }],
      },
      {
        name: "STA",
        addr: 0x5200_7034,
        desc: "状态寄存器",
        fields: [
          { name: "CMDREND", lsb: 6, width: 1, desc: "命令响应完成" },
          { name: "DATAEND", lsb: 8, width: 1, desc: "数据传输完成" },
        ],
      },
    ],
  },
  { id: "tim15_h7", name: "TIM15", baseAddr: 0x4001_4000, registers: timExtRegs(0x4001_4000) },
  { id: "tim16_h7", name: "TIM16", baseAddr: 0x4001_4400, registers: timExtRegs(0x4001_4400) },
  { id: "tim17_h7", name: "TIM17", baseAddr: 0x4001_4800, registers: timExtRegs(0x4001_4800) },
  SYSTICK_GROUP,
];

export const STM32WB_GROUPS: readonly SvdPeripheralGroup[] = [
  rccBasicGroup("rcc_wb", 0x5800_0000),
  gpioGroup("gpioa_wb", "GPIOA (AHB2)", 0x4800_0000),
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
    ],
  },
  dmamuxGroup("dmamux_wb", 0x4002_0800),
  usartV2Group("usart1_wb", "USART1", 0x4001_3800),
  usartV2Group("lpuart1_wb", "LPUART1", 0x4000_8000),
  { id: "tim16_wb", name: "TIM16", baseAddr: 0x4001_4400, registers: timExtRegs(0x4001_4400) },
  { id: "tim17_wb", name: "TIM17", baseAddr: 0x4001_4800, registers: timExtRegs(0x4001_4800) },
  SYSTICK_GROUP,
];
