import type { CpuSnapshot, SimEvent } from "../backend/protocol";
import { drawDevicePanel, parsePinName, pinLevelById, walkPinTimeline } from "./pinTimeline";
import type { ParsedPin } from "../board/schema";
import type { VirtualDevice } from "./types";

export interface Shift595Config {
  id?: string;
  /** 串行数据输入 SER (DS, 14 脚) */
  ser: string;
  /** 移位时钟 SRCLK (SHCP, 11 脚)，上升沿移位 */
  sck: string;
  /** 锁存时钟 RCLK (STCP, 12 脚)，上升沿将移位寄存器锁存到输出 */
  rck: string;
  /** 输出低电平点亮 LED（默认 false：Q 高电平点亮） */
  activeLow?: boolean;
  color?: string;
  x: number;
  y: number;
}

export const SHIFT_595_SIZE = { w: 300, h: 92 } as const;

/**
 * 74HC595 串入并出移位寄存器 + 8 位 LED 输出。
 * 按 SRCLK / RCLK 上升沿逐位解码，输出亮度按锁存值的时间占比积分。
 */
export class Shift595Device implements VirtualDevice {
  public readonly id: string;
  private cfg: Required<Shift595Config>;
  private ser: ParsedPin;
  private sck: ParsedPin;
  private rck: ParsedPin;
  /** 移位寄存器：bit7 = QH（最先移入的位），bit0 = QA */
  private shiftReg = 0;
  /** 输出锁存器 */
  private latch = 0;
  private bitsShifted = 0;
  private latchCount = 0;
  private brightness = new Float32Array(8);

  constructor(config: Shift595Config) {
    this.cfg = {
      ...config,
      id: config.id ?? "hc595",
      activeLow: config.activeLow ?? false,
      color: config.color ?? "#22c55e",
    };
    this.id = this.cfg.id;
    this.ser = parsePinName(config.ser);
    this.sck = parsePinName(config.sck);
    this.rck = parsePinName(config.rck);
  }

  public reset() {
    this.shiftReg = 0;
    this.latch = 0;
    this.bitsShifted = 0;
    this.latchCount = 0;
    this.brightness.fill(0);
  }

  public getSnapshot(): {
    brightness: Float32Array;
    shiftReg: number;
    latch: number;
    color: string;
  } {
    return {
      brightness: this.brightness,
      shiftReg: this.shiftReg,
      latch: this.latch,
      color: this.cfg.color,
    };
  }

  private isLit(latch: number, bit: number): boolean {
    const q = (latch >> bit) & 1;
    return this.cfg.activeLow ? q === 0 : q === 1;
  }

  public update(
    events: readonly SimEvent[],
    prevPins: Uint8Array,
    snapshot: CpuSnapshot,
    frameCycles: number,
  ) {
    if (frameCycles <= 0) return;
    const on = new Float64Array(8);
    const { ser, sck, rck } = this;
    const serByte = ser.pinId >> 3;
    const serBit = ser.pinId & 7;
    const sckByte = sck.pinId >> 3;
    const sckBit = sck.pinId & 7;
    const rckByte = rck.pinId >> 3;
    const rckBit = rck.pinId & 7;
    let serLevel = pinLevelById(prevPins, ser.pinId);

    walkPinTimeline(
      events,
      prevPins,
      frameCycles,
      (dt) => {
        for (let i = 0; i < 8; i++) if (this.isLit(this.latch, i)) on[i] += dt;
      },
      (byteIdx, oldVal, newVal) => {
        // 同一事件内若 SER 与时钟同时变化，按“数据先建立”处理（与常见 C 写法一致）
        if (byteIdx === serByte) serLevel = (newVal >> serBit) & 1;
        if (byteIdx === sckByte) {
          const was = (oldVal >> sckBit) & 1;
          const now = (newVal >> sckBit) & 1;
          if (!was && now) {
            this.shiftReg = ((this.shiftReg << 1) | serLevel) & 0xff;
            this.bitsShifted++;
          }
        }
        if (byteIdx === rckByte) {
          const was = (oldVal >> rckBit) & 1;
          const now = (newVal >> rckBit) & 1;
          if (!was && now) {
            this.latch = this.shiftReg;
            this.latchCount++;
          }
        }
      },
      snapshot.archId,
    );

    for (let i = 0; i < 8; i++) {
      const duty = Math.min(1, on[i] / frameCycles);
      this.brightness[i] = this.brightness[i] * 0.2 + Math.pow(duty, 0.55) * 0.8;
    }
  }

  public render(ctx: CanvasRenderingContext2D) {
    const { x, y, color } = this.cfg;
    const { w, h } = SHIFT_595_SIZE;
    ctx.save();
    drawDevicePanel(
      ctx,
      x,
      y,
      w,
      h,
      `74HC595  SER ${this.cfg.ser}  SCK ${this.cfg.sck}  RCK ${this.cfg.rck}`,
    );

    // 芯片本体
    ctx.fillStyle = "#0f1115";
    ctx.beginPath();
    ctx.roundRect(x + 10, y + 24, 58, 56, 4);
    ctx.fill();
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "bold 10px ui-monospace, monospace";
    ctx.textAlign = "center";
    ctx.fillText("595", x + 39, y + 46);
    ctx.fillStyle = "#64748b";
    ctx.font = "9px ui-monospace, monospace";
    ctx.fillText(`SR ${hex2(this.shiftReg)}`, x + 39, y + 60);
    ctx.fillText(`Q  ${hex2(this.latch)}`, x + 39, y + 72);

    // Q7(QH) .. Q0(QA) 输出 LED
    for (let i = 0; i < 8; i++) {
      const bit = 7 - i;
      const cx = x + 92 + i * 26;
      const cy = y + 46;
      const b = this.brightness[bit];
      if (b > 0.02) {
        ctx.save();
        ctx.globalAlpha = b * 0.6;
        ctx.shadowColor = color;
        ctx.shadowBlur = 12 * b;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(cx, cy, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.fillStyle = b > 0.02 ? color : "#3a3d45";
      ctx.globalAlpha = b > 0.02 ? 0.35 + 0.65 * b : 1;
      ctx.beginPath();
      ctx.arc(cx, cy, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = "#9aa0a6";
      ctx.font = "9px ui-monospace, monospace";
      ctx.fillText(`Q${bit}`, cx, y + 70);
    }

    ctx.fillStyle = "#64748b";
    ctx.textAlign = "right";
    ctx.fillText(`shift ${this.bitsShifted} · latch ${this.latchCount}`, x + w - 10, y + h - 6);
    ctx.restore();
  }
}

function hex2(v: number): string {
  return v.toString(16).toUpperCase().padStart(2, "0");
}
