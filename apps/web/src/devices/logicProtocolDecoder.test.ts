import { describe, expect, it } from "vitest";
import { ArchId, EventKind, type CpuSnapshot } from "../backend/protocol";
import { LogicCaptureBuffer } from "./logicCapture";
import {
  decodeI2cFrames,
  decodeSpiFrames,
  decodeUartFrames,
  exportLogicVcd,
} from "./logicProtocolDecoder";

function makeSnap(totalCycles: number, pins: number[]): CpuSnapshot {
  return {
    wireVersion: 2,
    archId: ArchId.Mcs51,
    pc: 0,
    totalCycles: BigInt(totalCycles),
    pins: new Uint8Array(pins),
    latches: new Uint8Array(pins),
    irqActiveMask: 0,
    iram: new Uint8Array(0),
    sfr: new Uint8Array(0),
    status: 0,
  };
}

describe("logicProtocolDecoder", () => {
  it("decodes UART 8N1 byte and exports valid VCD", () => {
    const buf = new LogicCaptureBuffer();
    // 1 MHz machine cycle, 100_000 baud => 10 cycles/bit
    // Send 0x55 ('U' = 01010101 LSB-first) on P1.0 (port=1, bit=0)
    const events: Array<{ cycleOffset: number; value: number }> = [
      { cycleOffset: 10, value: 0 }, // START = 0
      { cycleOffset: 20, value: 1 }, // bit 0 = 1
      { cycleOffset: 30, value: 0 }, // bit 1 = 0
      { cycleOffset: 40, value: 1 }, // bit 2 = 1
      { cycleOffset: 50, value: 0 }, // bit 3 = 0
      { cycleOffset: 60, value: 1 }, // bit 4 = 1
      { cycleOffset: 70, value: 0 }, // bit 5 = 0
      { cycleOffset: 80, value: 1 }, // bit 6 = 1
      { cycleOffset: 90, value: 0 }, // bit 7 = 0
      { cycleOffset: 100, value: 1 }, // STOP = 1
    ];
    buf.pushFrame({
      snapshot: makeSnap(150, [0xff, 0xff, 0xff, 0xff]),
      frameCycles: 150,
      events: events.map((e) => ({
        cycleOffset: e.cycleOffset,
        kind: EventKind.PinChange,
        port: 1,
        value: e.value,
      })),
    });

    const pinId = 8; // P1.0
    const decoded = decodeUartFrames(buf, pinId, 100_000, 1_000_000, 1, 0, 150);
    expect(decoded.length).toBe(1);
    expect(decoded[0].label).toContain("0x55");
    expect(decoded[0].label).toContain("'U'");
    expect(decoded[0].ok).toBe(true);

    const vcd = exportLogicVcd(
      buf,
      [{ id: "P1.0", pinId, byteIdx: 1, bit: 0, color: "#60a5fa" }],
      1_000_000,
      1,
    );
    expect(vcd).toContain("$var wire 1 ! P1.0 $end");
    expect(vcd).toContain("#10");
    expect(vcd).toContain("0!");
  });

  it("decodes I2C START, address+W, ACK, and STOP", () => {
    const buf = new LogicCaptureBuffer();
    // P1.0 = SCL (bit 0), P1.1 = SDA (bit 1)
    const seq: Array<[number, number]> = [];
    const push = (t: number, scl: number, sda: number) => seq.push([t, scl | (sda << 1)]);
    // START: SCL=1, SDA 1->0
    push(10, 1, 0);
    push(15, 0, 0);
    // Byte: (0x3C << 1) | 0 = 0x78 = 0111_1000
    const bits = [0, 1, 1, 1, 1, 0, 0, 0, 0]; // last 0 = ACK
    let t = 20;
    for (const b of bits) {
      push(t, 0, b);
      push(t + 5, 1, b);
      push(t + 10, 0, b);
      t += 15;
    }
    // STOP: SCL=1, SDA 0->1
    push(t, 0, 0);
    push(t + 5, 1, 0);
    push(t + 10, 1, 1);

    buf.pushFrame({
      snapshot: makeSnap(300, [0xff, 0x03, 0xff, 0xff]),
      frameCycles: 300,
      events: seq.map(([cycleOffset, value]) => ({
        cycleOffset,
        kind: EventKind.PinChange,
        port: 1,
        value,
      })),
    });

    const items = decodeI2cFrames(buf, 8, 9, 0, 300);
    expect(items.map((x) => x.label)).toEqual(["START", "0x3CW", "STOP"]);
    expect(items[1].detail).toBe("ACK");
  });

  it("decodes SPI Mode 0 MOSI byte", () => {
    const buf = new LogicCaptureBuffer();
    // P1.0 = SCK, P1.1 = MOSI, P1.2 = CS (active low)
    const seq: Array<[number, number]> = [];
    const push = (t: number, sck: number, mosi: number, cs: number) =>
      seq.push([t, sck | (mosi << 1) | (cs << 2)]);
    // 0xA5 = 1010_0101
    const bits = [1, 0, 1, 0, 0, 1, 0, 1];
    let t = 10;
    for (const b of bits) {
      push(t, 0, b, 0);
      push(t + 5, 1, b, 0);
      push(t + 10, 0, b, 0);
      t += 15;
    }
    buf.pushFrame({
      snapshot: makeSnap(200, [0xff, 0x04, 0xff, 0xff]),
      frameCycles: 200,
      events: seq.map(([cycleOffset, value]) => ({
        cycleOffset,
        kind: EventKind.PinChange,
        port: 1,
        value,
      })),
    });

    const items = decodeSpiFrames(buf, 8, 9, 10, 0, 200);
    expect(items.length).toBe(1);
    expect(items[0].label).toBe("0xA5");
  });
});
