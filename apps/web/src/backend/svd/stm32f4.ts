import { ARM_CAP } from "../mcu";
import type { SvdPeripheralGroup } from "./types";
import { STM32_SHARED_GROUPS } from "./stm32Shared";
import {
  buildCanGroup,
  buildI2cV1Group,
  buildSpiGroup,
  buildUsbOtgGroup,
  buildUsbPdGroup,
} from "./stm32Builders";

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
          { name: "CSSD", lsb: 20, width: 1, desc: "CSS 检测事件标志 (仿真虚拟位)" },
          { name: "CSSM", lsb: 21, width: 2, desc: "CSS 监控模式 (仿真虚拟位)" },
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
      {
        name: "BDCR",
        addr: 0x4002_3870,
        desc: "备份域控制寄存器 (LSE)",
        fields: [
          { name: "LSEON_RM", lsb: 0, width: 1, desc: "LSE 使能 (RM 位 0)" },
          { name: "LSERDY_RM", lsb: 1, width: 1, desc: "LSE 就绪 (RM 位 1)" },
          { name: "LSERDY", lsb: 4, width: 1, desc: "LSE 就绪 (仿真虚拟位)" },
          { name: "LSEON", lsb: 8, width: 1, desc: "LSE 外部低速晶振使能" },
          { name: "LSEDRIVE", lsb: 10, width: 2, desc: "LSE 驱动能力" },
          { name: "LSECS", lsb: 12, width: 2, desc: "LSE 时钟源配置" },
          { name: "RTCEN", lsb: 15, width: 1, desc: "RTC 时钟使能" },
        ],
      },
      {
        name: "CSR",
        addr: 0x4002_3874,
        desc: "控制/状态寄存器 (LSI)",
        fields: [
          { name: "LSION", lsb: 0, width: 1, desc: "LSI 使能" },
          { name: "LSIRDY", lsb: 1, width: 1, desc: "LSI 就绪" },
          { name: "RMVF", lsb: 24, width: 1, desc: "清除复位标志" },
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
  {
    id: "tim1_f4",
    name: "TIM1",
    baseAddr: 0x4001_0000,
    registers: [
      {
        name: "CR1",
        addr: 0x4001_0000,
        desc: "控制寄存器 1",
        fields: [
          { name: "CEN", lsb: 0, width: 1, desc: "计数器使能" },
          { name: "DIR", lsb: 4, width: 1, desc: "计数方向" },
        ],
      },
      {
        name: "SR",
        addr: 0x4001_0010,
        desc: "状态寄存器",
        fields: [
          { name: "UIF", lsb: 0, width: 1, desc: "更新中断标志" },
          { name: "CC1IF", lsb: 1, width: 1, desc: "通道 1 比较标志" },
        ],
      },
      {
        name: "BDTR",
        addr: 0x4001_0044,
        desc: "刹车和死区寄存器",
        fields: [{ name: "MOE", lsb: 15, width: 1, desc: "主输出使能" }],
      },
    ],
  },
  {
    id: "tim5_f4",
    name: "TIM5",
    baseAddr: 0x4000_0c00,
    registers: [
      {
        name: "CR1",
        addr: 0x4000_0c00,
        desc: "控制寄存器 1",
        fields: [{ name: "CEN", lsb: 0, width: 1, desc: "计数器使能" }],
      },
      {
        name: "CNT",
        addr: 0x4000_0c24,
        desc: "32 位计数器",
        fields: [{ name: "CNT", lsb: 0, width: 32, desc: "当前计数值" }],
      },
      {
        name: "ARR",
        addr: 0x4000_0c2c,
        desc: "32 位重装载值",
        fields: [{ name: "ARR", lsb: 0, width: 32, desc: "重装载周期" }],
      },
    ],
  },
  {
    id: "usart6_f4",
    name: "USART6",
    baseAddr: 0x4001_1400,
    registers: [
      {
        name: "SR",
        addr: 0x4001_1400,
        desc: "状态寄存器",
        fields: [
          { name: "RXNE", lsb: 5, width: 1, desc: "读数据非空" },
          { name: "TC", lsb: 6, width: 1, desc: "发送完成" },
          { name: "TXE", lsb: 7, width: 1, desc: "发送数据空" },
        ],
      },
      {
        name: "CR1",
        addr: 0x4001_140c,
        desc: "控制寄存器 1",
        fields: [
          { name: "RE", lsb: 2, width: 1, desc: "接收使能" },
          { name: "TE", lsb: 3, width: 1, desc: "发送使能" },
          { name: "UE", lsb: 13, width: 1, desc: "USART 使能" },
        ],
      },
    ],
  },
  {
    id: "spi3_f4",
    name: "SPI3",
    baseAddr: 0x4000_3c00,
    registers: [
      {
        name: "CR1",
        addr: 0x4000_3c00,
        desc: "控制寄存器 1",
        fields: [
          { name: "MSTR", lsb: 2, width: 1, desc: "主模式" },
          { name: "SPE", lsb: 6, width: 1, desc: "SPI 使能" },
        ],
      },
      {
        name: "SR",
        addr: 0x4000_3c08,
        desc: "状态寄存器",
        fields: [
          { name: "RXNE", lsb: 0, width: 1, desc: "接收非空" },
          { name: "TXE", lsb: 1, width: 1, desc: "发送空" },
        ],
      },
    ],
  },
  {
    id: "dac_f4",
    name: "DAC",
    baseAddr: 0x4000_7400,
    registers: [
      {
        name: "CR",
        addr: 0x4000_7400,
        desc: "DAC 控制寄存器",
        fields: [
          { name: "EN1", lsb: 0, width: 1, desc: "通道 1 使能" },
          { name: "TEN1", lsb: 2, width: 1, desc: "通道 1 触发使能" },
          { name: "EN2", lsb: 16, width: 1, desc: "通道 2 使能" },
          { name: "TEN2", lsb: 18, width: 1, desc: "通道 2 触发使能" },
        ],
      },
      {
        name: "DOR1",
        addr: 0x4000_742c,
        desc: "通道 1 数据输出寄存器",
        fields: [{ name: "DACC1DOR", lsb: 0, width: 12, desc: "当前 12 位输出值" }],
      },
      {
        name: "DOR2",
        addr: 0x4000_7430,
        desc: "通道 2 数据输出寄存器",
        fields: [{ name: "DACC2DOR", lsb: 0, width: 12, desc: "当前 12 位输出值" }],
      },
    ],
  },
  {
    id: "rng_f4",
    name: "RNG",
    baseAddr: 0x5006_0800,
    requiredCaps: ARM_CAP.RNG,
    registers: [
      {
        name: "CR",
        addr: 0x5006_0800,
        desc: "RNG 控制寄存器",
        fields: [
          { name: "RNGEN", lsb: 2, width: 1, desc: "随机数发生器使能" },
          { name: "IE", lsb: 3, width: 1, desc: "中断使能" },
        ],
      },
      {
        name: "SR",
        addr: 0x5006_0804,
        desc: "RNG 状态寄存器",
        fields: [{ name: "DRDY", lsb: 0, width: 1, desc: "数据就绪" }],
      },
      {
        name: "DR",
        addr: 0x5006_0808,
        desc: "RNG 数据寄存器 (只读窥视)",
        fields: [{ name: "RNDATA", lsb: 0, width: 32, desc: "32 位随机数" }],
      },
    ],
  },
  {
    id: "can1_f4",
    name: "CAN1",
    baseAddr: 0x4000_6400,
    requiredCaps: ARM_CAP.CAN,
    registers: [
      {
        name: "MCR",
        addr: 0x4000_6400,
        desc: "主控制寄存器",
        fields: [
          { name: "INRQ", lsb: 0, width: 1, desc: "初始化请求" },
          { name: "SLEEP", lsb: 1, width: 1, desc: "睡眠模式请求" },
        ],
      },
      {
        name: "MSR",
        addr: 0x4000_6404,
        desc: "主状态寄存器",
        fields: [
          { name: "INAK", lsb: 0, width: 1, desc: "初始化确认" },
          { name: "SLAK", lsb: 1, width: 1, desc: "睡眠确认" },
        ],
      },
      {
        name: "TSR",
        addr: 0x4000_6408,
        desc: "发送状态寄存器",
        fields: [
          { name: "RQCP0", lsb: 0, width: 1, desc: "邮箱 0 请求完成" },
          { name: "TME0", lsb: 26, width: 1, desc: "邮箱 0 空" },
        ],
      },
      {
        name: "RF0R",
        addr: 0x4000_640c,
        desc: "接收 FIFO 0 寄存器",
        fields: [{ name: "FMP0", lsb: 0, width: 2, desc: "挂起报文数" }],
      },
      {
        name: "ESR",
        addr: 0x4000_6418,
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
        name: "FMR",
        addr: 0x4000_6600,
        desc: "滤波器主控寄存器",
        fields: [
          { name: "FINIT", lsb: 0, width: 1, desc: "滤波器初始化模式" },
          { name: "CAN2SB", lsb: 8, width: 6, desc: "CAN2 起始滤波器库编号" },
        ],
      },
    ],
  },
  buildCanGroup("can2_f4", "CAN2", 0x4000_6800, ARM_CAP.CAN),
  {
    id: "rtc_f4",
    name: "RTC",
    baseAddr: 0x4000_2800,
    registers: [
      {
        name: "TR",
        addr: 0x4000_2800,
        desc: "时间寄存器 (BCD)",
        fields: [{ name: "TIME", lsb: 0, width: 22, desc: "HHMMSS BCD 时间" }],
      },
      {
        name: "DR",
        addr: 0x4000_2804,
        desc: "日期寄存器 (BCD)",
        fields: [{ name: "DATE", lsb: 0, width: 24, desc: "YYMMDD BCD 日期" }],
      },
      {
        name: "ISR",
        addr: 0x4000_280c,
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
        addr: 0x4000_2814,
        desc: "唤醒定时器重装载寄存器",
        fields: [{ name: "WUT", lsb: 0, width: 16, desc: "唤醒重载值" }],
      },
      {
        name: "SSR",
        addr: 0x4000_2828,
        desc: "亚秒寄存器",
        fields: [{ name: "SS", lsb: 0, width: 16, desc: "亚秒计数值" }],
      },
    ],
  },
  {
    id: "fsmc_f4",
    name: "FSMC",
    baseAddr: 0xa000_0000,
    requiredCaps: ARM_CAP.FSMC,
    registers: [
      {
        name: "BCR1",
        addr: 0xa000_0000,
        desc: "Bank1 片选控制寄存器 1",
        fields: [
          { name: "MBKEN", lsb: 0, width: 1, desc: "存储块使能" },
          { name: "MWID", lsb: 4, width: 2, desc: "数据宽度" },
        ],
      },
      {
        name: "BTR1",
        addr: 0xa000_0004,
        desc: "Bank1 时序寄存器 1",
        fields: [
          { name: "ADDSET", lsb: 0, width: 4, desc: "地址建立时间" },
          { name: "DATAST", lsb: 8, width: 8, desc: "数据建立时间" },
        ],
      },
      {
        name: "PCR2",
        addr: 0xa000_0060,
        desc: "Bank2 NAND 控制寄存器",
        fields: [
          { name: "PBKEN", lsb: 2, width: 1, desc: "NAND 存储块使能" },
          { name: "ECCEN", lsb: 6, width: 1, desc: "硬件 ECC 使能" },
        ],
      },
      {
        name: "ECCR2",
        addr: 0xa000_0074,
        desc: "Bank2 NAND ECC 结果寄存器",
        fields: [{ name: "ECC", lsb: 0, width: 32, desc: "硬件 ECC 校验值" }],
      },
    ],
  },
  STM32_SHARED_GROUPS[7], // PWR
  STM32_SHARED_GROUPS[8], // CRC
  STM32_SHARED_GROUPS[9], // WWDG
  STM32_SHARED_GROUPS[10], // I2C2
  {
    id: "sdio_f4",
    name: "SDIO",
    baseAddr: 0x4001_2c00,
    registers: [
      {
        name: "POWER",
        addr: 0x4001_2c00,
        desc: "电源控制寄存器",
        fields: [{ name: "PWRCTRL", lsb: 0, width: 2, desc: "电源开关 (11=上电)" }],
      },
      {
        name: "STA",
        addr: 0x4001_2c34,
        desc: "状态寄存器",
        fields: [
          { name: "CMDREND", lsb: 6, width: 1, desc: "命令响应收到" },
          { name: "DATAEND", lsb: 8, width: 1, desc: "数据结束" },
          { name: "RXDAVL", lsb: 21, width: 1, desc: "RX FIFO 有数据" },
        ],
      },
    ],
  },
  {
    id: "usb_otg_fs_f4",
    name: "USB_OTG_FS",
    baseAddr: 0x5000_0000,
    registers: [
      {
        name: "GAHBCFG",
        addr: 0x5000_0008,
        desc: "AHB 配置寄存器",
        fields: [{ name: "GINT", lsb: 0, width: 1, desc: "全局中断使能" }],
      },
      {
        name: "GINTSTS",
        addr: 0x5000_0014,
        desc: "全局中断状态",
        fields: [
          { name: "RXFLVL", lsb: 4, width: 1, desc: "RX FIFO 非空" },
          { name: "IEPINT", lsb: 18, width: 1, desc: "IN 端点中断" },
          { name: "OEPINT", lsb: 19, width: 1, desc: "OUT 端点中断" },
        ],
      },
      {
        name: "CID",
        addr: 0x5000_003c,
        desc: "内核 ID 寄存器",
        fields: [{ name: "PRODUCT_ID", lsb: 0, width: 32, desc: "OTG 内核版本 ID" }],
      },
      {
        name: "HAINT",
        addr: 0x5000_0414,
        desc: "主机全部通道中断寄存器",
        fields: [{ name: "HAINT", lsb: 0, width: 8, desc: "通道 0..7 中断位图" }],
      },
      {
        name: "HPRT",
        addr: 0x5000_0440,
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
  },
  buildUsbOtgGroup("usb_otg_hs_f4", "USB_OTG_HS", 0x4004_0000, ARM_CAP.OTG_HS),
  {
    id: "eth_f4",
    name: "ETH",
    baseAddr: 0x4002_8000,
    requiredCaps: ARM_CAP.ETH,
    registers: [
      {
        name: "MACCR",
        addr: 0x4002_8000,
        desc: "MAC 配置寄存器",
        fields: [
          { name: "RE", lsb: 2, width: 1, desc: "接收使能" },
          { name: "TE", lsb: 3, width: 1, desc: "发送使能" },
          { name: "LM", lsb: 12, width: 1, desc: "环回模式" },
        ],
      },
      {
        name: "MACFFR",
        addr: 0x4002_8004,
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
        name: "PTPTSCR",
        addr: 0x4002_8700,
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
        addr: 0x4002_9014,
        desc: "DMA 状态寄存器",
        fields: [
          { name: "TS", lsb: 0, width: 1, desc: "发送完成" },
          { name: "RS", lsb: 6, width: 1, desc: "接收完成" },
          { name: "NIS", lsb: 16, width: 1, desc: "正常中断汇总" },
        ],
      },
    ],
  },
  {
    id: "dcmi_f4",
    name: "DCMI",
    baseAddr: 0x5005_0000,
    requiredCaps: ARM_CAP.DCMI,
    registers: [
      {
        name: "CR",
        addr: 0x5005_0000,
        desc: "控制寄存器",
        fields: [
          { name: "CAPTURE", lsb: 0, width: 1, desc: "捕获使能" },
          { name: "CM", lsb: 1, width: 1, desc: "单帧快照模式" },
          { name: "ENABLE", lsb: 14, width: 1, desc: "DCMI 使能" },
        ],
      },
      {
        name: "SR",
        addr: 0x5005_0004,
        desc: "状态寄存器",
        fields: [{ name: "FNE", lsb: 2, width: 1, desc: "FIFO 非空" }],
      },
      {
        name: "CWSTRT",
        addr: 0x5005_0020,
        desc: "裁剪窗口起点",
        fields: [
          { name: "HOFFCNT", lsb: 0, width: 14, desc: "水平起始偏移" },
          { name: "VST", lsb: 16, width: 13, desc: "垂直起始行" },
        ],
      },
      {
        name: "CWSIZE",
        addr: 0x5005_0024,
        desc: "裁剪窗口尺寸",
        fields: [
          { name: "CAPCNT", lsb: 0, width: 14, desc: "水平采集计数" },
          { name: "VLINE", lsb: 16, width: 14, desc: "垂直行数" },
        ],
      },
    ],
  },
  {
    id: "dbgmcu_f4",
    name: "DBGMCU",
    baseAddr: 0xe004_2000,
    registers: [
      {
        name: "IDCODE",
        addr: 0xe004_2000,
        desc: "MCU 器件标识码",
        fields: [
          { name: "DEV_ID", lsb: 0, width: 12, desc: "器件型号 ID" },
          { name: "REV_ID", lsb: 16, width: 16, desc: "版本修订 ID" },
        ],
      },
    ],
  },
  {
    id: "flash_f4",
    name: "FLASH",
    baseAddr: 0x4002_3c00,
    registers: [
      {
        name: "ACR",
        addr: 0x4002_3c00,
        desc: "Flash 访问控制寄存器",
        fields: [
          { name: "LATENCY", lsb: 0, width: 3, desc: "读等待周期" },
          { name: "PRFTEN", lsb: 8, width: 1, desc: "预取使能" },
          { name: "ICEN", lsb: 9, width: 1, desc: "指令缓存使能" },
          { name: "DCEN", lsb: 10, width: 1, desc: "数据缓存使能" },
        ],
      },
      {
        name: "SR",
        addr: 0x4002_3c0c,
        desc: "Flash 状态寄存器",
        fields: [
          { name: "EOP", lsb: 0, width: 1, desc: "操作完成" },
          { name: "PGPERR", lsb: 6, width: 1, desc: "并行度错误" },
          { name: "BSY", lsb: 16, width: 1, desc: "操作忙" },
        ],
      },
      {
        name: "CR",
        addr: 0x4002_3c10,
        desc: "Flash 控制寄存器",
        fields: [
          { name: "PG", lsb: 0, width: 1, desc: "编程使能" },
          { name: "SER", lsb: 1, width: 1, desc: "扇区擦除" },
          { name: "MER", lsb: 2, width: 1, desc: "全片擦除" },
          { name: "SNB", lsb: 3, width: 4, desc: "扇区编号" },
          { name: "PSIZE", lsb: 8, width: 2, desc: "编程位宽" },
          { name: "STRT", lsb: 16, width: 1, desc: "启动擦除" },
          { name: "EOPIE", lsb: 24, width: 1, desc: "完成中断使能" },
          { name: "LOCK", lsb: 31, width: 1, desc: "写锁" },
        ],
      },
      {
        name: "OPTCR",
        addr: 0x4002_3c14,
        desc: "选项字节控制寄存器",
        fields: [
          { name: "OPTLOCK", lsb: 0, width: 1, desc: "选项字节锁" },
          { name: "OPTSTRT", lsb: 1, width: 1, desc: "启动选项字节写入" },
        ],
      },
    ],
  },
  {
    id: "core_debug_f4",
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
  },
  {
    id: "mpu_f4",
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
  },
  {
    id: "dma1_f4",
    name: "DMA1 (Stream0)",
    baseAddr: 0x4002_6000,
    registers: [
      {
        name: "LISR",
        addr: 0x4002_6000,
        desc: "低中断状态寄存器",
        fields: [
          { name: "HTIF0", lsb: 4, width: 1, desc: "Stream0 半传输完成" },
          { name: "TCIF0", lsb: 5, width: 1, desc: "Stream0 传输完成" },
        ],
      },
      {
        name: "S0CR",
        addr: 0x4002_6010,
        desc: "Stream0 控制寄存器",
        fields: [
          { name: "EN", lsb: 0, width: 1, desc: "通道使能" },
          { name: "DIR", lsb: 6, width: 2, desc: "方向 (0:P2M 1:M2P 2:M2M)" },
          { name: "PINC", lsb: 9, width: 1, desc: "外设地址自增" },
          { name: "MINC", lsb: 10, width: 1, desc: "内存地址自增" },
          { name: "PSIZE", lsb: 11, width: 2, desc: "外设宽度" },
          { name: "MSIZE", lsb: 13, width: 2, desc: "内存宽度" },
        ],
      },
      {
        name: "S0NDTR",
        addr: 0x4002_6014,
        desc: "Stream0 剩余传输计数",
        fields: [{ name: "NDT", lsb: 0, width: 16, desc: "剩余数据项数" }],
      },
      {
        name: "S0PAR",
        addr: 0x4002_6018,
        desc: "Stream0 外设地址",
        fields: [{ name: "PA", lsb: 0, width: 32, desc: "外设基地址" }],
      },
      {
        name: "S0M0AR",
        addr: 0x4002_601c,
        desc: "Stream0 内存地址 0",
        fields: [{ name: "M0A", lsb: 0, width: 32, desc: "内存基地址" }],
      },
      {
        name: "P2PMD0",
        addr: 0x4002_60d0,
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
        addr: 0x4002_60d4,
        desc: "P2P 流 1 链式描述符 (虚拟扩展)",
        requiredCaps: ARM_CAP.P2P,
        fields: [
          { name: "TARGET", lsb: 0, width: 4, desc: "目标流号 (0..7)" },
          { name: "EN", lsb: 4, width: 1, desc: "启用 P2P 链式触发" },
          { name: "NOTIFY_IRQ", lsb: 5, width: 1, desc: "允许目标流触发 HT/TC 中断" },
        ],
      },
    ],
  },
  {
    id: "tim15_f4",
    name: "TIM15",
    baseAddr: 0x4000_6c00,
    requiredCaps: ARM_CAP.TIM15_17,
    registers: [
      {
        name: "CR1",
        addr: 0x4000_6c00,
        desc: "控制寄存器 1",
        fields: [
          { name: "CEN", lsb: 0, width: 1, desc: "计数器使能" },
          { name: "OPM", lsb: 3, width: 1, desc: "单脉冲模式" },
        ],
      },
      {
        name: "RCR",
        addr: 0x4000_6c30,
        desc: "重复计数寄存器",
        fields: [{ name: "REP", lsb: 0, width: 8, desc: "重复计数值" }],
      },
      {
        name: "BDTR",
        addr: 0x4000_6c44,
        desc: "刹车与死区寄存器",
        fields: [
          { name: "DTG", lsb: 0, width: 8, desc: "死区时间" },
          { name: "MOE", lsb: 15, width: 1, desc: "主输出使能" },
        ],
      },
    ],
  },
  {
    id: "tim16_f4",
    name: "TIM16",
    baseAddr: 0x4000_6d00,
    requiredCaps: ARM_CAP.TIM15_17,
    registers: [
      {
        name: "CR1",
        addr: 0x4000_6d00,
        desc: "控制寄存器 1",
        fields: [
          { name: "CEN", lsb: 0, width: 1, desc: "计数器使能" },
          { name: "OPM", lsb: 3, width: 1, desc: "单脉冲模式" },
        ],
      },
      {
        name: "DIER",
        addr: 0x4000_6d0c,
        desc: "DMA/中断使能寄存器",
        fields: [{ name: "UIE", lsb: 0, width: 1, desc: "更新中断使能" }],
      },
      {
        name: "SR",
        addr: 0x4000_6d10,
        desc: "状态寄存器",
        fields: [{ name: "UIF", lsb: 0, width: 1, desc: "更新中断标志" }],
      },
      {
        name: "ARR",
        addr: 0x4000_6d2c,
        desc: "自动重载值",
        fields: [{ name: "ARR", lsb: 0, width: 16, desc: "重装载周期" }],
      },
    ],
  },
  {
    id: "tim17_f4",
    name: "TIM17",
    baseAddr: 0x4000_6e00,
    requiredCaps: ARM_CAP.TIM15_17,
    registers: [
      {
        name: "CR1",
        addr: 0x4000_6e00,
        desc: "控制寄存器 1",
        fields: [
          { name: "CEN", lsb: 0, width: 1, desc: "计数器使能" },
          { name: "OPM", lsb: 3, width: 1, desc: "单脉冲模式" },
        ],
      },
      {
        name: "DIER",
        addr: 0x4000_6e0c,
        desc: "DMA/中断使能寄存器",
        fields: [{ name: "UIE", lsb: 0, width: 1, desc: "更新中断使能" }],
      },
      {
        name: "SR",
        addr: 0x4000_6e10,
        desc: "状态寄存器",
        fields: [{ name: "UIF", lsb: 0, width: 1, desc: "更新中断标志" }],
      },
      {
        name: "ARR",
        addr: 0x4000_6e2c,
        desc: "自动重载值",
        fields: [{ name: "ARR", lsb: 0, width: 16, desc: "重装载周期" }],
      },
    ],
  },
  buildSpiGroup("spi4_f4", "SPI4 (虚拟)", 0x4001_4c00, ARM_CAP.SPI4),
  buildSpiGroup("spi5_f4", "SPI5 (虚拟)", 0x4001_5000, ARM_CAP.SPI5),
  buildI2cV1Group("i2c4_f4", "I2C4 (虚拟)", 0x4001_5400, ARM_CAP.I2C4),
  buildI2cV1Group("i2c5_f4", "I2C5 (虚拟)", 0x4001_5800, ARM_CAP.I2C5),
  buildUsbPdGroup("usbpd_f4", "USB-PD (虚拟)", 0x5005_0400, ARM_CAP.USBPD),
];
