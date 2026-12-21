import type { LoadedBoard } from "../board/loader";
import type { BoardConfig } from "../board/schema";
import { AdcPotDevice } from "../devices/adcPot";
import { BuzzerDevice } from "../devices/buzzer";
import { LedArrayDevice } from "../devices/ledArray";
import { EnvSensorDevice } from "../devices/envSensor";
import { OledSsd1306Device } from "../devices/oledSsd1306";
import { PushButtonsDevice } from "../devices/pushButtons";
import { RgbLedDevice } from "../devices/rgbLed";
import { ServoSg90Device } from "../devices/servoSg90";
import { TftLcdDevice } from "../devices/tftLcd";
import { TrafficLightDevice } from "../devices/trafficLight";
import { Ws2812StripDevice } from "../devices/ws2812Strip";
import { sanitizeVarName } from "./treeOps";
import { BUZZER_NOTE_FREQ, type BlockNode, type BlockProgram, type ExprNode, type TftTouchField } from "./types";

/** 5×7 单色 ASCII 点阵字模（0x20..0x5F，小写自动折叠为大写） */
const FONT_5X7: ReadonlyArray<readonly number[]> = [
  [0x00, 0x00, 0x00, 0x00, 0x00], [0x00, 0x00, 0x5f, 0x00, 0x00], [0x00, 0x07, 0x00, 0x07, 0x00], [0x14, 0x7f, 0x14, 0x7f, 0x14],
  [0x24, 0x2a, 0x7f, 0x2a, 0x12], [0x23, 0x13, 0x08, 0x64, 0x62], [0x36, 0x49, 0x55, 0x22, 0x50], [0x00, 0x05, 0x03, 0x00, 0x00],
  [0x00, 0x1c, 0x22, 0x41, 0x00], [0x00, 0x41, 0x22, 0x1c, 0x00], [0x14, 0x08, 0x3e, 0x08, 0x14], [0x08, 0x08, 0x3e, 0x08, 0x08],
  [0x00, 0x50, 0x30, 0x00, 0x00], [0x08, 0x08, 0x08, 0x08, 0x08], [0x00, 0x60, 0x60, 0x00, 0x00], [0x20, 0x10, 0x08, 0x04, 0x02],
  [0x3e, 0x51, 0x49, 0x45, 0x3e], [0x00, 0x42, 0x7f, 0x40, 0x00], [0x42, 0x61, 0x51, 0x49, 0x46], [0x21, 0x41, 0x45, 0x4b, 0x31],
  [0x18, 0x14, 0x12, 0x7f, 0x10], [0x27, 0x45, 0x45, 0x45, 0x39], [0x3c, 0x4a, 0x49, 0x49, 0x30], [0x01, 0x71, 0x09, 0x05, 0x03],
  [0x36, 0x49, 0x49, 0x49, 0x36], [0x06, 0x49, 0x49, 0x29, 0x1e], [0x00, 0x36, 0x36, 0x00, 0x00], [0x00, 0x56, 0x36, 0x00, 0x00],
  [0x08, 0x14, 0x22, 0x41, 0x00], [0x14, 0x14, 0x14, 0x14, 0x14], [0x00, 0x41, 0x22, 0x14, 0x08], [0x02, 0x01, 0x51, 0x09, 0x06],
  [0x32, 0x49, 0x79, 0x41, 0x3e], [0x7e, 0x11, 0x11, 0x11, 0x7e], [0x7f, 0x49, 0x49, 0x49, 0x36], [0x3e, 0x41, 0x41, 0x41, 0x22],
  [0x7f, 0x41, 0x41, 0x22, 0x1c], [0x7f, 0x49, 0x49, 0x49, 0x41], [0x7f, 0x09, 0x09, 0x09, 0x01], [0x3e, 0x41, 0x49, 0x49, 0x7a],
  [0x7f, 0x08, 0x08, 0x08, 0x7f], [0x00, 0x41, 0x7f, 0x41, 0x00], [0x20, 0x40, 0x41, 0x3f, 0x01], [0x7f, 0x08, 0x14, 0x22, 0x41],
  [0x7f, 0x40, 0x40, 0x40, 0x40], [0x7f, 0x02, 0x0c, 0x02, 0x7f], [0x7f, 0x04, 0x08, 0x10, 0x7f], [0x3e, 0x41, 0x41, 0x41, 0x3e],
  [0x7f, 0x09, 0x09, 0x09, 0x06], [0x3e, 0x41, 0x51, 0x21, 0x5e], [0x7f, 0x09, 0x19, 0x29, 0x46], [0x46, 0x49, 0x49, 0x49, 0x31],
  [0x01, 0x01, 0x7f, 0x01, 0x01], [0x3f, 0x40, 0x40, 0x40, 0x3f], [0x1f, 0x20, 0x40, 0x20, 0x1f], [0x3f, 0x40, 0x38, 0x40, 0x3f],
  [0x63, 0x14, 0x08, 0x14, 0x63], [0x07, 0x08, 0x70, 0x08, 0x07], [0x61, 0x51, 0x49, 0x45, 0x43], [0x00, 0x7f, 0x41, 0x41, 0x00],
  [0x02, 0x04, 0x08, 0x10, 0x20], [0x00, 0x41, 0x41, 0x7f, 0x00], [0x04, 0x02, 0x01, 0x02, 0x04], [0x40, 0x40, 0x40, 0x40, 0x40],
];

