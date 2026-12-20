import { parsePin } from "../board/schema";
import type { VirtualDevice } from "./types";

export interface DipSwitchConfig {
  id?: string;
  /** 拨码开关绑定引脚列表，例如 ["P1.0", "P1.1", "P1.2", "P1.3"]（4 位）或 8 个引脚 */
  pins: string[];
  x: number;
  y: number;
  /** 开关初始状态（1=闭合=引脚拉高，0=断开=引脚拉低），默认全 1 */
  initialState?: number[];
}

/**
 * 拨码开关（DIP Switch）：保持型位置输入。
 * 每位独立拨动后锁定，不会自动回弹（区别于 push-buttons）。
 * 用于测试 MCU 引脚读取与条件分支逻辑。
 */
export class DipSwitchDevice implements VirtualDevice {
  public readonly id: string;
  private cfg: Required<DipSwitchConfig>;
  /** 每位当前状态：1=闭合(拉高)，0=断开(拉低) */
  private state: boolean[];

  constructor(config: DipSwitchConfig) {
    this.cfg = {
      ...config,
      id: config.id ?? "dip-switch",
      initialState: config.initialState ?? config.pins.map(() => 1),
    };
    this.id = this.cfg.id;
    this.state = this.cfg.initialState.map((v) => v !== 0);
  }

  public reset() {
    this.state = this.cfg.initialState.map((v) => v !== 0);
  }

  public getSnapshot(): { state: readonly boolean[]; pins: readonly string[] } {
    return { state: this.state, pins: this.cfg.pins };
  }

  public update() {
    // 纯输入设备，无需每帧更新
  }

  /** 返回本组拨码开关涉及的端口号集合 */
  public ownedPorts(): number[] {
    const ports = new Set<number>();
    for (const pin of this.cfg.pins) {
      const m = /^P([0-3])\.[0-7]$/.exec(pin);
      if (m) ports.add(Number(m[1]));
    }
    return Array.from(ports);
  }

  /** 返回非 8051 通用引脚电平列表（供 setPinInput 同步 STM32/ESP32 拨码开关） */
  public universalPinLevels(): Array<{ pinId: number; high: boolean }> {
    const out: Array<{ pinId: number; high: boolean }> = [];
    for (let i = 0; i < this.cfg.pins.length; i++) {
      const pin = this.cfg.pins[i];
      if (/^P[0-3]\.[0-7]$/.test(pin)) continue;
      try {
        const parsed = parsePin(pin);
        out.push({ pinId: parsed.pinId, high: this.state[i] });
      } catch {
        // ignore invalid pin strings
      }
    }
    return out;
  }

  /**
   * 返回本组拨码开关对指定端口 external_in 的贡献（8 位值）。
   * 闭合(ON) → 引脚拉高(bit=1)；断开(OFF) → 引脚拉低(bit=0)。
   */
  public portContribution(port: number): number {
    let val = 0xFF; // 默认全部高
    for (let i = 0; i < this.cfg.pins.length; i++) {
      const m = /^P([0-3])\.([0-7])$/.exec(this.cfg.pins[i]);
      if (!m || Number(m[1]) !== port) continue;
      const bit = Number(m[2]);
      if (this.state[i]) {
        val |= 1 << bit; // 闭合：拉高
      } else {
        val &= ~(1 << bit); // 断开：拉低
      }
    }
    return val;
  }

  /** 切换某位拨码开关 */
  public toggle(index: number) {
    if (index >= 0 && index < this.state.length) {
      this.state[index] = !this.state[index];
    }
  }

  /** 画布坐标命中检测，返回开关索引或 null */
  private hitTest(px: number, py: number): number | null {
    const { x, y } = this.cfg;
    const n = this.cfg.pins.length;
    const swW = 24;
    const gap = 6;
    const totalW = n * swW + (n - 1) * gap;
    if (px < x || px > x + totalW || py < y || py > y + 40) return null;
    const rel = px - x;
    for (let i = 0; i < n; i++) {
      const sx = i * (swW + gap);
      if (rel >= sx && rel <= sx + swW) return i;
    }
    return null;
  }

  public onPointerDown(px: number, py: number): boolean {
    const idx = this.hitTest(px, py);
    if (idx === null) return false;
    this.toggle(idx);
    return true;
  }

  public onPointerUp() {
    // 拨码开关无 pointerup 逻辑
  }

  public render(ctx: CanvasRenderingContext2D) {
    const { x, y, pins } = this.cfg;
    const n = pins.length;
    const swW = 24;
    const gap = 6;

    ctx.save();
    // 底板
    ctx.fillStyle = "#181a1f";
    ctx.beginPath();
    ctx.roundRect(x - 4, y - 4, n * (swW + gap) + 8, 48, 6);
    ctx.fill();

    for (let i = 0; i < n; i++) {
      const on = this.state[i];
      const sx = x + i * (swW + gap);
      const sy = y;

      // 开关槽
      ctx.fillStyle = on ? "#0f2a1a" : "#1a1a1a";
      ctx.beginPath();
      ctx.roundRect(sx, sy, swW, 28, 4);
      ctx.fill();

      // 拨杆：ON 时偏右（绿色），OFF 时偏左（暗色）
      const knobX = on ? sx + 11 : sx + 1;
      ctx.fillStyle = on ? "#34d399" : "#4b5563";
      ctx.beginPath();
      ctx.roundRect(knobX, sy + 4, 12, 20, 3);
      ctx.fill();

      // 状态 + 引脚标注
      ctx.fillStyle = on ? "#34d399" : "#6b7280";
      ctx.font = "8px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillText(on ? "ON" : "OFF", sx + swW / 2, sy + 29);
      ctx.fillStyle = "#64748b";
      ctx.fillText(pins[i], sx + swW / 2, sy + 39);
    }
    ctx.restore();
  }
}
