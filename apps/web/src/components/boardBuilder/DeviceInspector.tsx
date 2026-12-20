import { getDeviceSize } from "../../board/deviceRegistry";
import { parsePinList } from "../../board/editorUtils";
import type { DeviceConfig, PinName, PortName } from "../../board/schema";
import DarkSelect from "../DarkSelect";
import { ColorField, FieldRow, GENERIC_FORMS, inputStyle, type GenericForm } from "./shared";

interface Props {
  selectedDev: DeviceConfig | null;
  selectedIdx: number;
  idDraft: string;
  setIdDraft: (v: string) => void;
  pinListDraft: string;
  setPinListDraft: (v: string) => void;
  pinListInvalid: string[];
  setPinListInvalid: (v: string[]) => void;
  labelListDraft: string;
  setLabelListDraft: (v: string) => void;
  snapGrid: boolean;
  availablePorts: PortName[];
  availablePins: PinName[];
  canvasWidth: number;
  canvasHeight: number;
  deviceCount: number;
  onMoveLayer: (idx: number, delta: -1 | 1) => void;
  updateDevice: (idx: number, updater: (d: DeviceConfig) => DeviceConfig) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

export default function DeviceInspector({
  selectedDev,
  selectedIdx,
  idDraft,
  setIdDraft,
  pinListDraft,
  setPinListDraft,
  pinListInvalid,
  setPinListInvalid,
  labelListDraft,
  setLabelListDraft,
  snapGrid,
  availablePorts,
  availablePins,
  canvasWidth,
  canvasHeight,
  deviceCount,
  onMoveLayer,
  updateDevice,
  onDuplicate,
  onDelete,
}: Props) {
  const duplicateSelected = onDuplicate;
  const deleteSelected = onDelete;
  const moveLayer = onMoveLayer;
  const draft = { canvas: { width: canvasWidth, height: canvasHeight }, devices: { length: deviceCount } };
  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        padding: 12,
        overflowY: "auto",
        display: "flex",
        flexDirection: "column",
        gap: 10,
      }}
    >
              {!selectedDev ? (
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                  从左侧添加外设或在画布中选中外设以编辑属性
                </div>
              ) : (
                <>
                  <FieldRow label="设备 ID">
                    <input
                      value={idDraft}
                      onInput={(e) => {
                        const raw = e.currentTarget.value;
                        setIdDraft(raw);
                        const trimmed = raw.trim();
                        if (trimmed) updateDevice(selectedIdx, (d) => ({ ...d, id: trimmed }));
                      }}
                      onBlur={() => {
                        if (!idDraft.trim()) setIdDraft(selectedDev.id);
                      }}
                      style={inputStyle("100%")}
                    />
                  </FieldRow>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                    <FieldRow label="X 坐标">
                      <input
                        type="number"
                        step={snapGrid ? 8 : 1}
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
                        step={snapGrid ? 8 : 1}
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
                        options={availablePorts.map((p) => ({ value: p, label: p }))}
                      />
                    </FieldRow>
                  )}

                  {selectedDev.type === "led-array" && (
                    <>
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
                      <ColorField
                        label="LED 发光颜色"
                        value={selectedDev.props?.color ?? "#22c55e"}
                        onChange={(color) =>
                          updateDevice(selectedIdx, (d) =>
                            d.type === "led-array" ? { ...d, props: { ...d.props, color } } : d,
                          )
                        }
                      />
                    </>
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
                          options={availablePorts.map((p) => ({ value: p, label: p }))}
                        />
                      </FieldRow>
                      <FieldRow label="位选引脚范围">
                        <DarkSelect
                          width="100%"
                          value={selectedDev.pins.digits}
                          onChange={(digits) =>
                            updateDevice(selectedIdx, (d) =>
                              d.type === "seven-seg-4"
                                ? { ...d, pins: { ...d.pins, digits } }
                                : d,
                            )
                          }
                          options={availablePorts.flatMap((p) =>
                            /^P[A-I]$/.test(p)
                              ? [
                                  { value: `${p}0..3`, label: `${p}0..3` },
                                  { value: `${p}4..7`, label: `${p}4..7` },
                                  { value: `${p}8..11`, label: `${p}8..11` },
                                  { value: `${p}12..15`, label: `${p}12..15` },
                                ]
                              : [
                                  { value: `${p}.0..3`, label: `${p}.0..3` },
                                  { value: `${p}.4..7`, label: `${p}.4..7` },
                                ],
                          )}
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
                          options={availablePorts.map((p) => ({ value: p, label: p }))}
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
                            options={availablePins.map((p) => ({ value: p, label: p }))}
                          />
                        </FieldRow>
                      ))}
                      <FieldRow label="总线位宽">
                        <DarkSelect
                          width="100%"
                          value={String(selectedDev.props?.bitMode ?? 8)}
                          onChange={(v) =>
                            updateDevice(selectedIdx, (d) =>
                              d.type === "lcd1602"
                                ? { ...d, props: { ...d.props, bitMode: Number(v) as 4 | 8 } }
                                : d,
                            )
                          }
                          options={[
                            { value: "8", label: "8 位并行" },
                            { value: "4", label: "4 位并行" },
                          ]}
                        />
                      </FieldRow>
                      <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                        <input
                          type="checkbox"
                          checked={selectedDev.props?.cgram ?? true}
                          onChange={(e) =>
                            updateDevice(selectedIdx, (d) =>
                              d.type === "lcd1602"
                                ? { ...d, props: { ...d.props, cgram: e.currentTarget.checked } }
                                : d,
                            )
                          }
                        />
                        <span>启用自定义字库 (CGRAM)</span>
                      </label>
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
                      <div style={{ gridColumn: "1 / -1" }}>
                        <FieldRow label="采样窗口周期数 (windowCycles)">
                          <input
                            type="number"
                            min={1000}
                            max={10_000_000}
                            step={1000}
                            value={selectedDev.props?.windowCycles ?? 20000}
                            onInput={(e) => {
                              const windowCycles = Math.max(1000, Number(e.currentTarget.value) || 20000);
                              updateDevice(selectedIdx, (d) =>
                                d.type === "logic-analyzer"
                                  ? { ...d, props: { ...d.props, windowCycles } }
                                  : d,
                              );
                            }}
                            style={inputStyle("100%")}
                          />
                        </FieldRow>
                      </div>
                    </div>
                  )}

                  {selectedDev.type === "matrix-keypad" && (
                    <FieldRow label="自定义按键标签 (16项，逗号分隔)">
                      <input
                        value={labelListDraft}
                        placeholder="如 1,2,3,A,4,5,6,B,7,8,9,C,*,0,#,D"
                        onInput={(e) => {
                          const raw = e.currentTarget.value;
                          setLabelListDraft(raw);
                          const labels = raw
                            .split(",")
                            .map((s) => s.trim())
                            .filter(Boolean);
                          updateDevice(selectedIdx, (d) =>
                            d.type === "matrix-keypad"
                              ? { ...d, props: { ...d.props, labels: labels.length ? labels : undefined } }
                              : d,
                          );
                        }}
                        style={inputStyle("100%")}
                      />
                    </FieldRow>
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
                          options={availablePins.map((p) => ({ value: p, label: p }))}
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
                      <FieldRow label="最高频率 (Hz)">
                        <input
                          type="number"
                          min={100}
                          max={20000}
                          step={100}
                          value={selectedDev.props?.maxFreq ?? 5000}
                          onInput={(e) => {
                            const maxFreq = Math.max(100, Math.min(20000, Number(e.currentTarget.value) || 5000));
                            updateDevice(selectedIdx, (d) =>
                              d.type === "buzzer" ? { ...d, props: { ...d.props, maxFreq } } : d,
                            );
                          }}
                          style={inputStyle("100%")}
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
                    <>
                      <FieldRow label="按键引脚列表 (支持 8051/STM32/ESP32)">
                        <input
                          value={pinListDraft}
                          placeholder="如 P3.2, P3.3 或 PA0, PB1 或 GPIO0"
                          onInput={(e) => {
                            const raw = e.currentTarget.value;
                            setPinListDraft(raw);
                            const { valid, invalid } = parsePinList(raw);
                            setPinListInvalid(invalid);
                            if (valid.length > 0 && invalid.length === 0) {
                              updateDevice(selectedIdx, (d) =>
                                d.type === "push-buttons" ? { ...d, pins: { buttons: valid } } : d,
                              );
                            }
                          }}
                          style={inputStyle("100%")}
                        />
                        {pinListInvalid.length > 0 && (
                          <span style={{ fontSize: 10, color: "#fca5a5" }}>
                            无效引脚：{pinListInvalid.join(", ")}
                          </span>
                        )}
                      </FieldRow>
                      <FieldRow label="按键标签 (逗号分隔)">
                        <input
                          value={labelListDraft}
                          placeholder="如 K1, K2, K3"
                          onInput={(e) => {
                            const raw = e.currentTarget.value;
                            setLabelListDraft(raw);
                            const labels = raw
                              .split(",")
                              .map((s) => s.trim())
                              .filter(Boolean);
                            updateDevice(selectedIdx, (d) =>
                              d.type === "push-buttons"
                                ? { ...d, props: { ...d.props, labels: labels.length ? labels : undefined } }
                                : d,
                            );
                          }}
                          style={inputStyle("100%")}
                        />
                      </FieldRow>
                      <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                        <input
                          type="checkbox"
                          checked={selectedDev.props?.activeLow ?? true}
                          onChange={(e) =>
                            updateDevice(selectedIdx, (d) =>
                              d.type === "push-buttons"
                                ? { ...d, props: { ...d.props, activeLow: e.currentTarget.checked } }
                                : d,
                            )
                          }
                        />
                        <span>按下为低电平 (activeLow)</span>
                      </label>
                    </>
                  )}

                  {selectedDev.type === "dip-switch" && (
                    <>
                      <FieldRow label="拨码引脚列表 (支持 8051/STM32/ESP32)">
                        <input
                          value={pinListDraft}
                          placeholder="如 P2.0, P2.1 或 PA0, PA1 或 GPIO4"
                          onInput={(e) => {
                            const raw = e.currentTarget.value;
                            setPinListDraft(raw);
                            const { valid, invalid } = parsePinList(raw);
                            setPinListInvalid(invalid);
                            if (valid.length > 0 && invalid.length === 0) {
                              updateDevice(selectedIdx, (d) =>
                                d.type === "dip-switch" ? { ...d, pins: { switches: valid } } : d,
                              );
                            }
                          }}
                          style={inputStyle("100%")}
                        />
                        {pinListInvalid.length > 0 && (
                          <span style={{ fontSize: 10, color: "#fca5a5" }}>
                            无效引脚：{pinListInvalid.join(", ")}
                          </span>
                        )}
                      </FieldRow>
                      <FieldRow label="初始拨码状态 (勾选为高电平 1)">
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                          {selectedDev.pins.switches.map((sw, i) => {
                            const checked = (selectedDev.props?.initialState?.[i] ?? 0) !== 0;
                            return (
                              <label
                                key={`${sw}-${i}`}
                                style={{ display: "flex", alignItems: "center", gap: 3, fontSize: 10, fontFamily: "var(--font-mono)" }}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(e) => {
                                    const on = e.currentTarget.checked ? 1 : 0;
                                    updateDevice(selectedIdx, (d) => {
                                      if (d.type !== "dip-switch") return d;
                                      const next = Array.from(
                                        { length: d.pins.switches.length },
                                        (_, idx) => d.props?.initialState?.[idx] ?? 0,
                                      );
                                      next[i] = on;
                                      return { ...d, props: { ...d.props, initialState: next } };
                                    });
                                  }}
                                />
                                <span>{i + 1}</span>
                              </label>
                            );
                          })}
                        </div>
                      </FieldRow>
                    </>
                  )}

                  {GENERIC_FORMS[selectedDev.type] && (
                    <GenericDeviceFields
                      dev={selectedDev}
                      form={GENERIC_FORMS[selectedDev.type]!}
                      ports={availablePorts}
                      pinsList={availablePins}
                      onChange={(next) => updateDevice(selectedIdx, () => next)}
                    />
                  )}

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginTop: 4 }}>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        const { w } = getDeviceSize(selectedDev);
                        const nx = Math.max(0, Math.round((draft.canvas.width - w) / 2));
                        updateDevice(selectedIdx, (d) => ({ ...d, x: nx }));
                      }}
                    >
                      水平居中
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        const { h } = getDeviceSize(selectedDev);
                        const ny = Math.max(0, Math.round((draft.canvas.height - h) / 2));
                        updateDevice(selectedIdx, (d) => ({ ...d, y: ny }));
                      }}
                    >
                      垂直居中
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={selectedIdx === 0}
                      onClick={() => moveLayer(selectedIdx, -1)}
                    >
                      上移图层
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={selectedIdx === draft.devices.length - 1}
                      onClick={() => moveLayer(selectedIdx, 1)}
                    >
                      下移图层
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={duplicateSelected}
                    >
                      复制外设
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={deleteSelected}
                    >
                      删除外设
                    </button>
                  </div>
                </>
              )}
    </div>
  );
}

