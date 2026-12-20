import type { CpuSnapshot, SimEvent } from "../backend/protocol";
import type { VirtualDevice } from "./types";

export type TftControllerKind = "st7789" | "ili9341" | "st7735" | "gc9a01";

export interface TftControllerPreset {
  label: string;
  width: number;
  height: number;
  round: boolean;
}

export const TFT_PRESETS: Record<TftControllerKind, TftControllerPreset> = {
  st7789: { label: "ST7789", width: 240, height: 240, round: false },
  ili9341: { label: "ILI9341", width: 240, height: 320, round: false },
  st7735: { label: "ST7735", width: 128, height: 160, round: false },
  gc9a01: { label: "GC9A01", width: 240, height: 240, round: true },
};

export interface TftLcdOptions {
  id: string;
  x: number;
  y: number;
  controller?: TftControllerKind;
  width?: number;
  height?: number;
  round?: boolean;
  pinLabel?: string;
}

export interface TftDirtyRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * MIPI-DCS 彩色 TFT LCD 虚拟外设（ST7789 / ILI9341 / ST7735 / GC9A01）。
 *
 * 像素解码在 Rust 内核 `MipiDcsDisplay` 中完成，前端通过 `applyDirtyRect`
 * 或 `setFrameRgba` 将 RGBA8888 区域写入离屏画布，供 2D 板卡与 3D 纹理共享。
 */
export class TftLcdDevice implements VirtualDevice {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly controller: TftControllerKind;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly round: boolean;
  readonly pinLabel: string;

  /** 画布展示宽高（按最长边 220px 等比缩放） */
  readonly displayW: number;
  readonly displayH: number;
  readonly cardW: number;
  readonly cardH: number;

  private offscreen: HTMLCanvasElement | null = null;
  private offCtx: CanvasRenderingContext2D | null = null;
  private hasFrame = false;
  private lastDirty: TftDirtyRect | null = null;

  constructor(opts: TftLcdOptions) {
    this.id = opts.id;
    this.x = opts.x;
    this.y = opts.y;
    this.controller = opts.controller ?? "st7789";
    const preset = TFT_PRESETS[this.controller];
    this.pixelWidth = Math.max(16, opts.width ?? preset.width);
    this.pixelHeight = Math.max(16, opts.height ?? preset.height);
    this.round = opts.round ?? preset.round;
    this.pinLabel = opts.pinLabel ?? "";

    const maxEdge = 200;
    const scale = maxEdge / Math.max(this.pixelWidth, this.pixelHeight);
    this.displayW = Math.max(96, Math.round(this.pixelWidth * scale));
    this.displayH = Math.max(96, Math.round(this.pixelHeight * scale));
    this.cardW = this.displayW + 24;
    this.cardH = this.displayH + 40;
  }

  /** 获取离屏像素画布（供 3D `CanvasTexture` 直接贴图） */
  getCanvas(): HTMLCanvasElement | null {
    return this.offscreen;
  }

  getLastDirtyRect(): TftDirtyRect | null {
    return this.lastDirty;
  }

  hasRenderedFrame(): boolean {
    return this.hasFrame;
  }

  private ensureOffscreen(): CanvasRenderingContext2D | null {
    if (this.offCtx) return this.offCtx;
    if (typeof document === "undefined") return null;
    const canvas = document.createElement("canvas");
    canvas.width = this.pixelWidth;
    canvas.height = this.pixelHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = "#0a0e14";
    ctx.fillRect(0, 0, this.pixelWidth, this.pixelHeight);
    this.offscreen = canvas;
    this.offCtx = ctx;
    return ctx;
  }

  /** 增量写入脏矩形 RGBA8888 像素 */
  applyDirtyRect(rect: TftDirtyRect, rgba: Uint8Array | Uint8ClampedArray): void {
    this.lastDirty = rect;
    this.hasFrame = true;
    const ctx = this.ensureOffscreen();
    if (!ctx) return;
    if (rect.width <= 0 || rect.height <= 0) return;
    const clamped =
      rgba instanceof Uint8ClampedArray
        ? new Uint8ClampedArray(rgba)
        : new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength);
    const copy = new Uint8ClampedArray(clamped);
    const img = new ImageData(copy, rect.width, rect.height);
    ctx.putImageData(img, rect.x, rect.y);
  }

  /** 全量替换 RGBA8888 帧缓冲 */
  setFrameRgba(rgba: Uint8Array | Uint8ClampedArray): void {
    this.applyDirtyRect(
      { x: 0, y: 0, width: this.pixelWidth, height: this.pixelHeight },
      rgba,
    );
  }

  update(
    _events: readonly SimEvent[],
    _prevPins: Uint8Array,
    _snapshot: CpuSnapshot,
    _frameCycles: number,
  ): void {
    // 像素状态由内核 `MipiDcsDisplay` 维护，通过 applyDirtyRect/setFrameRgba 同步
  }

  reset(): void {
    this.hasFrame = false;
    this.lastDirty = null;
    if (this.offCtx) {
      this.offCtx.fillStyle = "#0a0e14";
      this.offCtx.fillRect(0, 0, this.pixelWidth, this.pixelHeight);
    }
  }

  render(ctx: CanvasRenderingContext2D): void {
    const { x, y, cardW, cardH, displayW, displayH } = this;
    const preset = TFT_PRESETS[this.controller];

    ctx.save();
    // PCB 外框
    ctx.fillStyle = "#111827";
    ctx.strokeStyle = "#334155";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(x, y, cardW, cardH, 8);
    ctx.fill();
    ctx.stroke();

    // 标题栏
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textBaseline = "middle";
    ctx.fillText(
      `${preset.label} ${this.pixelWidth}×${this.pixelHeight}`,
      x + 10,
      y + 12,
    );

    // 屏幕区域
    const sx = x + 12;
    const sy = y + 22;
    ctx.save();
    ctx.beginPath();
    if (this.round) {
      ctx.arc(
        sx + displayW / 2,
        sy + displayH / 2,
        Math.min(displayW, displayH) / 2,
        0,
        Math.PI * 2,
      );
    } else {
      ctx.roundRect(sx, sy, displayW, displayH, 4);
    }
    ctx.clip();

    if (this.offscreen && this.hasFrame) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.offscreen, sx, sy, displayW, displayH);
    } else {
      ctx.fillStyle = "#0a0e14";
      ctx.fillRect(sx, sy, displayW, displayH);
      ctx.fillStyle = "#475569";
      ctx.font = "500 10px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "center";
      ctx.fillText(
        `${preset.label} READY`,
        sx + displayW / 2,
        sy + displayH / 2,
      );
      ctx.textAlign = "left";
    }
    ctx.restore();

    // 屏幕边框描边
    ctx.strokeStyle = this.hasFrame ? "#38bdf8" : "#334155";
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (this.round) {
      ctx.arc(
        sx + displayW / 2,
        sy + displayH / 2,
        Math.min(displayW, displayH) / 2,
        0,
        Math.PI * 2,
      );
    } else {
      ctx.roundRect(sx, sy, displayW, displayH, 4);
    }
    ctx.stroke();

    // 底部引脚提示
    if (this.pinLabel) {
      ctx.fillStyle = "#64748b";
      ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText(this.pinLabel, x + 10, y + cardH - 9);
    }
    ctx.restore();
  }
}
