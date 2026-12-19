import { describe, expect, it, vi } from "vitest";
import { type CpuSnapshot, EventKind } from "../backend/protocol";
import { LogicCaptureBuffer } from "./logicCapture";

function makeSnapshot(totalCycles: bigint, pins: [number, number, number, number]): CpuSnapshot {
  return {
    pc: 0,
    totalCycles,
    pins: new Uint8Array(pins),
    latches: new Uint8Array(pins),
    status: 0,
    irqActiveMask: 0,
    iram: new Uint8Array(0),
    sfr: new Uint8Array(0),
  };
}

describe("LogicCaptureBuffer", () => {
  it("records port edges and resolves bit states via binary search", () => {
    const cap = new LogicCaptureBuffer();
    cap.pushFrame({
      snapshot: makeSnapshot(100n, [0xff, 0xff, 0xff, 0xff]),
      frameCycles: 100,
      events: [
        { cycleOffset: 20, kind: EventKind.PinChange, port: 1, value: 0xfe },
        { cycleOffset: 60, kind: EventKind.PinChange, port: 1, value: 0xff },
      ],
    });

    expect(cap.latestCycle).toBe(100);
    expect(cap.sampleBitAt(1, 0, 0)).toBe(1);
    expect(cap.sampleBitAt(1, 0, 20)).toBe(0);
    expect(cap.sampleBitAt(1, 0, 45)).toBe(0);
    expect(cap.sampleBitAt(1, 0, 60)).toBe(1);
    expect(cap.getTotalEdges()).toBe(6); // 4 baseline samples + 2 P1 edges
  });

  it("freezes on matching rising/falling edge trigger and fires callback", () => {
    const cap = new LogicCaptureBuffer();
    const onHit = vi.fn();
    cap.onTriggerHit = onHit;
    cap.armTrigger(1, 2, "falling");

    cap.pushFrame({
      snapshot: makeSnapshot(50n, [0xff, 0xff, 0xff, 0xff]),
      frameCycles: 50,
      events: [
        { cycleOffset: 10, kind: EventKind.PinChange, port: 1, value: 0xfe }, // bit 0 falls (ignored)
        { cycleOffset: 30, kind: EventKind.PinChange, port: 1, value: 0xfa }, // bit 2 falls (hit!)
        { cycleOffset: 40, kind: EventKind.PinChange, port: 1, value: 0xff }, // skipped after freeze
      ],
    });

    expect(cap.frozen).toBe(true);
    expect(cap.triggerArmed).toBe(false);
    expect(cap.triggerCycle).toBe(30);
    expect(onHit).toHaveBeenCalledTimes(1);
    expect(onHit).toHaveBeenCalledWith(30);

    // Subsequent frames while frozen are ignored until resume()
    cap.pushFrame({
      snapshot: makeSnapshot(100n, [0xff, 0x00, 0xff, 0xff]),
      frameCycles: 50,
      events: [{ cycleOffset: 5, kind: EventKind.PinChange, port: 1, value: 0x00 }],
    });
    expect(cap.latestCycle).toBe(30);

    cap.resume();
    expect(cap.frozen).toBe(false);
    expect(cap.triggerCycle).toBeNull();
  });

  it("resets buffers and trigger state cleanly", () => {
    const cap = new LogicCaptureBuffer();
    cap.armTrigger(0, 1, "rising");
    cap.freeze();
    cap.pushFrame({
      snapshot: makeSnapshot(10n, [0, 0, 0, 0]),
      frameCycles: 10,
      events: [],
    });
    cap.reset();
    expect(cap.frozen).toBe(false);
    expect(cap.triggerArmed).toBe(false);
    expect(cap.latestCycle).toBe(0);
    expect(cap.getTotalEdges()).toBe(0);
  });
});
