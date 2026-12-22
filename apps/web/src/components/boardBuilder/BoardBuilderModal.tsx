import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  createDefaultDevice,
  getAllPaletteDescriptors,
  type PaletteCategory,
} from "../../board/deviceRegistry";
import { computeConflictIndices } from "../../board/editorUtils";
import { getArchPinChoices } from "../../board/pinCatalog";
import { subscribePeripheralPlugins } from "../../board/pluginSystem";
import { BOARD_PRESETS } from "../../board/presets";
import { validateBoardConfig, type BoardConfig, type DeviceConfig } from "../../board/schema";
import { useDialogFocusTrap } from "../../hooks/useDialogFocusTrap";
import DarkSelect from "../DarkSelect";
import { IconBoard, IconCheck, IconClose } from "../Icons";
import { BoardSystemEditor } from "./BoardSystemEditor";
import BuilderCanvas from "./BuilderCanvas";
import BuilderPalette from "./BuilderPalette";
import DeviceInspector from "./DeviceInspector";
import { inputStyle } from "./shared";

const FALLBACK_BOARD: BoardConfig = {
  version: "1.0",
  id: "custom-board",
  name: "自定义实验板卡",
  mcu: { model: "stc89c52rc", clockHz: 11_059_200, clockMode: "12T" },
  canvas: { width: 640, height: 380 },
  devices: [],
};

const MAX_HISTORY = 40;

export interface BoardBuilderModalProps {
  open: boolean;
  initialConfig: BoardConfig | null;
  onClose: () => void;
  onApply: (config: BoardConfig) => void;
  onOpenPlugins?: () => void;
}

