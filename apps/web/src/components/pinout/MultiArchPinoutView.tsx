import { useMemo, useState } from "preact/hooks";
import type { CpuSnapshot, SimulatorBackend } from "../../backend/index";
import type { MultiArchPinDef } from "../../board/pinCatalog";
import type { BoardPinMap, PinAttachment } from "../../board/pinMap";

interface Props {
  backend: SimulatorBackend;
  snapshot: CpuSnapshot | null;
  running: boolean;
  multiLayout: { packageLabel: string; pins: MultiArchPinDef[]; banks: string[] };
  pinMap: BoardPinMap;
  highlightedPins: Set<string>;
  onSnapshotRefresh?: (snap: CpuSnapshot) => void;
}

export default function MultiArchPinoutView({
  backend,
  snapshot,
  running,
  multiLayout,
  pinMap,
  highlightedPins,
  onSnapshotRefresh,
}: Props) {
  const [multiFilter, setMultiFilter] = useState<string>("wired");
  const [selectedMultiPinName, setSelectedMultiPinName] = useState<string>("");

  const getMultiPinState = (pinId: number) => {
    const gpio = snapshot?.gpio;
    if (!gpio) return null;
    const byteIdx = pinId >> 3;
    const bit = pinId & 7;
    if (byteIdx >= gpio.levels.length) return null;
    const level = (gpio.levels[byteIdx] >> bit) & 1;
    const dir = (gpio.dirs[byteIdx] >> bit) & 1;
    return { level, isOut: dir !== 0 };
  };

  const injectMultiPin = (pinId: number, level: 0 | 1 | 2) => {
    if (running || !backend.setPinInput) return;
    backend.setPinInput(pinId, level, 0);
    void backend
      .fetchSnapshot()
      .then((snap) => onSnapshotRefresh?.(snap))
      .catch(() => {});
  };

  const visibleMultiPins = useMemo(() => {
    if (multiFilter === "all") return multiLayout.pins;
    if (multiFilter === "wired") {
      const wired = multiLayout.pins.filter((p) => pinMap.byPin.has(p.name));
      return wired.length > 0 ? wired : multiLayout.pins.slice(0, 32);
    }
    return multiLayout.pins.filter((p) => p.bankLabel === multiFilter);
  }, [multiLayout, multiFilter, pinMap]);

  const activeMultiPin = useMemo(() => {
    if (multiLayout.pins.length === 0) return null;
    return (
      multiLayout.pins.find((p) => p.name === selectedMultiPinName) ??
      visibleMultiPins[0] ??
      multiLayout.pins[0]
    );
  }, [multiLayout, selectedMultiPinName, visibleMultiPins]);

  const multiAttachments: PinAttachment[] = activeMultiPin
    ? pinMap.byPin.get(activeMultiPin.name) ?? []
    : [];
  const multiSelectedState = activeMultiPin ? getMultiPinState(activeMultiPin.pinId) : null;

  return (
    <>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
        {[
          { id: "wired", label: "已接线" },
          { id: "all", label: `全部 (${multiLayout.pins.length})` },
          ...multiLayout.banks.map((b) => ({ id: b, label: b })),
        ].map((tab) => {
          const active = multiFilter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setMultiFilter(tab.id)}
              style={{
                padding: "2px 7px",
                borderRadius: 4,
                fontSize: 11,
                fontFamily: "var(--font-mono)",
                cursor: "pointer",
                border: `1px solid ${active ? "#38bdf8" : "var(--border-subtle)"}`,
                background: active ? "rgba(56,189,248,0.16)" : "var(--bg-surface)",
                color: active ? "#38bdf8" : "var(--text-secondary)",
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
          gap: 4,
          maxHeight: 280,
          overflowY: "auto",
          padding: 6,
          borderRadius: 8,
          background: "var(--bg-inset)",
          border: "1px solid var(--border-strong)",
        }}
      >
        {visibleMultiPins.map((pin) => {
          const st = getMultiPinState(pin.pinId);
          const atts = pinMap.byPin.get(pin.name) ?? [];
          const firstTag = atts[0];
          const selected = activeMultiPin?.name === pin.name;
          const highlighted = highlightedPins.has(pin.name);
          return (
            <button
              key={pin.name}
              type="button"
              onClick={() => setSelectedMultiPinName(pin.name)}
              title={`${pin.name}${atts.length > 0 ? ` · ${atts.map((a) => `${a.shortTag}:${a.role}`).join(", ")}` : ""}`}
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "stretch",
                gap: 2,
                padding: "4px 6px",
                borderRadius: 4,
                cursor: "pointer",
                border: `1px solid ${
                  selected
                    ? "var(--accent)"
                    : highlighted && firstTag
                      ? firstTag.color
                      : highlighted
                        ? "var(--cyan)"
                        : "var(--border-subtle)"
                }`,
                background: selected
                  ? "rgba(59,130,246,0.2)"
                  : highlighted
                    ? "rgba(56,189,248,0.12)"
                    : "var(--bg-surface)",
                color: "var(--text-primary)",
                fontFamily: "var(--font-mono)",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11 }}>
                <span style={{ fontWeight: 600 }}>{pin.name}</span>
                {st && (
                  <span
                    style={{
                      fontSize: 10,
                      padding: "0 4px",
                      borderRadius: 3,
                      background: st.level ? "rgba(34,197,94,0.22)" : "rgba(100,116,139,0.22)",
                      color: st.level ? "#4ade80" : "#94a3b8",
                      borderBottom: `2px solid ${st.isOut ? "#38bdf8" : "#475569"}`,
                    }}
                  >
                    {st.level ? "H" : "L"}
                  </span>
                )}
              </div>
              <div
                style={{
                  fontSize: 9,
                  color: firstTag ? firstTag.color : "var(--text-muted)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  textAlign: "left",
                }}
              >
                {firstTag ? `${firstTag.shortTag}:${firstTag.role}` : st ? (st.isOut ? "OUT" : "IN") : "GPIO"}
              </div>
            </button>
          );
        })}
      </div>

      {activeMultiPin && (
        <div
          style={{
            padding: "10px 12px",
            borderRadius: 6,
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            display: "flex",
            flexDirection: "column",
            gap: 6,
            fontSize: 12,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: 11,
                  padding: "1px 5px",
                  borderRadius: 4,
                  background: "var(--bg-elevated)",
                  color: "var(--text-secondary)",
                }}
              >
                ID {activeMultiPin.pinId}
              </span>
              <strong style={{ color: "var(--cyan)", fontFamily: "var(--font-mono)" }}>
                {activeMultiPin.name}
              </strong>
              <span style={{ color: "var(--text-muted)", fontSize: 11 }}>({activeMultiPin.bankLabel})</span>
            </div>

            {backend.setPinInput && (
              <div style={{ display: "flex", gap: 4 }}>
                <button type="button" className="btn btn-ghost btn-sm" disabled={running} onClick={() => injectMultiPin(activeMultiPin.pinId, 0)}>
                  拉低 0
                </button>
                <button type="button" className="btn btn-ghost btn-sm" disabled={running} onClick={() => injectMultiPin(activeMultiPin.pinId, 1)}>
                  拉高 1
                </button>
                <button type="button" className="btn btn-ghost btn-sm" disabled={running} onClick={() => injectMultiPin(activeMultiPin.pinId, 2)}>
                  浮空
                </button>
              </div>
            )}
          </div>

          {multiSelectedState && (
            <div style={{ display: "flex", gap: 12, fontFamily: "var(--font-mono)", fontSize: 11 }}>
              <span>
                实时电平:{" "}
                <strong style={{ color: multiSelectedState.level ? "#4ade80" : "#f87171" }}>
                  {multiSelectedState.level ? "HIGH (1)" : "LOW (0)"}
                </strong>
              </span>
              <span>
                方向:{" "}
                <strong style={{ color: multiSelectedState.isOut ? "#38bdf8" : "#94a3b8" }}>
                  {multiSelectedState.isOut ? "OUTPUT" : "INPUT"}
                </strong>
              </span>
            </div>
          )}

          {multiAttachments.length > 0 ? (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 2 }}>
              {multiAttachments.map((att, i) => (
                <span
                  key={`${att.deviceId}-${att.role}-${i}`}
                  style={{
                    fontSize: 11,
                    padding: "2px 6px",
                    borderRadius: 4,
                    background: "var(--bg-elevated)",
                    border: `1px solid ${att.color}`,
                    color: "var(--text-primary)",
                  }}
                >
                  {att.deviceId} · {att.role}
                </span>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: 11, color: "var(--text-muted)" }}>当前板卡未连接外设到此引脚</div>
          )}
        </div>
      )}
    </>
  );
}
