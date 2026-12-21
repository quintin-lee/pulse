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
  const v = Math.trunc(value) & 0xff;
  if (hex) {
    return `0x${v.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return `${v}`;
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
