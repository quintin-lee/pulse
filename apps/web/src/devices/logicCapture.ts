import { EventKind } from "../backend/protocol";
import type { FramePayload } from "../backend/wasmBackend";

export interface PortEdgeSample {
  cycle: number;
  value: number;
}

const MAX_SAMPLES_PER_PORT = 40_000;

export class LogicCaptureBuffer {
  private ports: Array<PortEdgeSample[]> = [[], [], [], []];
  public latestCycle = 0;
  public frozen = false;
  public triggerArmed = false;
  public triggerPin: { port: number; bit: number } = { port: 1, bit: 0 };
  public triggerEdge: "rising" | "falling" = "falling";
  public triggerCycle: number | null = null;
  public onTriggerHit?: (cycle: number) => void;

  public reset(): void {
    this.clear();
    this.frozen = false;
    this.triggerArmed = false;
    this.triggerCycle = null;
  }

  public clear(): void {
    for (let p = 0; p < 4; p++) this.ports[p] = [];
    this.latestCycle = 0;
    this.triggerCycle = null;
  }

  public freeze(): void {
    this.frozen = true;
    this.triggerArmed = false;
  }

  public resume(): void {
    this.frozen = false;
    this.triggerArmed = false;
    this.triggerCycle = null;
  }

  public armTrigger(port: number, bit: number, edge: "rising" | "falling"): void {
    this.triggerPin = { port: port & 3, bit: bit & 7 };
    this.triggerEdge = edge;
    this.triggerArmed = true;
    this.frozen = false;
    this.triggerCycle = null;
  }

  public pushFrame(payload: FramePayload): void {
    if (this.frozen) return;

    const endCycle = Number(payload.snapshot.totalCycles);
    const frameStart = Math.max(0, endCycle - Math.max(0, payload.frameCycles));

    // 首帧或刚清空后，用当前引脚快照建立初始水平线
    for (let p = 0; p < 4; p++) {
      if (this.ports[p].length === 0) {
        this.ports[p].push({ cycle: frameStart, value: payload.snapshot.pins[p] });
      }
    }

    for (const ev of payload.events) {
      if (ev.kind !== EventKind.PinChange || ev.port > 3) continue;
      const buf = this.ports[ev.port];
      const prevVal = buf.length > 0 ? buf[buf.length - 1].value : payload.snapshot.pins[ev.port];
      const absCycle = frameStart + ev.cycleOffset;
      buf.push({ cycle: absCycle, value: ev.value });

      if (this.triggerArmed && ev.port === this.triggerPin.port) {
        const mask = 1 << this.triggerPin.bit;
        const oldBit = (prevVal & mask) !== 0;
        const newBit = (ev.value & mask) !== 0;
        const hit =
          this.triggerEdge === "rising" ? !oldBit && newBit : oldBit && !newBit;
        if (hit) {
          this.triggerArmed = false;
          this.frozen = true;
          this.triggerCycle = absCycle;
          this.latestCycle = absCycle;
          this.trim();
          this.onTriggerHit?.(absCycle);
          return;
        }
      }
    }

    this.latestCycle = endCycle;
    this.trim();
  }

  private trim(): void {
    for (let p = 0; p < 4; p++) {
      const buf = this.ports[p];
      if (buf.length > MAX_SAMPLES_PER_PORT) {
        this.ports[p] = buf.slice(buf.length - MAX_SAMPLES_PER_PORT);
      }
    }
  }

  public getPortSamples(port: number): readonly PortEdgeSample[] {
    return this.ports[port & 3] ?? [];
  }

  public getTotalEdges(): number {
    return (
      this.ports[0].length +
      this.ports[1].length +
      this.ports[2].length +
      this.ports[3].length
    );
  }

  /** 二分查找指定端口与位在 cycle 时刻的电平 */
  public sampleBitAt(port: number, bit: number, cycle: number): number {
    const buf = this.ports[port & 3];
    if (!buf || buf.length === 0) return 1;
    let lo = 0;
    let hi = buf.length - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (buf[mid].cycle <= cycle) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return (buf[ans].value >> (bit & 7)) & 1;
  }
}
