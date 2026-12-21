import type { GenericForm } from "../components/boardBuilder/shared";
import { getPeripheralPlugin, isPluginDeviceType, listPeripheralPlugins } from "./pluginSystem";
import type { DeviceConfig, PinName, PortName } from "./schema";

export type PaletteCategory = "all" | "display" | "input" | "bus" | "actuator";
export type DeviceCategory = Exclude<PaletteCategory, "all">;

export const CATEGORY_LABELS: ReadonlyArray<{ id: PaletteCategory; label: string }> = [
  { id: "all", label: "全部" },
  { id: "display", label: "显示" },
  { id: "input", label: "输入" },
  { id: "bus", label: "总线" },
  { id: "actuator", label: "执行" },
];

export interface DeviceDescriptor<T extends DeviceConfig = DeviceConfig> {
  type: T["type"];
  label: string;
  builderLabel: string;
  shortTag: string;
  category: DeviceCategory | "legacy";
  color: string;
  defaultSize: { w: number; h: number };
  measureSize?: (dev: T) => { w: number; h: number };
  summarizePins: (dev: T) => string;
  createDefault: (id: string, x: number, y: number, mcuModel: string) => T;
}

function makePinHelper(mcuModel: string) {
  const m = mcuModel.trim().toLowerCase();
  const isArm = m.startsWith("stm32");
  const isEsp = m.startsWith("esp32");
  const armPort: PortName = m.startsWith("stm32f4") ? "PF" : "PA";
  return {
    m,
    isArm,
    isEsp,
    pin: (p51: PinName, pArm: PinName, pEsp: PinName): PinName =>
      isArm ? pArm : isEsp ? pEsp : p51,
    port: (p51: PortName): PortName => (isArm ? armPort : p51),
  };
}

function defaultSummarizePins(dev: DeviceConfig): string {
  return Object.entries(dev.pins)
    .map(([k, v]) => `${k.toUpperCase()}:${v}`)
    .join(" ");
}

/** 活跃板载虚拟外设类型（不含已退役的板载 logic-analyzer，其功能由底部 LogicAnalyzerDrawer 承担） */
export type ActiveDeviceType = Exclude<
  DeviceConfig["type"],
  "logic-analyzer" | `plugin:${string}`
>;

