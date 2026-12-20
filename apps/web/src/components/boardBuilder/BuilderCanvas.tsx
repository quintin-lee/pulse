import type { RefObject } from "preact";
import { getDeviceDescriptor, getDeviceSize, summarizeDevicePins } from "../../board/deviceRegistry";
import { autoArrangeDevices } from "../../board/editorUtils";
import type { BoardConfig } from "../../board/schema";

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
          fontSize: 11,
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
            background: "radial-gradient(circle, rgba(148,163,184,0.18) 1px, transparent 1px), #0f172a",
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
                <div style={{ display: "flex", justifyContent: "space-between", gap: 4, fontSize: 10, fontWeight: 600 }}>
                  <span style={{ color: meta.color, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {isConflict ? "⚠ " : ""}
                    {dev.id}
                  </span>
                  <span style={{ color: "var(--text-muted)", fontFamily: "var(--font-mono)", flexShrink: 0 }}>
                    {dev.x},{dev.y}
                  </span>
                </div>
                <div style={{ fontSize: 10, color: "var(--text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {summarizeDevicePins(dev)}
                </div>
              </div>
            );
          })}
        </div>
        <div style={{ marginTop: 8, fontSize: 11, color: "var(--text-muted)" }}>
          拖拽调整位置 · 方向键微调 (Shift+8px) · Ctrl+D 复制 · Delete 删除 · Ctrl+Z/Y 撤销重做
        </div>
      </div>
    </div>
  );
}
