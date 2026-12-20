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

const MCS51_PORTS: PortName[] = ["P0", "P1", "P2", "P3"];
const MCS51_PINS: PinName[] = MCS51_PORTS.flatMap((p) =>
  Array.from({ length: 8 }, (_, b) => `${p}.${b}` as PinName),
);
const STM32_PORTS_BASE: PortName[] = ["PA", "PB", "PC"];
const STM32_PORTS_F4: PortName[] = ["PA", "PB", "PC", "PD", "PE", "PF", "PG", "PH", "PI"];

function getArchPinChoices(model: string): { ports: PortName[]; pins: PinName[]; isArm: boolean; isEsp: boolean } {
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
  { type: "led-matrix-8x8", label: "8×8 LED 点阵", color: "#ef4444", w: 176, h: 200 },
  { type: "shift-595", label: "74HC595 移位寄存器", color: "#10b981", w: 300, h: 92 },
  { type: "stepper", label: "步进电机 ULN2003", color: "#f97316", w: 200, h: 150 },
  { type: "rgb-led", label: "RGB LED", color: "#ec4899", w: 150, h: 96 },
  { type: "dc-motor", label: "直流电机 (PWM)", color: "#0ea5e9", w: 170, h: 120 },
  { type: "rotary-encoder", label: "旋转编码器 EC11", color: "#8b5cf6", w: 170, h: 110 },
  { type: "ds18b20", label: "DS18B20 温度 (1-Wire)", color: "#eab308", w: 180, h: 96 },
  { type: "at24c02", label: "AT24C02 EEPROM (I2C)", color: "#14b8a6", w: 284, h: 120 },
  { type: "ds1302", label: "DS1302 实时时钟", color: "#84cc16", w: 210, h: 96 },
  { type: "oled-ssd1306", label: "SSD1306 OLED (128×64)", color: "#38bdf8", w: 276, h: 158 },
  { type: "ws2812-strip", label: "WS2812 RGB 灯带", color: "#c084fc", w: 244, h: 58 },
  { type: "adc-pot", label: "ADC 电位器 (0-3.3V)", color: "#fbbf24", w: 200, h: 58 },
];

/** 新版外设的通用属性表单描述：引脚 / 端口选择 + 布尔开关 + 数值 */
interface GenericForm {
  pins: Array<{ key: string; label: string; kind: "pin" | "port"; optional?: boolean }>;
  flags?: Array<{ key: string; label: string; def: boolean }>;
  numbers?: Array<{ key: string; label: string; def: number; min: number; max: number; step: number }>;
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
  },
  "shift-595": {
    pins: [
      { key: "ser", label: "SER 串行数据 (DS)", kind: "pin" },
      { key: "sck", label: "SRCLK 移位时钟 (SHCP)", kind: "pin" },
      { key: "rck", label: "RCLK 锁存时钟 (STCP)", kind: "pin" },
    ],
    flags: [{ key: "activeLow", label: "输出低电平点亮 LED", def: false }],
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
  },
  "ws2812-strip": {
    pins: [{ key: "din", label: "DIN 数据/PWM 引脚", kind: "pin" }],
    numbers: [{ key: "count", label: "灯珠数量", def: 8, min: 1, max: 16, step: 1 }],
  },
  "adc-pot": {
    pins: [{ key: "pin", label: "模拟输入引脚", kind: "pin" }],
    numbers: [{ key: "initialMv", label: "初始电压 (mV)", def: 1650, min: 0, max: 3300, step: 50 }],
  },
};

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
        props: { type: "passive", muted: true },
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
  const { ports: availablePorts, pins: availablePins } = useMemo(
    () => getArchPinChoices(draft.mcu.model),
    [draft.mcu.model],
  );

  const updateDevice = (idx: number, updater: (d: DeviceConfig) => DeviceConfig) => {
    setDraft((prev) => ({
      ...prev,
      devices: prev.devices.map((d, i) => (i === idx ? updater(d) : d)),
    }));
  };

  const addDevice = (type: DeviceConfig["type"]) => {
    setDraft((prev) => {
      const nextDev = createDefaultDevice(type, prev.devices, prev.mcu.model);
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
                        options={availablePorts.map((p) => ({ value: p, label: p }))}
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
                          options={MCS51_PORTS.flatMap((p) => [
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

                  {GENERIC_FORMS[selectedDev.type] && (
                    <GenericDeviceFields
                      dev={selectedDev}
                      form={GENERIC_FORMS[selectedDev.type]!}
                      ports={availablePorts}
                      pinsList={availablePins}
                      onChange={(next) => updateDevice(selectedIdx, () => next)}
                    />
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
