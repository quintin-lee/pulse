import type { SvdPeripheralGroup } from "./types";
import { STM32_SHARED_GROUPS } from "./stm32Shared";

export const STM32F0_GROUPS: readonly SvdPeripheralGroup[] = [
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
  {
    id: "tim1_f0",
    name: "TIM1",
    baseAddr: 0x4001_2c00,
    registers: [
      {
        name: "CR1",
        addr: 0x4001_2c00,
        desc: "控制寄存器 1",
        fields: [
          { name: "CEN", lsb: 0, width: 1, desc: "计数器使能" },
          { name: "DIR", lsb: 4, width: 1, desc: "计数方向 (1=向下)" },
        ],
      },
      {
        name: "SR",
        addr: 0x4001_2c10,
        desc: "状态寄存器",
        fields: [{ name: "UIF", lsb: 0, width: 1, desc: "更新中断标志" }],
      },
      {
        name: "BDTR",
        addr: 0x4001_2c44,
        desc: "刹车和死区寄存器",
        fields: [{ name: "MOE", lsb: 15, width: 1, desc: "主输出使能" }],
      },
    ],
  },
  STM32_SHARED_GROUPS[4], // SysTick
  STM32_SHARED_GROUPS[5], // DMA1
  STM32_SHARED_GROUPS[6], // IWDG
  STM32_SHARED_GROUPS[7], // PWR
  STM32_SHARED_GROUPS[8], // CRC
  STM32_SHARED_GROUPS[9], // WWDG
  STM32_SHARED_GROUPS[10], // I2C2
  {
    id: "dbgmcu_f0",
    name: "DBGMCU",
    baseAddr: 0x4001_5800,
    registers: [
      {
        name: "IDCODE",
        addr: 0x4001_5800,
        desc: "MCU 器件标识码",
        fields: [
          { name: "DEV_ID", lsb: 0, width: 12, desc: "器件型号 ID" },
          { name: "REV_ID", lsb: 16, width: 16, desc: "版本修订 ID" },
        ],
      },
      {
        name: "CR",
        addr: 0x4001_5804,
        desc: "调试低功耗配置寄存器",
        fields: [{ name: "DBG_STOP", lsb: 1, width: 1, desc: "Stop 模式保持调试" }],
      },
    ],
  },
  {
    id: "flash_f0",
    name: "FLASH",
    baseAddr: 0x4002_2000,
    registers: [
      {
        name: "ACR",
        addr: 0x4002_2000,
        desc: "Flash 访问控制寄存器",
        fields: [
          { name: "LATENCY", lsb: 0, width: 3, desc: "读等待周期" },
          { name: "PRFTBE", lsb: 4, width: 1, desc: "预取缓冲使能" },
        ],
      },
      {
        name: "SR",
        addr: 0x4002_200c,
        desc: "Flash 状态寄存器",
        fields: [
          { name: "BSY", lsb: 0, width: 1, desc: "操作忙" },
          { name: "PGERR", lsb: 2, width: 1, desc: "编程错误" },
          { name: "EOP", lsb: 5, width: 1, desc: "操作完成" },
        ],
      },
      {
        name: "CR",
        addr: 0x4002_2010,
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
    ],
  },
];
