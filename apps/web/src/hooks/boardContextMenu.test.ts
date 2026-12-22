import { describe, expect, it } from "vitest";
import { BOARD_PRESETS } from "../board/presets";
import { BLOCK_PROGRAM_SCHEMA, type BlockProgram } from "../blocks/types";
import {
  clampContextMenuPos,
  hitTestBoardDevice,
  programReferencesDevice,
  resolveDeviceContextInfo,
} from "./boardContextMenu";

describe("boardContextMenu helpers", () => {
  it("hits devices on minimal-led board and skips empty space", () => {
    const board = BOARD_PRESETS["minimal-led"];
    expect(hitTestBoardDevice(board, 40, 40)?.id).toBe("led");
    expect(hitTestBoardDevice(board, 550, 105)).toBeNull();
    expect(hitTestBoardDevice(null, 40, 40)).toBeNull();
  });

  it("resolves 8051 pin targets capped to maxPinTargets", () => {
    const board = BOARD_PRESETS["minimal-led"];
    const led = board.devices[0];
    const info = resolveDeviceContextInfo(board, null, led, 4);
    expect(info.inspectTab).toBe("regs");
    expect(info.pinTargets).toHaveLength(4);
    expect(info.pinTargets[0]).toEqual({
      pinName: "P1.0",
      kind: "mcs51",
      port: 1,
      bit: 0,
    });
  });

  it("detects whether a block program references a board device", () => {
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "demo",
      setup: [],
      loop: [
        {
          id: "b1",
          type: "repeat",
          times: 2,
          body: [{ id: "b2", type: "led_array_pattern", deviceId: "led", mask: 1 }],
        },
      ],
    };
    expect(programReferencesDevice(prog, "led")).toBe(true);
    expect(programReferencesDevice(prog, "buzzer")).toBe(false);
  });

  it("clamps context menu coordinates inside viewport", () => {
    expect(clampContextMenuPos(1200, 900, 240, 260, 1024, 768)).toEqual({
      x: 776,
      y: 500,
    });
    expect(clampContextMenuPos(-20, -10, 240, 260, 1024, 768)).toEqual({
      x: 8,
      y: 8,
    });
  });
});
