import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEVICE_PALETTE_LIST,
  getAllPaletteDescriptors,
  getDeviceDescriptor,
} from "./deviceRegistry";
import { loadBoardFromConfig, type BoardBackendHooks } from "./loader";
import { extractBoardPinMap } from "./pinMap";
import {
  clearAllPeripheralPlugins,
  loadPeripheralPluginFromJsSource,
  loadPeripheralPluginFromJson,
  SAMPLE_PLUGIN_TEMPLATES,
  unregisterPeripheralPlugin,
} from "./pluginSystem";
import { validateBoardConfig, type BoardConfig } from "./schema";

function makeFakeCanvas(): HTMLCanvasElement {
  const listeners = new Map<string, Array<(e: unknown) => void>>();
  const ctx = {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    roundRect: vi.fn(),
    rect: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillRect: vi.fn(),
    fillText: vi.fn(),
    setLineDash: vi.fn(),
    measureText: vi.fn(() => ({ width: 40 })),
  };
  return {
    width: 400,
    height: 300,
    style: {},
    getContext: vi.fn(() => ctx),
    getBoundingClientRect: vi.fn(() => ({ left: 0, top: 0, width: 400, height: 300 })),
    addEventListener: vi.fn((type: string, fn: (e: unknown) => void) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    }),
    removeEventListener: vi.fn(),
    __dispatch(type: string, event: unknown) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
  } as unknown as HTMLCanvasElement;
}

