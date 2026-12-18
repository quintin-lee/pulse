import type { VirtualDevice } from "./types";

export interface MatrixKeypadConfig {
  id?: string;
  port: number; // 常见接在 P1 或 P3（低 4 位行，高 4 位列）
  x: number;
  y: number;
  labels?: string[];
  onKeyMaskChange: (port: number, mask: number) => void;
}

const DEFAULT_LABELS = [
  "1", "2", "3", "A",
  "4", "5", "6", "B",
  "7", "8", "9", "C",
  "*", "0", "#", "D",
];

export class MatrixKeypadDevice implements VirtualDevice {
  public readonly id: string;
  private cfg: Required<MatrixKeypadConfig>;
  private keyMask = 0; // 16-bit 按键位图
  private activeKey: number | null = null;

  private readonly pad = 10;
  private readonly btnSize = 36;
  private readonly gap = 6;

  constructor(config: MatrixKeypadConfig) {
    this.cfg = {
      ...config,
      id: config.id ?? `keypad-p${config.port}`,
      labels: config.labels ?? DEFAULT_LABELS,
    };
    this.id = this.cfg.id;
  }

  public reset() {
    this.setMask(0);
    this.activeKey = null;
  }

  public getSnapshot(): { keyMask: number; labels: string[] } {
    return { keyMask: this.keyMask, labels: this.cfg.labels };
  }

  public pressKey(idx: number) {
    if (idx < 0 || idx >= 16) return;
    this.activeKey = idx;
    this.setMask(this.keyMask | (1 << idx));
  }

  public releaseKey() {
    this.onPointerUp();
  }

  public update() {
    // 按键状态由用户交互驱动，无需在每帧事件中更新
  }

  private setMask(next: number) {
    if (this.keyMask !== next) {
      this.keyMask = next;
      this.cfg.onKeyMaskChange(this.cfg.port, next);
    }
  }

  /** 将画布逻辑坐标映射到 0..15 按键索引 */
  private hitTest(px: number, py: number): number | null {
    const { x, y } = this.cfg;
    const step = this.btnSize + this.gap;
    const rx = px - (x + this.pad);
    const ry = py - (y + this.pad);
    if (rx < 0 || ry < 0) return null;

    const col = Math.floor(rx / step);
    const row = Math.floor(ry / step);
    if (col > 3 || row > 3) return null;
    if (rx - col * step > this.btnSize || ry - row * step > this.btnSize) return null;
    return row * 4 + col;
  }

  public onPointerDown(px: number, py: number): boolean {
    const idx = this.hitTest(px, py);
    if (idx === null) return false;
    this.activeKey = idx;
    this.setMask(this.keyMask | (1 << idx));
    return true;
  }

  public onPointerUp(): boolean {
    if (this.activeKey !== null) {
      this.setMask(this.keyMask & ~(1 << this.activeKey));
      this.activeKey = null;
      return true;
    }
    return false;
  }

  public render(ctx: CanvasRenderingContext2D) {
    const { x, y, labels } = this.cfg;
    const step = this.btnSize + this.gap;
    const boxSize = this.pad * 2 + 4 * this.btnSize + 3 * this.gap;

    ctx.save();
    ctx.fillStyle = "#181a1f";
    ctx.beginPath();
    ctx.roundRect(x, y, boxSize, boxSize, 10);
    ctx.fill();

    ctx.font = "bold 14px ui-monospace, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        const idx = r * 4 + c;
        const pressed = ((this.keyMask >> idx) & 1) !== 0;
        const bx = x + this.pad + c * step;
        const by = y + this.pad + r * step;

        ctx.fillStyle = pressed ? "#3186ff" : "#2a2e37";
        ctx.beginPath();
        ctx.roundRect(bx, by, this.btnSize, this.btnSize, 6);
        ctx.fill();

        ctx.fillStyle = pressed ? "#ffffff" : "#d1d5db";
        ctx.fillText(labels[idx], bx + this.btnSize / 2, by + this.btnSize / 2 + (pressed ? 1 : 0));
      }
    }
    ctx.restore();
  }
}
