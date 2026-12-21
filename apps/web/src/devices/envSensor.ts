import type { CpuSnapshot, SimEvent } from "../backend/protocol";
import { parsePin, type ParsedPin } from "../board/schema";
import type { VirtualDevice } from "./types";

export type EnvSensorKind = "light" | "sound" | "distance";

export interface EnvSensorConfig {
  id?: string;
  pin: string;
  kind?: EnvSensorKind;
  label?: string;
  initialValue?: number;
  threshold?: number;
  activeLow?: boolean;
  x: number;
  y: number;
  onChange?: (pinId: number, mv: number) => void;
}

export const ENV_SENSOR_SIZE = { w: 204, h: 68 } as const;

const KIND_META: Record<EnvSensorKind, { icon: string; defaultLabel: string; unit: string; color: string }> = {
  light: { icon: "☀", defaultLabel: "光线传感器", unit: "%", color: "#facc15" },
  sound: { icon: "🎤", defaultLabel: "声音传感器", unit: "dB", color: "#38bdf8" },
  distance: { icon: "📏", defaultLabel: "超声波测距", unit: "cm", color: "#14b8a6" },
};

function clamp100(v: number): number {
  return Math.max(0, Math.min(100, Math.round(v)));
}

/**
 * 少儿友好环境传感器（光敏 / 声音 / 超声波测距）。
 * - 8051：通过阈值比较产生数字 DO 信号，实现 PortInputSource。
 * - 32 位：同时提供 0–3300mV 模拟电压注入（onChange）。
 */
export class EnvSensorDevice implements VirtualDevice {
  public readonly id: string;
  public readonly pinId: number;
  private readonly parsed: ParsedPin;
  private readonly kind: EnvSensorKind;
  private readonly label: string;
  private readonly initialValue: number;
  private readonly threshold: number;
  private readonly activeLow: boolean;
  private readonly x: number;
  private readonly y: number;
  private readonly onChange?: (pinId: number, mv: number) => void;

  private value: number;
  private dragging = false;
  private readonly trackXOff = 14;
  private readonly trackW = 176;

  constructor(cfg: EnvSensorConfig) {
    this.id = cfg.id ?? "env-sensor";
    this.parsed = parsePin(cfg.pin);
    this.pinId = this.parsed.pinId;
    this.kind = cfg.kind ?? "light";
    this.label = cfg.label ?? KIND_META[this.kind].defaultLabel;
    this.initialValue = clamp100(cfg.initialValue ?? 50);
    this.threshold = clamp100(cfg.threshold ?? 50);
    this.activeLow = cfg.activeLow ?? true;
    this.x = cfg.x;
    this.y = cfg.y;
    this.onChange = cfg.onChange;
    this.value = this.initialValue;
  }

  public getKind(): EnvSensorKind {
    return this.kind;
  }

  public getValue(): number {
    return this.value;
  }

  public getMillivolts(): number {
    return Math.round((this.value / 100) * 3300);
  }

  public isTriggered(): boolean {
    return this.kind === "distance"
      ? this.value <= this.threshold
      : this.value >= this.threshold;
  }

  public setValue(v: number): void {
    const next = clamp100(v);
    if (next !== this.value) {
      this.value = next;
      this.onChange?.(this.pinId, this.getMillivolts());
    }
  }

  public getSnapshot(): {
    kind: EnvSensorKind;
    value: number;
    threshold: number;
    triggered: boolean;
    label: string;
  } {
    return {
      kind: this.kind,
      value: this.value,
      threshold: this.threshold,
      triggered: this.isTriggered(),
      label: this.label,
    };
  }

  // PortInputSource 契约（用于 8051 数字输入 DO 同步）
  public ownedPorts(): number[] {
    return this.parsed.arch === "mcs51" ? [this.parsed.port] : [];
  }

