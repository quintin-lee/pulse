import type { CpuSnapshot, SimEvent } from "../backend/protocol";
import type { ParsedPin } from "../board/schema";
import { drawDevicePanel, parsePinName, pinLevelById, walkPinTimeline } from "./pinTimeline";
import type { VirtualDevice } from "./types";

export interface TrafficLightConfig {
  id?: string;
  red: string;
  yellow: string;
  green: string;
  /** 低电平点亮（默认 true，兼容 8051 灌电流接法） */
  activeLow?: boolean;
  x: number;
  y: number;
}

export const TRAFFIC_LIGHT_SIZE = { w: 112, h: 164 } as const;

/** 少儿编程交通灯外设（红/黄/绿三色独立引脚，支持 PWM 占空比平滑与直跑接口） */
export class TrafficLightDevice implements VirtualDevice {
  public readonly id: string;
  private cfg: Required<TrafficLightConfig>;
  private pins: ParsedPin[];
  private duty = new Float32Array(3);

  constructor(config: TrafficLightConfig) {
    this.cfg = {
      ...config,
      id: config.id ?? "traffic",
      activeLow: config.activeLow ?? true,
    };
    this.id = this.cfg.id;
    this.pins = [config.red, config.yellow, config.green].map(parsePinName);
  }

  public reset(): void {
    this.duty.fill(0);
  }

  public setDirect(red: boolean, yellow: boolean, green: boolean): void {
    this.duty[0] = red ? 1 : 0;
    this.duty[1] = yellow ? 1 : 0;
    this.duty[2] = green ? 1 : 0;
  }

  public getSnapshot(): {
    red: number;
    yellow: number;
    green: number;
    activeLow: boolean;
  } {
    return {
      red: this.duty[0],
      yellow: this.duty[1],
      green: this.duty[2],
      activeLow: this.cfg.activeLow,
    };
  }

  private lit(pins: ArrayLike<number>, ch: number): boolean {
    const level = pinLevelById(pins, this.pins[ch].pinId);
    return this.cfg.activeLow ? level === 0 : level === 1;
  }

  public update(
    events: readonly SimEvent[],
    prevPins: Uint8Array,
    snapshot: CpuSnapshot,
    frameCycles: number,
  ): void {
    const curPins = snapshot.gpio?.levels ?? snapshot.pins;
    if (frameCycles <= 0) {
      for (let ch = 0; ch < 3; ch++) {
        this.duty[ch] = this.lit(curPins, ch) ? 1 : 0;
      }
      return;
    }
    const on = [0, 0, 0];
    walkPinTimeline(
      events,
      prevPins,
      frameCycles,
      (dt, pins) => {
        for (let ch = 0; ch < 3; ch++) {
          if (this.lit(pins, ch)) on[ch] += dt;
        }
      },
      undefined,
      snapshot.archId,
    );
    for (let ch = 0; ch < 3; ch++) {
      this.duty[ch] = this.duty[ch] * 0.3 + Math.min(1, on[ch] / frameCycles) * 0.7;
    }
  }

  public render(ctx: CanvasRenderingContext2D): void {
    const { x, y } = this.cfg;
    const { w, h } = TRAFFIC_LIGHT_SIZE;
    ctx.save();
    drawDevicePanel(ctx, x, y, w, h, "红绿灯");

    // 黑色立式灯箱
    const boxX = x + 16;
    const boxY = y + 26;
    const boxW = 46;
    const boxH = 124;
    ctx.fillStyle = "#111827";
    ctx.strokeStyle = "#334155";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(boxX, boxY, boxW, boxH, 10);
    ctx.fill();
    ctx.stroke();

    const lamps = [
      { color: "#ef4444", off: "#3b1518", label: this.cfg.red, d: this.duty[0] },
      { color: "#facc15", off: "#3b3211", label: this.cfg.yellow, d: this.duty[1] },
      { color: "#22c55e", off: "#123221", label: this.cfg.green, d: this.duty[2] },
    ];
    const tags = ["红", "黄", "绿"];

    ctx.font = "10px ui-monospace, monospace";
    ctx.textAlign = "left";
    for (let i = 0; i < 3; i++) {
      const lamp = lamps[i];
      const cx = boxX + boxW / 2;
      const cy = boxY + 24 + i * 38;
      if (lamp.d > 0.05) {
        ctx.save();
        ctx.shadowColor = lamp.color;
        ctx.shadowBlur = 18 * Math.min(1, lamp.d + 0.25);
        ctx.fillStyle = lamp.color;
        ctx.beginPath();
        ctx.arc(cx, cy, 13, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else {
        ctx.fillStyle = lamp.off;
        ctx.beginPath();
        ctx.arc(cx, cy, 13, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.strokeStyle = "rgba(255,255,255,0.18)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, 13, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = lamp.d > 0.05 ? "#f8fafc" : "#94a3b8";
      ctx.fillText(tags[i], x + 68, cy - 2);
      ctx.fillStyle = "#64748b";
      ctx.fillText(lamp.label, x + 68, cy + 10);
    }

    ctx.restore();
  }
}
