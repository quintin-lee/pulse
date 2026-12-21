import { describe, expect, it } from "vitest";
import { BOARD_PRESETS } from "../board/presets";
import { extractBoardBlockContext } from "./boardContext";
import { generateBlockC } from "./codegen";
import {
  addFunctionDef,
  collectVarNames,
  createEmptyProgram,
  duplicateBlockById,
  findBlockById,
  insertBlockAt,
  moveBlockTo,
  removeBlockById,
  removeFunctionDef,
  renameFunctionDef,
  setProgramBlocksLocked,
  updateBlockById,
  validateBlockProgram,
} from "./treeOps";
import {
  BLOCK_META_MAP,
  BLOCK_PROGRAM_SCHEMA,
  getBlockAvailability,
  type BlockProgram,
} from "./types";

describe("blocks treeOps", () => {
  it("supports insert, update, duplicate, remove and var collection", () => {
    let prog = createEmptyProgram("Demo");
    prog = insertBlockAt(prog, { root: "setup" }, 0, {
      id: "v1",
      type: "var_set",
      name: "count",
      value: { kind: "number", value: 1 },
    });
    prog = insertBlockAt(prog, { root: "loop" }, 0, {
      id: "r1",
      type: "repeat",
      times: 3,
      body: [],
    });
    prog = insertBlockAt(
      prog,
      { root: "loop", steps: [{ blockId: "r1", branch: "body" }] },
      0,
      { id: "d1", type: "delay_ms", ms: 100 },
    );

    expect(collectVarNames(prog)).toEqual(["count"]);

    prog = updateBlockById(prog, "d1", (n) =>
      n.type === "delay_ms" ? { ...n, ms: 250 } : n,
    );
    const r1 = prog.loop[0];
    expect(r1.type === "repeat" && r1.body[0].type === "delay_ms" ? r1.body[0].ms : 0).toBe(250);

    prog = duplicateBlockById(prog, "v1");
    expect(prog.setup.length).toBe(2);
    expect(prog.setup[1].id).not.toBe("v1");

    const { program: afterRemove, removed } = removeBlockById(prog, "v1");
    expect(removed?.id).toBe("v1");
    expect(afterRemove.setup.length).toBe(1);
  });

  it("guards against moving a container block into its own descendant", () => {
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Cycle Guard",
      setup: [],
      loop: [
        {
          id: "outer",
          type: "if_else",
          cond: { kind: "number", value: 1 },
          thenBody: [{ id: "inner", type: "repeat", times: 2, body: [] }],
          elseBody: [],
        },
      ],
    };
    const unchanged = moveBlockTo(
      prog,
      "outer",
      { root: "loop", steps: [{ blockId: "outer", branch: "thenBody" }, { blockId: "inner", branch: "body" }] },
      0,
    );
    expect(unchanged.loop.length).toBe(1);
    expect(unchanged.loop[0].id).toBe("outer");
  });

  it("validates well-formed programs and rejects invalid schemas or blocks", () => {
    const ok = validateBlockProgram({
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Test",
      setup: [{ id: "a", type: "pin_toggle", pin: "P1.0" }],
      loop: [],
    });
    expect(ok.ok).toBe(true);
    expect(validateBlockProgram({ schema: "bad/v1", setup: [], loop: [] }).ok).toBe(false);
    expect(
      validateBlockProgram({
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "Bad",
        setup: [{ id: "x", type: "unknown_block" }],
        loop: [],
      }).ok,
    ).toBe(false);
  });
});

