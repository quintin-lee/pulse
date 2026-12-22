import { describe, expect, it } from "vitest";
import { FIT_SCALE, parseCdbMaps, resolveEmbedConfig, resolveInitialUiMode } from "./storage";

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

describe("resolveInitialUiMode", () => {
  it("prioritizes URL mode query parameter over stored value", () => {
    expect(resolveInitialUiMode("?mode=kids", "pro")).toBe("kids");
    expect(resolveInitialUiMode("?mode=classroom", null)).toBe("kids");
    expect(resolveInitialUiMode("?mode=pro", "kids")).toBe("pro");
    expect(resolveInitialUiMode("?mode=expert", "kids")).toBe("pro");
  });

  it("falls back to localStorage and defaults invalid values to pro", () => {
    expect(resolveInitialUiMode("", "kids")).toBe("kids");
    expect(resolveInitialUiMode("", "pro")).toBe("pro");
    expect(resolveInitialUiMode("?mode=unknown", "kids")).toBe("kids");
    expect(resolveInitialUiMode("?mode=unknown", "weird")).toBe("pro");
    expect(resolveInitialUiMode("", null)).toBe("pro");
  });
});

describe("resolveEmbedConfig", () => {
  it("disables embed features when ?embed is absent or false", () => {
    expect(resolveEmbedConfig("")).toEqual({
      enabled: false,
      board: undefined,
      example: undefined,
      autorun: false,
      hideDebug: false,
      hideToolbar: false,
    });
    expect(resolveEmbedConfig("?embed=0&hideDebug=1&hideToolbar=1")).toEqual({
      enabled: false,
      board: undefined,
      example: undefined,
      autorun: false,
      hideDebug: false,
      hideToolbar: false,
    });
  });

  it("parses compact embed defaults and explicit overrides", () => {
    expect(resolveEmbedConfig("?embed=1")).toEqual({
      enabled: true,
      board: undefined,
      example: undefined,
      autorun: false,
      hideDebug: true,
      hideToolbar: false,
    });
    expect(
      resolveEmbedConfig(
        "?embed=true&board=stm32f407-explorer&example=blink-led&autorun=1&hideDebug=0&hideToolbar=1",
      ),
    ).toEqual({
      enabled: true,
      board: "stm32f407-explorer",
      example: "blink-led",
      autorun: true,
      hideDebug: false,
      hideToolbar: true,
    });
  });

  it("trims empty board/example params and handles malformed input", () => {
    expect(resolveEmbedConfig("?embed=1&board=%20%20&example=")).toEqual({
      enabled: true,
      board: undefined,
      example: undefined,
      autorun: false,
      hideDebug: true,
      hideToolbar: false,
    });
    expect(resolveEmbedConfig("?embed=1&hideDebug=false")).toMatchObject({
      enabled: true,
      hideDebug: false,
    });
  });
});

describe("fit zoom limits", () => {
  it("allows small boards to scale beyond 200%", () => {
    expect(FIT_SCALE.max).toBeGreaterThanOrEqual(4);
  });
});
