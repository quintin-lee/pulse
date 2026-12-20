import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { CSSProperties } from "preact";
import type {
  CpuSnapshot,
  DebugBackend,
  DesktopToolchainBackend,
  McuProfileInfo,
  SimEngineBackend,
} from "../backend/index";
import { INVALID_BREAKPOINT_ADDR } from "../backend/protocol";
import {
  TOKEN_COLORS,
  parseCallStackTsv,
  parseLocalsTsv,
  tokenizeCSource,
  watchVarReadSpace,
  type CallFrameInfo,
  type LocalVarInfo,
  type SdccDiagnostic,
  type WatchMemSpace,
} from "./cSyntax";
import { activeToolchainLabel } from "./TopToolbar";

export { watchVarReadSpace, type WatchMemSpace };

interface WatchVar {
  name: string;
  space: WatchMemSpace;
  addr: number;
  size: number;
  value: number | null;
}

function readLittleEndian(bytes: Uint8Array, offset: number, size: number): number {
  let val = 0;
  const count = Math.min(4, Math.max(1, size));
  for (let i = 0; i < count && offset + i < bytes.length; i++) {
    val |= bytes[offset + i] << (i * 8);
  }
  return val >>> 0;
}

const fmtAddrHex = (a: number, wide = false) =>
  a.toString(16).toUpperCase().padStart(wide || a > 0xffff ? 8 : 4, "0");

interface Props {
  backend: DebugBackend &
    Pick<SimEngineBackend, "fetchSnapshot"> &
    Pick<DesktopToolchainBackend, "detectToolchains">;
  snapshot: CpuSnapshot | null;
  running: boolean;
  revision?: number;
  cSource: string;
  cFile: string;
  sourceFiles?: Array<{ name: string; path?: string | null; text: string }>;
  onSelectFile?: (name: string) => void;
  cdbLoaded: boolean;
  validLines?: ReadonlySet<number>;
  lineToAddr?: ReadonlyMap<number, number>;
  breakpoints?: ReadonlySet<number>;
  focusRequest?: { file: string; line: number; seq: number } | null;
  diagnostics?: readonly SdccDiagnostic[];
  desktopMode?: boolean;
  mcuProfile?: McuProfileInfo | null;
  compiling?: boolean;
  bpResetRev?: number;
  onSyncBreakpoint?: (addr: number, enabled: boolean) => void;
  onJumpToDisasm?: (addr: number) => void;
  onStepSource?: (mode: 0 | 1 | 2) => void;
  onSaveAndCompile?: (fileName: string, content: string, filePath?: string | null) => Promise<boolean>;
  onSourceChange?: (fileName: string, content: string) => void;
}

