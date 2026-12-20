import type { McuProfileInfo } from "./mcu";

export interface SvdFieldDesc {
  name: string;
  lsb: number;
  width: number;
  desc: string;
}

export interface SvdRegisterDesc {
  name: string;
  addr: number;
  desc: string;
  fields: readonly SvdFieldDesc[];
}

export interface SvdPeripheralGroup {
  id: string;
  name: string;
  baseAddr: number;
  registers: readonly SvdRegisterDesc[];
}

/** 从 32 位寄存器值安全提取无符号位域（支持 width=32 与 bit31） */
export function decodeBitField(regVal: number, lsb: number, width: number): number {
  if (width <= 0 || lsb < 0 || lsb >= 32) return 0;
  const clamped = Math.min(width, 32 - lsb);
  const mask = clamped >= 32 ? 0xffffffff : ((1 << clamped) - 1) >>> 0;
  return ((regVal >>> lsb) & mask) >>> 0;
}

export function formatFieldValue(val: number, width: number): string {
  if (width === 1) return String(val & 1);
  if (width <= 4) return val.toString(10);
  const digits = Math.ceil(width / 4);
  return `0x${(val >>> 0).toString(16).toUpperCase().padStart(digits, "0")}`;
}

const STM32_SHARED_GROUPS: readonly SvdPeripheralGroup[] = [
  {
    id: "rcc",
    name: "RCC",
    baseAddr: 0x4002_1000,
    registers: [
      {
        name: "CR",
        addr: 0x4002_1000,
        desc: "时钟控制寄存器",
        fields: [
          { name: "HSION", lsb: 0, width: 1, desc: "内部 8MHz 时钟使能" },
          { name: "HSIRDY", lsb: 1, width: 1, desc: "HSI 就绪" },
          { name: "HSEON", lsb: 16, width: 1, desc: "外部高速时钟使能" },
          { name: "HSERDY", lsb: 17, width: 1, desc: "HSE 就绪" },
          { name: "PLLON", lsb: 24, width: 1, desc: "PLL 使能" },
          { name: "PLLRDY", lsb: 25, width: 1, desc: "PLL 锁定就绪" },
        ],
      },
      {
        name: "CFGR",
        addr: 0x4002_1004,
        desc: "时钟配置寄存器",
        fields: [
          { name: "SW", lsb: 0, width: 2, desc: "系统时钟源选择" },
          { name: "SWS", lsb: 2, width: 2, desc: "当前系统时钟源状态" },
          { name: "HPRE", lsb: 4, width: 4, desc: "AHB 分频" },
          { name: "PLLMUL", lsb: 18, width: 4, desc: "PLL 倍频系数" },
        ],
      },
      {
        name: "APB2ENR",
        addr: 0x4002_1018,
        desc: "APB2 外设时钟使能",
        fields: [
          { name: "AFIO", lsb: 0, width: 1, desc: "AFIO/SYSCFG 时钟" },
          { name: "IOPA", lsb: 2, width: 1, desc: "GPIOA 时钟" },
          { name: "IOPB", lsb: 3, width: 1, desc: "GPIOB 时钟" },
          { name: "ADC1", lsb: 9, width: 1, desc: "ADC1 时钟" },
          { name: "SPI1", lsb: 12, width: 1, desc: "SPI1 时钟" },
          { name: "USART1", lsb: 14, width: 1, desc: "USART1 时钟" },
        ],
      },
      {
        name: "APB1ENR",
        addr: 0x4002_101c,
        desc: "APB1 外设时钟使能",
        fields: [
          { name: "TIM2", lsb: 0, width: 1, desc: "TIM2 时钟" },
          { name: "TIM3", lsb: 1, width: 1, desc: "TIM3 时钟" },
          { name: "USART2", lsb: 17, width: 1, desc: "USART2 时钟" },
          { name: "I2C1", lsb: 21, width: 1, desc: "I2C1 时钟" },
        ],
      },
    ],
  },
  {
    id: "exti",
    name: "EXTI",
    baseAddr: 0x4001_0400,
    registers: [
      {
        name: "IMR",
        addr: 0x4001_0400,
        desc: "中断屏蔽寄存器",
        fields: [{ name: "MR[15:0]", lsb: 0, width: 16, desc: "EXTI0..15 中断使能掩码" }],
      },
      {
        name: "RTSR",
        addr: 0x4001_0408,
        desc: "上升沿触发选择",
        fields: [{ name: "TR[15:0]", lsb: 0, width: 16, desc: "上升沿触发位图" }],
      },
      {
        name: "FTSR",
        addr: 0x4001_040c,
        desc: "下降沿触发选择",
        fields: [{ name: "TR[15:0]", lsb: 0, width: 16, desc: "下降沿触发位图" }],
      },
      {
        name: "PR",
        addr: 0x4001_0414,
        desc: "挂起寄存器 (W1C)",
        fields: [{ name: "PR[15:0]", lsb: 0, width: 16, desc: "待处理边沿中断标志" }],
      },
    ],
  },
  {
    id: "spi1",
    name: "SPI1",
    baseAddr: 0x4001_3000,
    registers: [
      {
        name: "CR1",
        addr: 0x4001_3000,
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
        addr: 0x4001_3004,
        desc: "控制寄存器 2",
        fields: [
          { name: "RXNEIE", lsb: 6, width: 1, desc: "接收缓冲非空中断使能" },
          { name: "TXEIE", lsb: 7, width: 1, desc: "发送缓冲空中断使能" },
        ],
      },
      {
        name: "SR",
        addr: 0x4001_3008,
        desc: "状态寄存器",
        fields: [
          { name: "RXNE", lsb: 0, width: 1, desc: "接收缓冲非空" },
          { name: "TXE", lsb: 1, width: 1, desc: "发送缓冲空" },
          { name: "BSY", lsb: 7, width: 1, desc: "总线忙" },
        ],
      },
      {
        name: "DR",
        addr: 0x4001_300c,
        desc: "数据寄存器 (只读窥视)",
        fields: [{ name: "DR", lsb: 0, width: 16, desc: "最近一次接收数据" }],
      },
    ],
  },
  {
    id: "tim2",
    name: "TIM2",
    baseAddr: 0x4000_0000,
    registers: [
      {
        name: "CR1",
        addr: 0x4000_0000,
        desc: "控制寄存器 1",
        fields: [
          { name: "CEN", lsb: 0, width: 1, desc: "计数器使能" },
          { name: "OPM", lsb: 3, width: 1, desc: "单脉冲模式" },
          { name: "ARPE", lsb: 7, width: 1, desc: "ARR 自动重装预装载" },
        ],
      },
      {
        name: "DIER",
        addr: 0x4000_000c,
        desc: "DMA/中断使能",
        fields: [{ name: "UIE", lsb: 0, width: 1, desc: "更新溢出中断使能" }],
      },
      {
        name: "SR",
        addr: 0x4000_0010,
        desc: "状态寄存器",
        fields: [{ name: "UIF", lsb: 0, width: 1, desc: "更新中断标志" }],
      },
      {
        name: "CNT",
        addr: 0x4000_0024,
        desc: "当前计数值",
        fields: [{ name: "CNT", lsb: 0, width: 32, desc: "计数器值" }],
      },
      {
        name: "PSC",
        addr: 0x4000_0028,
        desc: "预分频器",
        fields: [{ name: "PSC", lsb: 0, width: 16, desc: "分频系数 (PSC+1)" }],
      },
      {
        name: "ARR",
        addr: 0x4000_002c,
        desc: "自动重装值",
        fields: [{ name: "ARR", lsb: 0, width: 32, desc: "周期上限" }],
      },
      {
        name: "CCR1",
        addr: 0x4000_0034,
        desc: "捕获/比较通道 1",
        fields: [{ name: "CCR1", lsb: 0, width: 32, desc: "PWM 占空比比较值" }],
      },
    ],
  },
  {
    id: "systick",
    name: "SysTick",
    baseAddr: 0xe000_e010,
    registers: [
      {
        name: "CSR",
        addr: 0xe000_e010,
        desc: "控制及状态寄存器",
        fields: [
          { name: "ENABLE", lsb: 0, width: 1, desc: "SysTick 使能" },
          { name: "TICKINT", lsb: 1, width: 1, desc: "异常请求使能" },
          { name: "CLKSOURCE", lsb: 2, width: 1, desc: "时钟源 (1=CPU,0=CPU/8)" },
          { name: "COUNTFLAG", lsb: 16, width: 1, desc: "归零计数标志" },
        ],
      },
      {
        name: "RVR",
        addr: 0xe000_e014,
        desc: "重装载值寄存器",
        fields: [{ name: "RELOAD", lsb: 0, width: 24, desc: "24 位重装载初值" }],
      },
      {
        name: "CVR",
        addr: 0xe000_e018,
        desc: "当前计数值",
        fields: [{ name: "CURRENT", lsb: 0, width: 24, desc: "24 位当前递减值" }],
      },
    ],
  },
  {
    id: "dma1",
    name: "DMA1",
    baseAddr: 0x4002_0000,
    registers: [
      {
        name: "ISR",
        addr: 0x4002_0000,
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
        addr: 0x4002_0008,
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
        addr: 0x4002_000c,
        desc: "通道 1 传输数量",
        fields: [{ name: "NDT", lsb: 0, width: 16, desc: "剩余数据项计数" }],
      },
      {
        name: "CH1_CPAR",
        addr: 0x4002_0010,
        desc: "通道 1 外设基址",
        fields: [{ name: "PA", lsb: 0, width: 32, desc: "外设地址" }],
      },
      {
        name: "CH1_CMAR",
        addr: 0x4002_0014,
        desc: "通道 1 存储器基址",
        fields: [{ name: "MA", lsb: 0, width: 32, desc: "存储器地址" }],
      },
    ],
  },
  {
    id: "iwdg",
    name: "IWDG",
    baseAddr: 0x4000_3000,
    registers: [
      {
        name: "PR",
        addr: 0x4000_3004,
        desc: "预分频器 (LSI / 4..256)",
        fields: [{ name: "PR", lsb: 0, width: 3, desc: "分频因子指数" }],
      },
      {
        name: "RLR",
        addr: 0x4000_3008,
        desc: "重装载寄存器",
        fields: [{ name: "RL", lsb: 0, width: 12, desc: "12 位看门狗重装载值" }],
      },
      {
        name: "SR",
        addr: 0x4000_300c,
        desc: "状态寄存器",
        fields: [
          { name: "PVU", lsb: 0, width: 1, desc: "预分频更新忙" },
          { name: "RVU", lsb: 1, width: 1, desc: "重装载更新忙" },
        ],
      },
    ],
  },
];

