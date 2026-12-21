import { describe, expect, it, vi } from "vitest";
import { BOARD_PRESETS } from "../board/presets";
import { extractBoardBlockContext } from "./boardContext";
import { BLOCK_TEMPLATES } from "./templates";
import { BLOCK_PROGRAM_SCHEMA, type BlockProgram } from "./types";
import { WebBlockRunner, type BlockRunnerHost } from "./webRunner";

function createMockHost(overrides?: Partial<BlockRunnerHost>): BlockRunnerHost {
  return {
    tftClear: vi.fn(),
    tftFillRect: vi.fn(),
    tftPrint: vi.fn(),
    tftReadTouch: vi.fn(() => 0),
    oledClear: vi.fn(),
    oledPrint: vi.fn(),
    ws2812SetAll: vi.fn(),
    ws2812SetPixel: vi.fn(),
    ws2812Show: vi.fn(),
    adcRead: vi.fn(() => 2048),
    buttonPressed: vi.fn(() => false),
    ledArrayWrite: vi.fn(),
    ledArrayBit: vi.fn(),
    rgbLedSet: vi.fn(),
    buzzerBeep: vi.fn(),
    uartPrint: vi.fn(),
    render: vi.fn(),
    ...overrides,
  };
}

describe("WebBlockRunner", () => {
  it("runs 32-bit OLED/WS2812/TFT/Touch templates directly without GCC", () => {
    const espCtx = extractBoardBlockContext(BOARD_PRESETS["esp32-c3-supermini"], null);
    const oledTpl = BLOCK_TEMPLATES.find((t) => t.id === "smart-oled-adc")!;
    const host1 = createMockHost({ adcRead: vi.fn(() => 1500) });
    const runner1 = new WebBlockRunner(oledTpl.build(espCtx), host1);
    runner1.runStepsSync(30);
    expect(host1.oledClear).toHaveBeenCalled();
    expect(host1.oledPrint).toHaveBeenCalled();
    expect(host1.ws2812SetAll).toHaveBeenCalled();

    const f1Ctx = extractBoardBlockContext(BOARD_PRESETS["stm32f1-st7789-tft"], null);
    const tftTpl = BLOCK_TEMPLATES.find((t) => t.id === "tft-dashboard")!;
    const host2 = createMockHost();
    new WebBlockRunner(tftTpl.build(f1Ctx), host2).runStepsSync(30);
    expect(host2.tftClear).toHaveBeenCalled();
    expect(host2.tftPrint).toHaveBeenCalled();

    const touchTpl = BLOCK_TEMPLATES.find((t) => t.id === "tft-touch-paint")!;
    const host3 = createMockHost({
      tftReadTouch: vi.fn((_id, field) => (field === "pressed" ? 1 : field === "x" ? 80 : 120)),
    });
    new WebBlockRunner(touchTpl.build(f1Ctx), host3).runStepsSync(30);
    expect(host3.tftFillRect).toHaveBeenCalledWith(expect.any(String), 80, 120, 8, 8, 0x07ff);

    const chaseTpl = BLOCK_TEMPLATES.find((t) => t.id === "ws2812-chase")!;
    const host4 = createMockHost();
    new WebBlockRunner(chaseTpl.build(espCtx), host4).runStepsSync(60);
    expect(host4.ws2812SetPixel).toHaveBeenCalled();
    expect(host4.ws2812Show).toHaveBeenCalled();
  });

  it("evaluates control flow, signed arithmetic, safe division, map_range, random_range, and disabled skip", () => {
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "LogicCheck",
      functions: [
        {
          id: "fn1",
          name: "add_ten",
          body: [{ id: "fc1", type: "var_change", name: "sum", delta: 10 }],
        },
      ],
      setup: [
        { id: "v0", type: "var_set", name: "sum", value: { kind: "number", value: -5 } },
        {
          id: "skip1",
          type: "var_set",
          name: "sum",
          value: { kind: "number", value: 999 },
          disabled: true,
        },
        {
          id: "f1",
          type: "for_range",
          varName: "i",
          from: 1,
          to: 5,
          step: 1,
          body: [
            {
              id: "ic",
              type: "if_else",
              cond: { kind: "binary", op: "==", left: { kind: "var", name: "i" }, right: { kind: "number", value: 3 } },
              thenBody: [{ id: "ct", type: "continue_loop" }],
              elseBody: [],
            },
            { id: "ad", type: "var_change", name: "sum", delta: 1 },
          ],
        },
        { id: "cf", type: "call_func", funcName: "add_ten" },
        {
          id: "d0",
          type: "var_set",
          name: "divzero",
          value: { kind: "binary", op: "/", left: { kind: "number", value: 42 }, right: { kind: "number", value: 0 } },
        },
        {
          id: "mr",
          type: "var_set",
          name: "mapped",
          value: {
            kind: "map_range",
            value: { kind: "number", value: 50 },
            inMin: 0,
            inMax: 100,
            outMin: 0,
            outMax: 200,
          },
        },
        {
          id: "rr",
          type: "var_set",
          name: "dice",
          value: {
            kind: "random_range",
            min: { kind: "number", value: 1 },
            max: { kind: "number", value: 6 },
          },
        },
      ],
      loop: [],
    };
    const host = createMockHost();
    const runner = new WebBlockRunner(prog, host);
    runner.runStepsSync(80);
    const map = new Map(runner.getVars().map((v) => [v.name, v.val]));
    // -5 + (1,2,4,5 -> +4) + 10 = 9
    expect(map.get("sum")).toBe(9);
    expect(map.get("divzero")).toBe(0);
    expect(map.get("mapped")).toBe(100);
    const dice = map.get("dice") ?? 0;
    expect(dice).toBeGreaterThanOrEqual(1);
    expect(dice).toBeLessThanOrEqual(6);
  });
});
