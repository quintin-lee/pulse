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
import CompileLogBox from "./debug/CompileLogBox";
import WatchAndLocalsPanel, { type WatchVar } from "./debug/WatchAndLocalsPanel";
import { fmtAddrHex, readLittleEndian } from "./sourceDebugUtils";

export { watchVarReadSpace, type WatchMemSpace };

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
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findIdx, setFindIdx] = useState(0);

  const scrollRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);

  const bpLines = useMemo(
    () => bpLinesByFile.get(cFile) ?? new Set<number>(),
    [bpLinesByFile, cFile],
  );

  const tokenizedLines = useMemo(() => tokenizeCSource(cSource), [cSource]);
  const lines = useMemo(() => (cSource.length > 0 ? cSource.split("\n") : []), [cSource]);
  const draftLines = useMemo(() => draft.split("\n"), [draft]);
  const activeFilePath = useMemo(
    () => sourceFiles?.find((sf) => sf.name === cFile)?.path ?? null,
    [sourceFiles, cFile],
  );
  const dirty = editMode && draft !== cSource;

  const findMatches = useMemo(() => {
    const q = findQuery.trim().toLowerCase();
    if (!q) return [] as number[];
    const sourceLines = editMode ? draftLines : lines;
    const out: number[] = [];
    for (let i = 0; i < sourceLines.length; i++) {
      if (sourceLines[i].toLowerCase().includes(q)) out.push(i + 1);
    }
    return out;
  }, [findQuery, editMode, draftLines, lines]);

  useEffect(() => {
    if (!confirmDiscard) return;
    const timer = window.setTimeout(() => setConfirmDiscard(false), 3000);
    return () => window.clearTimeout(timer);
  }, [confirmDiscard]);

  useEffect(() => {
    if (!dirty && confirmDiscard) setConfirmDiscard(false);
  }, [dirty, confirmDiscard]);

  useEffect(() => {
    setFindIdx(0);
  }, [findQuery, cFile, editMode]);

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

  const jumpToEditorLine = useCallback(
    (lineNo: number) => {
      const ta = editorRef.current;
      if (!ta) return;
      const srcLines = draft.split("\n");
      const clamped = Math.max(1, Math.min(srcLines.length, lineNo));
      let start = 0;
      for (let i = 0; i < clamped - 1; i++) start += srcLines[i].length + 1;
      const end = start + (srcLines[clamped - 1]?.length ?? 0);
      ta.focus();
      ta.setSelectionRange(start, end);
      const lineHeight = 18;
      ta.scrollTop = Math.max(0, (clamped - 3) * lineHeight);
      if (gutterRef.current) gutterRef.current.scrollTop = ta.scrollTop;
    },
    [draft],
  );

  const jumpToLine = useCallback(
    (lineNo: number) => {
      if (editMode) {
        jumpToEditorLine(lineNo);
        return;
      }
      setSelLine(lineNo);
      requestAnimationFrame(() => {
        const el = scrollRef.current?.querySelector(`[data-line="${lineNo}"]`);
        if (el) (el as HTMLElement).scrollIntoView({ block: "center", behavior: "smooth" });
      });
    },
    [editMode, jumpToEditorLine],
  );

  const stepFind = useCallback(
    (dir: 1 | -1) => {
      if (findMatches.length === 0) return;
      const nextIdx = (findIdx + dir + findMatches.length) % findMatches.length;
      setFindIdx(nextIdx);
      jumpToLine(findMatches[nextIdx]);
    },
    [findMatches, findIdx, jumpToLine],
  );

  const handleCancelEdit = useCallback(() => {
    if (dirty && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    setConfirmDiscard(false);
    setDraft(cSource);
    setEditMode(false);
  }, [dirty, confirmDiscard, cSource]);

  return (
    <div
      style={{ display: "flex", flexDirection: "column", gap: 7, flex: 1, minHeight: 0, height: "100%" }}
      tabIndex={-1}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
          e.preventDefault();
          e.stopPropagation();
          setFindOpen(true);
          requestAnimationFrame(() => findInputRef.current?.focus());
        }
      }}
    >
      {sourceFiles && sourceFiles.length > 1 && (
        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
          {sourceFiles.map((sf) => (
            <button
              key={sf.name}
              type="button"
              onClick={() => onSelectFile?.(sf.name)}
              style={{
                padding: "2px 8px",
                fontSize: 12,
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
            setFindOpen((v) => {
              const next = !v;
              if (next) requestAnimationFrame(() => findInputRef.current?.focus());
              return next;
            });
          }}
          style={{
            ...btnStyle(false),
            background: findOpen ? "var(--tone-info-bg)" : "var(--bg-elevated)",
            color: findOpen ? "var(--tone-info-text)" : "var(--text-primary)",
            border: `1px solid ${findOpen ? "var(--accent)" : "var(--border-subtle)"}`,
          }}
          title="页内查找 (Ctrl+F)"
        >
          查找
        </button>

        <button
          type="button"
          onClick={() => {
            if (editMode) {
              handleCancelEdit();
            } else {
              setConfirmDiscard(false);
              setDraft(cSource);
              setEditMode(true);
            }
          }}
          style={{
            ...btnStyle(false),
            background: confirmDiscard
              ? "var(--tone-danger-bg)"
              : editMode
                ? "var(--tone-info-bg)"
                : "var(--bg-elevated)",
            color: confirmDiscard
              ? "var(--tone-danger-text)"
              : editMode
                ? "var(--tone-info-text)"
                : "var(--text-primary)",
            border: `1px solid ${confirmDiscard ? "var(--tone-danger-border)" : editMode ? "var(--accent)" : "var(--border-subtle)"}`,
          }}
          title={dirty ? "存在未保存修改，再次点击放弃更改" : "在内置编辑器中修改 C 源码"}
        >
          {confirmDiscard ? "确认放弃？" : editMode ? "取消编辑" : "编辑 .c"}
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
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12, color: "var(--text-muted)" }}>
        <span style={{ fontFamily: "var(--font-mono)" }}>
          {cFile || "scratch.c"}
          {dirty ? <span style={{ color: "var(--tone-warning-text)", marginLeft: 6 }}>● 未编译修改</span> : null}
        </span>
        {editMode && desktopMode && <span>快捷键 Ctrl+S 保存并编译</span>}
      </div>

      {!cdbLoaded && !editMode && (
        <div style={{ fontSize: 12, color: "var(--tone-warning-text)", padding: "4px 6px", background: "var(--tone-warning-bg)", borderRadius: 4 }}>
          尚未加载调试行号映射：行号高亮与源码断点不可用。{desktopMode ? "可点击“编辑 .c”→“保存并编译”生成调试符号。" : "Web 端请拖入配套 .cdb / .elf 文件。"}
        </div>
      )}

      {findOpen && (
        <div className="source-find-bar">
          <input
            ref={findInputRef}
            type="text"
            className="source-find-input"
            value={findQuery}
            placeholder="查找源码关键字… (Enter 下一个 / Shift+Enter 上一个 / Esc 关闭)"
            onInput={(e) => setFindQuery((e.currentTarget as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setFindOpen(false);
              } else if (e.key === "Enter") {
                e.preventDefault();
                stepFind(e.shiftKey ? -1 : 1);
              }
            }}
          />
          <span className="source-find-count">
            {findQuery.trim()
              ? findMatches.length > 0
                ? `${Math.min(findIdx + 1, findMatches.length)}/${findMatches.length}`
                : "0 匹配"
              : ""}
          </span>
          <button type="button" className="btn btn-ghost btn-sm" disabled={findMatches.length === 0} onClick={() => stepFind(-1)} aria-label="上一个匹配">
            ↑
          </button>
          <button type="button" className="btn btn-ghost btn-sm" disabled={findMatches.length === 0} onClick={() => stepFind(1)} aria-label="下一个匹配">
            ↓
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setFindOpen(false)} aria-label="关闭查找栏">
            ×
          </button>
        </div>
      )}

      {/* 编辑器 vs 语法高亮查看器 */}
      {editMode ? (
        <div className="source-editor-wrap">
          <div ref={gutterRef} className="source-editor-gutter" aria-hidden="true">
            {draftLines.map((_, idx) => {
              const ln = idx + 1;
              const lineDiags = diagByLine.get(ln);
              const hasErr = lineDiags?.some((d) => d.severity === "error") ?? false;
              const hasWarn = !hasErr && (lineDiags?.length ?? 0) > 0;
              return (
                <div
                  key={ln}
                  className={`source-editor-lineno${hasErr ? " is-error" : hasWarn ? " is-warn" : ""}`}
                >
                  {ln}
                </div>
              );
            })}
          </div>
          <textarea
            ref={editorRef}
            value={draft}
            spellcheck={false}
            className="source-editor-textarea"
            onScroll={(e) => {
              if (gutterRef.current) gutterRef.current.scrollTop = e.currentTarget.scrollTop;
            }}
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
          />
        </div>
      ) : (
        <div
          ref={scrollRef}
          style={{
            flex: 1,
            minHeight: 220,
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
            const isFindMatch =
              findOpen && findQuery.trim() !== "" && findMatches.includes(lineNo);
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
                    ? "var(--tone-danger-bg)"
                    : hasWarn
                    ? "var(--tone-warning-bg)"
                    : isFindMatch
                    ? "var(--tone-warning-bg)"
                    : isCur
                    ? "var(--tone-info-bg)"
                    : isSel
                    ? "var(--bg-elevated)"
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
                    color: hasBp ? "var(--danger)" : isCur ? "var(--cyan)" : canBp ? "var(--text-secondary)" : "var(--text-muted)",
                    borderLeft: isCur ? "2px solid var(--cyan)" : "2px solid transparent",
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
                      fontSize: 12,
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

      <CompileLogBox
        diagnostics={diagnostics}
        onSelectLine={jumpToLine}
      />

      <WatchAndLocalsPanel
        running={running}
        cdbLoaded={cdbLoaded}
        callFrames={callFrames}
        selectedFrame={selectedFrame}
        frameLocals={frameLocals}
        watchVars={watchVars}
        fmtVal={fmtVal}
        onSelectFrame={(idx, f) => {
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
      />
    </div>
  );
}

function btnStyle(disabled: boolean): CSSProperties {
  return {
    padding: "3px 8px",
    fontSize: 12,
    background: disabled ? "var(--bg-surface)" : "var(--bg-elevated)",
    color: disabled ? "var(--text-muted)" : "var(--text-primary)",
    border: "1px solid var(--border-subtle)",
    borderRadius: 4,
    cursor: disabled ? "not-allowed" : "pointer",
  };
}
