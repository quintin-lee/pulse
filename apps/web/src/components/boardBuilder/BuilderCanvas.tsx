import type { RefObject } from "preact";
import { useState } from "preact/hooks";
import { getDeviceDescriptor, getDeviceSize, summarizeDevicePins } from "../../board/deviceRegistry";
import { autoArrangeDevices } from "../../board/editorUtils";
import { namedDevicePins, type BoardConfig, type DeviceConfig } from "../../board/schema";

const WIRE_PALETTE = ["#38bdf8", "#22c55e", "#f59e0b", "#a855f7", "#ec4899", "#14b8a6", "#f97316"];

function collectWirePins(dev: DeviceConfig): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  if (dev.type === "led-array" || dev.type === "matrix-keypad") {
    out.push(["PORT", dev.pins.port]);
  } else if (dev.type === "seven-seg-4") {
    out.push(["SEG", dev.pins.segments], ["DIG", dev.pins.digits]);
  } else if (dev.type === "lcd1602") {
    out.push(["DATA", dev.pins.data], ["RS", dev.pins.rs], ["RW", dev.pins.rw], ["E", dev.pins.e]);
  } else if (dev.type === "led-matrix-8x8") {
    out.push(["ROW", dev.pins.rows], ["COL", dev.pins.cols]);
  } else if (dev.type === "push-buttons") {
    dev.pins.buttons.forEach((p, i) => out.push([`K${i + 1}`, p]));
  } else if (dev.type === "dip-switch") {
    dev.pins.switches.forEach((p, i) => out.push([`SW${i + 1}`, p]));
  } else if (dev.type === "tft-lcd") {
    if (dev.pins.sck) out.push(["SCK", dev.pins.sck]);
    if (dev.pins.mosi) out.push(["MOSI", dev.pins.mosi]);
    if (dev.pins.dc) out.push(["DC", dev.pins.dc]);
    if (dev.pins.cs) out.push(["CS", dev.pins.cs]);
    if (dev.pins.rst) out.push(["RST", dev.pins.rst]);
    if (dev.pins.bl) out.push(["BL", dev.pins.bl]);
  } else {
    for (const [k, p] of namedDevicePins(dev)) out.push([k.toUpperCase(), p]);
  }
  return out;
}

interface Props {
  draft: BoardConfig;
  stageRef: RefObject<HTMLDivElement>;
  selectedIdx: number;
  conflictIndices: Set<number>;
  undoCount: number;
  redoCount: number;
  snapGrid: boolean;
  scale: number;
  zoomOverride: number | null;
  previewW: number;
  previewH: number;
  confirmClear: boolean;
  draggingDevice: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onSnapGridChange: (checked: boolean) => void;
  onZoomChange: (next: number | null) => void;
  onCommitDraft: (updater: (prev: BoardConfig) => BoardConfig) => void;
  onConfirmClearChange: (next: boolean) => void;
  onClearDone: () => void;
  onStartDrag: (idx: number, clientX: number, clientY: number, origX: number, origY: number) => void;
}

