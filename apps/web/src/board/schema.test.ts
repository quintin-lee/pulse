import { describe, expect, it } from "vitest";
import { EXAMPLE_FIRMWARE } from "../examples/firmware";
import { extractBoardPinMap } from "./pinMap";
import { BOARD_PRESETS } from "./presets";
import {
  type BoardConfig,
  busDeviceSpecLine,
  parsePin,
  parsePinRange,
  parsePort,
  validateBoardConfig,
} from "./schema";

describe("board schema & pin parser", () => {
  it("parses MCS-51, STM32, and ESP32 pins accurately", () => {
    expect(parsePin("P1.5")).toEqual({
      arch: "mcs51",
      bank: 1,
      port: 1,
      bit: 5,
      pinId: 13,
      canonical: "P1.5",
    });
    expect(parsePin("PC13")).toEqual({
      arch: "arm-cm",
      bank: 2,
      port: 2,
      bit: 13,
      pinId: 45,
      canonical: "PC13",
    });
    expect(parsePin("GPIO35")).toEqual({
      arch: "esp32",
      bank: 1,
      port: 1,
      bit: 3,
      pinId: 35,
      canonical: "GPIO35",
    });

    expect(() => parsePin("P4.0")).toThrow();
    expect(() => parsePin("PA16")).toThrow();
    expect(() => parsePin("GPIO49")).toThrow();
  });

  it("parses ports and 4-bit pin ranges", () => {
    expect(parsePort("P0")).toBe(0);
    expect(parsePort("P3")).toBe(3);
    expect(parsePort("PA")).toBe(0);
    expect(parsePort("PE")).toBe(4);
    expect(parsePort("PF")).toBe(5);
    expect(parsePort("PI")).toBe(8);
    expect(() => parsePort("PJ")).toThrow();
    expect(parsePin("PI15")).toEqual({
      arch: "arm-cm",
      bank: 8,
      port: 8,
      bit: 15,
      pinId: 143,
      canonical: "PI15",
    });

    expect(parsePinRange("P2.0..3")).toEqual({ port: 2, startBit: 0, portPrefix: "P2" });
    expect(parsePinRange("P2.4..7")).toEqual({ port: 2, startBit: 4, portPrefix: "P2" });
    expect(parsePinRange("PA0..3")).toEqual({ port: 0, startBit: 0, portPrefix: "PA" });
    expect(parsePinRange("PC12..15")).toEqual({ port: 2, startBit: 12, portPrefix: "PC" });
    expect(() => parsePinRange("P2.0..4")).toThrow();
    expect(() => parsePinRange("PA0..4")).toThrow();
  });

  it("validates every built-in board preset without errors", () => {
    const keys = Object.keys(BOARD_PRESETS);
    expect(keys.length).toBe(18);
    for (const key of keys) {
      const result = validateBoardConfig(BOARD_PRESETS[key]);
      expect(Array.isArray(result.warnings)).toBe(true);
    }
  });

  it("maps every example recommendedBoard to a valid preset", () => {
    for (const ex of EXAMPLE_FIRMWARE) {
      const preset = BOARD_PRESETS[ex.recommendedBoard];
      expect(preset, `missing preset ${ex.recommendedBoard} for ${ex.id}`).toBeDefined();
      const result = validateBoardConfig(preset);
      expect(Array.isArray(result.warnings)).toBe(true);
    }
  });

  it("detects shared pin warnings and rejects malformed board configs", () => {
    const cfg: BoardConfig = {
      version: "2.0",
      id: "test-dup",
      name: "Dup Test",
      mcu: { model: "stm32f103c8t6", clockHz: 8_000_000, clockMode: "1T" },
      canvas: { width: 400, height: 300 },
      devices: [
        { id: "oled", type: "oled-ssd1306", x: 10, y: 10, pins: { scl: "PB6", sda: "PB7" } },
        { id: "ee", type: "at24c02", x: 100, y: 10, pins: { scl: "PB6", sda: "PB7" } },
      ],
    };
    const res = validateBoardConfig(cfg);
    expect(res.warnings.some((w) => w.includes("PB6"))).toBe(true);

    expect(() =>
      validateBoardConfig({ ...cfg, canvas: { width: 0, height: 100 } }),
    ).toThrow();
    expect(() =>
      validateBoardConfig({ ...cfg, mcu: { ...cfg.mcu, clockHz: -1 } }),
    ).toThrow();
  });

  it("formats busDeviceSpecLine for 1-Wire, I2C EEPROM, and DS1302", () => {
    expect(
      busDeviceSpecLine({
        id: "t1",
        type: "ds18b20",
        x: 0,
        y: 0,
        pins: { dq: "P3.7" },
      }),
    ).toBe("ds18b20 dq=P3.7");

    expect(
      busDeviceSpecLine({
        id: "ee",
        type: "at24c02",
        x: 0,
        y: 0,
        pins: { scl: "P2.1", sda: "P2.0" },
        props: { addr: 9 },
      }),
    ).toBe("at24c02 scl=P2.1 sda=P2.0 addr=7");

    expect(
      busDeviceSpecLine({
        id: "rtc",
        type: "ds1302",
        x: 0,
        y: 0,
        pins: { rst: "P3.5", sclk: "P3.6", io: "P3.4" },
      }),
    ).toBe("ds1302 rst=P3.5 sclk=P3.6 io=P3.4");
  });

  it("maps STM32 PF port in extractBoardPinMap and reports PF in validateBoardConfig", () => {
    const map = extractBoardPinMap(BOARD_PRESETS["stm32f407zet6-lab"]);
    expect(map.byPin.has("PF0")).toBe(true);
    expect(map.byPin.has("PF7")).toBe(true);
    expect(map.byPin.has("P5.0")).toBe(false);

    const conflictCfg: BoardConfig = {
      version: "2.0",
      id: "f4-port-conflict",
      name: "F4 Conflict",
      mcu: { model: "stm32f407zet6", clockHz: 168_000_000, clockMode: "1T" },
      canvas: { width: 400, height: 300 },
      devices: [
        { id: "leds", type: "led-array", x: 0, y: 0, pins: { port: "PF" } },
        { id: "btns", type: "push-buttons", x: 0, y: 80, pins: { buttons: ["PF0", "PF1"] } },
      ],
    };
    const res = validateBoardConfig(conflictCfg);
    expect(res.warnings.some((w) => w.includes("端口 PF"))).toBe(true);
    expect(res.warnings.some((w) => w.includes("P5"))).toBe(false);
  });
});
