import { describe, expect, it } from "vitest";
import { getDeviceSize } from "../board/deviceRegistry";
import { BOARD_PRESETS } from "../board/presets";
import { validateBoardConfig } from "../board/schema";
import {
  formatFriendlyBlockError,
  formatFriendlyBlockWarning,
  programHasNonAsciiText,
  programUsesBuzzer,
} from "./friendlyMessages";
import { BLOCK_PROGRAM_SCHEMA, type BlockProgram } from "./types";

function makeProgram(overrides: Partial<BlockProgram>): BlockProgram {
  return {
    schema: BLOCK_PROGRAM_SCHEMA,
    name: "test",
    setup: [],
    loop: [],
    ...overrides,
  };
}

describe("kids-starter-board preset", () => {
  it("passes validation and keeps all devices within canvas without overlaps", () => {
    const board = BOARD_PRESETS["kids-starter-board"];
    expect(board).toBeDefined();
    expect(() => validateBoardConfig(board)).not.toThrow();

    const boxes = board.devices.map((dev) => {
      const size = getDeviceSize(dev);
      expect(dev.x).toBeGreaterThanOrEqual(0);
      expect(dev.y).toBeGreaterThanOrEqual(0);
      expect(dev.x + size.w).toBeLessThanOrEqual(board.canvas.width);
      expect(dev.y + size.h).toBeLessThanOrEqual(board.canvas.height);
      return { id: dev.id, x1: dev.x, y1: dev.y, x2: dev.x + size.w, y2: dev.y + size.h };
    });

    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        const overlap = a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
        expect(overlap, `overlap between ${a.id} and ${b.id}`).toBe(false);
      }
    }
  });
});

describe("friendlyMessages", () => {
  it("detects active buzzer blocks including nested containers and skips disabled ones", () => {
    const disabledOnly = makeProgram({
      loop: [
        {
          id: "b1",
          type: "buzzer_beep",
          deviceId: "buzzer",
          freqHz: 523,
          durationMs: 200,
          disabled: true,
        },
      ],
    });
    expect(programUsesBuzzer(disabledOnly)).toBe(false);

    const nestedActive = makeProgram({
      loop: [
        {
          id: "r1",
          type: "repeat",
          times: 2,
          body: [
            {
              id: "if1",
              type: "if_else",
              cond: { kind: "number", value: 1 },
              thenBody: [
                {
                  id: "b2",
                  type: "buzzer_beep",
                  deviceId: "buzzer",
                  freqHz: 440,
                  durationMs: 120,
                },
              ],
              elseBody: [],
            },
          ],
        },
      ],
    });
    expect(programUsesBuzzer(nestedActive)).toBe(true);

    const restOnly = makeProgram({
      loop: [
        { id: "n1", type: "buzzer_note", deviceId: "buzzer", note: "REST", beatMs: 250 },
      ],
    });
    expect(programUsesBuzzer(restOnly)).toBe(false);

    const activeNote = makeProgram({
      loop: [
        { id: "n2", type: "buzzer_note", deviceId: "buzzer", note: "C5", beatMs: 250 },
      ],
    });
    expect(programUsesBuzzer(activeNote)).toBe(true);
  });

  it("detects non-ASCII characters in LCD/UART print blocks", () => {
    expect(
      programHasNonAsciiText(
        makeProgram({
          setup: [{ id: "u1", type: "uart_print", text: "Hello 123!", newline: true }],
        }),
      ),
    ).toBe(false);

    expect(
      programHasNonAsciiText(
        makeProgram({
          setup: [
            {
              id: "l1",
              type: "lcd1602_print",
              deviceId: "lcd",
              row: 0,
              col: 0,
              text: "你好",
            },
          ],
        }),
      ),
    ).toBe(true);

    expect(
      programHasNonAsciiText(
        makeProgram({
          setup: [
            {
              id: "l2",
              type: "lcd1602_print",
              deviceId: "lcd",
              row: 0,
              col: 0,
              text: "你好",
              disabled: true,
            },
          ],
        }),
      ),
    ).toBe(false);
  });

  it("maps compiler warnings and errors to friendly messages with board suggestions", () => {
    expect(formatFriendlyBlockWarning("当前板卡未挂载 8×8 点阵").suggestedBoardId).toBe(
      "display-lab",
    );
    expect(formatFriendlyBlockWarning("当前板卡未挂载步进电机").suggestedBoardId).toBe(
      "motor-lab",
    );
    expect(formatFriendlyBlockWarning("OLED 仅支持 32 位架构").suggestedBoardId).toBe(
      "esp32-c3-supermini",
    );
    expect(formatFriendlyBlockWarning("TFT 仅支持 32 位架构").suggestedBoardId).toBe(
      "stm32f1-st7789-tft",
    );
    expect(formatFriendlyBlockWarning("当前板卡未挂载蜂鸣器").suggestedBoardId).toBe(
      "kids-starter-board",
    );
    expect(formatFriendlyBlockError("内置 8051 编译器最多支持 32 个变量")).toContain("变量太多");
    expect(formatFriendlyBlockError("生成固件超过 64KB (70000 bytes)")).toContain("太长");
  });
});