/** 23 类虚拟外设的单一事实来源注册表（驱动 Builder、PinMap、2D/3D 兜底渲染） */
export const DEVICE_REGISTRY: { [K in ActiveDeviceType]: DeviceDescriptor<Extract<DeviceConfig, { type: K }>> } = {
  "led-array": {
    type: "led-array",
    label: "LED 阵列",
    builderLabel: "LED 阵列 (8位)",
    shortTag: "LED",
    category: "display",
    color: "#22c55e",
    defaultSize: { w: 230, h: 64 },
    summarizePins: (dev) => dev.pins.port,
    createDefault: (id, x, y, mcu) => ({ id, type: "led-array", x, y, pins: { port: makePinHelper(mcu).port("P1") } }),
  },
  "seven-seg-4": {
    type: "seven-seg-4",
    label: "4位数码管",
    builderLabel: "4位数码管",
    shortTag: "SEG",
    category: "display",
    color: "#f59e0b",
    defaultSize: { w: 210, h: 78 },
    summarizePins: (dev) => `${dev.pins.segments} / ${dev.pins.digits}`,
    createDefault: (id, x, y, mcu) => {
      const h = makePinHelper(mcu);
      return {
        id,
        type: "seven-seg-4",
        x,
        y,
        pins: { segments: h.port("P0"), digits: h.isArm ? `${h.port("P2")}0..3` : "P2.0..3" },
      };
    },
  },
  lcd1602: {
    type: "lcd1602",
    label: "LCD1602",
    builderLabel: "LCD1602 液晶",
    shortTag: "LCD",
    category: "display",
    color: "#06b6d4",
    defaultSize: { w: 240, h: 90 },
    summarizePins: (dev) => `${dev.pins.data} · RS:${dev.pins.rs}`,
    createDefault: (id, x, y, mcu) => {
      const h = makePinHelper(mcu);
      return {
        id,
        type: "lcd1602",
        x,
        y,
        pins: {
          data: h.port("P0"),
          rs: h.pin("P2.6", "PA0", "GPIO4"),
          rw: h.pin("P2.5", "PA1", "GPIO5"),
          e: h.pin("P2.7", "PA2", "GPIO6"),
        },
        props: { bitMode: 8, cgram: true },
      };
    },
  },
  "led-matrix-8x8": {
    type: "led-matrix-8x8",
    label: "8×8 点阵",
    builderLabel: "8×8 LED 点阵",
    shortTag: "MTX",
    category: "display",
    color: "#ef4444",
    defaultSize: { w: 176, h: 200 },
    summarizePins: (dev) => `行 ${dev.pins.rows} / 列 ${dev.pins.cols}`,
    createDefault: (id, x, y, mcu) => {
      const h = makePinHelper(mcu);
      return { id, type: "led-matrix-8x8", x, y, pins: { rows: h.port("P2"), cols: h.isArm ? "PB" : "P0" } };
    },
  },
  "rgb-led": {
    type: "rgb-led",
    label: "RGB LED",
    builderLabel: "RGB LED",
    shortTag: "RGB",
    category: "display",
    color: "#ec4899",
    defaultSize: { w: 150, h: 96 },
    summarizePins: defaultSummarizePins,
    createDefault: (id, x, y, mcu) => {
      const h = makePinHelper(mcu);
      return {
        id,
        type: "rgb-led",
        x,
        y,
        pins: {
          r: h.pin("P1.0", "PA0", "GPIO2"),
          g: h.pin("P1.1", "PA1", "GPIO4"),
          b: h.pin("P1.2", "PA2", "GPIO5"),
        },
        props: { commonAnode: !h.isArm && !h.isEsp },
      };
    },
  },
  "oled-ssd1306": {
    type: "oled-ssd1306",
    label: "SSD1306 OLED",
    builderLabel: "SSD1306 OLED (128×64)",
    shortTag: "OLED",
    category: "display",
    color: "#38bdf8",
    defaultSize: { w: 276, h: 158 },
    summarizePins: defaultSummarizePins,
    createDefault: (id, x, y, mcu) => {
      const h = makePinHelper(mcu);
      return {
        id,
        type: "oled-ssd1306",
        x,
        y,
        pins: { scl: h.pin("P2.1", "PB6", "GPIO6"), sda: h.pin("P2.0", "PB7", "GPIO5") },
        props: { i2cAddr: 0x3c },
      };
    },
  },
  "tft-lcd": {
    type: "tft-lcd",
    label: "彩色 TFT LCD",
    builderLabel: "彩色 TFT LCD (ST7789/ILI9341)",
    shortTag: "TFT",
    category: "display",
    color: "#0ea5e9",
    defaultSize: { w: 224, h: 240 },
    summarizePins: defaultSummarizePins,
    createDefault: (id, x, y, mcu) => {
      const h = makePinHelper(mcu);
      return {
        id,
        type: "tft-lcd",
        x,
        y,
        pins: {
          sck: h.pin("P1.7", "PA5", "GPIO6"),
          mosi: h.pin("P1.5", "PA7", "GPIO7"),
          dc: h.pin("P2.6", "PA3", "GPIO2"),
          cs: h.pin("P2.7", "PA4", "GPIO10"),
        },
        props: {
          controller: "st7789",
          width: 240,
          height: 240,
          spiChannel: mcu.toLowerCase().startsWith("esp32") ? 2 : 1,
        },
      };
    },
  },
  "ws2812-strip": {
    type: "ws2812-strip",
    label: "WS2812 RGB 灯带",
    builderLabel: "WS2812 RGB 灯带",
    shortTag: "WS28",
    category: "display",
    color: "#c084fc",
    defaultSize: { w: 244, h: 58 },
    summarizePins: defaultSummarizePins,
    createDefault: (id, x, y, mcu) => ({
      id,
      type: "ws2812-strip",
      x,
      y,
      pins: { din: makePinHelper(mcu).pin("P1.0", "PA5", "GPIO8") },
      props: { count: 8, channel: 0 },
    }),
  },
  "matrix-keypad": {
    type: "matrix-keypad",
    label: "矩阵键盘",
    builderLabel: "4×4 矩阵键盘",
    shortTag: "KEY",
    category: "input",
    color: "#a855f7",
    defaultSize: { w: 170, h: 150 },
    summarizePins: (dev) => dev.pins.port,
    createDefault: (id, x, y, mcu) => ({
      id,
      type: "matrix-keypad",
      x,
      y,
      pins: { port: makePinHelper(mcu).port("P3") },
    }),
  },
  "push-buttons": {
    type: "push-buttons",
    label: "独立按键",
    builderLabel: "独立按键组",
    shortTag: "BTN",
    category: "input",
    color: "#3b82f6",
    defaultSize: { w: 190, h: 60 },
    summarizePins: (dev) => dev.pins.buttons.join(", "),
    createDefault: (id, x, y, mcu) => {
      const h = makePinHelper(mcu);
      return {
        id,
        type: "push-buttons",
        x,
        y,
        pins: {
          buttons: h.isArm
            ? h.m.startsWith("stm32f4")
              ? ["PE2", "PE3"]
              : ["PB0", "PB1"]
            : h.isEsp
              ? ["GPIO0", "GPIO2"]
              : ["P3.2", "P3.3"],
        },
        props: { labels: ["K1", "K2"], activeLow: true },
      };
    },
  },
  "dip-switch": {
    type: "dip-switch",
    label: "拨码开关",
    builderLabel: "拨码开关",
    shortTag: "SW",
    category: "input",
    color: "#6366f1",
    defaultSize: { w: 190, h: 60 },
    summarizePins: (dev) => dev.pins.switches.join(", "),
    createDefault: (id, x, y, mcu) => {
      const h = makePinHelper(mcu);
      return {
        id,
        type: "dip-switch",
        x,
        y,
        pins: {
          switches: h.isArm
            ? ["PA0", "PA1", "PA2", "PA3"]
            : h.isEsp
              ? ["GPIO4", "GPIO5", "GPIO6", "GPIO7"]
              : ["P2.0", "P2.1", "P2.2", "P2.3"],
        },
      };
    },
  },
  "rotary-encoder": {
    type: "rotary-encoder",
    label: "旋转编码器",
    builderLabel: "旋转编码器 EC11",
    shortTag: "ENC",
    category: "input",
    color: "#8b5cf6",
    defaultSize: { w: 170, h: 110 },
    summarizePins: defaultSummarizePins,
    createDefault: (id, x, y, mcu) => {
      const h = makePinHelper(mcu);
      return {
        id,
        type: "rotary-encoder",
        x,
        y,
        pins: {
          a: h.pin("P3.2", "PA0", "GPIO4"),
          b: h.pin("P3.4", "PA1", "GPIO5"),
          sw: h.pin("P3.3", "PA2", "GPIO6"),
        },
      };
    },
  },
  "adc-pot": {
    type: "adc-pot",
    label: "ADC 电位器",
    builderLabel: "ADC 电位器 (0-3.3V)",
    shortTag: "ADC",
    category: "input",
    color: "#fbbf24",
    defaultSize: { w: 200, h: 58 },
    summarizePins: defaultSummarizePins,
    createDefault: (id, x, y, mcu) => ({
      id,
      type: "adc-pot",
      x,
      y,
      pins: { pin: makePinHelper(mcu).pin("P1.0", "PA0", "GPIO0") },
      props: { initialMv: 1650 },
    }),
  },
  "shift-595": {
    type: "shift-595",
    label: "74HC595",
    builderLabel: "74HC595 移位寄存器",
    shortTag: "595",
    category: "bus",
    color: "#10b981",
    defaultSize: { w: 300, h: 92 },
    summarizePins: defaultSummarizePins,
    createDefault: (id, x, y, mcu) => {
      const h = makePinHelper(mcu);
      return {
        id,
        type: "shift-595",
        x,
        y,
        pins: {
          ser: h.pin("P3.4", "PA0", "GPIO4"),
          sck: h.pin("P3.6", "PA1", "GPIO5"),
          rck: h.pin("P3.5", "PA2", "GPIO6"),
        },
      };
    },
  },
  ds18b20: {
    type: "ds18b20",
    label: "DS18B20 温度",
    builderLabel: "DS18B20 温度 (1-Wire)",
    shortTag: "1W",
    category: "bus",
    color: "#eab308",
    defaultSize: { w: 180, h: 96 },
    summarizePins: defaultSummarizePins,
    createDefault: (id, x, y, mcu) => ({
      id,
      type: "ds18b20",
      x,
      y,
      pins: { dq: makePinHelper(mcu).pin("P3.7", "PA4", "GPIO4") },
    }),
  },
  at24c02: {
    type: "at24c02",
    label: "AT24C02 EEPROM",
    builderLabel: "AT24C02 EEPROM (I2C)",
    shortTag: "I2C",
    category: "bus",
    color: "#14b8a6",
    defaultSize: { w: 284, h: 120 },
    summarizePins: defaultSummarizePins,
    createDefault: (id, x, y, mcu) => {
      const h = makePinHelper(mcu);
      return {
        id,
        type: "at24c02",
        x,
        y,
        pins: { scl: h.pin("P2.1", "PB6", "GPIO6"), sda: h.pin("P2.0", "PB7", "GPIO5") },
        props: { addr: 0 },
      };
    },
  },
  ds1302: {
    type: "ds1302",
    label: "DS1302 时钟",
    builderLabel: "DS1302 实时时钟",
    shortTag: "RTC",
    category: "bus",
    color: "#84cc16",
    defaultSize: { w: 210, h: 96 },
    summarizePins: defaultSummarizePins,
    createDefault: (id, x, y, mcu) => {
      const h = makePinHelper(mcu);
      return {
        id,
        type: "ds1302",
        x,
        y,
        pins: {
          rst: h.pin("P3.5", "PB0", "GPIO4"),
          sclk: h.pin("P3.6", "PB1", "GPIO5"),
          io: h.pin("P3.4", "PB2", "GPIO6"),
        },
      };
    },
  },
  buzzer: {
    type: "buzzer",
    label: "蜂鸣器",
    builderLabel: "蜂鸣器",
    shortTag: "BZZ",
    category: "actuator",
    color: "#f43f5e",
    defaultSize: { w: 96, h: 60 },
    summarizePins: (dev) => dev.pins.pin,
    createDefault: (id, x, y, mcu) => ({
      id,
      type: "buzzer",
      x,
      y,
      pins: { pin: makePinHelper(mcu).pin("P1.5", "PA8", "GPIO18") },
      props: { type: "passive", muted: true, maxFreq: 5000 },
    }),
  },
  stepper: {
    type: "stepper",
    label: "步进电机",
    builderLabel: "步进电机 ULN2003",
    shortTag: "STP",
    category: "actuator",
    color: "#f97316",
    defaultSize: { w: 200, h: 150 },
    summarizePins: defaultSummarizePins,
    createDefault: (id, x, y, mcu) => {
      const h = makePinHelper(mcu);
      return {
        id,
        type: "stepper",
        x,
        y,
        pins: {
          a: h.pin("P1.0", "PA0", "GPIO4"),
          b: h.pin("P1.1", "PA1", "GPIO5"),
          c: h.pin("P1.2", "PA2", "GPIO6"),
          d: h.pin("P1.3", "PA3", "GPIO7"),
        },
      };
    },
  },
  "dc-motor": {
    type: "dc-motor",
    label: "直流电机",
    builderLabel: "直流电机 (PWM)",
    shortTag: "MOT",
    category: "actuator",
    color: "#0ea5e9",
    defaultSize: { w: 170, h: 120 },
    summarizePins: defaultSummarizePins,
    createDefault: (id, x, y, mcu) => {
      const h = makePinHelper(mcu);
      return {
        id,
        type: "dc-motor",
        x,
        y,
        pins: { pwm: h.pin("P1.4", "PA6", "GPIO10"), dir: h.pin("P1.5", "PA7", "GPIO11") },
      };
    },
  },
  "traffic-light": {
    type: "traffic-light",
    label: "红绿灯",
    builderLabel: "交通红绿灯 (红/黄/绿)",
    shortTag: "TRF",
    category: "display",
    color: "#ef4444",
    defaultSize: { w: 112, h: 164 },
    summarizePins: defaultSummarizePins,
    createDefault: (id, x, y, mcu) => {
      const h = makePinHelper(mcu);
      return {
        id,
        type: "traffic-light",
        x,
        y,
        pins: {
          red: h.pin("P1.0", "PA0", "GPIO2"),
          yellow: h.pin("P1.1", "PA1", "GPIO4"),
          green: h.pin("P1.2", "PA2", "GPIO5"),
        },
        props: { activeLow: !h.isArm && !h.isEsp },
      };
    },
  },
  "servo-sg90": {
    type: "servo-sg90",
    label: "SG90 舵机",
    builderLabel: "SG90 微型舵机 (0–180°)",
    shortTag: "SRV",
    category: "actuator",
    color: "#0284c7",
    defaultSize: { w: 164, h: 112 },
    summarizePins: defaultSummarizePins,
    createDefault: (id, x, y, mcu) => ({
      id,
      type: "servo-sg90",
      x,
      y,
      pins: { pwm: makePinHelper(mcu).pin("P1.3", "PA6", "GPIO10") },
      props: { initialAngle: 90 },
    }),
  },
  "env-sensor": {
    type: "env-sensor",
    label: "环境传感器",
    builderLabel: "环境传感器 (光敏/声音/测距)",
    shortTag: "ENV",
    category: "input",
    color: "#14b8a6",
    defaultSize: { w: 204, h: 68 },
    summarizePins: defaultSummarizePins,
    createDefault: (id, x, y, mcu) => ({
      id,
      type: "env-sensor",
      x,
      y,
      pins: { pin: makePinHelper(mcu).pin("P3.2", "PA0", "GPIO0") },
      props: { kind: "light", initialValue: 40, threshold: 50, activeLow: true },
    }),
  },
};

