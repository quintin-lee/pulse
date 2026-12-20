import { describe, expect, it } from "vitest";
import { autoArrangeDevices, computeConflictIndices, parsePinList } from "./editorUtils";
import type { BoardConfig, DeviceConfig } from "./schema";

describe("board editor utils", () => {
  it("parses multi-architecture pin lists and reports invalid tokens", () => {
    const res = parsePinList("P3.2, PA0，GPIO4, badpin, GPIO99");
    expect(res.valid).toEqual(["P3.2", "PA0", "GPIO4"]);
    expect(res.invalid).toEqual(["badpin", "GPIO99"]);
  });

  it("detects duplicate ids, shared ports, and shared single pins", () => {
    const devices: BoardConfig["devices"] = [
      { id: "led1", type: "led-array", x: 0, y: 0, pins: { port: "P1" } },
      { id: "led2", type: "led-array", x: 0, y: 0, pins: { port: "P1" } },
      { id: "pot1", type: "adc-pot", x: 0, y: 0, pins: { pin: "PA0" } },
      { id: "pot1", type: "adc-pot", x: 0, y: 0, pins: { pin: "PA1" } },
      { id: "buz1", type: "buzzer", x: 0, y: 0, pins: { pin: "P2.0" } },
    ];
    const conflicts = computeConflictIndices(devices);
    expect([...conflicts].sort()).toEqual([0, 1, 2, 3]);
  });

  it("auto-arranges devices into rows and expands canvas height when needed", () => {
    const board: BoardConfig = {
      version: "1.0",
      id: "test",
      name: "test",
      mcu: { model: "stc89c52rc", clockHz: 11_059_200, clockMode: "12T" },
      canvas: { width: 420, height: 180 },
      devices: [
        { id: "d1", type: "led-array", x: 100, y: 100, pins: { port: "P1" } },
        { id: "d2", type: "led-array", x: 120, y: 120, pins: { port: "P2" } },
        { id: "d3", type: "led-array", x: 140, y: 140, pins: { port: "P3" } },
      ],
    };
    const next = autoArrangeDevices(board, () => ({ w: 180, h: 80 }));
    expect(next.devices[0]).toMatchObject({ x: 16, y: 16 });
    expect(next.devices[1]).toMatchObject({ x: 212, y: 16 });
    expect(next.devices[2]).toMatchObject({ x: 16, y: 112 });
    expect(next.canvas.height).toBeGreaterThanOrEqual(208);
  });

  it("detects pin conflicts involving tft-lcd control pins", () => {
    const devices: DeviceConfig[] = [
      {
        id: "tft1",
        type: "tft-lcd",
        x: 0,
        y: 0,
        pins: { sck: "PA5", mosi: "PA7", dc: "PA3", cs: "PA4", rst: "PA2" },
      },
      {
        id: "btn1",
        type: "push-buttons",
        x: 200,
        y: 0,
        pins: { buttons: ["PA3"] },
      },
    ];
    expect([...computeConflictIndices(devices)].sort()).toEqual([0, 1]);
  });
});
