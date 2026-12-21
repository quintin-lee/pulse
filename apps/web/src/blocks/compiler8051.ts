import {
  resolveDeviceOrFallback,
  type BoardBlockContext,
} from "./boardContext";
import { DS1302_FIELD_REGS, parseMcs51Pin, parseMcs51Port } from "./codegen/common";
import { collectVarNames, sanitizeVarName } from "./treeOps";
import { BUZZER_NOTE_FREQ, type BlockNode, type BlockProgram, type ExprNode } from "./types";

export type DirectCompileResult =
  | {
      ok: true;
      hex: string;
      cdb: string;
      romBytes: number;
      warnings: string[];
      varAddrs: ReadonlyMap<string, number>;
    }
  | {
      ok: false;
      error: string;
    };

const SFR_ACC = 0xe0;
const SFR_B = 0xf0;
const SFR_SP = 0x81;
const SFR_TMOD = 0x89;
const SFR_TL1 = 0x8b;
const SFR_TH1 = 0x8d;
const SFR_SCON = 0x98;
const SFR_SBUF = 0x99;
const BIT_TR1 = 0x8e;
const BIT_RI = 0x98;
const BIT_TI = 0x99;
const IRAM_RNG_SEED = 0x2e;
const IRAM_ENC_PREV = 0x2f;

interface Fixup {
  pos: number;
  label: string;
  kind: "abs16" | "rel8";
}

/** 轻量 8051 符号汇编器（支持 16 位绝对重定位与短跳校验） */
class Asm8051 {
  readonly bytes: number[] = [];
  private labels = new Map<string, number>();
  private fixups: Fixup[] = [];
  private lblSeq = 0;

  get pc(): number {
    return this.bytes.length;
  }

  newLabel(prefix = "L"): string {
    return `${prefix}_${this.lblSeq++}`;
  }

  label(name: string): void {
    this.labels.set(name, this.bytes.length);
  }

  getLabel(name: string): number {
    const pos = this.labels.get(name);
    if (pos === undefined) {
      throw new Error(`内部汇编错误：未定义标签 ${name}`);
    }
    return pos;
  }

  emit(...ops: number[]): void {
    for (const b of ops) {
      this.bytes.push(b & 0xff);
    }
  }

  emitBytes(data: readonly number[]): void {
    for (const b of data) {
      this.bytes.push(b & 0xff);
    }
  }

  emitCString(text: string): void {
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      this.bytes.push(code <= 0x7f ? code : 0x3f);
    }
    this.bytes.push(0x00);
  }

  private emitAbs16Ref(label: string): void {
    this.fixups.push({ pos: this.bytes.length, label, kind: "abs16" });
    this.emit(0x00, 0x00);
  }

  ljmp(label: string): void {
    this.emit(0x02);
    this.emitAbs16Ref(label);
  }

  lcall(label: string): void {
    this.emit(0x12);
    this.emitAbs16Ref(label);
  }

  movDptrLabel(label: string): void {
    this.emit(0x90);
    this.emitAbs16Ref(label);
  }

  sjmp(label: string): void {
    this.emit(0x80);
    this.fixups.push({ pos: this.bytes.length, label, kind: "rel8" });
    this.emit(0x00);
  }

  djnzR2(label: string): void {
    this.emit(0xda);
    this.fixups.push({ pos: this.bytes.length, label, kind: "rel8" });
    this.emit(0x00);
  }

  djnzDirect(addr: number, label: string): void {
    this.emit(0xd5, addr & 0xff);
    this.fixups.push({ pos: this.bytes.length, label, kind: "rel8" });
    this.emit(0x00);
  }

  /** 安全长跳：A == 0 时跳转到 label（避免 8 位 JZ 相对跳转溢出） */
  jzLong(label: string): void {
    // JNZ +3 ; LJMP label
    this.emit(0x70, 0x03);
    this.ljmp(label);
  }

  /** 安全长跳：A != 0 时跳转到 label（避免 8 位 JNZ 相对跳转溢出） */
  jnzLong(label: string): void {
    // JZ +3 ; LJMP label
    this.emit(0x60, 0x03);
    this.ljmp(label);
  }

  /** 安全长跳：(B:A) == 0 时跳转到 label */
  jz16Long(label: string): void {
    this.emit(0x45, SFR_B); // ORL A, B
    this.jzLong(label);
  }

  /** 安全长跳：(B:A) != 0 时跳转到 label */
  jnz16Long(label: string): void {
    this.emit(0x45, SFR_B); // ORL A, B
    this.jnzLong(label);
  }

  resolve(): void {
    for (const fx of this.fixups) {
      const target = this.labels.get(fx.label);
      if (target === undefined) {
        throw new Error(`内部汇编错误：未定义标签 ${fx.label}`);
      }
      if (fx.kind === "abs16") {
        this.bytes[fx.pos] = (target >> 8) & 0xff;
        this.bytes[fx.pos + 1] = target & 0xff;
      } else {
        const rel = target - (fx.pos + 1);
        if (rel < -128 || rel > 127) {
          throw new Error(`内部汇编错误：短跳超出范围 (${rel}) -> ${fx.label}`);
        }
        this.bytes[fx.pos] = rel & 0xff;
      }
    }
  }
}

/** 将字节数组编码为标准 Intel HEX 文本（16 字节/行 + EOF） */
export function encodeIntelHex(bytes: readonly number[]): string {
  const lines: string[] = [];
  const chunkSize = 16;
  for (let addr = 0; addr < bytes.length; addr += chunkSize) {
    const chunk = bytes.slice(addr, Math.min(bytes.length, addr + chunkSize));
    const len = chunk.length;
    const hi = (addr >> 8) & 0xff;
    const lo = addr & 0xff;
    let sum = len + hi + lo + 0x00;
    let hex = "";
    for (const b of chunk) {
      const v = b & 0xff;
      sum += v;
      hex += v.toString(16).toUpperCase().padStart(2, "0");
    }
    const cksum = (-sum) & 0xff;
    lines.push(
      `:${len.toString(16).toUpperCase().padStart(2, "0")}${hi.toString(16).toUpperCase().padStart(2, "0")}${lo.toString(16).toUpperCase().padStart(2, "0")}00${hex}${cksum.toString(16).toUpperCase().padStart(2, "0")}`,
    );
  }
  lines.push(":00000001FF");
  return `${lines.join("\n")}\n`;
}

interface CompileState {
  asm: Asm8051;
  ctx: BoardBlockContext;
  vars: Map<string, number>;
  strings: Array<{ label: string; text: string }>;
  stringMap: Map<string, string>;
  byteTables: Array<{ label: string; bytes: number[] }>;
  uartInited: boolean;
  needDelay: boolean;
  needDelay50us: boolean;
  needUartPuts: boolean;
  needUartPrintU8: boolean;
  needLcdPrintU8: boolean;
  needMul16: boolean;
  needDivMod16: boolean;
  needDec16Helper: boolean;
  needSeg4: {
    segSfr: number;
    digSfr: number;
    digStartBit: number;
    segActiveHigh: boolean;
    digActiveLow: boolean;
  } | null;
  needLcd: { dataSfr: number; rsBit: number; rwBit: number; eBit: number } | null;
  needBuzzer: { bitAddr: number; passive: boolean } | null;
  needHc595: { serBit: number; sckBit: number; rckBit: number; activeLow: boolean } | null;
  needStepper: {
    aBit: number;
    bBit: number;
    cBit: number;
    dBit: number;
    activeHigh: boolean;
  } | null;
  needMatrix: {
    rowSfr: number;
    colSfr: number;
    rowActiveHigh: boolean;
    colActiveLow: boolean;
  } | null;
  needKeypad: { portSfr: number } | null;
  needDs18b20: { dqBit: number } | null;
  needAt24c02: { sclBit: number; sdaBit: number; devAddr: number } | null;
  needDs1302: { rstBit: number; sclkBit: number; ioBit: number } | null;
  needEncoder: { aBit: number; bBit: number } | null;
  needRng: boolean;
  needMapScale: boolean;
  funcLabels: Map<string, string>;
  loopCounterDepth: number;
  loopStack: Array<{ breakLbl: string; continueLbl: string }>;
  warnings: string[];
  cdbLines: string[];
  blockIdToLine?: ReadonlyMap<string, number>;
  sourceFileName: string;
}

function internString(st: CompileState, text: string): string {
  const existing = st.stringMap.get(text);
  if (existing) return existing;
  const label = st.asm.newLabel("STR");
  st.stringMap.set(text, label);
  st.strings.push({ label, text });
  return label;
}

function internBytes(st: CompileState, bytes: readonly number[]): string {
  const label = st.asm.newLabel("TBL");
  st.byteTables.push({ label, bytes: bytes.map((b) => Math.trunc(b) & 0xff) });
  return label;
}

function emitBuzzerTone(
  st: CompileState,
  deviceId: string,
  freqHz: number,
  durationMs: number,
): void {
  const { asm } = st;
  const dev = resolveDeviceOrFallback(
    st.ctx.buzzers,
    deviceId,
    { id: deviceId, pin: "P1.5", passive: true },
    "蜂鸣器",
    st.warnings,
  );
  const p = parseMcs51Pin(dev.pin);
  if (!p) return;
  st.needBuzzer = { bitAddr: p.bitAddr, passive: dev.passive };
  const dur = Math.max(10, Math.min(5000, Math.trunc(durationMs)));
  if (dev.passive) {
    const freq = Math.max(100, Math.min(8000, Math.trunc(freqHz)));
    const halfLoop = Math.max(
      4,
      Math.min(250, Math.round(st.ctx.clockHz / (st.ctx.cyclesPerMachine * 4 * freq))),
    );
    const toggles = Math.max(4, Math.min(2000, Math.round((freq * dur) / 500)));
    asm.emit(0x7d, halfLoop); // MOV R5, #halfLoop
    asm.emit(0x7e, (toggles >> 8) & 0xff); // MOV R6, #hi
    asm.emit(0x7f, toggles & 0xff); // MOV R7, #lo
  } else {
    st.needDelay = true;
    asm.emit(0x7e, (dur >> 8) & 0xff);
    asm.emit(0x7f, dur & 0xff);
  }
  asm.lcall("_buzzer_beep");
}

function recordCdb(st: CompileState, blockId: string): void {
  const line = st.blockIdToLine?.get(blockId);
  if (!line || line <= 0) return;
  const addrHex = st.asm.pc.toString(16).toUpperCase().padStart(4, "0");
  st.cdbLines.push(`L:C$${st.sourceFileName}$${line}$0_0$1:${addrHex}`);
}

function getVarAddr(st: CompileState, rawName: string): number {
  const key = sanitizeVarName(rawName);
  const existing = st.vars.get(key);
  if (existing !== undefined) return existing;
  if (st.vars.size >= 24) {
    throw new Error("内置 8051 编译器最多支持 24 个变量");
  }
  const addr = 0x30 + st.vars.size * 2; // 16-bit little-endian (lo=addr, hi=addr+1)
  st.vars.set(key, addr);
  return addr;
}

