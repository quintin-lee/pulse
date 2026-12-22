import { ARM_CAP } from "../mcu";
import type { SvdFieldDesc, SvdPeripheralGroup, SvdRegisterDesc } from "./types";

export interface RccBasicOpts {
  hsiMhz?: number;
  hasCss?: boolean;
  hasLse?: boolean;
}

export interface RccF4Opts {
  hsiMhz?: number;
  hasCcmBit?: boolean;
  hasCss?: boolean;
}

export interface DmaStreamOpts {
  withP2p?: boolean;
}

function lseBdcrFields(hasLse: boolean): SvdFieldDesc[] {
  const fields: SvdFieldDesc[] = [
    { name: "LSEON_RM", lsb: 0, width: 1, desc: "LSE 使能 (RM 位 0)" },
    { name: "LSERDY_RM", lsb: 1, width: 1, desc: "LSE 就绪 (RM 位 1)" },
  ];
  if (hasLse) {
    fields.push(
      { name: "LSERDY", lsb: 4, width: 1, desc: "LSE 就绪 (仿真虚拟位)" },
      { name: "LSEON", lsb: 8, width: 1, desc: "LSE 外部低速晶振使能" },
      { name: "LSEDRIVE", lsb: 10, width: 2, desc: "LSE 驱动能力" },
      { name: "LSECS", lsb: 12, width: 2, desc: "LSE 时钟源配置" },
      { name: "RTCEN", lsb: 15, width: 1, desc: "RTC 时钟使能" },
    );
  }
  return fields;
}

export function buildRccBasicGroup(
  id: string,
  baseAddr: number,
  opts: RccBasicOpts = {},
): SvdPeripheralGroup {
  const hsiMhz = opts.hsiMhz ?? 16;
  const hasCss = opts.hasCss ?? false;
  const hasLse = opts.hasLse ?? true;
  const crFields: SvdFieldDesc[] = [
    { name: "HSION", lsb: 0, width: 1, desc: `内部 ${hsiMhz}MHz 时钟使能` },
    { name: "HSIRDY", lsb: 1, width: 1, desc: "HSI 就绪" },
    { name: "HSEON", lsb: 16, width: 1, desc: "外部高速时钟使能" },
    { name: "HSERDY", lsb: 17, width: 1, desc: "HSE 就绪" },
  ];
  if (hasCss) {
    crFields.push(
      { name: "CSSD", lsb: 20, width: 1, desc: "CSS 检测事件标志 (仿真虚拟位)" },
      { name: "CSSM", lsb: 21, width: 2, desc: "CSS 监控模式 (仿真虚拟位)" },
    );
  }
  crFields.push(
    { name: "PLLON", lsb: 24, width: 1, desc: "主 PLL 使能" },
    { name: "PLLRDY", lsb: 25, width: 1, desc: "主 PLL 就绪" },
  );
  return {
    id,
    name: "RCC",
    baseAddr,
    registers: [
      { name: "CR", addr: baseAddr + 0x00, desc: "时钟控制寄存器", fields: crFields },
      {
        name: "CFGR",
        addr: baseAddr + 0x04,
        desc: "时钟配置寄存器",
        fields: [
          { name: "SW", lsb: 0, width: 2, desc: "系统时钟源选择" },
          { name: "SWS", lsb: 2, width: 2, desc: "当前系统时钟源状态" },
          { name: "HPRE", lsb: 4, width: 4, desc: "AHB 预分频" },
          { name: "PPRE", lsb: 8, width: 3, desc: "APB 预分频" },
          { name: "PLLMUL", lsb: 18, width: 4, desc: "PLL 倍频系数" },
        ],
      },
      {
        name: "AHBENR",
        addr: baseAddr + 0x14,
        desc: "AHB 外设时钟使能",
        fields: [
          { name: "DMA1EN", lsb: 0, width: 1, desc: "DMA1 时钟" },
          { name: "CRCEN", lsb: 6, width: 1, desc: "CRC 时钟" },
          { name: "IOPAEN", lsb: 17, width: 1, desc: "GPIOA 时钟" },
          { name: "IOPBEN", lsb: 18, width: 1, desc: "GPIOB 时钟" },
          { name: "IOPCEN", lsb: 19, width: 1, desc: "GPIOC 时钟" },
        ],
      },
      {
        name: "APB2ENR",
        addr: baseAddr + 0x18,
        desc: "APB2 外设时钟使能",
        fields: [
          { name: "SYSCFGEN", lsb: 0, width: 1, desc: "SYSCFG 时钟" },
          { name: "ADC1EN", lsb: 9, width: 1, desc: "ADC1 时钟" },
          { name: "TIM1EN", lsb: 11, width: 1, desc: "TIM1 时钟" },
          { name: "SPI1EN", lsb: 12, width: 1, desc: "SPI1 时钟" },
          { name: "USART1EN", lsb: 14, width: 1, desc: "USART1 时钟" },
        ],
      },
      {
        name: "APB1ENR",
        addr: baseAddr + 0x1c,
        desc: "APB1 外设时钟使能",
        fields: [
          { name: "TIM2EN", lsb: 0, width: 1, desc: "TIM2 时钟" },
          { name: "TIM3EN", lsb: 1, width: 1, desc: "TIM3 时钟" },
          { name: "WWDGEN", lsb: 11, width: 1, desc: "WWDG 时钟" },
          { name: "SPI2EN", lsb: 14, width: 1, desc: "SPI2 时钟" },
          { name: "USART2EN", lsb: 17, width: 1, desc: "USART2 时钟" },
          { name: "I2C1EN", lsb: 21, width: 1, desc: "I2C1 时钟" },
          { name: "PWREN", lsb: 28, width: 1, desc: "PWR 时钟" },
        ],
      },
      {
        name: "BDCR",
        addr: baseAddr + 0x20,
        desc: "备份域控制寄存器 (LSE)",
        fields: lseBdcrFields(hasLse),
      },
      {
        name: "CSR",
        addr: baseAddr + 0x24,
        desc: "控制/状态寄存器 (LSI)",
        fields: [
          { name: "LSION", lsb: 0, width: 1, desc: "LSI 使能" },
          { name: "LSIRDY", lsb: 1, width: 1, desc: "LSI 就绪" },
          { name: "RMVF", lsb: 24, width: 1, desc: "清除复位标志" },
        ],
      },
    ],
  };
}

