import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  autoArrangeDevices,
  computeConflictIndices,
  parsePinList,
} from "../board/editorUtils";
import { BOARD_PRESETS } from "../board/presets";
import {
  validateBoardConfig,
  type BoardBusConfig,
  type BoardConfig,
  type BoardNetworkConfig,
  type DeviceConfig,
  type PinName,
  type PortName,
} from "../board/schema";
import DarkSelect from "./DarkSelect";
import { IconBoard, IconCheck, IconClose } from "./Icons";

const MCS51_PORTS: PortName[] = ["P0", "P1", "P2", "P3"];
const MCS51_PINS: PinName[] = MCS51_PORTS.flatMap((p) =>
  Array.from({ length: 8 }, (_, b) => `${p}.${b}` as PinName),
);
const STM32_PORTS_BASE: PortName[] = ["PA", "PB", "PC"];
const STM32_PORTS_F4: PortName[] = ["PA", "PB", "PC", "PD", "PE", "PF", "PG", "PH", "PI"];

function getArchPinChoices(model: string): {
  ports: PortName[];
  pins: PinName[];
  isArm: boolean;
  isEsp: boolean;
} {
  const m = model.trim().toLowerCase();
  if (m.startsWith("stm32f4")) {
    const pins = STM32_PORTS_F4.flatMap((p) =>
      Array.from({ length: 16 }, (_, b) => `${p}${b}` as PinName),
    );
    return { ports: STM32_PORTS_F4, pins, isArm: true, isEsp: false };
  }
  if (m.startsWith("stm32")) {
    const pins = STM32_PORTS_BASE.flatMap((p) =>
      Array.from({ length: 16 }, (_, b) => `${p}${b}` as PinName),
    );
    return { ports: STM32_PORTS_BASE, pins, isArm: true, isEsp: false };
  }
  if (m.startsWith("esp32")) {
    const count = m.includes("c3") ? 22 : m.includes("s3") ? 49 : 40;
    const pins = Array.from({ length: count }, (_, i) => `GPIO${i}` as PinName);
    return { ports: MCS51_PORTS, pins, isArm: false, isEsp: true };
  }
  return { ports: MCS51_PORTS, pins: MCS51_PINS, isArm: false, isEsp: false };
}

type PaletteCategory = "all" | "display" | "input" | "bus" | "actuator" | "debug";

const CATEGORY_LABELS: Array<{ id: PaletteCategory; label: string }> = [
  { id: "all", label: "全部" },
  { id: "display", label: "显示" },
  { id: "input", label: "输入" },
  { id: "bus", label: "总线" },
  { id: "actuator", label: "执行" },
  { id: "debug", label: "调试" },
];

const PALETTE_ITEMS: Array<{
  type: DeviceConfig["type"];
  label: string;
  category: Exclude<PaletteCategory, "all">;
  color: string;
  w: number;
  h: number;
}> = [
  { type: "led-array", label: "LED 阵列 (8位)", category: "display", color: "#22c55e", w: 230, h: 64 },
  { type: "seven-seg-4", label: "4位数码管", category: "display", color: "#f59e0b", w: 210, h: 78 },
  { type: "lcd1602", label: "LCD1602 液晶", category: "display", color: "#06b6d4", w: 240, h: 90 },
  { type: "led-matrix-8x8", label: "8×8 LED 点阵", category: "display", color: "#ef4444", w: 176, h: 200 },
  { type: "rgb-led", label: "RGB LED", category: "display", color: "#ec4899", w: 150, h: 96 },
  { type: "oled-ssd1306", label: "SSD1306 OLED (128×64)", category: "display", color: "#38bdf8", w: 276, h: 158 },
  { type: "ws2812-strip", label: "WS2812 RGB 灯带", category: "display", color: "#c084fc", w: 244, h: 58 },
  { type: "matrix-keypad", label: "4×4 矩阵键盘", category: "input", color: "#a855f7", w: 170, h: 150 },
  { type: "push-buttons", label: "独立按键组", category: "input", color: "#3b82f6", w: 190, h: 60 },
  { type: "dip-switch", label: "拨码开关", category: "input", color: "#6366f1", w: 190, h: 60 },
  { type: "rotary-encoder", label: "旋转编码器 EC11", category: "input", color: "#8b5cf6", w: 170, h: 110 },
  { type: "adc-pot", label: "ADC 电位器 (0-3.3V)", category: "input", color: "#fbbf24", w: 200, h: 58 },
  { type: "shift-595", label: "74HC595 移位寄存器", category: "bus", color: "#10b981", w: 300, h: 92 },
  { type: "ds18b20", label: "DS18B20 温度 (1-Wire)", category: "bus", color: "#eab308", w: 180, h: 96 },
  { type: "at24c02", label: "AT24C02 EEPROM (I2C)", category: "bus", color: "#14b8a6", w: 284, h: 120 },
  { type: "ds1302", label: "DS1302 实时时钟", category: "bus", color: "#84cc16", w: 210, h: 96 },
  { type: "buzzer", label: "蜂鸣器", category: "actuator", color: "#f43f5e", w: 96, h: 60 },
  { type: "stepper", label: "步进电机 ULN2003", category: "actuator", color: "#f97316", w: 200, h: 150 },
  { type: "dc-motor", label: "直流电机 (PWM)", category: "actuator", color: "#0ea5e9", w: 170, h: 120 },
  { type: "logic-analyzer", label: "板载逻辑分析仪", category: "debug", color: "#64748b", w: 260, h: 120 },
];