function glyphForChar(ch: string): readonly number[] {
  let code = ch.charCodeAt(0);
  if (code >= 0x61 && code <= 0x7a) code -= 0x20;
  if (code < 0x20 || code > 0x5f) code = 0x3f; // '?'
  return FONT_5X7[code - 0x20];
}

function rgb565ToRgba(c: number): [number, number, number] {
  return [
    Math.round((((c >> 11) & 0x1f) * 255) / 31),
    Math.round((((c >> 5) & 0x3f) * 255) / 63),
    Math.round(((c & 0x1f) * 255) / 31),
  ];
}

export interface BlockRunnerHost {
  tftClear(deviceId: string, rgb565: number): void;
  tftFillRect(deviceId: string, x: number, y: number, w: number, h: number, rgb565: number): void;
  tftPrint(
    deviceId: string,
    x: number,
    y: number,
    text: string,
    color565: number,
    bg565: number,
    scale: 1 | 2,
  ): void;
  tftReadTouch(deviceId: string, field: TftTouchField): number;
  oledClear(deviceId: string): void;
  oledPrint(deviceId: string, page: number, col: number, text: string): void;
  ws2812SetAll(deviceId: string, r: number, g: number, b: number): void;
  ws2812SetPixel(deviceId: string, index: number, r: number, g: number, b: number): void;
  ws2812Show(deviceId: string): void;
  adcRead(deviceId: string): number;
  buttonPressed(deviceId: string, index: number): boolean;
  ledArrayWrite(deviceId: string, mask: number): void;
  ledArrayBit(deviceId: string, index: number, on: boolean): void;
  rgbLedSet(deviceId: string, r: boolean, g: boolean, b: boolean): void;
  buzzerBeep(deviceId: string, freqHz: number, durationMs: number): void;
  trafficLightSet?(deviceId: string, red: boolean, yellow: boolean, green: boolean): void;
  servoSetAngle?(deviceId: string, angle: number): void;
  envSensorRead?(deviceId: string): number;
  sevenSegShow?(deviceId: string, value: number): void;
  lcdClear?(deviceId: string): void;
  lcdPrint?(deviceId: string, row: number, col: number, text: string): void;
  ledMatrixRow?(deviceId: string, row: number, pattern: number): void;
  ledMatrixBitmap?(deviceId: string, rows: number[], holdMs: number): void;
  ds18b20ReadC?(deviceId: string): number;
  uartPrint(text: string): void;
  render(): void;
}

export interface RunnerState {
  running: boolean;
  activeBlockId: string | null;
  vars: Array<{ name: string; val: number }>;
}

interface ExecFrame {
  kind: "list" | "repeat" | "for_range" | "while_cond" | "wait_until" | "call_func";
  list: readonly BlockNode[];
  index: number;
  node?: BlockNode;
  remaining?: number;
  forCur?: number;
  forTo?: number;
  forStep?: number;
  forAsc?: boolean;
  forVar?: string;
}

