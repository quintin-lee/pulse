import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { CpuSnapshot, McuProfileInfo, SimulatorBackend } from "../backend/index";
import { formatMemorySize } from "../backend/mcu";
import { buildMultiArchPins } from "../board/pinCatalog";
import { extractBoardPinMap } from "../board/pinMap";
import type { BoardConfig } from "../board/schema";
import { IconChip } from "./Icons";
import Dip40View from "./pinout/Dip40View";
import MultiArchPinoutView from "./pinout/MultiArchPinoutView";
import { formatClockMHz } from "./TopToolbar";

interface Props {
  backend: SimulatorBackend;
  snapshot: CpuSnapshot | null;
  running: boolean;
  mcuProfile: McuProfileInfo | null;
  boardConfig: BoardConfig | null;
  clockHz: number;
  onOpenMcuPicker: () => void;
  onSnapshotRefresh?: (snap: CpuSnapshot) => void;
  onHighlightDevice?: (deviceId: string | null) => void;
  locateDeviceReq?: { deviceId: string; seq: number } | null;
}

export default function PinoutPanel({
  backend,
  snapshot,
  running,
  mcuProfile,
  boardConfig,
  clockHz,
  onOpenMcuPicker,
  onSnapshotRefresh,
  onHighlightDevice,
  locateDeviceReq = null,
}: Props) {
  const [hoveredDeviceId, setHoveredDeviceId] = useState<string | null>(null);
  const [lockedDeviceId, setLockedDeviceId] = useState<string | null>(null);
  const deviceChipListRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!locateDeviceReq) return;
    setLockedDeviceId(locateDeviceReq.deviceId);
    requestAnimationFrame(() => {
      const btn = deviceChipListRef.current?.querySelector(
        `[data-pinout-device="${locateDeviceReq.deviceId}"]`,
      );
      if (btn instanceof HTMLElement) {
        btn.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    });
  }, [locateDeviceReq]);

  const isMultiArch = Boolean(mcuProfile && mcuProfile.arch !== "mcs51");
  const pinMap = useMemo(() => extractBoardPinMap(boardConfig), [boardConfig]);
  const multiLayout = useMemo(
    () => (mcuProfile && mcuProfile.arch !== "mcs51" ? buildMultiArchPins(mcuProfile) : null),
    [mcuProfile],
  );

  const activeDeviceId = hoveredDeviceId ?? lockedDeviceId;

  useEffect(() => {
    onHighlightDevice?.(activeDeviceId);
    return () => {
      onHighlightDevice?.(null);
    };
  }, [activeDeviceId, onHighlightDevice]);

  const highlightedPins = useMemo(() => {
    if (!activeDeviceId) return new Set<string>();
    const found = pinMap.devices.find((d) => d.deviceId === activeDeviceId);
    return new Set(found?.pins ?? []);
  }, [activeDeviceId, pinMap]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          padding: "8px 10px",
          borderRadius: 6,
          background: "var(--bg-surface)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <IconChip size={14} />
            <strong style={{ fontSize: 13 }}>{mcuProfile?.name ?? "8051 MCU"}</strong>
            <span
              style={{
                fontSize: 12,
                padding: "1px 5px",
                borderRadius: 4,
                background: "var(--bg-elevated)",
                color: "var(--cyan)",
              }}
            >
              {multiLayout ? multiLayout.packageLabel : "DIP-40"}
            </span>
          </div>
          <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 2 }}>
            {mcuProfile
              ? `${mcuProfile.vendor} · ${formatMemorySize(mcuProfile.romSize)} ${isMultiArch ? "Flash" : "ROM"} · ${formatClockMHz(clockHz)}${mcuProfile.arch === "mcs51" ? ` ${mcuProfile.clockMode}` : ""}`
              : formatClockMHz(clockHz)}
          </div>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenMcuPicker}>
          更换芯片
        </button>
      </div>

      {pinMap.devices.length > 0 && (
        <div
          style={{
            padding: "8px 10px",
            borderRadius: 6,
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 6 }}>
            当前板卡外设连线（悬停或点击高亮对应引脚）
          </div>
          <div ref={deviceChipListRef} style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
            {pinMap.devices.map((dev) => {
              const active = activeDeviceId === dev.deviceId;
              return (
                <button
                  key={dev.deviceId}
                  type="button"
                  data-pinout-device={dev.deviceId}
                  onMouseEnter={() => setHoveredDeviceId(dev.deviceId)}
                  onMouseLeave={() => setHoveredDeviceId(null)}
                  onClick={() =>
                    setLockedDeviceId((cur) => (cur === dev.deviceId ? null : dev.deviceId))
                  }
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    padding: "3px 7px",
                    borderRadius: 4,
                    fontSize: 12,
                    fontFamily: "inherit",
                    cursor: "pointer",
                    background: active ? "var(--tone-info-bg)" : "var(--bg-elevated)",
                    border: `1px solid ${active ? dev.color : "var(--border-subtle)"}`,
                    color: active ? "var(--text-on-accent)" : "var(--text-primary)",
                  }}
                >
                  <span style={{ width: 7, height: 7, borderRadius: "50%", background: dev.color }} />
                  <span>{dev.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {multiLayout ? (
        <MultiArchPinoutView
          backend={backend}
          snapshot={snapshot}
          running={running}
          multiLayout={multiLayout}
          pinMap={pinMap}
          highlightedPins={highlightedPins}
          onSnapshotRefresh={onSnapshotRefresh}
        />
      ) : (
        <Dip40View
          backend={backend}
          snapshot={snapshot}
          running={running}
          mcuProfile={mcuProfile}
          pinMap={pinMap}
          highlightedPins={highlightedPins}
          onSnapshotRefresh={onSnapshotRefresh}
        />
      )}
    </div>
  );
}
