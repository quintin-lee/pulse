import { describe, expect, it } from "vitest";
import type { McuProfileInfo } from "../backend/index";
import type { BoardConfig } from "./../board/schema";
import { parsePinSafe, seedDefaultChannels } from "./logicAnalyzerUtils";
import { fmtAddrHex, readLittleEndian } from "./sourceDebugUtils";

describe("sourceDebugUtils", () => {
  it("reads little-endian unsigned integers clamped to 1..4 bytes", () => {
    const bytes = new Uint8Array([0x78, 0x56, 0x34, 0x12, 0x99]);
    expect(readLittleEndian(bytes, 0, 1)).toBe(0x78);
    expect(readLittleEndian(bytes, 0, 2)).toBe(0x5678);
    expect(readLittleEndian(bytes, 0, 4)).toBe(0x12345678);
    expect(readLittleEndian(bytes, 3, 4)).toBe(0x9912);
    expect(readLittleEndian(bytes, 0, 0)).toBe(0x78);
    expect(readLittleEndian(bytes, 0, 8)).toBe(0x12345678);
  });

  it("formats 16-bit and 32-bit addresses in uppercase hex", () => {
    expect(fmtAddrHex(0x1a)).toBe("001A");
    expect(fmtAddrHex(0x1a, true)).toBe("0000001A");
    expect(fmtAddrHex(0x08001234)).toBe("08001234");
  });
});

describe("logicAnalyzerUtils", () => {
  it("parses valid pins and rejects invalid names safely", () => {
    expect(parsePinSafe("P1.3")).toEqual({ pinId: 11, byteIdx: 1, bit: 3 });
    expect(parsePinSafe("PB2")).toEqual({ pinId: 18, byteIdx: 2, bit: 2 });
    expect(parsePinSafe("GPIO10")).toEqual({ pinId: 10, byteIdx: 1, bit: 2 });
    expect(parsePinSafe("INVALID")).toBeNull();
  });

  it("seeds architecture-matched default channels", () => {
    const mcsBoard: BoardConfig = {
      version: "1.0",
      id: "test-51",
      name: "Test 51",
      mcu: { model: "stc89c52rc", clockHz: 11_059_200, clockMode: "12T" },
      canvas: { width: 400, height: 300 },
      devices: [
        { id: "pb", type: "push-buttons", x: 0, y: 0, pins: { buttons: ["P3.2", "P3.3"] } },
        { id: "arm", type: "push-buttons", x: 0, y: 0, pins: { buttons: ["PA0"] } },
      ],
    };
    const mcsChannels = seedDefaultChannels(mcsBoard, null);
    expect(mcsChannels.length).toBeGreaterThanOrEqual(2);
    expect(mcsChannels[0].id).toBe("P3.2");
    expect(mcsChannels.every((c) => /^P[0-3]\.[0-7]$/.test(c.id))).toBe(true);

    const armProfile = { arch: "arm-cm" } as McuProfileInfo;
    const armChannels = seedDefaultChannels(mcsBoard, armProfile);
    expect(armChannels[0].id).toBe("PA0");
    expect(armChannels.every((c) => /^P[A-I]\d+$/.test(c.id))).toBe(true);

    const rvProfile = { arch: "riscv32" } as McuProfileInfo;
    const rvChannels = seedDefaultChannels(null, rvProfile);
    expect(rvChannels.length).toBeGreaterThan(0);
    expect(rvChannels.every((c) => /^GPIO\d+$/.test(c.id))).toBe(true);
  });
});
