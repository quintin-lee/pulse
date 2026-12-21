import { EventKind, type CpuSnapshot, type SimEvent } from "../backend/protocol";
import type { VirtualDevice } from "./types";

export interface Ws2812StripConfig {
  id?: string;
  x: number;
  y: number;
  count?: number;
  channel?: number;
}

/** WS2812 RGB 灯带（消费 PwmDuty / SpiXfer 事件更新灯珠亮度与色彩） */
export class Ws2812StripDevice implements VirtualDevice {
  public readonly id: string;
  private x: number;
  private y: number;
  private count: number;
  private channel: number;
  private pixels: Array<[number, number, number]>;
  private rxBuf: number[] = [];

  constructor(cfg: Ws2812StripConfig) {
    this.id = cfg.id ?? "ws2812-strip";
    this.x = cfg.x;
    this.y = cfg.y;
    this.count = Math.max(1, Math.min(16, cfg.count ?? 8));
    this.channel = cfg.channel ?? 0;
    this.pixels = Array.from({ length: this.count }, () => [16, 24, 38]);
  }

  public getSnapshot(): {
    count: number;
    pixels: ReadonlyArray<[number, number, number]>;
  } {
    return { count: this.count, pixels: this.pixels };
  }

  public reset(): void {
    this.rxBuf = [];
    this.pixels = Array.from({ length: this.count }, () => [16, 24, 38]);
  }

  public setAllDirect(r: number, g: number, b: number): void {
    const cr = Math.max(0, Math.min(255, Math.round(r)));
    const cg = Math.max(0, Math.min(255, Math.round(g)));
    const cb = Math.max(0, Math.min(255, Math.round(b)));
    for (let i = 0; i < this.count; i++) {
      this.pixels[i] = [cr, cg, cb];
    }
  }

  public setPixelDirect(index: number, r: number, g: number, b: number): void {
    const i = Math.trunc(index);
    if (i < 0 || i >= this.count) return;
    this.pixels[i] = [
      Math.max(0, Math.min(255, Math.round(r))),
      Math.max(0, Math.min(255, Math.round(g))),
      Math.max(0, Math.min(255, Math.round(b))),
    ];
  }

  public update(
    events: readonly SimEvent[],
    _prevPins: Uint8Array,
    _snapshot: CpuSnapshot,
    _frameCycles: number,
  ): void {
    for (const ev of events) {
      if (ev.kind === EventKind.PwmDuty && ev.port === this.channel) {
        const ratio = Math.max(0, Math.min(1, ev.value / 1000));
        const r = Math.round(56 * ratio + 16);
        const g = Math.round(189 * ratio + 18);
        const b = Math.round(248 * ratio + 24);
        for (let i = 0; i < this.count; i++) {
          this.pixels[i] = [r, g, b];
        }
      } else if (ev.kind === EventKind.SpiXfer) {
        this.rxBuf.push(ev.value & 0xff);
        if (this.rxBuf.length >= this.count * 3) {
          for (let i = 0; i < this.count; i++) {
            const g = this.rxBuf[i * 3] ?? 0;
            const r = this.rxBuf[i * 3 + 1] ?? 0;
            const b = this.rxBuf[i * 3 + 2] ?? 0;
            this.pixels[i] = [r, g, b];
          }
          this.rxBuf = [];
        }
      }
    }
  }

  public render(ctx: CanvasRenderingContext2D): void {
    const pitch = 28;
    const w = this.count * pitch + 20;
    const h = 58;

    ctx.save();
    ctx.fillStyle = "#111827";
    ctx.strokeStyle = "#334155";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(this.x, this.y, w, h, 8);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 10px ui-monospace, monospace";
    ctx.fillText(`WS2812 RGB ×${this.count}`, this.x + 10, this.y + 15);

    for (let i = 0; i < this.count; i++) {
      const [r, g, b] = this.pixels[i];
      const cx = this.x + 24 + i * pitch;
      const cy = this.y + 37;
      ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
      ctx.beginPath();
      ctx.arc(cx, cy, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#475569";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.restore();
  }
}
