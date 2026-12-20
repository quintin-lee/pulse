import type { SvdPeripheralGroup } from "./types";
import { STM32_SHARED_GROUPS } from "./stm32Shared";

export const STM32F4_GROUPS: readonly SvdPeripheralGroup[] = [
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
  {
    id: "spi2_f4",
    name: "SPI2",
    baseAddr: 0x4000_3800,
    registers: [
      {
        name: "CR1",
        addr: 0x4000_3800,
        desc: "控制寄存器 1",
        fields: [
          { name: "MSTR", lsb: 2, width: 1, desc: "主模式选择" },
          { name: "SPE", lsb: 6, width: 1, desc: "SPI 使能" },
          { name: "DFF", lsb: 11, width: 1, desc: "16 位帧" },
        ],
      },
      {
        name: "SR",
        addr: 0x4000_3808,
        desc: "状态寄存器",
        fields: [
          { name: "RXNE", lsb: 0, width: 1, desc: "接收非空" },
          { name: "TXE", lsb: 1, width: 1, desc: "发送缓冲空" },
        ],
      },
      {
        name: "DR",
        addr: 0x4000_380c,
        desc: "数据寄存器",
        fields: [{ name: "DR", lsb: 0, width: 16, desc: "收发数据" }],
      },
    ],
  },
  {
    id: "tim4_f4",
    name: "TIM4",
    baseAddr: 0x4000_0800,
    registers: [
      {
        name: "CR1",
        addr: 0x4000_0800,
        desc: "控制寄存器 1",
        fields: [{ name: "CEN", lsb: 0, width: 1, desc: "计数器使能" }],
      },
      {
        name: "SR",
        addr: 0x4000_0810,
        desc: "状态寄存器",
        fields: [{ name: "UIF", lsb: 0, width: 1, desc: "更新中断标志" }],
      },
      {
        name: "CNT",
        addr: 0x4000_0824,
        desc: "计数器",
        fields: [{ name: "CNT", lsb: 0, width: 16, desc: "当前计数值" }],
      },
      {
        name: "ARR",
        addr: 0x4000_082c,
        desc: "自动重载值",
        fields: [{ name: "ARR", lsb: 0, width: 16, desc: "重装载值" }],
      },
    ],
  },
  {
    id: "dma2_f4",
    name: "DMA2 (Stream0)",
    baseAddr: 0x4002_6400,
    registers: [
      {
        name: "LISR",
        addr: 0x4002_6400,
        desc: "低中断状态寄存器",
        fields: [
          { name: "HTIF0", lsb: 4, width: 1, desc: "Stream0 半传输完成" },
          { name: "TCIF0", lsb: 5, width: 1, desc: "Stream0 传输完成" },
        ],
      },
      {
        name: "S0CR",
        addr: 0x4002_6410,
        desc: "Stream0 控制寄存器",
        fields: [
          { name: "EN", lsb: 0, width: 1, desc: "通道使能" },
          { name: "DIR", lsb: 6, width: 2, desc: "方向 (0:P2M 1:M2P 2:M2M)" },
          { name: "PINC", lsb: 9, width: 1, desc: "外设地址自增" },
          { name: "MINC", lsb: 10, width: 1, desc: "内存地址自增" },
          { name: "PSIZE", lsb: 11, width: 2, desc: "外设宽度 (0:8b 1:16b 2:32b)" },
          { name: "MSIZE", lsb: 13, width: 2, desc: "内存宽度 (0:8b 1:16b 2:32b)" },
        ],
      },
      {
        name: "S0NDTR",
        addr: 0x4002_6414,
        desc: "Stream0 剩余传输计数",
        fields: [{ name: "NDT", lsb: 0, width: 16, desc: "剩余数据项数" }],
      },
      {
        name: "S0PAR",
        addr: 0x4002_6418,
        desc: "Stream0 外设地址",
        fields: [{ name: "PA", lsb: 0, width: 32, desc: "外设基地址" }],
      },
      {
        name: "S0M0AR",
        addr: 0x4002_641c,
        desc: "Stream0 内存地址 0",
        fields: [{ name: "M0A", lsb: 0, width: 32, desc: "内存基地址" }],
      },
    ],
  },
];
