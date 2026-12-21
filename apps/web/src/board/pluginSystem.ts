import type { CpuSnapshot, SimEvent } from "../backend/protocol";
import type { GenericForm } from "../components/boardBuilder/shared";
import type { VirtualDevice } from "../devices/types";
import type { DeviceCategory, DeviceDescriptor } from "./deviceRegistry";
import { parsePin, parsePort, type PinName, type PluginDeviceConfig, type PortName } from "./schema";

export type PluginDeviceType = `plugin:${string}`;

export interface PluginCoreI2cManifest {
  kind: "i2c";
  name: string;
  addr: string | number;
  mode?: "regmap" | "raw";
  defaultValue?: number;
  regs?: Record<string, string | number>;
  ro?: Array<string | number>;
}

export interface PluginCorePinManifest {
  kind: "pin";
  name: string;
  pins: { p0: string; p1?: string; p2?: string };
  rule: "invert" | "echo" | "and" | "nand" | "low_pulse" | "manual";
  pulseUs?: number;
}

export type PluginCoreManifest = PluginCoreI2cManifest | PluginCorePinManifest;

export interface PluginPinSpec {
  key: string;
  label: string;
  kind: "pin" | "port";
  default51: string;
  defaultArm: string;
  defaultEsp: string;
  optional?: boolean;
}

export type PluginWidgetSpec =
  | {
      kind: "indicator";
      pinKey: string;
      activeLow?: boolean;
      onLabel?: string;
      offLabel?: string;
      color?: string;
    }
  | {
      kind: "toggle";
      pinKey: string;
      activeLow?: boolean;
      onLabel?: string;
      offLabel?: string;
    }
  | {
      kind: "slider";
      pinKey?: string;
      label?: string;
      unit?: string;
      min: number;
      max: number;
      step?: number;
      initial?: number;
      /** 可选：将滑块值写入核心插件寄存器（例如 "bme280.reg:FA"） */
      coreParamKey?: string;
      /** 可选：将滑块值映射为 mV 模拟电压（默认 0..3300） */
      toMillivolts?: boolean;
    }
  | {
      kind: "i2c-monitor";
      addrLabel?: string;
      label?: string;
      slider?: {
        label: string;
        unit?: string;
        min: number;
        max: number;
        step?: number;
        initial: number;
        coreParamKey: string;
      };
    };

export interface PulsePeripheralPluginBase {
  apiVersion: 1;
  id: string;
  name: string;
  builderLabel?: string;
  shortTag: string;
  category: DeviceCategory;
  color: string;
  size: { w: number; h: number };
  description?: string;
  pins: PluginPinSpec[];
  defaultProps?: Record<string, unknown>;
  form?: GenericForm;
  corePlugin?: PluginCoreManifest;
}

export interface PulseJsonPeripheralPlugin extends PulsePeripheralPluginBase {
  widget: PluginWidgetSpec;
}

export interface PluginHostContext {
  parsePin: typeof parsePin;
  parsePort: typeof parsePort;
  readPinLevel: (snapshot: CpuSnapshot, pinName: string) => boolean;
  setPinInput: (pinId: number, level: number, analogMv?: number) => void;
  setBusDeviceParam: (index: number, key: string, value: number) => void;
  requestSync: () => void;
  requestRender: () => void;
}

export interface PluginVirtualDevice extends VirtualDevice {
  ownedPorts?: () => number[];
  portContribution?: (port: number) => number;
  universalPinLevels?: () => Array<{ pinId: number; high: boolean }>;
  getAnalogInputs?: () => Array<{ pinId: number; mv: number }>;
  onPointerDown?: (px: number, py: number) => boolean;
  onPointerMove?: (px: number, py: number) => boolean;
  onPointerUp?: () => boolean;
  onWheel?: (px: number, py: number, deltaY: number) => boolean;
  applyCoreState?: (state: string) => boolean;
  dispose?: () => void;
}

export interface PulseJsPeripheralPlugin extends PulsePeripheralPluginBase {
  createDevice: (config: PluginDeviceConfig, host: PluginHostContext) => PluginVirtualDevice;
}

export type PulsePeripheralPlugin = PulseJsonPeripheralPlugin | PulseJsPeripheralPlugin;

