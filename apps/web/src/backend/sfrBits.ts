import type { McuProfileInfo } from "./mcu";

export interface SfrBitDesc {
  bit: number;
  name: string;
  desc: string;
  writable?: boolean;
}

export interface SfrBitSchema {
  name: string;
  addr: number;
  title: string;
  bits: SfrBitDesc[];
  decodeSummary: (val: number, profile?: McuProfileInfo | null) => string;
}

const DECODABLE_ORDER = [
  "TMOD",
  "TCON",
  "IE",
  "IP",
  "IPH",
  "SCON",
  "PCON",
  "T2CON",
  "AUXR",
  "AUXR1",
  "WDT_CONTR",
  "PSW",
] as const;

const TIMER_MODES = ["Mode0(13位)", "Mode1(16位)", "Mode2(8位自动重载)", "Mode3(双8位)"] as const;
const UART_MODES = ["Mode0(移位寄存器)", "Mode1(8位可变波特率)", "Mode2(9位固定波特率)", "Mode3(9位可变波特率)"] as const;

function hex2(v: number): string {
  return `0x${(v & 0xff).toString(16).toUpperCase().padStart(2, "0")}`;
}

export function getSfrBitSchema(
  sfrName: string,
  profile?: McuProfileInfo | null,
): SfrBitSchema | null {
  const hasTimer2 = profile?.features.hasTimer2 ?? true;
  const hasAuxr = profile?.features.hasAuxr ?? true;
  const has1tTimers = profile?.features.has1tTimers ?? false;
  const hasDualDptr = profile?.features.hasDualDptr ?? true;
  const hasWdt = profile?.features.hasWdt ?? true;

  switch (sfrName) {
    case "PSW":
      return {
        name: "PSW",
        addr: 0xd0,
        title: "程序状态字",
        bits: [
          { bit: 7, name: "CY", desc: "进位/借位标志", writable: true },
          { bit: 6, name: "AC", desc: "辅助进位标志 (BCD)", writable: true },
          { bit: 5, name: "F0", desc: "用户自定义标志位 0", writable: true },
          { bit: 4, name: "RS1", desc: "工作寄存器组选择高位", writable: true },
          { bit: 3, name: "RS0", desc: "工作寄存器组选择低位", writable: true },
          { bit: 2, name: "OV", desc: "有符号溢出标志", writable: true },
          { bit: 1, name: "-", desc: "保留位", writable: false },
          { bit: 0, name: "P", desc: "累加器 A 奇偶标志 (只读)", writable: false },
        ],
        decodeSummary: (val) => {
          const rs = (val >> 3) & 0x03;
          const active = ["CY", "AC", "F0", "OV", "P"].filter((_, idx) => {
            const bit = [7, 6, 5, 2, 0][idx];
            return ((val >> bit) & 1) !== 0;
          });
          return `寄存器组 R${rs} (0x${(rs * 8).toString(16).toUpperCase().padStart(2, "0")}) · 置位: ${active.length > 0 ? active.join(", ") : "无"}`;
        },
      };

    case "IE":
      return {
        name: "IE",
        addr: 0xa8,
        title: "中断允许寄存器",
        bits: [
          { bit: 7, name: "EA", desc: "全局中断总开关 (1=允许)", writable: true },
          { bit: 6, name: "-", desc: "保留位", writable: false },
          hasTimer2
            ? { bit: 5, name: "ET2", desc: "Timer 2 溢出/捕获中断允许", writable: true }
            : { bit: 5, name: "-", desc: "保留位 (当前 MCU 无 Timer 2)", writable: false },
          { bit: 4, name: "ES", desc: "串口 UART 中断允许", writable: true },
          { bit: 3, name: "ET1", desc: "Timer 1 溢出中断允许", writable: true },
          { bit: 2, name: "EX1", desc: "外部中断 INT1 允许", writable: true },
          { bit: 1, name: "ET0", desc: "Timer 0 溢出中断允许", writable: true },
          { bit: 0, name: "EX0", desc: "外部中断 INT0 允许", writable: true },
        ],
        decodeSummary: (val) => {
          const ea = (val & 0x80) !== 0;
          const list: string[] = [];
          if (hasTimer2 && (val & 0x20)) list.push("ET2");
          if (val & 0x10) list.push("ES");
          if (val & 0x08) list.push("ET1");
          if (val & 0x04) list.push("EX1");
          if (val & 0x02) list.push("ET0");
          if (val & 0x01) list.push("EX0");
          const sources = list.length > 0 ? list.join(", ") : "无中断源使能";
          return ea ? `全局开 (EA=1) · ${sources}` : `全局屏蔽 (EA=0) · 待使能: ${sources}`;
        },
      };

    case "IP":
      return {
        name: "IP",
        addr: 0xb8,
        title: "中断优先级寄存器",
        bits: [
          { bit: 7, name: "-", desc: "保留位", writable: false },
          { bit: 6, name: "-", desc: "保留位", writable: false },
          hasTimer2
            ? { bit: 5, name: "PT2", desc: "Timer 2 高优先级", writable: true }
            : { bit: 5, name: "-", desc: "保留位 (当前 MCU 无 Timer 2)", writable: false },
          { bit: 4, name: "PS", desc: "串口 UART 高优先级", writable: true },
          { bit: 3, name: "PT1", desc: "Timer 1 高优先级", writable: true },
          { bit: 2, name: "PX1", desc: "外部中断 INT1 高优先级", writable: true },
          { bit: 1, name: "PT0", desc: "Timer 0 高优先级", writable: true },
          { bit: 0, name: "PX0", desc: "外部中断 INT0 高优先级", writable: true },
        ],
        decodeSummary: (val) => {
          const hi: string[] = [];
          if (hasTimer2 && (val & 0x20)) hi.push("PT2");
          if (val & 0x10) hi.push("PS");
          if (val & 0x08) hi.push("PT1");
          if (val & 0x04) hi.push("PX1");
          if (val & 0x02) hi.push("PT0");
          if (val & 0x01) hi.push("PX0");
          return hi.length > 0 ? `高优先级中断: ${hi.join(", ")}` : "全部中断为默认低优先级";
        },
      };

    case "IPH":
      if (!hasAuxr) return null;
      return {
        name: "IPH",
        addr: 0xb7,
        title: "中断优先级高位寄存器 (STC 4级)",
        bits: [
          { bit: 7, name: "-", desc: "保留位", writable: false },
          { bit: 6, name: "-", desc: "保留位", writable: false },
          hasTimer2
            ? { bit: 5, name: "PT2H", desc: "Timer 2 优先级高位", writable: true }
            : { bit: 5, name: "-", desc: "保留位", writable: false },
          { bit: 4, name: "PSH", desc: "串口 UART 优先级高位", writable: true },
          { bit: 3, name: "PT1H", desc: "Timer 1 优先级高位", writable: true },
          { bit: 2, name: "PX1H", desc: "外部中断 INT1 优先级高位", writable: true },
          { bit: 1, name: "PT0H", desc: "Timer 0 优先级高位", writable: true },
          { bit: 0, name: "PX0H", desc: "外部中断 INT0 优先级高位", writable: true },
        ],
        decodeSummary: (val) => {
          const hi: string[] = [];
          if (hasTimer2 && (val & 0x20)) hi.push("PT2H");
          if (val & 0x10) hi.push("PSH");
          if (val & 0x08) hi.push("PT1H");
          if (val & 0x04) hi.push("PX1H");
          if (val & 0x02) hi.push("PT0H");
          if (val & 0x01) hi.push("PX0H");
          return hi.length > 0
            ? `高优先级扩展位 (级2/3): ${hi.join(", ")}`
            : "未启用高优先级扩展位 (与 IP 组成 4 级)";
        },
      };

    case "TCON":
      return {
        name: "TCON",
        addr: 0x88,
        title: "定时器/外部中断控制",
        bits: [
          { bit: 7, name: "TF1", desc: "Timer 1 溢出标志", writable: true },
          { bit: 6, name: "TR1", desc: "Timer 1 运行控制 (1=启动)", writable: true },
          { bit: 5, name: "TF0", desc: "Timer 0 溢出标志", writable: true },
          { bit: 4, name: "TR0", desc: "Timer 0 运行控制 (1=启动)", writable: true },
          { bit: 3, name: "IE1", desc: "INT1 中断请求标志", writable: true },
          { bit: 2, name: "IT1", desc: "INT1 触发方式 (1=下降沿, 0=低电平)", writable: true },
          { bit: 1, name: "IE0", desc: "INT0 中断请求标志", writable: true },
          { bit: 0, name: "IT0", desc: "INT0 触发方式 (1=下降沿, 0=低电平)", writable: true },
        ],
        decodeSummary: (val) => {
          const tr0 = (val & 0x10) !== 0 ? "运行" : "停止";
          const tr1 = (val & 0x40) !== 0 ? "运行" : "停止";
          const it0 = (val & 0x01) !== 0 ? "下降沿" : "低电平";
          const it1 = (val & 0x04) !== 0 ? "下降沿" : "低电平";
          return `T0:${tr0} · T1:${tr1} · INT0:${it0} · INT1:${it1}`;
        },
      };

    case "TMOD":
      return {
        name: "TMOD",
        addr: 0x89,
        title: "定时器工作方式寄存器",
        bits: [
          { bit: 7, name: "T1.G", desc: "T1 GATE 门控位 (1=受 INT1 引脚门控)", writable: true },
          { bit: 6, name: "T1.C/T", desc: "T1 功能选择 (0=定时器, 1=计数器)", writable: true },
          { bit: 5, name: "T1.M1", desc: "T1 模式选择高位", writable: true },
          { bit: 4, name: "T1.M0", desc: "T1 模式选择低位", writable: true },
          { bit: 3, name: "T0.G", desc: "T0 GATE 门控位 (1=受 INT0 引脚门控)", writable: true },
          { bit: 2, name: "T0.C/T", desc: "T0 功能选择 (0=定时器, 1=计数器)", writable: true },
          { bit: 1, name: "T0.M1", desc: "T0 模式选择高位", writable: true },
          { bit: 0, name: "T0.M0", desc: "T0 模式选择低位", writable: true },
        ],
        decodeSummary: (val) => {
          const m0 = val & 0x03;
          const m1 = (val >> 4) & 0x03;
          const c0 = (val & 0x04) !== 0 ? "计数" : "定时";
          const c1 = (val & 0x40) !== 0 ? "计数" : "定时";
          return `T0: ${TIMER_MODES[m0]} ${c0} | T1: ${TIMER_MODES[m1]} ${c1}`;
        },
      };

    case "SCON":
      return {
        name: "SCON",
        addr: 0x98,
        title: "串口控制寄存器",
        bits: [
          { bit: 7, name: "SM0", desc: "串口方式选择高位", writable: true },
          { bit: 6, name: "SM1", desc: "串口方式选择低位", writable: true },
          { bit: 5, name: "SM2", desc: "多机通信控制位", writable: true },
          { bit: 4, name: "REN", desc: "允许串口接收 (1=开启 RX)", writable: true },
          { bit: 3, name: "TB8", desc: "发送的第9位数据", writable: true },
          { bit: 2, name: "RB8", desc: "接收到的第9位数据", writable: true },
          { bit: 1, name: "TI", desc: "发送中断请求标志 (需软件清零)", writable: true },
          { bit: 0, name: "RI", desc: "接收中断请求标志 (需软件清零)", writable: true },
        ],
        decodeSummary: (val) => {
          const mode = (val >> 6) & 0x03;
          const ren = (val & 0x10) !== 0 ? "RX允许" : "RX禁用";
          const flags = [val & 0x02 ? "TI=1" : "", val & 0x01 ? "RI=1" : ""].filter(Boolean);
          return `${UART_MODES[mode]} · ${ren}${flags.length > 0 ? ` · ${flags.join(" ")}` : ""}`;
        },
      };

    case "PCON":
      return {
        name: "PCON",
        addr: 0x87,
        title: "电源及波特率控制",
        bits: [
          { bit: 7, name: "SMOD", desc: "串口波特率倍增位 (1=波特率翻倍)", writable: true },
          { bit: 6, name: "SMOD0", desc: "帧错误检测/SCON.7 切换位", writable: true },
          { bit: 5, name: "-", desc: "保留位", writable: false },
          { bit: 4, name: "POF", desc: "上电复位标志", writable: true },
          { bit: 3, name: "GF1", desc: "通用标志位 1", writable: true },
          { bit: 2, name: "GF0", desc: "通用标志位 0", writable: true },
          { bit: 1, name: "PD", desc: "掉电模式控制位", writable: true },
          { bit: 0, name: "IDL", desc: "空闲模式控制位", writable: true },
        ],
        decodeSummary: (val) => {
          const tags: string[] = [];
          tags.push((val & 0x80) !== 0 ? "SMOD=1 (波特率×2)" : "SMOD=0 (正常波特率)");
          if (val & 0x02) tags.push("PD掉电");
          if (val & 0x01) tags.push("IDL空闲");
          return tags.join(" · ");
        },
      };

    case "T2CON":
      if (!hasTimer2) return null;
      return {
        name: "T2CON",
        addr: 0xc8,
        title: "Timer 2 控制寄存器",
        bits: [
          { bit: 7, name: "TF2", desc: "Timer 2 溢出标志", writable: true },
          { bit: 6, name: "EXF2", desc: "Timer 2 外部标志", writable: true },
          { bit: 5, name: "RCLK", desc: "串口接收时钟选择 (1=Timer 2)", writable: true },
          { bit: 4, name: "TCLK", desc: "串口发送时钟选择 (1=Timer 2)", writable: true },
          { bit: 3, name: "EXEN2", desc: "Timer 2 外部使能 (T2EX 脚)", writable: true },
          { bit: 2, name: "TR2", desc: "Timer 2 运行控制 (1=启动)", writable: true },
          { bit: 1, name: "C/T2", desc: "0=内部时钟, 1=P1.0/T2 外部计数", writable: true },
          { bit: 0, name: "CP/RL2", desc: "0=16位自动重载, 1=16位捕获", writable: true },
        ],
        decodeSummary: (val) => {
          const tr2 = (val & 0x04) !== 0 ? "TR2运行" : "TR2停止";
          const baud = (val & 0x30) !== 0 ? "UART波特率发生器" : (val & 0x01) !== 0 ? "16位捕获模式" : "16位自动重载";
          return `${tr2} · ${baud}`;
        },
      };

    case "AUXR":
      if (!hasAuxr) return null;
      if (has1tTimers) {
        return {
          name: "AUXR",
          addr: 0x8e,
          title: "STC12 辅助寄存器 (1T/12T 分频与 XRAM)",
          bits: [
            { bit: 7, name: "T0x12", desc: "Timer 0 时钟速度 (0=12T兼容, 1=1T不分频)", writable: true },
            { bit: 6, name: "T1x12", desc: "Timer 1 时钟速度 (0=12T兼容, 1=1T不分频)", writable: true },
            { bit: 5, name: "M0x6", desc: "UART Mode0 速度 (0=Fosc/12, 1=Fosc/2)", writable: true },
            { bit: 4, name: "BRTR", desc: "独立波特率发生器允许", writable: true },
            { bit: 3, name: "S2SMOD", desc: "串口2波特率倍增", writable: true },
            { bit: 2, name: "BRTx12", desc: "独立波特率发生器 1T/12T 选择", writable: true },
            { bit: 1, name: "EXTRAM", desc: "内部扩展 XRAM 开关 (0=启用, 1=禁用)", writable: true },
            { bit: 0, name: "S1BRS", desc: "串口1独立波特率发生器选择", writable: true },
          ],
          decodeSummary: (val) => {
            const t0 = (val & 0x80) !== 0 ? "1T" : "12T";
            const t1 = (val & 0x40) !== 0 ? "1T" : "12T";
            const xram = (val & 0x02) !== 0 ? "内部XRAM禁用" : "内部XRAM启用";
            return `T0:${t0} · T1:${t1} · ${xram}`;
          },
        };
      }
      return {
        name: "AUXR",
        addr: 0x8e,
        title: "STC89 辅助寄存器",
        bits: [
          { bit: 7, name: "-", desc: "保留位", writable: false },
          { bit: 6, name: "-", desc: "保留位", writable: false },
          { bit: 5, name: "-", desc: "保留位", writable: false },
          { bit: 4, name: "-", desc: "保留位", writable: false },
          { bit: 3, name: "-", desc: "保留位", writable: false },
          { bit: 2, name: "-", desc: "保留位", writable: false },
          { bit: 1, name: "EXTRAM", desc: "内部扩展 XRAM 控制 (0=启用, 1=禁用)", writable: true },
          { bit: 0, name: "ALEOFF", desc: "关闭 ALE 引脚输出以降低 EMI", writable: true },
        ],
        decodeSummary: (val) =>
          `${(val & 0x02) !== 0 ? "内部XRAM禁用" : "内部XRAM启用"} · ALE:${(val & 0x01) !== 0 ? "关闭" : "正常"}`,
      };

    case "AUXR1":
      if (!hasDualDptr) return null;
      return {
        name: "AUXR1",
        addr: 0xa2,
        title: "双 DPTR 指针切换寄存器",
        bits: [
          { bit: 7, name: "-", desc: "保留位", writable: false },
          { bit: 6, name: "-", desc: "保留位", writable: false },
          { bit: 5, name: "-", desc: "保留位", writable: false },
          { bit: 4, name: "-", desc: "保留位", writable: false },
          { bit: 3, name: "GF2", desc: "通用标志位 2", writable: true },
          { bit: 2, name: "-", desc: "保留位", writable: false },
          { bit: 1, name: "-", desc: "保留位", writable: false },
          { bit: 0, name: "DPS", desc: "当前 DPTR 选择 (0=DPTR0, 1=DPTR1)", writable: true },
        ],
        decodeSummary: (val) => `当前活动数据指针: DPTR${val & 0x01} (${hex2(val)})`,
      };

    case "WDT_CONTR": {
      if (!hasWdt) return null;
      const resolvedAddr =
        profile?.sfrs.find((s) => s.name === "WDT_CONTR")?.addr ?? 0xe1;
      return {
        name: "WDT_CONTR",
        addr: resolvedAddr,
        title: `看门狗控制 (${hex2(resolvedAddr)})`,
        bits: [
          { bit: 7, name: "WDT_F", desc: "看门狗溢出复位标志 (硬件置1，软件写0清除)", writable: true },
          { bit: 6, name: "-", desc: "保留位", writable: false },
          { bit: 5, name: "EN_WDT", desc: "使能看门狗 (1=开启)", writable: true },
          { bit: 4, name: "CLR_WDT", desc: "写 1 喂狗清零计数器", writable: true },
          { bit: 3, name: "IDLE_WDT", desc: "空闲模式下是否继续计数", writable: true },
          { bit: 2, name: "PS2", desc: "预分频系数 bit2", writable: true },
          { bit: 1, name: "PS1", desc: "预分频系数 bit1", writable: true },
          { bit: 0, name: "PS0", desc: "预分频系数 bit0", writable: true },
        ],
        decodeSummary: (val) => {
          const on = (val & 0x20) !== 0;
          const flag = (val & 0x80) !== 0;
          const div = 1 << ((val & 0x07) + 1);
          return `看门狗${on ? "已启用" : "未启用"} · 预分频 1:${div}${flag ? " · WDT复位标志置位" : ""}`;
        },
      };
    }

    default:
      return null;
  }
}

export function getDecodableSfrNames(profile?: McuProfileInfo | null): string[] {
  return DECODABLE_ORDER.filter((name) => getSfrBitSchema(name, profile) !== null);
}