/** 匹配后端 `Rcc::read32` F4/H7 布局 (`uses_f4_rcc_layout`) */
export function buildRccF4LayoutGroup(
  id: string,
  baseAddr: number,
  opts: RccF4Opts = {},
): SvdPeripheralGroup {
  const hsiMhz = opts.hsiMhz ?? 16;
  const hasCcmBit = opts.hasCcmBit ?? false;
  const hasCss = opts.hasCss ?? true;
  const crFields: SvdFieldDesc[] = [
    { name: "HSION", lsb: 0, width: 1, desc: `内部 ${hsiMhz}MHz 时钟使能` },
    { name: "HSIRDY", lsb: 1, width: 1, desc: "HSI 就绪" },
    { name: "HSEON", lsb: 16, width: 1, desc: "外部高速时钟使能" },
    { name: "HSERDY", lsb: 17, width: 1, desc: "HSE 就绪" },
  ];
  if (hasCss) {
    crFields.push(
      { name: "CSSD", lsb: 20, width: 1, desc: "CSS 检测事件标志 (仿真虚拟位)" },
      { name: "CSSM", lsb: 21, width: 2, desc: "CSS 监控模式 (仿真虚拟位)" },
    );
  }
  crFields.push(
    { name: "PLLON", lsb: 24, width: 1, desc: "主 PLL 使能" },
    { name: "PLLRDY", lsb: 25, width: 1, desc: "主 PLL 就绪" },
    { name: "PLLI2SON", lsb: 26, width: 1, desc: "PLLI2S 使能" },
    { name: "PLLI2SRDY", lsb: 27, width: 1, desc: "PLLI2S 就绪" },
  );
  const ahb1Fields: SvdFieldDesc[] = [
    { name: "GPIOA", lsb: 0, width: 1, desc: "GPIOA 时钟" },
    { name: "GPIOB", lsb: 1, width: 1, desc: "GPIOB 时钟" },
    { name: "GPIOC", lsb: 2, width: 1, desc: "GPIOC 时钟" },
    { name: "GPIOD", lsb: 3, width: 1, desc: "GPIOD 时钟" },
    { name: "GPIOE", lsb: 4, width: 1, desc: "GPIOE 时钟" },
    { name: "GPIOF", lsb: 5, width: 1, desc: "GPIOF 时钟" },
    { name: "GPIOG", lsb: 6, width: 1, desc: "GPIOG 时钟" },
    { name: "GPIOH", lsb: 7, width: 1, desc: "GPIOH 时钟" },
    { name: "GPIOI", lsb: 8, width: 1, desc: "GPIOI 时钟" },
  ];
  if (hasCcmBit) {
    ahb1Fields.push({ name: "CCMDATARAM", lsb: 20, width: 1, desc: "CCM RAM 时钟" });
  }
  return {
    id,
    name: "RCC",
    baseAddr,
    registers: [
      { name: "CR", addr: baseAddr + 0x00, desc: "时钟控制寄存器", fields: crFields },
      {
        name: "PLLCFGR",
        addr: baseAddr + 0x04,
        desc: "PLL 配置寄存器",
        fields: [
          { name: "PLLM", lsb: 0, width: 6, desc: "PLL 输入分频" },
          { name: "PLLN", lsb: 6, width: 9, desc: "PLL 主倍频" },
          { name: "PLLP", lsb: 16, width: 2, desc: "主系统时钟分频" },
          { name: "PLLSRC", lsb: 22, width: 1, desc: "PLL 时钟源 (0=HSI,1=HSE)" },
        ],
      },
      {
        name: "CFGR",
        addr: baseAddr + 0x08,
        desc: "时钟配置寄存器",
        fields: [
          { name: "SW", lsb: 0, width: 2, desc: "系统时钟源选择" },
          { name: "SWS", lsb: 2, width: 2, desc: "当前系统时钟源状态" },
          { name: "HPRE", lsb: 4, width: 4, desc: "AHB 分频" },
          { name: "PPRE1", lsb: 10, width: 3, desc: "APB1 预分频" },
          { name: "PPRE2", lsb: 13, width: 3, desc: "APB2 预分频" },
        ],
      },
      {
        name: "AHB1ENR",
        addr: baseAddr + 0x30,
        desc: "AHB1 外设时钟使能",
        fields: ahb1Fields,
      },
      {
        name: "APB1ENR",
        addr: baseAddr + 0x40,
        desc: "APB1 外设时钟使能",
        fields: [
          { name: "TIM2", lsb: 0, width: 1, desc: "TIM2 时钟" },
          { name: "TIM3", lsb: 1, width: 1, desc: "TIM3 时钟" },
          { name: "USART2", lsb: 17, width: 1, desc: "USART2 时钟" },
          { name: "I2C1", lsb: 21, width: 1, desc: "I2C1 时钟" },
          { name: "PWR", lsb: 28, width: 1, desc: "PWR 时钟" },
        ],
      },
      {
        name: "APB2ENR",
        addr: baseAddr + 0x44,
        desc: "APB2 外设时钟使能",
        fields: [
          { name: "TIM1", lsb: 0, width: 1, desc: "TIM1 时钟" },
          { name: "USART1", lsb: 4, width: 1, desc: "USART1 时钟" },
          { name: "ADC1", lsb: 8, width: 1, desc: "ADC1 时钟" },
          { name: "SPI1", lsb: 12, width: 1, desc: "SPI1 时钟" },
          { name: "SYSCFG", lsb: 14, width: 1, desc: "SYSCFG 时钟" },
        ],
      },
      {
        name: "BDCR",
        addr: baseAddr + 0x70,
        desc: "备份域控制寄存器 (LSE)",
        fields: lseBdcrFields(true),
      },
      {
        name: "CSR",
        addr: baseAddr + 0x74,
        desc: "控制/状态寄存器 (LSI)",
        fields: [
          { name: "LSION", lsb: 0, width: 1, desc: "LSI 使能" },
          { name: "LSIRDY", lsb: 1, width: 1, desc: "LSI 就绪" },
          { name: "RMVF", lsb: 24, width: 1, desc: "清除复位标志" },
        ],
      },
    ],
  };
}

