import type { VirtualDevice } from "./types";

export interface PushButtonsConfig {
  id?: string;
  /** 按键绑定引脚列表，例如 ["P3.2", "P3.3", "P3.4", "P3.5"] */
  pins: string[];
  x: number;
  y: number;
  /** 按键标签（默认 K1..Kn） */
  labels?: string[];
  /** 低电平有效（默认 true，符合 51 按键接 GND 的惯例） */
  activeLow?: boolean;
}

export class PushButtonsDevice implements VirtualDevice {
  public readonly id: string;
  private cfg: Required<PushButtonsConfig>;
  /** 每个按键的按下状态（0..N-1） */
  private pressed: boolean[];

  constructor(config: PushButtonsConfig) {
    this.cfg = {
      id: config.id ?? "push-buttons",
      labels: config.labels ?? config.pins.map((_, i) => `K${i + 1}`),
      activeLow: config.activeLow ?? true,
      ...config,
    } as Required<PushButtonsConfig>;
    this.id = this.cfg.id;
    this.pressed = new Array(config.pins.length).fill(false);
  }

  public reset() {
    this.pressed.fill(false);
  }

  /** 纯输入设备：无需每帧更新（用户交互驱动） */
  public update() {
    // no-op
  }

  /**
   * 返回本组按键对指定端口 external_in 的贡献（8 位值）。
   * 被按下的按键将对应引脚拉低（activeLow=true 时），其余引脚保持 1（拉高）。
   */
  public portContribution(port: number): number {
    let val = 0xFF; // 默认全部高
    for (let i = 0; i < this.cfg.pins.length; i++) {
      const pin = this.cfg.pins[i];
      const m = /^P([0-3])\.([0-7])$/.exec(pin);
      if (!m || Number(m[1]) !== port) continue;
      const bit = Number(m[2]);
      if (this.pressed[i] && this.cfg.activeLow) {
        val &= ~(1 << bit); // 拉低
      } else {
        val |= 1 << bit; // 拉高
      }
    }
    return val;
  }

  /** 画布坐标命中检测，返回按键索引或 null */
  private hitTest(px: number, py: number): number | null {
    const { x, y } = this.cfg;
    const n = this.cfg.pins.length;
    const btnW = 44;
    const gap = 8;
    const totalW = n * btnW + (n - 1) * gap;
    if (px < x || px > x + totalW) return null;
    if (py < y || py > y + 40) return null;
    const rel = px - x;
    for (let i = 0; i < n; i++) {
      const bx = x + i * (btnW + gap);
      if (rel >= i * (btnW + gap) && rel <= i * (btnW + gap) + btnW) {
        return i;
      }
    }
    return null;
  }

  public onPointerDown(px: number, py: number): boolean {
    const idx = this.hitTest(px, py);
    if (idx === null) return false;
    this.pressed[idx] = true;
    return true;
  }

  public onPointerUp(): boolean {
    let changed = false;
    for (let i = 0; i < this.pressed.length; i++) {
      if (this.pressed[i]) {
        this.pressed[i] = false;
        changed = true;
      }
    }
    return changed;
  }

  public render(ctx: CanvasRenderingContext2D) {
    const { x, y, pins, labels } = this.cfg;
    const n = pins.length;
    const btnW = 44;
    const gap = 8;

    ctx.save();
    // 底板
    ctx.fillStyle = "#181a1f";
    ctx.beginPath();
    ctx.roundRect(x - 6, y - 6, n * (btnW + gap) + 2, 52, 8);
    ctx.fill();

    for (let i = 0; i < n; i++) {
      const pressed = this.pressed[i];
      const bx = x + i * (btnW + gap);
      const by = y;

      // 按键主体
      ctx.fillStyle = pressed ? "#2563eb" : "#2a2e37";
      ctx.beginPath();
      ctx.roundRect(bx, by, btnW, 32, 6);
      ctx.fill();

      // 按压下沉效果
      if (pressed) {
        ctx.fillStyle = "rgba(255,255,255,0.15)";
        ctx.fillRect(bx + 2, by + 26, btnW - 4, 4);
      }

      // 标签
      ctx.fillStyle = pressed ? "#ffffff" : "#d1d5db";
      ctx.font = "bold 13px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(labels[i] ?? `K${i + 1}`, bx + btnW / 2, by + 14);

      // 引脚标注
      ctx.fillStyle = "#64748b";
      ctx.font = "9px ui-monospace, monospace";
      ctx.fillText(pins[i], bx + btnW / 2, by + 25);
    }
    ctx.restore();
  }
}
