import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { CSSProperties } from "preact";
import type { CpuSnapshot, SimulatorBackend } from "../backend/index";

/**
 * C 源码级调试 + Watch 面板。
 *
 * 数据来源：
 * - 源码文本：App.tsx 通过拖入 .c 文件后传入（Tauri 端由编译按钮读取）
 * - .cdb 映射：backend.loadCdb() 已加载（Web 端拖入 .cdb，Tauri 端 sim_compile_and_load_c 自动完成）
 * - 当前 C 行：backend.lookupPc(pc)（TSV "file\tline"，无映射为空串）
 * - 行断点：backend.toggleSourceBreakpoint(file, line, enabled)（返回 ROM 地址，0xFFFF 表示无映射）
 * - 源码单步：backend.stepSource(mode: 0 into / 1 over / 2 out)
 * - Watch：backend.getGlobals()（TSV "name\tspace\tADDR\tSIZE"，space: iram/xram/rom）
 *   实时值：iram 直接读 snapshot.iram[addr..addr+size]；xram/rom 用 backend.readMemory(1|0, addr, size)
 *   按 .cdb 记录的字节宽度（1–4 字节）小端无符号拼接，支持十进制与定宽十六进制切换。
 */

interface WatchVar {
  name: string;
  space: "iram" | "xram" | "rom";
  addr: number;
  size: number;
  /** 实时值（按 size 字节小端无符号拼接） */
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

interface Props {
  backend: SimulatorBackend;
  snapshot: CpuSnapshot | null;
  running: boolean;
  /** C 源码全文（为空则面板提示需导入 .c） */
  cSource: string;
  /** 当前 .c 文件名（用于 lookupPc 匹配与行断点定位），如 "alu_stress.c" */
  cFile: string;
  /** 多文件项目源码列表（Tauri 调试信息提供时显示文件页签） */
  sourceFiles?: Array<{ name: string; text: string }>;
  /** 切换当前查看的源码文件回调 */
  onSelectFile?: (name: string) => void;
  /** 是否已加载 .cdb 调试映射（用于提示"缺少调试信息"） */
  cdbLoaded: boolean;
  /** 当前文件可设断点的行号集合（可选；传入时行号区显示可设断点指示） */
  validLines?: ReadonlySet<number>;
  /** 父级清空全部断点或重载固件时递增，重置行断点镜像 */
  bpResetRev?: number;
  /** 与反汇编面板同步 ROM 断点集合 */
  onSyncBreakpoint?: (addr: number, enabled: boolean) => void;
}

export default function SourceDebugPanel({
  backend,
  snapshot,
  running,
  cSource,
  cFile,
  sourceFiles,
  onSelectFile,
  cdbLoaded,
  validLines,
  bpResetRev = 0,
  onSyncBreakpoint,
}: Props) {
  const lines = cSource.length > 0 ? cSource.split("\n") : [];

  /** 当前执行 C 行（1-based；0 表示无映射） */
  const [curLine, setCurLine] = useState(0);
  /** 已设源码断点行号集合（前端镜像） */
  const [bpLines, setBpLines] = useState<ReadonlySet<number>>(new Set());
  /** 当前选中查看的源码行（点击行号区） */
  const [selLine, setSelLine] = useState(0);

  /** Watch 全局变量表 */
  const [watchVars, setWatchVars] = useState<WatchVar[]>([]);
  /** 数值显示进制 */
  const [base, setBase] = useState<"dec" | "hex">("dec");

  const scrollRef = useRef<HTMLDivElement>(null);

  /** 切换文件、重置调试映射或父级清空全部断点时清空过期行高亮与行断点镜像 */
  useEffect(() => {
    setBpLines(new Set());
    setCurLine(0);
    setSelLine(0);
    if (!cdbLoaded) setWatchVars([]);
  }, [cFile, cdbLoaded, bpResetRev]);

  /** 拉取当前 PC 对应的 C 行（暂停态或 PC 变化时；无映射清零高亮） */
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

  /** 拉取全局变量表（首次挂载 / cdbLoaded 变化时） */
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
  }, [cdbLoaded, backend]);

  /** IRAM 变量实时值（随 snapshot 刷新） */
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

  /** XRAM/ROM 变量仅在暂停态拉取（避免运行期每帧 60 次 IPC 轮询） */
  useEffect(() => {
    if (!snapshot || running) return;
    const extVars = watchVars.filter((v) => v.space !== "iram");
    if (extVars.length === 0) return;
    let alive = true;
    const pull = async () => {
      const updates = new Map<string, number>();
      await Promise.all(
        extVars.map(async (v) => {
          const data = await backend.readMemory(v.space === "rom" ? 0 : 1, v.addr, v.size);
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
  }, [snapshot?.totalCycles, running, watchVars.length, backend]);

  /** 源码行自动滚动居中（当前行变化时） */
  useEffect(() => {
    if (curLine && scrollRef.current) {
      const el = scrollRef.current.querySelector(`[data-line="${curLine}"]`);
      if (el) (el as HTMLElement).scrollIntoView({ block: "center", behavior: "auto" });
    }
  }, [curLine]);

  /** 点击行号区：设/取消源码断点 + 选中查看行 */
  const toggleLineBp = useCallback(
    (line: number) => {
      setSelLine(line);
      if (validLines && !validLines.has(line)) return;
      setBpLines((prev) => {
        const next = new Set(prev);
        const enabling = !next.has(line);
        if (enabling) next.add(line);
        else next.delete(line);
        void backend.toggleSourceBreakpoint(cFile, line, enabling).then((addr) => {
          if (addr === 0xffff) {
            if (enabling) {
              setBpLines((cur) => {
                const r = new Set(cur);
                r.delete(line);
                return r;
              });
            }
          } else {
            onSyncBreakpoint?.(addr, enabling);
          }
        });
        return next;
      });
    },
    [backend, cFile, validLines, onSyncBreakpoint],
  );

  /** 清除全部源码断点 */
  const clearAllBps = useCallback(() => {
    setBpLines((prev) => {
      for (const line of prev) {
        void backend.toggleSourceBreakpoint(cFile, line, false).then((addr) => {
          if (addr !== 0xffff) onSyncBreakpoint?.(addr, false);
        });
      }
      return new Set();
    });
  }, [backend, cFile, onSyncBreakpoint]);

  /** 源码单步 */
  const doStep = useCallback(
    (mode: 0 | 1 | 2) => {
      if (running) return;
      void backend.stepSource(mode);
    },
    [backend, running],
  );

  /** 选中行手动跳转（非断点，仅查看） */
  const jumpTo = useCallback(
    (line: number) => {
      setSelLine(line);
    },
    [],
  );

  if (cSource.length === 0) {
    return (
      <div style={{ padding: 12, fontSize: 12, color: "#94a3b8", border: "1px dashed #334155", borderRadius: 6 }}>
        未导入 C 源码。拖入 <code style={{ color: "#e2e8f0" }}>.c</code> 文件（Web 端需同时导入 <code style={{ color: "#e2e8f0" }}>.ihx</code> 与 <code style={{ color: "#e2e8f0" }}>.cdb</code>）进入源码调试。
      </div>
    );
  }

  const fmtVal = (v: number | null, size: number): string => {
    if (v === null) return "…";
    return base === "hex" ? `0x${v.toString(16).toUpperCase().padStart(Math.max(1, size) * 2, "0")}` : String(v);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {sourceFiles && sourceFiles.length > 1 && (
        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
          {sourceFiles.map((sf) => (
            <button
              key={sf.name}
              onClick={() => onSelectFile?.(sf.name)}
              style={{
                padding: "2px 8px",
                fontSize: 11,
                border: "none",
                borderRadius: 4,
                cursor: "pointer",
                background: sf.name === cFile ? "#3b82f6" : "#334155",
                color: sf.name === cFile ? "#fff" : "#94a3b8",
              }}
            >
              {sf.name}
            </button>
          ))}
        </div>
      )}
      {/* 工具栏：源码单步 + 进制 + 清空断点 */}
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ fontSize: 11, color: "#64748b" }}>源码单步：</span>
        <button
          onClick={() => doStep(0)}
          disabled={running}
          title="Step Into (F11)"
          style={btnStyle(running)}
        >
          ⤵ Into
        </button>
        <button
          onClick={() => doStep(1)}
          disabled={running}
          title="Step Over (F10)"
          style={btnStyle(running)}
        >
          ↷ Over
        </button>
        <button
          onClick={() => doStep(2)}
          disabled={running}
          title="Step Out (Shift+F11)"
          style={btnStyle(running)}
        >
          ⤴ Out
        </button>
        <span style={{ marginLeft: "auto" }} />
        <button
          onClick={() => setBase(base === "dec" ? "hex" : "dec")}
          style={btnStyle(false)}
          title="切换 Watch 数值进制"
        >
          {base === "dec" ? "十进制" : "十六进制"}
        </button>
        <button
          onClick={clearAllBps}
          disabled={bpLines.size === 0}
          style={btnStyle(bpLines.size === 0)}
        >
          清除断点
        </button>
      </div>

      {!cdbLoaded ? (
        <div style={{ fontSize: 11, color: "#f59e0b", padding: "4px 6px", background: "rgba(245,158,11,0.08)", borderRadius: 4 }}>
          尚未加载 .cdb 调试信息：行号高亮与源码断点不可用。Web 端请拖入 .cdb 文件；桌面端请使用"编译并加载 .c"。
        </div>
      ) : null}

      {/* 源码区（行号区可点设断点） */}
      <div
        ref={scrollRef}
        style={{
          height: 220,
          overflowY: "auto",
          background: "#0b0d11",
          border: "1px solid #334155",
          borderRadius: 6,
          padding: "4px 0",
          fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
          fontSize: 12,
          lineHeight: 1.45,
        }}
      >
        {lines.map((text, i) => {
          const lineNo = i + 1;
          const isCur = lineNo === curLine;
          const isSel = lineNo === selLine;
          const hasBp = bpLines.has(lineNo);
          const canBp = !validLines || validLines.has(lineNo);
          return (
            <div
              key={i}
              data-line={lineNo}
              style={{
                display: "flex",
                background: isCur ? "rgba(59,130,246,0.18)" : isSel ? "rgba(148,163,184,0.08)" : "transparent",
              }}
            >
              <div
                onClick={() => toggleLineBp(lineNo)}
                onDblClick={() => jumpTo(lineNo)}
                title={canBp ? "单击设/取消断点 · 双击仅查看" : "无可映射指令（双击仅查看）"}
                style={{
                  width: 48,
                  minWidth: 48,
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
              <pre style={{ margin: 0, color: isCur ? "#e2e8f0" : "#cbd5e1", flex: 1, whiteSpace: "pre", overflow: "hidden" }}>
                {text || " "}
              </pre>
            </div>
          );
        })}
      </div>

      {/* Watch 全局变量面板 */}
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <div style={{ fontSize: 12, color: "#38bdf8", fontWeight: 600 }}>
          Watch 全局变量 <span style={{ color: "#64748b", fontWeight: 400 }}>（{watchVars.length}）</span>
        </div>
        {watchVars.length === 0 ? (
          <div style={{ fontSize: 11, color: "#475569" }}>
            {cdbLoaded ? "当前 .cdb 未解析出全局变量。" : "加载 .cdb 后此处显示全局变量实时值。"}
          </div>
        ) : (
          <div
            style={{
              maxHeight: 140,
              overflowY: "auto",
              background: "#0b0d11",
              border: "1px solid #334155",
              borderRadius: 6,
              padding: "4px 8px",
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
              fontSize: 12,
            }}
          >
            {watchVars.map((v) => (
              <div key={v.name} style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "1px 0" }}>
                <span style={{ color: "#e2e8f0" }}>{v.name}</span>
                <span style={{ color: "#64748b", fontSize: 10 }}>{v.space}</span>
                <span style={{ color: "#f59e0b" }}>{fmtVal(v.value, v.size)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function btnStyle(disabled: boolean): CSSProperties {
  return {
    padding: "2px 8px",
    fontSize: 11,
    background: disabled ? "#1e293b" : "#334155",
    color: disabled ? "#475569" : "#cbd5e1",
    border: "none",
    borderRadius: 4,
    cursor: disabled ? "not-allowed" : "pointer",
  };
}