export function buildGpioModerGroup(
  id: string,
  name: string,
  baseAddr: number,
): SvdPeripheralGroup {
  return {
    id,
    name,
    baseAddr,
    registers: [
      {
        name: "MODER",
        addr: baseAddr + 0x00,
        desc: "端口模式寄存器",
        fields: [
          { name: "MODE0_15", lsb: 0, width: 32, desc: "每位2-bit: 00输入 01输出 10AF 11模拟" },
        ],
      },
      {
        name: "OTYPER",
        addr: baseAddr + 0x04,
        desc: "输出类型寄存器",
        fields: [{ name: "OT", lsb: 0, width: 16, desc: "0=推挽 1=开漏" }],
      },
      {
        name: "OSPEEDR",
        addr: baseAddr + 0x08,
        desc: "输出速率寄存器",
        fields: [{ name: "OSPEED", lsb: 0, width: 32, desc: "每位2-bit 输出压摆率" }],
      },
      {
        name: "PUPDR",
        addr: baseAddr + 0x0c,
        desc: "上拉/下拉寄存器",
        fields: [{ name: "PUPD", lsb: 0, width: 32, desc: "每位2-bit: 00无 01上拉 10下拉" }],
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
      {
        name: "AFRL",
        addr: baseAddr + 0x20,
        desc: "复用功能低寄存器 (Pin 0..7)",
        fields: [{ name: "AFSEL0_7", lsb: 0, width: 32, desc: "每引脚4-bit AF 编号" }],
      },
      {
        name: "AFRH",
        addr: baseAddr + 0x24,
        desc: "复用功能高寄存器 (Pin 8..15)",
        fields: [{ name: "AFSEL8_15", lsb: 0, width: 32, desc: "每引脚4-bit AF 编号" }],
      },
    ],
  };
}

export function buildSyscfgGroup(id: string, baseAddr: number): SvdPeripheralGroup {
  return {
    id,
    name: "SYSCFG",
    baseAddr,
    registers: [
      {
        name: "EXTICR1",
        addr: baseAddr + 0x08,
        desc: "EXTI0..3 端口映射",
        fields: [{ name: "EXTI0_3", lsb: 0, width: 16, desc: "EXTI0..3 GPIO 端口选择" }],
      },
      {
        name: "EXTICR2",
        addr: baseAddr + 0x0c,
        desc: "EXTI4..7 端口映射",
        fields: [{ name: "EXTI4_7", lsb: 0, width: 16, desc: "EXTI4..7 GPIO 端口选择" }],
      },
      {
        name: "EXTICR3",
        addr: baseAddr + 0x10,
        desc: "EXTI8..11 端口映射",
        fields: [{ name: "EXTI8_11", lsb: 0, width: 16, desc: "EXTI8..11 GPIO 端口选择" }],
      },
      {
        name: "EXTICR4",
        addr: baseAddr + 0x14,
        desc: "EXTI12..15 端口映射",
        fields: [{ name: "EXTI12_15", lsb: 0, width: 16, desc: "EXTI12..15 GPIO 端口选择" }],
      },
    ],
  };
}

/** 匹配后端 `Exti::read32` 统一偏移布局 (全部 STM32 系列一致) */
export function buildExtiGroup(id: string, baseAddr: number): SvdPeripheralGroup {
  return {
    id,
    name: "EXTI",
    baseAddr,
    registers: [
      {
        name: "IMR",
        addr: baseAddr + 0x00,
        desc: "中断屏蔽寄存器",
        fields: [{ name: "MR[15:0]", lsb: 0, width: 16, desc: "EXTI0..15 中断使能掩码" }],
      },
      {
        name: "EMR",
        addr: baseAddr + 0x04,
        desc: "事件屏蔽寄存器",
        fields: [{ name: "MR[15:0]", lsb: 0, width: 16, desc: "EXTI0..15 事件使能掩码" }],
      },
      {
        name: "RTSR",
        addr: baseAddr + 0x08,
        desc: "上升沿触发选择",
        fields: [{ name: "TR[15:0]", lsb: 0, width: 16, desc: "上升沿触发位图" }],
      },
      {
        name: "FTSR",
        addr: baseAddr + 0x0c,
        desc: "下降沿触发选择",
        fields: [{ name: "TR[15:0]", lsb: 0, width: 16, desc: "下降沿触发位图" }],
      },
      {
        name: "PR",
        addr: baseAddr + 0x14,
        desc: "挂起寄存器 (W1C)",
        fields: [{ name: "PR[15:0]", lsb: 0, width: 16, desc: "待处理边沿中断标志" }],
      },
    ],
  };
}

export function buildDmaChannelGroup(
  id: string,
  name: string,
  baseAddr: number,
): SvdPeripheralGroup {
  return {
    id,
    name,
    baseAddr,
    registers: [
      {
        name: "ISR",
        addr: baseAddr + 0x00,
        desc: "DMA 中断状态寄存器",
        fields: [
          { name: "GIF1", lsb: 0, width: 1, desc: "通道 1 全局标志" },
          { name: "TCIF1", lsb: 1, width: 1, desc: "通道 1 传输完成" },
          { name: "GIF2", lsb: 4, width: 1, desc: "通道 2 全局标志" },
          { name: "TCIF2", lsb: 5, width: 1, desc: "通道 2 传输完成" },
        ],
      },
      {
        name: "CH1_CCR",
        addr: baseAddr + 0x08,
        desc: "通道 1 配置寄存器",
        fields: [
          { name: "EN", lsb: 0, width: 1, desc: "通道使能" },
          { name: "TCIE", lsb: 1, width: 1, desc: "传输完成中断使能" },
          { name: "DIR", lsb: 4, width: 1, desc: "传输方向 (1=M2P,0=P2M)" },
          { name: "PINC", lsb: 6, width: 1, desc: "外设地址增量" },
          { name: "MINC", lsb: 7, width: 1, desc: "存储器地址增量" },
          { name: "MEM2MEM", lsb: 14, width: 1, desc: "存储器到存储器" },
        ],
      },
      {
        name: "CH1_CNDTR",
        addr: baseAddr + 0x0c,
        desc: "通道 1 传输数量",
        fields: [{ name: "NDT", lsb: 0, width: 16, desc: "剩余数据项计数" }],
      },
      {
        name: "CH1_CPAR",
        addr: baseAddr + 0x10,
        desc: "通道 1 外设基址",
        fields: [{ name: "PA", lsb: 0, width: 32, desc: "外设地址" }],
      },
      {
        name: "CH1_CMAR",
        addr: baseAddr + 0x14,
        desc: "通道 1 存储器基址",
        fields: [{ name: "MA", lsb: 0, width: 32, desc: "存储器地址" }],
      },
    ],
  };
}

export function buildDmaStreamGroup(
  id: string,
  name: string,
  baseAddr: number,
  opts: DmaStreamOpts = {},
): SvdPeripheralGroup {
  const registers: SvdRegisterDesc[] = [
    {
      name: "LISR",
      addr: baseAddr + 0x00,
      desc: "低中断状态寄存器 (Stream0..3)",
      fields: [
        { name: "HTIF0", lsb: 4, width: 1, desc: "Stream0 半传输完成" },
        { name: "TCIF0", lsb: 5, width: 1, desc: "Stream0 传输完成" },
      ],
    },
    {
      name: "HISR",
      addr: baseAddr + 0x04,
      desc: "高中断状态寄存器 (Stream4..7)",
      fields: [
        { name: "HTIF4", lsb: 4, width: 1, desc: "Stream4 半传输完成" },
        { name: "TCIF4", lsb: 5, width: 1, desc: "Stream4 传输完成" },
      ],
    },
    {
      name: "S0CR",
      addr: baseAddr + 0x10,
      desc: "Stream0 控制寄存器",
      fields: [
        { name: "EN", lsb: 0, width: 1, desc: "流使能" },
        { name: "DIR", lsb: 6, width: 2, desc: "方向 (0:P2M 1:M2P 2:M2M)" },
        { name: "PINC", lsb: 9, width: 1, desc: "外设地址自增" },
        { name: "MINC", lsb: 10, width: 1, desc: "内存地址自增" },
        { name: "PSIZE", lsb: 11, width: 2, desc: "外设宽度 (0:8b 1:16b 2:32b)" },
        { name: "MSIZE", lsb: 13, width: 2, desc: "内存宽度 (0:8b 1:16b 2:32b)" },
      ],
    },
    {
      name: "S0NDTR",
      addr: baseAddr + 0x14,
      desc: "Stream0 剩余传输计数",
      fields: [{ name: "NDT", lsb: 0, width: 16, desc: "剩余数据项数" }],
    },
    {
      name: "S0PAR",
      addr: baseAddr + 0x18,
      desc: "Stream0 外设地址",
      fields: [{ name: "PA", lsb: 0, width: 32, desc: "外设基地址" }],
    },
    {
      name: "S0M0AR",
      addr: baseAddr + 0x1c,
      desc: "Stream0 内存地址 0",
      fields: [{ name: "M0A", lsb: 0, width: 32, desc: "内存基地址" }],
    },
    {
      name: "S0FCR",
      addr: baseAddr + 0x24,
      desc: "Stream0 FIFO 控制寄存器",
      fields: [
        { name: "FTH", lsb: 0, width: 2, desc: "FIFO 阈值" },
        { name: "DMDIS", lsb: 2, width: 1, desc: "关闭直接模式" },
        { name: "FS", lsb: 3, width: 3, desc: "FIFO 状态" },
      ],
    },
  ];
  if (opts.withP2p) {
    registers.push(
      {
        name: "P2PMD0",
        addr: baseAddr + 0xd0,
        desc: "P2P 流 0 链式描述符 (虚拟扩展)",
        requiredCaps: ARM_CAP.P2P,
        fields: [
          { name: "TARGET", lsb: 0, width: 4, desc: "目标流号 (0..7)" },
          { name: "EN", lsb: 4, width: 1, desc: "启用 P2P 链式触发" },
          { name: "NOTIFY_IRQ", lsb: 5, width: 1, desc: "允许目标流触发 HT/TC 中断" },
        ],
      },
      {
        name: "P2PMD1",
        addr: baseAddr + 0xd4,
        desc: "P2P 流 1 链式描述符 (虚拟扩展)",
        requiredCaps: ARM_CAP.P2P,
        fields: [
          { name: "TARGET", lsb: 0, width: 4, desc: "目标流号 (0..7)" },
          { name: "EN", lsb: 4, width: 1, desc: "启用 P2P 链式触发" },
          { name: "NOTIFY_IRQ", lsb: 5, width: 1, desc: "允许目标流触发 HT/TC 中断" },
        ],
      },
    );
  }
  return { id, name, baseAddr, registers };
}

export function buildDmamuxGroup(id: string, baseAddr: number): SvdPeripheralGroup {
  return {
    id,
    name: "DMAMUX1",
    baseAddr,
    registers: [0, 1, 2, 3].map((ch) => ({
      name: `C${ch}CR`,
      addr: baseAddr + ch * 4,
      desc: `通道 ${ch} 请求映射`,
      fields: [{ name: "DMAREQ_ID", lsb: 0, width: 8, desc: "外设 DMA 请求编号" }],
    })),
  };
}

export function buildUsartV2Group(
  id: string,
  name: string,
  baseAddr: number,
): SvdPeripheralGroup {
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
        name: "CR2",
        addr: baseAddr + 0x04,
        desc: "控制寄存器 2",
        fields: [{ name: "STOP", lsb: 12, width: 2, desc: "停止位配置" }],
      },
      {
        name: "CR3",
        addr: baseAddr + 0x08,
        desc: "控制寄存器 3",
        fields: [
          { name: "DMAR", lsb: 6, width: 1, desc: "DMA 接收使能" },
          { name: "DMAT", lsb: 7, width: 1, desc: "DMA 发送使能" },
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
      {
        name: "RDR",
        addr: baseAddr + 0x24,
        desc: "接收数据寄存器 (只读窥视)",
        fields: [{ name: "RDR", lsb: 0, width: 9, desc: "最近一次接收数据" }],
      },
    ],
  };
}

export function buildI2cV2Group(
  id: string,
  name: string,
  baseAddr: number,
): SvdPeripheralGroup {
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
          { name: "PE", lsb: 0, width: 1, desc: "外设使能" },
          { name: "TXIE", lsb: 1, width: 1, desc: "发送中断使能" },
          { name: "RXIE", lsb: 2, width: 1, desc: "接收中断使能" },
        ],
      },
      {
        name: "CR2",
        addr: baseAddr + 0x04,
        desc: "控制寄存器 2",
        fields: [
          { name: "SADD", lsb: 0, width: 10, desc: "从机地址" },
          { name: "RD_WRN", lsb: 10, width: 1, desc: "传输方向 (1=读)" },
          { name: "START", lsb: 13, width: 1, desc: "产生 START" },
          { name: "STOP", lsb: 14, width: 1, desc: "产生 STOP" },
          { name: "NBYTES", lsb: 16, width: 8, desc: "传输字节数" },
        ],
      },
      {
        name: "TIMINGR",
        addr: baseAddr + 0x10,
        desc: "时序寄存器",
        fields: [
          { name: "SCLL", lsb: 0, width: 8, desc: "SCL 低电平周期" },
          { name: "SCLH", lsb: 8, width: 8, desc: "SCL 高电平周期" },
          { name: "PRESC", lsb: 28, width: 4, desc: "时序预分频" },
        ],
      },
      {
        name: "ISR",
        addr: baseAddr + 0x18,
        desc: "中断与状态寄存器",
        fields: [
          { name: "TXE", lsb: 0, width: 1, desc: "发送数据空" },
          { name: "TXIS", lsb: 1, width: 1, desc: "发送中断状态" },
          { name: "RXNE", lsb: 2, width: 1, desc: "接收数据非空" },
          { name: "TC", lsb: 6, width: 1, desc: "传输完成" },
        ],
      },
      {
        name: "RXDR",
        addr: baseAddr + 0x24,
        desc: "接收数据寄存器 (只读窥视)",
        fields: [{ name: "RXDATA", lsb: 0, width: 8, desc: "接收字节" }],
      },
    ],
  };
}

export function buildI2cV1Group(
  id: string,
  name: string,
  baseAddr: number,
  requiredCaps?: number,
): SvdPeripheralGroup {
  return {
    id,
    name,
    baseAddr,
    ...(requiredCaps !== undefined ? { requiredCaps } : {}),
    registers: [
      {
        name: "CR1",
        addr: baseAddr + 0x00,
        desc: "控制寄存器 1",
        fields: [
          { name: "PE", lsb: 0, width: 1, desc: "外设使能" },
          { name: "START", lsb: 8, width: 1, desc: "起始位生成" },
          { name: "STOP", lsb: 9, width: 1, desc: "停止位生成" },
        ],
      },
      {
        name: "CR2",
        addr: baseAddr + 0x04,
        desc: "控制寄存器 2",
        fields: [
          { name: "FREQ", lsb: 0, width: 6, desc: "外设时钟频率" },
          { name: "ITEVTEN", lsb: 9, width: 1, desc: "事件中断使能" },
        ],
      },
      {
        name: "SR1",
        addr: baseAddr + 0x14,
        desc: "状态寄存器 1",
        fields: [
          { name: "SB", lsb: 0, width: 1, desc: "起始条件已发送" },
          { name: "ADDR", lsb: 1, width: 1, desc: "地址已发送" },
          { name: "TXE", lsb: 7, width: 1, desc: "数据寄存器空" },
        ],
      },
      {
        name: "SR2",
        addr: baseAddr + 0x18,
        desc: "状态寄存器 2",
        fields: [
          { name: "MSL", lsb: 0, width: 1, desc: "主从模式" },
          { name: "BUSY", lsb: 1, width: 1, desc: "总线忙" },
        ],
      },
      {
        name: "CCR",
        addr: baseAddr + 0x1c,
        desc: "时钟控制寄存器",
        fields: [{ name: "CCR", lsb: 0, width: 12, desc: "分频系数" }],
      },
    ],
  };
}

