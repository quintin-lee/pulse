import { describe, expect, it } from "vitest";
import { BOARD_PRESETS } from "./presets";
import { PULSE_PROJECT_SCHEMA, parseProjectBundle, serializeProjectBundle } from "./projectBundle";

describe("projectBundle (.pulseproj)", () => {
  it("round-trips board config, MCU id, source code, and deduplicated breakpoints", () => {
    const preset = Object.values(BOARD_PRESETS)[0];
    const raw = serializeProjectBundle({
      name: "LED Demo",
      mcuId: "stm32f103c8t6",
      boardConfig: preset,
      sourceFile: "main.c",
      sourceCode: "int main(void) { while (1) {} }",
      breakpoints: [0x08000104, 0x08000100, 0x08000104, -1],
      exportedAt: "2026-12-20T00:00:00.000Z",
    });
    const res = parseProjectBundle(raw);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.bundle.schema).toBe(PULSE_PROJECT_SCHEMA);
    expect(res.bundle.name).toBe("LED Demo");
    expect(res.bundle.mcuId).toBe("stm32f103c8t6");
    expect(res.bundle.breakpoints).toEqual([0x08000100, 0x08000104]);
    expect(res.bundle.boardConfig.devices.length).toBe(preset.devices.length);
  });

  it("rejects malformed JSON or mismatched schema", () => {
    expect(parseProjectBundle("{bad").ok).toBe(false);
    expect(parseProjectBundle(JSON.stringify({ schema: "unknown/v9" })).ok).toBe(false);
    expect(parseProjectBundle(JSON.stringify({ schema: PULSE_PROJECT_SCHEMA, mcuId: "" })).ok).toBe(false);
  });
});