/** 计算表达式，结果始终留在 (B:A) 中（16 位有符号整数，A=低字节，B=高字节） */
function emitExpr(st: CompileState, expr: ExprNode): void {
  const { asm } = st;
  switch (expr.kind) {
    case "number": {
      const v = Math.trunc(expr.value) & 0xffff;
      asm.emit(0x74, v & 0xff, 0x75, SFR_B, (v >> 8) & 0xff); // MOV A, #lo ; MOV B, #hi
      break;
    }
    case "var": {
      const addr = getVarAddr(st, expr.name);
      asm.emit(0xe5, addr, 0x85, addr + 1, SFR_B); // MOV A, lo ; MOV B, hi
      break;
    }
    case "unary":
      emitExpr(st, expr.operand);
      if (expr.op === "~") {
        // CPL A ; XCH A, B ; CPL A ; XCH A, B
        asm.emit(0xf4, 0xc5, SFR_B, 0xf4, 0xc5, SFR_B);
      } else {
        // !(B:A): ORL A, B ; JZ +3 ; CLR A ; SJMP +2 ; MOV A, #1 ; MOV B, #0
        asm.emit(0x45, SFR_B, 0x60, 0x03, 0xe4, 0x80, 0x02, 0x74, 0x01, 0x75, SFR_B, 0x00);
      }
      break;
    case "binary": {
      if (expr.op === "&&") {
        const falseLbl = asm.newLabel("AND_F");
        const endLbl = asm.newLabel("AND_END");
        emitExpr(st, expr.left);
        asm.jz16Long(falseLbl);
        emitExpr(st, expr.right);
        asm.jz16Long(falseLbl);
        asm.emit(0x74, 0x01, 0x75, SFR_B, 0x00);
        asm.sjmp(endLbl);
        asm.label(falseLbl);
        asm.emit(0xe4, 0x75, SFR_B, 0x00);
        asm.label(endLbl);
        break;
      }
      if (expr.op === "||") {
        const trueLbl = asm.newLabel("OR_T");
        const endLbl = asm.newLabel("OR_END");
        emitExpr(st, expr.left);
        asm.jnz16Long(trueLbl);
        emitExpr(st, expr.right);
        asm.jnz16Long(trueLbl);
        asm.emit(0xe4, 0x75, SFR_B, 0x00);
        asm.sjmp(endLbl);
        asm.label(trueLbl);
        asm.emit(0x74, 0x01, 0x75, SFR_B, 0x00);
        asm.label(endLbl);
        break;
      }
      // Evaluate left -> push (lo, hi); evaluate right -> (R3:R2); pop left -> (B:A)
      emitExpr(st, expr.left);
      asm.emit(0xc0, SFR_ACC, 0xc0, SFR_B); // PUSH ACC ; PUSH B
      emitExpr(st, expr.right);
      asm.emit(0xfa, 0xab, SFR_B); // MOV R2, A (rlo) ; MOV R3, B (rhi)
      asm.emit(0xd0, SFR_B, 0xd0, SFR_ACC); // POP B (lhi) ; POP ACC (llo)
      switch (expr.op) {
        case "+":
          asm.emit(0x2a, 0xc5, SFR_B, 0x3b, 0xc5, SFR_B); // ADD A,R2 ; XCH A,B ; ADDC A,R3 ; XCH A,B
          break;
        case "-":
          asm.emit(0xc3, 0x9a, 0xc5, SFR_B, 0x9b, 0xc5, SFR_B); // CLR C ; SUBB A,R2 ; XCH A,B ; SUBB A,R3 ; XCH A,B
          break;
        case "&":
          asm.emit(0x5a, 0xc5, SFR_B, 0x5b, 0xc5, SFR_B);
          break;
        case "|":
          asm.emit(0x4a, 0xc5, SFR_B, 0x4b, 0xc5, SFR_B);
          break;
        case "^":
          asm.emit(0x6a, 0xc5, SFR_B, 0x6b, 0xc5, SFR_B);
          break;
        case "*":
          st.needMul16 = true;
          asm.lcall("_mul16");
          break;
        case "/":
        case "%": {
          st.needDivMod16 = true;
          asm.lcall("_divmod16_s"); // returns quotient in (B:A), remainder in (R3:R2)
          if (expr.op === "%") {
            asm.emit(0xea, 0x8b, SFR_B); // MOV A, R2 ; MOV B, R3
          }
          break;
        }
        case "<<": {
          const lp = asm.newLabel("SHL16");
          const done = asm.newLabel("SHL16_E");
          asm.emit(0xc0, SFR_ACC, 0xea, 0x54, 0x0f, 0xfc); // PUSH ACC ; MOV A, R2 ; ANL A, #0x0F ; MOV R4, A
          asm.emit(0x60, 0x00); // JZ done
          const jzPos = asm.bytes.length - 1;
          asm.emit(0xd0, SFR_ACC); // POP ACC
          asm.label(lp);
          asm.emit(0xc3, 0x33, 0xc5, SFR_B, 0x33, 0xc5, SFR_B); // CLR C ; RLC A ; XCH A,B ; RLC A ; XCH A,B
          asm.emit(0xdc, 0xf7); // DJNZ R4, -9 (7 bytes + 2)
          asm.sjmp(done);
          const skipPos = asm.pc;
          asm.bytes[jzPos] = (skipPos - (jzPos + 1)) & 0xff;
          asm.emit(0xd0, SFR_ACC);
          asm.label(done);
          break;
        }
        case ">>": {
          const lp = asm.newLabel("SHR16");
          const done = asm.newLabel("SHR16_E");
          asm.emit(0xc0, SFR_ACC, 0xea, 0x54, 0x0f, 0xfc); // PUSH ACC ; MOV A, R2 ; ANL A, #0x0F ; MOV R4, A
          asm.emit(0x60, 0x00); // JZ done
          const jzPos = asm.bytes.length - 1;
          asm.emit(0xd0, SFR_ACC); // POP ACC
          asm.label(lp);
          // Logical 16-bit right shift
          asm.emit(0xc3, 0xc5, SFR_B, 0x13, 0xc5, SFR_B, 0x13); // CLR C ; XCH A,B ; RRC A ; XCH A,B ; RRC A
          asm.emit(0xdc, 0xf7); // DJNZ R4, -9
          asm.sjmp(done);
          const skipPos = asm.pc;
          asm.bytes[jzPos] = (skipPos - (jzPos + 1)) & 0xff;
          asm.emit(0xd0, SFR_ACC);
          asm.label(done);
          break;
        }
        case "==":
          // (A^R2) | (B^R3) == 0 -> 1 else 0
          asm.emit(0x6a, 0xc5, SFR_B, 0x6b, 0x45, SFR_B); // XRL A,R2 ; XCH A,B ; XRL A,R3 ; ORL A,B
          asm.emit(0x60, 0x03, 0xe4, 0x80, 0x02, 0x74, 0x01, 0x75, SFR_B, 0x00);
          break;
        case "!=":
          asm.emit(0x6a, 0xc5, SFR_B, 0x6b, 0x45, SFR_B);
          asm.emit(0x60, 0x02, 0x74, 0x01, 0x75, SFR_B, 0x00);
          break;
        case "<":
        case ">=":
          // Signed compare via sign-bit flip: (lhi ^ 0x80, llo) < (rhi ^ 0x80, rlo)
          asm.emit(0xc3, 0x9a); // CLR C ; SUBB A, R2
          asm.emit(0xe5, SFR_B, 0x64, 0x80, 0xfa); // MOV A, B ; XRL A, #0x80 ; MOV R2, A
          asm.emit(0xeb, 0x64, 0x80, 0xfb); // MOV A, R3 ; XRL A, #0x80 ; MOV R3, A
          asm.emit(0xea, 0x9b); // MOV A, R2 ; SUBB A, R3 (uses borrow from low byte!)
          asm.emit(0xe4, 0x33); // CLR A ; RLC A (1 if left < right)
          if (expr.op === ">=") asm.emit(0x64, 0x01); // XRL A, #1
          asm.emit(0x75, SFR_B, 0x00);
          break;
        case ">":
        case "<=":
          // Swap operands: right < left
          asm.emit(0xc0, SFR_ACC, 0xc0, SFR_B); // PUSH llo, lhi
          asm.emit(0xea, 0x8b, SFR_B); // A=rlo, B=rhi
          asm.emit(0xd0, 0x03, 0xd0, 0x02); // POP R3 (lhi) ; POP R2 (llo)
          asm.emit(0xc3, 0x9a); // CLR C ; SUBB A, R2
          asm.emit(0xe5, SFR_B, 0x64, 0x80, 0xfa); // MOV A, B ; XRL A, #0x80 ; MOV R2, A
          asm.emit(0xeb, 0x64, 0x80, 0xfb); // MOV A, R3 ; XRL A, #0x80 ; MOV R3, A
          asm.emit(0xea, 0x9b); // MOV A, R2 ; SUBB A, R3
          asm.emit(0xe4, 0x33); // CLR A ; RLC A (1 if right < left)
          if (expr.op === "<=") asm.emit(0x64, 0x01);
          asm.emit(0x75, SFR_B, 0x00);
          break;
      }
      break;
    }
    default:
      emitExpr8(st, expr);
      if (expr.kind === "ds18b20_read_c") {
        // Sign-extend 8-bit temperature (°C) to 16-bit
        asm.emit(0x75, SFR_B, 0x00, 0x30, 0xe7, 0x03, 0x75, SFR_B, 0xff); // MOV B,#0 ; JNB ACC.7,+3 ; MOV B,#0xFF
      } else {
        asm.emit(0x75, SFR_B, 0x00); // MOV B, #0 (zero-extend)
      }
      break;
  }
}

/** 计算 8 位硬件读取表达式，结果留在 A 中 */
function emitExpr8(st: CompileState, expr: ExprNode): void {
  const { asm } = st;
  switch (expr.kind) {
    case "port_read": {
      const p = parseMcs51Port(expr.port);
      if (!p) {
        st.warnings.push(`无效 8051 端口: ${expr.port}`);
        asm.emit(0xe4); // CLR A
      } else {
        asm.emit(0xe5, p.sfrAddr);
      }
      break;
    }
    case "pin_read": {
      const p = parseMcs51Pin(expr.pin);
      if (!p) {
        st.warnings.push(`无效 8051 引脚: ${expr.pin}`);
        asm.emit(0xe4);
      } else {
        asm.emit(0xa2, p.bitAddr, 0xe4, 0x33); // MOV C, bit ; CLR A ; RLC A
      }
      break;
    }
    case "button_pressed": {
      const dev = resolveDeviceOrFallback(
        st.ctx.pushButtons,
        expr.deviceId,
        { id: expr.deviceId, buttons: ["P3.2"], labels: ["K1"], activeLow: true },
        "按键组",
        st.warnings,
      );
      const p = parseMcs51Pin(dev.buttons[expr.index] ?? dev.buttons[0] ?? "P3.2");
      if (!p) {
        asm.emit(0xe4);
      } else {
        asm.emit(0xa2, p.bitAddr, 0xe4, 0x33);
        if (dev.activeLow) {
          asm.emit(0x64, 0x01); // XRL A, #1
        }
      }
      break;
    }
    case "dip_read": {
      const dev = resolveDeviceOrFallback(
        st.ctx.dipSwitches,
        expr.deviceId,
        { id: expr.deviceId, switches: ["P1.0"] },
        "拨码开关",
        st.warnings,
      );
      const p = parseMcs51Pin(dev.switches[expr.index] ?? dev.switches[0] ?? "P1.0");
      if (!p) {
        asm.emit(0xe4);
      } else {
        asm.emit(0xa2, p.bitAddr, 0xe4, 0x33);
      }
      break;
    }
    case "keypad_scan": {
      const dev = resolveDeviceOrFallback(
        st.ctx.matrixKeypads,
        expr.deviceId,
        { id: expr.deviceId, port: "P1", labels: [] },
        "矩阵键盘",
        st.warnings,
      );
      const portSfr = parseMcs51Port(dev.port)?.sfrAddr ?? 0x90;
      st.needKeypad = { portSfr };
      asm.lcall("_keypad_scan");
      break;
    }
    case "ds18b20_read_c": {
      const dev = resolveDeviceOrFallback(
        st.ctx.ds18b20s,
        expr.deviceId,
        { id: expr.deviceId, dq: "P3.7" },
        "DS18B20",
        st.warnings,
      );
      const dqBit = parseMcs51Pin(dev.dq)?.bitAddr ?? 0xb7;
      st.needDs18b20 = { dqBit };
      asm.lcall("_ds18b20_read_c");
      break;
    }
    case "at24c02_read": {
      const dev = resolveDeviceOrFallback(
        st.ctx.at24c02s,
        expr.deviceId,
        { id: expr.deviceId, scl: "P2.1", sda: "P2.0", addr: 0 },
        "AT24C02",
        st.warnings,
      );
      const sclBit = parseMcs51Pin(dev.scl)?.bitAddr ?? 0xa1;
      const sdaBit = parseMcs51Pin(dev.sda)?.bitAddr ?? 0xa0;
      st.needAt24c02 = { sclBit, sdaBit, devAddr: dev.addr & 7 };
      emitExpr(st, expr.addr);
      asm.lcall("_at24c02_read");
      break;
    }
    case "ds1302_read": {
      const dev = resolveDeviceOrFallback(
        st.ctx.ds1302s,
        expr.deviceId,
        { id: expr.deviceId, rst: "P3.5", sclk: "P3.6", io: "P3.4" },
        "DS1302",
        st.warnings,
      );
      const rstBit = parseMcs51Pin(dev.rst)?.bitAddr ?? 0xb5;
      const sclkBit = parseMcs51Pin(dev.sclk)?.bitAddr ?? 0xb6;
      const ioBit = parseMcs51Pin(dev.io)?.bitAddr ?? 0xb4;
      st.needDs1302 = { rstBit, sclkBit, ioBit };
      const spec = DS1302_FIELD_REGS[expr.field];
      asm.emit(0x74, spec.readCmd); // MOV A, #readCmd
      asm.lcall("_ds1302_read_reg");
      asm.emit(0x54, spec.mask); // ANL A, #mask
      if (spec.bcd) {
        asm.lcall("_from_bcd");
      }
      break;
    }
    case "encoder_step": {
      const dev = resolveDeviceOrFallback(
        st.ctx.rotaryEncoders,
        expr.deviceId,
        { id: expr.deviceId, a: "P3.2", b: "P3.4", sw: "P3.3" },
        "旋转编码器",
        st.warnings,
      );
      const aBit = parseMcs51Pin(dev.a)?.bitAddr ?? 0xb2;
      const bBit = parseMcs51Pin(dev.b)?.bitAddr ?? 0xb4;
      st.needEncoder = { aBit, bBit };
      asm.lcall("_encoder_step");
      break;
    }
    case "encoder_button": {
      const dev = resolveDeviceOrFallback(
        st.ctx.rotaryEncoders,
        expr.deviceId,
        { id: expr.deviceId, a: "P3.2", b: "P3.4", sw: "P3.3" },
        "旋转编码器",
        st.warnings,
      );
      const swBit = parseMcs51Pin(dev.sw)?.bitAddr ?? 0xb3;
      // Active-low: SW=0 -> 1, SW=1 -> 0
      asm.emit(0xa2, swBit, 0xb3, 0xe4, 0x33); // MOV C, sw ; CPL C ; CLR A ; RLC A
      break;
    }
    case "adc_read":
      st.warnings.push("8051 内核不含片上 ADC，已返回 0");
      asm.emit(0xe4); // CLR A
      break;
    case "env_sensor_read": {
      const dev = resolveDeviceOrFallback(
        st.ctx.envSensors,
        expr.deviceId,
        {
          id: expr.deviceId,
          pin: "P3.2",
          kind: "light",
          label: expr.deviceId,
          threshold: 50,
          activeLow: true,
        },
        "环境传感器",
        st.warnings,
      );
      const p = parseMcs51Pin(dev.pin);
      const bitAddr = p?.bitAddr ?? 0xb2;
      // 触发时返回 100，未触发返回 0（16 位有符号 B=0, A=0|100）
      asm.emit(0xa2, bitAddr); // MOV C, pin
      if (dev.activeLow) asm.emit(0xb3); // CPL C
      asm.emit(0xe4, 0x33); // CLR A ; RLC A (0 or 1)
      asm.emit(0x75, 0xf0, 100); // MOV B, #100
      asm.emit(0xa4); // MUL AB -> A = 0 or 100, B = 0
      break;
    }
    case "tft_touch":
      st.warnings.push("8051 内核不支持 TFT 电容触摸，已返回 0");
      asm.emit(0xe4); // CLR A
      break;
    case "uart_available":
      if (!st.uartInited) {
        emitUartInitCode(st, 9600);
        st.uartInited = true;
      }
      asm.emit(0xa2, BIT_RI, 0xe4, 0x33); // MOV C, RI ; CLR A ; RLC A
      break;
    case "uart_read":
      if (!st.uartInited) {
        emitUartInitCode(st, 9600);
        st.uartInited = true;
      }
      asm.emit(0xe5, SFR_SBUF, 0xc2, BIT_RI); // MOV A, SBUF ; CLR RI
      break;
    case "random_range":
      st.needRng = true;
      emitExpr(st, expr.min);
      asm.emit(0xc0, SFR_ACC); // PUSH ACC (min)
      emitExpr(st, expr.max);
      asm.emit(0xf5, SFR_B); // MOV B, A (max)
      asm.emit(0xd0, SFR_ACC); // POP ACC (min)
      asm.lcall("_rng_range");
      break;
    case "map_range": {
      const inLo = Math.max(0, Math.min(255, Math.trunc(Math.min(expr.inMin, expr.inMax))));
      const inHi = Math.max(0, Math.min(255, Math.trunc(Math.max(expr.inMin, expr.inMax))));
      const inSpan = inHi - inLo;
      const outMin = Math.max(0, Math.min(255, Math.trunc(expr.outMin)));
      const outMax = Math.max(0, Math.min(255, Math.trunc(expr.outMax)));
      const outSpan = Math.abs(outMax - outMin);
      const outDesc = outMax < outMin;
      const inDesc = expr.inMax < expr.inMin;
      if (inSpan === 0) {
        asm.emit(0x74, outMin);
        break;
      }
      st.needMapScale = true;
      emitExpr(st, expr.value);
      // Clamp A to [inLo, inHi]
      const notLowLbl = asm.newLabel("MAP_NL");
      const notHighLbl = asm.newLabel("MAP_NH");
      if (inLo > 0) {
        asm.emit(0xb4, inLo, 0x00); // CJNE A, #inLo, +0
        const cjnePos = asm.bytes.length - 1;
        asm.emit(0x50, 0x02); // JNC notLow
        asm.emit(0x74, inLo); // MOV A, #inLo
        asm.label(notLowLbl);
        asm.bytes[cjnePos] = (asm.getLabel(notLowLbl) - (cjnePos + 1)) & 0xff;
      }
      if (inHi < 255) {
        asm.emit(0xb4, inHi, 0x00); // CJNE A, #inHi, +0
        const cjneHPos = asm.bytes.length - 1;
        asm.emit(0x40, 0x02); // JC notHigh
        asm.emit(0x74, inHi); // MOV A, #inHi
        asm.label(notHighLbl);
        asm.bytes[cjneHPos] = (asm.getLabel(notHighLbl) - (cjneHPos + 1)) & 0xff;
      }
      // Compute diff = inDesc ? (inHi - A) : (A - inLo)
      if (inDesc) {
        asm.emit(0xf5, SFR_B, 0x74, inHi, 0xc3, 0x95, SFR_B);
      } else {
        asm.emit(0xc3, 0x94, inLo);
      }
      asm.emit(0xfa, 0x7b, outSpan, 0x7c, inSpan); // MOV R2, A ; MOV R3, #outSpan ; MOV R4, #inSpan
      asm.lcall("_map_scale");
      if (outDesc) {
        asm.emit(0xf5, SFR_B, 0x74, outMin, 0xc3, 0x95, SFR_B);
      } else {
        asm.emit(0x24, outMin);
      }
      break;
    }
    default:
      // Nested 16-bit expression inside 8-bit helper (e.g., at24c02_read addr / random_range min,max)
      emitExpr(st, expr);
      break;
  }
}

