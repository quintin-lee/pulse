import type { VirtualDevice } from "./types";
import type { ParsedPin } from "../board/schema";
import { drawDevicePanel, parsePinName } from "./pinTimeline";

export interface RotaryEncoderConfig {
  id?: string;
  /** A 相（CLK） */
  a: string;
  /** B 相（DT） */
  b: string;
  /** 按压开关 SW（低电平有效） */
  sw: string;
  x: number;
  y: number;
  /** 引脚电平变化后请求宿主把合并后的端口输入同步给 MCU */
  requestSync: () => void;
}

export const ROTARY_ENCODER_SIZE = { w: 170, h: 110 } as const;

/** 顺时针一格（A 相超前 B 相）：(A,B) 11 → 01 → 00 → 10 → 11 */
const CW_SEQUENCE: Array<[number, number]> = [[0, 1], [0, 0], [1, 0], [1, 1]];
const CCW_SEQUENCE: Array<[number, number]> = [[1, 0], [0, 0], [0, 1], [1, 1]];
/** 待输出的正交状态上限（防止滚轮过快时积压过多） */
const MAX_QUEUE = 4 * 16;

/**
 * EC11 旋转编码器：A/B 正交输出 + 按压开关。
 * 每个正交状态至少保持一个仿真帧，保证固件的轮询 / 外部中断都能看到完整的格雷码序列。
 */
export class RotaryEncoderDevice implements VirtualDevice {
  public readonly id: string;
  private cfg: RotaryEncoderConfig;
  private pinA: ParsedPin;
  private pinB: ParsedPin;
  private pinSw: ParsedPin;
  private a = 1;
  private b = 1;
  private swPressed = false;
  private queue: Array<[number, number]> = [];
  /** 用户视角的累计格数（顺时针 +1） */
  private detents = 0;

  constructor(config: RotaryEncoderConfig) {
    this.cfg = { ...config, id: config.id ?? "encoder" };
    this.id = this.cfg.id!;
    this.pinA = parsePinName(config.a);
    this.pinB = parsePinName(config.b);
    this.pinSw = parsePinName(config.sw);
  }

  public reset() {
    this.a = 1;
    this.b = 1;
    this.swPressed = false;
    this.queue = [];
    this.detents = 0;
  }

  public getSnapshot(): { detents: number; swPressed: boolean; a: number; b: number } {
    return { detents: this.detents, swPressed: this.swPressed, a: this.a, b: this.b };
  }

  public setSwPressed(down: boolean): boolean {
    if (this.swPressed === down) return false;
    this.swPressed = down;
    this.cfg.requestSync();
    return true;
  }

  /** 每帧推进一个正交状态 */
  public update(_events: unknown, _prev: unknown, _snap: unknown, frameCycles: number) {
    if (frameCycles <= 0 || this.queue.length === 0) return;
    const [a, b] = this.queue.shift()!;
    this.a = a;
    this.b = b;
    this.cfg.requestSync();
  }

  public rotate(steps: number) {
    const seq = steps > 0 ? CW_SEQUENCE : CCW_SEQUENCE;
    for (let i = 0; i < Math.abs(steps); i++) {
      if (this.queue.length + 4 > MAX_QUEUE) break;
      this.queue.push(...seq);
      this.detents += steps > 0 ? 1 : -1;
    }
  }

  public ownedPorts(): number[] {
    return Array.from(
      new Set(
        [this.pinA, this.pinB, this.pinSw]
          .filter((p) => p.arch === "mcs51")
          .map((p) => p.port),
      ),
    );
  }

  /** 返回非 8051 通用引脚电平列表（供 setPinInput 同步 STM32/ESP32 编码器） */
  public universalPinLevels(): Array<{ pinId: number; high: boolean }> {
    const out: Array<{ pinId: number; high: boolean }> = [];
    const entries: Array<[ParsedPin, boolean]> = [
      [this.pinA, this.a !== 0],
      [this.pinB, this.b !== 0],
      [this.pinSw, !this.swPressed],
    ];
    for (const [pin, high] of entries) {
      if (pin.arch === "mcs51") continue;
      out.push({ pinId: pin.pinId, high });
    }
    return out;
  }

