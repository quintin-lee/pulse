import type { CpuSnapshot, SimEvent } from "../backend/protocol";
import { drawDevicePanel, parsePinName, pinLevelById, walkPinTimeline } from "./pinTimeline";
import type { ParsedPin } from "../board/schema";
import type { VirtualDevice } from "./types";

export interface DcMotorConfig {
  id?: string;
  /** PWM 使能引脚（L298N ENA / MOS 管栅极） */
  pwm: string;
  /** 可选方向引脚：高电平正转，低电平反转 */
  dir?: string;
  /** PWM 高电平有效（默认 true） */
  activeHigh?: boolean;
  /** 100% 占空比时的空载转速（默认 3000 rpm） */
  maxRpm?: number;
  clockHz?: number;
  cyclesPerMachine?: number;
  x: number;
  y: number;
}

export const DC_MOTOR_SIZE = { w: 170, h: 120 } as const;

/** 机械时间常数（秒）：一阶惯性系统，转速按指数逼近目标值 */
const MOTOR_TAU = 0.35;

/**
 * 直流电机：按 PWM 占空比计算目标转速，叠加一阶惯性模型，并以仿真时间积分叶片转角。
 */
export class DcMotorDevice implements VirtualDevice {
  public readonly id: string;
  private cfg: Required<Omit<DcMotorConfig, "dir">> & { dir?: string };
  private pwmPin: ParsedPin;
  private dirPin: ParsedPin | null;
  private duty = 0;
  private rpm = 0;
  private angle = 0;
  private forward = true;

  constructor(config: DcMotorConfig) {
    this.cfg = {
      ...config,
      id: config.id ?? "motor",
      activeHigh: config.activeHigh ?? true,
      maxRpm: config.maxRpm ?? 3000,
      clockHz: config.clockHz ?? 11_059_200,
      cyclesPerMachine: config.cyclesPerMachine ?? 12,
    };
    this.id = this.cfg.id;
    this.pwmPin = parsePinName(config.pwm);
    this.dirPin = config.dir ? parsePinName(config.dir) : null;
  }

  public setClockConfig(clockHz: number, cyclesPerMachine: number) {
    this.cfg.clockHz = clockHz;
    this.cfg.cyclesPerMachine = cyclesPerMachine;
  }

  public reset() {
    this.duty = 0;
    this.rpm = 0;
    this.angle = 0;
    this.forward = true;
  }

  public getSnapshot(): {
    angle: number;
    rpm: number;
    duty: number;
    forward: boolean;
    maxRpm: number;
  } {
    return {
      angle: this.angle,
      rpm: this.rpm,
      duty: this.duty,
      forward: this.forward,
      maxRpm: this.cfg.maxRpm,
    };
  }

  public update(
    events: readonly SimEvent[],
    prevPins: Uint8Array,
    snapshot: CpuSnapshot,
    frameCycles: number,
  ) {
    const active = (pins: ArrayLike<number>) => (pinLevelById(pins, this.pwmPin.pinId) === 1) === this.cfg.activeHigh;
    const curPins = snapshot.gpio?.levels ?? snapshot.pins;
    if (this.dirPin) {
      this.forward = pinLevelById(curPins, this.dirPin.pinId) === 1;
    }
    if (frameCycles <= 0) {
      this.duty = active(curPins) ? 1 : 0;
      return;
    }

    let on = 0;
    walkPinTimeline(
      events,
      prevPins,
      frameCycles,
      (dt, pins) => {
        if (active(pins)) on += dt;
      },
      undefined,
      snapshot.archId,
    );
    this.duty = Math.min(1, on / frameCycles);

    const seconds = frameCycles / (this.cfg.clockHz / this.cfg.cyclesPerMachine);
    const target = this.duty * this.cfg.maxRpm * (this.forward ? 1 : -1);
    const k = 1 - Math.exp(-seconds / MOTOR_TAU);
    this.rpm += (target - this.rpm) * k;
    if (Math.abs(this.rpm) < 0.5 && target === 0) this.rpm = 0;
    // 叶片视觉转角：真实转速过快时出现频闪，这里按 1/50 缩放展示
    this.angle = (this.angle + (this.rpm / 60) * seconds * Math.PI * 2 * 0.02) % (Math.PI * 2);
  }

  public render(ctx: CanvasRenderingContext2D) {
    const { x, y } = this.cfg;
    const { w, h } = DC_MOTOR_SIZE;
    ctx.save();
    drawDevicePanel(ctx, x, y, w, h, `直流电机 PWM ${this.cfg.pwm}`);

    const cx = x + 50;
    const cy = y + 66;
    ctx.fillStyle = "#0f1115";
    ctx.beginPath();
    ctx.arc(cx, cy, 38, 0, Math.PI * 2);
    ctx.fill();

    // 三叶风扇
    const speedRatio = Math.min(1, Math.abs(this.rpm) / this.cfg.maxRpm);
    ctx.fillStyle = speedRatio > 0.02 ? "#38bdf8" : "#475569";
    for (let i = 0; i < 3; i++) {
      const a = this.angle + (i * Math.PI * 2) / 3;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(a);
      ctx.globalAlpha = 0.55 + 0.45 * (1 - speedRatio * 0.6);
      ctx.beginPath();
      ctx.ellipse(0, -18, 8, 17, 0.35, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.fillStyle = "#cbd5e1";
    ctx.beginPath();
    ctx.arc(cx, cy, 6, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = "10px ui-monospace, monospace";
    ctx.textAlign = "left";
    ctx.fillStyle = "#e2e8f0";
    ctx.fillText(`${Math.round(Math.abs(this.rpm))} rpm`, x + 98, y + 44);
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(`占空 ${Math.round(this.duty * 100)}%`, x + 98, y + 62);
    if (this.dirPin) {
      ctx.fillStyle = this.forward ? "#4ade80" : "#60a5fa";
      ctx.fillText(this.forward ? "↻ 正转" : "↺ 反转", x + 98, y + 80);
    }
    ctx.fillStyle = "#2a2d35";
    ctx.fillRect(x + 98, y + 92, 60, 6);
    ctx.fillStyle = "#38bdf8";
    ctx.fillRect(x + 98, y + 92, 60 * speedRatio, 6);
    ctx.restore();
  }
}
