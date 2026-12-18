import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  validateBoardConfig,
  type BoardConfig,
  type DeviceConfig,
  type PinName,
  type PortName,
} from "../board/schema";
import DarkSelect from "./DarkSelect";
import { IconBoard, IconCheck, IconClose } from "./Icons";

const PORTS: PortName[] = ["P0", "P1", "P2", "P3"];
const ALL_PINS: PinName[] = PORTS.flatMap((p) =>
  Array.from({ length: 8 }, (_, b) => `${p}.${b}` as PinName),
);

const PALETTE_ITEMS: Array<{
  type: DeviceConfig["type"];
  label: string;
  color: string;
  w: number;
  h: number;
}> = [
  { type: "led-array", label: "LED 阵列 (8位)", color: "#22c55e", w: 230, h: 64 },
  { type: "seven-seg-4", label: "4位数码管", color: "#f59e0b", w: 210, h: 78 },
  { type: "lcd1602", label: "LCD1602 液晶", color: "#06b6d4", w: 240, h: 90 },
  { type: "matrix-keypad", label: "4×4 矩阵键盘", color: "#a855f7", w: 170, h: 150 },
  { type: "push-buttons", label: "独立按键组", color: "#3b82f6", w: 190, h: 60 },
  { type: "dip-switch", label: "拨码开关", color: "#6366f1", w: 190, h: 60 },
  { type: "buzzer", label: "蜂鸣器", color: "#f43f5e", w: 96, h: 60 },
  { type: "logic-analyzer", label: "板载逻辑分析仪", color: "#64748b", w: 260, h: 120 },
];

function getDeviceMeta(type: DeviceConfig["type"]) {
  return PALETTE_ITEMS.find((p) => p.type === type) ?? PALETTE_ITEMS[0];
}

function summarizeDevicePins(dev: DeviceConfig): string {
  switch (dev.type) {
    case "led-array":
    case "matrix-keypad":
    case "logic-analyzer":
      return dev.pins.port;
    case "seven-seg-4":
      return `${dev.pins.segments} / ${dev.pins.digits}`;
    case "lcd1602":
      return `${dev.pins.data} · RS:${dev.pins.rs}`;
    case "push-buttons":
      return dev.pins.buttons.join(", ");
    case "dip-switch":
      return dev.pins.switches.join(", ");
    case "buzzer":
      return dev.pins.pin;
  }
}

function createDefaultDevice(type: DeviceConfig["type"], existing: DeviceConfig[]): DeviceConfig {
  const prefix = type.split("-")[0];
  let idx = existing.length + 1;
  while (existing.some((d) => d.id === `${prefix}${idx}`)) idx++;
  const id = `${prefix}${idx}`;
  const x = 16 + ((existing.length * 24) % 240);
  const y = 16 + ((existing.length * 20) % 180);

  switch (type) {
    case "led-array":
      return { id, type, x, y, pins: { port: "P1" } };
    case "seven-seg-4":
      return { id, type, x, y, pins: { segments: "P0", digits: "P2.0..3" } };
    case "lcd1602":
      return { id, type, x, y, pins: { data: "P0", rs: "P2.6", rw: "P2.5", e: "P2.7" } };
    case "matrix-keypad":
      return { id, type, x, y, pins: { port: "P3" } };
    case "push-buttons":
      return { id, type, x, y, pins: { buttons: ["P3.2", "P3.3"] }, props: { labels: ["K1", "K2"], activeLow: true } };
    case "dip-switch":
      return { id, type, x, y, pins: { switches: ["P2.0", "P2.1", "P2.2", "P2.3"] } };
    case "buzzer":
      return { id, type, x, y, pins: { pin: "P1.5" }, props: { type: "passive", muted: true } };
    case "logic-analyzer":
      return { id, type, x, y, pins: { port: "P1" }, props: { width: 420, height: 160 } };
  }
}

const FALLBACK_BOARD: BoardConfig = {
  version: "1.0",
  id: "custom-board",
  name: "自定义实验板卡",
  mcu: { model: "stc89c52rc", clockHz: 11_059_200, clockMode: "12T" },
  canvas: { width: 640, height: 380 },
  devices: [],
};

interface Props {
  open: boolean;
  initialConfig: BoardConfig | null;
  onClose: () => void;
  onApply: (config: BoardConfig) => void;
}

