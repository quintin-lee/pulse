import { describe, expect, it } from "vitest";
import {
  parseCallStackTsv,
  parseLocalsTsv,
  parseSdccDiagnostics,
  tokenizeCSource,
  watchVarReadSpace,
} from "./cSyntax";

describe("cSyntax tokenizer and SDCC diagnostics", () => {
  it("tokenizes preprocessor, comments, keywords, SFR words, and strings", () => {
    const src = [
      "#include <8052.h>",
      "/* block",
      "   comment */",
      "void main(void) {",
      '  P1 = 0x55; // "not string"',
      '  const char *s = "ok";',
      "}",
    ].join("\n");

    const lines = tokenizeCSource(src);
    expect(lines).toHaveLength(7);
    expect(lines[0]).toEqual([{ kind: "preproc", text: "#include <8052.h>" }]);
    expect(lines[1][0].kind).toBe("comment");
    expect(lines[2][0].kind).toBe("comment");
    expect(lines[3].some((t) => t.kind === "keyword" && t.text === "void")).toBe(true);
    expect(lines[4].some((t) => t.kind === "sfrType" && t.text === "P1")).toBe(true);
    expect(lines[4].some((t) => t.kind === "number" && t.text === "0x55")).toBe(true);
    expect(lines[4].some((t) => t.kind === "comment")).toBe(true);
    expect(lines[5].some((t) => t.kind === "string" && t.text === '"ok"')).toBe(true);
  });

  it("parses SDCC error and warning lines", () => {
    const log = [
      "/tmp/pulse/blink.c:14: syntax error: token -> ';' ; column 10",
      "src\\uart.c:27: warning 85: in function foo unreferenced function argument : 'x'",
      "blink.c:31: error 20: Undefined identifier 'P9'",
      "unrelated linker line",
    ].join("\n");

    expect(parseSdccDiagnostics(log)).toEqual([
      {
        file: "blink.c",
        line: 14,
        severity: "error",
        message: "token -> ';' ; column 10",
      },
      {
        file: "uart.c",
        line: 27,
        severity: "warning",
        message: "in function foo unreferenced function argument : 'x'",
      },
      {
        file: "blink.c",
        line: 31,
        severity: "error",
        message: "Undefined identifier 'P9'",
      },
    ]);
  });

  it("parses arm-none-eabi-gcc and riscv32-gcc diagnostics with column numbers", () => {
    const log = [
      "/tmp/src/main.c:18:5: error: 'GPIOC' undeclared (first use in this function)",
      "src/app.c:42:11: warning: unused variable 'tmp' [-Wunused-variable]",
      "main.c:3:10: fatal error: missing.h: No such file or directory",
    ].join("\n");

    expect(parseSdccDiagnostics(log)).toEqual([
      {
        file: "main.c",
        line: 18,
        severity: "error",
        message: "'GPIOC' undeclared (first use in this function)",
      },
      {
        file: "app.c",
        line: 42,
        severity: "warning",
        message: "unused variable 'tmp' [-Wunused-variable]",
      },
      {
        file: "main.c",
        line: 3,
        severity: "error",
        message: "missing.h: No such file or directory",
      },
    ]);
  });

  it("maps 8051 and 32-bit Watch memory spaces cleanly", () => {
    expect(watchVarReadSpace("rom")).toBe(0);
    expect(watchVarReadSpace("xram")).toBe(1);
    expect(watchVarReadSpace("iram")).toBe(1);
    expect(watchVarReadSpace("sram")).toBe(2);
    expect(watchVarReadSpace("flash")).toBe(2);
    expect(watchVarReadSpace("mmio")).toBe(2);
  });

  it("parses call stack and frame locals TSV", () => {
    const frames = parseCallStackTsv(
      "08000112\t20004FF0\tworker\t18\tsrc/main.c\t42\n08000040\t20004FFC\tmain\t12\tsrc/main.c\t15\n",
    );
    expect(frames).toEqual([
      { pc: 0x08000112, sp: 0x20004ff0, func: "worker", offset: 18, file: "src/main.c", line: 42 },
      { pc: 0x08000040, sp: 0x20004ffc, func: "main", offset: 12, file: "src/main.c", line: 15 },
    ]);

    const locals = parseLocalsTsv(
      "count\treg:[r6,r7]\t2\t1234\t0\narg\tr0\t4\t\t1\n",
    );
    expect(locals).toEqual([
      { name: "count", location: "reg:[r6,r7]", size: 2, value: 0x1234, isParam: false },
      { name: "arg", location: "r0", size: 4, value: null, isParam: true },
    ]);
  });
});
