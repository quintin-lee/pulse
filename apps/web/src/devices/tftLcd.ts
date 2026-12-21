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
  onTouch?: (pressed: boolean, x: number, y: number) => void;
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
  private frameVersion = 0;
  private hoverInfo: { px: number; py: number; rgb565: number; css: string } | null = null;
  private touchPoint: { px: number; py: number } | null = null;
  private readonly onTouch?: (pressed: boolean, x: number, y: number) => void;

  constructor(opts: TftLcdOptions) {
    this.id = opts.id;
    this.x = opts.x;
    this.y = opts.y;
    this.controller = opts.controller ?? "st7789";
    this.onTouch = opts.onTouch;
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

  /** 帧版本号：仅在写入脏矩形或 reset 时递增，供 3D CanvasTexture 按需上传 */
  getFrameVersion(): number {
    return this.frameVersion;
  }

  /** 返回当前触摸状态（供浏览器直跑引擎读取 CST816S 触控） */
  getTouchState(): { pressed: boolean; x: number; y: number } {
    return {
      pressed: this.touchPoint !== null,
      x: this.touchPoint?.px ?? 0,
      y: this.touchPoint?.py ?? 0,
    };
  }

  /** 直接向离屏缓冲填充 RGB565 矩形（供浏览器 32 位积木直跑引擎使用） */
  fillRectDirect(x: number, y: number, w: number, h: number, rgb565: number): void {
    const x0 = Math.max(0, Math.min(this.pixelWidth, Math.trunc(x)));
    const y0 = Math.max(0, Math.min(this.pixelHeight, Math.trunc(y)));
    const x1 = Math.max(x0, Math.min(this.pixelWidth, Math.trunc(x + w)));
    const y1 = Math.max(y0, Math.min(this.pixelHeight, Math.trunc(y + h)));
    const rw = x1 - x0;
    const rh = y1 - y0;
    if (rw <= 0 || rh <= 0) return;
    const r = ((rgb565 >> 11) & 0x1f) * 255 / 31;
    const g = ((rgb565 >> 5) & 0x3f) * 255 / 63;
    const b = (rgb565 & 0x1f) * 255 / 31;
    const rgba = new Uint8ClampedArray(rw * rh * 4);
    for (let i = 0; i < rw * rh; i++) {
      rgba[i * 4] = Math.round(r);
      rgba[i * 4 + 1] = Math.round(g);
      rgba[i * 4 + 2] = Math.round(b);
      rgba[i * 4 + 3] = 255;
    }
    this.applyDirtyRect({ x: x0, y: y0, width: rw, height: rh }, rgba);
  }

  /** 读取离屏画布指定像素的 RGB888 与 RGB565 值 */
  samplePixel(px: number, py: number): { r: number; g: number; b: number; rgb565: number } | null {
    if (!this.offCtx || !this.hasFrame) return null;
    if (px < 0 || py < 0 || px >= this.pixelWidth || py >= this.pixelHeight) return null;
    const data = this.offCtx.getImageData(px, py, 1, 1).data;
    const r = data[0];
    const g = data[1];
    const b = data[2];
    const rgb565 = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
    return { r, g, b, rgb565 };
  }

  /** 导出当前帧为 PNG Data URL */
  exportPngDataUrl(): string | null {
    if (!this.offscreen || !this.hasFrame) return null;
    try {
      return this.offscreen.toDataURL("image/png");
    } catch {
      return null;
    }
  }

  private getPngButtonRect(): { x: number; y: number; w: number; h: number } {
    return { x: this.x + this.cardW - 40, y: this.y + 4, w: 32, h: 15 };
  }

  private mapCanvasToPixel(cx: number, cy: number): { px: number; py: number } | null {
    const sx = this.x + 12;
    const sy = this.y + 22;
    if (cx < sx || cx >= sx + this.displayW || cy < sy || cy >= sy + this.displayH) {
      return null;
    }
    const px = Math.min(
      this.pixelWidth - 1,
      Math.max(0, Math.floor(((cx - sx) / this.displayW) * this.pixelWidth)),
    );
    const py = Math.min(
      this.pixelHeight - 1,
      Math.max(0, Math.floor(((cy - sy) / this.displayH) * this.pixelHeight)),
    );
    return { px, py };
  }

  /** 供 3D 视图等外部调用方直接注入触摸事件（坐标为屏幕逻辑像素） */
  dispatchTouch(pressed: boolean, px: number, py: number): void {
    const cx = Math.min(this.pixelWidth - 1, Math.max(0, Math.round(px)));
    const cy = Math.min(this.pixelHeight - 1, Math.max(0, Math.round(py)));
    this.touchPoint = pressed ? { px: cx, py: cy } : null;
    this.onTouch?.(pressed, cx, cy);
  }

  /** 点击标题栏右侧 PNG 按钮导出当前屏幕截图；点击屏幕区域上报 CST816S 触摸按下 */
  onPointerDown(cx: number, cy: number): boolean {
    const btn = this.getPngButtonRect();
    if (cx >= btn.x && cx <= btn.x + btn.w && cy >= btn.y && cy <= btn.y + btn.h) {
      const url = this.exportPngDataUrl();
      if (url && typeof document !== "undefined") {
        const a = document.createElement("a");
        a.href = url;
        a.download = `${this.controller}-${this.pixelWidth}x${this.pixelHeight}.png`;
        a.click();
      }
      return true;
    }
    const hit = this.mapCanvasToPixel(cx, cy);
    if (hit) {
      this.touchPoint = hit;
      this.onTouch?.(true, hit.px, hit.py);
      return true;
    }
    return false;
  }

  /** 抬起指针时上报触摸释放 */
  onPointerUp(): boolean {
    if (!this.touchPoint) return false;
    const last = this.touchPoint;
    this.touchPoint = null;
    this.onTouch?.(false, last.px, last.py);
    return true;
  }

  /** 悬停屏幕区域实时采样像素坐标与 RGB565 色值；按下拖动时连续上报触摸坐标 */
  onPointerMove(cx: number, cy: number): boolean {
    const hit = this.mapCanvasToPixel(cx, cy);
    if (hit) {
      let changed = false;
      if (this.touchPoint) {
        if (this.touchPoint.px !== hit.px || this.touchPoint.py !== hit.py) {
          this.touchPoint = hit;
          this.onTouch?.(true, hit.px, hit.py);
          changed = true;
        }
      }
      if (this.hasFrame) {
        const s = this.samplePixel(hit.px, hit.py);
        if (s) {
          const next = {
            px: hit.px,
            py: hit.py,
            rgb565: s.rgb565,
            css: `rgb(${s.r},${s.g},${s.b})`,
          };
          if (
            !this.hoverInfo ||
            this.hoverInfo.px !== next.px ||
            this.hoverInfo.py !== next.py ||
            this.hoverInfo.rgb565 !== next.rgb565
          ) {
            this.hoverInfo = next;
            changed = true;
          }
        }
      }
      return changed;
    }
    if (this.hoverInfo) {
      this.hoverInfo = null;
      return true;
    }
    return false;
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
    this.frameVersion++;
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
    this.hoverInfo = null;
    this.touchPoint = null;
    this.frameVersion++;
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

    // 标题栏 + PNG 截图按钮
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textBaseline = "middle";
    ctx.fillText(
      `${preset.label} ${this.pixelWidth}×${this.pixelHeight}`,
      x + 10,
      y + 12,
    );
    if (this.hasFrame) {
      const btn = this.getPngButtonRect();
      ctx.fillStyle = "#1e293b";
      ctx.strokeStyle = "#475569";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(btn.x, btn.y, btn.w, btn.h, 3);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#94a3b8";
      ctx.font = "600 8px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "center";
      ctx.fillText("PNG", btn.x + btn.w / 2, btn.y + btn.h / 2 + 0.5);
      ctx.textAlign = "left";
    }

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
    if (this.touchPoint) {
      const tx = sx + ((this.touchPoint.px + 0.5) / this.pixelWidth) * this.displayW;
      const ty = sy + ((this.touchPoint.py + 0.5) / this.pixelHeight) * this.displayH;
      ctx.strokeStyle = "#38bdf8";
      ctx.fillStyle = "rgba(56, 189, 248, 0.28)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(tx, ty, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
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

    // 底部：优先显示鼠标悬停像素坐标与 RGB565 色值，否则显示引脚提示
    if (this.hoverInfo) {
      const hex = this.hoverInfo.rgb565.toString(16).toUpperCase().padStart(4, "0");
      ctx.fillStyle = this.hoverInfo.css;
      ctx.fillRect(x + 10, y + cardH - 13, 8, 8);
      ctx.strokeStyle = "#64748b";
      ctx.strokeRect(x + 10, y + cardH - 13, 8, 8);
      ctx.fillStyle = "#e2e8f0";
      ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText(
        `(${this.hoverInfo.px},${this.hoverInfo.py}) 0x${hex}`,
        x + 22,
        y + cardH - 9,
      );
    } else if (this.pinLabel) {
      ctx.fillStyle = "#64748b";
      ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText(this.pinLabel, x + 10, y + cardH - 9);
    }
    ctx.restore();
  }
}