export interface RegisteredPeripheralPlugin {
  type: PluginDeviceType;
  source: "json" | "js";
  filename?: string;
  rawJson?: string;
  plugin: PulsePeripheralPlugin;
  descriptor: DeviceDescriptor<PluginDeviceConfig>;
  form: GenericForm;
  corePlugin?: PluginCoreManifest;
  createDevice: (config: PluginDeviceConfig, host: PluginHostContext) => PluginVirtualDevice;
}

const STORAGE_KEY = "pulse_peripheral_plugins_v1";
const VALID_CATEGORIES = new Set<DeviceCategory>(["display", "input", "bus", "actuator"]);

const registry = new Map<PluginDeviceType, RegisteredPeripheralPlugin>();
const listeners = new Set<() => void>();

function notifyListeners() {
  for (const fn of listeners) fn();
}

export function subscribePeripheralPlugins(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function normalizePluginType(rawId: string): PluginDeviceType {
  const cleaned = rawId
    .trim()
    .replace(/^plugin:/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleaned) throw new Error("插件 id 不能为空且须包含字母或数字");
  return `plugin:${cleaned}`;
}

export function isPluginDeviceType(type: string): type is PluginDeviceType {
  return type.startsWith("plugin:");
}

export function readPinFromSnapshot(snapshot: CpuSnapshot, pinName: string): boolean {
  try {
    const parsed = parsePin(pinName);
    const levels = snapshot.gpio?.levels ?? snapshot.pins;
    if (parsed.arch === "mcs51") {
      return ((snapshot.pins[parsed.port] ?? 0xFF) & (1 << parsed.bit)) !== 0;
    }
    const byteIdx = parsed.pinId >> 3;
    const bitIdx = parsed.pinId & 7;
    return ((levels[byteIdx] ?? 0) & (1 << bitIdx)) !== 0;
  } catch {
    return false;
  }
}

function buildAutoForm(plugin: PulsePeripheralPlugin): GenericForm {
  if (plugin.form) return plugin.form;
  return {
    pins: plugin.pins.map((p) => ({
      key: p.key,
      label: p.label,
      kind: p.kind,
      optional: p.optional,
    })),
  };
}

function pickDefaultPin(spec: PluginPinSpec, mcuModel: string): string {
  const m = mcuModel.trim().toLowerCase();
  if (m.startsWith("stm32")) return spec.defaultArm;
  if (m.startsWith("esp32")) return spec.defaultEsp;
  return spec.default51;
}

function buildPluginDescriptor(
  type: PluginDeviceType,
  plugin: PulsePeripheralPlugin,
): DeviceDescriptor<PluginDeviceConfig> {
  return {
    type,
    label: plugin.name,
    builderLabel: plugin.builderLabel ?? `${plugin.name} (插件)`,
    shortTag: plugin.shortTag.slice(0, 4).toUpperCase(),
    category: plugin.category,
    color: plugin.color,
    defaultSize: { w: plugin.size.w, h: plugin.size.h },
    summarizePins: (dev) => {
      const entries = Object.entries(dev.pins ?? {});
      return entries.length > 0
        ? entries.map(([k, v]) => `${k.toUpperCase()}:${v}`).join(" ")
        : plugin.shortTag;
    },
    createDefault: (id, x, y, mcuModel) => {
      const pins: Record<string, string> = {};
      for (const spec of plugin.pins) {
        if (!spec.optional) pins[spec.key] = pickDefaultPin(spec, mcuModel);
      }
      return {
        id,
        type,
        x,
        y,
        pins,
        props: plugin.defaultProps ? structuredClone(plugin.defaultProps) : {},
      };
    },
  };
}

function roundBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string,
  stroke: string,
) {
  ctx.fillStyle = fill;
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect?.(x, y, w, h, r) ?? ctx.rect(x, y, w, h);
  ctx.fill();
  ctx.stroke();
}

