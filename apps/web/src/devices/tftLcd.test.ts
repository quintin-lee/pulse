import { describe, expect, it } from "vitest";
import { validateBoardConfig, type BoardConfig } from "../board/schema";
import { TFT_PRESETS, TftLcdDevice } from "./tftLcd";

describe("TFT LCD device and schema", () => {
  it("validates tft-lcd multi-arch pin configs", () => {
    const cfg: BoardConfig = {
      version: "2.0",
      id: "stm32-tft",
      name: "STM32 TFT Demo",
      mcu: { model: "stm32f103c8t6", clockHz: 72_000_000, clockMode: "1T" },
      canvas: { width: 640, height: 420 },
      devices: [
        {
          id: "tft1",
          type: "tft-lcd",
          x: 24,
          y: 24,
          pins: { sck: "PA5", mosi: "PA7", dc: "PA3", cs: "PA4", rst: "PA2", bl: "PA1" },
          props: { controller: "st7789", width: 240, height: 240, spiChannel: 1 },
        },
      ],
    };
    const res = validateBoardConfig(cfg);
    expect(res.warnings).toEqual([]);
  });

  it("initializes controller geometry and tracks dirty rects", () => {
    const round = new TftLcdDevice({ id: "dial", x: 0, y: 0, controller: "gc9a01" });
    expect(round.round).toBe(true);
    expect(round.pixelWidth).toBe(TFT_PRESETS.gc9a01.width);
    expect(round.pixelHeight).toBe(TFT_PRESETS.gc9a01.height);
    expect(round.hasRenderedFrame()).toBe(false);

    const rect = { x: 4, y: 5, width: 2, height: 2 };
    expect(round.getFrameVersion()).toBe(0);
    round.applyDirtyRect(rect, new Uint8Array(16).fill(255));
    expect(round.hasRenderedFrame()).toBe(true);
    expect(round.getLastDirtyRect()).toEqual(rect);
    expect(round.getFrameVersion()).toBe(1);

    round.reset();
    expect(round.hasRenderedFrame()).toBe(false);
    expect(round.getLastDirtyRect()).toBeNull();
    expect(round.getFrameVersion()).toBe(2);
  });

  it("reports normalized touch press, drag, and release coordinates", () => {
    const events: Array<[boolean, number, number]> = [];
    const tft = new TftLcdDevice({
      id: "touch-tft",
      x: 10,
      y: 20,
      controller: "st7789",
      onTouch: (pressed, px, py) => events.push([pressed, px, py]),
    });
    // Screen starts at (10+12=22, 20+22=42), displayW=200, displayH=200
    expect(tft.onPointerDown(122, 142)).toBe(true);
    expect(tft.onPointerMove(172, 92)).toBe(true);
    expect(tft.onPointerUp()).toBe(true);

    expect(events.length).toBe(3);
    expect(events[0][0]).toBe(true);
    expect(events[0][1]).toBe(120);
    expect(events[0][2]).toBe(120);
    expect(events[1][0]).toBe(true);
    expect(events[1][1]).toBe(180);
    expect(events[1][2]).toBe(60);
    expect(events[2][0]).toBe(false);
  });
});