export default function BoardBuilderModal({
  open,
  initialConfig,
  onClose,
  onApply,
}: Props) {
  const [draft, setDraft] = useState<BoardConfig>(() =>
    structuredClone(initialConfig ?? FALLBACK_BOARD),
  );
  const [selectedIdx, setSelectedIdx] = useState<number>(0);
  const [viewMode, setViewMode] = useState<"visual" | "json">("visual");
  const [jsonText, setJsonText] = useState("");
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [pinListDraft, setPinListDraft] = useState("");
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
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    const cloned = structuredClone(initialConfig ?? FALLBACK_BOARD);
    setDraft(cloned);
    setSelectedIdx(0);
    setViewMode("visual");
    setJsonText(JSON.stringify(cloned, null, 2));
    setJsonError(null);
  }, [open, initialConfig]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!draggingDevice) return;
    const onMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const dx = (e.clientX - drag.startClientX) / drag.scale;
      const dy = (e.clientY - drag.startClientY) / drag.scale;
      setDraft((prev) => {
        const nx = Math.max(0, Math.min(prev.canvas.width - 40, Math.round((drag.origX + dx) / 8) * 8));
        const ny = Math.max(0, Math.min(prev.canvas.height - 30, Math.round((drag.origY + dy) / 8) * 8));
        return {
          ...prev,
          devices: prev.devices.map((d, i) => (i === drag.idx ? { ...d, x: nx, y: ny } : d)),
        };
      });
    };
    const onUp = () => {
      dragRef.current = null;
      setDraggingDevice(false);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [draggingDevice]);

  const currentSelDev = draft.devices[selectedIdx];
  useEffect(() => {
    if (!currentSelDev) {
      setPinListDraft("");
      return;
    }
    if (currentSelDev.type === "push-buttons") {
      setPinListDraft(currentSelDev.pins.buttons.join(", "));
    } else if (currentSelDev.type === "dip-switch") {
      setPinListDraft(currentSelDev.pins.switches.join(", "));
    }
  }, [selectedIdx, currentSelDev?.id, currentSelDev?.type]);

  const validation = useMemo(() => {
    try {
      const { warnings } = validateBoardConfig(draft);
      return { ok: true as const, warnings, error: null as string | null };
    } catch (err) {
      return {
        ok: false as const,
        warnings: [] as string[],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [draft]);

  if (!open) return null;

  const selectedDev = draft.devices[selectedIdx] ?? null;

  const updateDevice = (idx: number, updater: (d: DeviceConfig) => DeviceConfig) => {
    setDraft((prev) => ({
      ...prev,
      devices: prev.devices.map((d, i) => (i === idx ? updater(d) : d)),
    }));
  };

  const addDevice = (type: DeviceConfig["type"]) => {
    setDraft((prev) => {
      const nextDev = createDefaultDevice(type, prev.devices);
      const nextDevices = [...prev.devices, nextDev];
      setSelectedIdx(nextDevices.length - 1);
      return { ...prev, devices: nextDevices };
    });
  };

  const deleteSelected = () => {
    if (!selectedDev) return;
    setDraft((prev) => {
      const nextDevices = prev.devices.filter((_, i) => i !== selectedIdx);
      setSelectedIdx(Math.max(0, Math.min(selectedIdx, nextDevices.length - 1)));
      return { ...prev, devices: nextDevices };
    });
  };

  const duplicateSelected = () => {
    if (!selectedDev) return;
    setDraft((prev) => {
      const copy = structuredClone(selectedDev);
      let n = 2;
      while (prev.devices.some((d) => d.id === `${selectedDev.id}_${n}`)) n++;
      copy.id = `${selectedDev.id}_${n}`;
      copy.x = Math.min(prev.canvas.width - 40, selectedDev.x + 16);
      copy.y = Math.min(prev.canvas.height - 30, selectedDev.y + 16);
      const nextDevices = [...prev.devices, copy];
      setSelectedIdx(nextDevices.length - 1);
      return { ...prev, devices: nextDevices };
    });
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
        setDraft(parsed);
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

  // 计算中心预览画布缩放比例
  const previewW = 500;
  const scale = Math.min(1, previewW / Math.max(200, draft.canvas.width));
  const previewH = Math.max(220, Math.round(draft.canvas.height * scale));

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal-card"
        style={{ width: "min(1040px, 95vw)", maxHeight: "90vh" }}
        role="dialog"
        aria-modal="true"
        aria-label="可视化板卡编辑器"
      >
        {/* Header */}
        <div
          style={{
            padding: "10px 14px",
            borderBottom: "1px solid var(--border-subtle)",
            background: "var(--bg-panel)",
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          <IconBoard size={16} />
          <strong style={{ fontSize: 14 }}>可视化板卡编辑器</strong>

          <input
            value={draft.name}
            onInput={(e) => setDraft((p) => ({ ...p, name: e.currentTarget.value }))}
            placeholder="板卡名称"
            style={inputStyle(160)}
          />
          <span style={{ fontSize: 11, color: "var(--text-muted)" }}>画布:</span>
          <input
            type="number"
            min={240}
            max={1600}
            step={20}
            value={draft.canvas.width}
            onInput={(e) => {
              const width = Math.max(240, Number(e.currentTarget.value) || 560);
              setDraft((p) => ({ ...p, canvas: { ...p.canvas, width } }));
            }}
            style={inputStyle(68)}
            title="画布宽度 (px)"
          />
          <span style={{ fontSize: 11, color: "var(--text-muted)" }}>×</span>
          <input
            type="number"
            min={180}
            max={1200}
            step={20}
            value={draft.canvas.height}
            onInput={(e) => {
              const height = Math.max(180, Number(e.currentTarget.value) || 320);
              setDraft((p) => ({ ...p, canvas: { ...p.canvas, height } }));
            }}
            style={inputStyle(68)}
            title="画布高度 (px)"
          />

          <span style={{ flex: 1 }} />

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => switchMode(viewMode === "visual" ? "json" : "visual")}
          >
            {viewMode === "visual" ? "JSON 源码" : "返回可视化"}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => importRef.current?.click()}
          >
            导入 JSON
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={exportJson}>
            导出 .json
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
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
                  setDraft(cfg);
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

        {/* Body */}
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
                minHeight: 340,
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
            {jsonError && (
              <div style={{ fontSize: 12, color: "#fca5a5" }}>JSON 校验失败：{jsonError}</div>
            )}
          </div>
        ) : (
          <div style={{ flex: 1, minHeight: 0, display: "flex", overflow: "hidden" }}>
            {/* 左侧：添加外设 */}
            <div
              style={{
                width: 178,
                borderRight: "1px solid var(--border-subtle)",
                padding: 10,
                overflowY: "auto",
                display: "flex",
                flexDirection: "column",
                gap: 6,
                background: "var(--bg-app)",
              }}
            >
              <div style={{ fontSize: 11, color: "var(--text-muted)", fontWeight: 600 }}>
                添加虚拟外设
              </div>
              {PALETTE_ITEMS.map((item) => (
                <button
                  key={item.type}
                  type="button"
                  onClick={() => addDevice(item.type)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "6px 8px",
                    borderRadius: 5,
                    border: "1px solid var(--border-subtle)",
                    background: "var(--bg-panel)",
                    color: "var(--text-primary)",
                    fontSize: 11,
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                >
                  <span style={{ width: 8, height: 8, borderRadius: "50%", background: item.color, flexShrink: 0 }} />
                  <span>+ {item.label}</span>
                </button>
              ))}
            </div>

            {/* 中央：拖拽摆放画布 */}
            <div
              style={{
                flex: 1,
                minWidth: 0,
                overflow: "auto",
                padding: 14,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                background: "var(--bg-inset)",
              }}
            >
              <div
                ref={stageRef}
                style={{
                  position: "relative",
                  width: Math.round(draft.canvas.width * scale),
                  height: previewH,
                  background:
                    "radial-gradient(circle, rgba(148,163,184,0.16) 1px, transparent 1px), #0f172a",
                  backgroundSize: "16px 16px",
                  border: "1px solid var(--border-strong)",
                  borderRadius: 8,
                  overflow: "hidden",
                  userSelect: "none",
                }}
              >
                {draft.devices.map((dev, idx) => {
                  const meta = getDeviceMeta(dev.type);
                  const w =
                    dev.type === "logic-analyzer" && dev.props?.width
                      ? dev.props.width
                      : meta.w;
                  const h =
                    dev.type === "logic-analyzer" && dev.props?.height
                      ? dev.props.height
                      : meta.h;
                  const isSel = idx === selectedIdx;

                  return (
                    <div
                      key={`${dev.id}-${idx}`}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        setSelectedIdx(idx);
                        dragRef.current = {
                          idx,
                          startClientX: e.clientX,
                          startClientY: e.clientY,
                          origX: dev.x,
                          origY: dev.y,
                          scale,
                        };
                        setDraggingDevice(true);
                      }}
                      style={{
                        position: "absolute",
                        left: Math.round(dev.x * scale),
                        top: Math.round(dev.y * scale),
                        width: Math.max(48, Math.round(w * scale)),
                        height: Math.max(28, Math.round(h * scale)),
                        padding: 4,
                        borderRadius: 5,
                        cursor: "grab",
                        border: `2px solid ${isSel ? "#38bdf8" : meta.color}`,
                        background: isSel ? "rgba(56,189,248,0.16)" : "rgba(15, 23, 42, 0.88)",
                        display: "flex",
                        flexDirection: "column",
                        justifyContent: "space-between",
                        overflow: "hidden",
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, fontWeight: 600 }}>
                        <span style={{ color: meta.color }}>{dev.id}</span>
                        <span style={{ color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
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
                拖拽画布中外设模块调整坐标（按 8px 网格对齐）
              </div>
            </div>

            {/* 右侧：属性检查器 */}
            <div
              style={{
                width: 280,
                borderLeft: "1px solid var(--border-subtle)",
                padding: 12,
                overflowY: "auto",
                display: "flex",
                flexDirection: "column",
                gap: 10,
                background: "var(--bg-panel)",
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--cyan)" }}>
                外设属性与引脚映射
              </div>

              {!selectedDev ? (
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                  从左侧添加外设或在画布中选中外设以编辑属性
                </div>
              ) : (
                <>
                  <FieldRow label="设备 ID">
                    <input
                      value={selectedDev.id}
                      onInput={(e) => {
                        const id = e.currentTarget.value.trim() || selectedDev.id;
                        updateDevice(selectedIdx, (d) => ({ ...d, id }));
                      }}
                      style={inputStyle("100%")}
                    />
                  </FieldRow>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                    <FieldRow label="X 坐标">
                      <input
                        type="number"
                        step={8}
                        value={selectedDev.x}
                        onInput={(e) =>
                          updateDevice(selectedIdx, (d) => ({
                            ...d,
                            x: Math.max(0, Number(e.currentTarget.value) || 0),
                          }))
                        }
                        style={inputStyle("100%")}
                      />
                    </FieldRow>
                    <FieldRow label="Y 坐标">
                      <input
                        type="number"
                        step={8}
                        value={selectedDev.y}
                        onInput={(e) =>
                          updateDevice(selectedIdx, (d) => ({
                            ...d,
                            y: Math.max(0, Number(e.currentTarget.value) || 0),
                          }))
                        }
                        style={inputStyle("100%")}
                      />
                    </FieldRow>
                  </div>

                  {/* 类型专属引脚属性 */}
                  {(selectedDev.type === "led-array" ||
                    selectedDev.type === "matrix-keypad" ||
                    selectedDev.type === "logic-analyzer") && (
                    <FieldRow label="绑定端口">
                      <DarkSelect
                        width="100%"
                        value={selectedDev.pins.port}
                        onChange={(port) =>
                          updateDevice(selectedIdx, (d) =>
                            d.type === "led-array" ||
                            d.type === "matrix-keypad" ||
                            d.type === "logic-analyzer"
                              ? { ...d, pins: { ...d.pins, port: port as PortName } }
                              : d,
                          )
                        }
                        options={PORTS.map((p) => ({ value: p, label: p }))}
                      />
                    </FieldRow>
                  )}

                  {selectedDev.type === "led-array" && (
                    <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                      <input
                        type="checkbox"
                        checked={selectedDev.props?.activeLow ?? true}
                        onChange={(e) =>
                          updateDevice(selectedIdx, (d) =>
                            d.type === "led-array"
                              ? { ...d, props: { ...d.props, activeLow: e.currentTarget.checked } }
                              : d,
                          )
                        }
                      />
                      <span>低电平点亮 (activeLow)</span>
                    </label>
                  )}

                  {selectedDev.type === "seven-seg-4" && (
                    <>
                      <FieldRow label="段选端口">
                        <DarkSelect
                          width="100%"
                          value={selectedDev.pins.segments}
                          onChange={(segments) =>
                            updateDevice(selectedIdx, (d) =>
                              d.type === "seven-seg-4"
                                ? { ...d, pins: { ...d.pins, segments: segments as PortName } }
                                : d,
                            )
                          }
                          options={PORTS.map((p) => ({ value: p, label: p }))}
                        />
                      </FieldRow>
                      <FieldRow label="位选引脚范围">
                        <DarkSelect
                          width="100%"
                          value={selectedDev.pins.digits}
                          onChange={(digits) =>
                            updateDevice(selectedIdx, (d) =>
                              d.type === "seven-seg-4"
                                ? {
                                    ...d,
                                    pins: {
                                      ...d.pins,
                                      digits: digits as `${PortName}.${0 | 4}..${3 | 7}`,
                                    },
                                  }
                                : d,
                            )
                          }
                          options={PORTS.flatMap((p) => [
                            { value: `${p}.0..3`, label: `${p}.0..3` },
                            { value: `${p}.4..7`, label: `${p}.4..7` },
                          ])}
                        />
                      </FieldRow>
                      <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                        <input
                          type="checkbox"
                          checked={selectedDev.props?.segActiveHigh ?? true}
                          onChange={(e) =>
                            updateDevice(selectedIdx, (d) =>
                              d.type === "seven-seg-4"
                                ? { ...d, props: { ...d.props, segActiveHigh: e.currentTarget.checked } }
                                : d,
                            )
                          }
                        />
                        <span>段选高电平有效 (segActiveHigh)</span>
                      </label>
                      <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                        <input
                          type="checkbox"
                          checked={selectedDev.props?.digActiveLow ?? true}
                          onChange={(e) =>
                            updateDevice(selectedIdx, (d) =>
                              d.type === "seven-seg-4"
                                ? { ...d, props: { ...d.props, digActiveLow: e.currentTarget.checked } }
                                : d,
                            )
                          }
                        />
                        <span>位选低电平有效 (digActiveLow)</span>
                      </label>
                    </>
                  )}

                  {selectedDev.type === "lcd1602" && (
                    <>
                      <FieldRow label="数据端口 (D0–D7)">
                        <DarkSelect
                          width="100%"
                          value={selectedDev.pins.data}
                          onChange={(data) =>
                            updateDevice(selectedIdx, (d) =>
                              d.type === "lcd1602"
                                ? { ...d, pins: { ...d.pins, data: data as PortName } }
                                : d,
                            )
                          }
                          options={PORTS.map((p) => ({ value: p, label: p }))}
                        />
                      </FieldRow>
                      {(["rs", "rw", "e"] as const).map((sig) => (
                        <FieldRow key={sig} label={`${sig.toUpperCase()} 引脚`}>
                          <DarkSelect
                            width="100%"
                            value={selectedDev.pins[sig]}
                            onChange={(pin) =>
                              updateDevice(selectedIdx, (d) =>
                                d.type === "lcd1602"
                                  ? { ...d, pins: { ...d.pins, [sig]: pin as PinName } }
                                  : d,
                              )
                            }
                            options={ALL_PINS.map((p) => ({ value: p, label: p }))}
                          />
                        </FieldRow>
                      ))}
                    </>
                  )}

                  {selectedDev.type === "logic-analyzer" && (
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                      <FieldRow label="宽度 (px)">
                        <input
                          type="number"
                          min={180}
                          max={1200}
                          step={10}
                          value={selectedDev.props?.width ?? 420}
                          onInput={(e) => {
                            const width = Math.max(180, Number(e.currentTarget.value) || 420);
                            updateDevice(selectedIdx, (d) =>
                              d.type === "logic-analyzer"
                                ? { ...d, props: { ...d.props, width } }
                                : d,
                            );
                          }}
                          style={inputStyle("100%")}
                        />
                      </FieldRow>
                      <FieldRow label="高度 (px)">
                        <input
                          type="number"
                          min={100}
                          max={600}
                          step={10}
                          value={selectedDev.props?.height ?? 160}
                          onInput={(e) => {
                            const height = Math.max(100, Number(e.currentTarget.value) || 160);
                            updateDevice(selectedIdx, (d) =>
                              d.type === "logic-analyzer"
                                ? { ...d, props: { ...d.props, height } }
                                : d,
                            );
                          }}
                          style={inputStyle("100%")}
                        />
                      </FieldRow>
                    </div>
                  )}

                  {selectedDev.type === "buzzer" && (
                    <>
                      <FieldRow label="驱动引脚">
                        <DarkSelect
                          width="100%"
                          value={selectedDev.pins.pin}
                          onChange={(pin) =>
                            updateDevice(selectedIdx, (d) =>
                              d.type === "buzzer" ? { ...d, pins: { pin: pin as PinName } } : d,
                            )
                          }
                          options={ALL_PINS.map((p) => ({ value: p, label: p }))}
                        />
                      </FieldRow>
                      <FieldRow label="蜂鸣器类型">
                        <DarkSelect
                          width="100%"
                          value={selectedDev.props?.type ?? "passive"}
                          onChange={(t) =>
                            updateDevice(selectedIdx, (d) =>
                              d.type === "buzzer"
                                ? { ...d, props: { ...d.props, type: t as "passive" | "active" } }
                                : d,
                            )
                          }
                          options={[
                            { value: "passive", label: "无源 (PWM/方波变频)" },
                            { value: "active", label: "有源 (电平触发固定音)" },
                          ]}
                        />
                      </FieldRow>
                      <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                        <input
                          type="checkbox"
                          checked={selectedDev.props?.muted ?? true}
                          onChange={(e) =>
                            updateDevice(selectedIdx, (d) =>
                              d.type === "buzzer"
                                ? { ...d, props: { ...d.props, muted: e.currentTarget.checked } }
                                : d,
                            )
                          }
                        />
                        <span>默认静音 (点击板卡可切换)</span>
                      </label>
                    </>
                  )}

                  {selectedDev.type === "push-buttons" && (
                    <FieldRow label="按键引脚列表 (逗号分隔)">
                      <input
                        value={pinListDraft}
                        onInput={(e) => {
                          const raw = e.currentTarget.value;
                          setPinListDraft(raw);
                          const list = raw
                            .split(",")
                            .map((s) => s.trim())
                            .filter((s): s is PinName => /^P[0-3]\.[0-7]$/.test(s));
                          if (list.length > 0) {
                            updateDevice(selectedIdx, (d) =>
                              d.type === "push-buttons" ? { ...d, pins: { buttons: list } } : d,
                            );
                          }
                        }}
                        style={inputStyle("100%")}
                      />
                    </FieldRow>
                  )}

                  {selectedDev.type === "dip-switch" && (
                    <FieldRow label="拨码引脚列表 (逗号分隔)">
                      <input
                        value={pinListDraft}
                        onInput={(e) => {
                          const raw = e.currentTarget.value;
                          setPinListDraft(raw);
                          const list = raw
                            .split(",")
                            .map((s) => s.trim())
                            .filter((s): s is PinName => /^P[0-3]\.[0-7]$/.test(s));
                          if (list.length > 0) {
                            updateDevice(selectedIdx, (d) =>
                              d.type === "dip-switch" ? { ...d, pins: { switches: list } } : d,
                            );
                          }
                        }}
                        style={inputStyle("100%")}
                      />
                    </FieldRow>
                  )}

                  <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ flex: 1 }}
                      onClick={duplicateSelected}
                    >
                      复制外设
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      style={{ flex: 1 }}
                      onClick={deleteSelected}
                    >
                      删除外设
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* Footer + Validation */}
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
            {jsonError ? (
              <span style={{ color: "#fca5a5" }}>JSON 错误: {jsonError}</span>
            ) : !validation.ok ? (
              <span style={{ color: "#fca5a5" }}>配置错误: {validation.error}</span>
            ) : validation.warnings.length > 0 ? (
              <span style={{ color: "#fbbf24" }}>
                共享引脚提示: {validation.warnings.join("；")}
              </span>
            ) : (
              <span style={{ color: "#4ade80" }}>
                板卡校验通过（共 {draft.devices.length} 个外设）
              </span>
            )}
          </div>

          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn btn-ghost" onClick={onClose}>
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
          </div>
        </div>
      </div>
    </div>
  );
}

function FieldRow({ label, children }: { label: string; children: preact.ComponentChildren }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <span style={{ fontSize: 11, color: "var(--text-secondary)" }}>{label}</span>
      {children}
    </div>
  );
}

function inputStyle(width: number | string) {
  return {
    width,
    padding: "4px 7px",
    borderRadius: 4,
    border: "1px solid var(--border-strong)",
    background: "var(--bg-inset)",
    color: "var(--text-primary)",
    fontSize: 12,
    fontFamily: "var(--font-mono)",
  } as const;
}