export function buildSpiGroup(
  id: string,
  name: string,
  baseAddr: number,
  requiredCaps?: number,
): SvdPeripheralGroup {
  return {
    id,
    name,
    baseAddr,
    ...(requiredCaps !== undefined ? { requiredCaps } : {}),
    registers: [
      {
        name: "CR1",
        addr: baseAddr + 0x00,
        desc: "控制寄存器 1",
        fields: [
          { name: "CPHA", lsb: 0, width: 1, desc: "时钟相位" },
          { name: "CPOL", lsb: 1, width: 1, desc: "时钟极性" },
          { name: "MSTR", lsb: 2, width: 1, desc: "主机模式" },
          { name: "BR", lsb: 3, width: 3, desc: "波特率分频" },
          { name: "SPE", lsb: 6, width: 1, desc: "SPI 外设使能" },
          { name: "DFF", lsb: 11, width: 1, desc: "数据帧长度 (0=8b,1=16b)" },
        ],
      },
      {
        name: "CR2",
        addr: baseAddr + 0x04,
        desc: "控制寄存器 2",
        fields: [
          { name: "RXNEIE", lsb: 6, width: 1, desc: "接收缓冲非空中断使能" },
          { name: "TXEIE", lsb: 7, width: 1, desc: "发送缓冲空中断使能" },
        ],
      },
      {
        name: "SR",
        addr: baseAddr + 0x08,
        desc: "状态寄存器",
        fields: [
          { name: "RXNE", lsb: 0, width: 1, desc: "接收缓冲非空" },
          { name: "TXE", lsb: 1, width: 1, desc: "发送缓冲空" },
          { name: "BSY", lsb: 7, width: 1, desc: "总线忙" },
        ],
      },
      {
        name: "DR",
        addr: baseAddr + 0x0c,
        desc: "数据寄存器 (只读窥视)",
        fields: [{ name: "DR", lsb: 0, width: 16, desc: "最近一次接收数据" }],
      },
    ],
  };
}

/** 匹配后端 `Adc1::peek32` v2 分支 */
export function buildAdcV2Group(
  id: string,
  name: string,
  baseAddr: number,
): SvdPeripheralGroup {
  return {
    id,
    name,
    baseAddr,
    registers: [
      {
        name: "ISR",
        addr: baseAddr + 0x00,
        desc: "中断与状态寄存器",
        fields: [
          { name: "ADRDY", lsb: 0, width: 1, desc: "ADC 就绪" },
          { name: "EOC", lsb: 2, width: 1, desc: "转换结束" },
        ],
      },
      {
        name: "IER",
        addr: baseAddr + 0x04,
        desc: "中断使能寄存器",
        fields: [{ name: "EOCIE", lsb: 2, width: 1, desc: "EOC 中断使能" }],
      },
      {
        name: "CR",
        addr: baseAddr + 0x08,
        desc: "控制寄存器",
        fields: [
          { name: "ADEN", lsb: 0, width: 1, desc: "ADC 使能" },
          { name: "ADSTART", lsb: 2, width: 1, desc: "启动转换" },
          { name: "ADCAL", lsb: 31, width: 1, desc: "校准控制" },
        ],
      },
      {
        name: "CFGR1",
        addr: baseAddr + 0x0c,
        desc: "配置寄存器 1",
        fields: [{ name: "DMAEN", lsb: 0, width: 1, desc: "DMA 请求使能" }],
      },
      {
        name: "SMPR",
        addr: baseAddr + 0x14,
        desc: "采样时间寄存器",
        fields: [{ name: "SMP", lsb: 0, width: 3, desc: "采样周期选择" }],
      },
      {
        name: "CHSELR",
        addr: baseAddr + 0x28,
        desc: "通道选择位图",
        fields: [{ name: "CHSEL", lsb: 0, width: 16, desc: "使能的采样通道位图" }],
      },
      {
        name: "DR",
        addr: baseAddr + 0x40,
        desc: "规则数据寄存器 (12-bit)",
        fields: [{ name: "DATA", lsb: 0, width: 16, desc: "12 位 ADC 采样结果" }],
      },
    ],
  };
}

export function buildDacGroup(id: string, baseAddr: number): SvdPeripheralGroup {
  return {
    id,
    name: "DAC",
    baseAddr,
    registers: [
      {
        name: "CR",
        addr: baseAddr + 0x00,
        desc: "DAC 控制寄存器",
        fields: [
          { name: "EN1", lsb: 0, width: 1, desc: "通道 1 使能" },
          { name: "TEN1", lsb: 2, width: 1, desc: "通道 1 触发使能" },
          { name: "EN2", lsb: 16, width: 1, desc: "通道 2 使能" },
          { name: "TEN2", lsb: 18, width: 1, desc: "通道 2 触发使能" },
        ],
      },
      {
        name: "DHR12R1",
        addr: baseAddr + 0x08,
        desc: "通道 1 12 位右对齐数据",
        fields: [{ name: "DACC1DHR", lsb: 0, width: 12, desc: "目标输出值" }],
      },
      {
        name: "DHR12R2",
        addr: baseAddr + 0x14,
        desc: "通道 2 12 位右对齐数据",
        fields: [{ name: "DACC2DHR", lsb: 0, width: 12, desc: "目标输出值" }],
      },
      {
        name: "DOR1",
        addr: baseAddr + 0x2c,
        desc: "通道 1 数据输出寄存器",
        fields: [{ name: "DACC1DOR", lsb: 0, width: 12, desc: "当前 12 位输出值" }],
      },
      {
        name: "DOR2",
        addr: baseAddr + 0x30,
        desc: "通道 2 数据输出寄存器",
        fields: [{ name: "DACC2DOR", lsb: 0, width: 12, desc: "当前 12 位输出值" }],
      },
    ],
  };
}

export function buildTimAdvGroup(
  id: string,
  name: string,
  baseAddr: number,
  requiredCaps?: number,
): SvdPeripheralGroup {
  return {
    id,
    name,
    baseAddr,
    ...(requiredCaps !== undefined ? { requiredCaps } : {}),
    registers: [
      {
        name: "CR1",
        addr: baseAddr + 0x00,
        desc: "控制寄存器 1",
        fields: [
          { name: "CEN", lsb: 0, width: 1, desc: "计数器使能" },
          { name: "OPM", lsb: 3, width: 1, desc: "单脉冲模式" },
          { name: "DIR", lsb: 4, width: 1, desc: "计数方向" },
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
        name: "CNT",
        addr: baseAddr + 0x24,
        desc: "计数器",
        fields: [{ name: "CNT", lsb: 0, width: 16, desc: "当前计数值" }],
      },
      {
        name: "PSC",
        addr: baseAddr + 0x28,
        desc: "预分频器",
        fields: [{ name: "PSC", lsb: 0, width: 16, desc: "分频系数 (PSC+1)" }],
      },
      {
        name: "ARR",
        addr: baseAddr + 0x2c,
        desc: "自动重载值",
        fields: [{ name: "ARR", lsb: 0, width: 16, desc: "重装载周期" }],
      },
      {
        name: "RCR",
        addr: baseAddr + 0x30,
        desc: "重复计数寄存器",
        fields: [{ name: "REP", lsb: 0, width: 8, desc: "重复计数值" }],
      },
      {
        name: "CCR1",
        addr: baseAddr + 0x34,
        desc: "捕获/比较通道 1",
        fields: [{ name: "CCR1", lsb: 0, width: 16, desc: "PWM 占空比比较值" }],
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
    ],
  };
}

export function buildTimGpGroup(
  id: string,
  name: string,
  baseAddr: number,
  is32Bit = false,
): SvdPeripheralGroup {
  const width = is32Bit ? 32 : 16;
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
          { name: "CEN", lsb: 0, width: 1, desc: "计数器使能" },
          { name: "OPM", lsb: 3, width: 1, desc: "单脉冲模式" },
          { name: "ARPE", lsb: 7, width: 1, desc: "ARR 自动重装预装载" },
        ],
      },
      {
        name: "DIER",
        addr: baseAddr + 0x0c,
        desc: "DMA/中断使能",
        fields: [
          { name: "UIE", lsb: 0, width: 1, desc: "更新中断使能" },
          { name: "CC1IE", lsb: 1, width: 1, desc: "CC1 中断使能" },
        ],
      },
      {
        name: "SR",
        addr: baseAddr + 0x10,
        desc: "状态寄存器",
        fields: [
          { name: "UIF", lsb: 0, width: 1, desc: "更新中断标志" },
          { name: "CC1IF", lsb: 1, width: 1, desc: "CC1 标志" },
        ],
      },
      {
        name: "CNT",
        addr: baseAddr + 0x24,
        desc: `${width} 位计数器`,
        fields: [{ name: "CNT", lsb: 0, width, desc: "当前计数值" }],
      },
      {
        name: "PSC",
        addr: baseAddr + 0x28,
        desc: "预分频器",
        fields: [{ name: "PSC", lsb: 0, width: 16, desc: "分频系数 (PSC+1)" }],
      },
      {
        name: "ARR",
        addr: baseAddr + 0x2c,
        desc: `${width} 位自动重装值`,
        fields: [{ name: "ARR", lsb: 0, width, desc: "周期上限" }],
      },
      {
        name: "CCR1",
        addr: baseAddr + 0x34,
        desc: "捕获/比较通道 1",
        fields: [{ name: "CCR1", lsb: 0, width, desc: "PWM 占空比比较值" }],
      },
    ],
  };
}

