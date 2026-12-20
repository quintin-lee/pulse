import type { CpuSnapshot, SimEvent } from "../backend/protocol";
import { drawDevicePanel, MAX_GPIO_BYTES, parsePinName, pinLevelById, walkPinTimeline } from "./pinTimeline";
import type { ParsedPin } from "../board/schema";
import type { VirtualDevice } from "./types";

export interface StepperConfig {
  id?: string;
  /** ULN2003 IN1..IN4 → 线圈 A / B / C / D */
  pins: [string, string, string, string];
  /** 高电平使能线圈（默认 true，ULN2003 达林顿输入高电平导通） */
  activeHigh?: boolean;
  /** 整步模式下每圈步数（默认 2048，对应 28BYJ-48 含 1:64 减速） */
  stepsPerRev?: number;
  clockHz?: number;
  cyclesPerMachine?: number;
  x: number;
  y: number;
}

export const STEPPER_SIZE = { w: 200, h: 150 } as const;

/** 8 拍半步相序：A, AB, B, BC, C, CD, D, DA（bit0=A .. bit3=D） */
const HALF_STEP_PATTERNS = [0b0001, 0b0011, 0b0010, 0b0110, 0b0100, 0b1100, 0b1000, 0b1001];

/**
 * 四相五线步进电机（28BYJ-48 + ULN2003）。
 * 解码线圈通电模式在 8 拍半步序列中的相位差得到步进方向与步数，统计转角与转速。
 */
export class StepperDevice implements VirtualDevice {
  public readonly id: string;
  private cfg: Required<StepperConfig>;
  private coils: ParsedPin[];
  /** 当前相位（0..7，-1 表示未知 / 非法模式） */
  private phase = -1;
  /** 累计半步数（正为顺时针） */
  private halfSteps = 0;
  private coilMask = 0;
  private rpm = 0;
  private missed = 0;

  constructor(config: StepperConfig) {
    this.cfg = {
      ...config,
      id: config.id ?? "stepper",
      activeHigh: config.activeHigh ?? true,
      stepsPerRev: config.stepsPerRev ?? 2048,
      clockHz: config.clockHz ?? 11_059_200,
      cyclesPerMachine: config.cyclesPerMachine ?? 12,
    };
    this.id = this.cfg.id;
    this.coils = config.pins.map(parsePinName);
  }

  public setClockConfig(clockHz: number, cyclesPerMachine: number) {
    this.cfg.clockHz = clockHz;
    this.cfg.cyclesPerMachine = cyclesPerMachine;
  }

  public reset() {
    this.phase = -1;
    this.halfSteps = 0;
    this.coilMask = 0;
    this.rpm = 0;
    this.missed = 0;
  }

  public getSnapshot(): {
    angle: number;
    coilMask: number;
    rpm: number;
    halfSteps: number;
  } {
    return {
      angle: (this.halfSteps / (this.cfg.stepsPerRev * 2)) * Math.PI * 2,
      coilMask: this.coilMask,
      rpm: this.rpm,
      halfSteps: this.halfSteps,
    };
  }

  private readMask(pins: ArrayLike<number>): number {
    let m = 0;
    for (let i = 0; i < 4; i++) {
      const level = pinLevelById(pins, this.coils[i].pinId);
      if ((level === 1) === this.cfg.activeHigh) m |= 1 << i;
    }
    return m;
  }

  private applyMask(mask: number): number {
    this.coilMask = mask;
    const idx = HALF_STEP_PATTERNS.indexOf(mask);
    if (idx < 0) return 0; // 全断电或非法组合：保持转子位置
    if (this.phase < 0) {
      this.phase = idx;
      return 0;
    }
    const delta = (idx - this.phase + 8) % 8;
    this.phase = idx;
    if (delta === 0) return 0;
    if (delta === 4) {
      this.missed++; // 相位跳变 180°，方向不确定（失步）
      return 0;
    }
    const step = delta < 4 ? delta : delta - 8;
    this.halfSteps += step;
    return step;
  }