const STM32F1_GROUPS: readonly SvdPeripheralGroup[] = [
  STM32_SHARED_GROUPS[0], // RCC
  STM32_SHARED_GROUPS[1], // EXTI
  {
    id: "adc1_f1",
    name: "ADC1",
    baseAddr: 0x4001_2400,
    registers: [
      {
        name: "SR",
        addr: 0x4001_2400,
        desc: "ADC 状态寄存器",
        fields: [
          { name: "EOC", lsb: 1, width: 1, desc: "规则通道转换结束" },
          { name: "STRT", lsb: 4, width: 1, desc: "规则通道已启动" },
        ],
      },
      {
        name: "CR1",
        addr: 0x4001_2404,
        desc: "ADC 控制寄存器 1",
        fields: [{ name: "EOCIE", lsb: 5, width: 1, desc: "EOC 中断使能" }],
      },
      {
        name: "CR2",
        addr: 0x4001_2408,
        desc: "ADC 控制寄存器 2",
        fields: [
          { name: "ADON", lsb: 0, width: 1, desc: "ADC 电源/触发开关" },
          { name: "CAL", lsb: 2, width: 1, desc: "AD 校准状态" },
          { name: "SWSTART", lsb: 22, width: 1, desc: "软件启动规则转换" },
        ],
      },
      {
        name: "SQR3",
        addr: 0x4001_2434,
        desc: "规则序列寄存器 3",
        fields: [{ name: "SQ1", lsb: 0, width: 5, desc: "第 1 个转换通道编号" }],
      },
      {
        name: "DR",
        addr: 0x4001_244c,
        desc: "规则数据寄存器 (12-bit)",
        fields: [{ name: "DATA", lsb: 0, width: 16, desc: "12 位 ADC 采样结果" }],
      },
    ],
  },
  STM32_SHARED_GROUPS[2], // SPI1
  {
    id: "usart1_f1",
    name: "USART1",
    baseAddr: 0x4001_3800,
    registers: [
      {
        name: "SR",
        addr: 0x4001_3800,
        desc: "状态寄存器",
        fields: [
          { name: "RXNE", lsb: 5, width: 1, desc: "读数据非空" },
          { name: "TC", lsb: 6, width: 1, desc: "发送完成" },
          { name: "TXE", lsb: 7, width: 1, desc: "发送数据空" },
        ],
      },
      {
        name: "BRR",
        addr: 0x4001_3808,
        desc: "波特率寄存器",
        fields: [{ name: "DIV", lsb: 0, width: 16, desc: "分频尾数+小数" }],
      },
      {
        name: "CR1",
        addr: 0x4001_380c,
        desc: "控制寄存器 1",
        fields: [
          { name: "RE", lsb: 2, width: 1, desc: "接收使能" },
          { name: "TE", lsb: 3, width: 1, desc: "发送使能" },
          { name: "RXNEIE", lsb: 5, width: 1, desc: "接收中断使能" },
          { name: "UE", lsb: 13, width: 1, desc: "USART 使能" },
        ],
      },
    ],
  },
  STM32_SHARED_GROUPS[3], // TIM2
  {
    id: "i2c1_f1",
    name: "I2C1",
    baseAddr: 0x4000_5400,
    registers: [
      {
        name: "CR1",
        addr: 0x4000_5400,
        desc: "控制寄存器 1",
        fields: [
          { name: "PE", lsb: 0, width: 1, desc: "外设使能" },
          { name: "START", lsb: 8, width: 1, desc: "起始位生成" },
          { name: "STOP", lsb: 9, width: 1, desc: "停止位生成" },
        ],
      },
      {
        name: "SR1",
        addr: 0x4000_5414,
        desc: "状态寄存器 1",
        fields: [
          { name: "SB", lsb: 0, width: 1, desc: "起始条件已发送" },
          { name: "ADDR", lsb: 1, width: 1, desc: "地址已发送" },
          { name: "TXE", lsb: 7, width: 1, desc: "数据寄存器空" },
        ],
      },
    ],
  },
  STM32_SHARED_GROUPS[4], // SysTick
  STM32_SHARED_GROUPS[5], // DMA1
  STM32_SHARED_GROUPS[6], // IWDG
];

