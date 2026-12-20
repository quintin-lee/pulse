import { parsePin } from "../board/schema";
import type { CpuSnapshot, SimEvent } from "../backend/protocol";
import type { VirtualDevice } from "./types";

export interface AdcPotConfig {
  id?: string;
  pin: string;
  x: number;
  y: number;
  label?: string;
  initialMv?: number;
  onChange?: (pinId: number, mv: number) => void;
}

/** 交互式 ADC 电位器滑块（0–3300 mV -> PinLevel::Analog 注入） */
export class AdcPotDevice implements VirtualDevice {
  public readonly id: string;
  public readonly pinId: number;
  private x: number;
  private y: number;
  private label: string;
  private mv: number;
  private initialMv: number;
  private dragging = false;
  private onChange?: (pinId: number, mv: number) => void;

  private readonly width = 200;
  private readonly height = 58;
  private readonly trackXOff = 14;
  private readonly trackW = 172;

  constructor(cfg: AdcPotConfig) {
    this.id = cfg.id ?? "adc-pot";
    this.pinId = parsePin(cfg.pin).pinId;
    this.x = cfg.x;
    this.y = cfg.y;
    this.label = cfg.label ?? `ADC (${cfg.pin})`;
    this.initialMv = Math.max(0, Math.min(3300, Math.round(cfg.initialMv ?? 1650)));
    this.mv = this.initialMv;
    this.onChange = cfg.onChange;
  }

  public getMillivolts(): number {
    return this.mv;
  }

  public getLabel(): string {
    return this.label;
  }

  public setMillivolts(mv: number): void {
    const next = Math.max(0, Math.min(3300, Math.round(mv)));
    if (next !== this.mv) {
      this.mv = next;
      this.onChange?.(this.pinId, this.mv);
    }
  }

  public reset(): void {
    this.mv = this.initialMv;
    this.dragging = false;
    this.onChange?.(this.pinId, this.mv);
  }

  public onPointerDown(px: number, py: number): boolean {
    if (px < this.x || px > this.x + this.width || py < this.y || py > this.y + this.height) {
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
    const next = Math.round(ratio * 3300);
    if (next !== this.mv) {
      this.mv = next;
      this.onChange?.(this.pinId, this.mv);
    }
  }

  public update(
    _events: readonly SimEvent[],
    _prevPins: Uint8Array,
    _snapshot: CpuSnapshot,
    _frameCycles: number,
  ): void {}

  public render(ctx: CanvasRenderingContext2D): void {
    const trackX = this.x + this.trackXOff;
    const trackY = this.y + 38;
    const ratio = this.mv / 3300;
    const knobX = trackX + ratio * this.trackW;

    ctx.save();
    ctx.fillStyle = "#111827";
    ctx.strokeStyle = "#334155";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(this.x, this.y, this.width, this.height, 8);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#e2e8f0";
    ctx.font = "600 11px ui-monospace, monospace";
    ctx.fillText(`${this.label}: ${(this.mv / 1000).toFixed(2)}V (${this.mv}mV)`, this.x + 12, this.y + 18);

    ctx.fillStyle = "#1e293b";
    ctx.beginPath();
    ctx.roundRect(trackX, trackY - 3, this.trackW, 6, 3);
    ctx.fill();

    ctx.fillStyle = "#f59e0b";
    ctx.beginPath();
    ctx.roundRect(trackX, trackY - 3, this.trackW * ratio, 6, 3);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(knobX, trackY, 7, 0, Math.PI * 2);
    ctx.fillStyle = "#fbbf24";
    ctx.fill();
    ctx.strokeStyle = "#0f172a";
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();
  }
}
