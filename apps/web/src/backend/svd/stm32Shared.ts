import type { SvdPeripheralGroup } from "./types";

export const STM32_SHARED_GROUPS: readonly SvdPeripheralGroup[] = [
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
  {
    id: "pwr",
    name: "PWR",
    baseAddr: 0x4000_7000,
    registers: [
      {
        name: "CR",
        addr: 0x4000_7000,
        desc: "电源控制寄存器",
        fields: [
          { name: "LPDS", lsb: 0, width: 1, desc: "低功耗深睡眠" },
          { name: "PDDS", lsb: 1, width: 1, desc: "掉电深睡眠" },
          { name: "PVDE", lsb: 4, width: 1, desc: "可编程电压检测使能" },
          { name: "DBP", lsb: 8, width: 1, desc: "解除备份域写保护" },
          { name: "VOS", lsb: 14, width: 2, desc: "调压器输出电压档位 (F4)" },
        ],
      },
      {
        name: "CSR",
        addr: 0x4000_7004,
        desc: "电源控制/状态寄存器",
        fields: [
          { name: "WUF", lsb: 0, width: 1, desc: "唤醒标志" },
          { name: "SBF", lsb: 1, width: 1, desc: "待机标志" },
          { name: "EWUP", lsb: 8, width: 1, desc: "WKUP 引脚使能" },
          { name: "VOSRDY", lsb: 14, width: 1, desc: "调压器输出就绪 (F4)" },
        ],
      },
    ],
  },
  {
    id: "crc",
    name: "CRC",
    baseAddr: 0x4002_3000,
    registers: [
      {
        name: "DR",
        addr: 0x4002_3000,
        desc: "CRC-32 数据寄存器",
        fields: [{ name: "DR", lsb: 0, width: 32, desc: "当前 CRC-32 计算结果" }],
      },
      {
        name: "IDR",
        addr: 0x4002_3004,
        desc: "独立数据寄存器",
        fields: [{ name: "IDR", lsb: 0, width: 8, desc: "通用 8 位暂存值" }],
      },
      {
        name: "CR",
        addr: 0x4002_3008,
        desc: "控制寄存器",
        fields: [
          { name: "RESET", lsb: 0, width: 1, desc: "复位 CRC 计算器" },
          { name: "REV_IN", lsb: 5, width: 2, desc: "输入位反转 (F0)" },
          { name: "REV_OUT", lsb: 7, width: 1, desc: "输出位反转 (F0)" },
        ],
      },
    ],
  },
  {
    id: "wwdg",
    name: "WWDG",
    baseAddr: 0x4000_2c00,
    registers: [
      {
        name: "CR",
        addr: 0x4000_2c00,
        desc: "控制寄存器",
        fields: [
          { name: "T", lsb: 0, width: 7, desc: "7 位递减计数值" },
          { name: "WDGA", lsb: 7, width: 1, desc: "窗口看门狗激活位" },
        ],
      },
      {
        name: "CFR",
        addr: 0x4000_2c04,
        desc: "配置寄存器",
        fields: [
          { name: "W", lsb: 0, width: 7, desc: "7 位窗口上限值" },
          { name: "WDGTB", lsb: 7, width: 2, desc: "预分频时基" },
          { name: "EWI", lsb: 9, width: 1, desc: "提前唤醒中断使能" },
        ],
      },
      {
        name: "SR",
        addr: 0x4000_2c08,
        desc: "状态寄存器",
        fields: [{ name: "EWIF", lsb: 0, width: 1, desc: "提前唤醒中断标志" }],
      },
    ],
  },
  {
    id: "i2c2",
    name: "I2C2",
    baseAddr: 0x4000_5800,
    registers: [
      {
        name: "CR1",
        addr: 0x4000_5800,
        desc: "控制寄存器 1",
        fields: [
          { name: "PE", lsb: 0, width: 1, desc: "外设使能" },
          { name: "START", lsb: 8, width: 1, desc: "起始位生成" },
          { name: "STOP", lsb: 9, width: 1, desc: "停止位生成" },
        ],
      },
      {
        name: "CR2",
        addr: 0x4000_5804,
        desc: "控制寄存器 2",
        fields: [
          { name: "FREQ", lsb: 0, width: 6, desc: "外设时钟频率" },
          { name: "ITEVTEN", lsb: 9, width: 1, desc: "事件中断使能" },
        ],
      },
      {
        name: "SR1",
        addr: 0x4000_5814,
        desc: "状态寄存器 1",
        fields: [
          { name: "SB", lsb: 0, width: 1, desc: "起始条件已发送" },
          { name: "ADDR", lsb: 1, width: 1, desc: "地址已发送" },
          { name: "TXE", lsb: 7, width: 1, desc: "数据寄存器空" },
        ],
      },
    ],
  },
];
