import { sanitizeVarName } from "../treeOps";
import type { BlockTargetArch, GeneratedCResult } from "../types";

export class CodeBuilder {
  readonly headers = new Set<string>();
  readonly helpers = new Map<string, string>();
  readonly globals: string[] = [];
  readonly warnings: string[] = [];
  private bodyLines: string[] = [];
  private rawLineToBlock = new Map<number, string>();

  addHeader(header: string): void {
    this.headers.add(header);
  }

  addHelper(key: string, source: string): void {
    if (!this.helpers.has(key)) {
      this.helpers.set(key, source.trimEnd());
    }
  }

  addGlobal(line: string): void {
    this.globals.push(line);
  }

  warn(msg: string): void {
    if (!this.warnings.includes(msg)) {
      this.warnings.push(msg);
    }
  }

  emit(indent: number, text: string, blockId?: string): void {
    const pad = "  ".repeat(Math.max(0, indent));
    const lineIdx = this.bodyLines.length;
    this.bodyLines.push(text.length > 0 ? `${pad}${text}` : "");
    if (blockId) {
      this.rawLineToBlock.set(lineIdx, blockId);
    }
  }

  build(arch: BlockTargetArch, fileName = "blocks_main.c"): GeneratedCResult {
    const out: string[] = [];
    for (const h of this.headers) {
      out.push(`#include ${h}`);
    }
    if (this.headers.size > 0) out.push("");

    for (const g of this.globals) {
      out.push(g);
    }
    if (this.globals.length > 0) out.push("");

    for (const helper of this.helpers.values()) {
      out.push(...helper.split("\n"));
      out.push("");
    }

    const bodyOffset = out.length;
    out.push(...this.bodyLines);

    const lineToBlockId = new Map<number, string>();
    const blockIdToLine = new Map<string, number>();
    for (const [rawIdx, blockId] of this.rawLineToBlock.entries()) {
      const lineNo = bodyOffset + rawIdx + 1;
      lineToBlockId.set(lineNo, blockId);
      if (!blockIdToLine.has(blockId)) {
        blockIdToLine.set(blockId, lineNo);
      }
    }

    return {
      arch,
      fileName,
      code: `${out.join("\n").trimEnd()}\n`,
      lineToBlockId,
      blockIdToLine,
      warnings: [...this.warnings],
    };
  }
}

export function varCIdent(rawName: string): string {
  return `g_${sanitizeVarName(rawName)}`;
}

export function funcCIdent(rawName: string): string {
  return `fn_${sanitizeVarName(rawName)}`;
}

export function escapeCString(input: string): string {
  return input
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
}

export function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.trunc(n) & 0xff));
}