  public portContribution(port: number): number {
    if (this.parsed.arch !== "mcs51" || this.parsed.port !== port) return 0xff;
    const low = this.isTriggered() === this.activeLow;
    return low ? (0xff & ~(1 << this.parsed.bit)) : 0xff;
  }

  public universalPinLevels(): Array<{ pinId: number; high: boolean }> {
    return [{ pinId: this.pinId, high: this.isTriggered() !== this.activeLow }];
  }

  public reset(): void {
    this.value = this.initialValue;
    this.dragging = false;
    this.onChange?.(this.pinId, this.getMillivolts());
  }

  public onPointerDown(px: number, py: number): boolean {
    if (
      px < this.x ||
      px > this.x + ENV_SENSOR_SIZE.w ||
      py < this.y ||
      py > this.y + ENV_SENSOR_SIZE.h
    ) {
      return false;
    }
    this.dragging = true;
    this.updateFromX(px);
    return true;
  }

  public onPointerMove(px: number): boolean {
    if (!this.dragging) return false;
    this.updateFromX(px);
    return true;
  }

  public onPointerUp(): boolean {
    if (!this.dragging) return false;
    this.dragging = false;
    return true;
  }

  private updateFromX(px: number): void {
    const ratio = Math.max(0, Math.min(1, (px - (this.x + this.trackXOff)) / this.trackW));
    const next = Math.round(ratio * 100);
    if (next !== this.value) {
      this.value = next;
      this.onChange?.(this.pinId, this.getMillivolts());
    }
  }

  public update(
    _events: readonly SimEvent[],
    _prevPins: Uint8Array,
    _snapshot: CpuSnapshot,
    _frameCycles: number,
  ): void {}

  public render(ctx: CanvasRenderingContext2D): void {
    const meta = KIND_META[this.kind];
    const { w, h } = ENV_SENSOR_SIZE;
    const trackX = this.x + this.trackXOff;
    const trackY = this.y + 45;
    const ratio = this.value / 100;
    const threshRatio = this.threshold / 100;
    const knobX = trackX + ratio * this.trackW;
    const threshX = trackX + threshRatio * this.trackW;
    const triggered = this.isTriggered();

    ctx.save();
    ctx.fillStyle = "#111827";
    ctx.strokeStyle = triggered ? meta.color : "#334155";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(this.x, this.y, w, h, 8);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#e2e8f0";
    ctx.font = "600 11px system-ui, ui-monospace, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(`${meta.icon} ${this.label}: ${this.value}${meta.unit}`, this.x + 12, this.y + 20);

    // DO 触发指示灯
    ctx.fillStyle = triggered ? meta.color : "#334155";
    ctx.beginPath();
    ctx.arc(this.x + w - 16, this.y + 16, 4.5, 0, Math.PI * 2);
    ctx.fill();

    // 滑轨背景
    ctx.fillStyle = "#1e293b";
    ctx.beginPath();
    ctx.roundRect(trackX, trackY - 3, this.trackW, 6, 3);
    ctx.fill();

    // 已填充部分
    ctx.fillStyle = meta.color;
    ctx.beginPath();
    ctx.roundRect(trackX, trackY - 3, this.trackW * ratio, 6, 3);
    ctx.fill();

    // 阈值刻度线
    ctx.strokeStyle = "#f87171";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(threshX, trackY - 8);
    ctx.lineTo(threshX, trackY + 8);
    ctx.stroke();

    // 拖动手柄
    ctx.beginPath();
    ctx.arc(knobX, trackY, 7, 0, Math.PI * 2);
    ctx.fillStyle = triggered ? meta.color : "#cbd5e1";
    ctx.fill();
    ctx.strokeStyle = "#0f172a";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = "#64748b";
    ctx.font = "9px ui-monospace, monospace";
    ctx.fillText(`${this.parsed.canonical} · 阈值 ${this.threshold}${meta.unit}`, this.x + 12, this.y + 62);
    ctx.restore();
  }
}
