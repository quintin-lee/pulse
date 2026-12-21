import { describe, expect, it } from "vitest";
import { BOARD_PRESETS } from "../board/presets";
import { parseCdbMaps } from "../hooks/storage";
import { extractBoardBlockContext } from "./boardContext";
import { generateBlockC } from "./codegen";
import { compileBlocksTo8051 } from "./compiler8051";
import { BLOCK_TEMPLATES } from "./templates";
import { BLOCK_PROGRAM_SCHEMA, type BlockNode, type BlockProgram } from "./types";

function verifyIntelHexChecksums(hex: string): number {
  const lines = hex.trim().split("\n");
  expect(lines[lines.length - 1]).toBe(":00000001FF");
  let totalBytes = 0;
  for (const line of lines) {
    expect(line.startsWith(":")).toBe(true);
    let sum = 0;
    for (let i = 1; i < line.length; i += 2) {
      sum += parseInt(line.slice(i, i + 2), 16);
    }
    expect(sum & 0xff).toBe(0);
    const len = parseInt(line.slice(1, 3), 16);
    totalBytes += len;
  }
  return totalBytes;
}

function parseIntelHexBytes(hex: string): number[] {
  const out: number[] = [];
  for (const line of hex.trim().split("\n")) {
    const len = parseInt(line.slice(1, 3), 16);
    const type = parseInt(line.slice(7, 9), 16);
    if (type !== 0) continue;
    for (let i = 0; i < len; i++) {
      out.push(parseInt(line.slice(9 + i * 2, 11 + i * 2), 16));
    }
  }
  return out;
}

function containsSequence(haystack: number[], needle: number[]): boolean {
  for (let i = 0; i + needle.length <= haystack.length; i++) {
    if (needle.every((b, j) => haystack[i + j] === b)) return true;
  }
  return false;
}

