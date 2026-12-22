import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { CpuSnapshot, McuProfileInfo, SimulatorBackend } from "../backend/index";
import { ArchId } from "../backend/protocol";
import { getDecodableSfrNames } from "../backend/sfrBits";
import Mcs51Registers from "./registers/Mcs51Registers";
import MultiArchRegisters from "./registers/MultiArchRegisters";
import { DEFAULT_SFR_WATCH, flattenKeys, type SfrWatchItem } from "./registers/shared";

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

  // 仅在 snapshot 引用变化时对比高亮，禁止在渲染体中调用 setState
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

  const startEdit = useCallback(
    (label: string, write: (v: number) => void, maxVal = 0xff) => {
      if (running) return;
      setEditing({ label, maxVal, write });
      setEditText("");
    },
    [running],
  );

  const confirmEdit = useCallback(() => {
    if (!editing) return;
    const raw = editText.trim().replace(/^0[xX]/i, "");
    const v = raw === "" ? 0 : parseInt(raw, 16);
    if (!Number.isNaN(v) && v >= 0 && v <= editing.maxVal) {
      editing.write(v & editing.maxVal);
      void backend
        .fetchSnapshot()
        .then((snap) => onSnapshotRefresh?.(snap))
        .catch(() => {});
    }
    setEditing(null);
    setEditText("");
  }, [editing, editText, backend, onSnapshotRefresh]);

  if (!snapshot) {
    return (
      <div style={{ padding: 16, color: "var(--text-muted)", fontSize: 13 }}>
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
    <span
      style={{
        display: "inline-block",
        minWidth: 56,
        padding: "1px 6px",
        borderRadius: 4,
        background: changed.has(key) ? "var(--tone-warning-bg)" : "transparent",
        color: changed.has(key) ? "var(--tone-warning-text)" : "var(--text-primary)",
        fontVariantNumeric: "tabular-nums",
        transition: "background 0.2s",
      }}
    >
      {text}
    </span>
  );

  const editModal = editing && (
    <div
      style={{
        display: "flex",
        gap: 8,
        alignItems: "center",
        padding: "8px 10px",
        background: "var(--tone-info-bg)",
        border: "1px solid var(--accent)",
        borderRadius: 6,
        fontSize: 13,
      }}
    >
      <span style={{ color: "var(--tone-info-text)", fontWeight: 600 }}>{editing.label} =</span>
      <input
        autoFocus
        value={editText}
        onInput={(e) => setEditText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") confirmEdit();
          if (e.key === "Escape") setEditing(null);
        }}
        placeholder={
          editing.maxVal > 0xffff
            ? "hex (0–FFFFFFFF)"
            : editing.maxVal > 0xff
              ? "hex (0–FFFF)"
              : "hex (0–FF)"
        }
        style={{
          flex: 1,
          padding: "4px 8px",
          background: "var(--bg-inset)",
          border: "1px solid var(--border-strong)",
          borderRadius: 4,
          color: "var(--text-primary)",
          fontFamily: "inherit",
        }}
      />
      <button type="button" className="btn btn-success btn-sm" onClick={confirmEdit}>
        确认
      </button>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}>
        取消
      </button>
    </div>
  );

  const is32BitArch =
    Boolean(snapshot.armCm || snapshot.riscv32 || snapshot.xtensa) ||
    (snapshot.archId !== undefined && snapshot.archId !== ArchId.Mcs51) ||
    (mcuProfile !== undefined && mcuProfile !== null && mcuProfile.arch !== "mcs51");

  if (is32BitArch) {
    return (
      <MultiArchRegisters
        backend={backend}
        snapshot={snapshot}
        running={running}
        mcuProfile={mcuProfile}
        startEdit={startEdit}
        regFlash={regFlash}
        onSnapshotRefresh={onSnapshotRefresh}
        editModal={editModal}
        equivStr={equivStr}
        totalCycles={totalCycles}
      />
    );
  }

  return (
    <Mcs51Registers
      backend={backend}
      snapshot={snapshot}
      running={running}
      mcuProfile={mcuProfile}
      changed={changed}
      sfrWatch={sfrWatch}
      portCount={portCount}
      decodableSfrs={decodableSfrs}
      selectedSfr={selectedSfr}
      onSelectSfr={setSelectedSfr}
      startEdit={startEdit}
      regFlash={regFlash}
      onSnapshotRefresh={onSnapshotRefresh}
      editModal={editModal}
      equivStr={equivStr}
      totalCycles={totalCycles}
    />
  );
}
