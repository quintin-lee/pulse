import { describe, expect, it } from "vitest";
import {
  DEVICE_PALETTE_LIST,
  DEVICE_REGISTRY,
  createDefaultDevice,
  getDeviceSize,
  summarizeDevicePins,
} from "./deviceRegistry";
import { validateBoardConfig, type BoardConfig } from "./schema";

describe("deviceRegistry", () => {
  it("registers all 20 device types with unique identifiers and valid default configs", () => {
    expect(DEVICE_PALETTE_LIST).toHaveLength(20);
    const seen = new Set<string>();
    for (const desc of DEVICE_PALETTE_LIST) {
      expect(seen.has(desc.type)).toBe(false);
      seen.add(desc.type);
      expect(DEVICE_REGISTRY[desc.type]).toBe(desc);

      const dev = createDefaultDevice(desc.type, [], "stc89c52rc");
      const size = getDeviceSize(dev);
      expect(size.w).toBeGreaterThan(0);
      expect(size.h).toBeGreaterThan(0);
      expect(summarizeDevicePins(dev).length).toBeGreaterThan(0);

      const cfg: BoardConfig = {
        version: "1.0",
        id: "test",
        name: "Test",
        mcu: { model: "stc89c52rc", clockHz: 11_059_200, clockMode: "12T" },
        canvas: { width: 800, height: 600 },
        devices: [dev],
      };
      expect(() => validateBoardConfig(cfg)).not.toThrow();
    }
  });
});