describe("offline 8051 direct-to-IHX block compiler", () => {
  it("compiles all 5 starter templates with valid Intel HEX checksums and CDB maps", () => {
    const ctx = extractBoardBlockContext(BOARD_PRESETS["stc12-1t-lab"], null);
    for (const tpl of BLOCK_TEMPLATES) {
      const prog = tpl.build(ctx);
      const gen = generateBlockC(prog, ctx);
      const compiled = compileBlocksTo8051(prog, ctx, gen.blockIdToLine, gen.fileName);
      expect(compiled.ok).toBe(true);
      if (!compiled.ok) continue;

      const bytes = verifyIntelHexChecksums(compiled.hex);
      expect(bytes).toBe(compiled.romBytes);
      expect(bytes).toBeGreaterThan(8);

      const maps = parseCdbMaps(compiled.cdb);
      expect(maps.addrToLoc.size).toBeGreaterThan(0);
    }
  });

  it("handles large if_else bodies (>150 bytes) without 8-bit relative branch overflow", () => {
    const ctx = extractBoardBlockContext(BOARD_PRESETS["minimal-led"], null);
    const bigThen: BlockNode[] = Array.from({ length: 90 }, (_, i) => ({
      id: `t_${i}`,
      type: "pin_toggle" as const,
      pin: `P1.${i % 8}`,
    }));
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Large Branch",
      setup: [],
      loop: [
        {
          id: "if_big",
          type: "if_else",
          cond: { kind: "number", value: 1 },
          thenBody: bigThen,
          elseBody: [{ id: "e0", type: "pin_write", pin: "P1.0", level: 0 }],
        },
      ],
    };
    const res = compileBlocksTo8051(prog, ctx);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.romBytes).toBeGreaterThan(150);
    verifyIntelHexChecksums(res.hex);
  });

  it("compiles variables, arithmetic, shifts, comparisons, repeat and UART", () => {
    const ctx = extractBoardBlockContext(BOARD_PRESETS["minimal-led"], null);
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Expr Smoke",
      setup: [
        { id: "u0", type: "uart_init", baud: 9600 },
        { id: "v0", type: "var_set", name: "x", value: { kind: "number", value: 1 } },
      ],
      loop: [
        {
          id: "rp",
          type: "repeat",
          times: 4,
          body: [
            {
              id: "sh",
              type: "var_set",
              name: "x",
              value: {
                kind: "binary",
                op: "<<",
                left: { kind: "var", name: "x" },
                right: { kind: "number", value: 1 },
              },
            },
            {
              id: "pr",
              type: "uart_print_expr",
              label: "x=",
              value: { kind: "var", name: "x" },
              newline: true,
            },
          ],
        },
      ],
    };
    const res = compileBlocksTo8051(prog, ctx);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    verifyIntelHexChecksums(res.hex);
    expect(res.varAddrs.get("x")).toBe(0x30);
  });

  it("auto-inits UART, handles active buzzer delay dependency and compiles 4-digit 7-seg", () => {
    const ctx = {
      ...extractBoardBlockContext(BOARD_PRESETS["stc12-1t-lab"], null),
      buzzers: [{ id: "bz_act", pin: "P1.5", passive: false }],
    };
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Edge Fixes",
      setup: [],
      loop: [
        { id: "u", type: "uart_print", text: "Auto", newline: true },
        { id: "b", type: "buzzer_beep", deviceId: "bz_act", freqHz: 1000, durationMs: 20 },
        { id: "s", type: "seven_seg_show", deviceId: "seg4", value: { kind: "number", value: 123 } },
      ],
    };
    const res = compileBlocksTo8051(prog, ctx);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    verifyIntelHexChecksums(res.hex);
    // 包含 MOV SCON, #0x50 (75 98 50) 说明已自动插入串口初始化
    expect(res.hex.includes("759850") || res.hex.replace(/\s+/g, "").includes("759850")).toBe(true);
  });

  it("compiles shift-595, stepper, dc-motor, dip-switch and UART RX templates", () => {
    const motorCtx = extractBoardBlockContext(BOARD_PRESETS["motor-lab"], null);
    const echoTpl = BLOCK_TEMPLATES.find((t) => t.id === "uart-echo")!;
    const echoRes = compileBlocksTo8051(echoTpl.build(motorCtx), motorCtx);
    expect(echoRes.ok).toBe(true);
    if (echoRes.ok) verifyIntelHexChecksums(echoRes.hex);

    const motorTpl = BLOCK_TEMPLATES.find((t) => t.id === "motor-demo")!;
    const motorRes = compileBlocksTo8051(motorTpl.build(motorCtx), motorCtx);
    expect(motorRes.ok).toBe(true);
    if (motorRes.ok) verifyIntelHexChecksums(motorRes.hex);

    const dispCtx = extractBoardBlockContext(BOARD_PRESETS["display-lab"], null);
    const hcRes = compileBlocksTo8051(motorTpl.build(dispCtx), dispCtx);
    expect(hcRes.ok).toBe(true);
    if (hcRes.ok) verifyIntelHexChecksums(hcRes.hex);
  });

  it("compiles *, /, %, &&, || without stray shift bytes and initializes LCD before loop", () => {
    const ctx = extractBoardBlockContext(BOARD_PRESETS["classic-stc89c52"], null);
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Ops & LCD Init",
      setup: [],
      loop: [
        { id: "l0", type: "lcd1602_print", deviceId: "lcd", row: 0, col: 0, text: "Hi" },
        {
          id: "v_shl",
          type: "var_set",
          name: "a",
          value: { kind: "binary", op: "<<", left: { kind: "number", value: 1 }, right: { kind: "number", value: 3 } },
        },
        {
          id: "v_mul",
          type: "var_set",
          name: "b",
          value: { kind: "binary", op: "*", left: { kind: "number", value: 6 }, right: { kind: "number", value: 7 } },
        },
        {
          id: "v_div0",
          type: "var_set",
          name: "c",
          value: { kind: "binary", op: "/", left: { kind: "number", value: 9 }, right: { kind: "number", value: 0 } },
        },
        {
          id: "v_mod",
          type: "var_set",
          name: "d",
          value: { kind: "binary", op: "%", left: { kind: "number", value: 45 }, right: { kind: "number", value: 6 } },
        },
        {
          id: "v_and",
          type: "var_set",
          name: "e",
          value: { kind: "binary", op: "&&", left: { kind: "number", value: 2 }, right: { kind: "number", value: 5 } },
        },
        {
          id: "v_or",
          type: "var_set",
          name: "f",
          value: { kind: "binary", op: "||", left: { kind: "number", value: 0 }, right: { kind: "number", value: 3 } },
        },
      ],
    };
    const res = compileBlocksTo8051(prog, ctx);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    verifyIntelHexChecksums(res.hex);
    // 确认没有遗留的错误字节序列 C0 C0 E0 (双 PUSH ACC)
    const flat = res.hex
      .trim()
      .split("\n")
      .slice(0, -1)
      .map((l) => l.slice(9, -2))
      .join("");
    expect(flat.includes("C0E0C0E0")).toBe(false);
    // 确认 MUL AB (A4) 与 DIV AB (84) 存在
    expect(flat.includes("A4")).toBe(true);
    expect(flat.includes("84")).toBe(true);
    // 确认生成 C 中 LCD 初始化发生在 while (1) 之前
    const c = generateBlockC(prog, ctx);
    const initPos = c.code.indexOf("pulse_lcd_init();");
    const loopPos = c.code.indexOf("while (1)");
    expect(initPos).toBeGreaterThan(-1);
    expect(initPos).toBeLessThan(loopPos);
  });

  it("compiles subroutines, 8x8 led matrix and 4x4 matrix keypad to valid 8051 HEX", () => {
    const ctx = extractBoardBlockContext(BOARD_PRESETS["classic-stc89c52"], null);
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Fn Matrix Keypad",
      functions: [
        {
          id: "fn1",
          name: "draw_row",
          body: [
            {
              id: "mr",
              type: "led_matrix_row",
              deviceId: "matrix",
              row: { kind: "number", value: 1 },
              pattern: { kind: "number", value: 0x55, hex: true },
            },
          ],
        },
      ],
      setup: [],
      loop: [
        { id: "cf", type: "call_func", funcName: "draw_row" },
        { id: "kp", type: "var_set", name: "k", value: { kind: "keypad_scan", deviceId: "keypad" } },
      ],
    };
    const res = compileBlocksTo8051(prog, ctx);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    verifyIntelHexChecksums(res.hex);
    expect(res.varAddrs.get("k")).toBe(0x30);
  });

  it("compiles for_range (asc/desc/255), break/continue, lcd1602_print_expr and passive buzzer", () => {
    const ctx = extractBoardBlockContext(BOARD_PRESETS["classic-stc89c52"], null);
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Stage 1 8051",
      setup: [{ id: "bad_c", type: "continue_loop" }],
      loop: [
        {
          id: "fa",
          type: "for_range",
          varName: "i",
          from: 254,
          to: 255,
          step: 1,
          body: [
            {
              id: "le",
              type: "lcd1602_print_expr",
              deviceId: "lcd",
              row: 0,
              col: 0,
              label: "I=",
              value: { kind: "var", name: "i" },
            },
          ],
        },
        {
          id: "fd",
          type: "for_range",
          varName: "j",
          from: 5,
          to: 0,
          step: 1,
          body: [
            {
              id: "ifb",
              type: "if_else",
              cond: { kind: "binary", op: "==", left: { kind: "var", name: "j" }, right: { kind: "number", value: 2 } },
              thenBody: [{ id: "b1", type: "break_loop" }],
              elseBody: [{ id: "c1", type: "continue_loop" }],
            },
          ],
        },
        { id: "bz1", type: "buzzer_beep", deviceId: "buzzer", freqHz: 1000, durationMs: 50 },
        { id: "bz2", type: "buzzer_beep", deviceId: "buzzer", freqHz: 2000, durationMs: 120 },
      ],
    };
    const res = compileBlocksTo8051(prog, ctx);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    verifyIntelHexChecksums(res.hex);
    expect(res.warnings.some((w) => w.includes("continue"))).toBe(true);
    // 确保无源蜂鸣器参数已按不同频率/时长编码进字节码（不再固定常量）
    const flat = res.hex
      .trim()
      .split("\n")
      .slice(0, -1)
      .map((l) => l.slice(9, -2))
      .join("");
    // 1000Hz @ 11.0592MHz/12T -> halfLoop=230 (0xE6), toggles=100 (0x0064)
    expect(flat.includes("7DE67E007F64")).toBe(true);
    // 2000Hz @ 11.0592MHz/12T -> halfLoop=115 (0x73), toggles=480 (0x01E0)
    expect(flat.includes("7D737E017FE0")).toBe(true);
    // _buzzer_beep 使用 MOV R4, 0x05 (AC 05) 而非错误操作码 AD 05
    expect(flat.includes("AC05DCFE")).toBe(true);
  });

  it("compiles DS18B20 and AT24C02 sensor programs to valid 8051 HEX", () => {
    const ctx = extractBoardBlockContext(BOARD_PRESETS["sensor-lab"], null);
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Sensors 8051",
      setup: [
        {
          id: "w1",
          type: "at24c02_write",
          deviceId: "eeprom",
          addr: { kind: "number", value: 0 },
          value: { kind: "number", value: 7 },
        },
      ],
      loop: [
        {
          id: "t1",
          type: "var_set",
          name: "temp",
          value: { kind: "ds18b20_read_c", deviceId: "ds18b20" },
        },
        {
          id: "r1",
          type: "var_set",
          name: "boots",
          value: { kind: "at24c02_read", deviceId: "eeprom", addr: { kind: "number", value: 0 } },
        },
      ],
    };
    const res = compileBlocksTo8051(prog, ctx);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    verifyIntelHexChecksums(res.hex);
    expect(res.varAddrs.has("temp")).toBe(true);
    expect(res.varAddrs.has("boots")).toBe(true);
  });

  it("compiles DS1302 RTC and rotary encoder directly to valid 8051 Intel HEX", () => {
    const ctx = extractBoardBlockContext(BOARD_PRESETS["sensor-lab"], null);
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "RTC & Encoder 8051",
      setup: [
        {
          id: "s1",
          type: "ds1302_set_time",
          deviceId: "ds1302",
          hour: { kind: "number", value: 18 },
          minute: { kind: "number", value: 30 },
          second: { kind: "number", value: 45 },
        },
      ],
      loop: [
        { id: "r1", type: "var_set", name: "hh", value: { kind: "ds1302_read", deviceId: "ds1302", field: "hour" } },
        { id: "r2", type: "var_set", name: "mm", value: { kind: "ds1302_read", deviceId: "ds1302", field: "minute" } },
        { id: "r3", type: "var_set", name: "ss", value: { kind: "ds1302_read", deviceId: "ds1302", field: "second" } },
        { id: "e1", type: "var_set", name: "dir", value: { kind: "encoder_step", deviceId: "encoder" } },
        { id: "b1", type: "var_set", name: "btn", value: { kind: "encoder_button", deviceId: "encoder" } },
      ],
    };
    const res = compileBlocksTo8051(prog, ctx);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    verifyIntelHexChecksums(res.hex);
    expect(res.varAddrs.has("hh")).toBe(true);
    expect(res.varAddrs.has("dir")).toBe(true);
    expect(res.varAddrs.has("btn")).toBe(true);
    // Verify MOV B, #10 + DIV AB (0x75 0xF0 0x0A 0x84) and MOV B, #10 + MUL AB (0x75 0xF0 0x0A 0xA4)
    const bytes = parseIntelHexBytes(res.hex);
    expect(containsSequence(bytes, [0x75, 0xf0, 0x0a, 0x84])).toBe(true);
    expect(containsSequence(bytes, [0x75, 0xf0, 0x0a, 0xa4])).toBe(true);
    // Verify IRAM_ENC_PREV init (MOV 0x2F, #0x01)
    expect(containsSequence(bytes, [0x75, 0x2f, 0x01])).toBe(true);
  });

  it("emits clear warnings and valid HEX when 32-bit blocks are compiled for 8051", () => {
    const ctx = extractBoardBlockContext(BOARD_PRESETS["minimal-led"], null);
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Fallback 8051",
      setup: [{ id: "o0", type: "oled_clear", deviceId: "oled" }],
      loop: [
        { id: "v0", type: "var_set", name: "a", value: { kind: "adc_read", deviceId: "pot" } },
        {
          id: "w1",
          type: "ws2812_set_all",
          deviceId: "ws2812",
          r: { kind: "number", value: 1 },
          g: { kind: "number", value: 2 },
          b: { kind: "number", value: 3 },
        },
      ],
    };
    const res = compileBlocksTo8051(prog, ctx);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    verifyIntelHexChecksums(res.hex);
    expect(res.warnings.some((w) => w.includes("ADC"))).toBe(true);
    expect(res.warnings.some((w) => w.includes("oled_clear"))).toBe(true);
    expect(res.warnings.some((w) => w.includes("ws2812_set_all"))).toBe(true);
  });

  it("emits clear warnings and valid HEX when TFT LCD blocks are compiled for 8051", () => {
    const ctx = extractBoardBlockContext(BOARD_PRESETS["minimal-led"], null);
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "TFT Fallback 8051",
      setup: [{ id: "t0", type: "tft_clear", deviceId: "tft", color: 0x0843 }],
      loop: [
        {
          id: "t1",
          type: "tft_fill_rect",
          deviceId: "tft",
          x: { kind: "number", value: 0 },
          y: { kind: "number", value: 0 },
          w: { kind: "number", value: 40 },
          h: { kind: "number", value: 20 },
          color: 0x07ff,
        },
        { id: "t2", type: "tft_print", deviceId: "tft", x: 4, y: 4, text: "HI", color: 0xffff, bg: 0, scale: 1 },
        { id: "t3", type: "tft_print_expr", deviceId: "tft", x: 4, y: 16, label: "V=", value: { kind: "number", value: 7 }, color: 0xffe0, bg: 0, scale: 1 },
      ],
    };
    const res = compileBlocksTo8051(prog, ctx);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    verifyIntelHexChecksums(res.hex);
    expect(res.warnings.some((w) => w.includes("tft_clear"))).toBe(true);
    expect(res.warnings.some((w) => w.includes("tft_fill_rect"))).toBe(true);
    expect(res.warnings.some((w) => w.includes("tft_print"))).toBe(true);
    expect(res.warnings.some((w) => w.includes("tft_print_expr"))).toBe(true);
  });

  it("skips disabled blocks without emitting warnings or helper code", () => {
    const ctx = extractBoardBlockContext(BOARD_PRESETS["minimal-led"], null);
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Disabled 8051",
      setup: [
        { id: "d0", type: "tft_clear", deviceId: "tft", color: 0, disabled: true },
        { id: "d1", type: "uart_print", text: "SKIP", newline: true, disabled: true },
      ],
      loop: [{ id: "d2", type: "pin_toggle", pin: "P1.0" }],
    };
    const gen = generateBlockC(prog, ctx);
    const res = compileBlocksTo8051(prog, ctx, gen.blockIdToLine, gen.fileName);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    verifyIntelHexChecksums(res.hex);
    expect(res.warnings).toHaveLength(0);
    expect(res.romBytes).toBeGreaterThan(0);
    expect(res.cdb).toContain(gen.fileName);
    const d0Line = gen.blockIdToLine.get("d0");
    const d1Line = gen.blockIdToLine.get("d1");
    const d2Line = gen.blockIdToLine.get("d2");
    if (d0Line !== undefined) expect(res.cdb).not.toContain(`$${d0Line}$`);
    if (d1Line !== undefined) expect(res.cdb).not.toContain(`$${d1Line}$`);
    expect(d2Line).toBeDefined();
    expect(res.cdb).toContain(`$${d2Line}$`);
  });

  it("warns gracefully for ws2812_set_pixel, ws2812_show and tft_touch on 8051", () => {
    const ctx = extractBoardBlockContext(BOARD_PRESETS["minimal-led"], null);
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "WsTouch 8051 Fallback",
      setup: [],
      loop: [
        {
          id: "t0",
          type: "var_set",
          name: "tx",
          value: { kind: "tft_touch", deviceId: "tft", field: "x" },
        },
        {
          id: "w1",
          type: "ws2812_set_pixel",
          deviceId: "ws",
          index: { kind: "number", value: 0 },
          r: { kind: "number", value: 10 },
          g: { kind: "number", value: 20 },
          b: { kind: "number", value: 30 },
        },
        { id: "w2", type: "ws2812_show", deviceId: "ws" },
      ],
    };
    const res = compileBlocksTo8051(prog, ctx);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    verifyIntelHexChecksums(res.hex);
    expect(res.warnings.some((w) => w.includes("TFT 电容触摸"))).toBe(true);
    expect(res.warnings.some((w) => w.includes("ws2812_set_pixel"))).toBe(true);
    expect(res.warnings.some((w) => w.includes("ws2812_show"))).toBe(true);
  });

  it("compiles buzzer_note, led_array_pattern, and led_matrix_bitmap to valid Intel HEX", () => {
    const kidsCtx = extractBoardBlockContext(BOARD_PRESETS["kids-starter-board"], null);
    const pianoTpl = BLOCK_TEMPLATES.find((t) => t.id === "kids-twinkle-piano");
    expect(pianoTpl).toBeDefined();
    if (pianoTpl) {
      const res = compileBlocksTo8051(pianoTpl.build(kidsCtx), kidsCtx);
      expect(res.ok).toBe(true);
      if (res.ok) {
        verifyIntelHexChecksums(res.hex);
        expect(res.warnings).toHaveLength(0);
      }
    }

    const dispCtx = extractBoardBlockContext(BOARD_PRESETS["display-lab"], null);
    const faceTpl = BLOCK_TEMPLATES.find((t) => t.id === "kids-matrix-face");
    expect(faceTpl).toBeDefined();
    if (faceTpl) {
      const res = compileBlocksTo8051(faceTpl.build(dispCtx), dispCtx);
      expect(res.ok).toBe(true);
      if (res.ok) {
        verifyIntelHexChecksums(res.hex);
        expect(res.warnings).toHaveLength(0);
      }
    }
  });

  it("compiles random_range, map_range, and wait_until to valid Intel HEX", () => {
    const kidsCtx = extractBoardBlockContext(BOARD_PRESETS["kids-starter-board"], null);
    const diceTpl = BLOCK_TEMPLATES.find((t) => t.id === "kids-dice-game");
    expect(diceTpl).toBeDefined();
    if (!diceTpl) return;
    const prog = diceTpl.build(kidsCtx);
    prog.loop.push({
      id: "m1",
      type: "var_set",
      name: "scaled",
      value: {
        kind: "map_range",
        value: { kind: "var", name: "dice" },
        inMin: 1,
        inMax: 6,
        outMin: 10,
        outMax: 250,
      },
    });
    const res = compileBlocksTo8051(prog, kidsCtx);
    expect(res.ok).toBe(true);
    if (res.ok) {
      verifyIntelHexChecksums(res.hex);
      expect(res.warnings).toHaveLength(0);
      expect(res.varAddrs.has("dice")).toBe(true);
      expect(res.varAddrs.has("scaled")).toBe(true);
    }
  });

  it("supports 16-bit signed variables, negative numbers, >255 values, and signed for_range", () => {
    const ctx = extractBoardBlockContext(BOARD_PRESETS["kids-starter-board"], null);
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Signed16",
      setup: [
        { id: "v1", type: "var_set", name: "score", value: { kind: "number", value: 1000 } },
        { id: "v2", type: "var_set", name: "neg", value: { kind: "number", value: -25 } },
        { id: "vc", type: "var_change", name: "score", delta: -10 },
      ],
      loop: [
        {
          id: "fr",
          type: "for_range",
          varName: "i",
          from: -3,
          to: 5,
          step: 1,
          body: [
            {
              id: "if1",
              type: "if_else",
              cond: {
                kind: "binary",
                op: "<",
                left: { kind: "var", name: "neg" },
                right: { kind: "var", name: "score" },
              },
              thenBody: [
                { id: "s4", type: "seven_seg_show", deviceId: "seg4", value: { kind: "var", name: "score" } },
                { id: "lp", type: "lcd1602_print_expr", deviceId: "lcd", row: 0, col: 0, label: "V=", value: { kind: "var", name: "neg" } },
                { id: "up", type: "uart_print_expr", label: "S=", value: { kind: "var", name: "score" }, newline: true },
              ],
              elseBody: [],
            },
          ],
        },
        {
          id: "vm",
          type: "var_set",
          name: "q",
          value: { kind: "binary", op: "/", left: { kind: "number", value: -120 }, right: { kind: "number", value: 10 } },
        },
        {
          id: "vp",
          type: "var_set",
          name: "p",
          value: { kind: "binary", op: "*", left: { kind: "number", value: 25 }, right: { kind: "number", value: 40 } },
        },
      ],
    };
    const res = compileBlocksTo8051(prog, ctx);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    verifyIntelHexChecksums(res.hex);
    expect(res.warnings).toHaveLength(0);
    // 2-byte stride for 16-bit variables (sorted alphabetically: i, neg, p, q, score)
    expect(res.varAddrs.get("i")).toBe(0x30);
    expect(res.varAddrs.get("neg")).toBe(0x32);
    expect(res.varAddrs.get("p")).toBe(0x34);
    expect(res.varAddrs.get("q")).toBe(0x36);
    expect(res.varAddrs.get("score")).toBe(0x38);

    // 8051 C generator also uses int16_t
    const c = generateBlockC(prog, ctx);
    expect(c.code).toContain("static int16_t g_score = 0;");
    expect(c.code).toContain("(-25)");
    expect(c.code).toContain("pulse_uart_print_i16(");
    expect(c.code).toContain("pulse_lcd_print_i16(");
    expect(c.code).toContain("for (f_0 = -3; f_0 <= 5; f_0 += 1)");
  });
});