describe("peripheral plugin system", () => {
  afterEach(() => {
    clearAllPeripheralPlugins();
    vi.unstubAllGlobals();
  });

  it("loads declarative JSON plugins without mutating built-in DEVICE_PALETTE_LIST", () => {
    const relay = loadPeripheralPluginFromJson(
      JSON.stringify(SAMPLE_PLUGIN_TEMPLATES[0].manifest),
    );
    expect(relay.type).toBe("plugin:relay-module");
    expect(DEVICE_PALETTE_LIST).toHaveLength(23);
    expect(getAllPaletteDescriptors().length).toBe(24);
    expect(getDeviceDescriptor("plugin:relay-module").label).toBe("继电器模块");

    expect(unregisterPeripheralPlugin("plugin:relay-module")).toBe(true);
    expect(getAllPaletteDescriptors().length).toBe(23);
    // Unloaded plugin falls back cleanly
    expect(getDeviceDescriptor("plugin:relay-module").shortTag).toBe("PLG");
  });

  it("rejects invalid manifests cleanly", () => {
    expect(() => loadPeripheralPluginFromJson("{bad")).toThrow(/解析失败/);
    expect(() => loadPeripheralPluginFromJson(JSON.stringify({ apiVersion: 2 }))).toThrow(
      /apiVersion/,
    );
    expect(() =>
      loadPeripheralPluginFromJson(
        JSON.stringify({
          apiVersion: 1,
          id: "x",
          name: "X",
          shortTag: "X",
          category: "display",
          color: "#fff",
          size: { w: 10, h: 10 },
          pins: [],
          createDevice: true,
        }),
      ),
    ).toThrow(/createDevice/);
  });

  it("loads ESM JS plugins dynamically and integrates with board pipeline", async () => {
    const src = `
      export default {
        apiVersion: 1,
        id: "demo-js-toggle",
        name: "JS 开关",
        shortTag: "JSW",
        category: "input",
        color: "#22d3ee",
        size: { w: 120, h: 50 },
        pins: [{ key: "sw", label: "SW", kind: "pin", default51: "P3.2", defaultArm: "PA0", defaultEsp: "GPIO0" }],
        createDevice(cfg, host) {
          let on = false;
          const pin = host.parsePin(cfg.pins.sw);
          return {
            id: cfg.id,
            ownedPorts: () => [pin.port],
            portContribution: (p) => (p === pin.port && on ? 0xff & ~(1 << pin.bit) : 0xff),
            universalPinLevels: () => [],
            onPointerDown(px, py) {
              if (px >= cfg.x && px <= cfg.x + 120 && py >= cfg.y && py <= cfg.y + 50) {
                on = !on;
                host.requestSync();
                return true;
              }
              return false;
            },
            update() {},
            reset() { on = false; },
            render(ctx) { ctx.fillRect(cfg.x, cfg.y, 120, 50); },
          };
        },
      };
    `;
    const entry = await loadPeripheralPluginFromJsSource(src, "demo-js-toggle.mjs");
    expect(entry.type).toBe("plugin:demo-js-toggle");
    expect(entry.source).toBe("js");

    const board: BoardConfig = {
      version: "2.0",
      id: "plugin-test",
      name: "Plugin Test",
      mcu: { model: "stc89c52rc", clockHz: 11_059_200, clockMode: "12T" },
      canvas: { width: 400, height: 300 },
      devices: [
        { id: "jsw1", type: "plugin:demo-js-toggle", x: 10, y: 20, pins: { sw: "P3.2" } },
      ],
    };

    const { warnings } = validateBoardConfig(board);
    expect(warnings.some((w) => w.includes("未知外设"))).toBe(false);
    const pinMap = extractBoardPinMap(board);
    expect(pinMap.byPin.has("P3.2")).toBe(true);

    vi.stubGlobal("window", {
      devicePixelRatio: 1,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      setInterval: vi.fn(() => 1),
      clearInterval: vi.fn(),
    });
    const portWrites: Array<[number, number]> = [];
    const backend: BoardBackendHooks = {
      clockHz: 11_059_200,
      setPortKeypadMask: vi.fn(),
      setPortIn: (port, value) => portWrites.push([port, value]),
    };
    const canvas = makeFakeCanvas() as HTMLCanvasElement & {
      __dispatch: (type: string, e: unknown) => void;
    };
    const loaded = loadBoardFromConfig(canvas, board, backend);
    expect(loaded.devices).toHaveLength(1);
    canvas.__dispatch("pointerdown", { clientX: 40, clientY: 35 });
    expect(portWrites.some(([p, v]) => p === 3 && v === 0xfb)).toBe(true);
    loaded.dispose();
  });

  it("bridges corePlugin manifest to backend on board load and warns on unloaded plugin", () => {
    const bme = loadPeripheralPluginFromJson(
      JSON.stringify(SAMPLE_PLUGIN_TEMPLATES[1].manifest),
    );
    expect(bme.corePlugin?.kind).toBe("i2c");

    vi.stubGlobal("window", {
      devicePixelRatio: 1,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      setInterval: vi.fn(() => 1),
      clearInterval: vi.fn(),
    });
    const loadDeclarativePlugin = vi.fn<(manifest: string) => Promise<string>>(async () => "{}");
    const clearPlugins = vi.fn();
    const backend: BoardBackendHooks = {
      clockHz: 72_000_000,
      setPortKeypadMask: vi.fn(),
      setPortIn: vi.fn(),
      getBusDeviceState: vi.fn(async () => "plugins=[bme280@0x76:ptr=0x00]"),
      loadDeclarativePlugin,
      clearPlugins,
    };
    const board: BoardConfig = {
      version: "2.0",
      id: "core-plugin-test",
      name: "Core Plugin Test",
      mcu: { model: "stm32f103c8t6", clockHz: 72_000_000, clockMode: "1T" },
      canvas: { width: 400, height: 300 },
      devices: [
        { id: "bme1", type: "plugin:bme280-i2c", x: 10, y: 10, pins: { scl: "PB6", sda: "PB7" } },
        { id: "missing1", type: "plugin:missing-dev", x: 20, y: 120, pins: {} },
      ],
    };
    const loaded = loadBoardFromConfig(makeFakeCanvas(), board, backend);
    expect(loadDeclarativePlugin).toHaveBeenCalledTimes(1);
    expect(loadDeclarativePlugin.mock.calls[0][0]).toContain("\"bme280\"");
    expect(loaded.warnings.some((w) => w.includes("plugin:missing-dev"))).toBe(true);
    loaded.dispose();
    expect(clearPlugins).toHaveBeenCalledTimes(1);
  });
});
