import { useEffect, useMemo, useRef } from "preact/hooks";
import type { SourceFile, SourceLoc } from "../backend/index";

// ── 轻量 C 语法高亮（逐字符扫描，跨行保留块注释状态） ─────────────────────
type TokKind = "kw" | "type" | "num" | "str" | "com" | "pp" | "txt";
interface Tok {
  k: TokKind;
  s: string;
}

const KEYWORDS = new Set(
  "if else while for do switch case default break continue return goto sizeof typedef struct union enum static extern const volatile register auto inline".split(
    " ",
  ),
);
const TYPES = new Set(
  "void char short int long float double signed unsigned bit sbit sfr sfr16 __bit __sbit __sfr __sfr16 __data __idata __xdata __pdata __code __near __far __at __interrupt __using __critical __reentrant __naked __asm __endasm bool uint8_t uint16_t uint32_t int8_t int16_t int32_t".split(
    " ",
  ),
);

function tokenize(text: string): Tok[][] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: Tok[][] = [];
  let inBlock = false;
  for (const line of lines) {
    const toks: Tok[] = [];
    let i = 0;
    const push = (k: TokKind, s: string) => {
      if (!s) return;
      const last = toks[toks.length - 1];
      if (last && last.k === k) last.s += s;
      else toks.push({ k, s });
    };
    if (!inBlock && /^\s*#/.test(line)) {
      out.push([{ k: "pp", s: line }]);
      continue;
    }
    while (i < line.length) {
      if (inBlock) {
        const end = line.indexOf("*/", i);
        if (end < 0) {
          push("com", line.slice(i));
          i = line.length;
        } else {
          push("com", line.slice(i, end + 2));
          i = end + 2;
          inBlock = false;
        }
        continue;
      }
      const c = line[i];
      if (c === "/" && line[i + 1] === "/") {
        push("com", line.slice(i));
        break;
      }
      if (c === "/" && line[i + 1] === "*") {
        inBlock = true;
        push("com", "/*");
        i += 2;
        continue;
      }
      if (c === '"' || c === "'") {
        let j = i + 1;
        while (j < line.length && line[j] !== c) j += line[j] === "\\" ? 2 : 1;
        push("str", line.slice(i, j + 1));
        i = j + 1;
        continue;
      }
      const num = /^(0[xX][0-9a-fA-F]+|\d+)[uUlL]*/.exec(line.slice(i));
      if (num && !/[A-Za-z_0-9]/.test(line[i - 1] ?? "")) {
        push("num", num[0]);
        i += num[0].length;
        continue;
      }
      const id = /^[A-Za-z_]\w*/.exec(line.slice(i));
      if (id) {
        const w = id[0];
        push(KEYWORDS.has(w) ? "kw" : TYPES.has(w) ? "type" : "txt", w);
        i += w.length;
        continue;
      }
      push("txt", c);
      i++;
    }
    out.push(toks);
  }
  return out;
}

interface Props {
  files: SourceFile[];
  activeFile: string | null;
  onSelectFile: (name: string) => void;
  currentLoc: SourceLoc | null;
  /** 当前已启用断点的 ROM 地址集合 */
  breakpoints: ReadonlySet<number>;
  onToggleLineBreakpoint: (file: string, line: number, addr: number) => void;
}

export function SourceView({
  files,
  activeFile,
  onSelectFile,
  currentLoc,
  breakpoints,
  onToggleLineBreakpoint,
}: Props) {
  const file = files.find((f) => f.name === activeFile) ?? files[0];
  const lineAddr = useMemo(() => new Map(file?.lines ?? []), [file]);
  const tokens = useMemo(() => (file?.text != null ? tokenize(file.text) : null), [file]);
  const curRef = useRef<HTMLDivElement>(null);

  const curLine = currentLoc && file && currentLoc.file === file.name ? currentLoc.line : null;
  useEffect(() => {
    curRef.current?.scrollIntoView({ block: "nearest" });
  }, [curLine, file?.name]);

  if (!file) return <div class="hint">尚未加载调试信息。</div>;

  return (
    <div class="source-view">
      {files.length > 1 && (
        <div class="src-tabs">
          {files.map((f) => (
            <button
              key={f.name}
              class={`src-tab${f.name === file.name ? " active" : ""}`}
              onClick={() => onSelectFile(f.name)}
            >
              {f.name}
            </button>
          ))}
        </div>
      )}
      {tokens == null ? (
        <div class="hint" style={{ padding: 8 }}>
          未找到源文件 <code>{file.name}</code>（需与编译的 .c 位于同一目录）。可设断点的行：
          {file.lines.map(([l]) => l).join(", ")}
        </div>
      ) : (
        <div class="src-code">
          {tokens.map((toks, idx) => {
            const line = idx + 1;
            const addr = lineAddr.get(line);
            const isCur = line === curLine;
            const hasBp = addr !== undefined && breakpoints.has(addr);
            return (
              <div
                key={line}
                ref={isCur ? curRef : undefined}
                class={`src-line${isCur ? " cur" : ""}${addr !== undefined ? " exec" : ""}`}
              >
                <span
                  class={`src-gutter${hasBp ? " bp" : ""}`}
                  title={
                    addr !== undefined
                      ? `第 ${line} 行 → 0x${addr.toString(16).toUpperCase().padStart(4, "0")}，点击切换断点`
                      : undefined
                  }
                  onClick={addr !== undefined ? () => onToggleLineBreakpoint(file.name, line, addr) : undefined}
                >
                  {hasBp ? "●" : addr !== undefined ? "·" : ""}
                </span>
                <span class="src-ln">{line}</span>
                <span class="src-arrow">{isCur ? "▶" : ""}</span>
                <span class="src-text">
                  {toks.length === 0
                    ? " "
                    : toks.map((t, i) => (
                        <span key={i} class={`tk-${t.k}`}>
                          {t.s}
                        </span>
                      ))}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
