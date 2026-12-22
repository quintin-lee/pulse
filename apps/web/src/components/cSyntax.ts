export type CTokenKind =
  | "plain"
  | "comment"
  | "preproc"
  | "string"
  | "keyword"
  | "sfrType"
  | "number"
  | "punct";

export interface CToken {
  kind: CTokenKind;
  text: string;
}

export const TOKEN_COLORS: Record<CTokenKind, string> = {
  plain: "var(--syntax-plain)",
  comment: "var(--syntax-comment)",
  preproc: "var(--syntax-preproc)",
  string: "var(--syntax-string)",
  keyword: "var(--syntax-keyword)",
  sfrType: "var(--syntax-sfr)",
  number: "var(--syntax-number)",
  punct: "var(--syntax-punct)",
};

const C_KEYWORDS = new Set([
  "auto", "break", "case", "char", "const", "continue", "default", "do",
  "double", "else", "enum", "extern", "float", "for", "goto", "if",
  "inline", "int", "long", "register", "restrict", "return", "short",
  "signed", "sizeof", "static", "struct", "switch", "typedef", "union",
  "unsigned", "void", "volatile", "while", "uint8_t", "uint16_t", "uint32_t",
  "int8_t", "int16_t", "int32_t", "bool", "true", "false",
]);

const SDCC_8051_WORDS = new Set([
  "__sfr", "__sbit", "__bit", "__idata", "__xdata", "__pdata", "__code",
  "__data", "__at", "__interrupt", "__using", "__reentrant",
  "sfr", "sbit", "bit", "idata", "xdata", "pdata", "code", "data",
  "P0", "P1", "P2", "P3", "SP", "DPL", "DPH", "PCON", "TCON", "TMOD",
  "TL0", "TL1", "TH0", "TH1", "SCON", "SBUF", "IE", "IP", "T2CON",
  "T2MOD", "RCAP2L", "RCAP2H", "TL2", "TH2", "PSW", "ACC", "B",
  "AUXR", "AUXR1", "WDT_CONTR", "IPH", "EA", "ES", "ET0", "ET1", "ET2",
  "EX0", "EX1", "TR0", "TR1", "TR2", "TF0", "TF1", "TF2", "TI", "RI",
  "REN", "CY", "AC", "OV",
]);

function isIdentStart(ch: string): boolean {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_";
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

function pushToken(out: CToken[], kind: CTokenKind, text: string): void {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.kind === kind) {
    last.text += text;
  } else {
    out.push({ kind, text });
  }
}

export function tokenizeCSource(source: string): CToken[][] {
  const rawLines = source.split("\n");
  const result: CToken[][] = [];
  let inBlockComment = false;

  for (const line of rawLines) {
    const tokens: CToken[] = [];
    let i = 0;

    if (!inBlockComment && /^\s*#/.test(line)) {
      pushToken(tokens, "preproc", line);
      result.push(tokens);
      continue;
    }

    while (i < line.length) {
      if (inBlockComment) {
        const end = line.indexOf("*/", i);
        if (end < 0) {
          pushToken(tokens, "comment", line.slice(i));
          i = line.length;
        } else {
          pushToken(tokens, "comment", line.slice(i, end + 2));
          i = end + 2;
          inBlockComment = false;
        }
        continue;
      }

      const ch = line[i];
      const next = line[i + 1];

      if (ch === "/" && next === "/") {
        pushToken(tokens, "comment", line.slice(i));
        break;
      }

      if (ch === "/" && next === "*") {
        const end = line.indexOf("*/", i + 2);
        if (end < 0) {
          pushToken(tokens, "comment", line.slice(i));
          inBlockComment = true;
          break;
        } else {
          pushToken(tokens, "comment", line.slice(i, end + 2));
          i = end + 2;
          continue;
        }
      }

      if (ch === '"' || ch === "'") {
        const quote = ch;
        let j = i + 1;
        while (j < line.length) {
          if (line[j] === "\\") {
            j += 2;
            continue;
          }
          if (line[j] === quote) {
            j++;
            break;
          }
          j++;
        }
        pushToken(tokens, "string", line.slice(i, j));
        i = j;
        continue;
      }

      if (ch >= "0" && ch <= "9") {
        let j = i + 1;
        while (j < line.length && /[0-9a-fA-FxXbBuUlL.]/.test(line[j])) j++;
        pushToken(tokens, "number", line.slice(i, j));
        i = j;
        continue;
      }

      if (isIdentStart(ch)) {
        let j = i + 1;
        while (j < line.length && isIdentPart(line[j])) j++;
        const word = line.slice(i, j);
        const kind: CTokenKind = SDCC_8051_WORDS.has(word)
          ? "sfrType"
          : C_KEYWORDS.has(word)
          ? "keyword"
          : "plain";
        pushToken(tokens, kind, word);
        i = j;
        continue;
      }

      if (/[{}()[\];,.+\-*/%&|^~!<>?=:]/.test(ch)) {
        pushToken(tokens, "punct", ch);
        i++;
        continue;
      }

      pushToken(tokens, "plain", ch);
      i++;
    }

    result.push(tokens);
  }

  return result;
}

