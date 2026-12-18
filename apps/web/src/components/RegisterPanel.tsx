import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { CpuSnapshot, McuProfileInfo, SimulatorBackend } from "../backend/index";

/** SFR 偏移（addr - 0x80） */
const SFR = {
  SP: 1, DPL: 2, DPH: 3,
  PCON: 7, TCON: 8, TMOD: 9,
  TL0: 0x0a, TL1: 0x0b, TH0: 0x0c, TH1: 0x0d,
  SCON: 0x18, SBUF: 0x19,
  IE: 0x28, IP: 0x38,
  T2CON: 0x48, RCAP2L: 0x4a, RCAP2H: 0x4b, TL2: 0x4c, TH2: 0x4d,
  PSW: 0x50, ACC: 0x60, B: 0x70,
} as const;

interface SfrWatchItem {
  name: string;
  off: number;
  editable: boolean;
}

/** 默认核心 SFR 监视列表（profile 未就绪时回退使用） */
const DEFAULT_SFR_WATCH: SfrWatchItem[] = [
  { name: "SP", off: SFR.SP, editable: true },
  { name: "PCON", off: SFR.PCON, editable: true },
  { name: "TMOD", off: SFR.TMOD, editable: true },
  { name: "TCON", off: SFR.TCON, editable: true },
  { name: "TH0", off: SFR.TH0, editable: true },
  { name: "TL0", off: SFR.TL0, editable: true },
  { name: "TH1", off: SFR.TH1, editable: true },
  { name: "TL1", off: SFR.TL1, editable: true },
  { name: "SCON", off: SFR.SCON, editable: true },
  { name: "IE", off: SFR.IE, editable: true },
  { name: "IP", off: SFR.IP, editable: true },
  { name: "T2CON", off: SFR.T2CON, editable: true },
  { name: "RCAP2H", off: SFR.RCAP2H, editable: true },
  { name: "RCAP2L", off: SFR.RCAP2L, editable: true },
  { name: "TH2", off: SFR.TH2, editable: true },
  { name: "TL2", off: SFR.TL2, editable: true },
];

/** 速度倍率档位（0.1x ~ 5x） */
export const SPEED_STEPS = [0.1, 0.25, 0.5, 1, 2, 5] as const;

/** 把 snapshot 扁平化成 key -> 数值 的监视字典（用于变化高亮对比） */
function flattenKeys(snap: CpuSnapshot, sfrWatch: readonly SfrWatchItem[]): Record<string, number> {
  const psw = snap.sfr[SFR.PSW];
  const rs = (psw >> 3) & 0x03;
  const base = rs * 8;
  const out: Record<string, number> = {
    PC: snap.pc,
    A: snap.sfr[SFR.ACC],
    B: snap.sfr[SFR.B],
    DPH: snap.sfr[SFR.DPH],
    DPL: snap.sfr[SFR.DPL],
    PSW: psw,
    P0P: snap.pins[0], P1P: snap.pins[1], P2P: snap.pins[2], P3P: snap.pins[3],
    P0L: snap.latches[0], P1L: snap.latches[1], P2L: snap.latches[2], P3L: snap.latches[3],
  };
  for (let i = 0; i < 8; i++) out[`R${i}`] = snap.iram[base + i];
  for (const w of sfrWatch) out[w.name] = snap.sfr[w.off];
  return out;
}

/** 8 位二进制显示（bit7..bit0） */
function bits8(v: number): string {
  let s = "";
  for (let b = 7; b >= 0; b--) s += (v >> b) & 1;
  return s;
}

const hex = (v: number, len = 2) =>
  "0x" + v.toString(16).toUpperCase().padStart(len, "0");

interface Props {
  backend: SimulatorBackend;
  snapshot: CpuSnapshot | null;
  /** 后端是否处于运行态（决定双击改值是否允许） */
  running: boolean;
  mcuProfile?: McuProfileInfo | null;
  /** 速度倍率变化回调（由父级持有 state 以便 UI 重绘） */
  onSpeedChange?: (v: number) => void;
  /** 双击改值后将最新快照回写到父级，立即刷新全界面 */
  onSnapshotRefresh?: (snap: CpuSnapshot) => void;
}