export default function BoardBuilderModal({
  open,
  initialConfig,
  onClose,
  onApply,
  onOpenPlugins,
}: BoardBuilderModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const baselineJsonRef = useRef<string>("");
  const [confirmClose, setConfirmClose] = useState(false);
  const [draft, setDraft] = useState<BoardConfig>(() =>
    structuredClone(initialConfig ?? FALLBACK_BOARD),
  );
  const [undoStack, setUndoStack] = useState<BoardConfig[]>([]);
  const [redoStack, setRedoStack] = useState<BoardConfig[]>([]);
  const [selectedIdx, setSelectedIdx] = useState<number>(0);
  const [viewMode, setViewMode] = useState<"visual" | "json">("visual");
  const [leftTab, setLeftTab] = useState<"palette" | "layers">("palette");
  const [rightTab, setRightTab] = useState<"device" | "system">("device");
  const [paletteQuery, setPaletteQuery] = useState("");
  const [paletteCategory, setPaletteCategory] = useState<PaletteCategory>("all");
  const [pluginRev, setPluginRev] = useState(0);
  useEffect(() => subscribePeripheralPlugins(() => setPluginRev((v) => v + 1)), []);
  const [snapGrid, setSnapGrid] = useState(true);
  const [zoomOverride, setZoomOverride] = useState<number | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const [jsonText, setJsonText] = useState("");
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [pinListDraft, setPinListDraft] = useState("");
  const [pinListInvalid, setPinListInvalid] = useState<string[]>([]);
  const [labelListDraft, setLabelListDraft] = useState("");
  const [idDraft, setIdDraft] = useState("");
  const [draggingDevice, setDraggingDevice] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const dragRef = useRef<{
    idx: number;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    scale: number;
    snapshot: BoardConfig;
    moved: boolean;
  } | null>(null);

  const commitDraft = useCallback((updater: (prev: BoardConfig) => BoardConfig) => {
    setDraft((prev) => {
      const next = updater(prev);
      setUndoStack((st) => [...st.slice(-(MAX_HISTORY - 1)), prev]);
      setRedoStack([]);
      return next;
    });
  }, []);

  const handleUndo = useCallback(() => {
    setUndoStack((st) => {
      if (st.length === 0) return st;
      const previous = st[st.length - 1];
      setDraft((cur) => {
        setRedoStack((r) => [...r.slice(-(MAX_HISTORY - 1)), cur]);
        return previous;
      });
      setSelectedIdx((idx) => Math.max(0, Math.min(idx, Math.max(0, previous.devices.length - 1))));
      return st.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setRedoStack((st) => {
      if (st.length === 0) return st;
      const next = st[st.length - 1];
      setDraft((cur) => {
        setUndoStack((u) => [...u.slice(-(MAX_HISTORY - 1)), cur]);
        return next;
      });
      setSelectedIdx((idx) => Math.max(0, Math.min(idx, Math.max(0, next.devices.length - 1))));
      return st.slice(0, -1);
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    const cloned = structuredClone(initialConfig ?? FALLBACK_BOARD);
    const serialized = JSON.stringify(cloned, null, 2);
    baselineJsonRef.current = JSON.stringify(cloned);
    setDraft(cloned);
    setUndoStack([]);
    setRedoStack([]);
    setSelectedIdx(0);
    setViewMode("visual");
    setJsonText(serialized);
    setJsonError(null);
    setConfirmClear(false);
    setConfirmClose(false);
    setZoomOverride(null);
  }, [open, initialConfig]);

  const isDirty = useMemo(() => {
    if (!open) return false;
    if (viewMode === "json") {
      try {
        return JSON.stringify(JSON.parse(jsonText)) !== baselineJsonRef.current;
      } catch {
        return true;
      }
    }
    return JSON.stringify(draft) !== baselineJsonRef.current;
  }, [open, draft, viewMode, jsonText]);

  const requestClose = useCallback(() => {
    if (!isDirty || confirmClose) {
      setConfirmClose(false);
      onClose();
      return;
    }
    setConfirmClose(true);
  }, [isDirty, confirmClose, onClose]);

  useDialogFocusTrap(open, dialogRef, requestClose, { handleEscape: false });

  useEffect(() => {
    if (!isDirty && confirmClose) setConfirmClose(false);
  }, [isDirty, confirmClose]);

  useEffect(() => {
    if (!confirmClear) return;
    const timer = window.setTimeout(() => setConfirmClear(false), 3000);
    return () => window.clearTimeout(timer);
  }, [confirmClear]);

  useEffect(() => {
    if (!draggingDevice) return;
    const onMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const dx = (e.clientX - drag.startClientX) / drag.scale;
      const dy = (e.clientY - drag.startClientY) / drag.scale;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) drag.moved = true;
      setDraft((prev) => {
        const rawX = drag.origX + dx;
        const rawY = drag.origY + dy;
        const snappedX = snapGrid ? Math.round(rawX / 8) * 8 : Math.round(rawX);
        const snappedY = snapGrid ? Math.round(rawY / 8) * 8 : Math.round(rawY);
        const nx = Math.max(0, Math.min(prev.canvas.width - 40, snappedX));
        const ny = Math.max(0, Math.min(prev.canvas.height - 30, snappedY));
        return {
          ...prev,
          devices: prev.devices.map((d, i) => (i === drag.idx ? { ...d, x: nx, y: ny } : d)),
        };
      });
    };
    const onUp = () => {
      const drag = dragRef.current;
      if (drag && drag.moved) {
        setUndoStack((st) => [...st.slice(-(MAX_HISTORY - 1)), drag.snapshot]);
        setRedoStack([]);
      }
      dragRef.current = null;
      setDraggingDevice(false);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [draggingDevice, snapGrid]);

  const currentSelDev = draft.devices[selectedIdx];
  useEffect(() => {
    if (!currentSelDev) {
      setPinListDraft("");
      setPinListInvalid([]);
      setLabelListDraft("");
      setIdDraft("");
      return;
    }
    setIdDraft(currentSelDev.id);
    setPinListInvalid([]);
    if (currentSelDev.type === "push-buttons") {
      setPinListDraft(currentSelDev.pins.buttons.join(", "));
      setLabelListDraft((currentSelDev.props?.labels ?? []).join(", "));
    } else if (currentSelDev.type === "dip-switch") {
      setPinListDraft(currentSelDev.pins.switches.join(", "));
      setLabelListDraft("");
    } else if (currentSelDev.type === "matrix-keypad") {
      setLabelListDraft((currentSelDev.props?.labels ?? []).join(", "));
    } else {
      setLabelListDraft("");
    }
  }, [selectedIdx, currentSelDev?.id, currentSelDev?.type]);

  const validation = useMemo(() => {
    try {
      const { warnings } = validateBoardConfig(draft);
      const idSet = new Set<string>();
      for (const dev of draft.devices) {
        if (!dev.id.trim()) {
          return { ok: false as const, warnings: [] as string[], error: "存在空的设备 ID" };
        }
        if (idSet.has(dev.id)) warnings.push(`存在重复的设备 ID: ${dev.id}`);
        idSet.add(dev.id);
      }
      return { ok: true as const, warnings, error: null as string | null };
    } catch (err) {
      return {
        ok: false as const,
        warnings: [] as string[],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [draft]);

  const conflictIndices = useMemo(() => computeConflictIndices(draft.devices), [draft.devices]);
  const { ports: availablePorts, pins: availablePins } = useMemo(
    () => getArchPinChoices(draft.mcu.model),
    [draft.mcu.model],
  );

  const filteredPalette = useMemo(() => {
    const q = paletteQuery.trim().toLowerCase();
    return getAllPaletteDescriptors().filter((item) => {
      if (paletteCategory !== "all" && item.category !== paletteCategory) return false;
      if (!q) return true;
      return item.builderLabel.toLowerCase().includes(q) || item.type.toLowerCase().includes(q);
    });
  }, [paletteQuery, paletteCategory, pluginRev]);

  const duplicateSelected = useCallback(() => {
    commitDraft((prev) => {
      const src = prev.devices[selectedIdx];
      if (!src) return prev;
      const copy = structuredClone(src);
      let n = 2;
      while (prev.devices.some((d) => d.id === `${src.id}_${n}`)) n++;
      copy.id = `${src.id}_${n}`;
      copy.x = Math.min(prev.canvas.width - 40, src.x + 16);
      copy.y = Math.min(prev.canvas.height - 30, src.y + 16);
      const nextDevices = [...prev.devices, copy];
      setSelectedIdx(nextDevices.length - 1);
      return { ...prev, devices: nextDevices };
    });
  }, [commitDraft, selectedIdx]);

  const deleteSelected = useCallback(() => {
    commitDraft((prev) => {
      if (!prev.devices[selectedIdx]) return prev;
      const nextDevices = prev.devices.filter((_, i) => i !== selectedIdx);
      setSelectedIdx(Math.max(0, Math.min(selectedIdx, nextDevices.length - 1)));
      return { ...prev, devices: nextDevices };
    });
  }, [commitDraft, selectedIdx]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        requestClose();
        return;
      }
      const target = e.target as HTMLElement | null;
      const inInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable;
      if (inInput || viewMode !== "visual") return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        handleRedo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d") {
        e.preventDefault();
        duplicateSelected();
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        if (draft.devices[selectedIdx]) {
          e.preventDefault();
          deleteSelected();
        }
        return;
      }
      const step = e.shiftKey ? 8 : 1;
      let dx = 0;
      let dy = 0;
      if (e.key === "ArrowLeft") dx = -step;
      else if (e.key === "ArrowRight") dx = step;
      else if (e.key === "ArrowUp") dy = -step;
      else if (e.key === "ArrowDown") dy = step;
      if (dx !== 0 || dy !== 0) {
        e.preventDefault();
        commitDraft((prev) => ({
          ...prev,
          devices: prev.devices.map((d, i) =>
            i === selectedIdx
              ? {
                  ...d,
                  x: Math.max(0, Math.min(prev.canvas.width - 40, d.x + dx)),
                  y: Math.max(0, Math.min(prev.canvas.height - 30, d.y + dy)),
                }
              : d,
          ),
        }));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    open,
    onClose,
    requestClose,
    viewMode,
    selectedIdx,
    draft.devices,
    handleUndo,
    handleRedo,
    duplicateSelected,
    deleteSelected,
    commitDraft,
  ]);

  if (!open) return null;

  const selectedDev = draft.devices[selectedIdx] ?? null;

  const updateDevice = (idx: number, updater: (d: DeviceConfig) => DeviceConfig) => {
    commitDraft((prev) => ({
      ...prev,
      devices: prev.devices.map((d, i) => (i === idx ? updater(d) : d)),
    }));
  };

  const addDevice = (type: DeviceConfig["type"]) => {
    commitDraft((prev) => {
      const nextDev = createDefaultDevice(type, prev.devices, prev.mcu.model);
      const nextDevices = [...prev.devices, nextDev];
      setSelectedIdx(nextDevices.length - 1);
      return { ...prev, devices: nextDevices };
    });
  };

  const moveLayer = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= draft.devices.length) return;
    commitDraft((prev) => {
      const arr = [...prev.devices];
      const [item] = arr.splice(idx, 1);
      arr.splice(target, 0, item);
      setSelectedIdx(target);
      return { ...prev, devices: arr };
    });
  };

  const loadPreset = (presetId: string) => {
    const preset = BOARD_PRESETS[presetId];
    if (!preset) return;
    const cloned = structuredClone(preset);
    commitDraft(() => cloned);
    setSelectedIdx(0);
    setJsonText(JSON.stringify(cloned, null, 2));
    setJsonError(null);
    setZoomOverride(null);
  };

  const switchMode = (nextMode: "visual" | "json") => {
    if (nextMode === "json") {
      setJsonText(JSON.stringify(draft, null, 2));
      setJsonError(null);
      setViewMode("json");
    } else {
      try {
        const parsed = JSON.parse(jsonText) as BoardConfig;
        validateBoardConfig(parsed);
        commitDraft(() => parsed);
        setSelectedIdx(0);
        setJsonError(null);
        setViewMode("visual");
      } catch (err) {
        setJsonError(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const exportJson = () => {
    const content = viewMode === "json" ? jsonText : JSON.stringify(draft, null, 2);
    const blob = new Blob([content], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${draft.id || "custom"}.board.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleApply = () => {
    if (viewMode === "json") {
      try {
        const parsed = JSON.parse(jsonText) as BoardConfig;
        validateBoardConfig(parsed);
        onApply(parsed);
      } catch (err) {
        setJsonError(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    if (!validation.ok) return;
    onApply(draft);
  };

  const fitScale = Math.min(1, 540 / Math.max(200, draft.canvas.width));
  const scale = zoomOverride ?? fitScale;
  const previewW = Math.round(draft.canvas.width * scale);
  const previewH = Math.max(200, Math.round(draft.canvas.height * scale));
  const presetOptions = [
    { value: "", label: "从模板载入…" },
    ...Object.entries(BOARD_PRESETS).map(([id, cfg]) => ({
      value: id,
      label: `${cfg.name} (${cfg.mcu.model})`,
    })),
  ];

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="modal-card"
        style={{ width: "min(1120px, 96vw)", maxHeight: "92vh", display: "flex", flexDirection: "column" }}
        role="dialog"
        aria-modal="true"
        aria-label="可视化板卡编辑器"
      >
        <div
          style={{
            padding: "9px 14px",
            borderBottom: "1px solid var(--border-subtle)",
            background: "var(--bg-panel)",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <IconBoard size={16} />
            <strong style={{ fontSize: 14 }}>可视化板卡编辑器</strong>
            <div style={{ width: 210 }}>
              <DarkSelect width="100%" value="" onChange={(v) => v && loadPreset(v)} options={presetOptions} />
            </div>
            <span style={{ flex: 1 }} />
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => switchMode(viewMode === "visual" ? "json" : "visual")}>
              {viewMode === "visual" ? "JSON 源码" : "返回可视化"}
            </button>
            {onOpenPlugins && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenPlugins}>
                外设插件
              </button>
            )}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => importRef.current?.click()}>
              导入 JSON
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={exportJson}>
              导出 .json
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={requestClose} title="关闭 (Esc)">
              <IconClose size={12} />
            </button>
            <input
              ref={importRef}
              type="file"
              accept=".json"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.currentTarget.files?.[0];
                if (!f) return;
                void f.text().then((txt) => {
                  try {
                    const cfg = JSON.parse(txt) as BoardConfig;
                    validateBoardConfig(cfg);
                    commitDraft(() => cfg);
                    setJsonText(JSON.stringify(cfg, null, 2));
                    setJsonError(null);
                    setSelectedIdx(0);
                  } catch (err) {
                    setJsonError(err instanceof Error ? err.message : String(err));
                  }
                });
                e.currentTarget.value = "";
              }}
            />
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 11 }}>
            <span style={{ color: "var(--text-muted)" }}>名称</span>
            <input value={draft.name} onInput={(e) => setDraft((p) => ({ ...p, name: e.currentTarget.value }))} placeholder="板卡名称" style={inputStyle(148)} />
            <span style={{ color: "var(--text-muted)" }}>ID</span>
            <input value={draft.id} onInput={(e) => setDraft((p) => ({ ...p, id: e.currentTarget.value }))} placeholder="board-id" style={inputStyle(112)} />
            <span style={{ color: "var(--text-muted)" }}>MCU</span>
            <input
              value={draft.mcu.model}
              onInput={(e) => setDraft((p) => ({ ...p, mcu: { ...p.mcu, model: e.currentTarget.value } }))}
              placeholder="stc89c52rc"
              style={inputStyle(112)}
              title="芯片型号 (决定可用引脚)"
            />
            <span style={{ color: "var(--text-muted)" }}>时钟(Hz)</span>
            <input
              type="number"
              min={1000}
              step={100000}
              value={draft.mcu.clockHz}
              onInput={(e) => {
                const clockHz = Math.max(1000, Number(e.currentTarget.value) || 11_059_200);
                setDraft((p) => ({ ...p, mcu: { ...p.mcu, clockHz } }));
              }}
              style={inputStyle(96)}
            />
            <div style={{ width: 68 }}>
              <DarkSelect
                width="100%"
                value={draft.mcu.clockMode}
                onChange={(m) => setDraft((p) => ({ ...p, mcu: { ...p.mcu, clockMode: m as "12T" | "6T" | "1T" } }))}
                options={[
                  { value: "12T", label: "12T" },
                  { value: "6T", label: "6T" },
                  { value: "1T", label: "1T" },
                ]}
              />
            </div>
            <span style={{ color: "var(--text-muted)" }}>画布</span>
            <input
              type="number"
              min={240}
              max={1600}
              step={20}
              value={draft.canvas.width}
              onInput={(e) => setDraft((p) => ({ ...p, canvas: { ...p.canvas, width: Math.max(240, Number(e.currentTarget.value) || 560) } }))}
              style={inputStyle(62)}
            />
            <span style={{ color: "var(--text-muted)" }}>×</span>
            <input
              type="number"
              min={180}
              max={1200}
              step={20}
              value={draft.canvas.height}
              onInput={(e) => setDraft((p) => ({ ...p, canvas: { ...p.canvas, height: Math.max(180, Number(e.currentTarget.value) || 320) } }))}
              style={inputStyle(62)}
            />
          </div>
        </div>

        {viewMode === "json" ? (
          <div style={{ flex: 1, minHeight: 360, padding: 14, display: "flex", flexDirection: "column", gap: 8 }}>
            <textarea
              value={jsonText}
              spellcheck={false}
              onInput={(e) => {
                const txt = e.currentTarget.value;
                setJsonText(txt);
                try {
                  const cfg = JSON.parse(txt) as BoardConfig;
                  validateBoardConfig(cfg);
                  setDraft(cfg);
                  setJsonError(null);
                } catch (err) {
                  setJsonError(err instanceof Error ? err.message : String(err));
                }
              }}
              style={{
                flex: 1,
                minHeight: 360,
                padding: 10,
                background: "var(--bg-inset)",
                border: `1px solid ${jsonError ? "var(--danger)" : "var(--border-strong)"}`,
                borderRadius: 6,
                color: "var(--text-primary)",
                fontFamily: "var(--font-mono)",
                fontSize: 12,
                lineHeight: 1.5,
              }}
            />
            {jsonError && <div style={{ fontSize: 12, color: "#fca5a5" }}>JSON 校验失败：{jsonError}</div>}
          </div>
        ) : (
          <div style={{ flex: 1, minHeight: 0, display: "flex", overflow: "hidden" }}>
            <BuilderPalette
              leftTab={leftTab}
              onChangeTab={setLeftTab}
              devices={draft.devices}
              selectedIdx={selectedIdx}
              conflictIndices={conflictIndices}
              paletteQuery={paletteQuery}
              onPaletteQuery={setPaletteQuery}
              paletteCategory={paletteCategory}
              onPaletteCategory={setPaletteCategory}
              filteredPalette={filteredPalette}
              onAddDevice={addDevice}
              onSelectDevice={setSelectedIdx}
              onMoveLayer={moveLayer}
            />
            <BuilderCanvas
              draft={draft}
              stageRef={stageRef}
              selectedIdx={selectedIdx}
              conflictIndices={conflictIndices}
              undoCount={undoStack.length}
              redoCount={redoStack.length}
              snapGrid={snapGrid}
              scale={scale}
              zoomOverride={zoomOverride}
              previewW={previewW}
              previewH={previewH}
              confirmClear={confirmClear}
              draggingDevice={draggingDevice}
              onUndo={handleUndo}
              onRedo={handleRedo}
              onSnapGridChange={setSnapGrid}
              onZoomChange={setZoomOverride}
              onCommitDraft={commitDraft}
              onConfirmClearChange={setConfirmClear}
              onClearDone={() => {
                commitDraft((p) => ({ ...p, devices: [] }));
                setSelectedIdx(0);
                setConfirmClear(false);
              }}
              onStartDrag={(idx, startClientX, startClientY, origX, origY) => {
                setSelectedIdx(idx);
                dragRef.current = { idx, startClientX, startClientY, origX, origY, scale, snapshot: draft, moved: false };
                setDraggingDevice(true);
              }}
            />
            <div
              style={{
                width: 296,
                borderLeft: "1px solid var(--border-subtle)",
                display: "flex",
                flexDirection: "column",
                background: "var(--bg-panel)",
                minHeight: 0,
              }}
            >
              <div style={{ display: "flex", borderBottom: "1px solid var(--border-subtle)" }}>
                {(["device", "system"] as const).map((tab) => {
                  const active = rightTab === tab;
                  return (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setRightTab(tab)}
                      style={{
                        flex: 1,
                        padding: "8px 6px",
                        border: "none",
                        borderBottom: `2px solid ${active ? "var(--cyan)" : "transparent"}`,
                        background: active ? "var(--bg-panel)" : "transparent",
                        color: active ? "var(--text-primary)" : "var(--text-muted)",
                        fontSize: 12,
                        fontWeight: active ? 600 : 400,
                        cursor: "pointer",
                      }}
                    >
                      {tab === "device" ? "外设属性" : "总线与网络"}
                    </button>
                  );
                })}
              </div>
              {rightTab === "system" ? (
                <BoardSystemEditor draft={draft} pinsList={availablePins} onChange={commitDraft} />
              ) : (
                <DeviceInspector
                  selectedDev={selectedDev}
                  selectedIdx={selectedIdx}
                  idDraft={idDraft}
                  setIdDraft={setIdDraft}
                  pinListDraft={pinListDraft}
                  setPinListDraft={setPinListDraft}
                  pinListInvalid={pinListInvalid}
                  setPinListInvalid={setPinListInvalid}
                  labelListDraft={labelListDraft}
                  setLabelListDraft={setLabelListDraft}
                  snapGrid={snapGrid}
                  availablePorts={availablePorts}
                  availablePins={availablePins}
                  canvasWidth={draft.canvas.width}
                  canvasHeight={draft.canvas.height}
                  deviceCount={draft.devices.length}
                  onMoveLayer={moveLayer}
                  updateDevice={updateDevice}
                  onDuplicate={duplicateSelected}
                  onDelete={deleteSelected}
                />
              )}
            </div>
          </div>
        )}

        <div
          style={{
            padding: "10px 14px",
            borderTop: "1px solid var(--border-subtle)",
            background: "var(--bg-panel)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <div style={{ fontSize: 12, flex: 1, minWidth: 0 }}>
            {confirmClose ? (
              <span style={{ color: "var(--tone-warning-text)", fontWeight: 600 }}>
                存在未应用的板卡修改，确认放弃吗？
              </span>
            ) : jsonError ? (
              <span style={{ color: "var(--tone-danger-text)" }}>JSON 错误: {jsonError}</span>
            ) : !validation.ok ? (
              <span style={{ color: "var(--tone-danger-text)" }}>配置错误: {validation.error}</span>
            ) : validation.warnings.length > 0 ? (
              <span style={{ color: "var(--tone-warning-text)" }}>共享/提示: {validation.warnings.join("；")}</span>
            ) : (
              <span style={{ color: "var(--tone-success-text)" }}>板卡校验通过（共 {draft.devices.length} 个外设）</span>
            )}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            {confirmClose ? (
              <>
                <button type="button" className="btn btn-ghost" onClick={() => setConfirmClose(false)}>
                  继续编辑
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => {
                    setConfirmClose(false);
                    onClose();
                  }}
                >
                  确认放弃
                </button>
              </>
            ) : (
              <>
                <button type="button" className="btn btn-ghost" onClick={requestClose}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!validation.ok || (viewMode === "json" && jsonError !== null)}
                  onClick={handleApply}
                >
                  <IconCheck size={13} />
                  <span>应用到工作台</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
