import { describe, expect, it } from "vitest";
import type { BlockNode } from "../blocks/types";
import {
  buildShortcutCheatSheet,
  clampZoom,
  extractBlockDeviceId,
  extractExprDeviceId,
  filterPaletteCommands,
  sortImportFiles,
  stepZoom,
  type PaletteCommand,
} from "./interactionUtils";

describe("sortImportFiles", () => {
  it("orders project, board json, firmware, cdb, c source, and block json stably", () => {
    const input = [
      { name: "blink.c" },
      { name: "demo.pulseblocks.json" },
      { name: "main.cdb" },
      { name: "main.ihx" },
      { name: "custom.board.json" },
      { name: "app.pulseproj" },
      { name: "second.hex" },
      { name: "readme.txt" },
    ];
    expect(sortImportFiles(input).map((f) => f.name)).toEqual([
      "app.pulseproj",
      "custom.board.json",
      "main.ihx",
      "second.hex",
      "main.cdb",
      "blink.c",
      "demo.pulseblocks.json",
      "readme.txt",
    ]);
  });

  it("preserves relative order for files with equal priority", () => {
    const input = [{ name: "a.hex" }, { name: "b.elf" }, { name: "c.bin" }];
    expect(sortImportFiles(input).map((f) => f.name)).toEqual(["a.hex", "b.elf", "c.bin"]);
  });
});

describe("zoom helpers", () => {
  it("clamps zoom into [0.5, 4] and rounds to 2 decimals", () => {
    expect(clampZoom(0.1)).toBe(0.5);
    expect(clampZoom(3.8)).toBe(3.8);
    expect(clampZoom(9)).toBe(4);
    expect(clampZoom(1.137)).toBe(1.14);
    expect(clampZoom(Number.NaN)).toBe(1);
  });

  it("supports zoom levels beyond 200%", () => {
    expect(clampZoom(3.8)).toBe(3.8);
    expect(stepZoom(2.5, 1)).toBe(3);
  });

  it("steps across ZOOM_STOPS with epsilon tolerance", () => {
    expect(stepZoom(1, 1)).toBe(1.25);
    expect(stepZoom(1.01, 1)).toBe(1.25);
    expect(stepZoom(1, -1)).toBe(0.75);
    expect(stepZoom(0.99, -1)).toBe(0.75);
    expect(stepZoom(0.5, -1)).toBe(0.5);
    expect(stepZoom(4, 1)).toBe(4);
    expect(stepZoom(1.12, 1)).toBe(1.25);
    expect(stepZoom(1.12, -1)).toBe(1);
  });
});

describe("extractBlockDeviceId", () => {
  it("extracts direct deviceId from peripheral blocks", () => {
    const node = {
      id: "b1",
      type: "ws2812_show",
      deviceId: "ws1",
    } as BlockNode;
    expect(extractBlockDeviceId(node)).toBe("ws1");
  });

  it("extracts nested deviceId from condition and value expressions", () => {
    const ifNode: BlockNode = {
      id: "b2",
      type: "if_else",
      cond: {
        kind: "binary",
        op: "&&",
        left: { kind: "tft_touch", deviceId: "tft1", field: "pressed" },
        right: { kind: "number", value: 1 },
      },
      thenBody: [],
      elseBody: [],
    };
    expect(extractBlockDeviceId(ifNode)).toBe("tft1");

    const setNode: BlockNode = {
      id: "b3",
      type: "var_set",
      name: "temp",
      value: { kind: "ds18b20_read_c", deviceId: "ts1" },
    };
    expect(extractBlockDeviceId(setNode)).toBe("ts1");
  });

  it("returns null for non-peripheral blocks", () => {
    const delayNode: BlockNode = { id: "b4", type: "delay_ms", ms: 200 };
    expect(extractBlockDeviceId(delayNode)).toBeNull();
    expect(extractBlockDeviceId(null)).toBeNull();
  });
});

describe("filterPaletteCommands", () => {
  const noop = () => {};
  const cmds: PaletteCommand[] = [
    { id: "run", group: "仿真", label: "运行仿真", shortcut: "F5", run: noop },
    { id: "step", group: "仿真", label: "单步执行", subtitle: "步过", shortcut: "F10", run: noop },
    { id: "tab-uart", group: "视图", label: "切换到串口", keywords: "serial com", run: noop },
    { id: "uart-run", group: "示例", label: "UART 回环演示", keywords: "serial", run: noop },
  ];

  it("returns all commands when query is blank", () => {
    expect(filterPaletteCommands(cmds, "   ")).toHaveLength(4);
  });

  it("matches multi-token queries across metadata and ranks label prefix first", () => {
    expect(filterPaletteCommands(cmds, "serial").map((c) => c.id)).toEqual([
      "tab-uart",
      "uart-run",
    ]);
    expect(filterPaletteCommands(cmds, "运行 仿真").map((c) => c.id)).toEqual(["run"]);
    expect(filterPaletteCommands(cmds, "f10").map((c) => c.id)).toEqual(["step"]);
    expect(filterPaletteCommands(cmds, "nonexistent")).toEqual([]);
  });

  it("preserves disabledReason on filtered palette commands", () => {
    const withDisabled: PaletteCommand[] = [
      ...cmds,
      {
        id: "qemu",
        group: "板卡",
        label: "ESP32 DevKitC",
        disabled: true,
        disabledReason: "仅桌面端 QEMU 可用",
        run: noop,
      },
    ];
    const hits = filterPaletteCommands(withDisabled, "esp32");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.disabledReason).toBe("仅桌面端 QEMU 可用");
  });

  it("builds a grouped shortcut cheat sheet matching the right tab count", () => {
    const sheet = buildShortcutCheatSheet(7);
    expect(sheet.some((item) => item.keys === "Alt+1..7")).toBe(true);
    expect(sheet.some((item) => item.keys === "?")).toBe(true);
    expect(sheet.some((item) => item.keys === "Ctrl/Cmd+K")).toBe(true);
  });

  it("extracts device IDs from random_range and map_range expressions", () => {
    expect(
      extractExprDeviceId({
        kind: "random_range",
        min: { kind: "number", value: 0 },
        max: { kind: "adc_read", deviceId: "pot1" },
      }),
    ).toBe("pot1");
    expect(
      extractExprDeviceId({
        kind: "map_range",
        value: { kind: "ds18b20_read_c", deviceId: "temp1" },
        inMin: 0,
        inMax: 50,
        outMin: 0,
        outMax: 255,
      }),
    ).toBe("temp1");
  });
});
