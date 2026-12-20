import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { CpuSnapshot, McuProfileInfo, SimulatorBackend } from "../backend/index";
import { ArchId } from "../backend/protocol";
import { getDecodableSfrNames, getSfrBitSchema } from "../backend/sfrBits";
import PeripheralSvdPanel from "./PeripheralSvdPanel";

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

/** 把 snapshot 扁平化成 key -> 数值 的监视字典（用于变化高亮对比） */
function flattenKeys(snap: CpuSnapshot, sfrWatch: readonly SfrWatchItem[]): Record<string, number> {
  if (snap.armCm) {
    const out: Record<string, number> = {
      PC: snap.pc,
      xPSR: snap.armCm.xpsr,
      MSP: snap.armCm.msp,
      PSP: snap.armCm.psp,
      PRIMASK: snap.armCm.primask,
    };
    for (let i = 0; i < 16; i++) out[`R${i}`] = snap.armCm.r[i] ?? 0;
    if (snap.armFpu) {
      out.FPSCR = snap.armFpu.fpscr;
      out.FPCCR = snap.armFpu.fpccr;
      for (let i = 0; i < 32; i++) out[`S${i}`] = snap.armFpu.s[i] ?? 0;
    }
    if (snap.gpio) {
      for (let i = 0; i < snap.gpio.levels.length; i++) out[`GPIO${i}`] = snap.gpio.levels[i] ?? 0;
    }
    return out;
  }
  if (snap.riscv32) {
    const out: Record<string, number> = {
      PC: snap.pc,
      mstatus: snap.riscv32.mstatus,
      mcause: snap.riscv32.mcause,
      mepc: snap.riscv32.mepc,
    };
    for (let i = 0; i < 32; i++) out[`x${i}`] = snap.riscv32.x[i] ?? 0;
    return out;
  }
  if (snap.xtensa) {
    const out: Record<string, number> = {
      PC: snap.pc,
      PS: snap.xtensa.ps,
      SAR: snap.xtensa.sar,
    };
    for (let i = 0; i < 16; i++) out[`A${i}`] = snap.xtensa.a[i] ?? 0;
    return out;
  }
  if (snap.sfr.length < 128 || snap.iram.length < 256) {
    return { PC: snap.pc };
  }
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

const _f32Buf = new ArrayBuffer(4);
const _f32View = new DataView(_f32Buf);
function formatF32Bits(bits: number): string {
  _f32View.setUint32(0, bits >>> 0, true);
  const v = _f32View.getFloat32(0, true);
  if (!Number.isFinite(v)) return Number.isNaN(v) ? "NaN" : v > 0 ? "+Inf" : "-Inf";
  if (v === 0) return Object.is(v, -0) ? "-0.0" : "0.0";
  const abs = Math.abs(v);
  if (abs >= 1e6 || abs < 1e-4) return v.toExponential(3);
  return Number(v.toPrecision(6)).toString();
}

const FPU_ROUND_MODES = ["RN", "RP", "RM", "RZ"] as const;

interface Props {
  backend: SimulatorBackend;
  snapshot: CpuSnapshot | null;
  /** 后端是否处于运行态（决定双击改值/位切换是否允许） */
  running: boolean;
  mcuProfile?: McuProfileInfo | null;
  /** 双击改值后将最新快照回写到父级，立即刷新全界面 */
  onSnapshotRefresh?: (snap: CpuSnapshot) => void;
}

export default function RegisterPanel({
  backend,
  snapshot,
  running,
  mcuProfile,
  onSnapshotRefresh,
}: Props) {
  const [changed, setChanged] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<{
    label: string;
    maxVal: number;
    write: (v: number) => void;
  } | null>(null);
  const [editText, setEditText] = useState("");
  const [selectedSfr, setSelectedSfr] = useState<string>("TMOD");
  const [fpuMode, setFpuMode] = useState<"f32" | "hex">("f32");
  const [fpuExpanded, setFpuExpanded] = useState(false);

  const sfrWatch = useMemo<SfrWatchItem[]>(() => {
    if (!mcuProfile) return DEFAULT_SFR_WATCH;
    return mcuProfile.sfrs
      .filter((s) => s.watch && s.addr >= 0x80)
      .map((s) => ({ name: s.name, off: s.addr - 0x80, editable: s.editable }));
  }, [mcuProfile]);
  const portCount = mcuProfile?.portCount ?? 4;
  const decodableSfrs = useMemo(() => getDecodableSfrNames(mcuProfile), [mcuProfile]);

  const prevRef = useRef<Record<string, number> | null>(null);

  useEffect(() => {
    prevRef.current = null;
    setChanged(new Set());
  }, [mcuProfile?.id]);

  useEffect(() => {
    if (decodableSfrs.length > 0 && !decodableSfrs.includes(selectedSfr)) {
      setSelectedSfr(decodableSfrs[0]);
    }
  }, [decodableSfrs, selectedSfr]);

  // 仅在 snapshot 引用变化时对比高低亮，禁止在渲染体中调用 setState
  useEffect(() => {
    if (!snapshot) {
      prevRef.current = null;
      setChanged((prev) => (prev.size > 0 ? new Set() : prev));
      return;
    }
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

  const totalCycles = Number(snapshot.totalCycles);
  const clockHz = backend.clockHz;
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

  const is32BitArch =
    Boolean(snapshot.armCm || snapshot.riscv32 || snapshot.xtensa) ||
    (snapshot.archId !== undefined && snapshot.archId !== ArchId.Mcs51) ||
    (mcuProfile !== undefined && mcuProfile !== null && mcuProfile.arch !== "mcs51");

  if (is32BitArch) {
    const editModal = editing && (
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
          onInput={(e) => setEditText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") confirmEdit();
            if (e.key === "Escape") setEditing(null);
          }}
          placeholder="hex (0–FFFFFFFF)"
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
    );

    const arm = snapshot.armCm;
    const armFpu = snapshot.armFpu;
    const rv = snapshot.riscv32;
    const xt = snapshot.xtensa;
    const gpio = snapshot.gpio;

    const renderGpio16Banks = () => {
      if (!gpio || gpio.levels.length === 0) return null;
      const isArm = Boolean(arm) || snapshot.archId === ArchId.ArmCm;
      const bankCount = Math.ceil(gpio.levels.length / 2);
      const armBankNames = [
        "GPIOA", "GPIOB", "GPIOC", "GPIOD", "GPIOE", "GPIOF", "GPIOG", "GPIOH", "GPIOI",
      ];
      return (
        <div>
          <div style={{ fontSize: 11, color: "#64748b", marginBottom: 6, textTransform: "uppercase", letterSpacing: 1 }}>
            GPIO 端口状态 (16-bit)
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
            {Array.from({ length: bankCount }, (_, b) => {
              const val = (gpio.levels[b * 2] ?? 0) | ((gpio.levels[b * 2 + 1] ?? 0) << 8);
              const dir = (gpio.dirs[b * 2] ?? 0) | ((gpio.dirs[b * 2 + 1] ?? 0) << 8);
              const bankLabel = isArm
                ? (armBankNames[b] ?? `BANK${b}`)
                : `GPIO${b * 16}–${Math.min(gpio.pinCount - 1, b * 16 + 15)}`;
              return (
                <div key={b} style={{ background: "#0b0d11", padding: "6px 8px", borderRadius: 6, border: "1px solid var(--border-subtle)" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                    <span style={{ color: "#94a3b8" }}>{bankLabel}</span>
                    <span style={{ color: "#e2e8f0" }}>IDR={hex(val, 4)} · DIR={hex(dir, 4)}</span>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(16, 1fr)", gap: 2 }}>
                    {Array.from({ length: 16 }, (_, idx) => {
                      const bit = 15 - idx;
                      const pinIndex = b * 16 + bit;
                      if (!isArm && pinIndex >= gpio.pinCount) {
                        return <div key={bit} style={{ fontSize: 9, padding: "2px 0" }} />;
                      }
                      const high = ((val >> bit) & 1) !== 0;
                      const isOut = ((dir >> bit) & 1) !== 0;
                      const pinTitle = isArm
                        ? `P${String.fromCharCode(65 + b)}${bit}`
                        : `GPIO${pinIndex}`;
                      return (
                        <div
                          key={bit}
                          title={`${pinTitle}: ${high ? "H" : "L"} (${isOut ? "OUT" : "IN"})`}
                          style={{
                            textAlign: "center",
                            fontSize: 9,
                            padding: "2px 0",
                            borderRadius: 2,
                            background: high ? "rgba(34,197,94,0.22)" : "#1e293b",
                            color: high ? "#4ade80" : "#64748b",
                            borderBottom: `2px solid ${isOut ? "#38bdf8" : "#475569"}`,
                          }}
                        >
                          {bit}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      );
    };

    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12, fontFamily: "var(--font-mono)" }}>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, fontSize: 12 }}>
          <div style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)", borderRadius: 6, padding: "6px 10px" }}>
            <div style={{ color: "var(--text-muted)", fontSize: 10 }}>累计周期</div>
            <div style={{ color: "var(--text-primary)", fontWeight: 600 }}>{totalCycles.toLocaleString()}</div>
          </div>
          <div style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)", borderRadius: 6, padding: "6px 10px" }}>
            <div style={{ color: "var(--text-muted)", fontSize: 10 }}>等效真实时间</div>
            <div style={{ color: "var(--text-primary)", fontWeight: 600 }}>{equivStr}</div>
          </div>
        </div>

        {arm && (
          <>
            <div>
              <div style={{ fontSize: 11, color: "#64748b", marginBottom: 6, textTransform: "uppercase", letterSpacing: 1 }}>
                ARM Cortex-M 核心寄存器（暂停态双击改值）
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, fontSize: 12 }}>
                {Array.from({ length: 16 }, (_, i) => {
                  const label = i === 13 ? "SP" : i === 14 ? "LR" : i === 15 ? "PC" : `R${i}`;
                  const v = (arm.r[i] ?? 0) >>> 0;
                  return (
                    <div
                      key={i}
                      onDblClick={() =>
                        startEdit(
                          label,
                          (nv) => backend.writeRegisterOrMem(i === 15 ? 3 : 0, i === 15 ? 0 : i, nv >>> 0),
                          0xffffffff,
                        )
                      }
                      style={{ display: "flex", justifyContent: "space-between", cursor: running ? "default" : "pointer" }}
                    >
                      <span style={{ color: i >= 13 ? "#38bdf8" : "#94a3b8" }}>{label}</span>
                      {regFlash(`R${i}`, hex(v, 8))}
                    </div>
                  );
                })}
                <div
                  onDblClick={() => startEdit("MSP", (nv) => backend.writeRegisterOrMem(0, 17, nv >>> 0), 0xffffffff)}
                  style={{ display: "flex", justifyContent: "space-between", cursor: running ? "default" : "pointer" }}
                  title="双击编辑 MSP"
                >
                  <span style={{ color: "#94a3b8" }}>MSP</span>
                  {regFlash("MSP", hex(arm.msp >>> 0, 8))}
                </div>
                <div
                  onDblClick={() => startEdit("PSP", (nv) => backend.writeRegisterOrMem(0, 18, nv >>> 0), 0xffffffff)}
                  style={{ display: "flex", justifyContent: "space-between", cursor: running ? "default" : "pointer" }}
                  title="双击编辑 PSP"
                >
                  <span style={{ color: "#94a3b8" }}>PSP</span>
                  {regFlash("PSP", hex(arm.psp >>> 0, 8))}
                </div>
              </div>
            </div>
            <div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, fontSize: 11, color: "#64748b", marginBottom: 6 }}>
                <span
                  onDblClick={() => startEdit("xPSR", (nv) => backend.writeRegisterOrMem(0, 16, nv >>> 0), 0xffffffff)}
                  style={{ cursor: running ? "default" : "pointer" }}
                  title="双击编辑 xPSR"
                >
                  xPSR = {hex(arm.xpsr >>> 0, 8)}
                </span>
                <span>·</span>
                <span
                  onDblClick={() => startEdit("PRIMASK", (nv) => backend.writeRegisterOrMem(0, 19, nv & 1), 1)}
                  style={{ cursor: running ? "default" : "pointer" }}
                  title="双击编辑 PRIMASK (0/1)"
                >
                  PRIMASK = {arm.primask & 1}
                </span>
                {arm.basepri !== undefined && (
                  <>
                    <span>·</span>
                    <span
                      onDblClick={() => startEdit("BASEPRI", (nv) => backend.writeRegisterOrMem(0, 20, nv & 0xf0), 0xff)}
                      style={{ cursor: running ? "default" : "pointer" }}
                      title="双击编辑 BASEPRI (高 4 位优先级)"
                    >
                      BASEPRI = {hex(arm.basepri & 0xff, 2)}
                    </span>
                  </>
                )}
                {arm.faultmask !== undefined && (
                  <>
                    <span>·</span>
                    <span
                      onDblClick={() => startEdit("FAULTMASK", (nv) => backend.writeRegisterOrMem(0, 21, nv & 1), 1)}
                      style={{ cursor: running ? "default" : "pointer" }}
                      title="双击编辑 FAULTMASK (0/1)"
                    >
                      FAULTMASK = {arm.faultmask & 1}
                    </span>
                  </>
                )}
                {arm.control !== undefined && (
                  <>
                    <span>·</span>
                    <span
                      onDblClick={() => startEdit("CONTROL", (nv) => backend.writeRegisterOrMem(0, 22, nv & 7), 7)}
                      style={{ cursor: running ? "default" : "pointer" }}
                      title="双击编辑 CONTROL (0..7)"
                    >
                      CONTROL = {hex(arm.control & 7, 1)}
                    </span>
                  </>
                )}
                <span>· EXC = {arm.xpsr & 0x1ff}</span>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 4 }}>
                {[
                  { label: "N", on: ((arm.xpsr >>> 31) & 1) !== 0 },
                  { label: "Z", on: ((arm.xpsr >>> 30) & 1) !== 0 },
                  { label: "C", on: ((arm.xpsr >>> 29) & 1) !== 0 },
                  { label: "V", on: ((arm.xpsr >>> 28) & 1) !== 0 },
                ].map((f) => (
                  <div
                    key={f.label}
                    style={{
                      textAlign: "center",
                      padding: "4px 2px",
                      borderRadius: 4,
                      background: f.on ? "rgba(59,130,246,0.22)" : "#0b0d11",
                      color: f.on ? "#60a5fa" : "#475569",
                      border: `1px solid ${f.on ? "#3b82f6" : "#1e293b"}`,
                      fontSize: 11,
                      fontWeight: 600,
                    }}
                  >
                    {f.label}={f.on ? "1" : "0"}
                  </div>
                ))}
              </div>
            </div>

            {armFpu && (
              <div style={{ background: "#0b0d11", border: "1px solid var(--border-subtle)", borderRadius: 6, padding: "8px 10px" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6, gap: 6 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 11, color: "#64748b", textTransform: "uppercase", letterSpacing: 1 }}>
                      FPv4-SP FPU
                    </span>
                    {(armFpu.fpccr & 1) !== 0 && (
                      <span
                        title="FPCCR.LSPACT=1: 延迟浮点上下文压栈待冲刷"
                        style={{
                          fontSize: 10,
                          padding: "0 5px",
                          borderRadius: 3,
                          background: "rgba(245,158,11,0.22)",
                          color: "#fbbf24",
                          border: "1px solid rgba(245,158,11,0.5)",
                        }}
                      >
                        LSPACT
                      </span>
                    )}
                  </div>
                  <div style={{ display: "flex", gap: 4 }}>
                    <button
                      type="button"
                      onClick={() => setFpuMode((m) => (m === "f32" ? "hex" : "f32"))}
                      style={{
                        padding: "1px 6px",
                        fontSize: 10,
                        borderRadius: 3,
                        border: "1px solid #334155",
                        background: "#1e293b",
                        color: "#94a3b8",
                        cursor: "pointer",
                        fontFamily: "inherit",
                      }}
                    >
                      {fpuMode === "f32" ? "f32" : "hex"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setFpuExpanded((e) => !e)}
                      style={{
                        padding: "1px 6px",
                        fontSize: 10,
                        borderRadius: 3,
                        border: "1px solid #334155",
                        background: "#1e293b",
                        color: "#94a3b8",
                        cursor: "pointer",
                        fontFamily: "inherit",
                      }}
                    >
                      {fpuExpanded ? "收起 S16–S31" : "展开 S16–S31"}
                    </button>
                  </div>
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, fontSize: 11, color: "#94a3b8", marginBottom: 6 }}>
                  <span
                    onDblClick={() => startEdit("FPSCR", (nv) => backend.writeRegisterOrMem(0, 64, nv >>> 0), 0xffffffff)}
                    style={{ cursor: running ? "default" : "pointer" }}
                    title="双击编辑 FPSCR"
                  >
                    FPSCR={regFlash("FPSCR", hex(armFpu.fpscr >>> 0, 8))}
                  </span>
                  <span>RM={FPU_ROUND_MODES[(armFpu.fpscr >>> 22) & 0x03]}</span>
                  <span>FZ={(armFpu.fpscr >>> 24) & 1}</span>
                  <span>FPCCR={hex(armFpu.fpccr >>> 0, 8)}</span>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, fontSize: 11 }}>
                  {Array.from({ length: fpuExpanded ? 32 : 16 }, (_, i) => {
                    const bits = (armFpu.s[i] ?? 0) >>> 0;
                    const display = fpuMode === "f32" ? formatF32Bits(bits) : hex(bits, 8);
                    return (
                      <div
                        key={i}
                        onDblClick={() =>
                          startEdit(
                            `S${i}`,
                            (nv) => backend.writeRegisterOrMem(0, 32 + i, nv >>> 0),
                            0xffffffff,
                          )
                        }
                        title={`S${i}: ${formatF32Bits(bits)} (${hex(bits, 8)}) · 双击按 Hex 修改`}
                        style={{ display: "flex", justifyContent: "space-between", cursor: running ? "default" : "pointer" }}
                      >
                        <span style={{ color: "#94a3b8" }}>S{i}</span>
                        {regFlash(`S${i}`, display)}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        )}

        {rv && (
          <div>
            <div style={{ fontSize: 11, color: "#64748b", marginBottom: 6 }}>
              RISC-V RV32 寄存器（暂停态双击改值）· mstatus={hex(rv.mstatus >>> 0, 8)} mcause={hex(rv.mcause >>> 0, 8)}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, fontSize: 12 }}>
              <div
                onDblClick={() => startEdit("pc", (nv) => backend.writeRegisterOrMem(3, 0, nv >>> 0), 0xffffffff)}
                style={{ display: "flex", justifyContent: "space-between", cursor: running ? "default" : "pointer" }}
              >
                <span style={{ color: "#38bdf8" }}>pc</span>
                {regFlash("PC", hex(rv.pc >>> 0, 8))}
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "#94a3b8" }}>mepc</span>
                {regFlash("mepc", hex(rv.mepc >>> 0, 8))}
              </div>
              {Array.from({ length: 32 }, (_, i) => (
                <div
                  key={i}
                  onDblClick={
                    i > 0
                      ? () => startEdit(`x${i}`, (nv) => backend.writeRegisterOrMem(0, i, nv >>> 0), 0xffffffff)
                      : undefined
                  }
                  style={{ display: "flex", justifyContent: "space-between", cursor: i > 0 && !running ? "pointer" : "default" }}
                >
                  <span style={{ color: "#94a3b8" }}>x{i}</span>
                  {regFlash(`x${i}`, hex((rv.x[i] ?? 0) >>> 0, 8))}
                </div>
              ))}
            </div>
          </div>
        )}

        {xt && (
          <div>
            <div style={{ fontSize: 11, color: "#64748b", marginBottom: 6 }}>
              Xtensa LX6/LX7 寄存器 · PS={hex(xt.ps >>> 0, 8)} SAR={xt.sar}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, fontSize: 12 }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "#38bdf8" }}>PC</span>
                {regFlash("PC", hex(xt.pc >>> 0, 8))}
              </div>
              {Array.from({ length: 16 }, (_, i) => (
                <div key={i} style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "#94a3b8" }}>A{i}</span>
                  {regFlash(`A${i}`, hex((xt.a[i] ?? 0) >>> 0, 8))}
                </div>
              ))}
            </div>
          </div>
        )}

        {renderGpio16Banks()}
        <PeripheralSvdPanel
          backend={backend}
          snapshot={snapshot}
          running={running}
          mcuProfile={mcuProfile}
          onSnapshotRefresh={onSnapshotRefresh}
        />
        {editModal}

        <div style={{ display: "flex", gap: 16, fontSize: 12, color: "#94a3b8" }}>
          <span>
            状态:{" "}
            <span style={{ color: snapshot.status === 1 || snapshot.status === 2 || snapshot.status === 4 ? "#ef4444" : snapshot.status === 3 ? "#38bdf8" : "#22c55e" }}>
              {snapshot.status === 1
                ? "断点命中"
                : snapshot.status === 2
                  ? "硬件异常"
                  : snapshot.status === 3
                    ? "休眠/停机"
                    : snapshot.status === 4
                      ? "QEMU 断开"
                      : running
                        ? "运行"
                        : "暂停"}
            </span>
          </span>
        </div>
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
          <div style={{ color: "var(--text-muted)", fontSize: 10 }}>累计周期</div>
          <div style={{ color: "var(--text-primary)", fontWeight: 600 }}>{totalCycles.toLocaleString()}</div>
        </div>
        <div style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)", borderRadius: 6, padding: "6px 10px" }}>
          <div style={{ color: "var(--text-muted)", fontSize: 10 }}>等效真实时间</div>
          <div style={{ color: "var(--text-primary)", fontWeight: 600 }}>{equivStr}</div>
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
        <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 6, textTransform: "uppercase", letterSpacing: 1 }}>
          核心 SFR（单击解码位域 · 暂停态双击改值）
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 5 }}>
          {sfrWatch.map((w) => {
            const decodable = decodableSfrs.includes(w.name);
            const isDecoded = activeSchema?.name === w.name;
            return (
              <div
                key={`${w.name}-${w.off}`}
                onClick={() => {
                  if (decodable) setSelectedSfr(w.name);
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
                    ? "rgba(234,179,8,0.2)"
                    : isDecoded
                    ? "rgba(59,130,246,0.14)"
                    : "var(--bg-surface)",
                  border: changed.has(w.name)
                    ? "1px solid #facc15"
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
      </div>

      {/* ===== SFR 位域解码器 (P1) ===== */}
      {activeSchema && (
        <div
          style={{
            padding: "9px 10px",
            borderRadius: 6,
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
            {decodableSfrs.map((name) => {
              const active = name === activeSchema.name;
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => setSelectedSfr(name)}
                  style={{
                    padding: "2px 7px",
                    borderRadius: 4,
                    fontSize: 10,
                    fontFamily: "inherit",
                    border: `1px solid ${active ? "var(--accent)" : "var(--border-subtle)"}`,
                    background: active ? "rgba(59,130,246,0.22)" : "var(--bg-elevated)",
                    color: active ? "#93c5fd" : "var(--text-secondary)",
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
            <div style={{ fontSize: 11, color: "var(--text-secondary)" }}>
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
                    background: on ? "rgba(59,130,246,0.22)" : "var(--bg-inset)",
                    border: `1px solid ${on ? "rgba(59,130,246,0.5)" : "var(--border-subtle)"}`,
                    color: on ? "#93c5fd" : "var(--text-muted)",
                    cursor: clickable ? "pointer" : "default",
                    userSelect: "none",
                  }}
                >
                  <div style={{ fontSize: 9, opacity: 0.7 }}>{b.bit}</div>
                  <div style={{ fontSize: 10, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {b.name}
                  </div>
                  <div style={{ fontSize: 11, fontWeight: 700 }}>{on ? 1 : 0}</div>
                </div>
              );
            })}
          </div>

          <div style={{ fontSize: 11, color: "var(--text-secondary)", fontFamily: "var(--font-sans)" }}>
            {activeSchema.decodeSummary(activeSfrVal, mcuProfile)}
          </div>
        </div>
      )}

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
            onInput={(e) => setEditText(e.currentTarget.value)}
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