const LEGACY_LA_DESCRIPTOR: DeviceDescriptor = {
  type: "logic-analyzer",
  label: "逻辑分析仪 (已迁移)",
  builderLabel: "逻辑分析仪 (已迁移至底部抽屉)",
  shortTag: "LA",
  category: "legacy",
  color: "#64748b",
  defaultSize: { w: 260, h: 120 },
  measureSize: (dev) =>
    dev.type === "logic-analyzer"
      ? { w: dev.props?.width ?? 260, h: dev.props?.height ?? 120 }
      : { w: 260, h: 120 },
  summarizePins: (dev) => (dev.type === "logic-analyzer" ? `${dev.pins.port} (抽屉)` : ""),
  createDefault: () => {
    throw new Error("板载 logic-analyzer 已退役，请使用底部逻辑分析仪抽屉");
  },
};

export const DEVICE_PALETTE_LIST = Object.values(DEVICE_REGISTRY) as readonly DeviceDescriptor[];

/** 获取组件库全部外设描述器（23 类内置外设 + 已注册运行时插件） */
export function getAllPaletteDescriptors(): DeviceDescriptor[] {
  const pluginDescs = listPeripheralPlugins().map((p) => p.descriptor as unknown as DeviceDescriptor);
  return [...DEVICE_PALETTE_LIST, ...pluginDescs];
}

