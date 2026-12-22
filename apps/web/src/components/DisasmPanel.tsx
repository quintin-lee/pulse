import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { CpuSnapshot, DebugBackend } from "../backend/index";
import { ArchId } from "../backend/protocol";

/** 反汇编窗口中显示在 PC 之前的行数（让 PC 居中偏上） */
const BEFORE = 6;
const AFTER = 18;

/** 从 TSV 文本解析的一行指令 */
interface DisasmRow {
  addr: number;
  bytes: string;
  mnemonic: string;
  operands: string;
  target: number; // 0 表示无跳转目标
  hasTarget: boolean;
}

function parseTsv(tsv: string): DisasmRow[] {
  const rows: DisasmRow[] = [];
  for (const line of tsv.split("\n")) {
    if (line === "") continue;
    const [addr, bytes, mnemonic, operands, tgt] = line.split("\t");
    const target = tgt && tgt.length > 0 ? parseInt(tgt, 16) : 0;
    rows.push({
      addr: parseInt(addr, 16),
      bytes,
      mnemonic,
      operands,
      target,
      hasTarget: tgt !== undefined && tgt !== "",
    });
  }
  return rows;
}

/** 把地址格式化为 4 位或 8 位大写十六进制 */
const fmtAddr = (a: number, wide = false) =>
  (a >>> 0).toString(16).toUpperCase().padStart(wide || a > 0xffff ? 8 : 4, "0");

interface Props {
  backend: DebugBackend;
  snapshot: CpuSnapshot | null;
  running: boolean;
  /** 固件重载版本号（变化时立即重抓反汇编，即便 PC 保持 0000） */
  revision?: number;
  /** 前端维护的断点地址集合（启用中） */
  breakpoints: ReadonlySet<number>;
  onToggleBreakpoint: (addr: number) => void;
  onClearBreakpoints: () => void;
  /** 跳转到指定地址（重新反汇编并滚动） */
  onJumpTo: (addr: number) => void;
  /** 返回当前 PC 视图 */
  onBackToPc?: () => void;
  /** 执行单条汇编指令单步 */
  onStepInstruction?: () => void;
  /** 手动跳转目标地址（非 null 时围绕该地址渲染而非当前 PC） */
  jumpAddr?: number | null;
  /** ROM 地址 -> C 源码位置映射（双向联动） */
  addrToLoc?: ReadonlyMap<number, { file: string; line: number }>;
  /** 点击指令关联源码行时跳到源码面板对应行 */
  onJumpToSource?: (file: string, line: number) => void;
}