function emitUartInitCode(st: CompileState, baud: 9600 | 115200): void {
  const reload = baud === 115200 ? 0xff : st.ctx.clockHz <= 12_000_000 ? 0xfd : 0xfa;
  st.asm.emit(
    0x53, SFR_TMOD, 0x0f, // ANL TMOD, #0x0F
    0x43, SFR_TMOD, 0x20, // ORL TMOD, #0x20
    0x75, SFR_TH1, reload, // MOV TH1, #reload
    0x75, SFR_TL1, reload, // MOV TL1, #reload
    0xd2, BIT_TR1, // SETB TR1
    0x75, SFR_SCON, 0x50, // MOV SCON, #0x50
  );
}

function emitStatements(st: CompileState, nodes: readonly BlockNode[]): void {
  const { asm } = st;
  for (const node of nodes) {
    if (node.disabled) continue;
    recordCdb(st, node.id);
    switch (node.type) {
      case "comment":
        break;
      case "call_func": {
        const key = sanitizeVarName(node.funcName);
        const lbl = st.funcLabels.get(key);
        if (!lbl) {
          st.warnings.push(`未定义的子程序: ${node.funcName}`);
        } else {
          asm.lcall(lbl);
        }
        break;
      }
      case "var_set": {
        const addr = getVarAddr(st, node.name);
        emitExpr(st, node.value);
        asm.emit(0xf5, addr, 0x85, SFR_B, addr + 1); // MOV lo, A ; MOV hi, B
        break;
      }
      case "var_change": {
        const addr = getVarAddr(st, node.name);
        const d = Math.trunc(node.delta) & 0xffff;
        asm.emit(0xe5, addr, 0x24, d & 0xff, 0xf5, addr); // MOV A, lo ; ADD A, #dlo ; MOV lo, A
        asm.emit(0xe5, addr + 1, 0x34, (d >> 8) & 0xff, 0xf5, addr + 1); // MOV A, hi ; ADDC A, #dhi ; MOV hi, A
        break;
      }
      case "pin_write": {
        const p = parseMcs51Pin(node.pin);
        if (!p) {
          st.warnings.push(`无效 8051 引脚: ${node.pin}`);
          break;
        }
        asm.emit(node.level ? 0xd2 : 0xc2, p.bitAddr); // SETB / CLR bit
        break;
      }
      case "pin_toggle": {
        const p = parseMcs51Pin(node.pin);
        if (!p) {
          st.warnings.push(`无效 8051 引脚: ${node.pin}`);
          break;
        }
        asm.emit(0xb2, p.bitAddr); // CPL bit
        break;
      }
      case "port_write": {
        const p = parseMcs51Port(node.port);
        if (!p) {
          st.warnings.push(`无效 8051 端口: ${node.port}`);
          break;
        }
        emitExpr(st, node.value);
        asm.emit(0xf5, p.sfrAddr);
        break;
      }
      case "led_array_write": {
        const dev = resolveDeviceOrFallback(
          st.ctx.ledArrays,
          node.deviceId,
          { id: node.deviceId, port: "P1", activeLow: true },
          "LED 阵列",
          st.warnings,
        );
        const port = parseMcs51Port(dev.port) ?? { port: 1, sfrName: "P1" as const, sfrAddr: 0x90 };
        emitExpr(st, node.mask);
        if (dev.activeLow) asm.emit(0xf4); // CPL A
        asm.emit(0xf5, port.sfrAddr);
        break;
      }
      case "led_array_pattern": {
        const dev = resolveDeviceOrFallback(
          st.ctx.ledArrays,
          node.deviceId,
          { id: node.deviceId, port: "P1", activeLow: true },
          "LED 阵列",
          st.warnings,
        );
        const port = parseMcs51Port(dev.port) ?? { port: 1, sfrName: "P1" as const, sfrAddr: 0x90 };
        const raw = Math.trunc(node.mask) & 0xff;
        const val = dev.activeLow ? (~raw) & 0xff : raw;
        asm.emit(0x75, port.sfrAddr, val); // MOV portSfr, #val
        break;
      }
      case "led_array_bit": {
        const dev = resolveDeviceOrFallback(
          st.ctx.ledArrays,
          node.deviceId,
          { id: node.deviceId, port: "P1", activeLow: true },
          "LED 阵列",
          st.warnings,
        );
        const port = parseMcs51Port(dev.port) ?? { port: 1, sfrName: "P1" as const, sfrAddr: 0x90 };
        const bit = Math.max(0, Math.min(7, Math.trunc(node.index)));
        const high = node.on !== dev.activeLow;
        asm.emit(high ? 0xd2 : 0xc2, port.sfrAddr + bit);
        break;
      }
      case "rgb_led_set": {
        const dev = resolveDeviceOrFallback(
          st.ctx.rgbLeds,
          node.deviceId,
          { id: node.deviceId, r: "P1.0", g: "P1.1", b: "P1.2", commonAnode: true },
          "RGB LED",
          st.warnings,
        );
        const pairs: Array<[string, boolean]> = [
          [dev.r, node.r],
          [dev.g, node.g],
          [dev.b, node.b],
        ];
        for (const [pinStr, on] of pairs) {
          const p = parseMcs51Pin(pinStr);
          if (!p) continue;
          const high = on !== dev.commonAnode;
          asm.emit(high ? 0xd2 : 0xc2, p.bitAddr);
        }
        break;
      }
      case "traffic_light_set": {
        const dev = resolveDeviceOrFallback(
          st.ctx.trafficLights,
          node.deviceId,
          { id: node.deviceId, red: "P1.0", yellow: "P1.1", green: "P1.2", activeLow: true },
          "红绿灯",
          st.warnings,
        );
        const pairs: Array<[string, boolean]> = [
          [dev.red, node.red],
          [dev.yellow, node.yellow],
          [dev.green, node.green],
        ];
        for (const [pinStr, on] of pairs) {
          const p = parseMcs51Pin(pinStr);
          if (!p) continue;
          const high = on !== dev.activeLow;
          asm.emit(high ? 0xd2 : 0xc2, p.bitAddr);
        }
        break;
      }
      case "servo_set_angle": {
        const dev = resolveDeviceOrFallback(
          st.ctx.servos,
          node.deviceId,
          { id: node.deviceId, pwm: "P1.3", initialAngle: 90 },
          "SG90 舵机",
          st.warnings,
        );
        const p = parseMcs51Pin(dev.pwm);
        const bitAddr = p?.bitAddr ?? 0x93;
        st.needDelay = true;
        st.needDelay50us = true;
        emitExpr8(st, node.angle);
        // 钳位 0..180: CJNE A, #181, +0 ; JC ok ; MOV A, #180
        asm.emit(0xb4, 181, 0x00); // CJNE A, #181, next
        asm.emit(0x40, 0x02); // JC +2 (skip MOV A, #180)
        asm.emit(0x74, 180); // MOV A, #180
        // 50us 脉宽单位 = 10 + (angle / 9) * 2 + (rem >= 5 ? 1 : 0) => 10..50 (500..2500us)
        asm.emit(0x75, 0xf0, 9); // MOV B, #9
        asm.emit(0x84); // DIV AB (A=q, B=r)
        asm.emit(0x25, 0xe0); // ADD A, ACC (2*q)
        asm.emit(0xfd); // MOV R5, A
        asm.emit(0xe5, 0xf0); // MOV A, B (r)
        asm.emit(0xb4, 5, 0x00); // CJNE A, #5, next
        asm.emit(0x40, 0x01); // JC +1
        asm.emit(0x0d); // INC R5
        asm.emit(0xed, 0x24, 10, 0xfd); // MOV A, R5 ; ADD A, #10 ; MOV R5, A
        // 输出 2 个 PWM 帧保证 2D/3D 解码立即响应
        const lpFrame = asm.newLabel("SRV_FRM");
        const lpHigh = asm.newLabel("SRV_HI");
        asm.emit(0x7b, 2); // MOV R3, #2
        asm.label(lpFrame);
        asm.emit(0xd2, bitAddr); // SETB pwm
        asm.emit(0xcd); // XCH A, R5 (save R5 in A)
        asm.emit(0xfc); // MOV R4, A
        asm.emit(0xfd); // MOV R5, A (restore)
        asm.label(lpHigh);
        asm.lcall("_delay_50us");
        asm.emit(0xdc, 0x00);
        const djnzHiPos = asm.bytes.length - 1;
        asm.bytes[djnzHiPos] = (asm.getLabel(lpHigh) - (djnzHiPos + 1)) & 0xff;
        asm.emit(0xc2, bitAddr); // CLR pwm
        asm.emit(0x7e, 0x00, 0x7f, 18); // MOV R6, #0 ; MOV R7, #18 (18ms low)
        asm.lcall("_delay_ms");
        asm.emit(0xdb, 0x00);
        const djnzFrmPos = asm.bytes.length - 1;
        asm.bytes[djnzFrmPos] = (asm.getLabel(lpFrame) - (djnzFrmPos + 1)) & 0xff;
        break;
      }
      case "delay_ms": {
        st.needDelay = true;
        const ms = Math.max(1, Math.min(60000, Math.trunc(node.ms)));
        asm.emit(0x7e, (ms >> 8) & 0xff); // MOV R6, #hi
        asm.emit(0x7f, ms & 0xff); // MOV R7, #lo
        asm.lcall("_delay_ms");
        break;
      }
      case "buzzer_beep":
        emitBuzzerTone(st, node.deviceId, node.freqHz, node.durationMs);
        break;
      case "buzzer_note": {
        const freq = BUZZER_NOTE_FREQ[node.note] ?? 0;
        const dur = Math.max(20, Math.min(5000, Math.trunc(node.beatMs)));
        if (freq <= 0) {
          st.needDelay = true;
          asm.emit(0x7e, (dur >> 8) & 0xff);
          asm.emit(0x7f, dur & 0xff);
          asm.lcall("_delay_ms");
        } else {
          emitBuzzerTone(st, node.deviceId, freq, dur);
        }
        break;
      }
      case "shift595_write": {
        const dev = resolveDeviceOrFallback(
          st.ctx.shift595s,
          node.deviceId,
          { id: node.deviceId, ser: "P3.4", sck: "P3.6", rck: "P3.5", activeLow: false },
          "74HC595",
          st.warnings,
        );
        const ser = parseMcs51Pin(dev.ser)?.bitAddr ?? 0xb4;
        const sck = parseMcs51Pin(dev.sck)?.bitAddr ?? 0xb6;
        const rck = parseMcs51Pin(dev.rck)?.bitAddr ?? 0xb5;
        st.needHc595 = { serBit: ser, sckBit: sck, rckBit: rck, activeLow: dev.activeLow };
        emitExpr(st, node.value);
        if (dev.activeLow) asm.emit(0xf4); // CPL A
        asm.lcall("_hc595_write");
        break;
      }
      case "stepper_step": {
        const dev = resolveDeviceOrFallback(
          st.ctx.steppers,
          node.deviceId,
          { id: node.deviceId, a: "P1.0", b: "P1.1", c: "P1.2", d: "P1.3", activeHigh: true },
          "步进电机",
          st.warnings,
        );
        st.needStepper = {
          aBit: parseMcs51Pin(dev.a)?.bitAddr ?? 0x90,
          bBit: parseMcs51Pin(dev.b)?.bitAddr ?? 0x91,
          cBit: parseMcs51Pin(dev.c)?.bitAddr ?? 0x92,
          dBit: parseMcs51Pin(dev.d)?.bitAddr ?? 0x93,
          activeHigh: dev.activeHigh,
        };
        st.needDelay = true;
        const steps = Math.max(1, Math.min(255, Math.trunc(node.steps)));
        const delayMs = Math.max(1, Math.min(200, Math.trunc(node.delayMs)));
        asm.emit(0x7a, steps); // MOV R2, #steps
        asm.emit(0x7b, node.dir === "ccw" ? 1 : 0); // MOV R3, #dir
        asm.emit(0x7e, 0x00, 0x7f, delayMs); // MOV R6, #0 ; MOV R7, #delayMs
        asm.lcall("_stepper_step");
        break;
      }
      case "dc_motor_set": {
        const dev = resolveDeviceOrFallback(
          st.ctx.dcMotors,
          node.deviceId,
          { id: node.deviceId, pwm: "P1.7", dir: "P3.7", activeHigh: true },
          "直流电机",
          st.warnings,
        );
        const pwmPin = parseMcs51Pin(dev.pwm);
        if (pwmPin) {
          const high = node.on === dev.activeHigh;
          asm.emit(high ? 0xd2 : 0xc2, pwmPin.bitAddr);
        }
        if (dev.dir) {
          const dirPin = parseMcs51Pin(dev.dir);
          if (dirPin) asm.emit(node.forward ? 0xd2 : 0xc2, dirPin.bitAddr);
        }
        break;
      }
      case "led_matrix_row": {
        const dev = resolveDeviceOrFallback(
          st.ctx.ledMatrices,
          node.deviceId,
          { id: node.deviceId, rows: "P2", cols: "P0", rowActiveHigh: true, colActiveLow: true },
          "8×8 点阵",
          st.warnings,
        );
        const rowSfr = parseMcs51Port(dev.rows)?.sfrAddr ?? 0xa0;
        const colSfr = parseMcs51Port(dev.cols)?.sfrAddr ?? 0x80;
        st.needMatrix = {
          rowSfr,
          colSfr,
          rowActiveHigh: dev.rowActiveHigh,
          colActiveLow: dev.colActiveLow,
        };
        emitExpr(st, node.row);
        asm.emit(0xc0, SFR_ACC); // PUSH ACC (row)
        emitExpr(st, node.pattern);
        asm.emit(0xf5, SFR_B); // MOV B, A (pattern)
        asm.emit(0xd0, SFR_ACC); // POP ACC (row)
        asm.lcall("_matrix_row");
        break;
      }
      case "led_matrix_bitmap": {
        const dev = resolveDeviceOrFallback(
          st.ctx.ledMatrices,
          node.deviceId,
          { id: node.deviceId, rows: "P2", cols: "P0", rowActiveHigh: true, colActiveLow: true },
          "8×8 点阵",
          st.warnings,
        );
        const rowSfr = parseMcs51Port(dev.rows)?.sfrAddr ?? 0xa0;
        const colSfr = parseMcs51Port(dev.cols)?.sfrAddr ?? 0x80;
        st.needMatrix = {
          rowSfr,
          colSfr,
          rowActiveHigh: dev.rowActiveHigh,
          colActiveLow: dev.colActiveLow,
        };
        st.needDelay = true;
        const paddedRows = Array.from({ length: 8 }, (_, i) => (node.rows[i] ?? 0) & 0xff);
        const tblLbl = internBytes(st, paddedRows);
        const rounds = Math.max(1, Math.min(200, Math.round((node.holdMs || 200) / 8)));
        const outerLbl = asm.newLabel("MBMP_O");
        const rowLbl = asm.newLabel("MBMP_R");
        const nextOuterLbl = asm.newLabel("MBMP_NO");
        const doneLbl = asm.newLabel("MBMP_END");
        // Stack holds [rounds, row] so _matrix_row (R2) and _delay_ms (R4,R6,R7) cannot clobber them
        asm.emit(0x74, rounds, 0xc0, SFR_ACC); // MOV A, #rounds ; PUSH ACC
        asm.label(outerLbl);
        asm.emit(0xe4, 0xc0, SFR_ACC); // CLR A ; PUSH ACC (row = 0)
        asm.label(rowLbl);
        asm.emit(0xd0, SFR_ACC); // POP ACC (row)
        asm.emit(0xc0, SFR_ACC); // PUSH ACC (keep row)
        asm.movDptrLabel(tblLbl);
        asm.emit(0x93); // MOVC A, @A+DPTR (pattern)
        asm.emit(0xf5, SFR_B); // MOV B, A
        asm.emit(0xd0, SFR_ACC); // POP ACC (row)
        asm.emit(0xc0, SFR_ACC); // PUSH ACC (keep row)
        asm.lcall("_matrix_row");
        asm.emit(0x7e, 0x00, 0x7f, 0x01); // 1ms per row
        asm.lcall("_delay_ms");
        asm.emit(0xd0, SFR_ACC); // POP ACC (row)
        asm.emit(0x04); // INC A
        asm.emit(0xc0, SFR_ACC); // PUSH ACC (next row)
        asm.emit(0xb4, 0x08, 0x03); // CJNE A, #8, +3 (skip LJMP doneRow)
        asm.sjmp(nextOuterLbl);
        asm.ljmp(rowLbl);
        asm.label(nextOuterLbl);
        asm.emit(0xd0, SFR_ACC); // POP ACC (discard row=8)
        asm.emit(0xd0, SFR_ACC); // POP ACC (rounds)
        asm.emit(0x14); // DEC A
        asm.jzLong(doneLbl);
        asm.emit(0xc0, SFR_ACC); // PUSH ACC (rounds)
        asm.ljmp(outerLbl);
        asm.label(doneLbl);
        break;
      }
      case "at24c02_write": {
        const dev = resolveDeviceOrFallback(
          st.ctx.at24c02s,
          node.deviceId,
          { id: node.deviceId, scl: "P2.1", sda: "P2.0", addr: 0 },
          "AT24C02",
          st.warnings,
        );
        const sclBit = parseMcs51Pin(dev.scl)?.bitAddr ?? 0xa1;
        const sdaBit = parseMcs51Pin(dev.sda)?.bitAddr ?? 0xa0;
        st.needAt24c02 = { sclBit, sdaBit, devAddr: dev.addr & 7 };
        emitExpr(st, node.addr);
        asm.emit(0xc0, SFR_ACC); // PUSH ACC (wordAddr)
        emitExpr(st, node.value);
        asm.emit(0xfe); // MOV R6, A (val)
        asm.emit(0xd0, SFR_ACC, 0xfd); // POP ACC ; MOV R5, A (wordAddr)
        asm.lcall("_at24c02_write");
        break;
      }
      case "ds1302_set_time": {
        const dev = resolveDeviceOrFallback(
          st.ctx.ds1302s,
          node.deviceId,
          { id: node.deviceId, rst: "P3.5", sclk: "P3.6", io: "P3.4" },
          "DS1302",
          st.warnings,
        );
        const rstBit = parseMcs51Pin(dev.rst)?.bitAddr ?? 0xb5;
        const sclkBit = parseMcs51Pin(dev.sclk)?.bitAddr ?? 0xb6;
        const ioBit = parseMcs51Pin(dev.io)?.bitAddr ?? 0xb4;
        st.needDs1302 = { rstBit, sclkBit, ioBit };
        emitExpr(st, node.hour);
        asm.emit(0xc0, SFR_ACC); // PUSH hour
        emitExpr(st, node.minute);
        asm.emit(0xc0, SFR_ACC); // PUSH minute
        emitExpr(st, node.second);
        asm.emit(0xfd); // MOV R5, A (second)
        asm.emit(0xd0, SFR_ACC, 0xfc); // POP ACC ; MOV R4, A (minute)
        asm.emit(0xd0, SFR_ACC, 0xfb); // POP ACC ; MOV R3, A (hour)
        asm.lcall("_ds1302_set_time");
        break;
      }
      case "oled_clear":
      case "oled_print":
      case "oled_print_expr":
      case "ws2812_set_all":
      case "ws2812_set_pixel":
      case "ws2812_show":
      case "tft_clear":
      case "tft_fill_rect":
      case "tft_print":
      case "tft_print_expr":
        st.warnings.push(`8051 直编器暂不支持 ${node.type}（面向 STM32/ESP32），已跳过`);
        asm.emit(0x00); // NOP
        break;
      case "uart_init":
        emitUartInitCode(st, node.baud);
        st.uartInited = true;
        break;
      case "uart_print": {
        if (!st.uartInited) {
          emitUartInitCode(st, 9600);
          st.uartInited = true;
        }
        st.needUartPuts = true;
        const text = node.newline ? `${node.text}\r\n` : node.text;
        const lbl = internString(st, text);
        asm.movDptrLabel(lbl);
        asm.lcall("_uart_puts");
        break;
      }
      case "uart_print_expr": {
        if (!st.uartInited) {
          emitUartInitCode(st, 9600);
          st.uartInited = true;
        }
        st.needUartPuts = true;
        st.needUartPrintU8 = true;
        if (node.label) {
          const lbl = internString(st, node.label);
          asm.movDptrLabel(lbl);
          asm.lcall("_uart_puts");
        }
        emitExpr(st, node.value);
        asm.lcall("_uart_print_u8");
        if (node.newline) {
          const crlf = internString(st, "\r\n");
          asm.movDptrLabel(crlf);
          asm.lcall("_uart_puts");
        }
        break;
      }
      case "seven_seg_show": {
        const dev = resolveDeviceOrFallback(
          st.ctx.sevenSegs,
          node.deviceId,
          { id: node.deviceId, segments: "P0", digits: "P2.0..3", segActiveHigh: true, digActiveLow: true },
          "数码管",
          st.warnings,
        );
        const seg = parseMcs51Port(dev.segments)?.sfrAddr ?? 0x80;
        const dm = /^P([0-3])(?:\.([0-7]))?/i.exec(dev.digits);
        const dig = dm ? parseMcs51Port(`P${dm[1]}`)?.sfrAddr ?? 0xa0 : 0xa0;
        const digStartBit = dm && dm[2] !== undefined ? Math.min(4, Number(dm[2])) : 0;
        st.needSeg4 = {
          segSfr: seg,
          digSfr: dig,
          digStartBit,
          segActiveHigh: dev.segActiveHigh,
          digActiveLow: dev.digActiveLow,
        };
        emitExpr(st, node.value);
        asm.lcall("_seg4_show");
        break;
      }
      case "lcd1602_clear":
      case "lcd1602_print":
      case "lcd1602_print_expr": {
        const dev = resolveDeviceOrFallback(
          st.ctx.lcd1602s,
          node.deviceId,
          { id: node.deviceId, data: "P0", rs: "P2.6", rw: "P2.5", e: "P2.7" },
          "LCD1602",
          st.warnings,
        );
        const dataSfr = parseMcs51Port(dev.data)?.sfrAddr ?? 0x80;
        const rsBit = parseMcs51Pin(dev.rs)?.bitAddr ?? 0xa6;
        const rwBit = parseMcs51Pin(dev.rw)?.bitAddr ?? 0xa5;
        const eBit = parseMcs51Pin(dev.e)?.bitAddr ?? 0xa7;
        st.needDelay = true;
        st.needLcd = { dataSfr, rsBit, rwBit, eBit };
        if (node.type === "lcd1602_clear") {
          asm.emit(0x74, 0x01); // MOV A, #0x01
          asm.lcall("_lcd_cmd");
        } else if (node.type === "lcd1602_print") {
          const addrCmd = (node.row ? 0xc0 : 0x80) + (Math.trunc(node.col) & 0x0f);
          asm.emit(0x74, addrCmd);
          asm.lcall("_lcd_cmd");
          const lbl = internString(st, node.text);
          asm.movDptrLabel(lbl);
          asm.lcall("_lcd_puts");
        } else {
          st.needLcdPrintU8 = true;
          const addrCmd = (node.row ? 0xc0 : 0x80) + (Math.trunc(node.col) & 0x0f);
          asm.emit(0x74, addrCmd);
          asm.lcall("_lcd_cmd");
          if (node.label.length > 0) {
            const lbl = internString(st, node.label);
            asm.movDptrLabel(lbl);
            asm.lcall("_lcd_puts");
          }
          emitExpr(st, node.value);
          asm.lcall("_lcd_print_u8");
        }
        break;
      }
      case "repeat": {
        if (st.loopCounterDepth >= 8) {
          throw new Error("repeat 嵌套深度超过上限 (8)");
        }
        const counterAddr = 0x60 + st.loopCounterDepth++;
        const times = Math.max(1, Math.min(255, Math.trunc(node.times)));
        const lp = asm.newLabel("REP");
        const contLbl = asm.newLabel("REP_STEP");
        const nextLbl = asm.newLabel("REP_CONT");
        const doneLbl = asm.newLabel("REP_END");
        asm.emit(0x75, counterAddr, times); // MOV counter, #times
        asm.label(lp);
        st.loopStack.push({ breakLbl: doneLbl, continueLbl: contLbl });
        emitStatements(st, node.body);
        st.loopStack.pop();
        asm.label(contLbl);
        asm.djnzDirect(counterAddr, nextLbl);
        asm.ljmp(doneLbl);
        asm.label(nextLbl);
        asm.ljmp(lp);
        asm.label(doneLbl);
        st.loopCounterDepth--;
        break;
      }
      case "for_range": {
        const addr = getVarAddr(st, node.varName);
        const from = Math.max(-32768, Math.min(32767, Math.trunc(node.from)));
        const to = Math.max(-32768, Math.min(32767, Math.trunc(node.to)));
        const step = Math.max(1, Math.min(32767, Math.abs(Math.trunc(node.step)) || 1));
        const f16 = from & 0xffff;
        const t16 = to & 0xffff;
        const bodyLbl = asm.newLabel("FOR");
        const contLbl = asm.newLabel("FOR_CONT");
        const doneLbl = asm.newLabel("FOR_END");
        asm.emit(0x75, addr, f16 & 0xff, 0x75, addr + 1, (f16 >> 8) & 0xff);
        asm.label(bodyLbl);
        st.loopStack.push({ breakLbl: doneLbl, continueLbl: contLbl });
        emitStatements(st, node.body);
        st.loopStack.pop();
        asm.label(contLbl);
        if (from <= to) {
          // 16-bit signed add step; exit if signed overflow (pos -> neg) or newVal > to
          asm.emit(0xe5, addr, 0x24, step & 0xff, 0xf5, addr);
          asm.emit(0xe5, addr + 1, 0x34, (step >> 8) & 0xff, 0xf5, addr + 1);
          // Compare to < newVal via sign-bit flip
          asm.emit(0x74, t16 & 0xff, 0xc3, 0x95, addr);
          asm.emit(0x74, ((t16 >> 8) & 0xff) ^ 0x80, 0xfa);
          asm.emit(0xe5, addr + 1, 0x64, 0x80, 0xfb);
          asm.emit(0xea, 0x9b); // C=1 if to < newVal
          asm.emit(0x50, 0x03);
          asm.ljmp(doneLbl);
        } else {
          // 16-bit signed sub step; exit if newVal < to
          asm.emit(0xe5, addr, 0xc3, 0x94, step & 0xff, 0xf5, addr);
          asm.emit(0xe5, addr + 1, 0x94, (step >> 8) & 0xff, 0xf5, addr + 1);
          // Compare newVal < to via sign-bit flip
          asm.emit(0xe5, addr, 0xc3, 0x94, t16 & 0xff);
          asm.emit(0xe5, addr + 1, 0x64, 0x80, 0xfa);
          asm.emit(0x74, ((t16 >> 8) & 0xff) ^ 0x80, 0xfb);
          asm.emit(0xea, 0x9b); // C=1 if newVal < to
          asm.emit(0x50, 0x03);
          asm.ljmp(doneLbl);
        }
        asm.ljmp(bodyLbl);
        asm.label(doneLbl);
        break;
      }
      case "break_loop": {
        const top = st.loopStack[st.loopStack.length - 1];
        if (!top) {
          st.warnings.push("break 必须位于循环积木内部");
          asm.emit(0x00); // NOP
        } else {
          asm.ljmp(top.breakLbl);
        }
        break;
      }
      case "continue_loop": {
        const top = st.loopStack[st.loopStack.length - 1];
        if (!top) {
          st.warnings.push("continue 必须位于循环积木内部");
          asm.emit(0x00); // NOP
        } else {
          asm.ljmp(top.continueLbl);
        }
        break;
      }
      case "while_cond": {
        const startLbl = asm.newLabel("WH");
        const endLbl = asm.newLabel("WH_END");
        asm.label(startLbl);
        emitExpr(st, node.cond);
        asm.jz16Long(endLbl);
        st.loopStack.push({ breakLbl: endLbl, continueLbl: startLbl });
        emitStatements(st, node.body);
        st.loopStack.pop();
        asm.ljmp(startLbl);
        asm.label(endLbl);
        break;
      }
      case "wait_until": {
        st.needDelay = true;
        const lpLbl = asm.newLabel("WU");
        const doneLbl = asm.newLabel("WU_END");
        asm.label(lpLbl);
        emitExpr(st, node.cond);
        asm.jnz16Long(doneLbl);
        asm.emit(0x7e, 0x00, 0x7f, 0x0a); // MOV R6, #0 ; MOV R7, #10 (10ms)
        asm.lcall("_delay_ms");
        asm.ljmp(lpLbl);
        asm.label(doneLbl);
        break;
      }
      case "if_else": {
        const elseLbl = asm.newLabel("ELSE");
        const endLbl = asm.newLabel("ENDIF");
        emitExpr(st, node.cond);
        asm.jz16Long(elseLbl);
        emitStatements(st, node.thenBody);
        if (node.elseBody.length > 0) {
          asm.ljmp(endLbl);
          asm.label(elseLbl);
          emitStatements(st, node.elseBody);
          asm.label(endLbl);
        } else {
          asm.label(elseLbl);
        }
        break;
      }
    }
  }
}