export default function RegisterPanel({
  backend,
  snapshot,
  running,
  mcuProfile,
  onSpeedChange,
  onSnapshotRefresh,
}: Props) {
  const [changed, setChanged] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<{
    label: string;
    maxVal: number;
    write: (v: number) => void;
  } | null>(null);
  const [editText, setEditText] = useState("");
  const [fps, setFps] = useState(0);

  const sfrWatch = useMemo<SfrWatchItem[]>(() => {
    if (!mcuProfile) return DEFAULT_SFR_WATCH;
    return mcuProfile.sfrs
      .filter((s) => s.watch && s.addr >= 0x80)
      .map((s) => ({ name: s.name, off: s.addr - 0x80, editable: s.editable }));
  }, [mcuProfile]);
  const portCount = mcuProfile?.portCount ?? 4;

  const prevRef = useRef<Record<string, number> | null>(null);
  const fpsRef = useRef({ frames: 0, t0: performance.now() });

  useEffect(() => {
    prevRef.current = null;
    setChanged(new Set());
  }, [mcuProfile?.id]);

  useEffect(() => {
    const id = setInterval(() => {
      const now = performance.now();
      const dt = Math.max(1, now - fpsRef.current.t0);
      setFps(Math.round((fpsRef.current.frames * 1000) / dt));
      fpsRef.current = { frames: 0, t0: now };
    }, 1000);
    return () => clearInterval(id);
  }, []);

  // 仅在 snapshot 引用变化时计数与对比高低亮，禁止在渲染体中调用 setState
  useEffect(() => {
    if (!snapshot) {
      prevRef.current = null;
      setChanged((prev) => (prev.size > 0 ? new Set() : prev));
      return;
    }
    fpsRef.current.frames++;
    const curKeys = flattenKeys(snapshot, sfrWatch);
    const prev = prevRef.current;
    if (prev) {
      const next = new Set<string>();
      for (const k of Object.keys(curKeys)) {
        if (prev[k] !== undefined && prev[k] !== curKeys[k]) next.add(k);
      }
      setChanged((old) => (next.size === 0 && old.size === 0 ? old : next));
    }
    prevRef.current = curKeys;
  }, [snapshot, sfrWatch]);

  /** 双击改值入口：仅暂停态允许 */
  const startEdit = useCallback(
    (label: string, write: (v: number) => void, maxVal = 0xff) => {
      if (running) return;
      setEditing({ label, maxVal, write });
      setEditText("");
    },
    [running],
  );

  /** 确认编辑：解析 hex 并写入，随后拉取快照回写父级状态 */
  const confirmEdit = useCallback(() => {
    if (!editing) return;
    const raw = editText.trim().replace(/^0[xX]/i, "");
    const v = raw === "" ? 0 : parseInt(raw, 16);
    if (!Number.isNaN(v) && v >= 0 && v <= editing.maxVal) {
      editing.write(v & editing.maxVal);
      void backend
        .fetchSnapshot()
        .then((snap) => {
          onSnapshotRefresh?.(snap);
        })
        .catch(() => {});
    }
    setEditing(null);
    setEditText("");
  }, [editing, editText, backend, onSnapshotRefresh]);

  if (!snapshot) {
    return (
      <div style={{ padding: 16, color: "#64748b", fontSize: 13 }}>
        等待快照…
      </div>
    );
  }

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
      .then((snap) => {
        onSnapshotRefresh?.(snap);
      })
      .catch(() => {});
  };

  const totalCycles = Number(snapshot.totalCycles);
  const clockHz = backend.clockHz;
  const speed = backend.speedMultiplier;
  const equivMs = clockHz > 0 ? totalCycles * ((backend.cyclesPerMachine * 1000) / clockHz) : 0;
  const equivStr =
    equivMs < 1000 ? `${equivMs.toFixed(2)} ms` : `${(equivMs / 1000).toFixed(3)} s`;

  const regFlash = (key: string, text: string) => (
    <span style={{
      display: "inline-block",
      minWidth: 56,
      padding: "1px 6px",
      borderRadius: 4,
      background: changed.has(key) ? "rgba(234,179,8,0.25)" : "transparent",
      color: changed.has(key) ? "#facc15" : "#e2e8f0",
      fontVariantNumeric: "tabular-nums",
      transition: "background 0.2s",
    }}>{text}</span>
  );

  const dptr = ((snapshot.sfr[SFR.DPH] << 8) | snapshot.sfr[SFR.DPL]) >>> 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}>
      {/* ===== 速度控制 ===== */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 0", borderBottom: "1px solid #334155" }}>
        <span style={{ fontSize: 13, color: "#94a3b8" }}>速度</span>
        <input
          type="range"
          min={0} max={SPEED_STEPS.length - 1}
          step={1}
          value={Math.max(0, SPEED_STEPS.indexOf(speed as (typeof SPEED_STEPS)[number]))}
          onChange={(e) => {
            const v = SPEED_STEPS[Number(e.currentTarget.value)];
            backend.speedMultiplier = v;
            onSpeedChange?.(v);
          }}
          style={{ flex: 1, accentColor: "#3b82f6" }}
        />
        <span style={{ fontSize: 13, color: "#3b82f6", fontWeight: 600, width: 36, textAlign: "right" }}>
          {speed}x
        </span>
      </div>

      {/* ===== 累计周期 / 时间 / FPS ===== */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, fontSize: 12 }}>
        <div style={{ background: "#161b22", borderRadius: 6, padding: 8 }}>
          <div style={{ color: "#64748b", fontSize: 11 }}>周期</div>
          <div style={{ color: "#e2e8f0", fontWeight: 600 }}>{totalCycles.toLocaleString()}</div>
        </div>
        <div style={{ background: "#161b22", borderRadius: 6, padding: 8 }}>
          <div style={{ color: "#64748b", fontSize: 11 }}>等效时间</div>
          <div style={{ color: "#e2e8f0", fontWeight: 600 }}>{equivStr}</div>
        </div>
        <div style={{ background: "#161b22", borderRadius: 6, padding: 8 }}>
          <div style={{ color: "#64748b", fontSize: 11 }}>实际 FPS</div>
          <div style={{ color: "#e2e8f0", fontWeight: 600 }}>{fps}</div>
        </div>
      </div>

      {/* ===== 核心寄存器 ===== */}
      <div>
        <div style={{ fontSize: 11, color: "#64748b", marginBottom: 6, textTransform: "uppercase", letterSpacing: 1 }}>核心寄存器（暂停态双击改值）</div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, fontSize: 13 }}>
          <div
            onDblClick={() => startEdit("PC", (v) => backend.writeRegisterOrMem(3, 0, v), 0xffff)}
            style={{ display: "flex", justifyContent: "space-between", cursor: running ? "default" : "pointer" }}
            title="双击编辑 PC (0000–FFFF)"
          >
            <span style={{ color: "#94a3b8" }}>PC</span>
            {regFlash("PC", hex(snapshot.pc, 4))}
          </div>
          <div
            onDblClick={() => startEdit("A", (v) => backend.writeRegisterOrMem(1, 0xe0, v))}
            style={{ display: "flex", justifyContent: "space-between", cursor: running ? "default" : "pointer" }}
            title="双击编辑 A"
          >
            <span style={{ color: "#94a3b8" }}>A (ACC)</span>
            {regFlash("A", hex(snapshot.sfr[SFR.ACC]))}
          </div>
          <div
            onDblClick={() => startEdit("B", (v) => backend.writeRegisterOrMem(1, 0xf0, v))}
            style={{ display: "flex", justifyContent: "space-between", cursor: running ? "default" : "pointer" }}
            title="双击编辑 B"
          >
            <span style={{ color: "#94a3b8" }}>B</span>
            {regFlash("B", hex(snapshot.sfr[SFR.B]))}
          </div>
          <div
            onDblClick={() => startEdit("SP", (v) => backend.writeRegisterOrMem(1, 0x81, v))}
            style={{ display: "flex", justifyContent: "space-between", cursor: running ? "default" : "pointer" }}
            title="双击编辑 SP"
          >
            <span style={{ color: "#94a3b8" }}>SP</span>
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
            <span style={{ color: "#94a3b8" }}>DPTR ({hex(snapshot.sfr[SFR.DPH])}:{hex(snapshot.sfr[SFR.DPL])})</span>
            <span style={{
              display: "inline-block",
              minWidth: 56,
              padding: "1px 6px",
              borderRadius: 4,
              background: changed.has("DPH") || changed.has("DPL") ? "rgba(234,179,8,0.25)" : "transparent",
              color: changed.has("DPH") || changed.has("DPL") ? "#facc15" : "#e2e8f0",
              fontVariantNumeric: "tabular-nums",
              transition: "background 0.2s",
            }}>{hex(dptr, 4)}</span>
          </div>
        </div>
      </div>

      {/* ===== PSW 位拆解 ===== */}
      <div>
        <div style={{ fontSize: 11, color: "#64748b", marginBottom: 6, textTransform: "uppercase", letterSpacing: 1 }}>
          PSW {regFlash("PSW", hex(psw))} · 组{rs}
        </div>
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
                  fontSize: 11,
                  background: b.on ? "rgba(59,130,246,0.25)" : "#161b22",
                  color: b.on ? "#60a5fa" : "#64748b",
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
      </div>

      {/* ===== 当前寄存器组 R0..R7 ===== */}
      <div>
        <div style={{ fontSize: 11, color: "#64748b", marginBottom: 6, textTransform: "uppercase", letterSpacing: 1 }}>
          寄存器组 {rs} (R0–R7 @ 0x{rs === 0 ? "00" : rs === 1 ? "08" : rs === 2 ? "10" : "18"})
        </div>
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
                  background: "#161b22",
                  border: changed.has(key) ? "1px solid #facc15" : "1px solid #334155",
                  cursor: running ? "default" : "pointer",
                }}
              >
                <span style={{ color: "#64748b", marginRight: 6 }}>R{i}</span>
                {regFlash(key, hex(v))}
              </div>
            );
          })}
        </div>
      </div>

      {/* ===== 端口 Pin / Latch ===== */}
      <div>
        <div style={{ fontSize: 11, color: "#64748b", marginBottom: 6, textTransform: "uppercase", letterSpacing: 1 }}>
          端口 Pin / Latch
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
          {Array.from({ length: portCount }, (_, p) => {
            const pinKey = `P${p}P`, latKey = `P${p}L`;
            return (
              <div key={p} style={{ background: "#161b22", borderRadius: 6, padding: 8, fontSize: 12 }}>
                <div style={{ color: "#38bdf8", fontWeight: 600, marginBottom: 4 }}>P{p}</div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "#94a3b8", width: 42 }}>Pin</span>
                  <span style={{ color: "#e2e8f0" }}>{bits8(snapshot.pins[p])} {regFlash(pinKey, hex(snapshot.pins[p]))}</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "#94a3b8", width: 42 }}>Latch</span>
                  <span style={{ color: "#e2e8f0" }}>{bits8(snapshot.latches[p])} {regFlash(latKey, hex(snapshot.latches[p]))}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* ===== 核心 SFR ===== */}
      <div>
        <div style={{ fontSize: 11, color: "#64748b", marginBottom: 6, textTransform: "uppercase", letterSpacing: 1 }}>
          核心 SFR（暂停态双击改值）
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 5 }}>
          {sfrWatch.map((w) => (
            <div
              key={`${w.name}-${w.off}`}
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
                background: changed.has(w.name) ? "rgba(234,179,8,0.2)" : "#161b22",
                border: changed.has(w.name) ? "1px solid #facc15" : "1px solid #334155",
                cursor: w.editable ? "pointer" : "default",
                userSelect: "none",
              }}
              title={w.editable ? "双击编辑（暂停态）" : "只读"}
            >
              <span style={{ color: "#64748b", marginRight: 6 }}>{w.name}</span>
              {regFlash(w.name, hex(snapshot.sfr[w.off]))}
            </div>
          ))}
        </div>
      </div>

      {/* ===== 双击改值输入框 ===== */}
      {editing && (
        <div style={{
          display: "flex",
          gap: 8,
          alignItems: "center",
          padding: "8px 10px",
          background: "rgba(59,130,246,0.1)",
          border: "1px solid #3b82f6",
          borderRadius: 6,
          fontSize: 13,
        }}>
          <span style={{ color: "#60a5fa", fontWeight: 600 }}>{editing.label} =</span>
          <input
            autoFocus
            value={editText}
            onChange={(e) => setEditText(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") confirmEdit();
              if (e.key === "Escape") setEditing(null);
            }}
            placeholder={editing.maxVal > 0xff ? "hex (0–FFFF)" : "hex (0–FF)"}
            style={{
              flex: 1,
              padding: "4px 8px",
              background: "#0b0d11",
              border: "1px solid #334155",
              borderRadius: 4,
              color: "#e2e8f0",
              fontFamily: "inherit",
            }}
          />
          <button onClick={confirmEdit} style={{ padding: "4px 10px", background: "#22c55e", border: "none", borderRadius: 4, color: "#fff", cursor: "pointer" }}>确认</button>
          <button onClick={() => setEditing(null)} style={{ padding: "4px 10px", background: "#64748b", border: "none", borderRadius: 4, color: "#fff", cursor: "pointer" }}>取消</button>
        </div>
      )}

      {/* ===== 中断活动掩码 ===== */}
      <div style={{ display: "flex", gap: 16, fontSize: 12, color: "#94a3b8" }}>
        <span>中断活动掩码: <span style={{ color: "#e2e8f0" }}>{bits8(snapshot.irqActiveMask)}</span></span>
        <span>状态: <span style={{ color: snapshot.status ? "#ef4444" : "#22c55e" }}>{snapshot.status === 1 ? "断点命中" : running ? "运行" : "暂停"}</span></span>
      </div>
    </div>
  );
}
