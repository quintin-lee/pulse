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
];
