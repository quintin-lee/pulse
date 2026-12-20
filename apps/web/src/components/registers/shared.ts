import type { CpuSnapshot } from "../../backend/index";

/** SFR 偏移（addr - 0x80） */
export const SFR = {
  SP: 1,
  DPL: 2,
  DPH: 3,
  PCON: 7,
  TCON: 8,
  TMOD: 9,
  TL0: 0x0a,
  TL1: 0x0b,
  TH0: 0x0c,
  TH1: 0x0d,
  SCON: 0x18,
  SBUF: 0x19,
  IE: 0x28,
  IP: 0x38,
  T2CON: 0x48,
  RCAP2L: 0x4a,
  RCAP2H: 0x4b,
  TL2: 0x4c,
  TH2: 0x4d,
  PSW: 0x50,
  ACC: 0x60,
  B: 0x70,
} as const;

export interface SfrWatchItem {
  name: string;
  off: number;
  editable: boolean;
}

/** 默认核心 SFR 监视列表（profile 未就绪时回退使用） */
export const DEFAULT_SFR_WATCH: SfrWatchItem[] = [
  { name: "SP", off: SFR.SP, editable: true },
  { name: "PCON", off: SFR.PCON, editable: true },
  { name: "TMOD", off: SFR.TMOD, editable: true },
  { name: "TCON", off: SFR.TCON, editable: true },
  { name: "TH0", off: SFR.TH0, editable: true },
  { name: "TL0", off: SFR.TL0, editable: true },
  { name: "TH1", off: SFR.TH1, editable: true },
  { name: "TL1", off: SFR.TL1, editable: true },
  { name: "SCON", off: SFR.SCON, editable: true },
  { name: "IE", off: SFR.IE, editable: true },
  { name: "IP", off: SFR.IP, editable: true },
  { name: "T2CON", off: SFR.T2CON, editable: true },
  { name: "RCAP2H", off: SFR.RCAP2H, editable: true },
  { name: "RCAP2L", off: SFR.RCAP2L, editable: true },
  { name: "TH2", off: SFR.TH2, editable: true },
  { name: "TL2", off: SFR.TL2, editable: true },
];

export type RegEditHandler = (label: string, write: (v: number) => void, maxVal?: number) => void;

/** 把 snapshot 扁平化成 key -> 数值 的监视字典（用于变化高亮对比） */
export function flattenKeys(
  snap: CpuSnapshot,
  sfrWatch: readonly SfrWatchItem[],
): Record<string, number> {
  if (snap.armCm) {
    const out: Record<string, number> = {
      PC: snap.pc,
      xPSR: snap.armCm.xpsr,
      MSP: snap.armCm.msp,
      PSP: snap.armCm.psp,
      PRIMASK: snap.armCm.primask,
    };
    for (let i = 0; i < 16; i++) out[`R${i}`] = snap.armCm.r[i] ?? 0;
    if (snap.armFpu) {
      out.FPSCR = snap.armFpu.fpscr;
      out.FPCCR = snap.armFpu.fpccr;
      for (let i = 0; i < 32; i++) out[`S${i}`] = snap.armFpu.s[i] ?? 0;
    }
    if (snap.gpio) {
      for (let i = 0; i < snap.gpio.levels.length; i++) out[`GPIO${i}`] = snap.gpio.levels[i] ?? 0;
    }
    return out;
  }
  if (snap.riscv32) {
    const out: Record<string, number> = {
      PC: snap.pc,
      mstatus: snap.riscv32.mstatus,
      mcause: snap.riscv32.mcause,
      mepc: snap.riscv32.mepc,
    };
    for (let i = 0; i < 32; i++) out[`x${i}`] = snap.riscv32.x[i] ?? 0;
    return out;
  }
  if (snap.xtensa) {
    const out: Record<string, number> = {
      PC: snap.pc,
      PS: snap.xtensa.ps,
      SAR: snap.xtensa.sar,
    };
    for (let i = 0; i < 16; i++) out[`A${i}`] = snap.xtensa.a[i] ?? 0;
    return out;
  }
  if (snap.sfr.length < 128 || snap.iram.length < 256) {
    return { PC: snap.pc };
  }
  const psw = snap.sfr[SFR.PSW];
  const rs = (psw >> 3) & 0x03;
  const base = rs * 8;
  const out: Record<string, number> = {
    PC: snap.pc,
    A: snap.sfr[SFR.ACC],
    B: snap.sfr[SFR.B],
    DPH: snap.sfr[SFR.DPH],
    DPL: snap.sfr[SFR.DPL],
    PSW: psw,
    P0P: snap.pins[0],
    P1P: snap.pins[1],
    P2P: snap.pins[2],
    P3P: snap.pins[3],
    P0L: snap.latches[0],
    P1L: snap.latches[1],
    P2L: snap.latches[2],
    P3L: snap.latches[3],
  };
  for (let i = 0; i < 8; i++) out[`R${i}`] = snap.iram[base + i];
  for (const w of sfrWatch) out[w.name] = snap.sfr[w.off];
  return out;
}

/** 8 位二进制显示（bit7..bit0） */
export function bits8(v: number): string {
  let s = "";
  for (let b = 7; b >= 0; b--) s += (v >> b) & 1;
  return s;
}

export const hex = (v: number, len = 2) =>
  "0x" + v.toString(16).toUpperCase().padStart(len, "0");

const _f32Buf = new ArrayBuffer(4);
const _f32View = new DataView(_f32Buf);
export function formatF32Bits(bits: number): string {
  _f32View.setUint32(0, bits >>> 0, true);
  const v = _f32View.getFloat32(0, true);
  if (!Number.isFinite(v)) return Number.isNaN(v) ? "NaN" : v > 0 ? "+Inf" : "-Inf";
  if (v === 0) return Object.is(v, -0) ? "-0.0" : "0.0";
  const abs = Math.abs(v);
  if (abs >= 1e6 || abs < 1e-4) return v.toExponential(3);
  return Number(v.toPrecision(6)).toString();
}

export const FPU_ROUND_MODES = ["RN", "RP", "RM", "RZ"] as const;
