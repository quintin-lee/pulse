import type { CpuSnapshot, SimEvent } from "../backend/protocol";

export interface VirtualDevice {
  readonly id: string;
  /** 每帧调用一次：prevPins 为本帧开始前 P0..P3 的引脚快照 */
  update(
    events: readonly SimEvent[],
    prevPins: Uint8Array,
    snapshot: CpuSnapshot,
    frameCycles: number,
  ): void;
  reset(): void;
  render(ctx: CanvasRenderingContext2D): void;
}