export function formatNumberLiteral(value: number, hex?: boolean): string {
  const t = Math.trunc(value);
  if (hex) {
    const u16 = t & 0xffff;
    return u16 > 0xff
      ? `0x${u16.toString(16).toUpperCase().padStart(4, "0")}`
      : `0x${u16.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  const i16 = ((t + 0x8000) & 0xffff) - 0x8000;
  return i16 < 0 ? `(${i16})` : `${i16}`;
}

export interface Mcs51Pin {
  port: 0 | 1 | 2 | 3;
  bit: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
  sfrName: "P0" | "P1" | "P2" | "P3";
  sfrAddr: number;
  bitAddr: number;
}

const MCS51_PORT_ADDR: readonly number[] = [0x80, 0x90, 0xa0, 0xb0];

export function parseMcs51Port(port: string): {
  port: 0 | 1 | 2 | 3;
  sfrName: "P0" | "P1" | "P2" | "P3";
  sfrAddr: number;
} | null {
  const m = /^P([0-3])$/i.exec(port.trim());
  if (!m) return null;
  const p = Number(m[1]) as 0 | 1 | 2 | 3;
  return {
    port: p,
    sfrName: `P${p}` as "P0" | "P1" | "P2" | "P3",
    sfrAddr: MCS51_PORT_ADDR[p],
  };
}

export function parseMcs51Pin(pin: string): Mcs51Pin | null {
  const m = /^P([0-3])\.([0-7])$/i.exec(pin.trim());
  if (!m) return null;
  const port = Number(m[1]) as 0 | 1 | 2 | 3;
  const bit = Number(m[2]) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
  const sfrAddr = MCS51_PORT_ADDR[port];
  return {
    port,
    bit,
    sfrName: `P${port}` as "P0" | "P1" | "P2" | "P3",
    sfrAddr,
    bitAddr: sfrAddr + bit,
  };
}

export interface Stm32Pin {
  portLetter: string;
  portIdx: number;
  bit: number;
}

export function parseStm32Pin(pin: string): Stm32Pin | null {
  const m = /^P([A-I])(\d{1,2})$/i.exec(pin.trim());
  if (!m) return null;
  const portLetter = m[1].toUpperCase();
  const bit = Number(m[2]);
  if (bit < 0 || bit > 15) return null;
  return {
    portLetter,
    portIdx: portLetter.charCodeAt(0) - 65,
    bit,
  };
}

export function parseStm32Port(port: string): { portLetter: string; portIdx: number } | null {
  const m = /^P([A-I])$/i.exec(port.trim());
  if (!m) return null;
  const portLetter = m[1].toUpperCase();
  return {
    portLetter,
    portIdx: portLetter.charCodeAt(0) - 65,
  };
}

export function parseEsp32Pin(pin: string): number | null {
  const m = /^GPIO(\d{1,2})$/i.exec(pin.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (n < 0 || n > 48) return null;
  return n;
}

export interface Ds1302RegSpec {
  readCmd: number;
  mask: number;
  bcd: boolean;
}

export const DS1302_FIELD_REGS: Record<
  "hour" | "minute" | "second" | "year" | "month" | "day" | "weekday",
  Ds1302RegSpec
> = {
  second: { readCmd: 0x81, mask: 0x7f, bcd: true },
  minute: { readCmd: 0x83, mask: 0x7f, bcd: true },
  hour: { readCmd: 0x85, mask: 0x3f, bcd: true },
  day: { readCmd: 0x87, mask: 0x3f, bcd: true },
  month: { readCmd: 0x89, mask: 0x1f, bcd: true },
  weekday: { readCmd: 0x8b, mask: 0x07, bcd: false },
  year: { readCmd: 0x8d, mask: 0xff, bcd: true },
};

/** 5×7 单色点阵字模（覆盖 ASCII 0x20 ' ' .. 0x5F '_'，共 64 字符；小写字母渲染时折叠为大写） */
export const OLED_FONT_5X7_C = `static const uint8_t PULSE_FONT5X7[64][5] = {
  {0x00,0x00,0x00,0x00,0x00},{0x00,0x00,0x5F,0x00,0x00},{0x00,0x07,0x00,0x07,0x00},{0x14,0x7F,0x14,0x7F,0x14},
  {0x24,0x2A,0x7F,0x2A,0x12},{0x23,0x13,0x08,0x64,0x62},{0x36,0x49,0x55,0x22,0x50},{0x00,0x05,0x03,0x00,0x00},
  {0x00,0x1C,0x22,0x41,0x00},{0x00,0x41,0x22,0x1C,0x00},{0x14,0x08,0x3E,0x08,0x14},{0x08,0x08,0x3E,0x08,0x08},
  {0x00,0x50,0x30,0x00,0x00},{0x08,0x08,0x08,0x08,0x08},{0x00,0x60,0x60,0x00,0x00},{0x20,0x10,0x08,0x04,0x02},
  {0x3E,0x51,0x49,0x45,0x3E},{0x00,0x42,0x7F,0x40,0x00},{0x42,0x61,0x51,0x49,0x46},{0x21,0x41,0x45,0x4B,0x31},
  {0x18,0x14,0x12,0x7F,0x10},{0x27,0x45,0x45,0x45,0x39},{0x3C,0x4A,0x49,0x49,0x30},{0x01,0x71,0x09,0x05,0x03},
  {0x36,0x49,0x49,0x49,0x36},{0x06,0x49,0x49,0x29,0x1E},{0x00,0x36,0x36,0x00,0x00},{0x00,0x56,0x36,0x00,0x00},
  {0x08,0x14,0x22,0x41,0x00},{0x14,0x14,0x14,0x14,0x14},{0x00,0x41,0x22,0x14,0x08},{0x02,0x01,0x51,0x09,0x06},
  {0x32,0x49,0x79,0x41,0x3E},{0x7E,0x11,0x11,0x11,0x7E},{0x7F,0x49,0x49,0x49,0x36},{0x3E,0x41,0x41,0x41,0x22},
  {0x7F,0x41,0x41,0x22,0x1C},{0x7F,0x49,0x49,0x49,0x41},{0x7F,0x09,0x09,0x09,0x01},{0x3E,0x41,0x49,0x49,0x7A},
  {0x7F,0x08,0x08,0x08,0x7F},{0x00,0x41,0x7F,0x41,0x00},{0x20,0x40,0x41,0x3F,0x01},{0x7F,0x08,0x14,0x22,0x41},
  {0x7F,0x40,0x40,0x40,0x40},{0x7F,0x02,0x0C,0x02,0x7F},{0x7F,0x04,0x08,0x10,0x7F},{0x3E,0x41,0x41,0x41,0x3E},
  {0x7F,0x09,0x09,0x09,0x06},{0x3E,0x41,0x51,0x21,0x5E},{0x7F,0x09,0x19,0x29,0x46},{0x46,0x49,0x49,0x49,0x31},
  {0x01,0x01,0x7F,0x01,0x01},{0x3F,0x40,0x40,0x40,0x3F},{0x1F,0x20,0x40,0x20,0x1F},{0x3F,0x40,0x38,0x40,0x3F},
  {0x63,0x14,0x08,0x14,0x63},{0x07,0x08,0x70,0x08,0x07},{0x61,0x51,0x49,0x45,0x43},{0x00,0x7F,0x41,0x41,0x00},
  {0x02,0x04,0x08,0x10,0x20},{0x00,0x41,0x41,0x7F,0x00},{0x04,0x02,0x01,0x02,0x04},{0x40,0x40,0x40,0x40,0x40}
};`;
