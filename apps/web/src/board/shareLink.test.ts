import { describe, expect, it } from "vitest";
import { setProgramBlocksLocked } from "../blocks/treeOps";
import { BLOCK_PROGRAM_SCHEMA, type BlockProgram } from "../blocks/types";
import {
  buildShareUrl,
  decodeSharePayload,
  encodeSharePayload,
  renderQrSvg,
} from "./shareLink";

const SAMPLE_PROGRAM: BlockProgram = {
  schema: BLOCK_PROGRAM_SCHEMA,
  name: "闪烁小星星",
  setup: [
    {
      id: "s1",
      type: "led_array_pattern",
      deviceId: "led",
      mask: 0x55,
      locked: true,
    },
  ],
  loop: [
    {
      id: "l1",
      type: "repeat",
      times: 3,
      locked: true,
      body: [
        {
          id: "l2",
          type: "buzzer_note",
          deviceId: "buzzer",
          note: "C5",
          beatMs: 250,
        },
      ],
    },
  ],
};

describe("shareLink", () => {
  it("round-trips program payload including locked flags and CJK names", async () => {
    const token = await encodeSharePayload({
      v: 1,
      boardId: "kids-starter-board",
      mode: "kids",
      program: SAMPLE_PROGRAM,
    });
    expect(token.startsWith("z.") || token.startsWith("u.")).toBe(true);
    const url = buildShareUrl("https://pulse.example.com/app/", token, "kids");
    expect(url).toContain("mode=kids");
    expect(url).toContain(`#share=${token}`);

    const decoded = await decodeSharePayload(`#share=${token}`);
    expect(decoded).not.toBeNull();
    expect(decoded?.v).toBe(1);
    expect(decoded?.boardId).toBe("kids-starter-board");
    expect(decoded?.mode).toBe("kids");
    expect(decoded?.program.name).toBe("闪烁小星星");
    expect(decoded?.program.setup[0].locked).toBe(true);
    expect(decoded?.program.loop[0].locked).toBe(true);
    if (decoded?.program.loop[0].type === "repeat") {
      expect(decoded.program.loop[0].body[0].locked).toBeUndefined();
    }
  });

  it("supports locking full program skeleton before sharing", async () => {
    const unlocked: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "填空模板",
      setup: [],
      loop: [{ id: "d1", type: "delay_ms", ms: 200 }],
    };
    const locked = setProgramBlocksLocked(unlocked, true);
    const token = await encodeSharePayload({
      v: 1,
      boardId: "kids-starter-board",
      program: locked,
    });
    const decoded = await decodeSharePayload(token);
    expect(decoded?.program.loop[0].locked).toBe(true);
  });

  it("rejects tampered, malformed, or invalid-schema tokens", async () => {
    expect(await decodeSharePayload("")).toBeNull();
    expect(await decodeSharePayload("#share=badprefix.abc")).toBeNull();
    expect(await decodeSharePayload("#share=z.not-valid-deflate!!!")).toBeNull();

    const toB64Url = (s: string) => {
      const bytes = new TextEncoder().encode(s);
      let bin = "";
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    };

    const wrongVersion = toB64Url(JSON.stringify({ v: 2, boardId: "a", program: SAMPLE_PROGRAM }));
    expect(await decodeSharePayload(`u.${wrongVersion}`)).toBeNull();

    const badProg = toB64Url(JSON.stringify({ v: 1, boardId: "a", program: { schema: "wrong" } }));
    expect(await decodeSharePayload(`u.${badProg}`)).toBeNull();
  });

  it("renders valid offline SVG QR code and gracefully falls back on oversized payloads", () => {
    const small = renderQrSvg("https://pulse.example.com/?mode=kids#share=z.abc123", 200);
    expect(small.ok).toBe(true);
    if (small.ok) {
      expect(small.svg).toContain("<svg ");
      expect(small.svg).toContain("<path ");
      expect(small.svg).toContain('width="200"');
      expect(small.version).toBeGreaterThanOrEqual(1);
      expect(small.version).toBeLessThanOrEqual(14);
      expect(small.size).toBe(17 + small.version * 4);
    }

    const huge = renderQrSvg("x".repeat(600), 200);
    expect(huge.ok).toBe(false);
    if (!huge.ok) {
      expect(huge.reason).toContain("二维码");
    }
  });
});