  public portContribution(port: number): number {
    let val = 0xff;
    if (this.pinA.port === port && this.a === 0) val &= ~(1 << this.pinA.bit);
    if (this.pinB.port === port && this.b === 0) val &= ~(1 << this.pinB.bit);
    if (this.pinSw.port === port && this.swPressed) val &= ~(1 << this.pinSw.bit);
    return val & 0xff;
  }

  private knob() {
    return { cx: this.cfg.x + 52, cy: this.cfg.y + 62, r: 30 };
  }

  public hitTest(px: number, py: number): boolean {
    const { x, y } = this.cfg;
    const { w, h } = ROTARY_ENCODER_SIZE;
    return px >= x && px <= x + w && py >= y && py <= y + h;
  }

  /** 返回 true 表示命中并需要同步输入 / 重绘 */
  public onPointerDown(px: number, py: number): boolean {
    if (!this.hitTest(px, py)) return false;
    const { x, y } = this.cfg;
    // 右侧 ↺ / ↻ 按钮
    if (py >= y + 40 && py <= y + 64) {
      if (px >= x + 104 && px <= x + 130) {
        this.rotate(-1);
        return true;
      }
      if (px >= x + 136 && px <= x + 162) {
        this.rotate(1);
        return true;
      }
    }
    const { cx, cy, r } = this.knob();
    if ((px - cx) ** 2 + (py - cy) ** 2 <= r * r) {
      this.swPressed = true;
      this.cfg.requestSync();
      return true;
    }
    return false;
  }

  public onPointerUp(): boolean {
    if (!this.swPressed) return false;
    this.swPressed = false;
    this.cfg.requestSync();
    return true;
  }

  public onWheel(px: number, py: number, deltaY: number): boolean {
    if (!this.hitTest(px, py)) return false;
    this.rotate(deltaY < 0 ? 1 : -1);
    return true;
  }

  public render(ctx: CanvasRenderingContext2D) {
    const { x, y } = this.cfg;
    const { w, h } = ROTARY_ENCODER_SIZE;
    ctx.save();
    drawDevicePanel(ctx, x, y, w, h, `编码器 A${this.cfg.a.slice(1)} B${this.cfg.b.slice(1)}`);

    const { cx, cy, r } = this.knob();
    ctx.fillStyle = this.swPressed ? "#1e3a8a" : "#2a2e37";
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#475569";
    ctx.lineWidth = 2;
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (r - 3), cy + Math.sin(a) * (r - 3));
      ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      ctx.stroke();
    }
    const angle = (this.detents / 20) * Math.PI * 2;
    ctx.strokeStyle = "#f8fafc";
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(cx + Math.sin(angle) * 8, cy - Math.cos(angle) * 8);
    ctx.lineTo(cx + Math.sin(angle) * (r - 8), cy - Math.cos(angle) * (r - 8));
    ctx.stroke();

    // 旋转按钮
    ctx.font = "bold 13px ui-sans-serif, system-ui";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const [bx, label] of [[104, "↺"], [136, "↻"]] as const) {
      ctx.fillStyle = "#2a2e37";
      ctx.beginPath();
      ctx.roundRect(x + bx, y + 40, 26, 24, 5);
      ctx.fill();
      ctx.fillStyle = "#e2e8f0";
      ctx.fillText(label, x + bx + 13, y + 52);
    }

    // A / B / SW 电平
    ctx.font = "9px ui-monospace, monospace";
    ctx.textBaseline = "alphabetic";
    const levels: Array<[string, boolean]> = [
      ["A", this.a === 1],
      ["B", this.b === 1],
      ["SW", !this.swPressed],
    ];
    levels.forEach(([name, high], i) => {
      const lx = x + 104 + i * 20;
      ctx.fillStyle = high ? "#4ade80" : "#f87171";
      ctx.fillText(`${name}${high ? "1" : "0"}`, lx + 8, y + 84);
    });
    ctx.fillStyle = "#64748b";
    ctx.fillText("滚轮旋转·按旋钮", x + 133, y + 100);
    ctx.restore();
  }
}
