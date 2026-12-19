import { useCallback, useEffect, useMemo, useState } from "preact/hooks";
import type { CpuSnapshot, McuProfileInfo, SimulatorBackend } from "../backend/index";
import {
  decodeBitField,
  formatFieldValue,
  getPeripheralGroupsForProfile,
} from "../backend/svdCatalog";

interface Props {
  backend: SimulatorBackend;
  snapshot: CpuSnapshot | null;
  running: boolean;
  mcuProfile?: McuProfileInfo | null;
}

const hex8 = (v: number) => `0x${(v >>> 0).toString(16).toUpperCase().padStart(8, "0")}`;

export default function PeripheralSvdPanel({ backend, snapshot, running, mcuProfile }: Props) {
  const groups = useMemo(() => getPeripheralGroupsForProfile(mcuProfile), [mcuProfile]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [regValues, setRegValues] = useState<Record<number, number>>({});
  const [loading, setLoading] = useState(false);

  const activeGroup = useMemo(
    () => groups.find((g) => g.id === selectedId) ?? groups[0] ?? null,
    [groups, selectedId],
  );

  useEffect(() => {
    if (groups.length > 0 && !groups.some((g) => g.id === selectedId)) {
      setSelectedId(groups[0].id);
    }
  }, [groups, selectedId]);

  const refreshGroup = useCallback(async () => {
    if (!activeGroup) return;
    setLoading(true);
    try {
      const entries = await Promise.all(
        activeGroup.registers.map(async (reg) => {
          const bytes = await backend.readMemory(2, reg.addr, 4);
          if (bytes.length < 4) return [reg.addr, 0] as const;
          const v =
            (bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) >>> 0;
          return [reg.addr, v] as const;
        }),
      );
      const next: Record<number, number> = {};
      for (const [addr, v] of entries) next[addr] = v;
      setRegValues(next);
    } catch {
      // 忽略暂不支持 MMIO 读的后端（例如 QEMU 运行中）
    } finally {
      setLoading(false);
    }
  }, [activeGroup, backend]);

  const totalCycles = snapshot ? Number(snapshot.totalCycles) : 0;

  // 切换外设、暂停时推进单步、或暂停态恢复时自动刷新（运行态不刷 60Hz 避免挤占 IPC）
  useEffect(() => {
    if (!activeGroup || running) return;
    void refreshGroup();
  }, [activeGroup, running, totalCycles, refreshGroup]);

  if (groups.length === 0 || !activeGroup) return null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span
          style={{
            fontSize: 11,
            color: "#64748b",
            textTransform: "uppercase",
            letterSpacing: 1,
          }}
        >
          外设寄存器语义视图 (SVD)
        </span>
        <button
          type="button"
          onClick={() => void refreshGroup()}
          disabled={loading}
          style={{
            padding: "2px 8px",
            fontSize: 11,
            borderRadius: 4,
            border: "1px solid #334155",
            background: "#0f172a",
            color: "#94a3b8",
            cursor: loading ? "wait" : "pointer",
            fontFamily: "inherit",
          }}
          title="无副作用读取当前外设寄存器状态"
        >
          {loading ? "读取中…" : "刷新"}
        </button>
      </div>

      {/* 外设选择器 */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
        {groups.map((g) => {
          const active = g.id === activeGroup.id;
          return (
            <button
              key={g.id}
              type="button"
              onClick={() => setSelectedId(g.id)}
              style={{
                padding: "2px 7px",
                fontSize: 11,
                borderRadius: 4,
                border: `1px solid ${active ? "#38bdf8" : "#1e293b"}`,
                background: active ? "rgba(56,189,248,0.16)" : "#0b0d11",
                color: active ? "#38bdf8" : "#94a3b8",
                fontWeight: active ? 600 : 400,
                cursor: "pointer",
                fontFamily: "inherit",
              }}
              title={`${g.name} @ ${hex8(g.baseAddr)}`}
            >
              {g.name}
            </button>
          );
        })}
      </div>

      {/* 寄存器与位域拆解 */}
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {activeGroup.registers.map((reg) => {
          const val = regValues[reg.addr] ?? 0;
          return (
            <div
              key={reg.addr}
              style={{
                background: "#0b0d11",
                border: "1px solid var(--border-subtle)",
                borderRadius: 6,
                padding: "6px 8px",
                fontSize: 11,
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 4,
                }}
                title={reg.desc}
              >
                <span>
                  <strong style={{ color: "#e2e8f0" }}>{reg.name}</strong>
                  <span style={{ color: "#475569", marginLeft: 6 }}>@{hex8(reg.addr)}</span>
                </span>
                <span style={{ color: "#38bdf8", fontWeight: 600 }}>{hex8(val)}</span>
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                {reg.fields.map((f) => {
                  const fv = decodeBitField(val, f.lsb, f.width);
                  const nonZero = fv !== 0;
                  const bitRange =
                    f.width === 1 ? `[${f.lsb}]` : `[${f.lsb + f.width - 1}:${f.lsb}]`;
                  return (
                    <span
                      key={`${reg.addr}-${f.name}-${f.lsb}`}
                      title={`${f.name} ${bitRange}: ${f.desc}`}
                      style={{
                        padding: "1px 5px",
                        borderRadius: 3,
                        fontSize: 10,
                        background: nonZero ? "rgba(34,197,94,0.16)" : "#111827",
                        border: `1px solid ${nonZero ? "rgba(34,197,94,0.45)" : "#1e293b"}`,
                        color: nonZero ? "#4ade80" : "#64748b",
                      }}
                    >
                      {f.name}={formatFieldValue(fv, f.width)}
                    </span>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