/** 从 LoadedBoard 构造浏览器直跑外设宿主 */
export function createBoardRunnerHost(
  board: LoadedBoard,
  _boardConfig: BoardConfig,
  onUartText?: (text: string) => void,
): BlockRunnerHost {
  const find = <T>(ctor: new (...args: never[]) => T, id: string): T | null => {
    const exact = board.devices.find((d) => d.config.id === id && d.device instanceof ctor);
    if (exact) return exact.device as unknown as T;
    const fallback = board.devices.find((d) => d.device instanceof ctor);
    return fallback ? (fallback.device as unknown as T) : null;
  };
  const wsBuf = new Map<string, Array<[number, number, number]>>();

  return {
    tftClear(id, color) {
      const dev = find(TftLcdDevice, id);
      if (dev) dev.fillRectDirect(0, 0, dev.pixelWidth, dev.pixelHeight, color);
    },
    tftFillRect(id, x, y, w, h, color) {
      const dev = find(TftLcdDevice, id);
      if (dev) dev.fillRectDirect(x, y, w, h, color);
    },
    tftPrint(id, x, y, text, color, bg, scale) {
      const dev = find(TftLcdDevice, id);
      if (!dev) return;
      const sc = scale === 2 ? 2 : 1;
      const [fr, fg, fb] = rgb565ToRgba(color);
      const [br, bgG, bb] = rgb565ToRgba(bg);
      const chW = 6 * sc;
      const chH = 8 * sc;
      for (let ci = 0; ci < text.length; ci++) {
        const px = Math.trunc(x) + ci * chW;
        const py = Math.trunc(y);
        if (px >= dev.pixelWidth || py >= dev.pixelHeight) break;
        const rw = Math.min(chW, dev.pixelWidth - px);
        const rh = Math.min(chH, dev.pixelHeight - py);
        if (rw <= 0 || rh <= 0) continue;
        const rgba = new Uint8ClampedArray(rw * rh * 4);
        const gBytes = glyphForChar(text[ci]);
        for (let gy = 0; gy < rh; gy++) {
          const srcY = Math.floor(gy / sc);
          for (let gx = 0; gx < rw; gx++) {
            const srcX = Math.floor(gx / sc);
            const lit = srcX < 5 && srcY < 7 && ((gBytes[srcX] >> srcY) & 1) === 1;
            const off = (gy * rw + gx) * 4;
            rgba[off] = lit ? fr : br;
            rgba[off + 1] = lit ? fg : bgG;
            rgba[off + 2] = lit ? fb : bb;
            rgba[off + 3] = 255;
          }
        }
        dev.applyDirtyRect({ x: px, y: py, width: rw, height: rh }, rgba);
      }
    },
    tftReadTouch(id, field) {
      const dev = find(TftLcdDevice, id);
      if (!dev) return 0;
      const st = dev.getTouchState();
      if (field === "pressed") return st.pressed ? 1 : 0;
      if (field === "x") return st.x;
      return st.y;
    },
    oledClear(id) {
      find(OledSsd1306Device, id)?.clearDirect();
    },
    oledPrint(id, page, col, text) {
      const dev = find(OledSsd1306Device, id);
      if (!dev) return;
      const bytes: number[] = [];
      for (const ch of text) {
        bytes.push(...glyphForChar(ch), 0x00);
      }
      dev.writePageBytesDirect(page, col, bytes);
    },
    ws2812SetAll(id, r, g, b) {
      const dev = find(Ws2812StripDevice, id);
      if (!dev) return;
      dev.setAllDirect(r, g, b);
      const count = dev.getSnapshot().count;
      wsBuf.set(
        dev.id,
        Array.from({ length: count }, () => [r, g, b] as [number, number, number]),
      );
    },
    ws2812SetPixel(id, idx, r, g, b) {
      const dev = find(Ws2812StripDevice, id);
      if (!dev) return;
      const count = dev.getSnapshot().count;
      let buf = wsBuf.get(dev.id);
      if (!buf) {
        buf = Array.from({ length: count }, () => [0, 0, 0] as [number, number, number]);
        wsBuf.set(dev.id, buf);
      }
      const i = Math.trunc(idx);
      if (i >= 0 && i < buf.length) buf[i] = [r, g, b];
    },
    ws2812Show(id) {
      const dev = find(Ws2812StripDevice, id);
      if (!dev) return;
      const buf = wsBuf.get(dev.id);
      if (!buf) return;
      for (let i = 0; i < buf.length; i++) {
        dev.setPixelDirect(i, buf[i][0], buf[i][1], buf[i][2]);
      }
    },
    adcRead(id) {
      const dev = find(AdcPotDevice, id);
      if (!dev) return 0;
      return Math.round((dev.getMillivolts() * 4095) / 3300);
    },
    buttonPressed(id, index) {
      const dev = find(PushButtonsDevice, id);
      if (!dev) return false;
      return Boolean(dev.getSnapshot().pressed[index]);
    },
    ledArrayWrite(id, mask) {
      find(LedArrayDevice, id)?.setMaskDirect(mask);
    },
    ledArrayBit(id, index, on) {
      find(LedArrayDevice, id)?.setBitDirect(index, on);
    },
    rgbLedSet(id, r, g, b) {
      find(RgbLedDevice, id)?.setRgbDirect(r, g, b);
    },
    buzzerBeep(id, freqHz, durationMs) {
      find(BuzzerDevice, id)?.beepDirect(freqHz, durationMs);
    },
    trafficLightSet(id, red, yellow, green) {
      find(TrafficLightDevice, id)?.setDirect(red, yellow, green);
    },
    servoSetAngle(id, angle) {
      find(ServoSg90Device, id)?.setAngleDirect(angle);
    },
    envSensorRead(id) {
      return find(EnvSensorDevice, id)?.getValue() ?? 0;
    },
    uartPrint(text) {
      onUartText?.(text);
    },
    render() {
      board.renderer.renderOnly();
    },
  };
}

