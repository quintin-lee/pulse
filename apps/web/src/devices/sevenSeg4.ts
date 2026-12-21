import { ArchId, type CpuSnapshot, type SimEvent } from "../backend/protocol";
import { walkPinTimeline } from "./pinTimeline";
import type { VirtualDevice } from "./types";

export interface SevenSeg4Config {
  id?: string;
  segPort: number;          // 段选口（默认 P0: bit0..7 = a,b,c,d,e,f,g,dp）
  digPort: number;          // 位选口（默认 P2）
  digBitShift?: number;     // 位选起始位（默认 0，即 P2.0..P2.3）
  segActiveHigh?: boolean;  // 共阴为 true，共阳为 false
  digActiveLow?: boolean;   // 共阴位选低有效为 true
  x: number;
  y: number;
}

export class SevenSeg4Device implements VirtualDevice {
  public readonly id: string;
  private cfg: Required<SevenSeg4Config>;
  // 4 位 × 8 段 (a,b,c,d,e,f,g,dp)
  private segBright = Array.from({ length: 4 }, () => new Float32Array(8));

  constructor(config: SevenSeg4Config) {
    this.cfg = {
      ...config,
      id: config.id ?? "seven-seg-4",
      digBitShift: config.digBitShift ?? 0,
      segActiveHigh: config.segActiveHigh ?? true,
      digActiveLow: config.digActiveLow ?? true,
    };
    this.id = this.cfg.id;
  }

  public reset() {
    for (const row of this.segBright) row.fill(0);
  }

  public getSnapshot(): { segBright: Float32Array[] } {
    return { segBright: this.segBright };
  }

  private readPort16(src: ArrayLike<number>, port: number, archId?: number): number {
    if (archId === ArchId.ArmCm) {
      return (src[port * 2] ?? 0) | ((src[port * 2 + 1] ?? 0) << 8);
    }
    return src[port] ?? 0;
  }

  public update(
    events: readonly SimEvent[],
    prevPins: Uint8Array,
    snapshot: CpuSnapshot,
    frameCycles: number,
  ) {
    const { segPort, digPort, digBitShift, segActiveHigh, digActiveLow } = this.cfg;
    const archId = snapshot.archId;
    if (frameCycles <= 0) {
      const src = snapshot.gpio?.levels ?? snapshot.pins;
      const curSeg = this.readPort16(src, segPort, archId);
      const curDig = this.readPort16(src, digPort, archId);
      for (let d = 0; d < 4; d++) {
        const digBit = (curDig >> (digBitShift + d)) & 1;
        const digOn = digActiveLow ? digBit === 0 : digBit === 1;
        for (let s = 0; s < 8; s++) {
          const segBit = (curSeg >> s) & 1;
          this.segBright[d][s] = digOn && (segBit === 1) === segActiveHigh ? 1 : 0;
        }
      }
      return;
    }

    const onCycles = Array.from({ length: 4 }, () => new Float64Array(8));
    walkPinTimeline(
      events,
      prevPins,
      frameCycles,
      (dt, pins) => {
        if (dt <= 0) return;
        const curSeg = this.readPort16(pins, segPort, archId);
        const curDig = this.readPort16(pins, digPort, archId);
        for (let d = 0; d < 4; d++) {
          const digBit = (curDig >> (digBitShift + d)) & 1;
          const digOn = digActiveLow ? digBit === 0 : digBit === 1;
          if (!digOn) continue;
          for (let s = 0; s < 8; s++) {
            const segBit = (curSeg >> s) & 1;
            if ((segBit === 1) === segActiveHigh) {
              onCycles[d][s] += dt;
            }
          }
        }
      },
      undefined,
      archId,
    );

    // 4 位动态扫描理论占空比为 25%，乘以 3.5 做亮度补偿并叠加余晖
    for (let d = 0; d < 4; d++) {
      for (let s = 0; s < 8; s++) {
        const norm = Math.min(1, (onCycles[d][s] / frameCycles) * 3.5);
        this.segBright[d][s] = this.segBright[d][s] * 0.25 + Math.pow(norm, 0.6) * 0.75;
      }
    }
  }

  public render(ctx: CanvasRenderingContext2D) {
    const { x, y } = this.cfg;
    ctx.save();
    ctx.fillStyle = "#121417";
    ctx.beginPath();
    ctx.roundRect(x, y, 224, 82, 10);
    ctx.fill();

    for (let d = 0; d < 4; d++) {
      this.drawDigit(ctx, x + 16 + d * 50, y + 14, this.segBright[d]);
    }
    ctx.restore();
  }

  private drawDigit(ctx: CanvasRenderingContext2D, ox: number, oy: number, br: Float32Array) {
    // a, b, c, d, e, f, g 七段矩形坐标 [x, y, w, h]
    const rects: [number, number, number, number][] = [
      [5, 0, 22, 5],   // a
      [27, 5, 5, 20],  // b
      [27, 29, 5, 20], // c
      [5, 49, 22, 5],  // d
      [0, 29, 5, 20],  // e
      [0, 5, 5, 20],   // f
      [5, 24, 22, 5],  // g
    ];

    for (let s = 0; s < 7; s++) {
      const [rx, ry, rw, rh] = rects[s];
      const b = br[s];
      ctx.fillStyle = b > 0.04 ? `rgba(255, 68, 56, ${0.25 + 0.75 * b})` : "#262930";
      ctx.beginPath();
      ctx.roundRect(ox + rx, oy + ry, rw, rh, 2);
      ctx.fill();
    }

    // 小数点 dp (bit 7)
    const dp = br[7];
    ctx.fillStyle = dp > 0.04 ? `rgba(255, 68, 56, ${0.25 + 0.75 * dp})` : "#262930";
    ctx.beginPath();
    ctx.arc(ox + 38, oy + 51, 3, 0, Math.PI * 2);
    ctx.fill();
  }
}