export default function BuilderCanvas({
  draft,
  stageRef,
  selectedIdx,
  conflictIndices,
  undoCount,
  redoCount,
  snapGrid,
  scale,
  zoomOverride,
  previewW,
  previewH,
  confirmClear,
  draggingDevice,
  onUndo,
  onRedo,
  onSnapGridChange,
  onZoomChange,
  onCommitDraft,
  onConfirmClearChange,
  onClearDone,
  onStartDrag,
}: Props) {
  const [showWires, setShowWires] = useState(true);
  const selectedDev = draft.devices[selectedIdx] ?? null;
  const selectedWires = showWires && selectedDev ? collectWirePins(selectedDev) : [];
  return (
    <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", background: "var(--bg-inset)" }}>
      <div
        style={{
          padding: "6px 12px",
          borderBottom: "1px solid var(--border-subtle)",
          background: "var(--bg-app)",
          display: "flex",
          alignItems: "center",
          gap: 6,
          flexWrap: "wrap",
          fontSize: 12,
        }}
      >
        <button type="button" className="btn btn-ghost btn-sm" disabled={undoCount === 0} onClick={onUndo} title="撤销 (Ctrl+Z)">
          撤销
        </button>
        <button type="button" className="btn btn-ghost btn-sm" disabled={redoCount === 0} onClick={onRedo} title="重做 (Ctrl+Y)">
          重做
        </button>
        <span style={{ color: "var(--border-strong)" }}>|</span>
        <label style={{ display: "flex", alignItems: "center", gap: 4, cursor: "pointer", color: "var(--text-secondary)" }}>
          <input type="checkbox" checked={snapGrid} onChange={(e) => onSnapGridChange(e.currentTarget.checked)} />
          <span>8px 网格吸附</span>
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 4, cursor: "pointer", color: "var(--text-secondary)" }}>
          <input type="checkbox" checked={showWires} onChange={(e) => setShowWires(e.currentTarget.checked)} />
          <span>选中飞线</span>
        </label>
        <span style={{ color: "var(--border-strong)" }}>|</span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => onZoomChange(Math.max(0.4, +(scale - 0.1).toFixed(2)))} title="缩小">
          −
        </button>
        <span style={{ minWidth: 38, textAlign: "center", fontFamily: "var(--font-mono)", color: "var(--text-secondary)" }}>
          {Math.round(scale * 100)}%
        </span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => onZoomChange(Math.min(1.6, +(scale + 0.1).toFixed(2)))} title="放大">
          +
        </button>
        {zoomOverride !== null && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onZoomChange(null)}>
            自适应
          </button>
        )}
        <span style={{ flex: 1 }} />
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={draft.devices.length === 0}
          onClick={() =>
            onCommitDraft((cfg) => ({
              ...cfg,
              devices: cfg.devices.map((d) => ({
                ...d,
                x: Math.max(0, Math.min(cfg.canvas.width - 40, Math.round(d.x / 8) * 8)),
                y: Math.max(0, Math.min(cfg.canvas.height - 30, Math.round(d.y / 8) * 8)),
              })),
            }))
          }
          title="将全部外设坐标对齐到 8px 网格"
        >
          对齐网格
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={!selectedDev}
          onClick={() => {
            if (!selectedDev) return;
            const { w, h } = getDeviceSize(selectedDev);
            onCommitDraft((cfg) => ({
              ...cfg,
              devices: cfg.devices.map((d, i) =>
                i === selectedIdx
                  ? {
                      ...d,
                      x: Math.max(0, Math.round((cfg.canvas.width - w) / 2)),
                      y: Math.max(0, Math.round((cfg.canvas.height - h) / 2)),
                    }
                  : d,
              ),
            }));
          }}
          title="将当前选中外设居中到画布"
        >
          居中
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={draft.devices.length === 0}
          onClick={() => onCommitDraft((cfg) => autoArrangeDevices(cfg, getDeviceSize))}
        >
          自动排列
        </button>
        <button
          type="button"
          className={`btn btn-sm ${confirmClear ? "btn-danger" : "btn-ghost"}`}
          disabled={draft.devices.length === 0}
          onClick={() => {
            if (!confirmClear) {
              onConfirmClearChange(true);
              return;
            }
            onClearDone();
          }}
        >
          {confirmClear ? "确认清空？" : "清空"}
        </button>
      </div>

      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflow: "auto",
          padding: 14,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <div
          ref={stageRef}
          style={{
            position: "relative",
            width: previewW,
            height: previewH,
            flexShrink: 0,
            background: "radial-gradient(circle, rgba(148,163,184,0.18) 1px, transparent 1px), var(--bg-surface)",
            backgroundSize: `${Math.max(8, Math.round(16 * scale))}px ${Math.max(8, Math.round(16 * scale))}px`,
            border: "1px solid var(--border-strong)",
            borderRadius: 8,
            overflow: "hidden",
            userSelect: "none",
          }}
        >
          {draft.devices.map((dev, idx) => {
            const meta = getDeviceDescriptor(dev.type);
            const { w, h } = getDeviceSize(dev);
            const isSel = idx === selectedIdx;
            const isConflict = conflictIndices.has(idx);
            return (
              <div
                key={`${dev.id}-${idx}`}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onStartDrag(idx, e.clientX, e.clientY, dev.x, dev.y);
                }}
                style={{
                  position: "absolute",
                  left: Math.round(dev.x * scale),
                  top: Math.round(dev.y * scale),
                  width: Math.max(48, Math.round(w * scale)),
                  height: Math.max(28, Math.round(h * scale)),
                  padding: 4,
                  borderRadius: 5,
                  cursor: draggingDevice && isSel ? "grabbing" : "grab",
                  border: `${isSel ? 2 : 1.5}px ${isConflict && !isSel ? "dashed" : "solid"} ${
                    isSel ? "#38bdf8" : isConflict ? "#f59e0b" : meta.color
                  }`,
                  boxShadow: isSel ? "0 0 0 2px rgba(56,189,248,0.28)" : undefined,
                  background: isSel
                    ? "rgba(56,189,248,0.16)"
                    : isConflict
                      ? "rgba(245,158,11,0.12)"
                      : "rgba(15, 23, 42, 0.88)",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  overflow: "hidden",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", gap: 4, fontSize: 12, fontWeight: 600 }}>
                  <span style={{ color: meta.color, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {isConflict ? "⚠ " : ""}
                    {dev.id}
                  </span>
                  <span style={{ color: "var(--text-muted)", fontFamily: "var(--font-mono)", flexShrink: 0 }}>
                    {dev.x},{dev.y}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: "var(--text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {summarizeDevicePins(dev)}
                </div>
              </div>
            );
          })}
          {selectedDev && selectedWires.length > 0 && (() => {
            const { w, h } = getDeviceSize(selectedDev);
            const dx = Math.round(selectedDev.x * scale);
            const dy = Math.round(selectedDev.y * scale);
            const dw = Math.max(48, Math.round(w * scale));
            const dh = Math.max(28, Math.round(h * scale));
            const count = selectedWires.length;
            const span = Math.min(previewW - 24, count * 64);
            const startX = (previewW - span) / 2;
            return (
              <svg
                width={previewW}
                height={previewH}
                style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 10 }}
              >
                {selectedWires.map(([role, pin], i) => {
                  const color = WIRE_PALETTE[i % WIRE_PALETTE.length];
                  const sx = count === 1 ? previewW / 2 : startX + (i / (count - 1)) * span;
                  const sy = 14;
                  const tx = dx + ((i + 1) / (count + 1)) * dw;
                  const ty = dy > 32 ? dy : dy + dh;
                  const midY = (sy + ty) / 2;
                  return (
                    <g key={`${role}-${pin}-${i}`}>
                      <path
                        d={`M ${sx} ${sy} C ${sx} ${midY}, ${tx} ${midY}, ${tx} ${ty}`}
                        fill="none"
                        stroke={color}
                        strokeWidth={1.5}
                        strokeDasharray="4 2"
                        opacity={0.85}
                      />
                      <circle cx={tx} cy={ty} r={3} fill={color} />
                      <rect
                        x={sx - 28}
                        y={2}
                        width={56}
                        height={14}
                        rx={3}
                        fill="var(--bg-surface)"
                        stroke={color}
                        strokeWidth={1}
                      />
                      <text
                        x={sx}
                        y={12}
                        textAnchor="middle"
                        fill={color}
                        fontSize={8}
                        fontFamily="ui-monospace, monospace"
                      >
                        {`${role}:${pin}`}
                      </text>
                    </g>
                  );
                })}
              </svg>
            );
          })()}
        </div>
        <div style={{ marginTop: 8, fontSize: 12, color: "var(--text-muted)" }}>
          拖拽调整位置 · 方向键微调 (Shift+8px) · Ctrl+D 复制 · Delete 删除 · Ctrl+Z/Y 撤销重做
        </div>
      </div>
    </div>
  );
}