const QUICK_COLORS = ["#22c55e", "#38bdf8", "#ef4444", "#f59e0b", "#a855f7", "#ec4899", "#ffffff"];

interface GenericForm {
  pins: Array<{ key: string; label: string; kind: "pin" | "port"; optional?: boolean }>;
  flags?: Array<{ key: string; label: string; def: boolean }>;
  numbers?: Array<{ key: string; label: string; def: number; min: number; max: number; step: number }>;
  texts?: Array<{ key: string; label: string; placeholder?: string }>;
  colors?: Array<{ key: string; label: string; def: string }>;
}

const GENERIC_FORMS: Partial<Record<DeviceConfig["type"], GenericForm>> = {
  "led-matrix-8x8": {
    pins: [
      { key: "rows", label: "行端口 (ROW0–7)", kind: "port" },
      { key: "cols", label: "列端口 (COL0–7)", kind: "port" },
    ],
    flags: [
      { key: "rowActiveHigh", label: "行高电平有效（接阳极）", def: true },
      { key: "colActiveLow", label: "列低电平有效（接阴极）", def: true },
    ],
    colors: [{ key: "color", label: "点阵发光颜色", def: "#ef4444" }],
  },
  "shift-595": {
    pins: [
      { key: "ser", label: "SER 串行数据 (DS)", kind: "pin" },
      { key: "sck", label: "SRCLK 移位时钟 (SHCP)", kind: "pin" },
      { key: "rck", label: "RCLK 锁存时钟 (STCP)", kind: "pin" },
    ],
    flags: [{ key: "activeLow", label: "输出低电平点亮 LED", def: false }],
    colors: [{ key: "color", label: "输出 LED 颜色", def: "#22c55e" }],
  },
  stepper: {
    pins: [
      { key: "a", label: "IN1 → 线圈 A", kind: "pin" },
      { key: "b", label: "IN2 → 线圈 B", kind: "pin" },
      { key: "c", label: "IN3 → 线圈 C", kind: "pin" },
      { key: "d", label: "IN4 → 线圈 D", kind: "pin" },
    ],
    flags: [{ key: "activeHigh", label: "高电平使能线圈 (ULN2003)", def: true }],
    numbers: [{ key: "stepsPerRev", label: "每圈整步数", def: 2048, min: 4, max: 10000, step: 1 }],
  },
  "rgb-led": {
    pins: [
      { key: "r", label: "R 引脚", kind: "pin" },
      { key: "g", label: "G 引脚", kind: "pin" },
      { key: "b", label: "B 引脚", kind: "pin" },
    ],
    flags: [{ key: "commonAnode", label: "共阳极（低电平点亮）", def: true }],
  },
  "dc-motor": {
    pins: [
      { key: "pwm", label: "PWM 使能引脚", kind: "pin" },
      { key: "dir", label: "方向引脚（可选）", kind: "pin", optional: true },
    ],
    flags: [{ key: "activeHigh", label: "PWM 高电平有效", def: true }],
    numbers: [{ key: "maxRpm", label: "满占空比转速 (rpm)", def: 3000, min: 10, max: 30000, step: 10 }],
  },
  "rotary-encoder": {
    pins: [
      { key: "a", label: "A 相 (CLK)", kind: "pin" },
      { key: "b", label: "B 相 (DT)", kind: "pin" },
      { key: "sw", label: "按压开关 SW", kind: "pin" },
    ],
  },
  ds18b20: {
    pins: [{ key: "dq", label: "DQ 单总线数据", kind: "pin" }],
    numbers: [{ key: "tempC", label: "初始温度 (°C)", def: 25, min: -55, max: 125, step: 0.5 }],
  },
  at24c02: {
    pins: [
      { key: "scl", label: "SCL 时钟", kind: "pin" },
      { key: "sda", label: "SDA 数据", kind: "pin" },
    ],
    numbers: [{ key: "addr", label: "地址引脚 A2..A0", def: 0, min: 0, max: 7, step: 1 }],
  },
  ds1302: {
    pins: [
      { key: "rst", label: "RST / CE", kind: "pin" },
      { key: "sclk", label: "SCLK 时钟", kind: "pin" },
      { key: "io", label: "I/O 数据", kind: "pin" },
    ],
    flags: [{ key: "syncHostTime", label: "加载时同步电脑时间", def: true }],
  },
  "oled-ssd1306": {
    pins: [
      { key: "scl", label: "I2C SCL", kind: "pin" },
      { key: "sda", label: "I2C SDA", kind: "pin" },
    ],
    numbers: [{ key: "i2cAddr", label: "7-bit I2C 地址 (0x3C=60)", def: 60, min: 0, max: 127, step: 1 }],
    colors: [{ key: "color", label: "OLED 像素颜色", def: "#38bdf8" }],
  },
  "ws2812-strip": {
    pins: [{ key: "din", label: "DIN 数据/PWM 引脚", kind: "pin" }],
    numbers: [
      { key: "count", label: "灯珠数量", def: 8, min: 1, max: 16, step: 1 },
      { key: "channel", label: "RMT/PWM 通道", def: 0, min: 0, max: 7, step: 1 },
    ],
  },
  "adc-pot": {
    pins: [{ key: "pin", label: "模拟输入引脚", kind: "pin" }],
    texts: [{ key: "label", label: "电位器标签", placeholder: "如 POT1 / VR1" }],
    numbers: [{ key: "initialMv", label: "初始电压 (mV)", def: 1650, min: 0, max: 3300, step: 50 }],
  },
};