function GenericDeviceFields({
  dev,
  form,
  ports,
  pinsList,
  onChange,
}: {
  dev: DeviceConfig;
  form: GenericForm;
  ports: readonly PortName[];
  pinsList: readonly PinName[];
  onChange: (next: DeviceConfig) => void;
}) {
  const pins = dev.pins as Record<string, string | undefined>;
  const props = (("props" in dev && dev.props) || {}) as Record<string, unknown>;
  const setPin = (key: string, value: string) => {
    const nextPins = { ...pins };
    if (value) nextPins[key] = value;
    else delete nextPins[key];
    onChange({ ...dev, pins: nextPins } as DeviceConfig);
  };
  const setProp = (key: string, value: unknown) => {
    onChange({ ...dev, props: { ...props, [key]: value } } as DeviceConfig);
  };

  return (
    <>
      {form.pins.map((f) => (
        <FieldRow key={f.key} label={f.label}>
          <DarkSelect
            width="100%"
            value={pins[f.key] ?? ""}
            onChange={(v) => setPin(f.key, v)}
            options={[
              ...(f.optional ? [{ value: "", label: "（不连接）" }] : []),
              ...(f.kind === "port" ? ports : pinsList).map((p) => ({ value: p, label: p })),
            ]}
          />
        </FieldRow>
      ))}
      {form.texts?.map((t) => (
        <FieldRow key={t.key} label={t.label}>
          <input
            value={typeof props[t.key] === "string" ? (props[t.key] as string) : ""}
            placeholder={t.placeholder}
            onInput={(e) => setProp(t.key, e.currentTarget.value)}
            style={inputStyle("100%")}
          />
        </FieldRow>
      ))}
      {form.numbers?.map((n) => (
        <FieldRow key={n.key} label={n.label}>
          <input
            type="number"
            min={n.min}
            max={n.max}
            step={n.step}
            value={typeof props[n.key] === "number" ? (props[n.key] as number) : n.def}
            onInput={(e) => {
              const raw = Number(e.currentTarget.value);
              if (Number.isFinite(raw)) setProp(n.key, Math.max(n.min, Math.min(n.max, raw)));
            }}
            style={inputStyle("100%")}
          />
        </FieldRow>
      ))}
      {form.colors?.map((c) => (
        <ColorField
          key={c.key}
          label={c.label}
          value={typeof props[c.key] === "string" ? (props[c.key] as string) : c.def}
          onChange={(v) => setProp(c.key, v)}
        />
      ))}
      {form.flags?.map((fl) => (
        <label key={fl.key} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
          <input
            type="checkbox"
            checked={typeof props[fl.key] === "boolean" ? (props[fl.key] as boolean) : fl.def}
            onChange={(e) => setProp(fl.key, e.currentTarget.checked)}
          />
          <span>{fl.label}</span>
        </label>
      ))}
    </>
  );
}
