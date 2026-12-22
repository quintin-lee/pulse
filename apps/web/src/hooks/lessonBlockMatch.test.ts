import { describe, expect, it } from "vitest";
import { BLOCK_PROGRAM_SCHEMA, type BlockProgram } from "../blocks/types";
import { matchCheckLabelToBlockIds } from "./lessonBlockMatch";

const SAMPLE_PROGRAM: BlockProgram = {
  schema: BLOCK_PROGRAM_SCHEMA,
  name: "test",
  setup: [{ id: "s_var", type: "var_set", name: "cnt", value: { kind: "number", value: 0 } }],
  loop: [
    {
      id: "l_rep",
      type: "repeat",
      times: 3,
      body: [
        { id: "l_led", type: "led_array_pattern", deviceId: "led", mask: 1 },
        { id: "l_delay", type: "delay_ms", ms: 200 },
        { id: "l_disabled", type: "delay_ms", ms: 500, disabled: true },
      ],
    },
    { id: "l_rgb", type: "rgb_led_set", deviceId: "rgb", r: true, g: false, b: false },
  ],
};

describe("matchCheckLabelToBlockIds", () => {
  it("matches nested LED and delay blocks while skipping disabled ones", () => {
    expect(matchCheckLabelToBlockIds(SAMPLE_PROGRAM, "点亮至少 1 颗 LED")).toEqual(["l_led"]);
    expect(matchCheckLabelToBlockIds(SAMPLE_PROGRAM, "包含延时控制节奏")).toEqual(["l_delay"]);
  });

  it("matches setup variables, loops and RGB blocks", () => {
    expect(matchCheckLabelToBlockIds(SAMPLE_PROGRAM, "使用变量计数")).toEqual(["s_var"]);
    expect(matchCheckLabelToBlockIds(SAMPLE_PROGRAM, "使用重复循环")).toEqual(["l_rep"]);
    expect(matchCheckLabelToBlockIds(SAMPLE_PROGRAM, "切换 RGB 红灯")).toEqual(["l_rgb"]);
  });

  it("returns empty list for unknown labels", () => {
    expect(matchCheckLabelToBlockIds(SAMPLE_PROGRAM, "无关联描述")).toEqual([]);
  });
});
