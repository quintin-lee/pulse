import type { CallFrameInfo, LocalVarInfo, WatchMemSpace } from "../cSyntax";

export interface WatchVar {
  name: string;
  space: WatchMemSpace;
  addr: number;
  size: number;
  value: number | null;
}

interface Props {
  running: boolean;
  cdbLoaded: boolean;
  callFrames: CallFrameInfo[];
  selectedFrame: number;
  frameLocals: LocalVarInfo[];
  watchVars: WatchVar[];
  fmtVal: (v: number | null, size: number) => string;
  onSelectFrame: (idx: number, frame: CallFrameInfo) => void;
}

export default function WatchAndLocalsPanel({
  running,
  cdbLoaded,
  callFrames,
  selectedFrame,
  frameLocals,
  watchVars,
  fmtVal,
  onSelectFrame,
}: Props) {
  return (
    <>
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
                    onClick={() => onSelectFrame(idx, f)}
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
    </>
  );
}
