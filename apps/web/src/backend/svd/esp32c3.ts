import type { SvdPeripheralGroup } from "./types";

export const ESP32C3_GROUPS: readonly SvdPeripheralGroup[] = [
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
  {
    id: "gdma_ch0",
    name: "GDMA (Ch0 TX)",
    baseAddr: 0x6003_f000,
    registers: [
      {
        name: "INT_RAW_CH0",
        addr: 0x6003_f000,
        desc: "通道 0 原始中断状态",
        fields: [
          { name: "OUT_DONE", lsb: 2, width: 1, desc: "单描述符发送完成" },
          { name: "OUT_EOF", lsb: 3, width: 1, desc: "EOF 描述符完成" },
          { name: "OUT_TOTAL_EOF", lsb: 8, width: 1, desc: "链表全部发送完成" },
        ],
      },
      {
        name: "OUT_LINK_CH0",
        addr: 0x6003_f080,
        desc: "TX 描述符链表地址与启动",
        fields: [
          { name: "OUTLINK_ADDR", lsb: 0, width: 20, desc: "SRAM 描述符低 20 位地址" },
          { name: "OUTLINK_START", lsb: 29, width: 1, desc: "启动 DMA 链表传输" },
        ],
      },
      {
        name: "OUT_PERI_SEL_CH0",
        addr: 0x6003_f0a0,
        desc: "TX 外设路由选择",
        fields: [{ name: "PERI_OUT_SEL", lsb: 0, width: 6, desc: "0=GPSPI2" }],
      },
    ],
  },
];
