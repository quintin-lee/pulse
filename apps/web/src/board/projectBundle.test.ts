import { describe, expect, it } from "vitest";
import { BLOCK_PROGRAM_SCHEMA } from "../blocks/types";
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
    expect(res.bundle.blockProgram).toBeUndefined();
    expect(res.bundle.programmingMode).toBeUndefined();
  });

  it("round-trips optional blockProgram and programmingMode fields", () => {
    const preset = BOARD_PRESETS["minimal-led"];
    const raw = serializeProjectBundle({
      name: "Blocks LED",
      mcuId: "stc89c52rc",
      boardConfig: preset,
      sourceFile: "blocks_main.c",
      sourceCode: "void main(void) {}",
      breakpoints: [],
      programmingMode: "blocks",
      blockProgram: {
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "Blocks LED",
        setup: [{ id: "b1", type: "pin_write", pin: "P1.0", level: 0 }],
        loop: [{ id: "b2", type: "delay_ms", ms: 200 }],
      },
    });
    const res = parseProjectBundle(raw);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.bundle.programmingMode).toBe("blocks");
    expect(res.bundle.blockProgram?.setup.length).toBe(1);
    expect(res.bundle.blockProgram?.loop[0]?.type).toBe("delay_ms");
  });

  it("rejects malformed JSON, mismatched schema, or invalid blockProgram", () => {
    expect(parseProjectBundle("{bad").ok).toBe(false);
    expect(parseProjectBundle(JSON.stringify({ schema: "unknown/v9" })).ok).toBe(false);
    expect(parseProjectBundle(JSON.stringify({ schema: PULSE_PROJECT_SCHEMA, mcuId: "" })).ok).toBe(false);
    const preset = BOARD_PRESETS["minimal-led"];
    expect(
      parseProjectBundle(
        JSON.stringify({
          schema: PULSE_PROJECT_SCHEMA,
          mcuId: "stc89c52rc",
          boardConfig: preset,
          blockProgram: { schema: "wrong/v0", setup: [], loop: [] },
        }),
      ).ok,
    ).toBe(false);
  });
});
