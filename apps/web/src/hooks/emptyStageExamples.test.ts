import { describe, expect, it } from "vitest";
import { EXAMPLE_FIRMWARE } from "../examples/firmware";
import { pickRecommendedExamples } from "./emptyStageExamples";

describe("pickRecommendedExamples", () => {
  it("keeps classic 8051 starter examples for the default board", () => {
    const picked = pickRecommendedExamples(EXAMPLE_FIRMWARE, {
      presetId: "classic-stc89c52",
      arch: "mcs51",
    });
    expect(picked.map((e) => e.id)).toEqual([
      "blink-led",
      "seven-seg-counter",
      "lcd1602-hello",
    ]);
  });

  it("prioritizes STM32 examples when arm-cm is active", () => {
    const picked = pickRecommendedExamples(EXAMPLE_FIRMWARE, {
      presetId: "stm32f103-bluepill",
      arch: "arm-cm",
    });
    expect(picked).toHaveLength(3);
    expect(picked.every((e) => e.category === "STM32 (ARM)")).toBe(true);
  });

  it("prioritizes ESP32 examples when riscv32 is active", () => {
    const picked = pickRecommendedExamples(EXAMPLE_FIRMWARE, {
      presetId: "esp32c3-supermini",
      arch: "riscv32",
    });
    expect(picked.length).toBeGreaterThan(0);
    expect(picked[0]?.category).toBe("ESP32 (RISC-V)");
  });

  it("falls back safely when presetId and arch are null", () => {
    const picked = pickRecommendedExamples(EXAMPLE_FIRMWARE, {
      presetId: null,
      arch: null,
    });
    expect(picked).toHaveLength(3);
    expect(new Set(picked.map((e) => e.id)).size).toBe(3);
  });
});