export function buildRtcBcdGroup(id: string, baseAddr: number): SvdPeripheralGroup {
  return {
    id,
    name: "RTC",
    baseAddr,
    registers: [
      {
        name: "TR",
        addr: baseAddr + 0x00,
        desc: "时间寄存器 (BCD)",
        fields: [{ name: "TIME", lsb: 0, width: 22, desc: "HHMMSS BCD 时间" }],
      },
      {
        name: "DR",
        addr: baseAddr + 0x04,
        desc: "日期寄存器 (BCD)",
        fields: [{ name: "DATE", lsb: 0, width: 24, desc: "YYMMDD BCD 日期" }],
      },
      {
        name: "CR",
        addr: baseAddr + 0x08,
        desc: "控制寄存器",
        fields: [
          { name: "ALRAE", lsb: 8, width: 1, desc: "闹钟 A 使能" },
          { name: "WUTE", lsb: 10, width: 1, desc: "唤醒定时器使能" },
          { name: "ALRAIE", lsb: 12, width: 1, desc: "闹钟 A 中断使能" },
          { name: "WUTIE", lsb: 14, width: 1, desc: "唤醒定时器中断使能" },
        ],
      },
      {
        name: "ISR",
        addr: baseAddr + 0x0c,
        desc: "初始化与状态寄存器",
        fields: [
          { name: "RSF", lsb: 5, width: 1, desc: "同步标志" },
          { name: "ALRAF", lsb: 8, width: 1, desc: "闹钟 A 标志" },
          { name: "ALRBF", lsb: 9, width: 1, desc: "闹钟 B 标志" },
          { name: "WUTF", lsb: 10, width: 1, desc: "唤醒定时器标志" },
        ],
      },
      {
        name: "WUTR",
        addr: baseAddr + 0x14,
        desc: "唤醒定时器重装载寄存器",
        fields: [{ name: "WUT", lsb: 0, width: 16, desc: "唤醒重载值" }],
      },
      {
        name: "SSR",
        addr: baseAddr + 0x28,
        desc: "亚秒寄存器",
        fields: [{ name: "SS", lsb: 0, width: 16, desc: "亚秒计数值" }],
      },
    ],
  };
}

export function buildPwrGroup(id: string, baseAddr: number): SvdPeripheralGroup {
  return {
    id,
    name: "PWR",
    baseAddr,
    registers: [
      {
        name: "CR",
        addr: baseAddr + 0x00,
        desc: "电源控制寄存器",
        fields: [
          { name: "LPDS", lsb: 0, width: 1, desc: "低功耗深睡眠" },
          { name: "PDDS", lsb: 1, width: 1, desc: "掉电深睡眠" },
          { name: "PVDE", lsb: 4, width: 1, desc: "可编程电压检测使能" },
          { name: "DBP", lsb: 8, width: 1, desc: "解除备份域写保护" },
        ],
      },
      {
        name: "CSR",
        addr: baseAddr + 0x04,
        desc: "电源控制/状态寄存器",
        fields: [
          { name: "WUF", lsb: 0, width: 1, desc: "唤醒标志" },
          { name: "SBF", lsb: 1, width: 1, desc: "待机标志" },
          { name: "EWUP", lsb: 8, width: 1, desc: "WKUP 引脚使能" },
        ],
      },
    ],
  };
}

export function buildCrcGroup(
  id: string,
  baseAddr: number,
  isV2 = true,
): SvdPeripheralGroup {
  const crFields: SvdFieldDesc[] = [{ name: "RESET", lsb: 0, width: 1, desc: "复位 CRC 计算器" }];
  if (isV2) {
    crFields.push(
      { name: "REV_IN", lsb: 5, width: 2, desc: "输入位反转" },
      { name: "REV_OUT", lsb: 7, width: 1, desc: "输出位反转" },
    );
  }
  return {
    id,
    name: "CRC",
    baseAddr,
    registers: [
      {
        name: "DR",
        addr: baseAddr + 0x00,
        desc: "CRC-32 数据寄存器",
        fields: [{ name: "DR", lsb: 0, width: 32, desc: "当前 CRC-32 计算结果" }],
      },
      {
        name: "IDR",
        addr: baseAddr + 0x04,
        desc: "独立数据寄存器",
        fields: [{ name: "IDR", lsb: 0, width: 8, desc: "通用 8 位暂存值" }],
      },
      { name: "CR", addr: baseAddr + 0x08, desc: "控制寄存器", fields: crFields },
    ],
  };
}

export function buildIwdgGroup(id: string, baseAddr: number): SvdPeripheralGroup {
  return {
    id,
    name: "IWDG",
    baseAddr,
    registers: [
      {
        name: "PR",
        addr: baseAddr + 0x04,
        desc: "预分频器 (LSI / 4..256)",
        fields: [{ name: "PR", lsb: 0, width: 3, desc: "分频因子指数" }],
      },
      {
        name: "RLR",
        addr: baseAddr + 0x08,
        desc: "重装载寄存器",
        fields: [{ name: "RL", lsb: 0, width: 12, desc: "12 位看门狗重装载值" }],
      },
      {
        name: "SR",
        addr: baseAddr + 0x0c,
        desc: "状态寄存器",
        fields: [
          { name: "PVU", lsb: 0, width: 1, desc: "预分频更新忙" },
          { name: "RVU", lsb: 1, width: 1, desc: "重装载更新忙" },
        ],
      },
    ],
  };
}

/** 匹配后端 `FlashCtrl` 非 F4 布局 (C0/G0/L4/H7/WB 共用) */
export function buildFlashBasicGroup(id: string, baseAddr: number): SvdPeripheralGroup {
  return {
    id,
    name: "FLASH",
    baseAddr,
    registers: [
      {
        name: "ACR",
        addr: baseAddr + 0x00,
        desc: "Flash 访问控制寄存器",
        fields: [
          { name: "LATENCY", lsb: 0, width: 3, desc: "读等待周期" },
          { name: "PRFTBE", lsb: 4, width: 1, desc: "预取缓冲使能" },
        ],
      },
      {
        name: "SR",
        addr: baseAddr + 0x0c,
        desc: "Flash 状态寄存器",
        fields: [
          { name: "BSY", lsb: 0, width: 1, desc: "操作忙" },
          { name: "PGERR", lsb: 2, width: 1, desc: "编程错误" },
          { name: "EOP", lsb: 5, width: 1, desc: "操作完成" },
        ],
      },
      {
        name: "CR",
        addr: baseAddr + 0x10,
        desc: "Flash 控制寄存器",
        fields: [
          { name: "PG", lsb: 0, width: 1, desc: "编程使能" },
          { name: "PER", lsb: 1, width: 1, desc: "页擦除" },
          { name: "MER", lsb: 2, width: 1, desc: "全片擦除" },
          { name: "STRT", lsb: 6, width: 1, desc: "启动擦除" },
          { name: "LOCK", lsb: 7, width: 1, desc: "写锁" },
          { name: "EOPIE", lsb: 12, width: 1, desc: "完成中断使能" },
        ],
      },
      {
        name: "AR",
        addr: baseAddr + 0x14,
        desc: "Flash 地址寄存器",
        fields: [{ name: "FAR", lsb: 0, width: 32, desc: "目标擦除页地址" }],
      },
    ],
  };
}

export function buildDbgMcuGroup(id: string, baseAddr: number): SvdPeripheralGroup {
  return {
    id,
    name: "DBGMCU",
    baseAddr,
    registers: [
      {
        name: "IDCODE",
        addr: baseAddr + 0x00,
        desc: "MCU 器件标识码",
        fields: [
          { name: "DEV_ID", lsb: 0, width: 12, desc: "器件型号 ID" },
          { name: "REV_ID", lsb: 16, width: 16, desc: "版本修订 ID" },
        ],
      },
      {
        name: "CR",
        addr: baseAddr + 0x04,
        desc: "调试低功耗配置寄存器",
        fields: [{ name: "DBG_STOP", lsb: 1, width: 1, desc: "Stop 模式保持调试" }],
      },
      {
        name: "APB1_FZ",
        addr: baseAddr + 0x08,
        desc: "APB1 外设调试冻结",
        fields: [{ name: "FZ", lsb: 0, width: 32, desc: "冻结位图" }],
      },
      {
        name: "APB2_FZ",
        addr: baseAddr + 0x0c,
        desc: "APB2 外设调试冻结",
        fields: [{ name: "FZ", lsb: 0, width: 32, desc: "冻结位图" }],
      },
    ],
  };
}

