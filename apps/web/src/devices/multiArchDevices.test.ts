import { describe, expect, it } from "vitest";
import { ArchId, EventKind, type CpuSnapshot, type SimEvent } from "../backend/protocol";
import { Lcd1602Device } from "./lcd1602";
import { LedArrayDevice } from "./ledArray";
import { LedMatrixDevice } from "./ledMatrix";
import { SevenSeg4Device } from "./sevenSeg4";

function makeSnapshot(archId: ArchId, levels: Uint8Array): CpuSnapshot {
  return {
    pc: 0,
    totalCycles: 0n,
    pins: levels.subarray(0, 4),
    latches: new Uint8Array(4),
    status: 0,
    irqActiveMask: 0,
    iram: new Uint8Array(0),
    sfr: new Uint8Array(0),
    wireVersion: 2,
    archId,
    gpio: {
      pinCount: levels.length * 8,
      levels,
      dirs: new Uint8Array(levels.length),
    },
  };
}

describe("Wire v2 multi-arch 2D virtual devices", () => {
  it("LedMatrixDevice maps ARM-CM bank stride 2 and RISC-V stride 1", () => {
    // ARM-CM: PA (bank 0) at byte 0, PB (bank 1) at byte 2
    const armLevels = new Uint8Array(18);
    armLevels[0] = 0b0000_0001; // PA0 high -> row 0 active
    armLevels[2] = ~0b0000_0010 & 0xff; // PB1 low -> col 1 active (active-low)
    const armMatrix = new LedMatrixDevice({ rowPort: 0, colPort: 1, x: 0, y: 0 });
    armMatrix.update([], armLevels, makeSnapshot(ArchId.ArmCm, armLevels), 0);
    expect(armMatrix.getSnapshot().brightness[0 * 8 + 1]).toBe(1);
    expect(armMatrix.getSnapshot().brightness[0 * 8 + 0]).toBe(0);

    // RISC-V: stride 1
    const rvLevels = new Uint8Array(4);
    rvLevels[0] = 0b0000_0100; // row 2 active
    rvLevels[1] = ~0b0000_0001 & 0xff; // col 0 active
    const rvMatrix = new LedMatrixDevice({ rowPort: 0, colPort: 1, x: 0, y: 0 });
    rvMatrix.update([], rvLevels, makeSnapshot(ArchId.Riscv32, rvLevels), 0);
    expect(rvMatrix.getSnapshot().brightness[2 * 8 + 0]).toBe(1);
    expect(rvMatrix.getSnapshot().brightness[0]).toBe(0);
  });

  it("SevenSeg4Device reads ARM-CM 16-bit port stride for segments and digits", () => {
    const levels = new Uint8Array(18);
    levels[0] = 0b0000_0110; // PA: segments b & c on (digit "1")
    levels[2] = ~0b0000_0001 & 0xff; // PB0 low -> digit 0 active
    const seg = new SevenSeg4Device({
      segPort: 0,
      digPort: 1,
      digBitShift: 0,
      segActiveHigh: true,
      digActiveLow: true,
      x: 0,
      y: 0,
    });
    seg.update([], levels, makeSnapshot(ArchId.ArmCm, levels), 0);
    const bright = seg.getSnapshot().segBright;
    expect(bright[0][1]).toBe(1);
    expect(bright[0][2]).toBe(1);
    expect(bright[0][0]).toBe(0);
    expect(bright[1][1]).toBe(0);
  });

  it("Lcd1602Device decodes ARM-CM Wire v2 single-pin events and writes 'A' to DDRAM", () => {
    const lcd = new Lcd1602Device({
      dataPort: 0,
      rsPort: 1,
      rsBit: 0, // PB0 = pin 16
      rwPort: 1,
      rwBit: 1, // PB1 = pin 17
      ePort: 1,
      eBit: 2, // PB2 = pin 18
      x: 0,
      y: 0,
    });

    const prevPins = new Uint8Array(18);
    // Data bus PA0..PA7 = 0x41 ('A'), RS=1 (data), RW=0 (write), E: 0 -> 1 -> 0
    const events: SimEvent[] = [
      { cycleOffset: 1, kind: EventKind.PinChange, port: 0, pinOrSub: 0, value: 1 }, // PA0 = 1
      { cycleOffset: 2, kind: EventKind.PinChange, port: 0, pinOrSub: 6, value: 1 }, // PA6 = 1 -> 0x41
      { cycleOffset: 3, kind: EventKind.PinChange, port: 1, pinOrSub: 16, value: 1 }, // RS = 1
      { cycleOffset: 4, kind: EventKind.PinChange, port: 1, pinOrSub: 18, value: 1 }, // E = 1
      { cycleOffset: 5, kind: EventKind.PinChange, port: 1, pinOrSub: 18, value: 0 }, // E falling edge latches 'A'
    ];

    lcd.update(events, prevPins, makeSnapshot(ArchId.ArmCm, prevPins));
    expect(lcd.getLines()[0].startsWith("A")).toBe(true);
  });

  it("LedArrayDevice uses pinTimeline for ARM-CM bank stride 2, bitOffset, and RISC-V stride 1", () => {
    // ARM-CM: PA8..PA15 (port 0, bitOffset 8) active-high over 100 cycles
    const armPrev = new Uint8Array(18);
    const armEvents: SimEvent[] = [
      { cycleOffset: 0, kind: EventKind.PinChange, port: 0, pinOrSub: 8, value: 1 }, // PA8 = 1 for full 100 cycles
      { cycleOffset: 50, kind: EventKind.PinChange, port: 0, pinOrSub: 10, value: 1 }, // PA10 = 1 for 50 cycles
    ];
    const armLed = new LedArrayDevice({
      port: 0,
      bitOffset: 8,
      portLabel: "PA",
      activeLow: false,
      x: 0,
      y: 0,
    });
    armLed.update(armEvents, armPrev, makeSnapshot(ArchId.ArmCm, armPrev), 100);
    expect(armLed.getSnapshot().brightness[0]).toBeCloseTo(0.8, 3); // PA8: duty=1 -> 0.8 * 1^0.55
    expect(armLed.getSnapshot().brightness[2]).toBeGreaterThan(0.5); // PA10: duty=0.5 -> ~0.546
    expect(armLed.getSnapshot().brightness[1]).toBe(0);

    // RISC-V/ESP32: stride 1, port 1 = GPIO8..GPIO15
    const rvLevels = new Uint8Array(4);
    rvLevels[1] = 0b0000_0100; // GPIO10 high
    const rvLed = new LedArrayDevice({ port: 1, activeLow: false, x: 0, y: 0 });
    rvLed.update([], rvLevels, makeSnapshot(ArchId.Riscv32, rvLevels), 0);
    expect(rvLed.getSnapshot().brightness[2]).toBe(1);
    expect(rvLed.getSnapshot().brightness[0]).toBe(0);
  });
});
