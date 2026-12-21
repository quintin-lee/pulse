import type { CpuSnapshot, SimEvent } from "../backend/protocol";
import { drawDevicePanel, parsePinName, pinLevelById, walkPinTimeline } from "./pinTimeline";
import type { ParsedPin } from "../board/schema";
import type { VirtualDevice } from "./types";

export interface RgbLedConfig {
  id?: string;
  r: string;
  g: string;
  b: string;
  /** 共阳极（默认 true：引脚低电平点亮对应颜色） */
  commonAnode?: boolean;
  x: number;
  y: number;
}

export const RGB_LED_SIZE = { w: 150, h: 96 } as const;

/**
 * 三色 RGB LED：按 R/G/B 引脚有效电平的时间占比计算 PWM 占空比，混合出显示颜色。
 */
export class RgbLedDevice implements VirtualDevice {
  public readonly id: string;
  private cfg: Required<RgbLedConfig>;
  private pins: ParsedPin[];
  /** R/G/B 平滑后的占空比 0..1 */
  private duty = new Float32Array(3);

  constructor(config: RgbLedConfig) {
    this.cfg = { ...config, id: config.id ?? "rgb", commonAnode: config.commonAnode ?? true };
    this.id = this.cfg.id;
    this.pins = [config.r, config.g, config.b].map(parsePinName);
  }

  public reset() {
    this.duty.fill(0);
  }

  public setRgbDirect(r: boolean, g: boolean, b: boolean): void {
    this.duty[0] = r ? 1 : 0;
    this.duty[1] = g ? 1 : 0;
    this.duty[2] = b ? 1 : 0;
  }

  public getSnapshot(): { duty: Float32Array; commonAnode: boolean } {
    return { duty: this.duty, commonAnode: this.cfg.commonAnode };
  }

  private lit(pins: ArrayLike<number>, ch: number): boolean {
    const level = pinLevelById(pins, this.pins[ch].pinId);
    return this.cfg.commonAnode ? level === 0 : level === 1;
  }

  public update(
    events: readonly SimEvent[],
    prevPins: Uint8Array,
    snapshot: CpuSnapshot,
    frameCycles: number,
  ) {
    const curPins = snapshot.gpio?.levels ?? snapshot.pins;
    if (frameCycles <= 0) {
      for (let ch = 0; ch < 3; ch++) this.duty[ch] = this.lit(curPins, ch) ? 1 : 0;
      return;
    }
    const on = [0, 0, 0];
    walkPinTimeline(
      events,
      prevPins,
      frameCycles,
      (dt, pins) => {
        for (let ch = 0; ch < 3; ch++) if (this.lit(pins, ch)) on[ch] += dt;
      },
      undefined,
      snapshot.archId,
    );
    for (let ch = 0; ch < 3; ch++) {
      this.duty[ch] = this.duty[ch] * 0.3 + Math.min(1, on[ch] / frameCycles) * 0.7;
    }
  }

  public render(ctx: CanvasRenderingContext2D) {
    const { x, y } = this.cfg;
    const { w, h } = RGB_LED_SIZE;
    ctx.save();
    drawDevicePanel(ctx, x, y, w, h, this.cfg.commonAnode ? "RGB LED (共阳)" : "RGB LED (共阴)");

    // 感知亮度：gamma 0.5 让低占空比也可见
    const [r, g, b] = Array.from(this.duty, (d) => Math.round(255 * Math.pow(d, 0.5)));
    const intensity = Math.max(this.duty[0], this.duty[1], this.duty[2]);
    const cx = x + 40;
    const cy = y + 56;
    if (intensity > 0.02) {
      ctx.save();
      ctx.shadowColor = `rgb(${r},${g},${b})`;
      ctx.shadowBlur = 26 * Math.pow(intensity, 0.5);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.beginPath();
      ctx.arc(cx, cy, 20, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else {
      ctx.fillStyle = "#2a2d35";
      ctx.beginPath();
      ctx.arc(cx, cy, 20, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = "rgba(255,255,255,0.15)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, 20, 0, Math.PI * 2);
    ctx.stroke();

    // 占空比条
    const colors = ["#ef4444", "#22c55e", "#3b82f6"];
    const names = [this.cfg.r, this.cfg.g, this.cfg.b];
    ctx.font = "9px ui-monospace, monospace";
    ctx.textAlign = "left";
    for (let ch = 0; ch < 3; ch++) {
      const by = y + 30 + ch * 20;
      ctx.fillStyle = "#2a2d35";
      ctx.fillRect(x + 72, by, 64, 6);
      ctx.fillStyle = colors[ch];
      ctx.fillRect(x + 72, by, 64 * this.duty[ch], 6);
      ctx.fillStyle = "#94a3b8";
      ctx.fillText(`${names[ch]} ${Math.round(this.duty[ch] * 100)}%`, x + 72, by + 16);
    }
    ctx.restore();
  }
}