const STM32F0_GROUPS: readonly SvdPeripheralGroup[] = [
  {
    id: "rcc_f0",
    name: "RCC",
    baseAddr: 0x4002_1000,
    registers: [
      {
        name: "CR",
        addr: 0x4002_1000,
        desc: "时钟控制寄存器",
        fields: [
          { name: "HSION", lsb: 0, width: 1, desc: "内部高速时钟使能" },
          { name: "HSIRDY", lsb: 1, width: 1, desc: "HSI 就绪" },
          { name: "HSEON", lsb: 16, width: 1, desc: "外部高速时钟使能" },
          { name: "HSERDY", lsb: 17, width: 1, desc: "HSE 就绪" },
          { name: "PLLON", lsb: 24, width: 1, desc: "PLL 使能" },
          { name: "PLLRDY", lsb: 25, width: 1, desc: "PLL 就绪" },
        ],
      },
      {
        name: "CFGR",
        addr: 0x4002_1004,
        desc: "时钟配置寄存器",
        fields: [
          { name: "SW", lsb: 0, width: 2, desc: "系统时钟源选择" },
          { name: "SWS", lsb: 2, width: 2, desc: "当前系统时钟源状态" },
          { name: "HPRE", lsb: 4, width: 4, desc: "AHB 预分频" },
          { name: "PPRE", lsb: 8, width: 3, desc: "APB 预分频" },
        ],
      },
      {
        name: "AHBENR",
        addr: 0x4002_1014,
        desc: "AHB 外设时钟使能 (F0 GPIOA–F/DMA)",
        fields: [
          { name: "DMAEN", lsb: 0, width: 1, desc: "DMA 时钟使能" },
          { name: "IOPAEN", lsb: 17, width: 1, desc: "GPIOA 时钟使能" },
          { name: "IOPBEN", lsb: 18, width: 1, desc: "GPIOB 时钟使能" },
          { name: "IOPCEN", lsb: 19, width: 1, desc: "GPIOC 时钟使能" },
          { name: "IOPDEN", lsb: 20, width: 1, desc: "GPIOD 时钟使能" },
          { name: "IOPFEN", lsb: 22, width: 1, desc: "GPIOF 时钟使能" },
        ],
      },
      {
        name: "APB2ENR",
        addr: 0x4002_1018,
        desc: "APB2 外设时钟使能",
        fields: [
          { name: "SYSCFGCOMPEN", lsb: 0, width: 1, desc: "SYSCFG 时钟使能" },
          { name: "ADCEN", lsb: 9, width: 1, desc: "ADC1 时钟使能" },
          { name: "SPI1EN", lsb: 12, width: 1, desc: "SPI1 时钟使能" },
          { name: "USART1EN", lsb: 14, width: 1, desc: "USART1 时钟使能" },
        ],
      },
      {
        name: "APB1ENR",
        addr: 0x4002_101c,
        desc: "APB1 外设时钟使能",
        fields: [
          { name: "TIM2EN", lsb: 0, width: 1, desc: "TIM2 时钟使能" },
          { name: "TIM3EN", lsb: 1, width: 1, desc: "TIM3 时钟使能" },
          { name: "USART2EN", lsb: 17, width: 1, desc: "USART2 时钟使能" },
          { name: "I2C1EN", lsb: 21, width: 1, desc: "I2C1 时钟使能" },
        ],
      },
    ],
  },
  {
    id: "i2c1_f0",
    name: "I2C1",
    baseAddr: 0x4000_5400,
    registers: [
      {
        name: "CR1",
        addr: 0x4000_5400,
        desc: "控制寄存器 1",
        fields: [
          { name: "PE", lsb: 0, width: 1, desc: "外设使能" },
          { name: "TXIE", lsb: 1, width: 1, desc: "发送中断使能" },
          { name: "RXIE", lsb: 2, width: 1, desc: "接收中断使能" },
        ],
      },
      {
        name: "CR2",
        addr: 0x4000_5404,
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
        name: "ISR",
        addr: 0x4000_5418,
        desc: "中断与状态寄存器",
        fields: [
          { name: "TXE", lsb: 0, width: 1, desc: "发送数据空" },
          { name: "TXIS", lsb: 1, width: 1, desc: "发送中断状态" },
          { name: "RXNE", lsb: 2, width: 1, desc: "接收数据非空" },
          { name: "TC", lsb: 6, width: 1, desc: "传输完成" },
        ],
      },
    ],
  },
  STM32_SHARED_GROUPS[1], // EXTI
  {
    id: "adc1_f0",
    name: "ADC1",
    baseAddr: 0x4001_2400,
    registers: [
      {
        name: "ISR",
        addr: 0x4001_2400,
        desc: "中断与状态寄存器",
        fields: [
          { name: "ADRDY", lsb: 0, width: 1, desc: "ADC 就绪" },
          { name: "EOC", lsb: 2, width: 1, desc: "转换结束" },
        ],
      },
      {
        name: "IER",
        addr: 0x4001_2404,
        desc: "中断使能寄存器",
        fields: [{ name: "EOCIE", lsb: 2, width: 1, desc: "转换结束中断使能" }],
      },
      {
        name: "CR",
        addr: 0x4001_2408,
        desc: "控制寄存器",
        fields: [
          { name: "ADEN", lsb: 0, width: 1, desc: "ADC 使能" },
          { name: "ADSTART", lsb: 2, width: 1, desc: "启动转换" },
          { name: "ADCAL", lsb: 31, width: 1, desc: "校准控制" },
        ],
      },
      {
        name: "CHSELR",
        addr: 0x4001_2428,
        desc: "通道选择位图",
        fields: [{ name: "CHSEL", lsb: 0, width: 16, desc: "使能的采样通道位图" }],
      },
      {
        name: "DR",
        addr: 0x4001_2440,
        desc: "数据寄存器 (12-bit)",
        fields: [{ name: "DATA", lsb: 0, width: 16, desc: "12 位 ADC 采样结果" }],
      },
    ],
  },
  STM32_SHARED_GROUPS[2], // SPI1
  {
    id: "usart1_f0",
    name: "USART1",
    baseAddr: 0x4001_3800,
    registers: [
      {
        name: "CR1",
        addr: 0x4001_3800,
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
        addr: 0x4001_380c,
        desc: "波特率寄存器",
        fields: [{ name: "BRR", lsb: 0, width: 16, desc: "波特率分频值" }],
      },
      {
        name: "ISR",
        addr: 0x4001_381c,
        desc: "中断与状态寄存器",
        fields: [
          { name: "RXNE", lsb: 5, width: 1, desc: "接收数据非空" },
          { name: "TC", lsb: 6, width: 1, desc: "发送完成" },
          { name: "TXE", lsb: 7, width: 1, desc: "发送缓冲空" },
        ],
      },
    ],
  },
  STM32_SHARED_GROUPS[3], // TIM2
  STM32_SHARED_GROUPS[4], // SysTick
  STM32_SHARED_GROUPS[5], // DMA1
  STM32_SHARED_GROUPS[6], // IWDG
];

