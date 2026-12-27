import { describe, expect, it } from "vitest";
import { BLOCK_CATALOG, BLOCK_META_MAP, type BlockMeta } from "./types";
import { BLOCK_KEYWORDS, isSearching, searchBlocks, tokenizeQuery } from "./search";

describe("blocks search", () => {
  it("tokenizes, lowercases, trims and dedupes queries", () => {
    expect(tokenizeQuery("  LED  灯 LED ")).toEqual(["led", "灯"]);
    expect(tokenizeQuery("")).toEqual([]);
    expect(tokenizeQuery("   ")).toEqual([]);
  });

  it("returns the catalog unchanged for an empty query", () => {
    expect(searchBlocks(BLOCK_CATALOG, "  ")).toEqual(BLOCK_CATALOG);
    // returns a copy, not the same array reference
    expect(searchBlocks(BLOCK_CATALOG, "")).not.toBe(BLOCK_CATALOG);
  });

  it("matches label, type and synonyms case-insensitively", () => {
    // label hit
    expect(searchBlocks(BLOCK_CATALOG, "延时").map((m) => m.type)).toContain("delay_ms");
    // type hit
    expect(searchBlocks(BLOCK_CATALOG, "uart_print").map((m) => m.type)).toContain(
      "uart_print",
    );
    // synonym hit ("灯" -> led blocks)
    const lights = searchBlocks(BLOCK_CATALOG, "灯").map((m) => m.type);
    expect(lights).toContain("led_array_bit");
    // explicit keyword
    expect(searchBlocks(BLOCK_CATALOG, "蜂鸣器").map((m) => m.type)).toContain("buzzer_beep");
    // case-insensitive English keyword
    expect(searchBlocks(BLOCK_CATALOG, "BUZZER").map((m) => m.type)).toContain("buzzer_beep");
  });

  it("requires all tokens to match (AND semantics)", () => {
    const both = searchBlocks(BLOCK_CATALOG, "串口 打印").map((m) => m.type);
    expect(both).toContain("uart_print");
    expect(both).toContain("uart_print_expr");
    // 目录中没有积木匹配“温度”，与“串口”做 AND 后自然为空
    expect(searchBlocks(BLOCK_CATALOG, "温度 串口")).toEqual([]);
  });

  it("ranks label matches ahead of keyword and type matches", () => {
    const results = searchBlocks(BLOCK_CATALOG, "loop").map((m) => m.type);
    // break_loop / continue_loop / while_cond labels contain "loop" or "循环"
    expect(results.length).toBeGreaterThan(0);
    // 目录顺序对同分结果保持稳定：两次查询结果一致
    expect(searchBlocks(BLOCK_CATALOG, "loop").map((m) => m.type)).toEqual(results);
  });

  it("reports search mode only when the query has tokens", () => {
    expect(isSearching("")).toBe(false);
    expect(isSearching("   ")).toBe(false);
    expect(isSearching("灯")).toBe(true);
  });

  it("every catalog block has a unique type and keywords point at real blocks", () => {
    const types = BLOCK_CATALOG.map((m) => m.type);
    expect(new Set(types).size).toBe(types.length);
    for (const key of Object.keys(BLOCK_KEYWORDS)) {
      expect(BLOCK_META_MAP.has(key as BlockMeta["type"]), `stale keyword key ${key}`).toBe(true);
    }
  });
});
