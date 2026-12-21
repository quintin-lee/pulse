import { validateBlockProgram } from "../blocks/treeOps";
import type { BlockProgram } from "../blocks/types";

export interface SharePayload {
  v: 1;
  boardId: string;
  mode?: "kids" | "pro";
  program: BlockProgram;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  const b64 = btoa(bin);
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(token: string): Uint8Array | null {
  if (!/^[A-Za-z0-9\-_]*$/.test(token)) return null;
  const padLen = (4 - (token.length % 4)) % 4;
  const b64 = token.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(padLen);
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function deflateRaw(input: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === "undefined") return null;
  try {
    const cs = new CompressionStream("deflate-raw");
    const writer = cs.writable.getWriter();
    const copy = new Uint8Array(input.byteLength);
    copy.set(input);
    void writer.write(copy);
    void writer.close();
    const buf = await new Response(cs.readable).arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

async function inflateRaw(input: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === "undefined") return null;
  try {
    const ds = new DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    const copy = new Uint8Array(input.byteLength);
    copy.set(input);
    void writer.write(copy);
    void writer.close();
    const buf = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

export async function encodeSharePayload(payload: SharePayload): Promise<string> {
  const json = JSON.stringify(payload);
  const raw = new TextEncoder().encode(json);
  const compressed = await deflateRaw(raw);
  if (compressed && compressed.length < raw.length) {
    return `z.${bytesToBase64Url(compressed)}`;
  }
  return `u.${bytesToBase64Url(raw)}`;
}

export async function decodeSharePayload(rawToken: string): Promise<SharePayload | null> {
  let token = rawToken.trim();
  if (token.startsWith("#share=")) token = token.slice("#share=".length);
  else if (token.startsWith("share=")) token = token.slice("share=".length);
  else if (token.startsWith("#")) token = token.slice(1);
  if (!token) return null;

  let jsonBytes: Uint8Array | null = null;
  if (token.startsWith("z.")) {
    const compressed = base64UrlToBytes(token.slice(2));
    if (!compressed) return null;
    jsonBytes = await inflateRaw(compressed);
  } else if (token.startsWith("u.")) {
    jsonBytes = base64UrlToBytes(token.slice(2));
  } else {
    return null;
  }
  if (!jsonBytes) return null;

  let parsed: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(jsonBytes);
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.v !== 1) return null;
  if (typeof obj.boardId !== "string" || !obj.boardId.trim()) return null;
  if (obj.mode !== undefined && obj.mode !== "kids" && obj.mode !== "pro") return null;
  const validated = validateBlockProgram(obj.program);
  if (!validated.ok) return null;
  return {
    v: 1,
    boardId: obj.boardId.trim(),
    ...(obj.mode ? { mode: obj.mode } : {}),
    program: validated.program,
  };
}

export function buildShareUrl(baseHref: string, token: string, mode?: "kids" | "pro"): string {
  const hashIdx = baseHref.indexOf("#");
  const withoutHash = hashIdx >= 0 ? baseHref.slice(0, hashIdx) : baseHref;
  try {
    const url = new URL(withoutHash);
    if (mode === "kids") url.searchParams.set("mode", "kids");
    else if (mode === "pro") url.searchParams.set("mode", "pro");
    url.hash = `share=${token}`;
    return url.toString();
  } catch {
    const sep = withoutHash.includes("?") ? "&" : "?";
    const modeQuery = mode ? `${sep}mode=${mode}` : "";
    return `${withoutHash}${modeQuery}#share=${token}`;
  }
}

// ---------- Self-contained QR Code Model 2 (Byte mode, EC Level L, V1..V14) ----------

interface QrVersionSpec {
  version: number;
  ecPerBlock: number;
  g1Blocks: number;
  g1Data: number;
  g2Blocks: number;
  g2Data: number;
  alignment: readonly number[];
}

// ISO/IEC 18004 Level L specifications for Versions 1..14
const QR_SPECS: readonly QrVersionSpec[] = [
  { version: 1, ecPerBlock: 7, g1Blocks: 1, g1Data: 19, g2Blocks: 0, g2Data: 0, alignment: [] },
  { version: 2, ecPerBlock: 10, g1Blocks: 1, g1Data: 34, g2Blocks: 0, g2Data: 0, alignment: [6, 18] },
  { version: 3, ecPerBlock: 15, g1Blocks: 1, g1Data: 55, g2Blocks: 0, g2Data: 0, alignment: [6, 22] },
  { version: 4, ecPerBlock: 20, g1Blocks: 1, g1Data: 80, g2Blocks: 0, g2Data: 0, alignment: [6, 26] },
  { version: 5, ecPerBlock: 26, g1Blocks: 1, g1Data: 108, g2Blocks: 0, g2Data: 0, alignment: [6, 30] },
  { version: 6, ecPerBlock: 18, g1Blocks: 2, g1Data: 68, g2Blocks: 0, g2Data: 0, alignment: [6, 34] },
  { version: 7, ecPerBlock: 20, g1Blocks: 2, g1Data: 78, g2Blocks: 0, g2Data: 0, alignment: [6, 22, 38] },
  { version: 8, ecPerBlock: 24, g1Blocks: 2, g1Data: 97, g2Blocks: 0, g2Data: 0, alignment: [6, 24, 42] },
  { version: 9, ecPerBlock: 30, g1Blocks: 2, g1Data: 116, g2Blocks: 0, g2Data: 0, alignment: [6, 26, 46] },
  { version: 10, ecPerBlock: 18, g1Blocks: 2, g1Data: 68, g2Blocks: 2, g2Data: 69, alignment: [6, 28, 50] },
  { version: 11, ecPerBlock: 20, g1Blocks: 4, g1Data: 81, g2Blocks: 0, g2Data: 0, alignment: [6, 30, 54] },
  { version: 12, ecPerBlock: 24, g1Blocks: 2, g1Data: 92, g2Blocks: 2, g2Data: 93, alignment: [6, 32, 58] },
  { version: 13, ecPerBlock: 26, g1Blocks: 4, g1Data: 107, g2Blocks: 0, g2Data: 0, alignment: [6, 34, 62] },
  { version: 14, ecPerBlock: 30, g1Blocks: 3, g1Data: 115, g2Blocks: 1, g2Data: 116, alignment: [6, 26, 46, 66] },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsComputeRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function appendBits(bits: number[], value: number, count: number): void {
  for (let i = count - 1; i >= 0; i--) {
    bits.push((value >>> i) & 1);
  }
}

function buildDataCodewords(bytes: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const totalData = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
  const countBits = spec.version <= 9 ? 8 : 16;
  const bits: number[] = [];
  // Byte mode indicator: 0100
  appendBits(bits, 0b0100, 4);
  appendBits(bits, bytes.length, countBits);
  for (let i = 0; i < bytes.length; i++) {
    appendBits(bits, bytes[i], 8);
  }
  const maxBits = totalData * 8;
  const terminator = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < terminator; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = new Uint8Array(totalData);
  const dataLen = bits.length / 8;
  for (let i = 0; i < dataLen; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
    codewords[i] = b;
  }
  const pads = [0xec, 0x11];
  for (let i = dataLen; i < totalData; i++) {
    codewords[i] = pads[(i - dataLen) & 1];
  }
  return codewords;
}

function interleaveBlocks(dataCw: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const blocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < spec.g1Blocks; i++) {
    const slice = dataCw.subarray(offset, offset + spec.g1Data);
    blocks.push(slice);
    ecBlocks.push(rsComputeRemainder(slice, spec.ecPerBlock));
    offset += spec.g1Data;
  }
  for (let i = 0; i < spec.g2Blocks; i++) {
    const slice = dataCw.subarray(offset, offset + spec.g2Data);
    blocks.push(slice);
    ecBlocks.push(rsComputeRemainder(slice, spec.ecPerBlock));
    offset += spec.g2Data;
  }
  const maxData = Math.max(spec.g1Data, spec.g2Data);
  const out: number[] = [];
  for (let i = 0; i < maxData; i++) {
    for (const blk of blocks) {
      if (i < blk.length) out.push(blk[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const ec of ecBlocks) {
      out.push(ec[i]);
    }
  }
  return Uint8Array.from(out);
}

function bchRemainder(val: number, poly: number, polyBits: number): number {
  let v = val;
  for (let i = 31; i >= polyBits; i--) {
    if ((v >>> i) & 1) v ^= poly << (i - polyBits);
  }
  return v;
}

function formatBitsForMask(maskId: number): number {
  // EC Level L = 01
  const data = (0b01 << 3) | (maskId & 0x7);
  const rem = bchRemainder(data << 10, 0x537, 10);
  return ((data << 10) | rem) ^ 0x5412;
}

function versionInfoBits(version: number): number {
  const rem = bchRemainder(version << 12, 0x1f25, 12);
  return (version << 12) | rem;
}

function maskMatches(maskId: number, r: number, c: number): boolean {
  switch (maskId) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7:
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function buildQrMatrix(bytes: Uint8Array, spec: QrVersionSpec): Uint8Array[] {
  const size = 17 + spec.version * 4;
  // -1 unset, 0 light, 1 dark
  const modules: number[][] = Array.from({ length: size }, () => Array<number>(size).fill(-1));
  const reserved: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    modules[r][c] = dark ? 1 : 0;
    reserved[r][c] = true;
  };

  const drawFinder = (top: number, left: number) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = top + r;
        const cc = left + c;
        if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
        const inBorder = r === -1 || r === 7 || c === -1 || c === 7;
        const inOuter = r === 0 || r === 6 || c === 0 || c === 6;
        const inCenter = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        setFunc(rr, cc, !inBorder && (inOuter || inCenter));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const align = spec.alignment;
  for (const r of align) {
    for (const c of align) {
      if (
        (r === 6 && c === 6) ||
        (r === 6 && c === size - 7) ||
        (r === size - 7 && c === 6)
      ) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(r + dr, c + dc, dark);
        }
      }
    }
  }

  // Dark module
  setFunc(4 * spec.version + 9, 8, true);

  // Reserve format info
  for (let i = 0; i <= 8; i++) {
    if (!reserved[8][i]) setFunc(8, i, false);
    if (!reserved[i][8]) setFunc(i, 8, false);
  }
  for (let i = 0; i < 8; i++) {
    if (!reserved[8][size - 1 - i]) setFunc(8, size - 1 - i, false);
  }
  for (let i = 0; i < 7; i++) {
    if (!reserved[size - 1 - i][8]) setFunc(size - 1 - i, 8, false);
  }

  // Version info for V7+
  if (spec.version >= 7) {
    const vBits = versionInfoBits(spec.version);
    for (let i = 0; i < 18; i++) {
      const dark = ((vBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = i % 3;
      setFunc(size - 11 + b, a, dark);
      setFunc(a, size - 11 + b, dark);
    }
  }

  const dataCw = buildDataCodewords(bytes, spec);
  const fullCw = interleaveBlocks(dataCw, spec);

  // Place data bits zig-zag
  let bitIdx = 0;
  const totalBits = fullCw.length * 8;
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (reserved[r][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (fullCw[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        modules[r][c] = bit;
      }
    }
    upward = !upward;
  }

  // Apply Mask 0 (deterministic & crisp) and write format info
  const maskId = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!reserved[r][c] && maskMatches(maskId, r, c)) {
        modules[r][c] ^= 1;
      }
    }
  }

  const fmt = formatBitsForMask(maskId);
  for (let i = 0; i <= 5; i++) modules[8][i] = (fmt >>> (14 - i)) & 1;
  modules[8][7] = (fmt >>> 8) & 1;
  modules[8][8] = (fmt >>> 7) & 1;
  modules[7][8] = (fmt >>> 6) & 1;
  for (let i = 9; i < 15; i++) modules[14 - i][8] = (fmt >>> (14 - i)) & 1;

  for (let i = 0; i < 7; i++) modules[size - 1 - i][8] = (fmt >>> (14 - i)) & 1;
  for (let i = 7; i < 15; i++) modules[8][size - 15 + i] = (fmt >>> (14 - i)) & 1;

  return modules.map((row) => Uint8Array.from(row, (v) => (v === 1 ? 1 : 0)));
}

export type QrRenderResult =
  | { ok: true; svg: string; version: number; size: number }
  | { ok: false; reason: string };

export function renderQrSvg(text: string, sizePx = 220): QrRenderResult {
  const bytes = new TextEncoder().encode(text);
  let spec: QrVersionSpec | null = null;
  for (const cand of QR_SPECS) {
    const totalData = cand.g1Blocks * cand.g1Data + cand.g2Blocks * cand.g2Data;
    const headerBytes = cand.version <= 9 ? 2 : 3;
    if (bytes.length + headerBytes <= totalData) {
      spec = cand;
      break;
    }
  }
  if (!spec) {
    return {
      ok: false,
      reason: `作品体积较大（${bytes.length} 字节），超出二维码容量上限（V14）。请复制链接或导出 .pulseblocks.json 分享。`,
    };
  }
  const matrix = buildQrMatrix(bytes, spec);
  const modCount = matrix.length;
  const quiet = 4;
  const viewSize = modCount + quiet * 2;
  const parts: string[] = [];
  for (let r = 0; r < modCount; r++) {
    const row = matrix[r];
    for (let c = 0; c < modCount; c++) {
      if (row[c] === 1) {
        parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
  }
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${sizePx}" height="${sizePx}" ` +
    `viewBox="0 0 ${viewSize} ${viewSize}" shape-rendering="crispEdges" role="img" aria-label="作品分享二维码">` +
    `<rect width="${viewSize}" height="${viewSize}" fill="#ffffff"/>` +
    `<path d="${parts.join("")}" fill="#0f172a"/>` +
    `</svg>`;
  return { ok: true, svg, version: spec.version, size: modCount };
}