export interface SdccDiagnostic {
  file: string;
  line: number;
  severity: "error" | "warning";
  message: string;
}

export function parseSdccDiagnostics(log: string): SdccDiagnostic[] {
  const diags: SdccDiagnostic[] = [];
  for (const raw of log.split("\n")) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    // Match both SDCC (`file:line: error 20: ...`) and GCC (`file:line:col: error: ...`)
    const m =
      /^(.+?):(\d+):(?:\d+:)?\s*(warning|error|fatal error|syntax error)\s*(?:\d+)?\s*:?\s*(.*)$/i.exec(
        trimmed,
      );
    if (!m) continue;
    const filePart = m[1].split(/[\\/]/).pop() ?? m[1];
    const line = parseInt(m[2], 10);
    if (!Number.isFinite(line) || line <= 0) continue;
    const severity = m[3].toLowerCase().includes("warn") ? "warning" : "error";
    diags.push({
      file: filePart,
      line,
      severity,
      message: m[4] || trimmed,
    });
  }
  return diags;
}

export type WatchMemSpace = "iram" | "xram" | "rom" | "sram" | "flash" | "mmio";

export function watchVarReadSpace(space: WatchMemSpace): 0 | 1 | 2 {
  switch (space) {
    case "rom":
      return 0;
    case "sram":
    case "flash":
    case "mmio":
      return 2;
    case "xram":
    case "iram":
    default:
      return 1;
  }
}

export interface CallFrameInfo {
  pc: number;
  sp: number;
  func: string;
  offset: number;
  file: string;
  line: number;
}

export interface LocalVarInfo {
  name: string;
  location: string;
  size: number;
  value: number | null;
  isParam: boolean;
}

export function parseCallStackTsv(tsv: string): CallFrameInfo[] {
  const frames: CallFrameInfo[] = [];
  for (const raw of tsv.split("\n")) {
    const line = raw.trimEnd();
    if (!line) continue;
    const [pcHex, spHex, func = "", offStr = "0", file = "", lineStr = "0"] = line.split("\t");
    const pc = parseInt(pcHex, 16);
    if (!Number.isFinite(pc)) continue;
    const sp = parseInt(spHex, 16);
    const offset = parseInt(offStr, 10);
    const lineNo = parseInt(lineStr, 10);
    frames.push({
      pc: pc >>> 0,
      sp: Number.isFinite(sp) ? sp >>> 0 : 0,
      func,
      offset: Number.isFinite(offset) ? offset : 0,
      file,
      line: Number.isFinite(lineNo) ? lineNo : 0,
    });
  }
  return frames;
}

export function parseLocalsTsv(tsv: string): LocalVarInfo[] {
  const vars: LocalVarInfo[] = [];
  for (const raw of tsv.split("\n")) {
    const line = raw.trimEnd();
    if (!line) continue;
    const [name, location = "", sizeStr = "1", valHex = "", isParamStr = "0"] = line.split("\t");
    if (!name) continue;
    const parsedSize = parseInt(sizeStr, 10);
    const value = valHex ? parseInt(valHex, 16) >>> 0 : null;
    vars.push({
      name,
      location,
      size: Number.isFinite(parsedSize) && parsedSize >= 1 ? Math.min(4, parsedSize) : 1,
      value: value !== null && Number.isFinite(value) ? value : null,
      isParam: isParamStr === "1",
    });
  }
  return vars;
}
