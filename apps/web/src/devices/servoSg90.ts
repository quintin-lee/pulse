import type { CpuSnapshot, SimEvent } from "../backend/protocol";
import type { ParsedPin } from "../board/schema";
import { drawDevicePanel, parsePinName, pinLevelById, walkPinTimeline } from "./pinTimeline";
import type { VirtualDevice } from "./types";

export interface ServoSg90Config {
  id?: string;
  pwm: string;
  initialAngle?: number;
  clockHz?: number;
  cyclesPerMachine?: number;
  x: number;
  y: number;
}

export const SERVO_SG90_SIZE = { w: 164, h: 112 } as const;

function clampAngle(deg: number): number {
  return Math.max(0, Math.min(180, deg));
}

/**
 * SG90 微型舵机（500–2500μs 高电平脉宽映射 0°–180°）。
 * 同时支持 8051/32 位波形脉宽实时解码与浏览器直跑 setAngleDirect()。
 */
export class ServoSg90Device implements VirtualDevice {
  public readonly id: string;
  private cfg: { id: string; pwm: string; initialAngle: number; x: number; y: number };
  private pin: ParsedPin;
  private clockHz: number;
  private cyclesPerMachine: number;

  private angle: number;
  private targetAngle: number;
  private lastPulseUs = 1500;
  private highActive = false;
  private accumHighCycles = 0;

  constructor(config: ServoSg90Config) {
    const init = clampAngle(config.initialAngle ?? 90);
    this.cfg = {
      id: config.id ?? "servo",
      pwm: config.pwm,
      initialAngle: init,
      x: config.x,
      y: config.y,
    };
    this.id = this.cfg.id;
    this.pin = parsePinName(config.pwm);
    this.clockHz = config.clockHz ?? 11_059_200;
    this.cyclesPerMachine = config.cyclesPerMachine ?? 12;
    this.angle = init;
    this.targetAngle = init;
    this.lastPulseUs = Math.round(500 + (init / 180) * 2000);
  }

  public setClockConfig(clockHz: number, cyclesPerMachine: number): void {
    if (clockHz > 0) this.clockHz = clockHz;
    if (cyclesPerMachine > 0) this.cyclesPerMachine = cyclesPerMachine;
  }

  public reset(): void {
    this.angle = this.cfg.initialAngle;
    this.targetAngle = this.cfg.initialAngle;
    this.lastPulseUs = Math.round(500 + (this.cfg.initialAngle / 180) * 2000);
    this.highActive = false;
    this.accumHighCycles = 0;
  }

  public setAngleDirect(deg: number): void {
    const clamped = clampAngle(deg);
    this.angle = clamped;
    this.targetAngle = clamped;
    this.lastPulseUs = Math.round(500 + (clamped / 180) * 2000);
  }

  public getSnapshot(): { angle: number; targetAngle: number; lastPulseUs: number } {
    return {
      angle: this.angle,
      targetAngle: this.targetAngle,
      lastPulseUs: this.lastPulseUs,
    };
  }

  private commitHighPulse(highCycles: number): void {
    if (highCycles <= 0 || this.clockHz <= 0) return;
    const pulseUs = (highCycles * this.cyclesPerMachine * 1_000_000) / this.clockHz;
    if (pulseUs >= 350 && pulseUs <= 2650) {
      this.lastPulseUs = Math.round(pulseUs);
      const deg = ((pulseUs - 500) / 2000) * 180;
      this.targetAngle = clampAngle(deg);
    }
  }

  public update(
    events: readonly SimEvent[],
    prevPins: Uint8Array,
    snapshot: CpuSnapshot,
    frameCycles: number,
  ): void {
    if (frameCycles > 0) {
      walkPinTimeline(
        events,
        prevPins,
        frameCycles,
        (dt, pins) => {
          const high = pinLevelById(pins, this.pin.pinId) === 1;
          if (high) {
            this.highActive = true;
            this.accumHighCycles += dt;
          } else if (this.highActive) {
            this.commitHighPulse(this.accumHighCycles);
            this.highActive = false;
            this.accumHighCycles = 0;
          }
        },
        undefined,
        snapshot.archId,
      );
    }

    const diff = this.targetAngle - this.angle;
    if (Math.abs(diff) < 0.5) {
      this.angle = this.targetAngle;
    } else {
      this.angle += diff * 0.45;
    }
  }

  public render(ctx: CanvasRenderingContext2D): void {
    const { x, y } = this.cfg;
    const { w, h } = SERVO_SG90_SIZE;
    ctx.save();
    drawDevicePanel(ctx, x, y, w, h, `SG90 舵机 (${this.cfg.pwm})`);

    // 经典 SG90 蓝色机身
    const cx = x + 60;
    const cy = y + 70;
    ctx.fillStyle = "#0284c7";
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(cx - 42, cy - 18, 84, 34, 6);
    ctx.fill();
    ctx.stroke();

    // 0°/90°/180° 半圆刻度盘
    ctx.strokeStyle = "rgba(148, 163, 184, 0.45)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, 34, Math.PI, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = "#94a3b8";
    ctx.font = "9px ui-monospace, monospace";
    ctx.textAlign = "center";
    ctx.fillText("0°", cx - 40, cy - 4);
    ctx.fillText("90°", cx, cy - 38);
    ctx.fillText("180°", cx + 42, cy - 4);

    // 白色舵臂：0° 朝左 (PI), 90° 朝上 (1.5*PI), 180° 朝右 (2*PI)
    const rad = Math.PI + (this.angle / 180) * Math.PI;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rad);
    ctx.fillStyle = "#f8fafc";
    ctx.strokeStyle = "#334155";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(-6, -6, 38, 12, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#0f172a";
    ctx.beginPath();
    ctx.arc(0, 0, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 右侧读数
    ctx.textAlign = "left";
    ctx.fillStyle = "#38bdf8";
    ctx.font = "bold 18px ui-monospace, monospace";
    ctx.fillText(`${Math.round(this.angle)}°`, x + 112, y + 66);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(`${this.lastPulseUs}μs`, x + 112, y + 84);
    ctx.restore();
  }
}