export function buildRngGroup(
  id: string,
  baseAddr: number,
  requiredCaps?: number,
): SvdPeripheralGroup {
  return {
    id,
    name: "RNG",
    baseAddr,
    ...(requiredCaps !== undefined ? { requiredCaps } : {}),
    registers: [
      {
        name: "CR",
        addr: baseAddr + 0x00,
        desc: "RNG 控制寄存器",
        fields: [
          { name: "RNGEN", lsb: 2, width: 1, desc: "随机数发生器使能" },
          { name: "IE", lsb: 3, width: 1, desc: "中断使能" },
        ],
      },
      {
        name: "SR",
        addr: baseAddr + 0x04,
        desc: "RNG 状态寄存器",
        fields: [{ name: "DRDY", lsb: 0, width: 1, desc: "数据就绪" }],
      },
      {
        name: "DR",
        addr: baseAddr + 0x08,
        desc: "RNG 数据寄存器 (只读窥视)",
        fields: [{ name: "RNDATA", lsb: 0, width: 32, desc: "32 位随机数" }],
      },
    ],
  };
}

export function buildCanGroup(
  id: string,
  name: string,
  baseAddr: number,
  requiredCaps?: number,
): SvdPeripheralGroup {
  return {
    id,
    name,
    baseAddr,
    ...(requiredCaps !== undefined ? { requiredCaps } : {}),
    registers: [
      {
        name: "MCR",
        addr: baseAddr + 0x00,
        desc: "主控制寄存器",
        fields: [
          { name: "INRQ", lsb: 0, width: 1, desc: "初始化请求" },
          { name: "SLEEP", lsb: 1, width: 1, desc: "睡眠模式请求" },
        ],
      },
      {
        name: "MSR",
        addr: baseAddr + 0x04,
        desc: "主状态寄存器",
        fields: [
          { name: "INAK", lsb: 0, width: 1, desc: "初始化确认" },
          { name: "SLAK", lsb: 1, width: 1, desc: "睡眠确认" },
        ],
      },
      {
        name: "TSR",
        addr: baseAddr + 0x08,
        desc: "发送状态寄存器",
        fields: [
          { name: "RQCP0", lsb: 0, width: 1, desc: "邮箱 0 请求完成" },
          { name: "TME0", lsb: 26, width: 1, desc: "邮箱 0 空" },
        ],
      },
      {
        name: "RF0R",
        addr: baseAddr + 0x0c,
        desc: "接收 FIFO 0 寄存器",
        fields: [{ name: "FMP0", lsb: 0, width: 2, desc: "挂起报文数" }],
      },
      {
        name: "IER",
        addr: baseAddr + 0x14,
        desc: "中断使能寄存器",
        fields: [
          { name: "TMEIE", lsb: 0, width: 1, desc: "发送邮箱空中断" },
          { name: "FMPIE0", lsb: 1, width: 1, desc: "FIFO0 挂起中断" },
          { name: "ERRIE", lsb: 15, width: 1, desc: "错误中断使能" },
        ],
      },
      {
        name: "ESR",
        addr: baseAddr + 0x18,
        desc: "错误状态寄存器",
        fields: [
          { name: "EWGF", lsb: 0, width: 1, desc: "错误警告标志" },
          { name: "EPVF", lsb: 1, width: 1, desc: "错误被动标志" },
          { name: "BOFF", lsb: 2, width: 1, desc: "总线关闭标志" },
          { name: "LEC", lsb: 4, width: 3, desc: "最近错误码" },
          { name: "TEC", lsb: 16, width: 8, desc: "发送错误计数" },
          { name: "REC", lsb: 24, width: 8, desc: "接收错误计数" },
        ],
      },
      {
        name: "BTR",
        addr: baseAddr + 0x1c,
        desc: "位时序寄存器",
        fields: [
          { name: "LBKM", lsb: 30, width: 1, desc: "回环模式" },
          { name: "SILM", lsb: 31, width: 1, desc: "静默模式" },
        ],
      },
      {
        name: "FMR",
        addr: baseAddr + 0x200,
        desc: "滤波器主控寄存器",
        fields: [
          { name: "FINIT", lsb: 0, width: 1, desc: "滤波器初始化模式" },
          { name: "CAN2SB", lsb: 8, width: 6, desc: "CAN2 起始滤波器库编号" },
        ],
      },
    ],
  };
}

export function buildUsbOtgGroup(
  id: string,
  name: string,
  baseAddr: number,
  requiredCaps?: number,
): SvdPeripheralGroup {
  return {
    id,
    name,
    baseAddr,
    ...(requiredCaps !== undefined ? { requiredCaps } : {}),
    registers: [
      {
        name: "GAHBCFG",
        addr: baseAddr + 0x08,
        desc: "AHB 配置寄存器",
        fields: [{ name: "GINT", lsb: 0, width: 1, desc: "全局中断使能" }],
      },
      {
        name: "GINTSTS",
        addr: baseAddr + 0x14,
        desc: "全局中断状态",
        fields: [
          { name: "RXFLVL", lsb: 4, width: 1, desc: "RX FIFO 非空" },
          { name: "IEPINT", lsb: 18, width: 1, desc: "IN 端点中断" },
          { name: "OEPINT", lsb: 19, width: 1, desc: "OUT 端点中断" },
        ],
      },
      {
        name: "GINTMSK",
        addr: baseAddr + 0x18,
        desc: "全局中断屏蔽寄存器",
        fields: [
          { name: "RXFLVLM", lsb: 4, width: 1, desc: "RX FIFO 非空屏蔽" },
          { name: "IEPINT", lsb: 18, width: 1, desc: "IN 端点中断屏蔽" },
          { name: "OEPINT", lsb: 19, width: 1, desc: "OUT 端点中断屏蔽" },
        ],
      },
      {
        name: "CID",
        addr: baseAddr + 0x3c,
        desc: "内核 ID 寄存器",
        fields: [{ name: "PRODUCT_ID", lsb: 0, width: 32, desc: "OTG 内核版本 ID" }],
      },
      {
        name: "HAINT",
        addr: baseAddr + 0x414,
        desc: "主机全部通道中断寄存器",
        fields: [{ name: "HAINT", lsb: 0, width: 8, desc: "通道 0..7 中断位图" }],
      },
      {
        name: "HPRT",
        addr: baseAddr + 0x440,
        desc: "主机端口控制与状态寄存器",
        fields: [
          { name: "PCSTS", lsb: 0, width: 1, desc: "设备连接状态" },
          { name: "PCDET", lsb: 1, width: 1, desc: "连接检测标志" },
          { name: "PENA", lsb: 2, width: 1, desc: "端口使能" },
          { name: "PRST", lsb: 8, width: 1, desc: "端口复位" },
          { name: "PSPD", lsb: 17, width: 2, desc: "端口速率" },
        ],
      },
    ],
  };
}

export function buildUsbFsGroup(
  id: string,
  name: string,
  baseAddr: number,
): SvdPeripheralGroup {
  return {
    id,
    name,
    baseAddr,
    registers: [
      {
        name: "CNTR",
        addr: baseAddr + 0x40,
        desc: "USB 控制寄存器",
        fields: [
          { name: "FRES", lsb: 0, width: 1, desc: "强制 USB 复位" },
          { name: "PDWN", lsb: 1, width: 1, desc: "掉电模式" },
          { name: "RESETM", lsb: 10, width: 1, desc: "复位中断屏蔽" },
          { name: "CTRM", lsb: 15, width: 1, desc: "传输完成中断屏蔽" },
        ],
      },
      {
        name: "ISTR",
        addr: baseAddr + 0x44,
        desc: "USB 中断状态寄存器",
        fields: [
          { name: "EP_ID", lsb: 0, width: 4, desc: "端点编号" },
          { name: "DIR", lsb: 4, width: 1, desc: "传输方向" },
          { name: "RESET", lsb: 10, width: 1, desc: "USB 复位请求" },
          { name: "CTR", lsb: 15, width: 1, desc: "正确传输标志" },
        ],
      },
      {
        name: "FNR",
        addr: baseAddr + 0x48,
        desc: "帧号寄存器",
        fields: [{ name: "FN", lsb: 0, width: 11, desc: "帧计数" }],
      },
      {
        name: "DADDR",
        addr: baseAddr + 0x4c,
        desc: "设备地址寄存器",
        fields: [
          { name: "ADD", lsb: 0, width: 7, desc: "USB 设备地址" },
          { name: "EF", lsb: 7, width: 1, desc: "使能功能" },
        ],
      },
      {
        name: "BTABLE",
        addr: baseAddr + 0x50,
        desc: "缓冲描述符表地址",
        fields: [{ name: "BTABLE", lsb: 3, width: 13, desc: "PMA 偏移基址" }],
      },
    ],
  };
}

