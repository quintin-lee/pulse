import type { ComponentChildren } from "preact";
import type { CpuSnapshot, McuProfileInfo, SimulatorBackend } from "../../backend/index";
import { getSfrBitSchema } from "../../backend/sfrBits";
import CollapsibleSection from "./CollapsibleSection";
import { SFR, bits8, hex, type RegEditHandler, type SfrWatchItem } from "./shared";

interface Props {
  backend: SimulatorBackend;
  snapshot: CpuSnapshot;
  running: boolean;
  mcuProfile?: McuProfileInfo | null;
  changed: Set<string>;
  sfrWatch: SfrWatchItem[];
  portCount: number;
  decodableSfrs: string[];
  selectedSfr: string;
  onSelectSfr: (name: string) => void;
  startEdit: RegEditHandler;
  regFlash: (key: string, text: string) => ComponentChildren;
  onSnapshotRefresh?: (snap: CpuSnapshot) => void;
  editModal: ComponentChildren;
  equivStr: string;
  totalCycles: number;
}

export default function Mcs51Registers({
  backend,
  snapshot,
  running,
  mcuProfile,
  changed,
  sfrWatch,
  portCount,
  decodableSfrs,
  selectedSfr,
  onSelectSfr,
  startEdit,
  regFlash,
  onSnapshotRefresh,
  editModal,
  equivStr,
  totalCycles,
}: Props) {
  const psw = snapshot.sfr[SFR.PSW];
  const rs = (psw >> 3) & 0x03;
  const pswBits: Array<{ label: string; on: boolean; mask: number | null }> = [
    { label: "CY", on: (psw & 0x80) !== 0, mask: 0x80 },
    { label: "AC", on: (psw & 0x40) !== 0, mask: 0x40 },
    { label: "F0", on: (psw & 0x20) !== 0, mask: 0x20 },
    { label: "RS1", on: (psw & 0x10) !== 0, mask: 0x10 },
    { label: "RS0", on: (psw & 0x08) !== 0, mask: 0x08 },
    { label: "OV", on: (psw & 0x04) !== 0, mask: 0x04 },
    { label: "-", on: false, mask: null },
    { label: "P", on: (psw & 0x01) !== 0, mask: null },
  ];

  const togglePswBit = (bitMask: number | null) => {
    if (running || bitMask === null) return;
    backend.writeRegisterOrMem(1, 0xd0, (psw ^ bitMask) & 0xff);
    void backend
      .fetchSnapshot()
      .then((snap) => onSnapshotRefresh?.(snap))
      .catch(() => {});
  };

  const activeSchema = getSfrBitSchema(selectedSfr, mcuProfile);
  const activeSfrVal = activeSchema ? snapshot.sfr[activeSchema.addr - 0x80] ?? 0 : 0;
  const toggleDecodedBit = (bit: number) => {
    if (running || !activeSchema) return;
    const nextVal = (activeSfrVal ^ (1 << bit)) & 0xff;
    backend.writeRegisterOrMem(1, activeSchema.addr, nextVal);
    void backend
      .fetchSnapshot()
      .then((snap) => onSnapshotRefresh?.(snap))
      .catch(() => {});
  };

  const dptr = ((snapshot.sfr[SFR.DPH] << 8) | snapshot.sfr[SFR.DPL]) >>> 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, fontFamily: "var(--font-mono)" }}>
      {/* ===== 累计周期 / 等效时间 ===== */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, fontSize: 12 }}>
        <div style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)", borderRadius: 6, padding: "6px 10px" }}>
          <div style={{ color: "var(--text-muted)", fontSize: 12 }}>累计周期</div>
          <div style={{ color: "var(--text-primary)", fontWeight: 600 }}>{totalCycles.toLocaleString()}</div>
        </div>
        <div style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)", borderRadius: 6, padding: "6px 10px" }}>
          <div style={{ color: "var(--text-muted)", fontSize: 12 }}>等效真实时间</div>
          <div style={{ color: "var(--text-primary)", fontWeight: 600 }}>{equivStr}</div>
        </div>
      </div>

      {/* ===== 核心寄存器 ===== */}
      <CollapsibleSection title="核心寄存器（暂停态双击改值）">
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, fontSize: 13 }}>
          <div
            onDblClick={() => startEdit("PC", (v) => backend.writeRegisterOrMem(3, 0, v), 0xffff)}
            style={{ display: "flex", justifyContent: "space-between", cursor: running ? "default" : "pointer" }}
            title="双击编辑 PC (0000–FFFF)"
          >
            <span style={{ color: "var(--text-secondary)" }}>PC</span>
            {regFlash("PC", hex(snapshot.pc, 4))}
          </div>
          <div
            onDblClick={() => startEdit("A", (v) => backend.writeRegisterOrMem(1, 0xe0, v))}
            style={{ display: "flex", justifyContent: "space-between", cursor: running ? "default" : "pointer" }}
            title="双击编辑 A"
          >
            <span style={{ color: "var(--text-secondary)" }}>A (ACC)</span>
            {regFlash("A", hex(snapshot.sfr[SFR.ACC]))}
          </div>
          <div
            onDblClick={() => startEdit("B", (v) => backend.writeRegisterOrMem(1, 0xf0, v))}
            style={{ display: "flex", justifyContent: "space-between", cursor: running ? "default" : "pointer" }}
            title="双击编辑 B"
          >
            <span style={{ color: "var(--text-secondary)" }}>B</span>
            {regFlash("B", hex(snapshot.sfr[SFR.B]))}
          </div>
          <div
            onDblClick={() => startEdit("SP", (v) => backend.writeRegisterOrMem(1, 0x81, v))}
            style={{ display: "flex", justifyContent: "space-between", cursor: running ? "default" : "pointer" }}
            title="双击编辑 SP"
          >
            <span style={{ color: "var(--text-secondary)" }}>SP</span>
            {regFlash("SP", hex(snapshot.sfr[SFR.SP]))}
          </div>
          <div
            onDblClick={() =>
              startEdit(
                "DPTR",
                (v) => {
                  backend.writeRegisterOrMem(1, 0x83, (v >> 8) & 0xff);
                  backend.writeRegisterOrMem(1, 0x82, v & 0xff);
                },
                0xffff,
              )
            }
            style={{
              display: "flex",
              justifyContent: "space-between",
              gridColumn: "1 / -1",
              cursor: running ? "default" : "pointer",
            }}
            title="双击编辑 DPTR (0000–FFFF)"
          >
            <span style={{ color: "var(--text-secondary)" }}>
              DPTR ({hex(snapshot.sfr[SFR.DPH])}:{hex(snapshot.sfr[SFR.DPL])})
            </span>
            <span
              style={{
                display: "inline-block",
                minWidth: 56,
                padding: "1px 6px",
                borderRadius: 4,
                background: changed.has("DPH") || changed.has("DPL") ? "var(--tone-warning-bg)" : "transparent",
                color: changed.has("DPH") || changed.has("DPL") ? "var(--tone-warning-text)" : "var(--text-primary)",
                fontVariantNumeric: "tabular-nums",
                transition: "background 0.2s",
              }}
            >
              {hex(dptr, 4)}
            </span>
          </div>
        </div>
      </CollapsibleSection>

      {/* ===== PSW 位拆解 ===== */}
      <CollapsibleSection title={<>PSW {regFlash("PSW", hex(psw))} · 组{rs}</>}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(8, 1fr)", gap: 3 }}>
          {pswBits.map((b) => {
            const clickable = !running && b.mask !== null;
            return (
              <div
                key={b.label}
                onClick={() => clickable && togglePswBit(b.mask)}
                title={b.mask !== null ? "暂停态点击切换位" : "只读奇偶/保留位"}
                style={{
                  textAlign: "center",
                  padding: "4px 0",
                  borderRadius: 4,
                  fontSize: 12,
                  background: b.on ? "var(--tone-info-bg)" : "var(--bg-panel)",
                  color: b.on ? "var(--tone-info-text)" : "var(--text-muted)",
                  cursor: clickable ? "pointer" : "default",
                  userSelect: "none",
                }}
              >
                <div>{b.label}</div>
                <div style={{ fontWeight: 600 }}>{b.on ? 1 : 0}</div>
              </div>
            );
          })}
        </div>
      </CollapsibleSection>

      {/* ===== 当前寄存器组 R0..R7 ===== */}
      <CollapsibleSection
        title={`寄存器组 ${rs} (R0–R7 @ 0x${rs === 0 ? "00" : rs === 1 ? "08" : rs === 2 ? "10" : "18"})`}
      >
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 5 }}>
          {Array.from({ length: 8 }, (_, i) => {
            const v = snapshot.iram[rs * 8 + i];
            const key = `R${i}`;
            return (
              <div
                key={i}
                onDblClick={() => startEdit(`R${i}`, (nv) => backend.writeRegisterOrMem(0, rs * 8 + i, nv))}
                title="双击编辑（暂停态）"
                style={{
                  padding: "4px 6px",
                  borderRadius: 4,
                  fontSize: 12,
                  background: "var(--bg-panel)",
                  border: changed.has(key) ? "1px solid var(--warning)" : "1px solid var(--border-strong)",
                  cursor: running ? "default" : "pointer",
                }}
              >
                <span style={{ color: "var(--text-muted)", marginRight: 6 }}>R{i}</span>
                {regFlash(key, hex(v))}
              </div>
            );
          })}
        </div>
      </CollapsibleSection>

      {/* ===== 端口 Pin / Latch ===== */}
      <CollapsibleSection title="端口 Pin / Latch">
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
          {Array.from({ length: portCount }, (_, p) => {
            const pinKey = `P${p}P`;
            const latKey = `P${p}L`;
            return (
              <div key={p} style={{ background: "var(--bg-panel)", border: "1px solid var(--border-subtle)", borderRadius: 6, padding: 8, fontSize: 12 }}>
                <div style={{ color: "var(--cyan)", fontWeight: 600, marginBottom: 4 }}>P{p}</div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "var(--text-secondary)", width: 42 }}>Pin</span>
                  <span style={{ color: "var(--text-primary)" }}>
                    {bits8(snapshot.pins[p])} {regFlash(pinKey, hex(snapshot.pins[p]))}
                  </span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "var(--text-secondary)", width: 42 }}>Latch</span>
                  <span style={{ color: "var(--text-primary)" }}>
                    {bits8(snapshot.latches[p])} {regFlash(latKey, hex(snapshot.latches[p]))}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </CollapsibleSection>

      {/* ===== 核心 SFR ===== */}
      <CollapsibleSection title="核心 SFR（单击解码位域 · 暂停态双击改值）">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 5 }}>
          {sfrWatch.map((w) => {
            const decodable = decodableSfrs.includes(w.name);
            const isDecoded = activeSchema?.name === w.name;
            return (
              <div
                key={`${w.name}-${w.off}`}
                onClick={() => {
                  if (decodable) onSelectSfr(w.name);
                }}
                onDblClick={() => {
                  if (!w.editable) return;
                  const off = w.off;
                  startEdit(w.name, (v: number) => {
                    backend.writeRegisterOrMem(1, off + 0x80, v);
                  });
                }}
                style={{
                  padding: "5px 8px",
                  borderRadius: 4,
                  fontSize: 12,
                  background: changed.has(w.name)
                    ? "var(--tone-warning-bg)"
                    : isDecoded
                      ? "var(--tone-info-bg)"
                      : "var(--bg-surface)",
                  border: changed.has(w.name)
                    ? "1px solid var(--warning)"
                    : isDecoded
                      ? "1px solid var(--accent)"
                      : "1px solid var(--border-strong)",
                  cursor: w.editable || decodable ? "pointer" : "default",
                  userSelect: "none",
                }}
                title={
                  decodable
                    ? "单击展开下方位域解码；双击编辑 hex 值（暂停态）"
                    : w.editable
                      ? "双击编辑（暂停态）"
                      : "只读"
                }
              >
                <span style={{ color: isDecoded ? "var(--cyan)" : "var(--text-muted)", marginRight: 6 }}>
                  {w.name}
                </span>
                {regFlash(w.name, hex(snapshot.sfr[w.off]))}
              </div>
            );
          })}
        </div>
      </CollapsibleSection>

      {/* ===== SFR 位域解码器 ===== */}
      {activeSchema && (
        <CollapsibleSection
          defaultOpen={false}
          title={`SFR 位域解码器 · ${activeSchema.name}`}
          meta={`${hex(activeSchema.addr)} · ${activeSchema.title}`}
        >
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
            {decodableSfrs.map((name) => {
              const active = name === activeSchema.name;
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => onSelectSfr(name)}
                  style={{
                    padding: "2px 7px",
                    borderRadius: 4,
                    fontSize: 12,
                    fontFamily: "inherit",
                    border: `1px solid ${active ? "var(--accent)" : "var(--border-subtle)"}`,
                    background: active ? "var(--tone-info-bg)" : "var(--bg-elevated)",
                    color: active ? "var(--tone-info-text)" : "var(--text-secondary)",
                    cursor: "pointer",
                  }}
                >
                  {name}
                </button>
              );
            })}
          </div>

          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: "var(--cyan)" }}>
              {activeSchema.name} ({hex(activeSchema.addr)}) · {activeSchema.title}
            </div>
            <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
              {hex(activeSfrVal)} ({bits8(activeSfrVal)})
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(8, 1fr)", gap: 3 }}>
            {activeSchema.bits.map((b) => {
              const on = ((activeSfrVal >> b.bit) & 1) !== 0;
              const clickable = !running && b.writable !== false;
              return (
                <div
                  key={`${activeSchema.name}-b${b.bit}`}
                  onClick={() => clickable && toggleDecodedBit(b.bit)}
                  title={`bit${b.bit} (${b.name}): ${b.desc}${clickable ? " — 暂停态点击翻转" : ""}`}
                  style={{
                    textAlign: "center",
                    padding: "4px 2px",
                    borderRadius: 4,
                    background: on ? "var(--tone-info-bg)" : "var(--bg-inset)",
                    border: `1px solid ${on ? "var(--tone-info-border)" : "var(--border-subtle)"}`,
                    color: on ? "var(--tone-info-text)" : "var(--text-muted)",
                    cursor: clickable ? "pointer" : "default",
                    userSelect: "none",
                  }}
                >
                  <div style={{ fontSize: 12, opacity: 0.7 }}>{b.bit}</div>
                  <div style={{ fontSize: 12, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {b.name}
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 700 }}>{on ? 1 : 0}</div>
                </div>
              );
            })}
          </div>

          <div style={{ fontSize: 12, color: "var(--text-secondary)", fontFamily: "var(--font-sans)" }}>
            {activeSchema.decodeSummary(activeSfrVal, mcuProfile)}
          </div>
        </div>
        </CollapsibleSection>
      )}

      {editModal}

      <div style={{ display: "flex", gap: 16, fontSize: 12, color: "var(--text-secondary)" }}>
        <span>
          中断活动掩码: <span style={{ color: "var(--text-primary)" }}>{bits8(snapshot.irqActiveMask)}</span>
        </span>
        <span>
          状态:{" "}
          <span style={{ color: snapshot.status ? "var(--danger)" : "var(--success)" }}>
            {snapshot.status === 1 ? "断点命中" : running ? "运行" : "暂停"}
          </span>
        </span>
      </div>
    </div>
  );
}