function createJsonWidgetDevice(
  plugin: PulseJsonPeripheralPlugin,
  config: PluginDeviceConfig,
  host: PluginHostContext,
): PluginVirtualDevice {
  const { w, h } = plugin.size;
  const widget = plugin.widget;
  const props = config.props ?? {};

  if (widget.kind === "indicator") {
    let active = false;
    const pinName = config.pins[widget.pinKey] ?? "";
    const activeLow = Boolean(props.activeLow ?? widget.activeLow ?? false);
    const accent = typeof props.color === "string" ? props.color : (widget.color ?? plugin.color);
    return {
      id: config.id,
      update(_events: readonly SimEvent[], _prev: Uint8Array, snapshot: CpuSnapshot) {
        const high = pinName ? host.readPinLevel(snapshot, pinName) : false;
        active = activeLow ? !high : high;
      },
      reset() {
        active = false;
      },
      render(ctx) {
        ctx.save();
        roundBox(ctx, config.x, config.y, w, h, 8, "#0f172a", active ? accent : "#334155");
        ctx.fillStyle = active ? accent : "#1e293b";
        ctx.beginPath();
        ctx.arc(config.x + 28, config.y + h / 2, Math.min(14, h * 0.24), 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = active ? "#f8fafc" : "#475569";
        ctx.lineWidth = 1.2;
        ctx.stroke();

        ctx.fillStyle = "#e2e8f0";
        ctx.font = "600 12px ui-sans-serif, system-ui, sans-serif";
        ctx.textBaseline = "middle";
        ctx.fillText(plugin.name, config.x + 50, config.y + h / 2 - 9);
        ctx.fillStyle = active ? accent : "#94a3b8";
        ctx.font = "500 10px ui-monospace, monospace";
        const statusText = active ? (widget.onLabel ?? "ON") : (widget.offLabel ?? "OFF");
        ctx.fillText(`${pinName || "-"} · ${statusText}`, config.x + 50, config.y + h / 2 + 10);
        ctx.restore();
      },
    };
  }

  if (widget.kind === "toggle") {
    const pinName = config.pins[widget.pinKey] ?? "";
    let parsedPin: ReturnType<typeof parsePin> | null = null;
    try {
      if (pinName) parsedPin = host.parsePin(pinName);
    } catch {
      parsedPin = null;
    }
    const activeLow = Boolean(props.activeLow ?? widget.activeLow ?? true);
    let toggled = Boolean(props.initialOn ?? false);
    const pinHigh = () => (activeLow ? !toggled : toggled);

    return {
      id: config.id,
      ownedPorts: () => (parsedPin?.arch === "mcs51" ? [parsedPin.port] : []),
      portContribution: (port) => {
        if (!parsedPin || parsedPin.arch !== "mcs51" || parsedPin.port !== port) return 0xFF;
        return pinHigh() ? 0xFF : 0xFF & ~(1 << parsedPin.bit);
      },
      universalPinLevels: () => {
        if (!parsedPin || parsedPin.arch === "mcs51") return [];
        return [{ pinId: parsedPin.pinId, high: pinHigh() }];
      },
      onPointerDown(px, py) {
        if (px < config.x || px > config.x + w || py < config.y || py > config.y + h) return false;
        toggled = !toggled;
        host.requestSync();
        return true;
      },
      update() {},
      reset() {
        toggled = Boolean(props.initialOn ?? false);
        host.requestSync();
      },
      render(ctx) {
        ctx.save();
        roundBox(ctx, config.x, config.y, w, h, 8, "#0f172a", toggled ? plugin.color : "#334155");
        const pillX = config.x + 12;
        const pillY = config.y + h / 2 - 11;
        roundBox(ctx, pillX, pillY, 40, 22, 11, toggled ? plugin.color : "#334155", "#64748b");
        ctx.fillStyle = "#f8fafc";
        ctx.beginPath();
        ctx.arc(toggled ? pillX + 29 : pillX + 11, pillY + 11, 8, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = "#e2e8f0";
        ctx.font = "600 12px ui-sans-serif, system-ui, sans-serif";
        ctx.textBaseline = "middle";
        ctx.fillText(plugin.name, config.x + 60, config.y + h / 2 - 9);
        ctx.fillStyle = toggled ? plugin.color : "#94a3b8";
        ctx.font = "500 10px ui-monospace, monospace";
        const lbl = toggled ? (widget.onLabel ?? "ON") : (widget.offLabel ?? "OFF");
        ctx.fillText(`${pinName || "-"} · ${lbl}`, config.x + 60, config.y + h / 2 + 10);
        ctx.restore();
      },
    };
  }

  if (widget.kind === "slider") {
    const pinName = widget.pinKey ? (config.pins[widget.pinKey] ?? "") : "";
    let parsedPin: ReturnType<typeof parsePin> | null = null;
    try {
      if (pinName) parsedPin = host.parsePin(pinName);
    } catch {
      parsedPin = null;
    }
    let val = typeof props.initial === "number" ? props.initial : (widget.initial ?? widget.min);
    let dragging = false;
    const trackX = () => config.x + 14;
    const trackW = () => Math.max(40, w - 28);
    const trackY = () => config.y + h - 22;

    const pushVal = () => {
      if (widget.coreParamKey) host.setBusDeviceParam(0, widget.coreParamKey, val);
      host.requestSync();
    };
    const updateFromX = (px: number) => {
      const ratio = Math.max(0, Math.min(1, (px - trackX()) / trackW()));
      const step = widget.step ?? 1;
      const raw = widget.min + ratio * (widget.max - widget.min);
      val = Math.round(raw / step) * step;
      val = Math.max(widget.min, Math.min(widget.max, val));
      pushVal();
    };

    return {
      id: config.id,
      getAnalogInputs: () => {
        if (!parsedPin || widget.toMillivolts === false) return [];
        const ratio = (val - widget.min) / Math.max(1e-9, widget.max - widget.min);
        return [{ pinId: parsedPin.pinId, mv: Math.round(ratio * 3300) }];
      },
      onPointerDown(px, py) {
        if (px < config.x || px > config.x + w || py < config.y || py > config.y + h) return false;
        dragging = true;
        updateFromX(px);
        return true;
      },
      onPointerMove(px, _py) {
        if (!dragging) return false;
        updateFromX(px);
        return true;
      },
      onPointerUp() {
        if (!dragging) return false;
        dragging = false;
        return true;
      },
      update() {},
      reset() {
        val = typeof props.initial === "number" ? props.initial : (widget.initial ?? widget.min);
        pushVal();
      },
      render(ctx) {
        ctx.save();
        roundBox(ctx, config.x, config.y, w, h, 8, "#0f172a", "#334155");
        ctx.fillStyle = "#e2e8f0";
        ctx.font = "600 11px ui-sans-serif, system-ui, sans-serif";
        ctx.fillText(widget.label ?? plugin.name, config.x + 14, config.y + 20);
        ctx.fillStyle = plugin.color;
        ctx.font = "600 12px ui-monospace, monospace";
        ctx.fillText(`${val}${widget.unit ?? ""}`, config.x + 14, config.y + 38);

        const tx = trackX();
        const ty = trackY();
        const tw = trackW();
        const ratio = (val - widget.min) / Math.max(1e-9, widget.max - widget.min);
        ctx.fillStyle = "#1e293b";
        ctx.fillRect(tx, ty - 3, tw, 6);
        ctx.fillStyle = plugin.color;
        ctx.fillRect(tx, ty - 3, tw * ratio, 6);
        ctx.fillStyle = "#f8fafc";
        ctx.beginPath();
        ctx.arc(tx + tw * ratio, ty, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      },
    };
  }

  // i2c-monitor
  const sliderCfg = widget.slider;
  let sliderVal = sliderCfg?.initial ?? 0;
  let dragging = false;
  let stateText = "未连接";
  const trackX = () => config.x + 12;
  const trackW = () => Math.max(40, w - 24);
  const trackY = () => config.y + h - 18;
  const updateFromX = (px: number) => {
    if (!sliderCfg) return;
    const ratio = Math.max(0, Math.min(1, (px - trackX()) / trackW()));
    const step = sliderCfg.step ?? 1;
    sliderVal = Math.round((sliderCfg.min + ratio * (sliderCfg.max - sliderCfg.min)) / step) * step;
    sliderVal = Math.max(sliderCfg.min, Math.min(sliderCfg.max, sliderVal));
    host.setBusDeviceParam(0, sliderCfg.coreParamKey, sliderVal);
  };

  return {
    id: config.id,
    applyCoreState(text) {
      if (text === stateText) return false;
      stateText = text;
      return true;
    },
    onPointerDown(px, py) {
      if (!sliderCfg) return false;
      if (px < config.x || px > config.x + w || py < config.y + h - 34 || py > config.y + h) {
        return false;
      }
      dragging = true;
      updateFromX(px);
      return true;
    },
    onPointerMove(px) {
      if (!dragging) return false;
      updateFromX(px);
      return true;
    },
    onPointerUp() {
      if (!dragging) return false;
      dragging = false;
      return true;
    },
    update() {},
    reset() {
      if (sliderCfg) {
        sliderVal = sliderCfg.initial;
        host.setBusDeviceParam(0, sliderCfg.coreParamKey, sliderVal);
      }
    },
    render(ctx) {
      ctx.save();
      roundBox(ctx, config.x, config.y, w, h, 8, "#0f172a", plugin.color);
      ctx.fillStyle = plugin.color;
      ctx.font = "700 11px ui-monospace, monospace";
      ctx.fillText(
        `${widget.label ?? plugin.name} ${widget.addrLabel ?? ""}`.trim(),
        config.x + 12,
        config.y + 18,
      );
      ctx.fillStyle = "#94a3b8";
      ctx.font = "500 10px ui-monospace, monospace";
      const match = stateText.match(/plugins=\[([^\]]*)\]/);
      const disp = match ? match[1] : stateText;
      ctx.fillText(disp.slice(0, 28) || "等待核心状态…", config.x + 12, config.y + 36);
      if (sliderCfg) {
        ctx.fillStyle = "#e2e8f0";
        ctx.font = "500 10px ui-sans-serif, system-ui, sans-serif";
        ctx.fillText(
          `${sliderCfg.label}: ${sliderVal}${sliderCfg.unit ?? ""}`,
          config.x + 12,
          config.y + h - 30,
        );
        const tx = trackX();
        const ty = trackY();
        const tw = trackW();
        const ratio = (sliderVal - sliderCfg.min) / Math.max(1e-9, sliderCfg.max - sliderCfg.min);
        ctx.fillStyle = "#1e293b";
        ctx.fillRect(tx, ty - 3, tw, 6);
        ctx.fillStyle = plugin.color;
        ctx.fillRect(tx, ty - 3, tw * ratio, 6);
        ctx.fillStyle = "#f8fafc";
        ctx.beginPath();
        ctx.arc(tx + tw * ratio, ty, 6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    },
  };
}

function validatePluginBase(raw: unknown): asserts raw is PulsePeripheralPluginBase {
  if (!raw || typeof raw !== "object") throw new Error("插件定义必须是对象");
  const p = raw as Record<string, unknown>;
  if (p.apiVersion !== 1) throw new Error(`不支持的插件 apiVersion: ${String(p.apiVersion)}（预期 1）`);
  if (typeof p.id !== "string" || !p.id.trim()) throw new Error("插件缺少有效字段 id");
  if (typeof p.name !== "string" || !p.name.trim()) throw new Error("插件缺少有效字段 name");
  if (typeof p.shortTag !== "string" || !p.shortTag.trim()) throw new Error("插件缺少有效字段 shortTag");
  if (typeof p.category !== "string" || !VALID_CATEGORIES.has(p.category as DeviceCategory)) {
    throw new Error(`插件 category 无效: ${String(p.category)}（应为 display/input/bus/actuator）`);
  }
  if (typeof p.color !== "string" || !p.color.trim()) throw new Error("插件缺少有效字段 color");
  const size = p.size as { w?: unknown; h?: unknown } | undefined;
  if (!size || typeof size.w !== "number" || typeof size.h !== "number" || size.w <= 0 || size.h <= 0) {
    throw new Error("插件缺少有效尺寸字段 size: { w, h }");
  }
  if (!Array.isArray(p.pins)) throw new Error("插件 pins 必须是数组");
}

function persistJsonPlugins() {
  try {
    if (typeof localStorage === "undefined") return;
    const saved: string[] = [];
    for (const entry of registry.values()) {
      if (entry.source === "json" && entry.rawJson) saved.push(entry.rawJson);
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
  } catch {
    // 隐私模式或测试环境忽略持久化失败
  }
}

export function registerPeripheralPlugin(
  plugin: PulsePeripheralPlugin,
  meta: { source: "json" | "js"; filename?: string; rawJson?: string } = {
    source: "createDevice" in plugin ? "js" : "json",
  },
): RegisteredPeripheralPlugin {
  validatePluginBase(plugin);
  const type = normalizePluginType(plugin.id);
  const descriptor = buildPluginDescriptor(type, plugin);
  const form = buildAutoForm(plugin);
  const isJs = "createDevice" in plugin && typeof plugin.createDevice === "function";
  if (!isJs && !("widget" in plugin && plugin.widget && typeof plugin.widget === "object")) {
    throw new Error("声明式 JSON 插件缺少 widget 字段");
  }
  const entry: RegisteredPeripheralPlugin = {
    type,
    source: isJs ? "js" : meta.source,
    filename: meta.filename,
    rawJson: meta.rawJson,
    plugin,
    descriptor,
    form,
    corePlugin: plugin.corePlugin,
    createDevice: (config, host) =>
      isJs
        ? (plugin as PulseJsPeripheralPlugin).createDevice(config, host)
        : createJsonWidgetDevice(plugin as PulseJsonPeripheralPlugin, config, host),
  };
  registry.set(type, entry);
  if (entry.source === "json") persistJsonPlugins();
  notifyListeners();
  return entry;
}

export function loadPeripheralPluginFromJson(
  rawJson: string,
  filename?: string,
): RegisteredPeripheralPlugin {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    throw new Error(`插件 JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`);
  }
  validatePluginBase(parsed);
  if ("createDevice" in (parsed as unknown as Record<string, unknown>)) {
    throw new Error("JSON 插件不支持 createDevice 函数，请使用 .js/.mjs ESM 模块");
  }
  return registerPeripheralPlugin(parsed as PulseJsonPeripheralPlugin, {
    source: "json",
    filename,
    rawJson: JSON.stringify(parsed, null, 2),
  });
}

function encodeBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export async function loadPeripheralPluginFromJsSource(
  source: string,
  filename = "plugin.mjs",
): Promise<RegisteredPeripheralPlugin> {
  let mod: Record<string, unknown> | null = null;
  let blobUrl: string | null = null;
  try {
    if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function" && typeof Blob !== "undefined") {
      blobUrl = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
      mod = (await import(/* @vite-ignore */ blobUrl)) as Record<string, unknown>;
    }
  } catch {
    mod = null;
  } finally {
    if (blobUrl) URL.revokeObjectURL(blobUrl);
  }
  if (!mod) {
    const dataUrl = `data:text/javascript;base64,${encodeBase64Utf8(source)}`;
    mod = (await import(/* @vite-ignore */ dataUrl)) as Record<string, unknown>;
  }
  const exported = (mod.default ?? mod.plugin ?? mod) as unknown;
  validatePluginBase(exported);
  if (typeof (exported as PulseJsPeripheralPlugin).createDevice !== "function") {
    throw new Error("ESM 外设插件必须导出包含 createDevice(config, host) 方法的默认对象");
  }
  return registerPeripheralPlugin(exported as PulseJsPeripheralPlugin, {
    source: "js",
    filename,
  });
}

export function unregisterPeripheralPlugin(type: PluginDeviceType): boolean {
  const ok = registry.delete(type);
  if (ok) {
    persistJsonPlugins();
    notifyListeners();
  }
  return ok;
}

export function getPeripheralPlugin(type: string): RegisteredPeripheralPlugin | undefined {
  return registry.get(type as PluginDeviceType);
}

export function listPeripheralPlugins(): RegisteredPeripheralPlugin[] {
  return Array.from(registry.values());
}

export function clearAllPeripheralPlugins(): void {
  if (registry.size === 0) return;
  registry.clear();
  persistJsonPlugins();
  notifyListeners();
}

export function restorePersistedPlugins(): number {
  let restored = 0;
  try {
    if (typeof localStorage === "undefined") return 0;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return 0;
    const items = JSON.parse(raw) as unknown;
    if (!Array.isArray(items)) return 0;
    for (const entry of items) {
      if (typeof entry !== "string") continue;
      try {
        loadPeripheralPluginFromJson(entry);
        restored++;
      } catch {
        // 跳过损坏的历史缓存条目
      }
    }
  } catch {
    return 0;
  }
  return restored;
}

export function makePlaceholderPluginDevice(
  config: PluginDeviceConfig,
  size: { w: number; h: number },
): VirtualDevice {
  return {
    id: config.id,
    update() {},
    reset() {},
    render(ctx) {
      ctx.save();
      ctx.strokeStyle = "#f59e0b";
      ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.roundRect?.(config.x, config.y, size.w, size.h, 8) ??
        ctx.rect(config.x, config.y, size.w, size.h);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#fbbf24";
      ctx.font = "600 11px ui-monospace, monospace";
      ctx.fillText(config.type, config.x + 10, config.y + 22);
      ctx.fillStyle = "#94a3b8";
      ctx.font = "500 10px ui-sans-serif, system-ui, sans-serif";
      ctx.fillText("插件未加载", config.x + 10, config.y + 40);
      ctx.restore();
    },
  };
}

/** 内置一键体验示例外设插件（声明式 JSON） */
export const SAMPLE_PLUGIN_TEMPLATES: ReadonlyArray<{
  key: string;
  label: string;
  desc: string;
  manifest: PulseJsonPeripheralPlugin;
}> = [
  {
    key: "relay-module",
    label: "GPIO 继电器模块",
    desc: "低电平吸合的单路继电器指示外设（纯声明式 JSON，支持跨架构引脚）",
    manifest: {
      apiVersion: 1,
      id: "relay-module",
      name: "继电器模块",
      builderLabel: "单路继电器 (插件)",
      shortTag: "RLY",
      category: "actuator",
      color: "#f97316",
      size: { w: 184, h: 64 },
      description: "演示运行时加载的 GPIO 输出执行器插件",
      pins: [
        {
          key: "in",
          label: "控制引脚 IN",
          kind: "pin",
          default51: "P1.0",
          defaultArm: "PA1",
          defaultEsp: "GPIO2",
        },
      ],
      defaultProps: { activeLow: true },
      form: {
        pins: [{ key: "in", label: "控制引脚 IN", kind: "pin" }],
        flags: [{ key: "activeLow", label: "低电平吸合", def: true }],
        colors: [{ key: "color", label: "指示灯颜色", def: "#f97316" }],
      },
      widget: {
        kind: "indicator",
        pinKey: "in",
        activeLow: true,
        onLabel: "吸合",
        offLabel: "断开",
        color: "#f97316",
      },
    },
  },
  {
    key: "bme280-i2c",
    label: "BME280 I2C 传感器",
    desc: "0x76 寄存器表模式 (0xD0=0x60)，自动挂载到仿真核心 I2C 总线并带交互滑块",
    manifest: {
      apiVersion: 1,
      id: "bme280-i2c",
      name: "BME280",
      builderLabel: "BME280 温压传感器 (I2C 插件)",
      shortTag: "BME",
      category: "bus",
      color: "#10b981",
      size: { w: 224, h: 86 },
      description: "通过 corePlugin 自动向 Rust/WASM 核心注入 0x76 I2C 寄存器表从机",
      pins: [
        {
          key: "scl",
          label: "SCL 时钟",
          kind: "pin",
          default51: "P2.1",
          defaultArm: "PB6",
          defaultEsp: "GPIO6",
        },
        {
          key: "sda",
          label: "SDA 数据",
          kind: "pin",
          default51: "P2.0",
          defaultArm: "PB7",
          defaultEsp: "GPIO5",
        },
      ],
      corePlugin: {
        kind: "i2c",
        name: "bme280",
        addr: "0x76",
        mode: "regmap",
        regs: { "0xD0": "0x60", "0xFA": "0x80" },
        ro: ["0xD0"],
      },
      widget: {
        kind: "i2c-monitor",
        label: "BME280",
        addrLabel: "0x76",
        slider: {
          label: "reg 0xFA 原始值",
          min: 0,
          max: 255,
          step: 1,
          initial: 128,
          coreParamKey: "bme280.reg:FA",
        },
      },
    },
  },
];

export type { PinName, PortName };