  public update(
    events: readonly SimEvent[],
    prevPins: Uint8Array,
    snapshot: CpuSnapshot,
    frameCycles: number,
  ) {
    const curPins = snapshot.gpio?.levels ?? snapshot.pins;
    if (frameCycles <= 0) {
      this.applyMask(this.readMask(curPins));
      return;
    }
    if (this.phase < 0) this.applyMask(this.readMask(prevPins));
    this.portLevels.fill(0);
    this.portLevels.set(prevPins.subarray(0, this.portLevels.length));

    let frameSteps = 0;
    walkPinTimeline(
      events,
      prevPins,
      frameCycles,
      undefined,
      (byteIdx, _old, newVal) => {
        if (!this.coils.some((c) => (c.pinId >> 3) === byteIdx)) return;
        frameSteps += this.applyMaskFromPort(byteIdx, newVal);
      },
      snapshot.archId,
    );

    const machineHz = this.cfg.clockHz / this.cfg.cyclesPerMachine;
    const seconds = frameCycles / machineHz;
    const halfStepsPerRev = this.cfg.stepsPerRev * 2;
    const instRpm = seconds > 0 ? (frameSteps / halfStepsPerRev / seconds) * 60 : 0;
    this.rpm = this.rpm * 0.7 + instRpm * 0.3;
    if (Math.abs(this.rpm) < 0.01) this.rpm = 0;
  }

  /** 跟踪各端口最新电平，组合后解码 */
  private portLevels = new Uint8Array(MAX_GPIO_BYTES);
  private applyMaskFromPort(byteIdx: number, value: number): number {
    if (byteIdx < this.portLevels.length) this.portLevels[byteIdx] = value;
    return this.applyMask(this.readMask(this.portLevels));
  }

  public render(ctx: CanvasRenderingContext2D) {
    const { x, y } = this.cfg;
    const { w, h } = STEPPER_SIZE;
    ctx.save();
    drawDevicePanel(ctx, x, y, w, h, "步进电机 28BYJ-48 / ULN2003");

    // 转子圆盘
    const cx = x + 62;
    const cy = y + 82;
    const r = 44;
    const angle = (this.halfSteps / (this.cfg.stepsPerRev * 2)) * Math.PI * 2;
    ctx.fillStyle = "#0f1115";
    ctx.beginPath();
    ctx.arc(cx, cy, r + 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#334155";
    ctx.lineWidth = 1;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (r - 6), cy + Math.sin(a) * (r - 6));
      ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      ctx.stroke();
    }
    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.sin(angle) * (r - 8), cy - Math.cos(angle) * (r - 8));
    ctx.stroke();
    ctx.fillStyle = "#cbd5e1";
    ctx.beginPath();
    ctx.arc(cx, cy, 5, 0, Math.PI * 2);
    ctx.fill();

    // 线圈指示
    const labels = ["A", "B", "C", "D"];
    ctx.font = "bold 10px ui-monospace, monospace";
    ctx.textAlign = "center";
    for (let i = 0; i < 4; i++) {
      const bx = x + 124 + i * 18;
      const on = (this.coilMask >> i) & 1;
      ctx.fillStyle = on ? "#f59e0b" : "#2a2d35";
      ctx.beginPath();
      ctx.roundRect(bx, y + 28, 14, 14, 3);
      ctx.fill();
      ctx.fillStyle = on ? "#111" : "#94a3b8";
      ctx.fillText(labels[i], bx + 7, y + 39);
    }

    const deg = ((this.halfSteps / (this.cfg.stepsPerRev * 2)) * 360) % 360;
    ctx.textAlign = "left";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillStyle = "#e2e8f0";
    ctx.fillText(`${(deg < 0 ? deg + 360 : deg).toFixed(1)}°`, x + 124, y + 62);
    ctx.fillText(`${this.rpm.toFixed(2)} rpm`, x + 124, y + 78);
    ctx.fillStyle = this.rpm > 0.01 ? "#4ade80" : this.rpm < -0.01 ? "#60a5fa" : "#64748b";
    ctx.fillText(this.rpm > 0.01 ? "↻ 正转" : this.rpm < -0.01 ? "↺ 反转" : "■ 停止", x + 124, y + 94);
    ctx.fillStyle = "#64748b";
    ctx.fillText(`步 ${(this.halfSteps / 2).toFixed(1)}`, x + 124, y + 110);
    if (this.missed > 0) {
      ctx.fillStyle = "#f87171";
      ctx.fillText(`失步 ${this.missed}`, x + 124, y + 126);
    }
    ctx.restore();
  }
}