/** 浏览器端纯 TS 积木直跑解释器（支持 32 位 TFT/OLED/WS2812/ADC/触摸零工具链秒跑） */
export class WebBlockRunner {
  private readonly program: BlockProgram;
  private readonly host: BlockRunnerHost;
  private readonly onState?: (state: RunnerState) => void;
  private readonly vars = new Map<string, number>();
  private readonly funcs = new Map<string, readonly BlockNode[]>();
  private stack: ExecFrame[] = [];
  private activeBlockId: string | null = null;
  private running = false;
  private timer: number | null = null;
  private rngSeed = 0xa7351234;
  private inSetup = true;

  constructor(
    program: BlockProgram,
    host: BlockRunnerHost,
    onState?: (state: RunnerState) => void,
  ) {
    this.program = program;
    this.host = host;
    this.onState = onState;
    for (const fn of program.functions ?? []) {
      this.funcs.set(sanitizeVarName(fn.name), fn.body);
    }
    this.stack = [{ kind: "list", list: program.setup, index: 0 }];
  }

  private emitState(): void {
    this.onState?.({
      running: this.running,
      activeBlockId: this.activeBlockId,
      vars: this.getVars(),
    });
  }

  public getVars(): Array<{ name: string; val: number }> {
    return Array.from(this.vars.entries())
      .map(([name, val]) => ({ name, val }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  public getActiveBlockId(): string | null {
    return this.activeBlockId;
  }

  public isRunning(): boolean {
    return this.running;
  }

  private nextRand(minV: number, maxV: number): number {
    const lo = Math.trunc(minV);
    const hi = Math.trunc(maxV);
    if (lo >= hi) return lo;
    if (this.rngSeed === 0) this.rngSeed = 0xa7351234;
    this.rngSeed = ((this.rngSeed >>> 1) ^ (this.rngSeed & 1 ? 0xd0000001 : 0)) >>> 0;
    const span = hi - lo + 1;
    return lo + (this.rngSeed % span);
  }

  private evalExpr(expr: ExprNode): number {
    switch (expr.kind) {
      case "number":
        return Math.trunc(expr.value);
      case "var":
        return this.vars.get(sanitizeVarName(expr.name)) ?? 0;
      case "button_pressed":
        return this.host.buttonPressed(expr.deviceId, expr.index) ? 1 : 0;
      case "adc_read":
        return this.host.adcRead(expr.deviceId);
      case "env_sensor_read":
        return this.host.envSensorRead ? this.host.envSensorRead(expr.deviceId) : 0;
      case "ds18b20_read_c":
        return this.host.ds18b20ReadC ? this.host.ds18b20ReadC(expr.deviceId) : 25;
      case "tft_touch":
        return this.host.tftReadTouch(expr.deviceId, expr.field);
      case "random_range":
        return this.nextRand(this.evalExpr(expr.min), this.evalExpr(expr.max));
      case "map_range": {
        const vRaw = this.evalExpr(expr.value);
        const { inMin, inMax, outMin, outMax } = expr;
        if (inMax === inMin) return Math.trunc(outMin);
        const lo = Math.min(inMin, inMax);
        const hi = Math.max(inMin, inMax);
        const v = Math.max(lo, Math.min(hi, vRaw));
        return Math.trunc(outMin + ((v - inMin) * (outMax - outMin)) / (inMax - inMin));
      }
      case "unary": {
        const operand = this.evalExpr(expr.operand);
        return expr.op === "!" ? (operand ? 0 : 1) : ~operand;
      }
      case "binary": {
        if (expr.op === "&&") {
          return this.evalExpr(expr.left) && this.evalExpr(expr.right) ? 1 : 0;
        }
        if (expr.op === "||") {
          return this.evalExpr(expr.left) || this.evalExpr(expr.right) ? 1 : 0;
        }
        const l = this.evalExpr(expr.left);
        const r = this.evalExpr(expr.right);
        switch (expr.op) {
          case "+": return l + r;
          case "-": return l - r;
          case "*": return l * r;
          case "/": return r === 0 ? 0 : Math.trunc(l / r);
          case "%": return r === 0 ? 0 : l % r;
          case "&": return l & r;
          case "|": return l | r;
          case "^": return l ^ r;
          case "<<": return l << (r & 31);
          case ">>": return l >> (r & 31);
          case "==": return l === r ? 1 : 0;
          case "!=": return l !== r ? 1 : 0;
          case "<": return l < r ? 1 : 0;
          case ">": return l > r ? 1 : 0;
          case "<=": return l <= r ? 1 : 0;
          case ">=": return l >= r ? 1 : 0;
        }
      }
      default:
        return 0;
    }
  }

  private unwindLoop(isBreak: boolean): void {
    while (this.stack.length > 0) {
      const top = this.stack[this.stack.length - 1];
      if (top.kind === "repeat" || top.kind === "for_range" || top.kind === "while_cond") {
        if (isBreak) {
          this.stack.pop();
        } else {
          top.index = top.list.length;
        }
        return;
      }
      if (top.kind === "call_func") return;
      this.stack.pop();
    }
  }

  /** 执行单条积木指令，返回建议延时 ms */
  public stepOnce(): number {
    while (this.stack.length > 0) {
      const frame = this.stack[this.stack.length - 1];
      if (frame.index >= frame.list.length) {
        if (frame.kind === "repeat") {
          const left = (frame.remaining ?? 1) - 1;
          if (left > 0) {
            frame.remaining = left;
            frame.index = 0;
            continue;
          }
          this.stack.pop();
          continue;
        }
        if (frame.kind === "for_range") {
          const step = frame.forStep ?? 1;
          const next = (frame.forCur ?? 0) + (frame.forAsc ? step : -step);
          const cont = frame.forAsc ? next <= (frame.forTo ?? 0) : next >= (frame.forTo ?? 0);
          if (cont && frame.forVar) {
            frame.forCur = next;
            this.vars.set(frame.forVar, next);
            frame.index = 0;
            continue;
          }
          this.stack.pop();
          continue;
        }
        if (frame.kind === "while_cond" && frame.node?.type === "while_cond") {
          if (this.evalExpr(frame.node.cond)) {
            frame.index = 0;
            continue;
          }
          this.stack.pop();
          continue;
        }
        this.stack.pop();
        continue;
      }

      const node = frame.list[frame.index++];
      if (node.disabled) continue;
      this.activeBlockId = node.id;

      switch (node.type) {
        case "comment":
        case "uart_init":
          return 0;
        case "delay_ms":
          return Math.max(0, Math.min(5000, Math.trunc(node.ms)));
        case "var_set":
          this.vars.set(sanitizeVarName(node.name), this.evalExpr(node.value));
          return 0;
        case "var_change": {
          const k = sanitizeVarName(node.name);
          this.vars.set(k, (this.vars.get(k) ?? 0) + Math.trunc(node.delta));
          return 0;
        }
        case "repeat":
          if (node.body.length > 0 && node.times > 0 && this.stack.length < 48) {
            this.stack.push({
              kind: "repeat",
              list: node.body,
              index: 0,
              remaining: Math.max(1, Math.min(1000, Math.trunc(node.times))),
            });
          }
          return 0;
        case "for_range": {
          const from = Math.trunc(node.from);
          const to = Math.trunc(node.to);
          const step = Math.max(1, Math.abs(Math.trunc(node.step)) || 1);
          const asc = from <= to;
          const v = sanitizeVarName(node.varName);
          this.vars.set(v, from);
          if (node.body.length > 0 && this.stack.length < 48) {
            this.stack.push({
              kind: "for_range",
              list: node.body,
              index: 0,
              forCur: from,
              forTo: to,
              forStep: step,
              forAsc: asc,
              forVar: v,
            });
          }
          return 0;
        }
        case "while_cond":
          if (this.evalExpr(node.cond) && node.body.length > 0 && this.stack.length < 48) {
            this.stack.push({ kind: "while_cond", list: node.body, index: 0, node });
          }
          return 0;
        case "wait_until":
          if (!this.evalExpr(node.cond)) {
            frame.index--; // repeat wait_until until condition becomes true
            return 20;
          }
          return 0;
        case "if_else": {
          const branch = this.evalExpr(node.cond) ? node.thenBody : node.elseBody;
          if (branch.length > 0 && this.stack.length < 48) {
            this.stack.push({ kind: "list", list: branch, index: 0 });
          }
          return 0;
        }
        case "break_loop":
          this.unwindLoop(true);
          return 0;
        case "continue_loop":
          this.unwindLoop(false);
          return 0;
        case "call_func": {
          const body = this.funcs.get(sanitizeVarName(node.funcName));
          if (body && body.length > 0 && this.stack.length < 48) {
            this.stack.push({ kind: "call_func", list: body, index: 0 });
          }
          return 0;
        }
        case "led_array_write":
          this.host.ledArrayWrite(node.deviceId, this.evalExpr(node.mask));
          this.host.render();
          return 0;
        case "led_array_pattern":
          this.host.ledArrayWrite(node.deviceId, node.mask);
          this.host.render();
          return 0;
        case "led_array_bit":
          this.host.ledArrayBit(node.deviceId, node.index, node.on);
          this.host.render();
          return 0;
        case "rgb_led_set":
          this.host.rgbLedSet(node.deviceId, node.r, node.g, node.b);
          this.host.render();
          return 0;
        case "traffic_light_set":
          this.host.trafficLightSet?.(node.deviceId, node.red, node.yellow, node.green);
          this.host.render();
          return 0;
        case "servo_set_angle":
          this.host.servoSetAngle?.(node.deviceId, this.evalExpr(node.angle));
          this.host.render();
          return 0;
        case "buzzer_beep":
          this.host.buzzerBeep(node.deviceId, node.freqHz, node.durationMs);
          return Math.max(20, Math.min(5000, Math.trunc(node.durationMs)));
        case "buzzer_note": {
          const freq = BUZZER_NOTE_FREQ[node.note] ?? 0;
          if (freq > 0) this.host.buzzerBeep(node.deviceId, freq, node.beatMs);
          return Math.max(20, Math.min(5000, Math.trunc(node.beatMs)));
        }
        case "seven_seg_show":
          this.host.sevenSegShow?.(node.deviceId, this.evalExpr(node.value));
          this.host.render();
          return 0;
        case "lcd1602_clear":
          this.host.lcdClear?.(node.deviceId);
          this.host.render();
          return 0;
        case "lcd1602_print":
          this.host.lcdPrint?.(node.deviceId, node.row, node.col, node.text);
          this.host.render();
          return 0;
        case "lcd1602_print_expr":
          this.host.lcdPrint?.(
            node.deviceId,
            node.row,
            node.col,
            `${node.label}${this.evalExpr(node.value)}`,
          );
          this.host.render();
          return 0;
        case "led_matrix_row":
          this.host.ledMatrixRow?.(
            node.deviceId,
            this.evalExpr(node.row),
            this.evalExpr(node.pattern),
          );
          this.host.render();
          return 0;
        case "led_matrix_bitmap":
          this.host.ledMatrixBitmap?.(node.deviceId, node.rows, node.holdMs);
          this.host.render();
          return Math.max(20, Math.min(5000, Math.trunc(node.holdMs)));
        case "oled_clear":
          this.host.oledClear(node.deviceId);
          this.host.render();
          return 0;
        case "oled_print":
          this.host.oledPrint(node.deviceId, node.page, node.col, node.text);
          this.host.render();
          return 0;
        case "oled_print_expr":
          this.host.oledPrint(
            node.deviceId,
            node.page,
            node.col,
            `${node.label}${this.evalExpr(node.value)}`,
          );
          this.host.render();
          return 0;
        case "ws2812_set_all":
          this.host.ws2812SetAll(
            node.deviceId,
            this.evalExpr(node.r),
            this.evalExpr(node.g),
            this.evalExpr(node.b),
          );
          this.host.render();
          return 0;
        case "ws2812_set_pixel":
          this.host.ws2812SetPixel(
            node.deviceId,
            this.evalExpr(node.index),
            this.evalExpr(node.r),
            this.evalExpr(node.g),
            this.evalExpr(node.b),
          );
          return 0;
        case "ws2812_show":
          this.host.ws2812Show(node.deviceId);
          this.host.render();
          return 0;
        case "tft_clear":
          this.host.tftClear(node.deviceId, node.color);
          this.host.render();
          return 0;
        case "tft_fill_rect":
          this.host.tftFillRect(
            node.deviceId,
            this.evalExpr(node.x),
            this.evalExpr(node.y),
            this.evalExpr(node.w),
            this.evalExpr(node.h),
            node.color,
          );
          this.host.render();
          return 0;
        case "tft_print":
          this.host.tftPrint(node.deviceId, node.x, node.y, node.text, node.color, node.bg, node.scale);
          this.host.render();
          return 0;
        case "tft_print_expr":
          this.host.tftPrint(
            node.deviceId,
            node.x,
            node.y,
            `${node.label}${this.evalExpr(node.value)}`,
            node.color,
            node.bg,
            node.scale,
          );
          this.host.render();
          return 0;
        case "uart_print":
          this.host.uartPrint(node.newline ? `${node.text}\r\n` : node.text);
          return 0;
        case "uart_print_expr":
          this.host.uartPrint(
            `${node.label}${this.evalExpr(node.value)}${node.newline ? "\r\n" : ""}`,
          );
          return 0;
        default:
          return 0;
      }
    }

    // Finished setup or current loop iteration -> enter/repeat main loop
    if (this.inSetup) {
      this.inSetup = false;
    }
    if (this.program.loop.length > 0) {
      this.stack = [{ kind: "list", list: this.program.loop, index: 0 }];
      return 10;
    }
    this.stop();
    return 0;
  }

  /** 同步执行指定步数（用于单元测试与自动判题） */
  public runStepsSync(maxSteps: number): number {
    let executed = 0;
    while (executed < maxSteps && (this.stack.length > 0 || this.program.loop.length > 0)) {
      this.stepOnce();
      executed++;
      if (!this.inSetup && this.program.loop.length === 0 && this.stack.length === 0) break;
    }
    return executed;
  }

  public start(opts?: { slowMs?: number }): void {
    this.stop();
    this.running = true;
    this.emitState();
    const slowMs = opts?.slowMs ?? 0;

    const tick = () => {
      if (!this.running) return;
      if (slowMs > 0) {
        const delay = this.stepOnce();
        this.emitState();
        if (this.running) {
          this.timer = window.setTimeout(tick, Math.max(slowMs, Math.min(delay, slowMs)));
        }
        return;
      }
      // Run up to 64 quick non-delay blocks per frame
      let delayMs = 0;
      for (let i = 0; i < 64 && this.running; i++) {
        delayMs = this.stepOnce();
        if (delayMs > 0) break;
      }
      this.emitState();
      if (this.running) {
        this.timer = window.setTimeout(tick, delayMs > 0 ? Math.min(delayMs, 200) : 16);
      }
    };
    this.timer = window.setTimeout(tick, 0);
  }

  public stop(): void {
    this.running = false;
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    this.emitState();
  }
}