function emitRuntimeHelpers(st: CompileState): void {
  const { asm } = st;

  if (st.needDelay) {
    // 兼顾仿真速度与真实时序的可感知短延时（按 12T/1T 适当缩放）
    const inner = Math.max(4, Math.min(80, Math.round(st.ctx.clockHz / (st.ctx.cyclesPerMachine * 40_000))));
    const lpOuter = asm.newLabel("DLY_OUT");
    const lpInner = asm.newLabel("DLY_IN");
    const done = asm.newLabel("DLY_DONE");
    asm.label("_delay_ms");
    asm.emit(0xee, 0x4f); // MOV A, R6 ; ORL A, R7
    asm.emit(0x60, 0x00); // JZ done
    const jzPos = asm.bytes.length - 1;
    asm.label(lpOuter);
    asm.emit(0x7c, inner); // MOV R4, #inner
    asm.label(lpInner);
    asm.emit(0x00, 0xdc, 0xfd); // NOP ; DJNZ R4, -3
    asm.emit(0xef); // MOV A, R7
    asm.emit(0x70, 0x01, 0x1e); // JNZ +1 ; DEC R6
    asm.emit(0x1f); // DEC R7
    asm.emit(0xee, 0x4f); // MOV A, R6 ; ORL A, R7
    asm.emit(0x70, 0x00); // JNZ lpOuter
    const jnzPos = asm.bytes.length - 1;
    asm.label(done);
    asm.emit(0x22); // RET
    asm.bytes[jzPos] = (asm.bytes.length - 1 - (jzPos + 1)) & 0xff;
    // 回填 JNZ lpOuter
    const targetOuter = asm.getLabel(lpOuter);
    asm.bytes[jnzPos] = (targetOuter - (jnzPos + 1)) & 0xff;
  }

  if (st.needDelay50us) {
    // 精确校准约 50us 延时（兼容 12T/1T 及不同晶振）
    const targetCycles = Math.max(3, Math.round((st.ctx.clockHz / st.ctx.cyclesPerMachine) * 50e-6));
    const outer = Math.max(1, Math.min(250, Math.ceil(targetCycles / (200 * 3))));
    const inner = Math.max(1, Math.min(250, Math.round(targetCycles / (outer * 3))));
    const lpO = asm.newLabel("D50_O");
    const lpI = asm.newLabel("D50_I");
    asm.label("_delay_50us");
    asm.emit(0xc0, 0x00); // PUSH AR0 (save R0)
    asm.emit(0xc0, 0x01); // PUSH AR1 (save R1)
    asm.emit(0x78, outer); // MOV R0, #outer
    asm.label(lpO);
    asm.emit(0x79, inner); // MOV R1, #inner
    asm.label(lpI);
    asm.emit(0x00, 0xd9, 0xfd); // NOP ; DJNZ R1, -3
    asm.emit(0xd8, 0x00);
    const djO = asm.bytes.length - 1;
    asm.bytes[djO] = (asm.getLabel(lpO) - (djO + 1)) & 0xff;
    asm.emit(0xd0, 0x01); // POP AR1
    asm.emit(0xd0, 0x00); // POP AR0
    asm.emit(0x22); // RET
  }

  if (st.needUartPuts) {
    const lp = asm.newLabel("UP_LP");
    const done = asm.newLabel("UP_DONE");
    asm.label("_uart_puts");
    asm.label(lp);
    asm.emit(0xe4, 0x93); // CLR A ; MOVC A, @A+DPTR
    asm.jzLong(done);
    asm.emit(0xf5, SFR_SBUF); // MOV SBUF, A
    asm.emit(0x30, BIT_TI, 0xfd); // JNB TI, -3
    asm.emit(0xc2, BIT_TI); // CLR TI
    asm.emit(0xa3); // INC DPTR
    asm.ljmp(lp);
    asm.label(done);
    asm.emit(0x22); // RET
  }

  if (st.needUartPrintU8) {
    // 16-bit signed decimal printer -> UART (-32768..32767)
    const posLbl = asm.newLabel("U16_POS");
    const divTblLbl = asm.newLabel("U16_PTBL");
    const emitPow = (hi: number, lo: number, always: boolean) => {
      const subLp = asm.newLabel("U16_SUB");
      const subDone = asm.newLabel("U16_SD");
      const skipOut = asm.newLabel("U16_SK");
      asm.emit(0x7c, 0x00); // MOV R4, #0 (digit)
      asm.label(subLp);
      asm.emit(0xea, 0xc3, 0x94, lo); // A = lo ; CLR C ; SUBB A, #lo
      asm.emit(0xfd); // MOV R5, A
      asm.emit(0xeb, 0x94, hi); // A = hi ; SUBB A, #hi
      asm.emit(0x40, 0x00); // JC subDone
      const jcPos = asm.bytes.length - 1;
      asm.emit(0xfb, 0x8d, 0x02, 0x0c); // MOV R3, A ; MOV R2, R5 ; INC R4
      asm.sjmp(subLp);
      asm.label(subDone);
      asm.bytes[jcPos] = (asm.getLabel(subDone) - (jcPos + 1)) & 0xff;
      if (!always) {
        asm.emit(0xec, 0x4e); // MOV A, R4 ; ORL A, R6 (printed flag)
        asm.jzLong(skipOut);
      }
      asm.emit(0x7e, 0x01); // MOV R6, #1 (printed)
      asm.emit(0xec, 0x24, 0x30); // MOV A, R4 ; ADD A, #'0'
      asm.emit(0xf5, SFR_SBUF, 0x30, BIT_TI, 0xfd, 0xc2, BIT_TI);
      asm.label(skipOut);
    };
    asm.label("_uart_print_u8");
    asm.emit(0xfa, 0xab, SFR_B); // MOV R2, A (lo) ; MOV R3, B (hi)
    asm.emit(0xeb, 0x30, 0xe7, 0x00); // MOV A, R3 ; JNB ACC.7, pos
    const jnbPos = asm.bytes.length - 1;
    asm.emit(0x75, SFR_SBUF, 0x2d, 0x30, BIT_TI, 0xfd, 0xc2, BIT_TI); // putc('-')
    // Two's complement negate (R3:R2)
    asm.emit(0xea, 0xf4, 0x24, 0x01, 0xfa); // lo = (~lo) + 1
    asm.emit(0xeb, 0xf4, 0x34, 0x00, 0xfb); // hi = (~hi) + C
    asm.label(posLbl);
    asm.bytes[jnbPos] = (asm.getLabel(posLbl) - (jnbPos + 1)) & 0xff;
    asm.emit(0x7e, 0x00); // MOV R6, #0 (printed flag)
    emitPow(0x27, 0x10, false); // 10000
    emitPow(0x03, 0xe8, false); // 1000
    emitPow(0x00, 0x64, false); // 100
    emitPow(0x00, 0x0a, false); // 10
    asm.emit(0xea, 0x24, 0x30); // ones = R2 + '0'
    asm.emit(0xf5, SFR_SBUF, 0x30, BIT_TI, 0xfd, 0xc2, BIT_TI);
    asm.emit(0x22);
    void divTblLbl;
  }

  if (st.needSeg4) {
    // 4 位数码管动态扫描：支持 -999..9999（负数首位显示 '-' 段码 0x40）
    const { segSfr, digSfr, digStartBit, segActiveHigh, digActiveLow } = st.needSeg4;
    const lutLbl = asm.newLabel("SEG_LUT");
    const posLbl = asm.newLabel("SG_POS");
    const emitDigRaw = (digIdx: number) => {
      const bitMask = 1 << (digStartBit + digIdx);
      const digVal = digActiveLow ? (~bitMask) & 0xff : bitMask;
      if (!segActiveHigh) asm.emit(0xf4);
      asm.emit(0xf5, segSfr);
      asm.emit(0x75, digSfr, digVal);
      asm.emit(0x7c, 0x10, 0xdc, 0xfe);
    };
    const subCount = (hi: number, lo: number) => {
      const lp = asm.newLabel("SG_SUB");
      const dn = asm.newLabel("SG_SD");
      asm.emit(0x7e, 0x00); // MOV R6, #0
      asm.label(lp);
      asm.emit(0xea, 0xc3, 0x94, lo, 0xfd); // A = lo - #lo -> R5
      asm.emit(0xeb, 0x94, hi);
      asm.emit(0x40, 0x00);
      const jcPos = asm.bytes.length - 1;
      asm.emit(0xfb, 0x8d, 0x02, 0x0e); // MOV R3, A ; MOV R2, R5 ; INC R6
      asm.sjmp(lp);
      asm.label(dn);
      asm.bytes[jcPos] = (asm.getLabel(dn) - (jcPos + 1)) & 0xff;
      asm.emit(0xee); // MOV A, R6 (digit 0..9)
    };
    asm.label("_seg4_show");
    asm.emit(0xfa, 0xab, SFR_B); // R2 = lo, R3 = hi
    asm.emit(0x7f, 0x00); // R7 = 0 (isNegative)
    asm.emit(0xeb, 0x30, 0xe7, 0x00); // JNB hi.7, pos
    const jnbPos = asm.bytes.length - 1;
    asm.emit(0x7f, 0x01); // isNegative = 1
    asm.emit(0xea, 0xf4, 0x24, 0x01, 0xfa);
    asm.emit(0xeb, 0xf4, 0x34, 0x00, 0xfb);
    asm.label(posLbl);
    asm.bytes[jnbPos] = (asm.getLabel(posLbl) - (jnbPos + 1)) & 0xff;
    asm.movDptrLabel(lutLbl);
    // Digit 0: '-' if negative else thousands
    const notNegLbl = asm.newLabel("SG_NNEG");
    const afterD0 = asm.newLabel("SG_AD0");
    asm.emit(0xef, 0x60, 0x00); // MOV A, R7 ; JZ notNeg
    const jzNeg = asm.bytes.length - 1;
    asm.emit(0x74, 0x40); // '-' segment pattern
    asm.sjmp(afterD0);
    asm.label(notNegLbl);
    asm.bytes[jzNeg] = (asm.getLabel(notNegLbl) - (jzNeg + 1)) & 0xff;
    subCount(0x03, 0xe8); // 1000
    asm.emit(0x93); // MOVC A, @A+DPTR
    asm.label(afterD0);
    emitDigRaw(0);
    subCount(0x00, 0x64); // 100
    asm.emit(0x93);
    emitDigRaw(1);
    subCount(0x00, 0x0a); // 10
    asm.emit(0x93);
    emitDigRaw(2);
    asm.emit(0xea, 0x93); // ones
    emitDigRaw(3);
    asm.emit(0x22);
    asm.label(lutLbl);
    asm.emitBytes([0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f]);
  }

  if (st.needLcd) {
    const { dataSfr, rsBit, rwBit, eBit } = st.needLcd;
    const lp = asm.newLabel("LCD_LP");
    const done = asm.newLabel("LCD_DONE");
    asm.label("_lcd_cmd");
    asm.emit(0xc2, rsBit, 0xc2, rwBit); // RS=0, RW=0
    asm.emit(0xf5, dataSfr);
    asm.emit(0xd2, eBit, 0x00, 0x00, 0xc2, eBit, 0x22);

    asm.label("_lcd_data");
    asm.emit(0xd2, rsBit, 0xc2, rwBit); // RS=1, RW=0
    asm.emit(0xf5, dataSfr);
    asm.emit(0xd2, eBit, 0x00, 0x00, 0xc2, eBit, 0x22);

    asm.label("_lcd_init");
    for (const cmd of [0x38, 0x0c, 0x06, 0x01]) {
      asm.emit(0x74, cmd);
      asm.lcall("_lcd_cmd");
    }
    asm.emit(0x22);

    asm.label("_lcd_puts");
    asm.label(lp);
    asm.emit(0xe4, 0x93);
    asm.jzLong(done);
    asm.lcall("_lcd_data");
    asm.emit(0xa3);
    asm.ljmp(lp);
    asm.label(done);
    asm.emit(0x22);
  }

  if (st.needLcdPrintU8 && st.needLcd) {
    // 16-bit signed decimal printer -> LCD1602 (-32768..32767)
    const posLbl = asm.newLabel("L16_POS");
    const emitPow = (hi: number, lo: number) => {
      const subLp = asm.newLabel("L16_SUB");
      const subDone = asm.newLabel("L16_SD");
      const skipOut = asm.newLabel("L16_SK");
      asm.emit(0x7c, 0x00); // MOV R4, #0
      asm.label(subLp);
      asm.emit(0xea, 0xc3, 0x94, lo, 0xfd); // A = lo - #lo -> R5
      asm.emit(0xeb, 0x94, hi);
      asm.emit(0x40, 0x00);
      const jcPos = asm.bytes.length - 1;
      asm.emit(0xfb, 0x8d, 0x02, 0x0c); // MOV R3, A ; MOV R2, R5 ; INC R4
      asm.sjmp(subLp);
      asm.label(subDone);
      asm.bytes[jcPos] = (asm.getLabel(subDone) - (jcPos + 1)) & 0xff;
      asm.emit(0xec, 0x4e); // MOV A, R4 ; ORL A, R6
      asm.jzLong(skipOut);
      asm.emit(0x7e, 0x01); // R6 = 1
      asm.emit(0xec, 0x24, 0x30);
      asm.lcall("_lcd_data");
      asm.label(skipOut);
    };
    asm.label("_lcd_print_u8");
    asm.emit(0xfa, 0xab, SFR_B);
    asm.emit(0xeb, 0x30, 0xe7, 0x00);
    const jnbPos = asm.bytes.length - 1;
    asm.emit(0x74, 0x2d); // '-'
    asm.lcall("_lcd_data");
    asm.emit(0xea, 0xf4, 0x24, 0x01, 0xfa);
    asm.emit(0xeb, 0xf4, 0x34, 0x00, 0xfb);
    asm.label(posLbl);
    asm.bytes[jnbPos] = (asm.getLabel(posLbl) - (jnbPos + 1)) & 0xff;
    asm.emit(0x7e, 0x00); // printed = 0
    emitPow(0x27, 0x10);
    emitPow(0x03, 0xe8);
    emitPow(0x00, 0x64);
    emitPow(0x00, 0x0a);
    asm.emit(0xea, 0x24, 0x30);
    asm.lcall("_lcd_data");
    asm.emit(0x22);
  }

  if (st.needMul16) {
    // _mul16: (B:A) * (R3:R2) -> (B:A) low 16 bits
    asm.label("_mul16");
    asm.emit(0xfc, 0x85, SFR_B, 0x05); // R4 = llo, R5 = lhi
    asm.emit(0xea, 0x8c, SFR_B, 0xa4); // A=rlo, B=llo, MUL AB -> B:A = llo*rlo
    asm.emit(0xfe, 0x85, SFR_B, 0x07); // R6 = resLo, R7 = resHi_part
    asm.emit(0xec, 0x8b, SFR_B, 0xa4); // llo * rhi
    asm.emit(0x2f, 0xff); // add to R7
    asm.emit(0xed, 0x8a, SFR_B, 0xa4); // lhi * rlo
    asm.emit(0x2f, 0xf5, SFR_B, 0xee, 0x22); // B = resHi, A = resLo, RET
  }

  if (st.needDivMod16) {
    // _divmod16_s: (B:A) / (R3:R2) -> quotient (B:A), remainder (R3:R2)
    // Fast path for non-negative 8-bit operands uses native DIV AB (0x84)
    const slowLbl = asm.newLabel("DM16_SLOW");
    const divZeroLbl = asm.newLabel("DM16_ZERO");
    const posLLbl = asm.newLabel("DM16_PL");
    const posRLbl = asm.newLabel("DM16_PR");
    const divLp = asm.newLabel("DM16_LP");
    const noSub = asm.newLabel("DM16_NS");
    const doneQNeg = asm.newLabel("DM16_QN");
    const doneRNeg = asm.newLabel("DM16_RN");
    asm.label("_divmod16_s");
    // Check divisor == 0
    asm.emit(0xfc, 0x85, SFR_B, 0x05); // R4 = llo, R5 = lhi
    asm.emit(0xea, 0x4b); // MOV A, R2 ; ORL A, R3
    asm.jnzLong(divZeroLbl + "_skip");
    asm.label(divZeroLbl);
    asm.emit(0xe4, 0x75, SFR_B, 0x00, 0x7a, 0x00, 0x7b, 0x00, 0x22);
    asm.label(divZeroLbl + "_skip");
    // Fast path: lhi == 0 && rhi == 0 -> native DIV AB (0x84)
    asm.emit(0xed, 0x4b); // MOV A, R5 ; ORL A, R3
    asm.jnzLong(slowLbl);
    asm.emit(0xec, 0x8a, SFR_B, 0x84); // MOV A, R4 ; MOV B, R2 ; DIV AB
    asm.emit(0xaa, SFR_B, 0x7b, 0x00, 0x75, SFR_B, 0x00, 0x22); // rem=(0:B), q=(0:A)
    asm.label(slowLbl);
    // R0 = sign flags (bit0 = remNeg = lNeg, bit1 = qNeg = lNeg ^ rNeg)
    asm.emit(0x78, 0x00); // MOV R0, #0
    asm.emit(0xed, 0x30, 0xe7, 0x00); // JNB lhi.7, posL
    const jnbL = asm.bytes.length - 1;
    asm.emit(0x78, 0x03); // remNeg=1, qNeg=1
    asm.emit(0xec, 0xf4, 0x24, 0x01, 0xfc);
    asm.emit(0xed, 0xf4, 0x34, 0x00, 0xfd);
    asm.label(posLLbl);
    asm.bytes[jnbL] = (asm.getLabel(posLLbl) - (jnbL + 1)) & 0xff;
    asm.emit(0xeb, 0x30, 0xe7, 0x00); // JNB rhi.7, posR
    const jnbR = asm.bytes.length - 1;
    asm.emit(0xe8, 0x64, 0x02, 0xf8); // flip qNeg
    asm.emit(0xea, 0xf4, 0x24, 0x01, 0xfa);
    asm.emit(0xeb, 0xf4, 0x34, 0x00, 0xfb);
    asm.label(posRLbl);
    asm.bytes[jnbR] = (asm.getLabel(posRLbl) - (jnbR + 1)) & 0xff;
    // Unsigned 16/16 restoring division: dividend/quotient=(R5:R4), divisor=(R3:R2), rem=(R7:R6), cnt=R1
    asm.emit(0x7e, 0x00, 0x7f, 0x00, 0x79, 0x10);
    asm.label(divLp);
    asm.emit(0xc3, 0xec, 0x33, 0xfc, 0xed, 0x33, 0xfd); // shift (R5:R4) left
    asm.emit(0xee, 0x33, 0xfe, 0xef, 0x33, 0xff); // shift into (R7:R6)
    // Compare (R7:R6) >= (R3:R2)
    asm.emit(0xee, 0xc3, 0x9a, 0xc0, SFR_ACC);
    asm.emit(0xef, 0x9b, 0x40, 0x00); // JC noSub
    const jcPos = asm.bytes.length - 1;
    asm.emit(0xff, 0xd0, 0x06, 0x0c); // R7=A, POP R6, INC R4
    asm.sjmp(noSub + "_end");
    asm.label(noSub);
    asm.bytes[jcPos] = (asm.getLabel(noSub) - (jcPos + 1)) & 0xff;
    asm.emit(0xd0, SFR_ACC); // discard subtracted lo
    asm.label(noSub + "_end");
    asm.emit(0xd9, 0x00); // DJNZ R1, divLp
    const djnzPos = asm.bytes.length - 1;
    asm.bytes[djnzPos] = (asm.getLabel(divLp) - (djnzPos + 1)) & 0xff;
    // Move remainder to (R3:R2), quotient to (B:A), apply signs
    asm.emit(0xe8, 0x30, 0xe1, 0x00); // JNB R0.1, doneQNeg (skip negate q)
    const jnbQ = asm.bytes.length - 1;
    asm.emit(0xec, 0xf4, 0x24, 0x01, 0xfc);
    asm.emit(0xed, 0xf4, 0x34, 0x00, 0xfd);
    asm.label(doneQNeg);
    asm.bytes[jnbQ] = (asm.getLabel(doneQNeg) - (jnbQ + 1)) & 0xff;
    asm.emit(0xe8, 0x30, 0xe0, 0x00); // JNB R0.0, doneRNeg
    const jnbRm = asm.bytes.length - 1;
    asm.emit(0xee, 0xf4, 0x24, 0x01, 0xfe);
    asm.emit(0xef, 0xf4, 0x34, 0x00, 0xff);
    asm.label(doneRNeg);
    asm.bytes[jnbRm] = (asm.getLabel(doneRNeg) - (jnbRm + 1)) & 0xff;
    asm.emit(0x8e, 0x02, 0x8f, 0x03); // R2=R6, R3=R7
    asm.emit(0xec, 0x8d, SFR_B, 0x22); // A=R4, B=R5, RET
  }

  if (st.needBuzzer) {
    const { bitAddr, passive } = st.needBuzzer;
    const lp = asm.newLabel("BZ_LP");
    const done = asm.newLabel("BZ_DONE");
    asm.label("_buzzer_beep");
    if (passive) {
      // R5 = half-period DJNZ loop count, R6:R7 = toggle count
      asm.emit(0xee, 0x4f); // MOV A, R6 ; ORL A, R7
      asm.jzLong(done);
      asm.label(lp);
      asm.emit(0xb2, bitAddr); // CPL pin
      asm.emit(0xac, 0x05); // MOV R4, direct(0x05 = R5)
      asm.emit(0xdc, 0xfe); // DJNZ R4, -2
      // Decrement 16-bit R6:R7
      asm.emit(0xef); // MOV A, R7
      asm.emit(0x70, 0x01, 0x1e); // JNZ +1 ; DEC R6
      asm.emit(0x1f); // DEC R7
      asm.emit(0xee, 0x4f); // MOV A, R6 ; ORL A, R7
      asm.jnzLong(lp);
      asm.label(done);
      asm.emit(0xc2, bitAddr, 0x22); // CLR pin ; RET
    } else {
      asm.emit(0xd2, bitAddr);
      asm.lcall("_delay_ms");
      asm.emit(0xc2, bitAddr, 0x22);
    }
  }

  if (st.needHc595) {
    const { serBit, sckBit, rckBit } = st.needHc595;
    const lp = asm.newLabel("HC_LP");
    asm.label("_hc595_write");
    asm.emit(0x7a, 0x08); // MOV R2, #8
    asm.label(lp);
    asm.emit(0x33); // RLC A (MSB -> C)
    asm.emit(0x50, 0x04); // JNC +4 (skip SETB + SJMP)
    asm.emit(0xd2, serBit, 0x80, 0x02); // SETB ser ; SJMP +2
    asm.emit(0xc2, serBit); // CLR ser
    asm.emit(0xd2, sckBit, 0xc2, sckBit); // pulse SCK
    asm.djnzR2(lp);
    asm.emit(0xd2, rckBit, 0xc2, rckBit, 0x22); // pulse RCK ; RET
  }

  if (st.needStepper) {
    const { aBit, bBit, cBit, dBit, activeHigh } = st.needStepper;
    const lp = asm.newLabel("STP_LP");
    const ph1 = asm.newLabel("STP_P1");
    const ph2 = asm.newLabel("STP_P2");
    const ph3 = asm.newLabel("STP_P3");
    const settle = asm.newLabel("STP_DLY");
    const setPhase = (onIdx: number) => {
      const bits = [aBit, bBit, cBit, dBit];
      bits.forEach((b, i) => {
        const on = i === onIdx;
        const high = on === activeHigh;
        asm.emit(high ? 0xd2 : 0xc2, b);
      });
    };
    asm.label("_stepper_step");
    asm.emit(0x78, 0x00); // MOV R0, #0 (phase index)
    asm.label(lp);
    asm.emit(0xe8, 0x54, 0x03); // MOV A, R0 ; ANL A, #3
    asm.emit(0x70, 0x00); // JNZ ph1
    const jnz1 = asm.bytes.length - 1;
    setPhase(0);
    asm.sjmp(settle);
    asm.label(ph1);
    asm.bytes[jnz1] = (asm.getLabel(ph1) - (jnz1 + 1)) & 0xff;
    asm.emit(0xb4, 0x01, 0x00); // CJNE A, #1, ph2
    const cjne1 = asm.bytes.length - 1;
    setPhase(1);
    asm.sjmp(settle);
    asm.label(ph2);
    asm.bytes[cjne1] = (asm.getLabel(ph2) - (cjne1 + 1)) & 0xff;
    asm.emit(0xb4, 0x02, 0x00); // CJNE A, #2, ph3
    const cjne2 = asm.bytes.length - 1;
    setPhase(2);
    asm.sjmp(settle);
    asm.label(ph3);
    asm.bytes[cjne2] = (asm.getLabel(ph3) - (cjne2 + 1)) & 0xff;
    setPhase(3);
    asm.label(settle);
    // 保护 R2/R3/R0（_delay_ms 使用 R4/R6/R7，保留 R2/R3/R0）
    asm.emit(0xc0, 0x06, 0xc0, 0x07); // PUSH R6, PUSH R7 (direct 0x06, 0x07)
    asm.lcall("_delay_ms");
    asm.emit(0xd0, 0x07, 0xd0, 0x06); // POP R7, POP R6
    // R3==0 正转 R0++，否则 R0--
    asm.emit(0xeb, 0x70, 0x03, 0x08, 0x80, 0x01, 0x18); // MOV A, R3 ; JNZ +3 ; INC R0 ; SJMP +1 ; DEC R0
    const nextLbl = asm.newLabel("STP_NEXT");
    const doneLbl = asm.newLabel("STP_END");
    asm.djnzR2(nextLbl);
    asm.ljmp(doneLbl);
    asm.label(nextLbl);
    asm.ljmp(lp);
    asm.label(doneLbl);
    asm.emit(0x22);
  }

  if (st.needMatrix) {
    const { rowSfr, colSfr, rowActiveHigh, colActiveLow } = st.needMatrix;
    asm.label("_matrix_row");
    asm.emit(0x54, 0x07); // ANL A, #0x07
    asm.emit(0xfa); // MOV R2, A
    asm.emit(0x74, 0x01); // MOV A, #0x01
    asm.emit(0xba, 0x00, 0x02); // CJNE R2, #0, +2 (skip SJMP)
    asm.emit(0x80, 0x03); // SJMP +3 (skip RL A; DJNZ)
    asm.emit(0x23); // RL A
    asm.emit(0xda, 0xfd); // DJNZ R2, -3
    if (!rowActiveHigh) asm.emit(0xf4); // CPL A
    asm.emit(0xf5, rowSfr); // MOV rowSfr, A
    asm.emit(0xe5, SFR_B); // MOV A, B
    if (colActiveLow) asm.emit(0xf4); // CPL A
    asm.emit(0xf5, colSfr); // MOV colSfr, A
    asm.emit(0x22); // RET
  }

  if (st.needKeypad) {
    const { portSfr } = st.needKeypad;
    const rowLp = asm.newLabel("KP_ROW");
    const nextRow = asm.newLabel("KP_NEXT");
    const colLp = asm.newLabel("KP_COL");
    const found = asm.newLabel("KP_FOUND");
    asm.label("_keypad_scan");
    asm.emit(0x7a, 0x00); // MOV R2, #0 (row)
    asm.emit(0x7b, 0xfe); // MOV R3, #0xFE (row drive mask)
    asm.label(rowLp);
    asm.emit(0x8b, portSfr); // MOV portSfr, R3
    asm.emit(0x00); // NOP
    asm.emit(0xe5, portSfr); // MOV A, portSfr
    asm.emit(0xf4); // CPL A
    asm.emit(0xc4); // SWAP A
    asm.emit(0x54, 0x0f); // ANL A, #0x0F
    asm.jzLong(nextRow);
    asm.emit(0x7c, 0x00); // MOV R4, #0 (col)
    asm.label(colLp);
    asm.emit(0x13); // RRC A
    asm.emit(0x40, 0x00); // JC found
    const jcPos = asm.bytes.length - 1;
    asm.emit(0x0c); // INC R4
    asm.sjmp(colLp);
    asm.label(found);
    asm.bytes[jcPos] = (asm.getLabel(found) - (jcPos + 1)) & 0xff;
    asm.emit(0xea, 0x23, 0x23, 0x2c, 0x04); // MOV A, R2 ; RL A ; RL A ; ADD A, R4 ; INC A
    asm.emit(0x75, portSfr, 0xff); // MOV portSfr, #0xFF
    asm.emit(0x22); // RET
    asm.label(nextRow);
    asm.emit(0xeb, 0x23, 0xfb); // MOV A, R3 ; RL A ; MOV R3, A
    asm.emit(0x0a); // INC R2
    asm.emit(0xea, 0x64, 0x04); // MOV A, R2 ; XRL A, #4
    asm.jnzLong(rowLp);
    asm.emit(0x75, portSfr, 0xff); // MOV portSfr, #0xFF
    asm.emit(0xe4, 0x22); // CLR A ; RET
  }

  if (st.needDs18b20) {
    const { dqBit } = st.needDs18b20;
    const owScale = Math.max(
      1,
      Math.min(12, Math.round(st.ctx.clockHz / (st.ctx.cyclesPerMachine * 921_600))),
    );
    const delayLp = asm.newLabel("OW_DLP");
    const wrLp = asm.newLabel("OW_WR");
    const rdLp = asm.newLabel("OW_RD");
    const pollLp = asm.newLabel("DS_POLL");
    const convDone = asm.newLabel("DS_DONE");
    const absent = asm.newLabel("DS_ABS");

    // _ow_delay: R4 = count
    asm.label("_ow_delay");
    if (owScale === 1) {
      asm.emit(0xdc, 0xfe, 0x22); // DJNZ R4, -2 ; RET
    } else {
      asm.emit(0x78, owScale); // MOV R0, #owScale
      asm.label(delayLp);
      asm.emit(0xa9, 0x04); // MOV R1, 0x04 (R4)
      asm.emit(0xd9, 0xfe); // DJNZ R1, -2
      asm.emit(0xd8, 0xfa); // DJNZ R0, -6
      asm.emit(0x22); // RET
    }

    // _ow_reset: returns C=0 if device present, C=1 if absent
    asm.label("_ow_reset");
    asm.emit(0xd2, dqBit); // SETB dq
    asm.emit(0xc2, dqBit); // CLR dq
    asm.emit(0x7c, 150); asm.lcall("_ow_delay");
    asm.emit(0x7c, 150); asm.lcall("_ow_delay");
    asm.emit(0xd2, dqBit); // SETB dq
    asm.emit(0x7c, 28); asm.lcall("_ow_delay");
    asm.emit(0xa2, dqBit); // MOV C, dq
    asm.emit(0x7c, 200); asm.lcall("_ow_delay");
    asm.emit(0x22); // RET

    // _ow_write_byte: A = byte (uses R2, R4)
    asm.label("_ow_write_byte");
    asm.emit(0x7a, 0x08); // MOV R2, #8
    asm.label(wrLp);
    asm.emit(0x13); // RRC A (LSB -> C)
    asm.emit(0xc2, dqBit); // CLR dq
    asm.emit(0x50, 0x02); // JNC +2 (keep low for 0)
    asm.emit(0xd2, dqBit); // SETB dq (release for 1)
    asm.emit(0x7c, 30); asm.lcall("_ow_delay");
    asm.emit(0xd2, dqBit); // SETB dq
    asm.djnzR2(wrLp);
    asm.emit(0x22); // RET

    // _ow_read_bit: returns bit in C (uses R4)
    asm.label("_ow_read_bit");
    asm.emit(0xc2, dqBit); // CLR dq
    asm.emit(0xd2, dqBit); // SETB dq
    asm.emit(0x00, 0x00); // NOP ; NOP
    asm.emit(0xa2, dqBit); // MOV C, dq
    asm.emit(0x7c, 25); asm.lcall("_ow_delay");
    asm.emit(0x22); // RET

    // _ow_read_byte: returns byte in A (uses R2, R3, R4)
    asm.label("_ow_read_byte");
    asm.emit(0x7a, 0x08, 0x7b, 0x00); // MOV R2, #8 ; MOV R3, #0
    asm.label(rdLp);
    asm.lcall("_ow_read_bit");
    asm.emit(0xeb, 0x13, 0xfb); // MOV A, R3 ; RRC A ; MOV R3, A
    asm.djnzR2(rdLp);
    asm.emit(0xeb, 0x22); // MOV A, R3 ; RET

    // _ds18b20_read_c: returns integer C (0 if absent/negative) in A
    asm.label("_ds18b20_read_c");
    asm.lcall("_ow_reset");
    asm.emit(0x50, 0x03); asm.ljmp(absent); // JC absent
    asm.emit(0x74, 0xcc); asm.lcall("_ow_write_byte"); // SKIP ROM
    asm.emit(0x74, 0x44); asm.lcall("_ow_write_byte"); // CONVERT T
    asm.emit(0x7d, 0x00, 0x7e, 0x00); // MOV R5, #0 ; MOV R6, #0
    asm.label(pollLp);
    asm.lcall("_ow_read_bit");
    asm.emit(0x50, 0x03); asm.ljmp(convDone); // JC convDone
    const pollNext = asm.newLabel("DS_PN");
    asm.emit(0xde, 0x02); // DJNZ R6, +2 (skip 2B SJMP -> LJMP pollLp)
    asm.sjmp(pollNext);
    asm.ljmp(pollLp);
    asm.label(pollNext);
    asm.emit(0xdd, 0x03); // DJNZ R5, +3 (skip 3B LJMP absent -> LJMP pollLp)
    asm.ljmp(absent);
    asm.ljmp(pollLp);

    asm.label(convDone);
    asm.lcall("_ow_reset");
    asm.emit(0x50, 0x03); asm.ljmp(absent); // JC absent
    asm.emit(0x74, 0xcc); asm.lcall("_ow_write_byte"); // SKIP ROM
    asm.emit(0x74, 0xbe); asm.lcall("_ow_write_byte"); // READ SCRATCHPAD
    asm.lcall("_ow_read_byte");
    asm.emit(0xfd); // MOV R5, A (lo)
    asm.lcall("_ow_read_byte");
    asm.emit(0xfe); // MOV R6, A (hi)
    asm.emit(0xee, 0x54, 0x80); // MOV A, R6 ; ANL A, #0x80
    asm.jnzLong(absent);
    // Combine ((hi << 4) & 0xF0) | ((lo >> 4) & 0x0F)
    asm.emit(0xed, 0xc4, 0x54, 0x0f, 0xfd); // MOV A, R5 ; SWAP A ; ANL A, #0x0F ; MOV R5, A
    asm.emit(0xee, 0xc4, 0x54, 0xf0, 0x4d, 0x22); // MOV A, R6 ; SWAP A ; ANL A, #0xF0 ; ORL A, R5 ; RET
    asm.label(absent);
    asm.emit(0xe4, 0x22); // CLR A ; RET
  }

  if (st.needAt24c02) {
    const { sclBit, sdaBit, devAddr } = st.needAt24c02;
    const devW = (0xa0 | ((devAddr & 7) << 1)) & 0xff;
    const devR = (devW | 1) & 0xff;
    const sendLp = asm.newLabel("I2C_SL");
    const recvLp = asm.newLabel("I2C_RL");

    asm.label("_i2c_start");
    asm.emit(0xd2, sdaBit, 0xd2, sclBit, 0x00, 0xc2, sdaBit, 0x00, 0xc2, sclBit, 0x22);

    asm.label("_i2c_stop");
    asm.emit(0xc2, sdaBit, 0x00, 0xd2, sclBit, 0x00, 0xd2, sdaBit, 0x22);

    // _i2c_send: A = byte (uses R2)
    asm.label("_i2c_send");
    asm.emit(0x7a, 0x08); // MOV R2, #8
    asm.label(sendLp);
    asm.emit(0x33, 0x92, sdaBit); // RLC A ; MOV sda, C
    asm.emit(0xd2, sclBit, 0x00, 0xc2, sclBit); // SETB scl ; NOP ; CLR scl
    asm.djnzR2(sendLp);
    asm.emit(0xd2, sdaBit, 0xd2, sclBit, 0x00, 0xc2, sclBit, 0x22); // ACK clock

    // _i2c_recv_nack: returns A (uses R2, R3)
    asm.label("_i2c_recv_nack");
    asm.emit(0xd2, sdaBit, 0x7a, 0x08, 0x7b, 0x00); // SETB sda ; MOV R2, #8 ; MOV R3, #0
    asm.label(recvLp);
    asm.emit(0xd2, sclBit, 0x00, 0xa2, sdaBit); // SETB scl ; NOP ; MOV C, sda
    asm.emit(0xeb, 0x33, 0xfb); // MOV A, R3 ; RLC A ; MOV R3, A
    asm.emit(0xc2, sclBit); // CLR scl
    asm.djnzR2(recvLp);
    asm.emit(0xd2, sdaBit, 0xd2, sclBit, 0x00, 0xc2, sclBit, 0xeb, 0x22); // NACK + return A

    // _at24c02_write: R5 = wordAddr, R6 = val
    asm.label("_at24c02_write");
    asm.lcall("_i2c_start");
    asm.emit(0x74, devW); asm.lcall("_i2c_send");
    asm.emit(0xed); asm.lcall("_i2c_send"); // MOV A, R5
    asm.emit(0xee); asm.lcall("_i2c_send"); // MOV A, R6
    asm.lcall("_i2c_stop");
    asm.emit(0x22);

    // _at24c02_read: A = wordAddr, returns A
    asm.label("_at24c02_read");
    asm.emit(0xfd); // MOV R5, A
    asm.lcall("_i2c_start");
    asm.emit(0x74, devW); asm.lcall("_i2c_send");
    asm.emit(0xed); asm.lcall("_i2c_send"); // MOV A, R5
    asm.lcall("_i2c_start");
    asm.emit(0x74, devR); asm.lcall("_i2c_send");
    asm.lcall("_i2c_recv_nack");
    asm.emit(0xfd); // MOV R5, A (save read byte)
    asm.lcall("_i2c_stop");
    asm.emit(0xed, 0x22); // MOV A, R5 ; RET
  }

  if (st.needDs1302) {
    const { rstBit, sclkBit, ioBit } = st.needDs1302;
    const txLp = asm.newLabel("RTC_TX");
    const rdTxLp = asm.newLabel("RTC_RTX");
    const rdLp = asm.newLabel("RTC_RD");
    const rdNext = asm.newLabel("RTC_RN");
    const rdDone = asm.newLabel("RTC_RDN");

    // _to_bcd: A (0..99) -> A (BCD)
    asm.label("_to_bcd");
    asm.emit(0x75, SFR_B, 0x0a); // MOV B, #10
    asm.emit(0x84); // DIV AB (A=tens, B=ones)
    asm.emit(0xc4, 0x54, 0xf0); // SWAP A ; ANL A, #0xF0
    asm.emit(0x45, SFR_B); // ORL A, B
    asm.emit(0x22); // RET

    // _from_bcd: A (BCD) -> A (binary)
    asm.label("_from_bcd");
    asm.emit(0xff); // MOV R7, A
    asm.emit(0xc4, 0x54, 0x0f); // SWAP A ; ANL A, #0x0F (tens)
    asm.emit(0x75, SFR_B, 0x0a); // MOV B, #10
    asm.emit(0xa4); // MUL AB
    asm.emit(0xfe); // MOV R6, A
    asm.emit(0xef, 0x54, 0x0f); // MOV A, R7 ; ANL A, #0x0F (ones)
    asm.emit(0x2e, 0x22); // ADD A, R6 ; RET

    // _ds1302_tx_byte: sends A LSB-first (uses R2)
    asm.label("_ds1302_tx_byte");
    asm.emit(0x7a, 0x08); // MOV R2, #8
    asm.label(txLp);
    asm.emit(0x13); // RRC A
    asm.emit(0x92, ioBit); // MOV io, C
    asm.emit(0xd2, sclkBit, 0xc2, sclkBit); // SETB sclk ; CLR sclk
    asm.djnzR2(txLp);
    asm.emit(0x22);

    // _ds1302_write_reg: R6 = cmd, R7 = val (preserves R3/R4/R5)
    asm.label("_ds1302_write_reg");
    asm.emit(0xc2, rstBit, 0xc2, sclkBit, 0xd2, rstBit);
    asm.emit(0xee); // MOV A, R6
    asm.lcall("_ds1302_tx_byte");
    asm.emit(0xef); // MOV A, R7
    asm.lcall("_ds1302_tx_byte");
    asm.emit(0xc2, rstBit, 0xd2, ioBit, 0x22);

    // _ds1302_read_reg: A = cmd, returns raw byte in A
    asm.label("_ds1302_read_reg");
    asm.emit(0xc2, rstBit, 0xc2, sclkBit, 0xd2, rstBit);
    asm.emit(0x7a, 0x07); // MOV R2, #7 (first 7 bits with full SCLK pulse)
    asm.label(rdTxLp);
    asm.emit(0x13); // RRC A
    asm.emit(0x92, ioBit);
    asm.emit(0xd2, sclkBit, 0xc2, sclkBit);
    asm.djnzR2(rdTxLp);
    // 8th cmd bit: raise SCLK only so first falling edge outputs data bit 0
    asm.emit(0x13); // RRC A
    asm.emit(0x92, ioBit);
    asm.emit(0xd2, sclkBit); // SCLK = 1
    asm.emit(0xd2, ioBit); // release IO for input
    asm.emit(0xe4, 0x7a, 0x08); // CLR A ; MOV R2, #8
    asm.label(rdLp);
    asm.emit(0xc2, sclkBit); // SCLK = 0 (device shifts out bit)
    asm.emit(0xa2, ioBit); // MOV C, io
    asm.emit(0x13); // RRC A (LSB-first)
    asm.djnzR2(rdNext);
    asm.sjmp(rdDone);
    asm.label(rdNext);
    asm.emit(0xd2, sclkBit); // SCLK = 1
    asm.sjmp(rdLp);
    asm.label(rdDone);
    asm.emit(0xc2, rstBit, 0x22);

    // _ds1302_set_time: R3 = h, R4 = m, R5 = s
    asm.label("_ds1302_set_time");
    // WP = 0
    asm.emit(0x7e, 0x8e, 0x7f, 0x00);
    asm.lcall("_ds1302_write_reg");
    // sec = to_bcd(s % 60) & 0x7F
    asm.emit(0xed, 0x75, SFR_B, 0x3c, 0x84, 0xe5, SFR_B);
    asm.lcall("_to_bcd");
    asm.emit(0x54, 0x7f, 0xff, 0x7e, 0x80);
    asm.lcall("_ds1302_write_reg");
    // min = to_bcd(m % 60)
    asm.emit(0xec, 0x75, SFR_B, 0x3c, 0x84, 0xe5, SFR_B);
    asm.lcall("_to_bcd");
    asm.emit(0xff, 0x7e, 0x82);
    asm.lcall("_ds1302_write_reg");
    // hour = to_bcd(h % 24) & 0x3F
    asm.emit(0xeb, 0x75, SFR_B, 0x18, 0x84, 0xe5, SFR_B);
    asm.lcall("_to_bcd");
    asm.emit(0x54, 0x3f, 0xff, 0x7e, 0x84);
    asm.lcall("_ds1302_write_reg");
    // WP = 0x80
    asm.emit(0x7e, 0x8e, 0x7f, 0x80);
    asm.lcall("_ds1302_write_reg");
    asm.emit(0x22);
  }

  if (st.needEncoder) {
    const { aBit, bBit } = st.needEncoder;
    const encIdle = asm.newLabel("ENC_IDLE");
    const encCcw = asm.newLabel("ENC_CCW");
    const encDone = asm.newLabel("ENC_DONE");
    // _encoder_step: returns 0 (idle), 1 (CW), 2 (CCW) in A
    asm.label("_encoder_step");
    asm.emit(0xa2, aBit, 0xe4, 0x33, 0xfe); // MOV C, a ; CLR A ; RLC A ; MOV R6, A
    asm.emit(0xe5, IRAM_ENC_PREV); // MOV A, prev
    asm.emit(0x60, 0x00); // JZ encIdle
    const jzPrevPos = asm.bytes.length - 1;
    asm.emit(0xee); // MOV A, R6 (cur a)
    asm.emit(0x70, 0x00); // JNZ encIdle
    const jnzCurPos = asm.bytes.length - 1;
    // falling edge of A: if B==1 -> CW(1) else CCW(2)
    asm.emit(0x30, bBit, 0x00); // JNB bBit, encCcw
    const jnbBPos = asm.bytes.length - 1;
    asm.emit(0x74, 0x01); // MOV A, #1 (CW)
    asm.sjmp(encDone);
    asm.label(encCcw);
    asm.emit(0x74, 0x02); // MOV A, #2 (CCW)
    asm.sjmp(encDone);
    asm.label(encIdle);
    asm.emit(0xe4); // CLR A (0)
    asm.label(encDone);
    asm.emit(0x8e, IRAM_ENC_PREV); // MOV IRAM_ENC_PREV, R6
    asm.emit(0x22);
    const idlePc = asm.getLabel(encIdle);
    const ccwPc = asm.getLabel(encCcw);
    asm.bytes[jzPrevPos] = (idlePc - (jzPrevPos + 1)) & 0xff;
    asm.bytes[jnzCurPos] = (idlePc - (jnzCurPos + 1)) & 0xff;
    asm.bytes[jnbBPos] = (ccwPc - (jnbBPos + 1)) & 0xff;
  }

  if (st.needRng) {
    // _rng_range: A = min, B = max -> returns A in [min, max]
    const retMinLbl = asm.newLabel("RNG_RETMIN");
    const seedOkLbl = asm.newLabel("RNG_SOK");
    const noTapLbl = asm.newLabel("RNG_NTAP");
    const noModLbl = asm.newLabel("RNG_NMOD");
    const addMinLbl = asm.newLabel("RNG_ADD");
    asm.label("_rng_range");
    asm.emit(0xfa, 0xab, SFR_B); // MOV R2, A (min) ; MOV R3, B (max)
    asm.emit(0xeb, 0xc3, 0x9a); // MOV A, R3 ; CLR C ; SUBB A, R2
    asm.emit(0x40, 0x03); // JC +3 (min > max)
    asm.jnzLong(seedOkLbl);
    asm.label(retMinLbl);
    asm.emit(0xea, 0x22); // MOV A, R2 ; RET
    asm.label(seedOkLbl);
    asm.emit(0x04, 0xfc); // INC A ; MOV R4, A (span = max - min + 1, 0 means 256)
    asm.emit(0xe5, IRAM_RNG_SEED); // MOV A, seed
    asm.emit(0x70, 0x02, 0x74, 0xa7); // JNZ +2 ; MOV A, #0xA7
    asm.emit(0xc3, 0x13); // CLR C ; RRC A
    asm.emit(0x50, 0x02, 0x64, 0xb8); // JNC noTap ; XRL A, #0xB8
    asm.label(noTapLbl);
    asm.emit(0xf5, IRAM_RNG_SEED); // MOV seed, A
    asm.emit(0xec, 0x60, 0x00); // MOV A, R4 ; JZ noMod
    const jzNoModPos = asm.bytes.length - 1;
    asm.emit(0xf5, SFR_B, 0xe5, IRAM_RNG_SEED, 0x84, 0xe5, SFR_B); // MOV B, R4 ; MOV A, seed ; DIV AB ; MOV A, B
    asm.sjmp(addMinLbl);
    asm.label(noModLbl);
    asm.emit(0xe5, IRAM_RNG_SEED);
    asm.label(addMinLbl);
    asm.emit(0x2a, 0x22); // ADD A, R2 ; RET
    asm.bytes[jzNoModPos] = (asm.getLabel(noModLbl) - (jzNoModPos + 1)) & 0xff;
  }

  if (st.needMapScale) {
    // _map_scale: R2 = diff (0..255), R3 = outSpan (0..255), R4 = inSpan (1..255) -> A = (diff * outSpan) / inSpan
    const divLp = asm.newLabel("MAP_DIVLP");
    const noSub = asm.newLabel("MAP_NOSUB");
    asm.label("_map_scale");
    asm.emit(0xea, 0x8b, SFR_B, 0xa4); // MOV A, R2 ; MOV B, R3 ; MUL AB (B:A = product)
    asm.emit(0xfd, 0xae, SFR_B); // MOV R5, A (lo) ; MOV R6, B (hi)
    asm.emit(0x7b, 0x00, 0x7f, 0x10); // MOV R3, #0 (rem) ; MOV R7, #16 (bits)
    asm.label(divLp);
    asm.emit(0xc3, 0xed, 0x33, 0xfd); // CLR C ; MOV A, R5 ; RLC A ; MOV R5, A
    asm.emit(0xee, 0x33, 0xfe); // MOV A, R6 ; RLC A ; MOV R6, A
    asm.emit(0xeb, 0x33, 0xfb); // MOV A, R3 ; RLC A ; MOV R3, A
    asm.emit(0x40, 0x05); // JC doSub (rem overflowed 8-bit)
    asm.emit(0xc3, 0x9c, 0x40, 0x00); // CLR C ; SUBB A, R4 ; JC noSub
    const jcNoSubPos = asm.bytes.length - 1;
    asm.emit(0xfb, 0x0d, 0x80, 0x02); // MOV R3, A ; INC R5 ; SJMP +2
    asm.emit(0xc3, 0x9c, 0xfb, 0x0d); // doSub: CLR C ; SUBB A, R4 ; MOV R3, A ; INC R5
    asm.label(noSub);
    asm.bytes[jcNoSubPos] = (asm.getLabel(noSub) - (jcNoSubPos + 1)) & 0xff;
    asm.emit(0xdf, 0x00); // DJNZ R7, divLp
    const djnzPos = asm.bytes.length - 1;
    asm.bytes[djnzPos] = (asm.getLabel(divLp) - (djnzPos + 1)) & 0xff;
    asm.emit(0xed, 0x22); // MOV A, R5 ; RET
  }

  for (const s of st.strings) {
    asm.label(s.label);
    asm.emitCString(s.text);
  }
  for (const t of st.byteTables) {
    asm.label(t.label);
    asm.emitBytes(t.bytes);
  }
}

