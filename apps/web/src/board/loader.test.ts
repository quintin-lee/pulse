import { afterEach, describe, expect, it, vi } from "vitest";
import { loadBoardFromConfig, type BoardBackendHooks } from "./loader";
import type { BoardConfig } from "./schema";

function makeFakeCanvas(): HTMLCanvasElement {
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    roundRect: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
    scale: vi.fn(),
    setTransform: vi.fn(),
  };
  return {
    width: 0,
    height: 0,
    style: {},
    getContext: vi.fn(() => ctx),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getBoundingClientRect: vi.fn(() => ({ left: 0, top: 0, width: 400, height: 300 })),
  } as unknown as HTMLCanvasElement;
}

describe("loadBoardFromConfig", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("merges shared port inputs with AND, propagates clockMode, and resets owned pins on dispose", () => {
    vi.stubGlobal("window", {
      devicePixelRatio: 1,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      setInterval: vi.fn(() => 1),
      clearInterval: vi.fn(),
    });

    const portWrites: Array<[number, number]> = [];
    const pinWrites: Array<[number, number, number | undefined]> = [];
    const backend: BoardBackendHooks = {
      clockHz: 11_059_200,
      cyclesPerMachine: 12,
      setPortKeypadMask: vi.fn(),
      setPortIn: (port, value) => portWrites.push([port, value]),
      setPinInput: (pinId, level, mv) => pinWrites.push([pinId, level, mv]),
    };

    const config: BoardConfig = {
      version: "1.0",
      id: "merge-test",
      name: "Merge Test",
      mcu: { model: "stc89c52rc", clockHz: 11_059_200, clockMode: "6T" },
      canvas: { width: 400, height: 300 },
      devices: [
        { id: "pb", type: "push-buttons", x: 0, y: 0, pins: { buttons: ["P3.2", "P3.3"] } },
        {
          id: "sw",
          type: "dip-switch",
          x: 100,
          y: 0,
          pins: { switches: ["P3.4", "P3.5"] },
          props: { initialState: [1, 0] }, // P3.5 pulled low initially
        },
        { id: "pb-universal", type: "push-buttons", x: 0, y: 50, pins: { buttons: ["PA0"] } },
        { id: "bz", type: "buzzer", x: 200, y: 0, pins: { pin: "P1.5" } },
      ],
    };

    const canvas = makeFakeCanvas();
    const loaded = loadBoardFromConfig(canvas, config, backend);

    // P3.5 starts low (bit 5 cleared -> 0xDF) while other P3 bits stay high
    expect(portWrites.some(([p, v]) => p === 3 && v === 0xdf)).toBe(true);
    // clockMode=6T => buzzer receives cpm=6 without throwing
    loaded.setClockConfig(12_000_000, 6);

    portWrites.length = 0;
    pinWrites.length = 0;
    loaded.dispose();

    // dispose() restores owned ports to 0xFF and universal pins to HiZ (2)
    expect(portWrites).toContainEqual([3, 0xff]);
    expect(pinWrites.length).toBeGreaterThan(0);
    expect(pinWrites.every(([, level]) => level === 2)).toBe(true);
  });
});
