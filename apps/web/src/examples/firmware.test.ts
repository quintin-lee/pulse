import { describe, expect, it } from "vitest";
import { decodeExampleBinHex, EXAMPLE_FIRMWARE, loadExamplePayload } from "./firmware";

describe("examples/firmware lazy loader", () => {
  it("keeps all 22 example metadata entries unique and valid", () => {
    expect(EXAMPLE_FIRMWARE).toHaveLength(22);
    const ids = new Set(EXAMPLE_FIRMWARE.map((e) => e.id));
    expect(ids.size).toBe(EXAMPLE_FIRMWARE.length);
  });

  it("decodes whitespace-separated raw binary hex tokens", () => {
    expect(decodeExampleBinHex("00 10  00 20\nFF")).toEqual(
      new Uint8Array([0x00, 0x10, 0x00, 0x20, 0xff]),
    );
  });

  it("lazily loads firmware, C source, and debug info for all examples", async () => {
    for (const ex of EXAMPLE_FIRMWARE) {
      const payload = await loadExamplePayload(ex);
      expect(payload.sourceCode.length).toBeGreaterThan(20);
      if (ex.format === "bin") {
        expect(payload.binHex?.trim().length).toBeGreaterThan(10);
      } else {
        expect(payload.hexText.trim().length).toBeGreaterThan(10);
        expect(payload.cdbText.trim().length).toBeGreaterThan(10);
      }
    }
  });
});