function exprUsesUart(expr: ExprNode): boolean {
  switch (expr.kind) {
    case "uart_available":
    case "uart_read":
      return true;
    case "unary":
      return exprUsesUart(expr.operand);
    case "at24c02_read":
      return exprUsesUart(expr.addr);
    case "random_range":
      return exprUsesUart(expr.min) || exprUsesUart(expr.max);
    case "map_range":
      return exprUsesUart(expr.value);
    case "binary":
      return exprUsesUart(expr.left) || exprUsesUart(expr.right);
    default:
      return false;
  }
}

function prescanNodes(
  nodes: readonly BlockNode[],
  ctx: BoardBlockContext,
  st: CompileState,
  flags: { usesUart: boolean },
): void {
  for (const node of nodes) {
    if (node.disabled) continue;
    switch (node.type) {
      case "lcd1602_print":
      case "lcd1602_print_expr":
      case "lcd1602_clear":
        if (node.type === "lcd1602_print_expr" && exprUsesUart(node.value)) {
          flags.usesUart = true;
        }
        if (!st.needLcd) {
          const dev = resolveDeviceOrFallback(
            ctx.lcd1602s,
            node.deviceId,
            { id: node.deviceId, data: "P0", rs: "P2.6", rw: "P2.5", e: "P2.7" },
            "LCD1602",
            st.warnings,
          );
          st.needDelay = true;
          st.needLcd = {
            dataSfr: parseMcs51Port(dev.data)?.sfrAddr ?? 0x80,
            rsBit: parseMcs51Pin(dev.rs)?.bitAddr ?? 0xa6,
            rwBit: parseMcs51Pin(dev.rw)?.bitAddr ?? 0xa5,
            eBit: parseMcs51Pin(dev.e)?.bitAddr ?? 0xa7,
          };
        }
        break;
      case "uart_print":
        flags.usesUart = true;
        break;
      case "uart_print_expr":
        flags.usesUart = true;
        break;
      case "var_set":
      case "port_write":
      case "seven_seg_show":
      case "shift595_write":
        if (exprUsesUart(node.value)) flags.usesUart = true;
        break;
      case "led_array_write":
        if (exprUsesUart(node.mask)) flags.usesUart = true;
        break;
      case "led_matrix_row":
        if (exprUsesUart(node.row) || exprUsesUart(node.pattern)) flags.usesUart = true;
        break;
      case "at24c02_write":
        if (exprUsesUart(node.addr) || exprUsesUart(node.value)) flags.usesUart = true;
        break;
      case "ds1302_set_time":
        if (
          exprUsesUart(node.hour) ||
          exprUsesUart(node.minute) ||
          exprUsesUart(node.second)
        ) {
          flags.usesUart = true;
        }
        break;
      case "oled_print_expr":
        if (exprUsesUart(node.value)) flags.usesUart = true;
        break;
      case "ws2812_set_all":
        if (exprUsesUart(node.r) || exprUsesUart(node.g) || exprUsesUart(node.b)) {
          flags.usesUart = true;
        }
        break;
      case "ws2812_set_pixel":
        if (
          exprUsesUart(node.index) ||
          exprUsesUart(node.r) ||
          exprUsesUart(node.g) ||
          exprUsesUart(node.b)
        ) {
          flags.usesUart = true;
        }
        break;
      case "ws2812_show":
        break;
      case "tft_fill_rect":
        if (
          exprUsesUart(node.x) ||
          exprUsesUart(node.y) ||
          exprUsesUart(node.w) ||
          exprUsesUart(node.h)
        ) {
          flags.usesUart = true;
        }
        break;
      case "tft_print_expr":
        if (exprUsesUart(node.value)) flags.usesUart = true;
        break;
      case "repeat":
      case "for_range":
        prescanNodes(node.body, ctx, st, flags);
        break;
      case "while_cond":
        if (exprUsesUart(node.cond)) flags.usesUart = true;
        prescanNodes(node.body, ctx, st, flags);
        break;
      case "wait_until":
        if (exprUsesUart(node.cond)) flags.usesUart = true;
        break;
      case "if_else":
        if (exprUsesUart(node.cond)) flags.usesUart = true;
        prescanNodes(node.thenBody, ctx, st, flags);
        prescanNodes(node.elseBody, ctx, st, flags);
        break;
      default:
        break;
    }
  }
}