export default function DisasmPanel({
  backend,
  snapshot,
  running,
  revision = 0,
  breakpoints,
  onToggleBreakpoint,
  onClearBreakpoints,
  onJumpTo,
  onBackToPc,
  onStepInstruction,
  jumpAddr,
  addrToLoc,
  onJumpToSource,
}: Props) {
  const [rows, setRows] = useState<DisasmRow[]>([]);
  const [loading, setLoading] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pcRef = useRef<HTMLTableRowElement | null>(null);

  // 当前反汇编窗口围绕的地址：手动跳转时优先用 jumpAddr，否则跟随实际 PC
  const centerAddr = jumpAddr ?? (snapshot?.pc ?? 0);
  const wideAddr = (snapshot?.archId !== undefined && snapshot.archId !== ArchId.Mcs51) || centerAddr > 0xffff;

  /** 围绕 centerAddr 拉取反汇编：以 centerAddr 为锚保证对齐不丢失，前导行仅在指令边界精准汇合时保留 */
  const fetchWindow = useCallback(async () => {
    if (!snapshot) return;
    setLoading(true);
    try {
      const tailTsv = await backend.disassemble(centerAddr, AFTER);
      const tailRows = parseTsv(tailTsv);
      let prefixRows: DisasmRow[] = [];
      const minStart = !wideAddr
        ? 0
        : centerAddr >= 0x4200_0000
          ? 0x4200_0000
          : centerAddr >= 0x4038_0000
            ? 0x4038_0000
            : centerAddr >= 0x2000_0000
              ? 0x2000_0000
              : centerAddr >= 0x1000_0000
                ? 0x1000_0000
                : centerAddr >= 0x0800_0000
                  ? 0x0800_0000
                  : 0;
      if (centerAddr > minStart) {
        const headStart = Math.max(minStart, centerAddr - BEFORE * (wideAddr ? 4 : 3));
        const headTsv = await backend.disassemble(headStart, BEFORE + 6);
        const headRows = parseTsv(headTsv);
        const anchorIdx = headRows.findIndex((r) => r.addr === centerAddr);
        if (anchorIdx > 0) {
          prefixRows = headRows.slice(Math.max(0, anchorIdx - BEFORE), anchorIdx);
        }
      }
      setRows([...prefixRows, ...tailRows]);
    } catch {
      /* Worker 尚未就绪或 ROM 为空时静默忽略 */
    } finally {
      setLoading(false);
    }
  }, [backend, centerAddr, wideAddr, snapshot !== null]);

  useEffect(() => {
    if (running) return;
    void fetchWindow();
  }, [fetchWindow, running, revision, snapshot?.totalCycles]);

  // 暂停态渲染完成后滚动到当前 PC / 跳转行
  useEffect(() => {
    if (running) return;
    const el = pcRef.current;
    if (el && scrollRef.current) {
      el.scrollIntoView({ block: "center", behavior: "auto" });
    }
  }, [rows, running]);

  const handleToggleBp = (addr: number) => {
    onToggleBreakpoint(addr);
  };

  const handleTargetClick = (target: number) => {
    onJumpTo(target);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, flex: 1, minHeight: 0, height: "100%" }}>
      {/* 标题 + 断点管理工具栏 */}
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ fontSize: 13, color: "var(--text-secondary)", flex: 1 }}>
          断点: {breakpoints.size}
        </span>
        {jumpAddr !== null && jumpAddr !== undefined && onBackToPc && (
          <button
            type="button"
            onClick={onBackToPc}
            style={{
              padding: "3px 8px",
              fontSize: 12,
              background: "var(--tone-info-bg)",
              color: "var(--tone-info-text)",
              border: "1px solid var(--accent)",
              borderRadius: 4,
              cursor: "pointer",
            }}
            title="回到当前 PC 位置"
          >
            回 PC
          </button>
        )}
        {onStepInstruction && (
          <button
            type="button"
            onClick={onStepInstruction}
            disabled={running}
            style={{
              padding: "3px 8px",
              fontSize: 12,
              background: "var(--bg-elevated)",
              color: running ? "var(--text-muted)" : "var(--text-primary)",
              border: "1px solid var(--border-subtle)",
              borderRadius: 4,
              cursor: running ? "default" : "pointer",
            }}
            title="单条汇编指令步进（忽略源码行映射）"
          >
            指令单步
          </button>
        )}
        <button
          onClick={onClearBreakpoints}
          disabled={breakpoints.size === 0}
          style={{
            padding: "3px 8px",
            fontSize: 12,
            background: "var(--bg-elevated)",
            color: breakpoints.size > 0 ? "var(--text-primary)" : "var(--text-muted)",
            border: "1px solid var(--border-subtle)",
            borderRadius: 4,
            cursor: breakpoints.size > 0 ? "pointer" : "default",
          }}
        >
          清除全部
        </button>
      </div>

      {/* 反汇编列表（可滚动） */}
      <div
        ref={scrollRef}
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          background: "var(--bg-inset)",
          border: "1px solid var(--border-strong)",
          borderRadius: 6,
          fontFamily: "var(--font-mono)",
          fontSize: 12,
        }}
      >
        {loading && rows.length === 0 ? (
          <div style={{ padding: 12, color: "var(--text-muted)" }}>正在反汇编…</div>
        ) : rows.length === 0 ? (
          <div style={{ padding: 12, color: "var(--text-muted)" }}>
            暂无指令（请加载固件）
          </div>
        ) : (
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ color: "var(--text-muted)", fontSize: 11 }}>
                <th style={{ textAlign: "left", padding: "2px 4px" }}></th>
                <th style={{ textAlign: "left", padding: "2px 4px" }}>地址</th>
                <th style={{ textAlign: "left", padding: "2px 4px" }}>机器码</th>
                <th style={{ textAlign: "left", padding: "2px 4px" }}>指令</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const isCenter = row.addr === centerAddr;
                const isPc = snapshot !== null && row.addr === snapshot.pc;
                const isJump = jumpAddr !== null && jumpAddr !== undefined && row.addr === jumpAddr && !isPc;
                const hasBp = breakpoints.has(row.addr);
                const srcLoc = addrToLoc?.get(row.addr);
                return (
                  <tr
                    key={row.addr}
                    ref={isCenter ? (el) => { pcRef.current = el; } : undefined}
                    style={{
                      background: isPc
                        ? "var(--tone-info-bg)"
                        : isJump
                        ? "var(--tone-warning-bg)"
                        : "transparent",
                      borderLeft: hasBp ? "3px solid var(--danger)" : "3px solid transparent",
                    }}
                  >
                    {/* 断点红点 */}
                    <td
                      style={{ width: 16, padding: 0, cursor: "pointer", userSelect: "none" }}
                      onClick={() => handleToggleBp(row.addr)}
                      title={hasBp ? "点击取消断点" : "点击设置断点"}
                    >
                      <span
                        style={{
                          display: "inline-block",
                          width: 8,
                          height: 8,
                          borderRadius: "50%",
                          background: hasBp ? "var(--danger)" : "transparent",
                          border: hasBp ? "none" : "1px solid var(--border-strong)",
                        }}
                      />
                    </td>
                    <td
                      style={{
                        color: isPc ? "var(--tone-info-text)" : isJump ? "var(--tone-warning-text)" : "var(--text-secondary)",
                        padding: "1px 4px",
                        fontWeight: isPc || isJump ? 600 : 400,
                      }}
                    >
                      {isPc ? "▶ " : ""}
                      {fmtAddr(row.addr, wideAddr)}
                    </td>
                    <td style={{ color: "var(--text-muted)", padding: "1px 4px", letterSpacing: 1 }}>
                      {row.bytes}
                    </td>
                    <td style={{ padding: "1px 4px", whiteSpace: "nowrap" }}>
                      <span style={{ color: "var(--tone-purple-text)", display: "inline-block", minWidth: 68, paddingRight: 8 }}>
                        {row.mnemonic}
                      </span>{" "}
                      {row.hasTarget ? (
                        <>
                          <span style={{ color: "var(--text-secondary)" }}>{row.operands}</span>{" "}
                          <span
                            style={{ color: "var(--cyan)", cursor: "pointer", textDecoration: "underline" }}
                            title={`跳转到 0x${fmtAddr(row.target, wideAddr)}`}
                            onClick={() => handleTargetClick(row.target)}
                          >
                            →{fmtAddr(row.target, wideAddr)}
                          </span>
                        </>
                      ) : (
                        <span style={{ color: "var(--text-secondary)" }}>{row.operands}</span>
                      )}
                      {srcLoc && onJumpToSource && (
                        <button
                          type="button"
                          onClick={() => onJumpToSource(srcLoc.file, srcLoc.line)}
                          title={`跳转到 ${srcLoc.file}:${srcLoc.line}`}
                          style={{
                            marginLeft: 10,
                            padding: "0 5px",
                            borderRadius: 3,
                            border: "1px solid var(--border-subtle)",
                            background: "var(--bg-surface)",
                            color: "var(--text-muted)",
                            fontSize: 12,
                            fontFamily: "inherit",
                            cursor: "pointer",
                          }}
                        >
                          {srcLoc.file}:{srcLoc.line}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* 地址跳转输入框 */}
      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <JumpInput onJump={onJumpTo} wideAddr={wideAddr} />
        <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
          F5 运行/暂停 · F10 单步 · Shift+F5 复位
        </span>
      </div>
    </div>
  );
}