const ESP32C3_GROUPS: readonly SvdPeripheralGroup[] = [
  {
    id: "gpio",
    name: "GPIO",
    baseAddr: 0x6000_4000,
    registers: [
      {
        name: "OUT",
        addr: 0x6000_4004,
        desc: "GPIO0..21 输出锁存",
        fields: [{ name: "OUT_DATA", lsb: 0, width: 22, desc: "输出电平位图" }],
      },
      {
        name: "ENABLE",
        addr: 0x6000_4020,
        desc: "GPIO 输出使能",
        fields: [{ name: "ENABLE", lsb: 0, width: 22, desc: "方向位图 (1=输出)" }],
      },
      {
        name: "IN",
        addr: 0x6000_403c,
        desc: "GPIO 引脚实时输入",
        fields: [{ name: "IN_DATA", lsb: 0, width: 22, desc: "引脚实时电平" }],
      },
      {
        name: "STATUS",
        addr: 0x6000_4044,
        desc: "GPIO 边沿/电平中断状态",
        fields: [{ name: "INT_ST", lsb: 0, width: 22, desc: "挂起中断位图" }],
      },
    ],
  },
  {
    id: "uart0",
    name: "UART0",
    baseAddr: 0x6000_0000,
    registers: [
      {
        name: "INT_RAW",
        addr: 0x6000_0004,
        desc: "原始中断状态",
        fields: [{ name: "RXFIFO_FULL", lsb: 0, width: 1, desc: "RX FIFO 就绪" }],
      },
      {
        name: "INT_ENA",
        addr: 0x6000_000c,
        desc: "中断使能",
        fields: [{ name: "INT_ENA", lsb: 0, width: 8, desc: "使能位图" }],
      },
      {
        name: "CLKDIV",
        addr: 0x6000_0014,
        desc: "波特率分频",
        fields: [{ name: "CLKDIV", lsb: 0, width: 12, desc: "整数分频系数" }],
      },
      {
        name: "CONF0",
        addr: 0x6000_0020,
        desc: "帧格式配置",
        fields: [
          { name: "PARITY", lsb: 0, width: 1, desc: "校验位" },
          { name: "BIT_NUM", lsb: 2, width: 2, desc: "数据位宽度" },
          { name: "STOP_BIT", lsb: 4, width: 2, desc: "停止位宽度" },
        ],
      },
    ],
  },
  {
    id: "timg0",
    name: "TIMG0",
    baseAddr: 0x6001_f000,
    registers: [
      {
        name: "T0CONFIG",
        addr: 0x6001_f000,
        desc: "Timer 0 配置寄存器",
        fields: [
          { name: "ALARM_EN", lsb: 10, width: 1, desc: "报警使能" },
          { name: "DIVIDER", lsb: 13, width: 16, desc: "预分频器" },
          { name: "AUTORELOAD", lsb: 29, width: 1, desc: "自动重装载" },
          { name: "INCREASE", lsb: 30, width: 1, desc: "递增计数方向" },
          { name: "EN", lsb: 31, width: 1, desc: "定时器使能" },
        ],
      },
      {
        name: "T0ALARMLO",
        addr: 0x6001_f010,
        desc: "报警目标低 32 位",
        fields: [{ name: "ALARM_LO", lsb: 0, width: 32, desc: "报警匹配 tick" }],
      },
      {
        name: "INT_ENA",
        addr: 0x6001_f070,
        desc: "中断使能",
        fields: [{ name: "T0_INT_ENA", lsb: 0, width: 1, desc: "Timer 0 中断使能" }],
      },
      {
        name: "INT_RAW",
        addr: 0x6001_f074,
        desc: "原始中断状态",
        fields: [{ name: "T0_INT_RAW", lsb: 0, width: 1, desc: "Timer 0 报警触发" }],
      },
    ],
  },
  {
    id: "systimer",
    name: "SYSTIMER",
    baseAddr: 0x6002_3000,
    registers: [
      {
        name: "CONF",
        addr: 0x6002_3000,
        desc: "SysTimer 全局配置",
        fields: [{ name: "CLK_EN", lsb: 31, width: 1, desc: "时钟使能" }],
      },
      {
        name: "TARGET0_LO",
        addr: 0x6002_3020,
        desc: "COMP0 目标低 32 位",
        fields: [{ name: "TARGET0_LO", lsb: 0, width: 32, desc: "目标 tick" }],
      },
      {
        name: "TARGET0_CONF",
        addr: 0x6002_3034,
        desc: "COMP0 周期/模式配置",
        fields: [
          { name: "PERIOD", lsb: 0, width: 26, desc: "自动重载周期" },
          { name: "PERIOD_MODE", lsb: 30, width: 1, desc: "周期模式" },
        ],
      },
      {
        name: "INT_ENA",
        addr: 0x6002_3064,
        desc: "中断使能",
        fields: [{ name: "TARGET0", lsb: 0, width: 1, desc: "COMP0 中断使能" }],
      },
      {
        name: "INT_RAW",
        addr: 0x6002_3068,
        desc: "原始中断状态",
        fields: [{ name: "TARGET0", lsb: 0, width: 1, desc: "COMP0 触发标志" }],
      },
    ],
  },
  {
    id: "intc",
    name: "INTC",
    baseAddr: 0x600c_2000,
    registers: [
      {
        name: "CPU_INT_ENABLE",
        addr: 0x600c_2104,
        desc: "CPU 中断线 1..31 使能位图",
        fields: [{ name: "ENABLE", lsb: 0, width: 32, desc: "中断线使能掩码" }],
      },
      {
        name: "CPU_INT_TYPE",
        addr: 0x600c_2108,
        desc: "CPU 中断触发类型",
        fields: [{ name: "TYPE", lsb: 0, width: 32, desc: "0=电平, 1=边沿" }],
      },
    ],
  },
  {
    id: "ledc",
    name: "LEDC",
    baseAddr: 0x6001_9000,
    registers: [
      {
        name: "CH0_DUTY",
        addr: 0x6001_9008,
        desc: "PWM 通道 0 占空比",
        fields: [{ name: "DUTY", lsb: 4, width: 14, desc: "占空比整数部分" }],
      },
      {
        name: "CH1_DUTY",
        addr: 0x6001_901c,
        desc: "PWM 通道 1 占空比",
        fields: [{ name: "DUTY", lsb: 4, width: 14, desc: "占空比整数部分" }],
      },
      {
        name: "CH2_DUTY",
        addr: 0x6001_9030,
        desc: "PWM 通道 2 占空比",
        fields: [{ name: "DUTY", lsb: 4, width: 14, desc: "占空比整数部分" }],
      },
    ],
  },
  {
    id: "i2c0",
    name: "I2C0",
    baseAddr: 0x6001_3000,
    registers: [
      {
        name: "CTR",
        addr: 0x6001_3004,
        desc: "I2C 控制寄存器",
        fields: [{ name: "TRANS_START", lsb: 5, width: 1, desc: "启动传输" }],
      },
      {
        name: "SR",
        addr: 0x6001_3008,
        desc: "I2C 状态寄存器",
        fields: [
          { name: "BUS_BUSY", lsb: 2, width: 1, desc: "总线状态/就绪位" },
          { name: "RXFIFO_CNT", lsb: 8, width: 6, desc: "RX FIFO 字节计数" },
        ],
      },
      {
        name: "COMD0",
        addr: 0x6001_3058,
        desc: "I2C 命令寄存器 0",
        fields: [
          { name: "BYTE_NUM", lsb: 0, width: 8, desc: "字节数" },
          { name: "OPCODE", lsb: 11, width: 3, desc: "操作码 (3=READ)" },
          { name: "COMMAND_DONE", lsb: 31, width: 1, desc: "命令完成" },
        ],
      },
    ],
  },
  {
    id: "sar_adc",
    name: "SAR_ADC",
    baseAddr: 0x6004_0000,
    registers: [
      {
        name: "CH0_DATA",
        addr: 0x6004_0000,
        desc: "通道 0 12 位采样值",
        fields: [{ name: "DATA", lsb: 0, width: 12, desc: "ADC 采样值 (0..4095)" }],
      },
      {
        name: "CH1_DATA",
        addr: 0x6004_0004,
        desc: "通道 1 12 位采样值",
        fields: [{ name: "DATA", lsb: 0, width: 12, desc: "ADC 采样值 (0..4095)" }],
      },
    ],
  },
  {
    id: "spi2",
    name: "SPI2",
    baseAddr: 0x6002_4000,
    registers: [
      {
        name: "CMD",
        addr: 0x6002_4000,
        desc: "GPSPI2 命令寄存器",
        fields: [{ name: "USR", lsb: 24, width: 1, desc: "用户定义传输启动位" }],
      },
      {
        name: "USER",
        addr: 0x6002_4010,
        desc: "用户阶段配置",
        fields: [
          { name: "USR_MOSI", lsb: 27, width: 1, desc: "启用写数据阶段" },
          { name: "USR_MISO", lsb: 28, width: 1, desc: "启用读数据阶段" },
        ],
      },
      {
        name: "MS_DLEN",
        addr: 0x6002_401c,
        desc: "主模式位长度 (bit_len - 1)",
        fields: [{ name: "MS_DATA_BITLEN", lsb: 0, width: 18, desc: "传输比特长度减 1" }],
      },
      {
        name: "DMA_INT_RAW",
        addr: 0x6002_403c,
        desc: "原始中断状态",
        fields: [{ name: "TRANS_DONE", lsb: 12, width: 1, desc: "SPI 传输完成标志" }],
      },
      {
        name: "W0",
        addr: 0x6002_4098,
        desc: "数据缓冲字 0",
        fields: [{ name: "BUF0", lsb: 0, width: 32, desc: "首 4 字节收发缓冲" }],
      },
    ],
  },
];

