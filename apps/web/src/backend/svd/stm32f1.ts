import type { SvdPeripheralGroup } from "./types";
import { STM32_SHARED_GROUPS } from "./stm32Shared";

export const STM32F1_GROUPS: readonly SvdPeripheralGroup[] = [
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
  {
    id: "spi2_f1",
    name: "SPI2",
    baseAddr: 0x4000_3800,
    registers: [
      {
        name: "CR1",
        addr: 0x4000_3800,
        desc: "控制寄存器 1",
        fields: [
          { name: "CPHA", lsb: 0, width: 1, desc: "时钟相位" },
          { name: "CPOL", lsb: 1, width: 1, desc: "时钟极性" },
          { name: "MSTR", lsb: 2, width: 1, desc: "主模式选择" },
          { name: "SPE", lsb: 6, width: 1, desc: "SPI 使能" },
          { name: "DFF", lsb: 11, width: 1, desc: "16 位数据帧格式" },
        ],
      },
      {
        name: "SR",
        addr: 0x4000_3808,
        desc: "状态寄存器",
        fields: [
          { name: "RXNE", lsb: 0, width: 1, desc: "接收缓冲非空" },
          { name: "TXE", lsb: 1, width: 1, desc: "发送缓冲空" },
          { name: "BSY", lsb: 7, width: 1, desc: "总线忙" },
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
    id: "tim4_f1",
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
        desc: "计数器值",
        fields: [{ name: "CNT", lsb: 0, width: 16, desc: "当前计数值" }],
      },
      {
        name: "PSC",
        addr: 0x4000_0828,
        desc: "预分频器",
        fields: [{ name: "PSC", lsb: 0, width: 16, desc: "分频系数 - 1" }],
      },
      {
        name: "ARR",
        addr: 0x4000_082c,
        desc: "自动重载值",
        fields: [{ name: "ARR", lsb: 0, width: 16, desc: "重装载周期" }],
      },
    ],
  },
  {
    id: "tim1_f1",
    name: "TIM1",
    baseAddr: 0x4001_2c00,
    registers: [
      {
        name: "CR1",
        addr: 0x4001_2c00,
        desc: "控制寄存器 1",
        fields: [
          { name: "CEN", lsb: 0, width: 1, desc: "计数器使能" },
          { name: "DIR", lsb: 4, width: 1, desc: "计数方向" },
        ],
      },
      {
        name: "SR",
        addr: 0x4001_2c10,
        desc: "状态寄存器",
        fields: [
          { name: "UIF", lsb: 0, width: 1, desc: "更新中断标志" },
          { name: "CC1IF", lsb: 1, width: 1, desc: "通道 1 比较中断标志" },
        ],
      },
      {
        name: "BDTR",
        addr: 0x4001_2c44,
        desc: "刹车和死区寄存器",
        fields: [{ name: "MOE", lsb: 15, width: 1, desc: "主输出使能" }],
      },
    ],
  },
  {
    id: "adc2_f1",
    name: "ADC2",
    baseAddr: 0x4001_2800,
    registers: [
      {
        name: "SR",
        addr: 0x4001_2800,
        desc: "ADC2 状态寄存器",
        fields: [{ name: "EOC", lsb: 1, width: 1, desc: "转换结束" }],
      },
      {
        name: "CR2",
        addr: 0x4001_2808,
        desc: "ADC2 控制寄存器 2",
        fields: [
          { name: "ADON", lsb: 0, width: 1, desc: "ADC 开关" },
          { name: "SWSTART", lsb: 22, width: 1, desc: "软件启动转换" },
        ],
      },
      {
        name: "DR",
        addr: 0x4001_284c,
        desc: "ADC2 数据寄存器",
        fields: [{ name: "DATA", lsb: 0, width: 16, desc: "12 位采样值" }],
      },
    ],
  },
  {
    id: "can1_f1",
    name: "CAN1",
    baseAddr: 0x4000_6400,
    registers: [
      {
        name: "MCR",
        addr: 0x4000_6400,
        desc: "主控制寄存器",
        fields: [
          { name: "INRQ", lsb: 0, width: 1, desc: "初始化请求" },
          { name: "SLEEP", lsb: 1, width: 1, desc: "睡眠模式请求" },
          { name: "RESET", lsb: 15, width: 1, desc: "软件复位" },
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
          { name: "TXOK0", lsb: 1, width: 1, desc: "邮箱 0 发送成功" },
          { name: "TME0", lsb: 26, width: 1, desc: "邮箱 0 空" },
        ],
      },
      {
        name: "RF0R",
        addr: 0x4000_640c,
        desc: "接收 FIFO 0 寄存器",
        fields: [
          { name: "FMP0", lsb: 0, width: 2, desc: "挂起报文数量" },
          { name: "FULL0", lsb: 3, width: 1, desc: "FIFO 满" },
          { name: "RFOM0", lsb: 5, width: 1, desc: "释放输出邮箱" },
        ],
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
    ],
  },
  {
    id: "bkp_f1",
    name: "BKP",
    baseAddr: 0x4000_6c00,
    registers: [
      {
        name: "DR1",
        addr: 0x4000_6c04,
        desc: "备份数据寄存器 1",
        fields: [{ name: "D", lsb: 0, width: 16, desc: "16 位保持数据" }],
      },
      {
        name: "DR2",
        addr: 0x4000_6c08,
        desc: "备份数据寄存器 2",
        fields: [{ name: "D", lsb: 0, width: 16, desc: "16 位保持数据" }],
      },
    ],
  },
  {
    id: "rtc_f1",
    name: "RTC",
    baseAddr: 0x4000_2800,
    registers: [
      {
        name: "CRH",
        addr: 0x4000_2800,
        desc: "控制寄存器高位",
        fields: [
          { name: "SECIE", lsb: 0, width: 1, desc: "秒中断使能" },
          { name: "ALRIE", lsb: 1, width: 1, desc: "闹钟中断使能" },
        ],
      },
      {
        name: "CRL",
        addr: 0x4000_2804,
        desc: "控制寄存器低位",
        fields: [
          { name: "SECF", lsb: 0, width: 1, desc: "秒标志" },
          { name: "ALRF", lsb: 1, width: 1, desc: "闹钟标志" },
          { name: "RSF", lsb: 3, width: 1, desc: "寄存器同步标志" },
          { name: "RTOFF", lsb: 5, width: 1, desc: "写操作完成" },
        ],
      },
      {
        name: "CNTL",
        addr: 0x4000_281c,
        desc: "计数器低 16 位",
        fields: [{ name: "CNT", lsb: 0, width: 16, desc: "秒计数低位" }],
      },
    ],
  },
  STM32_SHARED_GROUPS[7], // PWR
  STM32_SHARED_GROUPS[8], // CRC
  STM32_SHARED_GROUPS[9], // WWDG
  STM32_SHARED_GROUPS[10], // I2C2
  {
    id: "usb_f1",
    name: "USB",
    baseAddr: 0x4000_5c00,
    registers: [
      {
        name: "CNTR",
        addr: 0x4000_5c40,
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
        addr: 0x4000_5c44,
        desc: "USB 中断状态寄存器",
        fields: [
          { name: "EP_ID", lsb: 0, width: 4, desc: "端点编号" },
          { name: "DIR", lsb: 4, width: 1, desc: "传输方向" },
          { name: "RESET", lsb: 10, width: 1, desc: "USB 复位请求" },
          { name: "CTR", lsb: 15, width: 1, desc: "正确传输标志" },
        ],
      },
    ],
  },
  {
    id: "sdio_f1",
    name: "SDIO",
    baseAddr: 0x4001_8000,
    registers: [
      {
        name: "POWER",
        addr: 0x4001_8000,
        desc: "电源控制寄存器",
        fields: [{ name: "PWRCTRL", lsb: 0, width: 2, desc: "电源开关 (11=上电)" }],
      },
      {
        name: "STA",
        addr: 0x4001_8034,
        desc: "状态寄存器",
        fields: [
          { name: "CMDREND", lsb: 6, width: 1, desc: "命令响应收到" },
          { name: "DATAEND", lsb: 8, width: 1, desc: "数据结束" },
        ],
      },
    ],
  },
  {
    id: "dbgmcu_f1",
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
    id: "flash_f1",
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
  {
    id: "core_debug_f1",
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
];
