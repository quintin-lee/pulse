import type { FramePayload } from "../backend/wasmBackend";
import { MAX_GPIO_BYTES } from "./pinTimeline";
import type { VirtualDevice } from "./types";
export interface BoardHighlightRect {
  x: number;
  y: number;
  w: number;
  h: number;
  label?: string;
  color?: string;
}

export class BoardRenderer {
  private ctx: CanvasRenderingContext2D;
  private devices: VirtualDevice[] = [];
  private prevPins = new Uint8Array(MAX_GPIO_BYTES);
  private highlightRect: BoardHighlightRect | null = null;
  public onFramePayload?: (payload: FramePayload) => void;

  private displayScale = 1;
  /** 3D 视图开启时跳过 2D 主画布绘制，仅更新各外设内部状态并触发回调 */
  public skip2dPaint = false;
  public onAfterRender?: () => void;

  constructor(
    private canvas: HTMLCanvasElement,
    private readonly width = 560,
    private readonly height = 220,
  ) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D 上下文初始化失败");
    this.ctx = ctx;
    this.applyBackingStore();
    this.prevPins.fill(0xFF, 0, 4);
  }

  /** 板卡逻辑尺寸（外设坐标系，与显示缩放无关） */
  public get logicalSize(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  /**
   * 设置显示缩放比例：按 dpr × scale 重建后备缓冲并重设变换，
   * 放大时保持清晰；外设绘制与 hitTest 仍使用逻辑坐标。
   */
  public setDisplayScale(scale: number) {
    const next = Number.isFinite(scale) && scale > 0 ? scale : 1;
    if (Math.abs(next - this.displayScale) < 0.001) return;
    this.displayScale = next;
    this.applyBackingStore();
    this.renderOnly();
  }

  private applyBackingStore() {
    const { canvas, ctx, width, height, displayScale } = this;
    const pxScale = (window.devicePixelRatio || 1) * displayScale;
    canvas.width = Math.round(width * pxScale);
    canvas.height = Math.round(height * pxScale);
    canvas.style.width = `${width * displayScale}px`;
    canvas.style.height = `${height * displayScale}px`;
    // 修改 canvas 尺寸会重置上下文状态，需重新设置变换
    ctx.setTransform(pxScale, 0, 0, pxScale, 0, 0);
  }

  public addDevice(device: VirtualDevice) {
    this.devices.push(device);
  }

  public reset() {
    this.prevPins.fill(0);
    this.prevPins.fill(0xFF, 0, 4);
    for (const dev of this.devices) dev.reset();
    // 复位后主动重绘初始态，避免切换板卡或复位后画布留白
    this.renderOnly();
  }

  private clearCanvas() {
    const { ctx, canvas } = this;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }

  public setHighlightRect(rect: BoardHighlightRect | null) {
    const cur = this.highlightRect;
    if (
      cur === rect ||
      (cur &&
        rect &&
        cur.x === rect.x &&
        cur.y === rect.y &&
        cur.w === rect.w &&
        cur.h === rect.h &&
        cur.label === rect.label &&
        cur.color === rect.color)
    ) {
      return;
    }
    this.highlightRect = rect;
    this.renderOnly();
  }

  private renderHighlightOverlay() {
    const r = this.highlightRect;
    if (!r || this.skip2dPaint) return;
    const { ctx, width, height } = this;
    const pad = 4;
    const x = Math.max(2, r.x - pad);
    const y = Math.max(2, r.y - pad);
    const w = Math.min(width - x - 2, r.w + pad * 2);
    const h = Math.min(height - y - 2, r.h + pad * 2);
    if (w <= 0 || h <= 0) return;

    const color = r.color ?? "#38bdf8";
    ctx.save();
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.1;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 8);
    ctx.fill();

    ctx.globalAlpha = 0.95;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 8);
    ctx.stroke();

    if (r.label) {
      ctx.setLineDash([]);
      ctx.font = "600 10px ui-sans-serif, system-ui, sans-serif";
      const textW = ctx.measureText(r.label).width;
      const pillW = textW + 10;
      const pillH = 16;
      const pillX = Math.max(4, Math.min(width - pillW - 4, x + 4));
      const pillY = y >= pillH + 4 ? y - pillH - 2 : y + 4;
      ctx.fillStyle = "rgba(11, 14, 20, 0.92)";
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, 4);
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = "#f8fafc";
      ctx.textBaseline = "middle";
      ctx.fillText(r.label, pillX + 5, pillY + pillH / 2 + 0.5);
    }
    ctx.restore();
  }

  /** 仅重绘画布（用于暂停态用户点击虚拟按键/开关/逻辑分析仪控制条后的即时反馈） */
  public renderOnly() {
    if (!this.skip2dPaint) {
      this.clearCanvas();
      for (const dev of this.devices) {
        dev.render(this.ctx);
      }
      this.renderHighlightOverlay();
    }
    this.onAfterRender?.();
  }

  public onFrame({ snapshot, events, frameCycles }: FramePayload) {
    // 1. 依次更新所有虚拟外设状态
    for (const dev of this.devices) {
      dev.update(events, this.prevPins, snapshot, frameCycles);
    }
    // 2. 保存本帧末尾全量扁平引脚电平作为下一帧起点
    const src = snapshot.gpio?.levels ?? snapshot.pins;
    this.prevPins.fill(0);
    this.prevPins.set(src.subarray(0, this.prevPins.length));

    // 3. 绘制虚拟开发板画布
    if (!this.skip2dPaint) {
      this.clearCanvas();
      for (const dev of this.devices) {
        dev.render(this.ctx);
      }
      this.renderHighlightOverlay();
    }
    this.onAfterRender?.();

    // 4. 向外部回调汇报本帧（供 App 层同步 PC 等状态）
    this.onFramePayload?.({ snapshot, events, frameCycles });
  }
}