export default function SourceDebugPanel({
  backend,
  snapshot,
  running,
  revision = 0,
  cSource,
  cFile,
  sourceFiles,
  onSelectFile,
  cdbLoaded,
  validLines,
  lineToAddr,
  breakpoints,
  focusRequest,
  diagnostics = [],
  desktopMode = false,
  mcuProfile = null,
  compiling = false,
  bpResetRev = 0,
  onSyncBreakpoint,
  onJumpToDisasm,
  onStepSource,
  onSaveAndCompile,
  onSourceChange,
}: Props) {
  const [curLine, setCurLine] = useState(0);
  const [bpLinesByFile, setBpLinesByFile] = useState<Map<string, ReadonlySet<number>>>(new Map());
  const [selLine, setSelLine] = useState(0);
  const [watchVars, setWatchVars] = useState<WatchVar[]>([]);
  const [callFrames, setCallFrames] = useState<CallFrameInfo[]>([]);
  const [selectedFrame, setSelectedFrame] = useState(0);
  const [frameLocals, setFrameLocals] = useState<LocalVarInfo[]>([]);
  const [base, setBase] = useState<"dec" | "hex">("dec");

  const [editMode, setEditMode] = useState(false);
  const [draft, setDraft] = useState(cSource);

  const scrollRef = useRef<HTMLDivElement>(null);

  const bpLines = useMemo(
    () => bpLinesByFile.get(cFile) ?? new Set<number>(),
    [bpLinesByFile, cFile],
  );

  const tokenizedLines = useMemo(() => tokenizeCSource(cSource), [cSource]);
  const lines = useMemo(() => (cSource.length > 0 ? cSource.split("\n") : []), [cSource]);
  const activeFilePath = useMemo(
    () => sourceFiles?.find((sf) => sf.name === cFile)?.path ?? null,
    [sourceFiles, cFile],
  );
  const dirty = editMode && draft !== cSource;

  const diagByLine = useMemo(() => {
    const map = new Map<number, SdccDiagnostic[]>();
    for (const d of diagnostics) {
      if (!cFile || d.file === cFile || cFile.endsWith(d.file)) {
        const list = map.get(d.line) ?? [];
        list.push(d);
        map.set(d.line, list);
      }
    }
    return map;
  }, [diagnostics, cFile]);

  /** 文件切换、调试映射重置或外部源码刷新时重置局部状态 */
  useEffect(() => {
    setDraft(cSource);
  }, [cFile, cSource]);

  useEffect(() => {
    setCurLine(0);
    setSelLine(0);
    if (!cdbLoaded) {
      setWatchVars([]);
      setCallFrames([]);
      setFrameLocals([]);
      setSelectedFrame(0);
    }
  }, [cFile, cdbLoaded]);

  useEffect(() => {
    setBpLinesByFile(new Map());
  }, [bpResetRev, cdbLoaded]);

  /** 外部请求聚焦到指定行（例如反汇编跳转过来） */
  useEffect(() => {
    if (!focusRequest) return;
    if (focusRequest.file === cFile && focusRequest.line > 0) {
      setEditMode(false);
      setSelLine(focusRequest.line);
      requestAnimationFrame(() => {
        const el = scrollRef.current?.querySelector(`[data-line="${focusRequest.line}"]`);
        if (el) (el as HTMLElement).scrollIntoView({ block: "center", behavior: "smooth" });
      });
    }
  }, [focusRequest, cFile]);

  /** 拉取当前 PC 对应的 C 行 */
  useEffect(() => {
    if (!snapshot || !cdbLoaded) {
      setCurLine(0);
      return;
    }
    if (running) return;
    let alive = true;
    backend
      .lookupPc(snapshot.pc)
      .then((tsv) => {
        if (!alive) return;
        if (!tsv) {
          setCurLine(0);
          return;
        }
        const [f, ln] = tsv.split("\t");
        if (f && f === cFile) {
          setCurLine(parseInt(ln, 10) || 0);
        } else if (f && sourceFiles?.some((sf) => sf.name === f)) {
          onSelectFile?.(f);
          setCurLine(parseInt(ln, 10) || 0);
        } else {
          setCurLine(0);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [snapshot?.pc, running, cdbLoaded, cFile, sourceFiles, onSelectFile, backend]);

  /** 拉取全局变量表 */
  useEffect(() => {
    if (!cdbLoaded) return;
    let alive = true;
    backend
      .getGlobals()
      .then((tsv) => {
        if (!alive) return;
        const vars: WatchVar[] = [];
        for (const raw of tsv.split("\n")) {
          if (!raw.trim()) continue;
          const [name, space, addrHex, sizeStr] = raw.split("\t");
          if (!name || !space) continue;
          const parsedSize = sizeStr ? parseInt(sizeStr, 10) : 1;
          vars.push({
            name,
            space: space as WatchVar["space"],
            addr: parseInt(addrHex, 16),
            size: Number.isFinite(parsedSize) && parsedSize >= 1 ? Math.min(4, parsedSize) : 1,
            value: null,
          });
        }
        setWatchVars(vars);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [cdbLoaded, revision, backend]);

  /** IRAM 变量实时值 */
  useEffect(() => {
    if (!snapshot) return;
    setWatchVars((vars) => {
      let changed = false;
      const next = vars.map((v) => {
        if (v.space === "iram" && v.addr < 256) {
          const nv = readLittleEndian(snapshot.iram, v.addr, v.size);
          if (nv !== v.value) changed = true;
          return { ...v, value: nv };
        }
        return v;
      });
      return changed ? next : vars;
    });
  }, [snapshot]);

  /** XRAM/ROM 变量仅在暂停态拉取 */
  useEffect(() => {
    if (!snapshot || running) return;
    const extVars = watchVars.filter((v) => v.space !== "iram");
    if (extVars.length === 0) return;
    let alive = true;
    const pull = async () => {
      const updates = new Map<string, number>();
      await Promise.all(
        extVars.map(async (v) => {
          const data = await backend.readMemory(watchVarReadSpace(v.space), v.addr, v.size);
          if (alive && data.length > 0) {
            updates.set(v.name, readLittleEndian(data, 0, v.size));
          }
        }),
      );
      if (alive && updates.size > 0) {
        setWatchVars((vars) =>
          vars.map((x) => {
            const nv = updates.get(x.name);
            return nv !== undefined ? { ...x, value: nv } : x;
          }),
        );
      }
    };
    pull().catch(() => {});
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot?.totalCycles, running, watchVars.length, revision, backend]);

  /** 暂停态拉取 Call Stack 与当前选中帧局部变量 */
  useEffect(() => {
    if (!snapshot || running || !cdbLoaded) {
      return;
    }
    let alive = true;
    backend
      .getCallStack()
      .then((tsv) => {
        if (!alive) return;
        const parsed = parseCallStackTsv(tsv);
        setCallFrames(parsed);
        setSelectedFrame((prev) => (prev < parsed.length ? prev : 0));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [snapshot?.pc, snapshot?.totalCycles, running, cdbLoaded, backend]);

  useEffect(() => {
    if (!snapshot || running || !cdbLoaded) {
      return;
    }
    let alive = true;
    backend
      .getFrameLocals(selectedFrame)
      .then((tsv) => {
        if (!alive) return;
        setFrameLocals(parseLocalsTsv(tsv));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [snapshot?.pc, snapshot?.totalCycles, running, cdbLoaded, selectedFrame, backend]);

  /** 源码行自动滚动居中 */
  useEffect(() => {
    if (curLine && !editMode && scrollRef.current) {
      const el = scrollRef.current.querySelector(`[data-line="${curLine}"]`);
      if (el) (el as HTMLElement).scrollIntoView({ block: "center", behavior: "auto" });
    }
  }, [curLine, editMode]);

  const toggleLineBp = useCallback(
    (line: number) => {
      setSelLine(line);
      if (validLines && !validLines.has(line)) return;
      const mappedAddr = lineToAddr?.get(line);
      setBpLinesByFile((prev) => {
        const nextMap = new Map(prev);
        const curSet = new Set(nextMap.get(cFile) ?? []);
        const currentlyOn = curSet.has(line) || (mappedAddr !== undefined && (breakpoints?.has(mappedAddr) ?? false));
        const enabling = !currentlyOn;
        if (enabling) curSet.add(line);
        else curSet.delete(line);
        nextMap.set(cFile, curSet);

        void backend.toggleSourceBreakpoint(cFile, line, enabling).then((addr) => {
          if (addr === INVALID_BREAKPOINT_ADDR) {
            if (enabling) {
              setBpLinesByFile((latest) => {
                const m = new Map(latest);
                const r = new Set(m.get(cFile) ?? []);
                r.delete(line);
                m.set(cFile, r);
                return m;
              });
            }
          } else {
            onSyncBreakpoint?.(addr, enabling);
          }
        });
        return nextMap;
      });
    },
    [backend, cFile, validLines, lineToAddr, breakpoints, onSyncBreakpoint],
  );

  const clearAllBps = useCallback(() => {
    setBpLinesByFile((prev) => {
      const nextMap = new Map(prev);
      const curSet = prev.get(cFile);
      if (curSet) {
        for (const line of curSet) {
          void backend.toggleSourceBreakpoint(cFile, line, false).then((addr) => {
            if (addr !== INVALID_BREAKPOINT_ADDR) onSyncBreakpoint?.(addr, false);
          });
        }
      }
      if (lineToAddr && breakpoints) {
        for (const [ln, addr] of lineToAddr) {
          if (breakpoints.has(addr)) {
            void backend.toggleSourceBreakpoint(cFile, ln, false).then((a) => {
              if (a !== INVALID_BREAKPOINT_ADDR) onSyncBreakpoint?.(a, false);
            });
          }
        }
      }
      nextMap.delete(cFile);
      return nextMap;
    });
  }, [backend, cFile, lineToAddr, breakpoints, onSyncBreakpoint]);

  const doStep = useCallback(
    (mode: 0 | 1 | 2) => {
      if (running) return;
      if (onStepSource) onStepSource(mode);
      else void backend.stepSource(mode);
    },
    [backend, running, onStepSource],
  );

  const handleSaveOrCompile = useCallback(async () => {
    const fileName = cFile || "main.c";
    if (desktopMode && onSaveAndCompile) {
      const ok = await onSaveAndCompile(fileName, draft, activeFilePath);
      if (ok) setEditMode(false);
    } else {
      onSourceChange?.(fileName, draft);
      setEditMode(false);
    }
  }, [cFile, desktopMode, onSaveAndCompile, draft, activeFilePath, onSourceChange]);

  const handleDownloadC = useCallback(() => {
    const blob = new Blob([draft], { type: "text/x-csrc;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = cFile || "main.c";
    a.click();
    URL.revokeObjectURL(url);
  }, [draft, cFile]);

  const createNewScratch = useCallback(() => {
    const arch = mcuProfile?.arch ?? "mcs51";
    const template =
      arch === "arm-cm"
        ? `#include <stdint.h>\n\nint main(void) {\n  volatile uint32_t count = 0;\n  while (1) {\n    count++;\n  }\n}\n`
        : arch === "riscv32" || arch === "xtensa"
          ? `#include <stdint.h>\n\nint main(void) {\n  volatile uint32_t count = 0;\n  while (1) {\n    count++;\n  }\n}\n`
          : `#include <8051.h>\n\nvoid delay(unsigned int ms) {\n  unsigned int i, j;\n  for (i = 0; i < ms; i++)\n    for (j = 0; j < 110; j++);\n}\n\nvoid main(void) {\n  unsigned char pat = 0xFE;\n  while (1) {\n    P1 = pat;\n    pat = (pat << 1) | (pat >> 7);\n    delay(150);\n  }\n}\n`;
    onSourceChange?.("scratch.c", template);
    setEditMode(true);
  }, [mcuProfile?.arch, onSourceChange]);

  if (cSource.length === 0) {
    return (
      <div
        style={{
          padding: 12,
          fontSize: 12,
          color: "var(--text-secondary)",
          border: "1px dashed var(--border-strong)",
          borderRadius: 6,
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        <div>
          未导入 C 源码。可选择内置示例、拖入 <code style={{ color: "var(--text-primary)" }}>.c</code> 文件，或在下方新建源码片段。
        </div>
        <div>
          <button type="button" className="btn btn-primary btn-sm" onClick={createNewScratch}>
            新建 C 源码模板
          </button>
        </div>
      </div>
    );
  }

  const fmtVal = (v: number | null, size: number): string => {
    if (v === null) return "…";
    return base === "hex" ? `0x${v.toString(16).toUpperCase().padStart(Math.max(1, size) * 2, "0")}` : String(v);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
      {sourceFiles && sourceFiles.length > 1 && (
        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
          {sourceFiles.map((sf) => (
            <button
              key={sf.name}
              type="button"
              onClick={() => onSelectFile?.(sf.name)}
              style={{
                padding: "2px 8px",
                fontSize: 11,
                border: "none",
                borderRadius: 4,
                cursor: "pointer",
                background: sf.name === cFile ? "var(--accent)" : "var(--bg-elevated)",
                color: sf.name === cFile ? "#fff" : "var(--text-secondary)",
              }}
            >
              {sf.name}
            </button>
          ))}
        </div>
      )}

      {/* 工具栏：源码单步 + 编辑/保存编译 + 进制 + 清空断点 */}
      <div style={{ display: "flex", gap: 5, alignItems: "center", flexWrap: "wrap" }}>
        <button
          type="button"
          onClick={() => doStep(0)}
          disabled={running || !cdbLoaded}
          title="Step Into (F11)"
          style={btnStyle(running || !cdbLoaded)}
        >
          Into
        </button>
        <button
          type="button"
          onClick={() => doStep(1)}
          disabled={running || !cdbLoaded}
          title="Step Over (F10)"
          style={btnStyle(running || !cdbLoaded)}
        >
          Over
        </button>
        <button
          type="button"
          onClick={() => doStep(2)}
          disabled={running || !cdbLoaded}
          title="Step Out (Shift+F11)"
          style={btnStyle(running || !cdbLoaded)}
        >
          Out
        </button>

        <span style={{ flex: 1 }} />

        <button
          type="button"
          onClick={() => {
            if (editMode) {
              setDraft(cSource);
              setEditMode(false);
            } else {
              setDraft(cSource);
              setEditMode(true);
            }
          }}
          style={{
            ...btnStyle(false),
            background: editMode ? "rgba(59,130,246,0.22)" : "var(--bg-elevated)",
            color: editMode ? "#93c5fd" : "var(--text-primary)",
            border: `1px solid ${editMode ? "var(--accent)" : "var(--border-subtle)"}`,
          }}
          title="在内置编辑器中修改 C 源码"
        >
          {editMode ? "取消编辑" : "编辑 .c"}
        </button>

        {editMode && desktopMode && (
          <button
            type="button"
            disabled={compiling}
            onClick={() => void handleSaveOrCompile()}
            style={{
              ...btnStyle(compiling),
              background: "#0284c7",
              color: "#fff",
            }}
            title={`保存当前 C 源码并立即调用 ${activeToolchainLabel(mcuProfile)} 编译重载 (Ctrl+S)`}
          >
            {compiling ? "编译中…" : "保存并编译"}
          </button>
        )}

        {editMode && !desktopMode && (
          <>
            <button
              type="button"
              onClick={() => void handleSaveOrCompile()}
              style={{ ...btnStyle(false), background: "#16a34a", color: "#fff" }}
            >
              应用
            </button>
            <button
              type="button"
              onClick={handleDownloadC}
              style={btnStyle(false)}
              title="导出修改后的 .c 源文件"
            >
              下载 .c
            </button>
          </>
        )}

        {!editMode && (
          <>
            <button
              type="button"
              onClick={() => setBase(base === "dec" ? "hex" : "dec")}
              style={btnStyle(false)}
              title="切换 Watch 数值进制"
            >
              {base === "dec" ? "DEC" : "HEX"}
            </button>
            <button
              type="button"
              onClick={clearAllBps}
              disabled={bpLines.size === 0 && !(lineToAddr && breakpoints && Array.from(lineToAddr.values()).some((a) => breakpoints.has(a)))}
              style={btnStyle(bpLines.size === 0 && !(lineToAddr && breakpoints && Array.from(lineToAddr.values()).some((a) => breakpoints.has(a))))}
            >
              清断点
            </button>
          </>
        )}
      </div>

      {/* 状态与文件名条 */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 11, color: "var(--text-muted)" }}>
        <span style={{ fontFamily: "var(--font-mono)" }}>
          {cFile || "scratch.c"}
          {dirty ? <span style={{ color: "#fbbf24", marginLeft: 6 }}>● 未编译修改</span> : null}
        </span>
        {editMode && desktopMode && <span>快捷键 Ctrl+S 保存并编译</span>}
      </div>

      {!cdbLoaded && !editMode && (
        <div style={{ fontSize: 11, color: "#f59e0b", padding: "4px 6px", background: "rgba(245,158,11,0.08)", borderRadius: 4 }}>
          尚未加载调试行号映射：行号高亮与源码断点不可用。{desktopMode ? "可点击“编辑 .c”→“保存并编译”生成调试符号。" : "Web 端请拖入配套 .cdb / .elf 文件。"}
        </div>
      )}

      {/* 编辑器 vs 语法高亮查看器 */}
      {editMode ? (
        <textarea
          value={draft}
          spellcheck={false}
          onInput={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
              e.preventDefault();
              void handleSaveOrCompile();
              return;
            }
            if (e.key === "Tab") {
              e.preventDefault();
              const ta = e.currentTarget;
              const start = ta.selectionStart;
              const end = ta.selectionEnd;
              const next = draft.slice(0, start) + "  " + draft.slice(end);
              setDraft(next);
              requestAnimationFrame(() => {
                ta.selectionStart = ta.selectionEnd = start + 2;
              });
            }
          }}
          style={{
            width: "100%",
            height: 310,
            padding: 8,
            resize: "vertical",
            background: "var(--bg-inset)",
            border: "1px solid var(--accent)",
            borderRadius: 6,
            color: "var(--text-primary)",
            fontFamily: "var(--font-mono)",
            fontSize: 12,
            lineHeight: 1.5,
            outline: "none",
          }}
        />
      ) : (
        <div
          ref={scrollRef}
          style={{
            height: 310,
            overflow: "auto",
            background: "var(--bg-inset)",
            border: "1px solid var(--border-strong)",
            borderRadius: 6,
            padding: "4px 0",
            fontFamily: "var(--font-mono)",
            fontSize: 12,
            lineHeight: 1.48,
          }}
        >
          <div style={{ minWidth: "100%", width: "max-content" }}>
          {lines.map((_, i) => {
            const lineNo = i + 1;
            const isCur = lineNo === curLine;
            const isSel = lineNo === selLine;
            const canBp = !validLines || validLines.has(lineNo);
            const romAddr = lineToAddr?.get(lineNo);
            const hasBp = bpLines.has(lineNo) || (romAddr !== undefined && (breakpoints?.has(romAddr) ?? false));
            const lineDiags = diagByLine.get(lineNo);
            const hasError = lineDiags?.some((d) => d.severity === "error") ?? false;
            const hasWarn = !hasError && (lineDiags?.length ?? 0) > 0;
            const tokens = tokenizedLines[i] ?? [];

            return (
              <div
                key={i}
                data-line={lineNo}
                title={lineDiags?.map((d) => `[${d.severity}] ${d.message}`).join("\n")}
                style={{
                  display: "flex",
                  alignItems: "center",
                  background: hasError
                    ? "rgba(239,68,68,0.18)"
                    : hasWarn
                    ? "rgba(245,158,11,0.14)"
                    : isCur
                    ? "rgba(59,130,246,0.2)"
                    : isSel
                    ? "rgba(148,163,184,0.09)"
                    : "transparent",
                }}
              >
                <div
                  onClick={() => toggleLineBp(lineNo)}
                  onDblClick={() => setSelLine(lineNo)}
                  title={canBp ? "单击设/取消断点 · 双击仅查看" : "无可映射指令"}
                  style={{
                    width: 46,
                    minWidth: 46,
                    textAlign: "right",
                    paddingRight: 6,
                    userSelect: "none",
                    cursor: canBp ? "pointer" : "default",
                    color: hasBp ? "#ef4444" : isCur ? "#38bdf8" : canBp ? "#64748b" : "#334155",
                    borderLeft: isCur ? "2px solid #38bdf8" : "2px solid transparent",
                  }}
                >
                  {hasBp ? "● " : validLines && canBp ? "· " : ""}
                  {lineNo}
                </div>
                <pre
                  style={{
                    margin: 0,
                    flex: 1,
                    paddingRight: 10,
                    whiteSpace: "pre",
                  }}
                >
                  {tokens.length === 0
                    ? " "
                    : tokens.map((tok, ti) => (
                        <span key={ti} style={{ color: TOKEN_COLORS[tok.kind] }}>
                          {tok.text}
                        </span>
                      ))}
                </pre>
                {romAddr !== undefined && onJumpToDisasm && (
                  <button
                    type="button"
                    onClick={() => onJumpToDisasm(romAddr)}
                    title={`在反汇编窗口定位 0x${fmtAddrHex(romAddr, (mcuProfile?.arch ?? "mcs51") !== "mcs51")}`}
                    style={{
                      marginRight: 6,
                      padding: "0 5px",
                      borderRadius: 3,
                      border: "1px solid var(--border-subtle)",
                      background: "var(--bg-surface)",
                      color: "var(--text-muted)",
                      fontSize: 10,
                      fontFamily: "var(--font-mono)",
                      cursor: "pointer",
                      flexShrink: 0,
                    }}
                  >
                    {fmtAddrHex(romAddr, (mcuProfile?.arch ?? "mcs51") !== "mcs51")}
                  </button>
                )}
              </div>
            );
          })}
          </div>
        </div>
      )}

      {/* 编译错误/警告定位条 */}
      {diagnostics.length > 0 && (
        <div
          style={{
            maxHeight: 84,
            overflowY: "auto",
            background: "rgba(239,68,68,0.08)",
            border: "1px solid rgba(239,68,68,0.35)",
            borderRadius: 5,
            padding: "4px 6px",
            display: "flex",
            flexDirection: "column",
            gap: 2,
          }}
        >
          {diagnostics.map((d, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => {
                setEditMode(false);
                setSelLine(d.line);
                requestAnimationFrame(() => {
                  const el = scrollRef.current?.querySelector(`[data-line="${d.line}"]`);
                  if (el) (el as HTMLElement).scrollIntoView({ block: "center", behavior: "smooth" });
                });
              }}
              style={{
                textAlign: "left",
                background: "transparent",
                border: "none",
                padding: "1px 4px",
                fontSize: 11,
                fontFamily: "var(--font-mono)",
                color: d.severity === "error" ? "#fca5a5" : "#fde68a",
                cursor: "pointer",
              }}
            >
              {d.file}:{d.line}: {d.message}
            </button>
          ))}
        </div>
      )}

      {/* Call Stack 与局部变量面板 */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
          <div style={{ fontSize: 12, color: "var(--cyan)", fontWeight: 600 }}>
            Call Stack <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>（{callFrames.length}）</span>
          </div>
          {callFrames.length === 0 ? (
            <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
              {running ? "暂停后显示调用栈。" : "加载调试符号并暂停后解析调用栈。"}
            </div>
          ) : (
            <div
              style={{
                maxHeight: 120,
                overflowY: "auto",
                background: "var(--bg-inset)",
                border: "1px solid var(--border-strong)",
                borderRadius: 6,
                padding: 4,
                fontFamily: "var(--font-mono)",
                fontSize: 11,
                display: "flex",
                flexDirection: "column",
                gap: 2,
              }}
            >
              {callFrames.map((f, idx) => {
                const active = idx === selectedFrame;
                const pcHex = `0x${f.pc.toString(16).toUpperCase().padStart(f.pc > 0xffff ? 8 : 4, "0")}`;
                const label = f.func ? `${f.func}+${f.offset}` : pcHex;
                const loc = f.file && f.line > 0 ? `${f.file}:${f.line}` : pcHex;
                return (
                  <button
                    key={`${idx}-${f.pc}`}
                    type="button"
                    onClick={() => {
                      setSelectedFrame(idx);
                      if (f.file && f.line > 0) {
                        if (f.file !== cFile && sourceFiles?.some((sf) => sf.name === f.file)) {
                          onSelectFile?.(f.file);
                        }
                        setSelLine(f.line);
                        requestAnimationFrame(() => {
                          const el = scrollRef.current?.querySelector(`[data-line="${f.line}"]`);
                          if (el) (el as HTMLElement).scrollIntoView({ block: "center", behavior: "smooth" });
                        });
                      }
                      onJumpToDisasm?.(f.pc);
                    }}
                    title={`#${idx} ${label} · PC=${pcHex} SP=0x${f.sp.toString(16).toUpperCase()}`}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      gap: 6,
                      padding: "2px 6px",
                      borderRadius: 4,
                      border: "none",
                      background: active ? "rgba(56,189,248,0.18)" : "transparent",
                      color: active ? "var(--text-primary)" : "var(--text-muted)",
                      fontFamily: "var(--font-mono)",
                      fontSize: 11,
                      cursor: "pointer",
                      textAlign: "left",
                    }}
                  >
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      #{idx} {label}
                    </span>
                    <span style={{ fontSize: 10, opacity: 0.85, flexShrink: 0 }}>{loc}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
          <div style={{ fontSize: 12, color: "var(--cyan)", fontWeight: 600 }}>
            局部变量 <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>（{frameLocals.length}）</span>
          </div>
          {frameLocals.length === 0 ? (
            <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
              {cdbLoaded ? "当前帧无可用局部符号。" : "加载 .cdb / .elf 后显示当前帧局部变量。"}
            </div>
          ) : (
            <div
              style={{
                maxHeight: 120,
                overflowY: "auto",
                background: "var(--bg-inset)",
                border: "1px solid var(--border-strong)",
                borderRadius: 6,
                padding: "4px 8px",
                fontFamily: "var(--font-mono)",
                fontSize: 11,
              }}
            >
              {frameLocals.map((v, idx) => (
                <div
                  key={`${v.name}-${v.location}-${idx}`}
                  title={`${v.isParam ? "参数" : "局部"} ${v.name} @ ${v.location} (${v.size}B)`}
                  style={{ display: "flex", justifyContent: "space-between", gap: 6, padding: "1px 0" }}
                >
                  <span style={{ color: v.isParam ? "#38bdf8" : "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {v.name}
                  </span>
                  <span style={{ color: "var(--text-muted)", fontSize: 10, flexShrink: 0 }}>{v.location}</span>
                  <span style={{ color: v.value === null ? "var(--text-muted)" : "#f59e0b", flexShrink: 0 }}>
                    {v.value === null ? "—" : fmtVal(v.value, v.size)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Watch 全局变量面板 */}
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <div style={{ fontSize: 12, color: "var(--cyan)", fontWeight: 600 }}>
          Watch 全局变量 <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>（{watchVars.length}）</span>
        </div>
        {watchVars.length === 0 ? (
          <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
            {cdbLoaded ? "当前调试符号未解析出全局变量。" : "加载 .cdb / .elf 后此处显示全局变量实时值。"}
          </div>
        ) : (
          <div
            style={{
              maxHeight: 130,
              overflowY: "auto",
              background: "var(--bg-inset)",
              border: "1px solid var(--border-strong)",
              borderRadius: 6,
              padding: "4px 8px",
              fontFamily: "var(--font-mono)",
              fontSize: 12,
            }}
          >
            {watchVars.map((v) => {
              const is32 = v.space === "sram" || v.space === "flash" || v.space === "mmio";
              const addrHex = `0x${v.addr.toString(16).toUpperCase().padStart(is32 ? 8 : 4, "0")}`;
              return (
                <div
                  key={v.name}
                  title={`${v.name} @ ${addrHex} (${v.space}, ${v.size}B)`}
                  style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "1px 0" }}
                >
                  <span style={{ color: "var(--text-primary)" }}>{v.name}</span>
                  <span style={{ color: "var(--text-muted)", fontSize: 10 }}>{v.space}</span>
                  <span style={{ color: "#f59e0b" }}>{fmtVal(v.value, v.size)}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function btnStyle(disabled: boolean): CSSProperties {
  return {
    padding: "3px 8px",
    fontSize: 11,
    background: disabled ? "var(--bg-surface)" : "var(--bg-elevated)",
    color: disabled ? "var(--text-muted)" : "var(--text-primary)",
    border: "1px solid var(--border-subtle)",
    borderRadius: 4,
    cursor: disabled ? "not-allowed" : "pointer",
  };
}