const STM32F4_GROUPS: readonly SvdPeripheralGroup[] = [
  {
    id: "rcc_f4",
    name: "RCC",
    baseAddr: 0x4002_3800,
    registers: [
      {
        name: "CR",
        addr: 0x4002_3800,
        desc: "时钟控制寄存器",
        fields: [
          { name: "HSION", lsb: 0, width: 1, desc: "内部 16MHz 时钟使能" },
          { name: "HSIRDY", lsb: 1, width: 1, desc: "HSI 就绪" },
          { name: "HSEON", lsb: 16, width: 1, desc: "外部高速时钟使能" },
          { name: "HSERDY", lsb: 17, width: 1, desc: "HSE 就绪" },
          { name: "PLLON", lsb: 24, width: 1, desc: "主 PLL 使能" },
          { name: "PLLRDY", lsb: 25, width: 1, desc: "主 PLL 就绪" },
          { name: "PLLI2SON", lsb: 26, width: 1, desc: "PLLI2S 使能" },
          { name: "PLLI2SRDY", lsb: 27, width: 1, desc: "PLLI2S 就绪" },
        ],
      },
      {
        name: "PLLCFGR",
        addr: 0x4002_3804,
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
        addr: 0x4002_3808,
        desc: "时钟配置寄存器",
        fields: [
          { name: "SW", lsb: 0, width: 2, desc: "系统时钟源选择" },
          { name: "SWS", lsb: 2, width: 2, desc: "当前系统时钟源状态" },
          { name: "HPRE", lsb: 4, width: 4, desc: "AHB 分频" },
        ],
      },
      {
        name: "AHB1ENR",
        addr: 0x4002_3830,
        desc: "AHB1 外设时钟使能",
        fields: [
          { name: "GPIOA", lsb: 0, width: 1, desc: "GPIOA 时钟" },
          { name: "GPIOB", lsb: 1, width: 1, desc: "GPIOB 时钟" },
          { name: "GPIOC", lsb: 2, width: 1, desc: "GPIOC 时钟" },
          { name: "GPIOD", lsb: 3, width: 1, desc: "GPIOD 时钟" },
          { name: "GPIOE", lsb: 4, width: 1, desc: "GPIOE 时钟" },
          { name: "GPIOF", lsb: 5, width: 1, desc: "GPIOF 时钟" },
          { name: "GPIOG", lsb: 6, width: 1, desc: "GPIOG 时钟" },
          { name: "GPIOH", lsb: 7, width: 1, desc: "GPIOH 时钟" },
          { name: "GPIOI", lsb: 8, width: 1, desc: "GPIOI 时钟" },
          { name: "CCMDATARAM", lsb: 20, width: 1, desc: "CCM RAM 时钟" },
        ],
      },
      {
        name: "APB1ENR",
        addr: 0x4002_3840,
        desc: "APB1 外设时钟使能",
        fields: [
          { name: "TIM2", lsb: 0, width: 1, desc: "TIM2 时钟" },
          { name: "TIM3", lsb: 1, width: 1, desc: "TIM3 时钟" },
          { name: "USART2", lsb: 17, width: 1, desc: "USART2 时钟" },
          { name: "I2C1", lsb: 21, width: 1, desc: "I2C1 时钟" },
        ],
      },
      {
        name: "APB2ENR",
        addr: 0x4002_3844,
        desc: "APB2 外设时钟使能",
        fields: [
          { name: "USART1", lsb: 4, width: 1, desc: "USART1 时钟" },
          { name: "ADC1", lsb: 8, width: 1, desc: "ADC1 时钟" },
          { name: "SPI1", lsb: 12, width: 1, desc: "SPI1 时钟" },
          { name: "SYSCFG", lsb: 14, width: 1, desc: "SYSCFG 时钟" },
        ],
      },
    ],
  },
  {
    id: "syscfg_f4",
    name: "SYSCFG",
    baseAddr: 0x4001_3800,
    registers: [
      {
        name: "EXTICR1",
        addr: 0x4001_3808,
        desc: "EXTI0..3 端口映射",
        fields: [{ name: "EXTI0_3", lsb: 0, width: 16, desc: "EXTI0..3 GPIO 端口选择" }],
      },
      {
        name: "EXTICR2",
        addr: 0x4001_380c,
        desc: "EXTI4..7 端口映射",
        fields: [{ name: "EXTI4_7", lsb: 0, width: 16, desc: "EXTI4..7 GPIO 端口选择" }],
      },
    ],
  },
  {
    id: "exti_f4",
    name: "EXTI",
    baseAddr: 0x4001_3c00,
    registers: [
      {
        name: "IMR",
        addr: 0x4001_3c00,
        desc: "中断屏蔽寄存器",
        fields: [{ name: "MR[15:0]", lsb: 0, width: 16, desc: "EXTI0..15 中断使能掩码" }],
      },
      {
        name: "RTSR",
        addr: 0x4001_3c08,
        desc: "上升沿触发选择",
        fields: [{ name: "TR[15:0]", lsb: 0, width: 16, desc: "上升沿触发位图" }],
      },
      {
        name: "FTSR",
        addr: 0x4001_3c0c,
        desc: "下降沿触发选择",
        fields: [{ name: "TR[15:0]", lsb: 0, width: 16, desc: "下降沿触发位图" }],
      },
      {
        name: "PR",
        addr: 0x4001_3c14,
        desc: "挂起寄存器 (W1C)",
        fields: [{ name: "PR[15:0]", lsb: 0, width: 16, desc: "待处理边沿中断标志" }],
      },
    ],
  },
  {
    id: "adc1_f4",
    name: "ADC1",
    baseAddr: 0x4001_2000,
    registers: [
      {
        name: "SR",
        addr: 0x4001_2000,
        desc: "ADC 状态寄存器",
        fields: [
          { name: "EOC", lsb: 1, width: 1, desc: "规则通道转换结束" },
          { name: "STRT", lsb: 4, width: 1, desc: "规则通道已启动" },
        ],
      },
      {
        name: "CR1",
        addr: 0x4001_2004,
        desc: "ADC 控制寄存器 1",
        fields: [{ name: "EOCIE", lsb: 5, width: 1, desc: "EOC 中断使能" }],
      },
      {
        name: "CR2",
        addr: 0x4001_2008,
        desc: "ADC 控制寄存器 2",
        fields: [
          { name: "ADON", lsb: 0, width: 1, desc: "ADC 电源开关" },
          { name: "SWSTART", lsb: 30, width: 1, desc: "软件启动规则转换" },
        ],
      },
      {
        name: "SQR3",
        addr: 0x4001_2034,
        desc: "规则序列寄存器 3",
        fields: [{ name: "SQ1", lsb: 0, width: 5, desc: "第 1 个转换通道编号" }],
      },
      {
        name: "DR",
        addr: 0x4001_204c,
        desc: "规则数据寄存器 (12-bit)",
        fields: [{ name: "DATA", lsb: 0, width: 16, desc: "12 位 ADC 采样结果" }],
      },
    ],
  },
  STM32_SHARED_GROUPS[2], // SPI1
  {
    id: "usart1_f4",
    name: "USART1",
    baseAddr: 0x4001_1000,
    registers: [
      {
        name: "SR",
        addr: 0x4001_1000,
        desc: "状态寄存器",
        fields: [
          { name: "RXNE", lsb: 5, width: 1, desc: "读数据非空" },
          { name: "TC", lsb: 6, width: 1, desc: "发送完成" },
          { name: "TXE", lsb: 7, width: 1, desc: "发送数据空" },
        ],
      },
      {
        name: "BRR",
        addr: 0x4001_1008,
        desc: "波特率寄存器",
        fields: [{ name: "DIV", lsb: 0, width: 16, desc: "分频尾数+小数" }],
      },
      {
        name: "CR1",
        addr: 0x4001_100c,
        desc: "控制寄存器 1",
        fields: [
          { name: "RE", lsb: 2, width: 1, desc: "接收使能" },
          { name: "TE", lsb: 3, width: 1, desc: "发送使能" },
          { name: "RXNEIE", lsb: 5, width: 1, desc: "接收中断使能" },
          { name: "UE", lsb: 13, width: 1, desc: "USART 使能" },
        ],
      },
    ],
  },
  STM32_SHARED_GROUPS[3], // TIM2
  {
    id: "i2c1_f4",
    name: "I2C1",
    baseAddr: 0x4000_5400,
    registers: [
      {
        name: "CR1",
        addr: 0x4000_5400,
        desc: "控制寄存器 1",
        fields: [
          { name: "PE", lsb: 0, width: 1, desc: "外设使能" },
          { name: "START", lsb: 8, width: 1, desc: "起始位生成" },
          { name: "STOP", lsb: 9, width: 1, desc: "停止位生成" },
        ],
      },
      {
        name: "SR1",
        addr: 0x4000_5414,
        desc: "状态寄存器 1",
        fields: [
          { name: "SB", lsb: 0, width: 1, desc: "起始条件已发送" },
          { name: "ADDR", lsb: 1, width: 1, desc: "地址已发送" },
          { name: "TXE", lsb: 7, width: 1, desc: "数据寄存器空" },
        ],
      },
    ],
  },
  STM32_SHARED_GROUPS[4], // SysTick
  {
    id: "scb_fpu_f4",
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
  },
  STM32_SHARED_GROUPS[6], // IWDG
];

/** 按激活 MCU 档案返回对应外设语义寄存器组（8051 返回空数组，沿用 SFR 解码器） */
export function getPeripheralGroupsForProfile(
  profile: McuProfileInfo | null | undefined,
): readonly SvdPeripheralGroup[] {
  if (!profile) return [];
  if (profile.arch === "arm-cm") {
    if (profile.family === "STM32F4") return STM32F4_GROUPS;
    return profile.family === "STM32F1" ? STM32F1_GROUPS : STM32F0_GROUPS;
  }
  if (profile.arch === "riscv32") {
    return ESP32C3_GROUPS;
  }
  return [];
}