function getDeviceMeta(type: DeviceConfig["type"]) {
  return PALETTE_ITEMS.find((p) => p.type === type) ?? PALETTE_ITEMS[0];
}

function getDeviceSize(dev: DeviceConfig): { w: number; h: number } {
  const meta = getDeviceMeta(dev.type);
  if (dev.type === "logic-analyzer") {
    return { w: dev.props?.width ?? meta.w, h: dev.props?.height ?? meta.h };
  }
  return { w: meta.w, h: meta.h };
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
    case "led-matrix-8x8":
      return `行 ${dev.pins.rows} / 列 ${dev.pins.cols}`;
    default:
      return Object.entries(dev.pins)
        .map(([k, v]) => `${k.toUpperCase()}:${v}`)
        .join(" ");
  }
}

function createDefaultDevice(
  type: DeviceConfig["type"],
  existing: DeviceConfig[],
  mcuModel = "stc89c52rc",
): DeviceConfig {
  const prefix = type.split("-")[0];
  let idx = existing.length + 1;
  while (existing.some((d) => d.id === `${prefix}${idx}`)) idx++;
  const id = `${prefix}${idx}`;
  const x = 16 + ((existing.length * 24) % 240);
  const y = 16 + ((existing.length * 20) % 180);
  const m = mcuModel.trim().toLowerCase();
  const isArm = m.startsWith("stm32");
  const isEsp = m.startsWith("esp32");
  const armPort: PortName = m.startsWith("stm32f4") ? "PF" : "PA";
  const pin = (p51: PinName, pArm: PinName, pEsp: PinName): PinName =>
    isArm ? pArm : isEsp ? pEsp : p51;
  const port = (p51: PortName): PortName => (isArm ? armPort : p51);

  switch (type) {
    case "led-array":
      return { id, type, x, y, pins: { port: port("P1") } };
    case "seven-seg-4":
      return { id, type, x, y, pins: { segments: port("P0"), digits: "P2.0..3" } };
    case "lcd1602":
      return {
        id,
        type,
        x,
        y,
        pins: {
          data: port("P0"),
          rs: pin("P2.6", "PA0", "GPIO4"),
          rw: pin("P2.5", "PA1", "GPIO5"),
          e: pin("P2.7", "PA2", "GPIO6"),
        },
        props: { bitMode: 8, cgram: true },
      };
    case "matrix-keypad":
      return { id, type, x, y, pins: { port: port("P3") } };
    case "push-buttons":
      return {
        id,
        type,
        x,
        y,
        pins: {
          buttons: isArm
            ? m.startsWith("stm32f4")
              ? ["PE2", "PE3"]
              : ["PB0", "PB1"]
            : isEsp
              ? ["GPIO0", "GPIO2"]
              : ["P3.2", "P3.3"],
        },
        props: { labels: ["K1", "K2"], activeLow: true },
      };
    case "dip-switch":
      return {
        id,
        type,
        x,
        y,
        pins: {
          switches: isArm
            ? ["PA0", "PA1", "PA2", "PA3"]
            : isEsp
              ? ["GPIO4", "GPIO5", "GPIO6", "GPIO7"]
              : ["P2.0", "P2.1", "P2.2", "P2.3"],
        },
      };
    case "buzzer":
      return {
        id,
        type,
        x,
        y,
        pins: { pin: pin("P1.5", "PA8", "GPIO18") },
        props: { type: "passive", muted: true, maxFreq: 5000 },
      };
    case "logic-analyzer":
      return { id, type, x, y, pins: { port: port("P1") }, props: { width: 420, height: 160 } };
    case "led-matrix-8x8":
      return { id, type, x, y, pins: { rows: port("P2"), cols: isArm ? "PB" : "P0" } };
    case "shift-595":
      return {
        id,
        type,
        x,
        y,
        pins: {
          ser: pin("P3.4", "PA0", "GPIO4"),
          sck: pin("P3.6", "PA1", "GPIO5"),
          rck: pin("P3.5", "PA2", "GPIO6"),
        },
      };
    case "stepper":
      return {
        id,
        type,
        x,
        y,
        pins: {
          a: pin("P1.0", "PA0", "GPIO4"),
          b: pin("P1.1", "PA1", "GPIO5"),
          c: pin("P1.2", "PA2", "GPIO6"),
          d: pin("P1.3", "PA3", "GPIO7"),
        },
      };
    case "rgb-led":
      return {
        id,
        type,
        x,
        y,
        pins: {
          r: pin("P1.0", "PA0", "GPIO2"),
          g: pin("P1.1", "PA1", "GPIO4"),
          b: pin("P1.2", "PA2", "GPIO5"),
        },
        props: { commonAnode: !isArm && !isEsp },
      };
    case "dc-motor":
      return {
        id,
        type,
        x,
        y,
        pins: { pwm: pin("P1.4", "PA6", "GPIO10"), dir: pin("P1.5", "PA7", "GPIO11") },
      };
    case "rotary-encoder":
      return {
        id,
        type,
        x,
        y,
        pins: {
          a: pin("P3.2", "PA0", "GPIO4"),
          b: pin("P3.4", "PA1", "GPIO5"),
          sw: pin("P3.3", "PA2", "GPIO6"),
        },
      };
    case "ds18b20":
      return { id, type, x, y, pins: { dq: pin("P3.7", "PA4", "GPIO4") } };
    case "at24c02":
      return {
        id,
        type,
        x,
        y,
        pins: { scl: pin("P2.1", "PB6", "GPIO6"), sda: pin("P2.0", "PB7", "GPIO5") },
        props: { addr: 0 },
      };
    case "ds1302":
      return {
        id,
        type,
        x,
        y,
        pins: {
          rst: pin("P3.5", "PB0", "GPIO4"),
          sclk: pin("P3.6", "PB1", "GPIO5"),
          io: pin("P3.4", "PB2", "GPIO6"),
        },
      };
    case "oled-ssd1306":
      return {
        id,
        type,
        x,
        y,
        pins: { scl: pin("P2.1", "PB6", "GPIO6"), sda: pin("P2.0", "PB7", "GPIO5") },
        props: { i2cAddr: 0x3c },
      };
    case "ws2812-strip":
      return { id, type, x, y, pins: { din: pin("P1.0", "PA5", "GPIO8") }, props: { count: 8, channel: 0 } };
    case "adc-pot":
      return { id, type, x, y, pins: { pin: pin("P1.0", "PA0", "GPIO0") }, props: { initialMv: 1650 } };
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

const MAX_HISTORY = 40;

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
  const [undoStack, setUndoStack] = useState<BoardConfig[]>([]);
  const [redoStack, setRedoStack] = useState<BoardConfig[]>([]);
  const [selectedIdx, setSelectedIdx] = useState<number>(0);
  const [viewMode, setViewMode] = useState<"visual" | "json">("visual");
  const [leftTab, setLeftTab] = useState<"palette" | "layers">("palette");
  const [rightTab, setRightTab] = useState<"device" | "system">("device");
  const [paletteQuery, setPaletteQuery] = useState("");
  const [paletteCategory, setPaletteCategory] = useState<PaletteCategory>("all");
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
    setDraft(cloned);
    setUndoStack([]);
    setRedoStack([]);
    setSelectedIdx(0);
    setViewMode("visual");
    setJsonText(JSON.stringify(cloned, null, 2));
    setJsonError(null);
    setConfirmClear(false);
    setZoomOverride(null);
  }, [open, initialConfig]);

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
          return {
            ok: false as const,
            warnings: [] as string[],
            error: "存在空的设备 ID",
          };
        }
        if (idSet.has(dev.id)) {
          warnings.push(`存在重复的设备 ID: ${dev.id}`);
        }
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

  // 所有 Hooks 必须放在条件 return 之前
  const { ports: availablePorts, pins: availablePins } = useMemo(
    () => getArchPinChoices(draft.mcu.model),
    [draft.mcu.model],
  );

  const filteredPalette = useMemo(() => {
    const q = paletteQuery.trim().toLowerCase();
    return PALETTE_ITEMS.filter((item) => {
      if (paletteCategory !== "all" && item.category !== paletteCategory) return false;
      if (!q) return true;
      return item.label.toLowerCase().includes(q) || item.type.toLowerCase().includes(q);
    });
  }, [paletteQuery, paletteCategory]);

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
        onClose();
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

  // 计算中心预览画布缩放比例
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
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal-card"
        style={{ width: "min(1120px, 96vw)", maxHeight: "92vh", display: "flex", flexDirection: "column" }}
        role="dialog"
        aria-modal="true"
        aria-label="可视化板卡编辑器"
      >
        {/* Header */}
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
              <DarkSelect
                width="100%"
                value=""
                onChange={(v) => {
                  if (v) loadPreset(v);
                }}
                options={presetOptions}
              />
            </div>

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
            <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} title="关闭 (Esc)">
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

          {/* 板卡基础属性栏 */}
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 11 }}>
            <span style={{ color: "var(--text-muted)" }}>名称</span>
            <input
              value={draft.name}
              onInput={(e) => setDraft((p) => ({ ...p, name: e.currentTarget.value }))}
              placeholder="板卡名称"
              style={inputStyle(148)}
            />
            <span style={{ color: "var(--text-muted)" }}>ID</span>
            <input
              value={draft.id}
              onInput={(e) => setDraft((p) => ({ ...p, id: e.currentTarget.value }))}
              placeholder="board-id"
              style={inputStyle(112)}
            />
            <span style={{ color: "var(--text-muted)" }}>MCU</span>
            <input
              value={draft.mcu.model}
              onInput={(e) =>
                setDraft((p) => ({ ...p, mcu: { ...p.mcu, model: e.currentTarget.value } }))
              }
              placeholder="stc89c52rc"
              style={inputStyle(112)}
              title="芯片型号 (决定可用引脚，如 stc89c52rc / stm32f103c8t6 / stm32f407zet6 / esp32-c3)"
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
                onChange={(m) =>
                  setDraft((p) => ({
                    ...p,
                    mcu: { ...p.mcu, clockMode: m as "12T" | "6T" | "1T" },
                  }))
                }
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
              onInput={(e) => {
                const width = Math.max(240, Number(e.currentTarget.value) || 560);
                setDraft((p) => ({ ...p, canvas: { ...p.canvas, width } }));
              }}
              style={inputStyle(62)}
              title="画布宽度 (px)"
            />
            <span style={{ color: "var(--text-muted)" }}>×</span>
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
              style={inputStyle(62)}
              title="画布高度 (px)"
            />
          </div>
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
            {jsonError && (
              <div style={{ fontSize: 12, color: "#fca5a5" }}>JSON 校验失败：{jsonError}</div>
            )}
          </div>
        ) : (
          <div style={{ flex: 1, minHeight: 0, display: "flex", overflow: "hidden" }}>
            {/* 左侧：添加外设 / 已添加列表 */}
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
                      onClick={() => setLeftTab(tab)}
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
                      {tab === "palette" ? "添加外设" : `已添加 (${draft.devices.length})`}
                    </button>
                  );
                })}
              </div>

              {leftTab === "palette" ? (
                <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", padding: 8, gap: 6 }}>
                  <input
                    value={paletteQuery}
                    onInput={(e) => setPaletteQuery(e.currentTarget.value)}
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
                          onClick={() => setPaletteCategory(cat.id)}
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
                          <span
                            style={{
                              width: 8,
                              height: 8,
                              borderRadius: "50%",
                              background: item.color,
                              flexShrink: 0,
                            }}
                          />
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            + {item.label}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              ) : (
                <div style={{ flex: 1, overflowY: "auto", padding: 8, display: "flex", flexDirection: "column", gap: 4 }}>
                  {draft.devices.length === 0 ? (
                    <div style={{ fontSize: 11, color: "var(--text-muted)", padding: 6 }}>
                      画布暂无外设，可切换到“添加外设”添加
                    </div>
                  ) : (
                    draft.devices.map((dev, idx) => {
                      const meta = getDeviceMeta(dev.type);
                      const isSel = idx === selectedIdx;
                      const isConflict = conflictIndices.has(idx);
                      return (
                        <div
                          key={`${dev.id}-${idx}`}
                          onClick={() => setSelectedIdx(idx)}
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
                                <span style={{ color: "#fbbf24", fontSize: 10 }} title="引脚/端口或 ID 冲突">
                                  ⚠
                                </span>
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
                                moveLayer(idx, -1);
                              }}
                              style={miniBtnStyle}
                              title="上移"
                            >
                              ▲
                            </button>
                            <button
                              type="button"
                              disabled={idx === draft.devices.length - 1}
                              onClick={(e) => {
                                e.stopPropagation();
                                moveLayer(idx, 1);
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

            {/* 中央：画布工具条 + 拖拽摆放画布 */}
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
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={undoStack.length === 0}
                  onClick={handleUndo}
                  title="撤销 (Ctrl+Z)"
                >
                  撤销
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={redoStack.length === 0}
                  onClick={handleRedo}
                  title="重做 (Ctrl+Y)"
                >
                  重做
                </button>
                <span style={{ color: "var(--border-strong)" }}>|</span>
                <label style={{ display: "flex", alignItems: "center", gap: 4, cursor: "pointer", color: "var(--text-secondary)" }}>
                  <input
                    type="checkbox"
                    checked={snapGrid}
                    onChange={(e) => setSnapGrid(e.currentTarget.checked)}
                  />
                  <span>8px 网格吸附</span>
                </label>
                <span style={{ color: "var(--border-strong)" }}>|</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setZoomOverride(Math.max(0.4, +(scale - 0.1).toFixed(2)))}
                  title="缩小"
                >
                  −
                </button>
                <span style={{ minWidth: 38, textAlign: "center", fontFamily: "var(--font-mono)", color: "var(--text-secondary)" }}>
                  {Math.round(scale * 100)}%
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setZoomOverride(Math.min(1.6, +(scale + 0.1).toFixed(2)))}
                  title="放大"
                >
                  +
                </button>
                {zoomOverride !== null && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setZoomOverride(null)}>
                    自适应
                  </button>
                )}
                <span style={{ flex: 1 }} />
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={draft.devices.length === 0}
                  onClick={() => commitDraft((cfg) => autoArrangeDevices(cfg, getDeviceSize))}
                >
                  自动排列
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${confirmClear ? "btn-danger" : "btn-ghost"}`}
                  disabled={draft.devices.length === 0}
                  onClick={() => {
                    if (!confirmClear) {
                      setConfirmClear(true);
                      return;
                    }
                    commitDraft((p) => ({ ...p, devices: [] }));
                    setSelectedIdx(0);
                    setConfirmClear(false);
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
                    background:
                      "radial-gradient(circle, rgba(148,163,184,0.18) 1px, transparent 1px), #0f172a",
                    backgroundSize: `${Math.max(8, Math.round(16 * scale))}px ${Math.max(8, Math.round(16 * scale))}px`,
                    border: "1px solid var(--border-strong)",
                    borderRadius: 8,
                    overflow: "hidden",
                    userSelect: "none",
                  }}
                >
                  {draft.devices.map((dev, idx) => {
                    const meta = getDeviceMeta(dev.type);
                    const { w, h } = getDeviceSize(dev);
                    const isSel = idx === selectedIdx;
                    const isConflict = conflictIndices.has(idx);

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
                            snapshot: draft,
                            moved: false,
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

            {/* 右侧：属性检查器 / 总线与网络 */}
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
                        fontSize: 11,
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
                <BoardSystemEditor
                  draft={draft}
                  pinsList={availablePins}
                  onChange={(updater) => commitDraft(updater)}
                />
              ) : (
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
                共享/提示: {validation.warnings.join("；")}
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

function BoardSystemEditor({
  draft,
  pinsList,
  onChange,
}: {
  draft: BoardConfig;
  pinsList: readonly PinName[];
  onChange: (updater: (prev: BoardConfig) => BoardConfig) => void;
}) {
  const buses = draft.buses ?? [];
  const net = draft.network ?? {};
  const forwards = net.portForwards ?? [];
  const pinOpts = [{ value: "", label: "（未指定）" }, ...pinsList.map((p) => ({ value: p, label: p }))];

  const updateBuses = (nextBuses: BoardBusConfig[]) => {
    onChange((prev) => ({
      ...prev,
      version: nextBuses.length > 0 || prev.network ? "2.0" : prev.version,
      buses: nextBuses.length > 0 ? nextBuses : undefined,
    }));
  };

  const updateNet = (patch: Partial<BoardNetworkConfig>) => {
    onChange((prev) => {
      const merged: BoardNetworkConfig = { ...(prev.network ?? {}), ...patch };
      const empty =
        !merged.defaultSsid &&
        !merged.defaultPassword &&
        merged.allowInternet === undefined &&
        (!merged.portForwards || merged.portForwards.length === 0);
      return {
        ...prev,
        version: empty && !(prev.buses && prev.buses.length > 0) ? prev.version : "2.0",
        network: empty ? undefined : merged,
      };
    });
  };

  const busPinFields = (kind: BoardBusConfig["kind"]): Array<keyof BoardBusConfig> => {
    if (kind === "i2c") return ["scl", "sda"];
    if (kind === "spi") return ["sck", "mosi", "miso", "cs"];
    return ["tx", "rx"];
  };

  return (
    <div style={{ flex: 1, minHeight: 0, padding: 12, overflowY: "auto", display: "flex", flexDirection: "column", gap: 12 }}>
      {/* 总线配置 */}
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: "var(--cyan)" }}>总线定义 (I2C/SPI/UART)</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => updateBuses([...buses, { id: `i2c${buses.length}`, kind: "i2c" }])}
          >
            + 添加
          </button>
        </div>
        {buses.length === 0 ? (
          <div style={{ fontSize: 11, color: "var(--text-muted)" }}>未配置板级总线（可选，配置后自动升级为 v2.0）</div>
        ) : (
          buses.map((bus, i) => (
            <div
              key={i}
              style={{
                padding: 8,
                borderRadius: 6,
                border: "1px solid var(--border-subtle)",
                background: "var(--bg-inset)",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <input
                  value={bus.id}
                  onInput={(e) => {
                    const next = [...buses];
                    next[i] = { ...bus, id: e.currentTarget.value };
                    updateBuses(next);
                  }}
                  style={inputStyle("100%")}
                />
                <div style={{ width: 82, flexShrink: 0 }}>
                  <DarkSelect
                    width="100%"
                    value={bus.kind}
                    onChange={(kind) => {
                      const next = [...buses];
                      next[i] = { id: bus.id, kind: kind as BoardBusConfig["kind"] };
                      updateBuses(next);
                    }}
                    options={[
                      { value: "i2c", label: "I2C" },
                      { value: "spi", label: "SPI" },
                      { value: "uart", label: "UART" },
                    ]}
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={() => updateBuses(buses.filter((_, idx) => idx !== i))}
                >
                  删
                </button>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                {busPinFields(bus.kind).map((field) => (
                  <FieldRow key={field} label={field.toUpperCase()}>
                    <DarkSelect
                      width="100%"
                      value={(bus[field] as string | undefined) ?? ""}
                      onChange={(v) => {
                        const next = [...buses];
                        next[i] = { ...bus, [field]: v ? (v as PinName) : undefined };
                        updateBuses(next);
                      }}
                      options={pinOpts}
                    />
                  </FieldRow>
                ))}
              </div>
            </div>
          ))
        )}
      </div>

      {/* 网络配置 */}
      <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: "var(--cyan)" }}>默认网络 / Wi-Fi (QEMU)</span>
        <FieldRow label="默认 SSID">
          <input
            value={net.defaultSsid ?? ""}
            placeholder="如 PulseAP"
            onInput={(e) => updateNet({ defaultSsid: e.currentTarget.value || undefined })}
            style={inputStyle("100%")}
          />
        </FieldRow>
        <FieldRow label="默认密码 (仅写入板卡配置)">
          <input
            value={net.defaultPassword ?? ""}
            placeholder="留空为开放网络"
            onInput={(e) => updateNet({ defaultPassword: e.currentTarget.value || undefined })}
            style={inputStyle("100%")}
          />
        </FieldRow>
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
          <input
            type="checkbox"
            checked={net.allowInternet ?? false}
            onChange={(e) => updateNet({ allowInternet: e.currentTarget.checked })}
          />
          <span>默认允许外网访问</span>
        </label>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 4 }}>
          <span style={{ fontSize: 11, color: "var(--text-secondary)" }}>端口转发规则</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() =>
              updateNet({
                portForwards: [...forwards, { protocol: "tcp", hostPort: 8080, guestPort: 80 }],
              })
            }
          >
            + 添加
          </button>
        </div>
        {forwards.map((pf, i) => (
          <div key={i} style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <div style={{ width: 64 }}>
              <DarkSelect
                width="100%"
                value={pf.protocol}
                onChange={(protocol) => {
                  const next = [...forwards];
                  next[i] = { ...pf, protocol: protocol as "tcp" | "udp" };
                  updateNet({ portForwards: next });
                }}
                options={[
                  { value: "tcp", label: "TCP" },
                  { value: "udp", label: "UDP" },
                ]}
              />
            </div>
            <input
              type="number"
              min={1}
              max={65535}
              value={pf.hostPort}
              onInput={(e) => {
                const next = [...forwards];
                next[i] = { ...pf, hostPort: Math.max(1, Math.min(65535, Number(e.currentTarget.value) || 8080)) };
                updateNet({ portForwards: next });
              }}
              style={inputStyle(62)}
              title="宿主机端口"
            />
            <span style={{ fontSize: 10, color: "var(--text-muted)" }}>→</span>
            <input
              type="number"
              min={1}
              max={65535}
              value={pf.guestPort}
              onInput={(e) => {
                const next = [...forwards];
                next[i] = { ...pf, guestPort: Math.max(1, Math.min(65535, Number(e.currentTarget.value) || 80)) };
                updateNet({ portForwards: next });
              }}
              style={inputStyle(62)}
              title="板卡端口"
            />
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={() => updateNet({ portForwards: forwards.filter((_, idx) => idx !== i) })}
            >
              删
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

function ColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <FieldRow label={label}>
      <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
        <input
          type="color"
          value={value}
          onInput={(e) => onChange(e.currentTarget.value)}
          style={{ width: 28, height: 24, padding: 0, border: "none", background: "transparent", cursor: "pointer" }}
        />
        {QUICK_COLORS.map((hex) => (
          <button
            key={hex}
            type="button"
            onClick={() => onChange(hex)}
            title={hex}
            style={{
              width: 16,
              height: 16,
              borderRadius: "50%",
              border: value.toLowerCase() === hex.toLowerCase() ? "2px solid #fff" : "1px solid var(--border-strong)",
              background: hex,
              cursor: "pointer",
              padding: 0,
            }}
          />
        ))}
      </div>
    </FieldRow>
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

const miniBtnStyle = {
  width: 18,
  height: 14,
  padding: 0,
  border: "1px solid var(--border-subtle)",
  borderRadius: 3,
  background: "var(--bg-inset)",
  color: "var(--text-secondary)",
  fontSize: 8,
  lineHeight: 1,
  cursor: "pointer",
} as const;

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
