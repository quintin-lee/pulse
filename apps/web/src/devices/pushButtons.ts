import { parsePin } from "../board/schema";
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
      ...config,
      id: config.id ?? "push-buttons",
      labels: config.labels ?? config.pins.map((_, i) => `K${i + 1}`),
      activeLow: config.activeLow ?? true,
    };
    this.id = this.cfg.id;
    this.pressed = new Array(config.pins.length).fill(false);
  }

  public reset() {
    this.pressed.fill(false);
  }

  public getSnapshot(): {
    pressed: readonly boolean[];
    labels: readonly string[];
    pins: readonly string[];
  } {
    return { pressed: this.pressed, labels: this.cfg.labels, pins: this.cfg.pins };
  }

  public setPressed(idx: number, down: boolean): boolean {
    if (idx < 0 || idx >= this.pressed.length || this.pressed[idx] === down) return false;
    this.pressed[idx] = down;
    return true;
  }

  /** 纯输入设备：无需每帧更新（用户交互驱动） */
  public update() {
    // no-op
  }

  /** 返回本组按键涉及的端口号集合（含未按下时也需要回拉恢复电平的端口） */
  public ownedPorts(): number[] {
    const ports = new Set<number>();
    for (const pin of this.cfg.pins) {
      const m = /^P([0-3])\.[0-7]$/.exec(pin);
      if (m) ports.add(Number(m[1]));
    }
    return Array.from(ports);
  }

  /** 返回非 8051 通用引脚电平列表（供 setPinInput 同步 STM32/ESP32 按键） */
  public universalPinLevels(): Array<{ pinId: number; high: boolean }> {
    const out: Array<{ pinId: number; high: boolean }> = [];
    for (let i = 0; i < this.cfg.pins.length; i++) {
      const pin = this.cfg.pins[i];
      if (/^P[0-3]\.[0-7]$/.test(pin)) continue;
      try {
        const parsed = parsePin(pin);
        const high = this.cfg.activeLow ? !this.pressed[i] : this.pressed[i];
        out.push({ pinId: parsed.pinId, high });
      } catch {
        // ignore invalid pin strings
      }
    }
    return out;
  }

  /**
   * 返回本组按键对指定端口 external_in 的贡献（8 位值）。
   * activeLow=true 时按下拉低、松开拉高；activeLow=false 时未按下清 0、按下置 1。
   */
  public portContribution(port: number): number {
    let val = 0xFF;
    for (let i = 0; i < this.cfg.pins.length; i++) {
      const pin = this.cfg.pins[i];
      const m = /^P([0-3])\.([0-7])$/.exec(pin);
      if (!m || Number(m[1]) !== port) continue;
      const bit = Number(m[2]);
      if (this.cfg.activeLow) {
        if (this.pressed[i]) val &= ~(1 << bit);
        else val |= 1 << bit;
      } else {
        if (this.pressed[i]) val |= 1 << bit;
        else val &= ~(1 << bit);
      }
    }
    return val;
  }

  private readonly btnW = 50;
  private readonly gap = 6;

  /** 画布坐标命中检测，返回按键索引或 null */
  private hitTest(px: number, py: number): number | null {
    const { x, y } = this.cfg;
    const n = this.cfg.pins.length;
    const totalW = n * this.btnW + Math.max(0, n - 1) * this.gap;
    if (px < x || px > x + totalW) return null;
    if (py < y || py > y + 40) return null;
    const rel = px - x;
    const step = this.btnW + this.gap;
    for (let i = 0; i < n; i++) {
      if (rel >= i * step && rel <= i * step + this.btnW) {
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
    const btnW = this.btnW;
    const gap = this.gap;

    ctx.save();
    // 底板
    ctx.fillStyle = "#181a1f";
    ctx.beginPath();
    ctx.roundRect(x - 6, y - 6, n * (btnW + gap) + 6, 48, 8);
    ctx.fill();

    for (let i = 0; i < n; i++) {
      const pressed = this.pressed[i];
      const bx = x + i * (btnW + gap);
      const by = y;

      // 按键主体
      ctx.fillStyle = pressed ? "#2563eb" : "#2a2e37";
      ctx.beginPath();
      ctx.roundRect(bx, by, btnW, 34, 6);
      ctx.fill();

      // 按压下沉效果
      if (pressed) {
        ctx.fillStyle = "rgba(255,255,255,0.15)";
        ctx.fillRect(bx + 2, by + 28, btnW - 4, 4);
      }

      // 标签（紧凑字号，兼容 "K1(INT0)"）
      ctx.fillStyle = pressed ? "#ffffff" : "#e2e8f0";
      ctx.font = "bold 9px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(labels[i] ?? `K${i + 1}`, bx + btnW / 2, by + 12);

      // 引脚标注
      ctx.fillStyle = "#94a3b8";
      ctx.font = "9px ui-monospace, monospace";
      ctx.fillText(pins[i], bx + btnW / 2, by + 25);
    }
    ctx.restore();
  }
}
