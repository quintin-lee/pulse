import { describe, expect, it } from "vitest";
import { diffWatchVars, resolveTraceDeviceId } from "./traceUtils";
import { BLOCK_PROGRAM_SCHEMA, type BlockProgram } from "./types";

describe("traceUtils", () => {
  const sampleProg: BlockProgram = {
    schema: BLOCK_PROGRAM_SCHEMA,
    name: "TraceTest",
    setup: [{ id: "d1", type: "delay_ms", ms: 100 }],
    loop: [
      {
        id: "if1",
        type: "if_else",
        cond: { kind: "button_pressed", deviceId: "buttons", index: 0 },
        thenBody: [
          {
            id: "led1",
            type: "led_array_pattern",
            deviceId: "led",
            mask: 0xff,
          },
        ],
        elseBody: [
          {
            id: "bz1",
            type: "buzzer_note",
            deviceId: "buzzer",
            note: "C5",
            beatMs: 250,
          },
        ],
      },
    ],
  };

  it("resolves target hardware device ID for active blocks including nested containers", () => {
    expect(resolveTraceDeviceId(sampleProg, null)).toBeNull();
    expect(resolveTraceDeviceId(sampleProg, "missing")).toBeNull();
    expect(resolveTraceDeviceId(sampleProg, "d1")).toBeNull();
    expect(resolveTraceDeviceId(sampleProg, "if1")).toBe("buttons");
    expect(resolveTraceDeviceId(sampleProg, "led1")).toBe("led");
    expect(resolveTraceDeviceId(sampleProg, "bz1")).toBe("buzzer");
  });

  it("detects changed watch variables between consecutive trace steps", () => {
    const emptyPrev = new Map<string, number>();
    expect(diffWatchVars(emptyPrev, [{ name: "score", val: 10 }]).size).toBe(0);

    const prev = new Map<string, number>([
      ["score", 10],
      ["lives", 3],
    ]);
    const changed = diffWatchVars(prev, [
      { name: "score", val: 11 },
      { name: "lives", val: 3 },
      { name: "combo", val: 1 },
    ]);
    expect(Array.from(changed)).toEqual(["score"]);
  });
});