/** 地址跳转输入框子组件 */
function JumpInput({ onJump, wideAddr }: { onJump: (addr: number) => void; wideAddr: boolean }) {
  const [text, setText] = useState("");
  const maxAddr = wideAddr ? 0xffffffff : 0xffff;
  const handleConfirm = () => {
    const raw = text.trim().replace(/^0[xX]/i, "");
    const v = raw === "" ? 0 : parseInt(raw, 16);
    if (!Number.isNaN(v) && v >= 0 && v <= maxAddr) {
      onJump(v >>> 0);
      setText("");
    }
  };
  return (
    <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
      <span style={{ fontSize: 12, color: "var(--text-muted)" }}>跳转:</span>
      <input
        value={text}
        onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => e.key === "Enter" && handleConfirm()}
        placeholder={wideAddr ? "hex (0-FFFFFFFF)" : "hex (0-FFFF)"}
        style={{
          width: wideAddr ? 110 : 80,
          padding: "3px 6px",
          background: "var(--bg-inset)",
          border: "1px solid var(--border-strong)",
          borderRadius: 4,
          color: "var(--text-primary)",
          fontSize: 12,
          fontFamily: "inherit",
        }}
      />
      <button
        type="button"
        className="btn btn-primary btn-sm"
        onClick={handleConfirm}
      >
        Go
      </button>
    </div>
  );
}
