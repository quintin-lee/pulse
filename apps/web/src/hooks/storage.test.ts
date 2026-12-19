import { describe, expect, it } from "vitest";
import { parseCdbMaps } from "./storage";

describe("parseCdbMaps", () => {
  it("parses SDCC L:C$ records and retains the lowest ROM address per source line", () => {
    const cdb = [
      "M:main",
      "F:G$counter$0$0({2}SI:S),D,0,0",
      "L:C$main.c$12$1$1:004A",
      "L:C$main.c$12$1$1:0040",
      "L:C$main.c$15$1$1:0052",
      "L:C$uart.c$8$0$0:0080",
      "L:C$broken:nothex",
      "L:A$main$10:0020",
    ].join("\n");

    const { validLines, lineToAddr, addrToLoc } = parseCdbMaps(cdb);

    expect(Array.from(validLines.get("main.c") ?? [])).toEqual([12, 15]);
    expect(Array.from(validLines.get("uart.c") ?? [])).toEqual([8]);
    expect(lineToAddr.get("main.c")?.get(12)).toBe(0x0040);
    expect(lineToAddr.get("main.c")?.get(15)).toBe(0x0052);
    expect(addrToLoc.get(0x004a)).toEqual({ file: "main.c", line: 12 });
    expect(addrToLoc.get(0x0080)).toEqual({ file: "uart.c", line: 8 });
  });
});
