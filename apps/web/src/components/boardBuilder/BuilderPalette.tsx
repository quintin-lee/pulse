import {
  CATEGORY_LABELS,
  getDeviceDescriptor,
  summarizeDevicePins,
  type DeviceDescriptor,
  type PaletteCategory,
} from "../../board/deviceRegistry";
import type { DeviceConfig } from "../../board/schema";
import { inputStyle, miniBtnStyle } from "./shared";

interface Props {
  leftTab: "palette" | "layers";
  onChangeTab: (tab: "palette" | "layers") => void;
  devices: DeviceConfig[];
  selectedIdx: number;
  conflictIndices: Set<number>;
  paletteQuery: string;
  onPaletteQuery: (q: string) => void;
  paletteCategory: PaletteCategory;
  onPaletteCategory: (c: PaletteCategory) => void;
  filteredPalette: readonly DeviceDescriptor[];
  onAddDevice: (type: DeviceConfig["type"]) => void;
  onSelectDevice: (idx: number) => void;
  onMoveLayer: (idx: number, delta: -1 | 1) => void;
}

export default function BuilderPalette({
  leftTab,
  onChangeTab,
  devices,
  selectedIdx,
  conflictIndices,
  paletteQuery,
  onPaletteQuery,
  paletteCategory,
  onPaletteCategory,
  filteredPalette,
  onAddDevice,
  onSelectDevice,
  onMoveLayer,
}: Props) {
  return (
    <div
      style={{
        width: 214,
        borderRight: "1px solid var(--border-subtle)",
        display: "flex",
        flexDirection: "column",
        background: "var(--bg-app)",
        minHeight: 0,
      }}
    >
      <div style={{ display: "flex", borderBottom: "1px solid var(--border-subtle)" }}>
        {(["palette", "layers"] as const).map((tab) => {
          const active = leftTab === tab;
          return (
            <button
              key={tab}
              type="button"
              onClick={() => onChangeTab(tab)}
              style={{
                flex: 1,
                padding: "8px 6px",
                border: "none",
                borderBottom: `2px solid ${active ? "var(--cyan)" : "transparent"}`,
                background: active ? "var(--bg-panel)" : "transparent",
                color: active ? "var(--text-primary)" : "var(--text-muted)",
                fontSize: 11,
                fontWeight: active ? 600 : 400,
                cursor: "pointer",
              }}
            >
              {tab === "palette" ? "添加外设" : `已添加 (${devices.length})`}
            </button>
          );
        })}
      </div>

      {leftTab === "palette" ? (
        <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", padding: 8, gap: 6 }}>
          <input
            value={paletteQuery}
            onInput={(e) => onPaletteQuery(e.currentTarget.value)}
            placeholder="搜索外设名称或类型…"
            style={inputStyle("100%")}
          />
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
            {CATEGORY_LABELS.map((cat) => {
              const active = paletteCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => onPaletteCategory(cat.id)}
                  style={{
                    padding: "2px 6px",
                    borderRadius: 4,
                    border: `1px solid ${active ? "var(--cyan)" : "var(--border-subtle)"}`,
                    background: active ? "rgba(56,189,248,0.14)" : "transparent",
                    color: active ? "var(--cyan)" : "var(--text-muted)",
                    fontSize: 10,
                    cursor: "pointer",
                  }}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>
          <div style={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: 5 }}>
            {filteredPalette.length === 0 ? (
              <div style={{ fontSize: 11, color: "var(--text-muted)", padding: 6 }}>无匹配外设</div>
            ) : (
              filteredPalette.map((item) => (
                <button
                  key={item.type}
                  type="button"
                  onClick={() => onAddDevice(item.type)}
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
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    + {item.builderLabel}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      ) : (
        <div style={{ flex: 1, overflowY: "auto", padding: 8, display: "flex", flexDirection: "column", gap: 4 }}>
          {devices.length === 0 ? (
            <div style={{ fontSize: 11, color: "var(--text-muted)", padding: 6 }}>
              画布暂无外设，可切换到“添加外设”添加
            </div>
          ) : (
            devices.map((dev, idx) => {
              const meta = getDeviceDescriptor(dev.type);
              const isSel = idx === selectedIdx;
              const isConflict = conflictIndices.has(idx);
              return (
                <div
                  key={`${dev.id}-${idx}`}
                  onClick={() => onSelectDevice(idx)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "6px 7px",
                    borderRadius: 5,
                    cursor: "pointer",
                    border: `1px solid ${isSel ? "var(--cyan)" : isConflict ? "#f59e0b" : "var(--border-subtle)"}`,
                    background: isSel ? "rgba(56,189,248,0.14)" : "var(--bg-panel)",
                  }}
                >
                  <span style={{ width: 7, height: 7, borderRadius: "50%", background: meta.color, flexShrink: 0 }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 11, fontWeight: 600, display: "flex", alignItems: "center", gap: 4 }}>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {dev.id}
                      </span>
                      {isConflict && (
                        <span style={{ color: "#fbbf24", fontSize: 10 }} title="引脚/端口或 ID 冲突">⚠</span>
                      )}
                    </div>
                    <div style={{ fontSize: 10, color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {summarizeDevicePins(dev)}
                    </div>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={(e) => {
                        e.stopPropagation();
                        onMoveLayer(idx, -1);
                      }}
                      style={miniBtnStyle}
                      title="上移"
                    >
                      ▲
                    </button>
                    <button
                      type="button"
                      disabled={idx === devices.length - 1}
                      onClick={(e) => {
                        e.stopPropagation();
                        onMoveLayer(idx, 1);
                      }}
                      style={miniBtnStyle}
                      title="下移"
                    >
                      ▼
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
