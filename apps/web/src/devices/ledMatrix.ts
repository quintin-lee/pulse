import { ArchId, type CpuSnapshot, type SimEvent } from "../backend/protocol";
import { drawDevicePanel, walkPinTimeline } from "./pinTimeline";
import type { VirtualDevice } from "./types";

export interface LedMatrixConfig {
  id?: string;
  /** 行驱动端口（D0..D7 对应第 0..7 行） */
  rowPort: number;
  /** 列驱动端口（D0..D7 对应第 0..7 列） */
  colPort: number;
  /** 行高电平有效（默认 true：行线接 LED 阳极） */
  rowActiveHigh?: boolean;
  /** 列低电平有效（默认 true：列线接 LED 阴极） */
  colActiveLow?: boolean;
  color?: string;
  x: number;
  y: number;
}

export const LED_MATRIX_SIZE = { w: 176, h: 200 } as const;

/**
 * 8×8 LED 点阵：按行列电平的时间占比积分亮度，动态扫描时呈现视觉暂留效果。
 */
export class LedMatrixDevice implements VirtualDevice {
  public readonly id: string;
  private cfg: Required<LedMatrixConfig>;
  /** 64 个像素亮度（行优先），0..1 */
  private brightness = new Float32Array(64);
  private onCycles = new Float64Array(64);

  constructor(config: LedMatrixConfig) {
    this.cfg = {
      ...config,
      id: config.id ?? "led-matrix",
      rowActiveHigh: config.rowActiveHigh ?? true,
      colActiveLow: config.colActiveLow ?? true,
      color: config.color ?? "#ff3b30",
    };
    this.id = this.cfg.id;
  }

  public reset() {
    this.brightness.fill(0);
  }

  public getSnapshot(): {
    brightness: Float32Array;
    color: string;
    rowPort: number;
    colPort: number;
  } {
    return {
      brightness: this.brightness,
      color: this.cfg.color,
      rowPort: this.cfg.rowPort,
      colPort: this.cfg.colPort,
    };
  }

  private activeMask(pins: ArrayLike<number>, archId: number = ArchId.Mcs51): { rows: number; cols: number } {
    const stride = archId === ArchId.ArmCm ? 2 : 1;
    const r = (pins[this.cfg.rowPort * stride] ?? 0) & 0xff;
    const c = (pins[this.cfg.colPort * stride] ?? 0) & 0xff;
    return {
      rows: this.cfg.rowActiveHigh ? r : ~r & 0xff,
      cols: this.cfg.colActiveLow ? ~c & 0xff : c,
    };
  }

  public update(
    events: readonly SimEvent[],
    prevPins: Uint8Array,
    snapshot: CpuSnapshot,
    frameCycles: number,
  ) {
    if (frameCycles <= 0) {
      const { rows, cols } = this.activeMask(snapshot.gpio?.levels ?? snapshot.pins, snapshot.archId);
      for (let r = 0; r < 8; r++) {
        for (let c = 0; c < 8; c++) {
          this.brightness[r * 8 + c] = (rows >> r) & (cols >> c) & 1;
        }
      }
      return;
    }

    const on = this.onCycles;
    on.fill(0);
    walkPinTimeline(
      events,
      prevPins,
      frameCycles,
      (dt, pins) => {
        const { rows, cols } = this.activeMask(pins, snapshot.archId);
        if (rows === 0 || cols === 0) return;
        for (let r = 0; r < 8; r++) {
          if (((rows >> r) & 1) === 0) continue;
          for (let c = 0; c < 8; c++) {
            if ((cols >> c) & 1) on[r * 8 + c] += dt;
          }
        }
      },
      undefined,
      snapshot.archId,
    );

    // 动态扫描时单像素占空比约 1/8，按 8 倍增益映射，使逐行扫描的满亮度接近静态点亮
    for (let i = 0; i < 64; i++) {
      const duty = Math.min(1, (on[i] / frameCycles) * 8);
      const perceived = Math.pow(duty, 0.6);
      this.brightness[i] = this.brightness[i] * 0.25 + perceived * 0.75;
    }
  }

  public render(ctx: CanvasRenderingContext2D) {
    const { x, y, color, rowPort, colPort } = this.cfg;
    const { w, h } = LED_MATRIX_SIZE;
    ctx.save();
    drawDevicePanel(ctx, x, y, w, h, `8×8 点阵 行P${rowPort} 列P${colPort}`);

    const cell = 18;
    const ox = x + 16;
    const oy = y + 28;
    ctx.fillStyle = "#0b0d11";
    ctx.beginPath();
    ctx.roundRect(ox - 6, oy - 6, cell * 8 + 12, cell * 8 + 12, 6);
    ctx.fill();

    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const b = this.brightness[r * 8 + c];
        const cx = ox + c * cell + cell / 2;
        const cy = oy + r * cell + cell / 2;
        if (b > 0.03) {
          ctx.save();
          ctx.globalAlpha = 0.3 + 0.7 * b;
          ctx.shadowColor = color;
          ctx.shadowBlur = 8 * b;
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(cx, cy, 6.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        } else {
          ctx.fillStyle = "#2a2d35";
          ctx.beginPath();
          ctx.arc(cx, cy, 6.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    ctx.fillStyle = "#64748b";
    ctx.font = "9px ui-monospace, monospace";
    ctx.textAlign = "center";
    ctx.fillText("C0 → C7", ox + cell * 4, oy + cell * 8 + 16);
    ctx.restore();
  }
}