describe("boardContext and 8051 C codegen", () => {
  it("extracts board-aware peripherals for 8051, STM32 and ESP32 presets", () => {
    const c51 = extractBoardBlockContext(BOARD_PRESETS["stc12-1t-lab"], null);
    expect(c51.arch).toBe("mcs51");
    expect(c51.cyclesPerMachine).toBe(1);
    expect(c51.ledArrays.length).toBe(1);
    expect(c51.lcd1602s.length).toBe(1);
    expect(c51.pushButtons.length).toBe(1);
    expect(c51.buzzers.length).toBe(1);

    const stmPreset = Object.values(BOARD_PRESETS).find((p) =>
      p.mcu.model.toLowerCase().startsWith("stm32"),
    );
    if (stmPreset) {
      const arm = extractBoardBlockContext(stmPreset, null);
      expect(arm.arch).toBe("arm-cm");
      expect(arm.defaultPin).toBe("PA0");
    }

    const espPreset = Object.values(BOARD_PRESETS).find((p) =>
      p.mcu.model.toLowerCase().startsWith("esp32"),
    );
    if (espPreset) {
      const rv = extractBoardBlockContext(espPreset, null);
      expect(rv.arch).toBe("riscv32");
      expect(rv.defaultPin).toBe("GPIO2");
    }
  });

  it("generates compilable 8051 C code with lineToBlockId mapping and on-demand helpers", () => {
    const ctx = extractBoardBlockContext(BOARD_PRESETS["stc12-1t-lab"], null);
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Marquee + UART",
      setup: [
        { id: "s_uart", type: "uart_init", baud: 9600 },
        { id: "s_var", type: "var_set", name: "mask", value: { kind: "number", value: 1 } },
        { id: "s_lcd", type: "lcd1602_print", deviceId: "lcd", row: 0, col: 0, text: "Pulse" },
      ],
      loop: [
        { id: "l_led", type: "led_array_write", deviceId: "led", mask: { kind: "var", name: "mask" } },
        {
          id: "l_if",
          type: "if_else",
          cond: { kind: "button_pressed", deviceId: "buttons", index: 0 },
          thenBody: [{ id: "l_bz", type: "buzzer_beep", deviceId: "buzzer", freqHz: 1000, durationMs: 50 }],
          elseBody: [{ id: "l_pin", type: "pin_toggle", pin: "P1.0" }],
        },
        { id: "l_pr", type: "uart_print_expr", label: "m=", value: { kind: "var", name: "mask" }, newline: true },
        { id: "l_dly", type: "delay_ms", ms: 100 },
      ],
    };

    const res = generateBlockC(prog, ctx);
    expect(res.arch).toBe("mcs51");
    expect(res.warnings).toEqual([]);
    expect(res.code).toContain("#include <8052.h>");
    expect(res.code).toContain("static int16_t g_mask = 0;");
    expect(res.code).toContain("pulse_uart_init_9600();");
    expect(res.code).toContain("pulse_lcd_init();");
    expect(res.code).toContain("pulse_buzzer_beep(1000u, 50u);");
    expect(res.code).toContain("P1 = (uint8_t)(~(g_mask));");
    expect(res.blockIdToLine.get("l_led")).toBeGreaterThan(0);
    expect(res.lineToBlockId.get(res.blockIdToLine.get("l_led")!)).toBe("l_led");
  });

  it("extracts and generates 74HC595, stepper, dc-motor, dip-switch and UART RX on 8051", () => {
    const motorCtx = extractBoardBlockContext(BOARD_PRESETS["motor-lab"], null);
    expect(motorCtx.steppers.length).toBe(1);
    expect(motorCtx.dcMotors.length).toBe(1);
    const dispCtx = extractBoardBlockContext(BOARD_PRESETS["display-lab"], null);
    expect(dispCtx.shift595s.length).toBe(1);

    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Peripherals",
      setup: [],
      loop: [
        { id: "h", type: "shift595_write", deviceId: "hc595", value: { kind: "number", value: 0xa5, hex: true } },
        { id: "s", type: "stepper_step", deviceId: "stepper", steps: 8, dir: "ccw", delayMs: 5 },
        { id: "m", type: "dc_motor_set", deviceId: "motor", on: true, forward: false },
        {
          id: "u",
          type: "if_else",
          cond: { kind: "uart_available" },
          thenBody: [{ id: "r", type: "var_set", name: "ch", value: { kind: "uart_read" } }],
          elseBody: [],
        },
        {
          id: "d",
          type: "if_else",
          cond: { kind: "dip_read", deviceId: "dip", index: 0 },
          thenBody: [{ id: "p", type: "pin_toggle", pin: "P1.0" }],
          elseBody: [],
        },
      ],
    };
    const res = generateBlockC(prog, motorCtx);
    expect(res.code).toContain("pulse_hc595_write((uint8_t)(0xA5))");
    expect(res.code).toContain("pulse_stepper_step(8u, 1u, 5u)");
    expect(res.code).toContain("pulse_uart_getc()");
    expect(res.code).toContain("if (RI)");
    expect(res.code).toContain("pulse_uart_init_9600();");
  });

  it("manages custom subroutines, validates functions and extracts matrix/keypad context", () => {
    const dispCtx = extractBoardBlockContext(BOARD_PRESETS["display-lab"], null);
    expect(dispCtx.ledMatrices.length).toBe(1);
    const classicCtx = extractBoardBlockContext(BOARD_PRESETS["classic-stc89c52"], null);
    expect(classicCtx.matrixKeypads.length).toBe(1);

    let prog = createEmptyProgram("SubTest");
    const added = addFunctionDef(prog, "blink");
    prog = added.program;
    prog = insertBlockAt(prog, { root: "func", funcId: added.funcId }, 0, {
      id: "fb1",
      type: "var_set",
      name: "inner_v",
      value: { kind: "number", value: 1 },
    });
    prog = insertBlockAt(prog, { root: "loop" }, 0, {
      id: "c1",
      type: "call_func",
      funcName: "blink",
    });
    expect(collectVarNames(prog)).toContain("inner_v");

    prog = renameFunctionDef(prog, added.funcId, "flash_led");
    expect(prog.functions?.[0].name).toBe("flash_led");
    expect(prog.loop[0].type === "call_func" && prog.loop[0].funcName).toBe("flash_led");

    // 验证 moveBlockTo 跨槽位移动（loop -> func）
    prog = insertBlockAt(prog, { root: "loop" }, 1, { id: "mv", type: "pin_toggle", pin: "P1.0" });
    prog = moveBlockTo(prog, "mv", { root: "func", funcId: added.funcId }, 1);
    expect(prog.functions?.[0].body.map((b) => b.id)).toEqual(["fb1", "mv"]);

    const valid = validateBlockProgram(JSON.parse(JSON.stringify(prog)));
    expect(valid.ok).toBe(true);

    const legacy = validateBlockProgram({
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Legacy",
      setup: [],
      loop: [],
    });
    expect(legacy.ok).toBe(true);

    const removed = removeFunctionDef(prog, added.funcId);
    expect(removed.functions).toBeUndefined();
  });

  it("handles for_range, break/continue and lcd1602_print_expr in tree ops and validation", () => {
    let prog = createEmptyProgram("CtrlFlow");
    prog = insertBlockAt(prog, { root: "loop" }, 0, {
      id: "fr1",
      type: "for_range",
      varName: "idx",
      from: 0,
      to: 5,
      step: 1,
      body: [{ id: "brk1", type: "break_loop" }],
    });
    prog = insertBlockAt(
      prog,
      { root: "loop", steps: [{ blockId: "fr1", branch: "body" }] },
      0,
      { id: "cnt1", type: "continue_loop" },
    );
    prog = insertBlockAt(prog, { root: "loop" }, 1, {
      id: "le1",
      type: "lcd1602_print_expr",
      deviceId: "lcd",
      row: 1,
      col: 0,
      label: "V=",
      value: { kind: "var", name: "val" },
    });
    expect(collectVarNames(prog)).toEqual(["idx", "val"]);
    const valid = validateBlockProgram(JSON.parse(JSON.stringify(prog)));
    expect(valid.ok).toBe(true);
    const bad = validateBlockProgram({
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Bad",
      setup: [],
      loop: [{ id: "f", type: "for_range", varName: "", from: 0, to: 1, step: 1, body: [] }],
    });
    expect(bad.ok).toBe(false);
  });

  it("extracts DS18B20/AT24C02 context and validates bus peripheral blocks", () => {
    const sensorCtx = extractBoardBlockContext(BOARD_PRESETS["sensor-lab"], null);
    expect(sensorCtx.ds18b20s.length).toBe(1);
    expect(sensorCtx.at24c02s.length).toBe(1);
    expect(sensorCtx.ds18b20s[0].dq).toBe("P3.7");
    expect(sensorCtx.at24c02s[0].scl).toBe("P2.1");

    let prog = createEmptyProgram("Sensors");
    prog = insertBlockAt(prog, { root: "loop" }, 0, {
      id: "ds",
      type: "var_set",
      name: "temp",
      value: { kind: "ds18b20_read_c", deviceId: "ds18b20" },
    });
    prog = insertBlockAt(prog, { root: "loop" }, 1, {
      id: "ew",
      type: "at24c02_write",
      deviceId: "eeprom",
      addr: { kind: "var", name: "ee_addr" },
      value: { kind: "at24c02_read", deviceId: "eeprom", addr: { kind: "var", name: "rd_addr" } },
    });
    expect(collectVarNames(prog)).toEqual(["ee_addr", "rd_addr", "temp"]);
    expect(validateBlockProgram(JSON.parse(JSON.stringify(prog))).ok).toBe(true);
    expect(
      validateBlockProgram({
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "BadEe",
        setup: [],
        loop: [{ id: "e1", type: "at24c02_write", deviceId: "eeprom", addr: null, value: { kind: "number", value: 1 } }],
      }).ok,
    ).toBe(false);
  });

  it("extracts DS1302 and rotary encoder descriptors and validates their AST", () => {
    const sensorCtx = extractBoardBlockContext(BOARD_PRESETS["sensor-lab"], null);
    expect(sensorCtx.ds1302s.length).toBeGreaterThan(0);
    const motorCtx = extractBoardBlockContext(BOARD_PRESETS["motor-lab"], null);
    expect(motorCtx.rotaryEncoders.length).toBeGreaterThan(0);

    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "RTC & Encoder",
      setup: [
        {
          id: "t0",
          type: "ds1302_set_time",
          deviceId: "ds1302",
          hour: { kind: "var", name: "hh" },
          minute: { kind: "var", name: "mm" },
          second: { kind: "number", value: 0 },
        },
      ],
      loop: [
        { id: "r0", type: "var_set", name: "sec", value: { kind: "ds1302_read", deviceId: "ds1302", field: "second" } },
        { id: "e0", type: "var_set", name: "dir", value: { kind: "encoder_step", deviceId: "encoder" } },
        { id: "b0", type: "var_set", name: "btn", value: { kind: "encoder_button", deviceId: "encoder" } },
      ],
    };
    expect(collectVarNames(prog)).toEqual(["btn", "dir", "hh", "mm", "sec"]);
    expect(validateBlockProgram(JSON.parse(JSON.stringify(prog))).ok).toBe(true);
    expect(
      validateBlockProgram({
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "BadRtc",
        setup: [],
        loop: [{ id: "x", type: "var_set", name: "v", value: { kind: "ds1302_read", deviceId: "ds1302", field: "invalid" } }],
      }).ok,
    ).toBe(false);
    expect(
      validateBlockProgram({
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "BadSet",
        setup: [{ id: "x", type: "ds1302_set_time", deviceId: "ds1302", hour: { kind: "number", value: 1 }, minute: null, second: { kind: "number", value: 0 } }],
        loop: [],
      }).ok,
    ).toBe(false);
  });

  it("validates ADC, OLED SSD1306 and WS2812 blocks and extracts descriptors", () => {
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "32-bit Peripherals",
      setup: [{ id: "o0", type: "oled_clear", deviceId: "oled" }],
      loop: [
        { id: "o1", type: "oled_print", deviceId: "oled", page: 0, col: 0, text: "PULSE" },
        {
          id: "o2",
          type: "oled_print_expr",
          deviceId: "oled",
          page: 2,
          col: 0,
          label: "ADC=",
          value: { kind: "adc_read", deviceId: "pot" },
        },
        {
          id: "w1",
          type: "ws2812_set_all",
          deviceId: "ws2812",
          r: { kind: "var", name: "rv" },
          g: { kind: "number", value: 64 },
          b: { kind: "number", value: 128 },
        },
      ],
    };
    expect(collectVarNames(prog)).toEqual(["rv"]);
    expect(validateBlockProgram(JSON.parse(JSON.stringify(prog))).ok).toBe(true);
    expect(
      validateBlockProgram({
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "BadWs",
        setup: [],
        loop: [{ id: "w", type: "ws2812_set_all", deviceId: "ws2812", r: null, g: { kind: "number", value: 0 }, b: { kind: "number", value: 0 } }],
      }).ok,
    ).toBe(false);
    expect(
      validateBlockProgram({
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "BadOled",
        setup: [],
        loop: [{ id: "o", type: "oled_print_expr", deviceId: "oled", page: 0, col: 0, label: "", value: null }],
      }).ok,
    ).toBe(false);
  });

  it("extracts TFT LCD descriptors, validates TFT blocks, and computes board-aware availability", () => {
    const f1Ctx = extractBoardBlockContext(BOARD_PRESETS["stm32f1-st7789-tft"], null);
    expect(f1Ctx.tfts.length).toBe(1);
    expect(f1Ctx.tfts[0].controller).toBe("st7789");
    expect(f1Ctx.tfts[0].width).toBe(240);
    expect(f1Ctx.tfts[0].height).toBe(240);

    const f4Ctx = extractBoardBlockContext(BOARD_PRESETS["stm32f407-ili9341-fsmc"], null);
    expect(f4Ctx.tfts[0].spiChannel).toBe(0);
    expect(f4Ctx.tfts[0].height).toBe(320);

    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "TFT Test",
      setup: [{ id: "t0", type: "tft_clear", deviceId: "tft1", color: 0x0843 }],
      loop: [
        {
          id: "t1",
          type: "tft_fill_rect",
          deviceId: "tft1",
          x: { kind: "var", name: "rx" },
          y: { kind: "number", value: 10 },
          w: { kind: "var", name: "rw" },
          h: { kind: "number", value: 24 },
          color: 0x07ff,
        },
        {
          id: "t2",
          type: "tft_print",
          deviceId: "tft1",
          x: 8,
          y: 8,
          text: "PULSE",
          color: 0xffff,
          bg: 0x03bf,
          scale: 2,
        },
        {
          id: "t3",
          type: "tft_print_expr",
          deviceId: "tft1",
          x: 8,
          y: 40,
          label: "V=",
          value: { kind: "var", name: "tv" },
          color: 0xffe0,
          bg: 0x0843,
          scale: 1,
        },
      ],
    };
    expect(collectVarNames(prog)).toEqual(["rw", "rx", "tv"]);
    expect(validateBlockProgram(JSON.parse(JSON.stringify(prog))).ok).toBe(true);
    expect(
      validateBlockProgram({
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "BadTftRect",
        setup: [],
        loop: [
          {
            id: "r",
            type: "tft_fill_rect",
            deviceId: "tft1",
            x: { kind: "number", value: 0 },
            y: null,
            w: { kind: "number", value: 10 },
            h: { kind: "number", value: 10 },
            color: 0xf800,
          },
        ],
      }).ok,
    ).toBe(false);
    expect(
      validateBlockProgram({
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "BadTftExpr",
        setup: [],
        loop: [
          {
            id: "p",
            type: "tft_print_expr",
            deviceId: "tft1",
            x: 0,
            y: 0,
            label: "V=",
            value: null,
            color: 0xffff,
            bg: 0,
            scale: 1,
          },
        ],
      }).ok,
    ).toBe(false);

    const c51Ctx = extractBoardBlockContext(BOARD_PRESETS["minimal-led"], null);
    const tftMeta = BLOCK_META_MAP.get("tft_clear")!;
    const lcdMeta = BLOCK_META_MAP.get("lcd1602_print")!;
    expect(getBlockAvailability(tftMeta, c51Ctx)).toEqual({
      available: false,
      reason: "arch",
      badge: "仅32位",
    });
    expect(getBlockAvailability(tftMeta, f1Ctx)).toEqual({
      available: true,
      reason: null,
      badge: null,
    });
    expect(getBlockAvailability(lcdMeta, f1Ctx)).toEqual({
      available: false,
      reason: "device",
      badge: "未挂载",
    });
  });

  it("supports disabled flag validation, findBlockById and skipping in codegen", () => {
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "DisabledTest",
      setup: [
        { id: "s1", type: "pin_write", pin: "P1.0", level: 1, disabled: true },
      ],
      loop: [
        {
          id: "r1",
          type: "repeat",
          times: 2,
          body: [{ id: "b1", type: "delay_ms", ms: 50, disabled: true }],
        },
      ],
      functions: [
        {
          id: "fn1",
          name: "helper",
          body: [{ id: "f1", type: "pin_toggle", pin: "P1.1" }],
        },
      ],
    };

    expect(findBlockById(prog, "b1")?.type).toBe("delay_ms");
    expect(findBlockById(prog, "f1")?.type).toBe("pin_toggle");
    expect(findBlockById(prog, "missing")).toBeNull();

    const validated = validateBlockProgram(JSON.parse(JSON.stringify(prog)));
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      expect(findBlockById(validated.program, "s1")?.disabled).toBe(true);
    }
    expect(
      validateBlockProgram({
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "BadDisabled",
        setup: [{ id: "x", type: "delay_ms", ms: 10, disabled: "yes" }],
        loop: [],
      }).ok,
    ).toBe(false);

    const c51Ctx = extractBoardBlockContext(BOARD_PRESETS["minimal-led"], null);
    const armCtx = extractBoardBlockContext(BOARD_PRESETS["stm32f1-st7789-tft"], null);
    const rvCtx = extractBoardBlockContext(BOARD_PRESETS["esp32c3-gc9a01-dial"], null);
    for (const ctx of [c51Ctx, armCtx, rvCtx]) {
      const gen = generateBlockC(prog, ctx);
      expect(gen.code).toContain("/* [已禁用] pin_write */");
      expect(gen.code).toContain("/* [已禁用] delay_ms */");
      expect(gen.code).not.toContain("delay_ms(50");
    }
  });

  it("validates and collects vars for ws2812_set_pixel, ws2812_show and tft_touch", () => {
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "WsTouch",
      setup: [],
      loop: [
        {
          id: "w1",
          type: "ws2812_set_pixel",
          deviceId: "ws1",
          index: { kind: "var", name: "idx" },
          r: { kind: "var", name: "cr" },
          g: { kind: "number", value: 120 },
          b: { kind: "tft_touch", deviceId: "tft1", field: "x" },
        },
        { id: "w2", type: "ws2812_show", deviceId: "ws1" },
      ],
    };
    expect(collectVarNames(prog)).toEqual(["cr", "idx"]);
    expect(validateBlockProgram(JSON.parse(JSON.stringify(prog))).ok).toBe(true);
    expect(
      validateBlockProgram({
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "BadTouchField",
        setup: [],
        loop: [
          {
            id: "v1",
            type: "var_set",
            name: "t",
            value: { kind: "tft_touch", deviceId: "tft1", field: "pressure" },
          },
        ],
      }).ok,
    ).toBe(false);
    expect(
      validateBlockProgram({
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "BadWsPixel",
        setup: [],
        loop: [
          {
            id: "wp",
            type: "ws2812_set_pixel",
            deviceId: "ws1",
            index: null,
            r: { kind: "number", value: 0 },
            g: { kind: "number", value: 0 },
            b: { kind: "number", value: 0 },
          },
        ],
      }).ok,
    ).toBe(false);
  });

  it("validates and clones buzzer_note, led_array_pattern, and led_matrix_bitmap", () => {
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "KidsVisual",
      setup: [],
      loop: [
        { id: "a1", type: "led_array_pattern", deviceId: "led", mask: 0b10101010 },
        { id: "b1", type: "buzzer_note", deviceId: "buzzer", note: "C5", beatMs: 250 },
        { id: "m1", type: "led_matrix_bitmap", deviceId: "matrix", rows: [1, 2, 3, 4, 5, 6, 7, 8], holdMs: 200 },
      ],
    };
    const res = validateBlockProgram(JSON.parse(JSON.stringify(prog)));
    expect(res.ok).toBe(true);
    if (res.ok) {
      const m = res.program.loop[2];
      if (m.type === "led_matrix_bitmap") {
        expect(m.rows).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      }
    }
    expect(
      validateBlockProgram({
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "BadNote",
        setup: [],
        loop: [{ id: "b1", type: "buzzer_note", deviceId: "buzzer", note: "Z9", beatMs: 250 }],
      }).ok,
    ).toBe(false);
    expect(
      validateBlockProgram({
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "BadRows",
        setup: [],
        loop: [{ id: "m1", type: "led_matrix_bitmap", deviceId: "matrix", rows: [1, 2], holdMs: 200 }],
      }).ok,
    ).toBe(false);
  });

  it("validates and collects vars for random_range, map_range, and wait_until", () => {
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "KidsLogic",
      setup: [],
      loop: [
        {
          id: "w1",
          type: "wait_until",
          cond: {
            kind: "binary",
            op: ">=",
            left: { kind: "var", name: "trigger" },
            right: { kind: "number", value: 1 },
          },
        },
        {
          id: "v1",
          type: "var_set",
          name: "out",
          value: {
            kind: "map_range",
            value: {
              kind: "random_range",
              min: { kind: "var", name: "lo" },
              max: { kind: "var", name: "hi" },
            },
            inMin: 0,
            inMax: 10,
            outMin: 0,
            outMax: 255,
          },
        },
      ],
    };
    expect(collectVarNames(prog)).toEqual(["hi", "lo", "out", "trigger"]);
    expect(validateBlockProgram(JSON.parse(JSON.stringify(prog))).ok).toBe(true);
    expect(
      validateBlockProgram({
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "BadMap",
        setup: [],
        loop: [
          {
            id: "v1",
            type: "var_set",
            name: "x",
            value: { kind: "map_range", value: { kind: "number", value: 5 }, inMin: 0, inMax: 10 },
          },
        ],
      }).ok,
    ).toBe(false);
  });

  it("protects locked blocks from removal and moving while allowing inner edits", () => {
    let prog = createEmptyProgram("LockedSkeleton");
    prog = insertBlockAt(prog, { root: "loop" }, 0, {
      id: "lock_rep",
      type: "repeat",
      times: 3,
      locked: true,
      body: [],
    });
    prog = insertBlockAt(prog, { root: "loop" }, 1, {
      id: "free_d1",
      type: "delay_ms",
      ms: 200,
    });

    // Cannot remove or move locked container
    const rmAttempt = removeBlockById(prog, "lock_rep");
    expect(rmAttempt.removed).toBeNull();
    expect(rmAttempt.program.loop).toHaveLength(2);
    const mvAttempt = moveBlockTo(prog, "lock_rep", { root: "setup" }, 0);
    expect(mvAttempt.setup).toHaveLength(0);
    expect(mvAttempt.loop).toHaveLength(2);

    // Can still insert and remove unlocked child inside locked container
    prog = insertBlockAt(
      prog,
      { root: "loop", steps: [{ blockId: "lock_rep", branch: "body" }] },
      0,
      { id: "child_1", type: "delay_ms", ms: 100 },
    );
    const container = findBlockById(prog, "lock_rep");
    expect(container?.type === "repeat" ? container.body.length : -1).toBe(1);
    const rmChild = removeBlockById(prog, "child_1");
    expect(rmChild.removed?.id).toBe("child_1");

    // setProgramBlocksLocked toggles locked flag recursively
    const allLocked = setProgramBlocksLocked(prog, true);
    const lockedChild = findBlockById(allLocked, "child_1");
    expect(lockedChild?.locked).toBe(true);
    const allUnlocked = setProgramBlocksLocked(allLocked, false);
    expect(findBlockById(allUnlocked, "lock_rep")?.locked).toBeUndefined();
    expect(findBlockById(allUnlocked, "child_1")?.locked).toBeUndefined();

    // validateBlockProgram rejects non-boolean locked
    expect(
      validateBlockProgram({
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "BadLock",
        setup: [],
        loop: [{ id: "b1", type: "delay_ms", ms: 100, locked: "yes" }],
      }).ok,
    ).toBe(false);
  });
});
