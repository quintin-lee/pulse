import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildEmbedUrl } from "./index.js";

describe("buildEmbedUrl", () => {
  it("builds an absolute embed URL with optional params", () => {
    const url = buildEmbedUrl("https://pulse.example.com/", {
      board: "classic-stc89c52",
      example: "blink-led",
      autorun: true,
      hideDebug: false,
      hideToolbar: true,
      mode: "kids",
    });
    const parsed = new URL(url);
    assert.equal(parsed.origin, "https://pulse.example.com");
    assert.equal(parsed.searchParams.get("embed"), "1");
    assert.equal(parsed.searchParams.get("board"), "classic-stc89c52");
    assert.equal(parsed.searchParams.get("example"), "blink-led");
    assert.equal(parsed.searchParams.get("autorun"), "1");
    assert.equal(parsed.searchParams.get("hideDebug"), "0");
    assert.equal(parsed.searchParams.get("hideToolbar"), "1");
    assert.equal(parsed.searchParams.get("mode"), "kids");
  });

  it("preserves relative paths, existing query params, and hash", () => {
    const url = buildEmbedUrl("/sim/?lang=zh#top", {
      board: "  stm32f407-explorer  ",
      hideDebug: true,
    });
    assert.equal(
      url,
      "/sim/?lang=zh&embed=1&board=stm32f407-explorer&hideDebug=1#top",
    );
  });

  it("omits empty optional parameters", () => {
    const url = buildEmbedUrl("https://pulse.example.com/app", {
      board: "   ",
      example: "",
      autorun: false,
      hideToolbar: false,
    });
    assert.equal(url, "https://pulse.example.com/app?embed=1");
  });
});
