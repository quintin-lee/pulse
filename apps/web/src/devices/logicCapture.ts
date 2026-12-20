import { ArchId, EventKind } from "../backend/protocol";
import type { FramePayload } from "../backend/wasmBackend";
import { MAX_GPIO_BYTES } from "./pinTimeline";

export interface PortEdgeSample {
  cycle: number;
  value: number;
}

const MAX_SAMPLES_PER_PORT = 40_000;

export class LogicCaptureBuffer {
  private ports: Array<PortEdgeSample[]> = Array.from({ length: MAX_GPIO_BYTES }, () => []);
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
    for (let p = 0; p < MAX_GPIO_BYTES; p++) this.ports[p] = [];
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
    const byteIdx = Math.max(0, Math.min(MAX_GPIO_BYTES - 1, port));
    this.triggerPin = { port: byteIdx, bit: bit & 7 };
    this.triggerEdge = edge;
    this.triggerArmed = true;
    this.frozen = false;
    this.triggerCycle = null;
  }

  public armTriggerPin(pinId: number, edge: "rising" | "falling"): void {
    this.armTrigger(pinId >> 3, pinId & 7, edge);
  }

  public pushFrame(payload: FramePayload): void {
    if (this.frozen) return;

    const endCycle = Number(payload.snapshot.totalCycles);
    const frameStart = Math.max(0, endCycle - Math.max(0, payload.frameCycles));
    const snapLevels = payload.snapshot.gpio?.levels ?? payload.snapshot.pins;
    const isWireV2SinglePin =
      payload.snapshot.archId !== undefined && payload.snapshot.archId !== ArchId.Mcs51;

    // 首帧或刚清空后，用当前引脚快照建立初始水平线
    const initCount = Math.min(MAX_GPIO_BYTES, Math.max(4, snapLevels.length));
    for (let p = 0; p < initCount; p++) {
      if (this.ports[p].length === 0) {
        this.ports[p].push({ cycle: frameStart, value: snapLevels[p] ?? 0 });
      }
    }

    for (const ev of payload.events) {
      if (ev.kind !== EventKind.PinChange) continue;
      let byteIdx: number;
      let nextVal: number;
      if (isWireV2SinglePin && ev.pinOrSub !== undefined) {
        const pinId = ev.pinOrSub;
        byteIdx = pinId >> 3;
        if (byteIdx >= MAX_GPIO_BYTES) continue;
        const buf = this.ports[byteIdx];
        const prevVal = buf.length > 0 ? buf[buf.length - 1].value : (snapLevels[byteIdx] ?? 0);
        const mask = 1 << (pinId & 7);
        nextVal = ev.value ? (prevVal | mask) : (prevVal & ~mask);
      } else {
        byteIdx = ev.port;
        if (byteIdx >= MAX_GPIO_BYTES) continue;
        nextVal = ev.value & 0xff;
      }

      const buf = this.ports[byteIdx];
      const prevVal = buf.length > 0 ? buf[buf.length - 1].value : (snapLevels[byteIdx] ?? 0);
      const absCycle = frameStart + ev.cycleOffset;
      buf.push({ cycle: absCycle, value: nextVal });

      if (this.triggerArmed && byteIdx === this.triggerPin.port) {
        const mask = 1 << this.triggerPin.bit;
        const oldBit = (prevVal & mask) !== 0;
        const newBit = (nextVal & mask) !== 0;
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
    for (let p = 0; p < MAX_GPIO_BYTES; p++) {
      const buf = this.ports[p];
      if (buf.length > MAX_SAMPLES_PER_PORT) {
        this.ports[p] = buf.slice(buf.length - MAX_SAMPLES_PER_PORT);
      }
    }
  }

  public getPortSamples(byteIdx: number): readonly PortEdgeSample[] {
    if (byteIdx < 0 || byteIdx >= MAX_GPIO_BYTES) return [];
    return this.ports[byteIdx];
  }

  public getTotalEdges(): number {
    let total = 0;
    for (let p = 0; p < MAX_GPIO_BYTES; p++) total += this.ports[p].length;
    return total;
  }

  /** 二分查找指定字节组与位在 cycle 时刻的电平 */
  public sampleBitAt(byteIdx: number, bit: number, cycle: number): number {
    if (byteIdx < 0 || byteIdx >= MAX_GPIO_BYTES) return 0;
    const buf = this.ports[byteIdx];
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

  /** 二分查找全局 pinId 在 cycle 时刻的电平 */
  public samplePinAt(pinId: number, cycle: number): number {
    return this.sampleBitAt(pinId >> 3, pinId & 7, cycle);
  }
}