function makeUnloadedPluginDescriptor(type: `plugin:${string}`): DeviceDescriptor {
  return {
    type,
    label: `${type} (未加载)`,
    builderLabel: `${type} (插件未加载)`,
    shortTag: "PLG",
    category: "legacy",
    color: "#f59e0b",
    defaultSize: { w: 180, h: 64 },
    summarizePins: (dev) =>
      Object.entries(dev.pins ?? {})
        .map(([k, v]) => `${k.toUpperCase()}:${String(v)}`)
        .join(" ") || type,
    createDefault: (id, x, y) => ({ id, type, x, y, pins: {}, props: {} }),
  };
}

/** 获取指定设备类型的 Inspector 属性表单定义（内置外设优先，其次运行时插件） */
export function getDeviceInspectorForm(
  type: DeviceConfig["type"],
  builtinForms: Partial<Record<DeviceConfig["type"], GenericForm>>,
): GenericForm | undefined {
  if (builtinForms[type]) return builtinForms[type];
  if (isPluginDeviceType(type)) return getPeripheralPlugin(type)?.form;
  return undefined;
}

export function getDeviceDescriptor(type: DeviceConfig["type"]): DeviceDescriptor {
  if (type === "logic-analyzer") return LEGACY_LA_DESCRIPTOR;
  if (isPluginDeviceType(type)) {
    const plugin = getPeripheralPlugin(type);
    return plugin
      ? (plugin.descriptor as unknown as DeviceDescriptor)
      : makeUnloadedPluginDescriptor(type);
  }
  return DEVICE_REGISTRY[type] as unknown as DeviceDescriptor;
}

export function getDeviceSize(dev: DeviceConfig): { w: number; h: number } {
  const desc = getDeviceDescriptor(dev.type);
  return desc.measureSize ? desc.measureSize(dev) : desc.defaultSize;
}

export function summarizeDevicePins(dev: DeviceConfig): string {
  return getDeviceDescriptor(dev.type).summarizePins(dev);
}

export function createDefaultDevice(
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
  return getDeviceDescriptor(type).createDefault(id, x, y, mcuModel);
}