/** 匹配后端 `periph/usbpd.rs` 精确寄存器偏移 (F4 虚拟 USB-PD / G0 UCPD1 共用) */
export function buildUsbPdGroup(
  id: string,
  name: string,
  baseAddr: number,
  requiredCaps?: number,
): SvdPeripheralGroup {
  return {
    id,
    name,
    baseAddr,
    ...(requiredCaps !== undefined ? { requiredCaps } : {}),
    registers: [
      {
        name: "CREG",
        addr: baseAddr + 0x00,
        desc: "控制/状态寄存器 (CRST/CSTAT/SOP)",
        fields: [{ name: "CREG", lsb: 0, width: 32, desc: "控制器配置位" }],
      },
      {
        name: "CAPR",
        addr: baseAddr + 0x04,
        desc: "能力寄存器",
        fields: [{ name: "PD3_0", lsb: 0, width: 1, desc: "支持 USB-PD 3.0" }],
      },
      {
        name: "STS",
        addr: baseAddr + 0x08,
        desc: "状态/中断标志寄存器",
        fields: [
          { name: "VBUS_CHG", lsb: 0, width: 1, desc: "VBUS 变化" },
          { name: "PD_READY", lsb: 1, width: 1, desc: "PD 状态就绪" },
          { name: "RX_NE", lsb: 2, width: 1, desc: "RX FIFO 非空" },
          { name: "TX_DONE", lsb: 3, width: 1, desc: "TX 发送完成" },
          { name: "HRST_RX", lsb: 4, width: 1, desc: "收到 Hard Reset" },
        ],
      },
      {
        name: "PWRSTAT",
        addr: baseAddr + 0x10,
        desc: "电源状态寄存器",
        fields: [{ name: "VBUS", lsb: 0, width: 1, desc: "VBUS 有效" }],
      },
      {
        name: "PDCNTL",
        addr: baseAddr + 0x14,
        desc: "PD 控制寄存器",
        fields: [
          { name: "PD_START", lsb: 0, width: 1, desc: "启动 PD 状态机" },
          { name: "PD_OFF", lsb: 1, width: 1, desc: "关闭 PD 状态机" },
        ],
      },
      {
        name: "PDCSTAT",
        addr: baseAddr + 0x18,
        desc: "PD 状态寄存器",
        fields: [
          { name: "PD0_READY", lsb: 0, width: 1, desc: "PD0 就绪" },
          { name: "PD1_READY", lsb: 1, width: 1, desc: "PD1 就绪" },
          { name: "PD2_READY", lsb: 2, width: 1, desc: "PD2 就绪" },
        ],
      },
      {
        name: "EDC",
        addr: baseAddr + 0x1c,
        desc: "浪涌电流限值寄存器",
        fields: [{ name: "LIMIT", lsb: 0, width: 32, desc: "限流配置值" }],
      },
      {
        name: "RECV",
        addr: baseAddr + 0x20,
        desc: "消息 FIFO 深度寄存器",
        fields: [{ name: "RX_COUNT", lsb: 0, width: 8, desc: "RX FIFO 待读消息数" }],
      },
      {
        name: "IMR",
        addr: baseAddr + 0x24,
        desc: "中断屏蔽寄存器",
        fields: [
          { name: "VBUS_CHG_IE", lsb: 0, width: 1, desc: "VBUS 变化中断使能" },
          { name: "PD_READY_IE", lsb: 1, width: 1, desc: "PD 就绪中断使能" },
          { name: "RX_NE_IE", lsb: 2, width: 1, desc: "RX 非空中断使能" },
          { name: "TX_DONE_IE", lsb: 3, width: 1, desc: "TX 完成中断使能" },
          { name: "HRST_RX_IE", lsb: 4, width: 1, desc: "Hard Reset 中断使能" },
        ],
      },
    ],
  };
}

export function buildEthGroup(
  id: string,
  baseAddr: number,
  requiredCaps?: number,
): SvdPeripheralGroup {
  return {
    id,
    name: "ETH",
    baseAddr,
    ...(requiredCaps !== undefined ? { requiredCaps } : {}),
    registers: [
      {
        name: "MACCR",
        addr: baseAddr + 0x0000,
        desc: "MAC 配置寄存器",
        fields: [
          { name: "RE", lsb: 2, width: 1, desc: "接收使能" },
          { name: "TE", lsb: 3, width: 1, desc: "发送使能" },
          { name: "LM", lsb: 12, width: 1, desc: "环回模式" },
        ],
      },
      {
        name: "MACFFR",
        addr: baseAddr + 0x0004,
        desc: "MAC 帧过滤寄存器",
        fields: [
          { name: "PM", lsb: 0, width: 1, desc: "混杂模式" },
          { name: "HM", lsb: 2, width: 1, desc: "组播哈希过滤" },
          { name: "PAM", lsb: 4, width: 1, desc: "接收全部组播" },
          { name: "BFD", lsb: 5, width: 1, desc: "屏蔽广播帧" },
          { name: "RA", lsb: 31, width: 1, desc: "接收全部帧" },
        ],
      },
      {
        name: "MACMIIAR",
        addr: baseAddr + 0x0010,
        desc: "MDIO 地址寄存器",
        fields: [
          { name: "MB", lsb: 0, width: 1, desc: "MII 忙" },
          { name: "MW", lsb: 1, width: 1, desc: "MII 写" },
          { name: "MR", lsb: 6, width: 5, desc: "PHY 寄存器地址" },
          { name: "PA", lsb: 11, width: 5, desc: "PHY 地址" },
        ],
      },
      {
        name: "MACMIIDR",
        addr: baseAddr + 0x0014,
        desc: "MDIO 数据寄存器",
        fields: [{ name: "MD", lsb: 0, width: 16, desc: "读写 PHY 数据" }],
      },
      {
        name: "PTPTSCR",
        addr: baseAddr + 0x0700,
        desc: "IEEE 1588 时间戳控制寄存器",
        fields: [
          { name: "TSE", lsb: 0, width: 1, desc: "时间戳使能" },
          { name: "TSSTI", lsb: 2, width: 1, desc: "初始化系统时间" },
          { name: "TSSTU", lsb: 3, width: 1, desc: "更新系统时间" },
          { name: "TSCTRLSSR", lsb: 9, width: 1, desc: "十进制亚秒进位" },
        ],
      },
      {
        name: "DMASR",
        addr: baseAddr + 0x1014,
        desc: "DMA 状态寄存器",
        fields: [
          { name: "TS", lsb: 0, width: 1, desc: "发送完成" },
          { name: "RS", lsb: 6, width: 1, desc: "接收完成" },
          { name: "NIS", lsb: 16, width: 1, desc: "正常中断汇总" },
        ],
      },
    ],
  };
}

export function buildDcmiGroup(
  id: string,
  baseAddr: number,
  requiredCaps?: number,
): SvdPeripheralGroup {
  return {
    id,
    name: "DCMI",
    baseAddr,
    ...(requiredCaps !== undefined ? { requiredCaps } : {}),
    registers: [
      {
        name: "CR",
        addr: baseAddr + 0x00,
        desc: "控制寄存器",
        fields: [
          { name: "CAPTURE", lsb: 0, width: 1, desc: "捕获使能" },
          { name: "CM", lsb: 1, width: 1, desc: "单帧快照模式" },
          { name: "ENABLE", lsb: 14, width: 1, desc: "DCMI 使能" },
        ],
      },
      {
        name: "SR",
        addr: baseAddr + 0x04,
        desc: "状态寄存器",
        fields: [{ name: "FNE", lsb: 2, width: 1, desc: "FIFO 非空" }],
      },
      {
        name: "RIS",
        addr: baseAddr + 0x08,
        desc: "原始中断状态",
        fields: [{ name: "FRAME_RIS", lsb: 0, width: 1, desc: "帧捕获完成" }],
      },
      {
        name: "CWSTRT",
        addr: baseAddr + 0x20,
        desc: "裁剪窗口起点",
        fields: [
          { name: "HOFFCNT", lsb: 0, width: 14, desc: "水平起始偏移" },
          { name: "VST", lsb: 16, width: 13, desc: "垂直起始行" },
        ],
      },
      {
        name: "CWSIZE",
        addr: baseAddr + 0x24,
        desc: "裁剪窗口尺寸",
        fields: [
          { name: "CAPCNT", lsb: 0, width: 14, desc: "水平采集计数" },
          { name: "VLINE", lsb: 16, width: 14, desc: "垂直行数" },
        ],
      },
    ],
  };
}

export function buildSdioGroup(
  id: string,
  name: string,
  baseAddr: number,
): SvdPeripheralGroup {
  return {
    id,
    name,
    baseAddr,
    registers: [
      {
        name: "POWER",
        addr: baseAddr + 0x00,
        desc: "电源控制寄存器",
        fields: [{ name: "PWRCTRL", lsb: 0, width: 2, desc: "电源开关 (11=上电)" }],
      },
      {
        name: "CLKCR",
        addr: baseAddr + 0x04,
        desc: "时钟控制寄存器",
        fields: [
          { name: "CLKDIV", lsb: 0, width: 8, desc: "时钟分频" },
          { name: "CLKEN", lsb: 8, width: 1, desc: "时钟使能" },
          { name: "WIDBUS", lsb: 11, width: 2, desc: "总线位宽" },
        ],
      },
      {
        name: "STA",
        addr: baseAddr + 0x34,
        desc: "状态寄存器",
        fields: [
          { name: "CMDREND", lsb: 6, width: 1, desc: "命令响应收到" },
          { name: "DATAEND", lsb: 8, width: 1, desc: "数据结束" },
          { name: "RXDAVL", lsb: 21, width: 1, desc: "RX FIFO 有数据" },
        ],
      },
    ],
  };
}

