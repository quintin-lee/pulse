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
});