/** 将图形化积木程序直接编译为 8051 机器码（Intel HEX）与 SDCC 兼容 .cdb 行映射 */
export function compileBlocksTo8051(
  program: BlockProgram,
  ctx: BoardBlockContext,
  blockIdToLine?: ReadonlyMap<string, number>,
  sourceFileName = "blocks_main.c",
): DirectCompileResult {
  try {
    const asm = new Asm8051();
    const st: CompileState = {
      asm,
      ctx,
      vars: new Map(),
      strings: [],
      stringMap: new Map(),
      byteTables: [],
      uartInited: false,
      needDelay: false,
      needDelay50us: false,
      needUartPuts: false,
      needUartPrintU8: false,
      needLcdPrintU8: false,
      needMul16: false,
      needDivMod16: false,
      needDec16Helper: false,
      needSeg4: null,
      needLcd: null,
      needBuzzer: null,
      needHc595: null,
      needStepper: null,
      needMatrix: null,
      needKeypad: null,
      needDs18b20: null,
      needAt24c02: null,
      needDs1302: null,
      needEncoder: null,
      needRng: false,
      needMapScale: false,
      funcLabels: new Map(),
      loopCounterDepth: 0,
      loopStack: [],
      warnings: [],
      cdbLines: [],
      blockIdToLine,
      sourceFileName,
    };

    // 预分配变量并初始化栈指针至 0x67（0x30..0x5F 为 24 个 16 位变量，0x60..0x67 为 repeat 循环计数区）
    asm.ljmp("_start");
    asm.label("_start");
    asm.emit(0x75, SFR_SP, 0x67); // MOV SP, #0x67
    asm.emit(0x75, IRAM_ENC_PREV, 0x01); // init encoder prev A = 1
    asm.emit(0x75, IRAM_RNG_SEED, 0xa7); // init LFSR rng seed

    for (const vName of collectVarNames(program)) {
      const addr = getVarAddr(st, vName);
      asm.emit(0x75, addr, 0x00, 0x75, addr + 1, 0x00); // MOV lo, #0 ; MOV hi, #0
    }

    const uniqueFuncs: Array<{ label: string; body: BlockNode[] }> = [];
    for (const fn of program.functions ?? []) {
      const key = sanitizeVarName(fn.name);
      if (st.funcLabels.has(key)) {
        st.warnings.push(`重复的子程序名: ${fn.name}`);
        continue;
      }
      const label = `FN_${key}`;
      st.funcLabels.set(key, label);
      uniqueFuncs.push({ label, body: fn.body });
    }

    const scanFlags = { usesUart: false };
    prescanNodes(program.setup, ctx, st, scanFlags);
    prescanNodes(program.loop, ctx, st, scanFlags);
    for (const f of uniqueFuncs) {
      prescanNodes(f.body, ctx, st, scanFlags);
    }

    // 确定性启动初始化：LCD 与未显式初始化的串口都在进入 setup/loop 前初始化一次
    if (st.needLcd) {
      asm.lcall("_lcd_init");
    }
    if (scanFlags.usesUart && !program.setup.some((n) => n.type === "uart_init")) {
      emitUartInitCode(st, 9600);
      st.uartInited = true;
    }

    emitStatements(st, program.setup);
    asm.label("_main_loop");
    emitStatements(st, program.loop);
    asm.ljmp("_main_loop");

    for (const f of uniqueFuncs) {
      asm.label(f.label);
      emitStatements(st, f.body);
      asm.emit(0x22); // RET
    }

    emitRuntimeHelpers(st);
    asm.resolve();

    if (asm.bytes.length > 0x10000) {
      return { ok: false, error: `生成固件超过 64KB (${asm.bytes.length} bytes)` };
    }

    return {
      ok: true,
      hex: encodeIntelHex(asm.bytes),
      cdb: `${st.cdbLines.join("\n")}\n`,
      romBytes: asm.bytes.length,
      warnings: st.warnings,
      varAddrs: new Map(st.vars),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