export function buildQspiGroup(id: string, baseAddr: number): SvdPeripheralGroup {
  return {
    id,
    name: "QUADSPI",
    baseAddr,
    registers: [
      {
        name: "CR",
        addr: baseAddr + 0x00,
        desc: "控制寄存器",
        fields: [
          { name: "EN", lsb: 0, width: 1, desc: "QUADSPI 使能" },
          { name: "PRESCALER", lsb: 24, width: 8, desc: "时钟分频" },
        ],
      },
      {
        name: "DCR",
        addr: baseAddr + 0x04,
        desc: "器件配置寄存器",
        fields: [{ name: "FSIZE", lsb: 16, width: 5, desc: "Flash 容量指数" }],
      },
      {
        name: "SR",
        addr: baseAddr + 0x08,
        desc: "状态寄存器",
        fields: [
          { name: "TCF", lsb: 1, width: 1, desc: "传输完成" },
          { name: "BUSY", lsb: 5, width: 1, desc: "忙标志" },
        ],
      },
      {
        name: "CCR",
        addr: baseAddr + 0x14,
        desc: "通信配置寄存器",
        fields: [{ name: "INSTRUCTION", lsb: 0, width: 8, desc: "指令字节" }],
      },
      {
        name: "AR",
        addr: baseAddr + 0x18,
        desc: "地址寄存器",
        fields: [{ name: "ADDRESS", lsb: 0, width: 32, desc: "访问地址" }],
      },
      {
        name: "DR",
        addr: baseAddr + 0x20,
        desc: "数据寄存器",
        fields: [{ name: "DATA", lsb: 0, width: 32, desc: "读写数据" }],
      },
    ],
  };
}

export function buildScbM0PlusGroup(id: string): SvdPeripheralGroup {
  return {
    id,
    name: "SCB",
    baseAddr: 0xe000_ed00,
    registers: [
      {
        name: "ICSR",
        addr: 0xe000_ed04,
        desc: "中断控制与状态寄存器",
        fields: [
          { name: "VECTACTIVE", lsb: 0, width: 9, desc: "当前活跃异常编号" },
          { name: "VECTPENDING", lsb: 12, width: 9, desc: "最高优先级挂起异常" },
          { name: "PENDSTSET", lsb: 26, width: 1, desc: "SysTick 挂起状态" },
          { name: "PENDSVSET", lsb: 28, width: 1, desc: "PendSV 挂起状态" },
        ],
      },
      {
        name: "VTOR",
        addr: 0xe000_ed08,
        desc: "向量表偏移寄存器",
        fields: [{ name: "TBLOFF", lsb: 7, width: 25, desc: "向量表基址偏移" }],
      },
    ],
  };
}

export function buildScbFpuGroup(id: string): SvdPeripheralGroup {
  return {
    id,
    name: "SCB / FPU",
    baseAddr: 0xe000_ed00,
    registers: [
      {
        name: "ICSR",
        addr: 0xe000_ed04,
        desc: "中断控制与状态寄存器",
        fields: [
          { name: "VECTACTIVE", lsb: 0, width: 9, desc: "当前活跃异常编号" },
          { name: "VECTPENDING", lsb: 12, width: 9, desc: "最高优先级挂起异常" },
          { name: "PENDSTSET", lsb: 26, width: 1, desc: "SysTick 挂起状态" },
          { name: "PENDSVSET", lsb: 28, width: 1, desc: "PendSV 挂起状态" },
        ],
      },
      {
        name: "VTOR",
        addr: 0xe000_ed08,
        desc: "向量表偏移寄存器",
        fields: [{ name: "TBLOFF", lsb: 7, width: 25, desc: "向量表基址偏移" }],
      },
      {
        name: "CPACR",
        addr: 0xe000_ed88,
        desc: "协处理器访问控制寄存器",
        fields: [
          { name: "CP10", lsb: 20, width: 2, desc: "FPU CP10 访问权限 (3=全访问)" },
          { name: "CP11", lsb: 22, width: 2, desc: "FPU CP11 访问权限 (3=全访问)" },
        ],
      },
      {
        name: "FPCCR",
        addr: 0xe000_ef34,
        desc: "浮点上下文控制寄存器",
        fields: [
          { name: "LSPACT", lsb: 0, width: 1, desc: "延迟压栈激活 (1=待冲刷)" },
          { name: "USER", lsb: 1, width: 1, desc: "非特权浮点状态来源" },
          { name: "THREAD", lsb: 3, width: 1, desc: "Thread 模式浮点状态来源" },
          { name: "LSPEN", lsb: 30, width: 1, desc: "惰性状态保存使能" },
          { name: "ASPEN", lsb: 31, width: 1, desc: "自动压栈使能" },
        ],
      },
      {
        name: "FPCAR",
        addr: 0xe000_ef38,
        desc: "浮点上下文地址寄存器",
        fields: [{ name: "ADDRESS", lsb: 3, width: 29, desc: "预留浮点栈帧地址 [31:3]" }],
      },
      {
        name: "FPDSCR",
        addr: 0xe000_ef3c,
        desc: "浮点默认状态控制寄存器",
        fields: [
          { name: "RMode", lsb: 22, width: 2, desc: "默认舍入模式" },
          { name: "FZ", lsb: 24, width: 1, desc: "默认次正规数归零" },
          { name: "DN", lsb: 25, width: 1, desc: "默认 NaN" },
          { name: "AHP", lsb: 26, width: 1, desc: "替代半精度" },
        ],
      },
    ],
  };
}

export function buildMpuGroup(id: string): SvdPeripheralGroup {
  return {
    id,
    name: "MPU",
    baseAddr: 0xe000_ed90,
    registers: [
      {
        name: "TYPE",
        addr: 0xe000_ed90,
        desc: "MPU 类型寄存器",
        fields: [{ name: "DREGION", lsb: 8, width: 8, desc: "支持的数据区域数" }],
      },
      {
        name: "CTRL",
        addr: 0xe000_ed94,
        desc: "MPU 控制寄存器",
        fields: [
          { name: "ENABLE", lsb: 0, width: 1, desc: "MPU 使能" },
          { name: "HFNMIENA", lsb: 1, width: 1, desc: "HardFault/NMI 下启用 MPU" },
          { name: "PRIVDEFENA", lsb: 2, width: 1, desc: "特权默认背景映射" },
        ],
      },
      {
        name: "RNR",
        addr: 0xe000_ed98,
        desc: "MPU 区域编号寄存器",
        fields: [{ name: "REGION", lsb: 0, width: 8, desc: "当前配置区域编号" }],
      },
      {
        name: "RBAR",
        addr: 0xe000_ed9c,
        desc: "MPU 区域基址寄存器",
        fields: [
          { name: "REGION", lsb: 0, width: 4, desc: "目标区域编号" },
          { name: "VALID", lsb: 4, width: 1, desc: "使用 RBAR.REGION" },
          { name: "ADDR", lsb: 5, width: 27, desc: "区域基址高位" },
        ],
      },
      {
        name: "RASR",
        addr: 0xe000_eda0,
        desc: "MPU 区域属性与大小寄存器",
        fields: [
          { name: "ENABLE", lsb: 0, width: 1, desc: "区域使能" },
          { name: "SIZE", lsb: 1, width: 5, desc: "区域大小指数" },
          { name: "AP", lsb: 24, width: 3, desc: "访问权限" },
          { name: "XN", lsb: 28, width: 1, desc: "禁止取指" },
        ],
      },
    ],
  };
}

export function buildCoreDebugGroup(id: string): SvdPeripheralGroup {
  return {
    id,
    name: "CoreDebug / DWT / ITM",
    baseAddr: 0xe000_1000,
    registers: [
      {
        name: "DWT_CTRL",
        addr: 0xe000_1000,
        desc: "DWT 控制寄存器",
        fields: [{ name: "CYCCNTENA", lsb: 0, width: 1, desc: "周期计数器使能" }],
      },
      {
        name: "DWT_CYCCNT",
        addr: 0xe000_1004,
        desc: "DWT 周期计数器",
        fields: [{ name: "CYCCNT", lsb: 0, width: 32, desc: "当前 CPU 周期计数" }],
      },
      {
        name: "DEMCR",
        addr: 0xe000_edfc,
        desc: "调试异常与监控控制寄存器",
        fields: [{ name: "TRCENA", lsb: 24, width: 1, desc: "DWT/ITM 跟踪使能" }],
      },
      {
        name: "ITM_TCR",
        addr: 0xe000_0e80,
        desc: "ITM 跟踪控制寄存器",
        fields: [{ name: "ITMENA", lsb: 0, width: 1, desc: "ITM 使能" }],
      },
    ],
  };
}
