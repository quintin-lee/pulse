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
  requiredCaps?: number;
}

export interface SvdPeripheralGroup {
  id: string;
  name: string;
  baseAddr: number;
  registers: readonly SvdRegisterDesc[];
  requiredCaps?: number;
  requiresExternalBus?: boolean;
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
