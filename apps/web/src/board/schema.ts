export type Mcs51PortName = "P0" | "P1" | "P2" | "P3";
export type Stm32PortName = "PA" | "PB" | "PC" | "PD" | "PE" | "PF" | "PG" | "PH" | "PI";
export type PortName = Mcs51PortName | Stm32PortName;

export type Mcs51PinName = `${Mcs51PortName}.${0 | 1 | 2 | 3 | 4 | 5 | 6 | 7}`;
export type Stm32PinName = `${Stm32PortName}${0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15}`;
export type Esp32PinName = `GPIO${number}`;
export type PinName = Mcs51PinName | Stm32PinName | Esp32PinName;

export interface ParsedPin {
  arch: "mcs51" | "arm-cm" | "esp32";
  bank: number;
  port: number;
  bit: number;
  pinId: number;
  canonical: string;
}

export interface BoardBusConfig {
  id: string;
  kind: "i2c" | "spi" | "uart";
  scl?: PinName;
  sda?: PinName;
  sck?: PinName;
  mosi?: PinName;
  miso?: PinName;
  cs?: PinName;
  tx?: PinName;
  rx?: PinName;
}

export interface BoardNetworkConfig {
  defaultSsid?: string;
  defaultPassword?: string;
  allowInternet?: boolean;
  portForwards?: Array<{
    protocol: "tcp" | "udp";
    hostPort: number;
    guestPort: number;
  }>;
}

export interface BoardConfig {
  version: "1.0" | "2.0";
  id: string;
  name: string;
  mcu: {
    model: string;
    clockHz: number;
    clockMode: "12T" | "6T" | "1T";
  };
  canvas: { width: number; height: number };
  buses?: BoardBusConfig[];
  network?: BoardNetworkConfig;
  devices: DeviceConfig[];
}

export type DeviceConfig =
  | {
      id: string;
      type: "led-array";
      x: number;
      y: number;
      pins: { port: PortName };
      props?: { activeLow?: boolean; color?: string };
    }
  | {
      id: string;
      type: "seven-seg-4";
      x: number;
      y: number;
      pins: { segments: PortName; digits: string };
      props?: { segActiveHigh?: boolean; digActiveLow?: boolean };
    }
  | {
      id: string;
      type: "lcd1602";
      x: number;
      y: number;
      pins: { data: PortName; rs: PinName; rw: PinName; e: PinName };
      props?: { bitMode?: 4 | 8; cgram?: boolean };
    }
  | {
      id: string;
      type: "matrix-keypad";
      x: number;
      y: number;
      pins: { port: PortName };
      props?: { labels?: string[] };
    }
  | {
      /** @deprecated 已收敛到底部 LogicAnalyzerDrawer；仅保留类型以兼容旧版 board.json 导入 */
      id: string;
      type: "logic-analyzer";
      x: number;
      y: number;
      pins: { port: PortName };
      props?: { width?: number; height?: number; windowCycles?: number };
    }
  | {
      id: string;
      type: "push-buttons";
      x: number;
      y: number;
      pins: { buttons: PinName[] };
      props?: { labels?: string[]; activeLow?: boolean };
    }
  | {
      id: string;
      type: "dip-switch";
      x: number;
      y: number;
      pins: { switches: PinName[] };
      props?: { initialState?: number[] };
    }
  | {
      id: string;
      type: "buzzer";
      x: number;
      y: number;
      pins: { pin: PinName };
      props?: { type?: "passive" | "active"; muted?: boolean; maxFreq?: number };
    }
  | {
      id: string;
      type: "led-matrix-8x8";
      x: number;
      y: number;
      pins: { rows: PortName; cols: PortName };
      props?: { rowActiveHigh?: boolean; colActiveLow?: boolean; color?: string };
    }
  | {
      id: string;
      type: "shift-595";
      x: number;
      y: number;
      pins: { ser: PinName; sck: PinName; rck: PinName };
      props?: { activeLow?: boolean; color?: string };
    }
  | {
      id: string;
      type: "stepper";
      x: number;
      y: number;
      pins: { a: PinName; b: PinName; c: PinName; d: PinName };
      props?: { activeHigh?: boolean; stepsPerRev?: number };
    }
  | {
      id: string;
      type: "rgb-led";
      x: number;
      y: number;
      pins: { r: PinName; g: PinName; b: PinName };
      props?: { commonAnode?: boolean };
    }
  | {
      id: string;
      type: "dc-motor";
      x: number;
      y: number;
      pins: { pwm: PinName; dir?: PinName };
      props?: { activeHigh?: boolean; maxRpm?: number };
    }
  | {
      id: string;
      type: "rotary-encoder";
      x: number;
      y: number;
      pins: { a: PinName; b: PinName; sw: PinName };
    }
  | {
      id: string;
      type: "ds18b20";
      x: number;
      y: number;
      pins: { dq: PinName };
      props?: { tempC?: number };
    }
  | {
      id: string;
      type: "at24c02";
      x: number;
      y: number;
      pins: { scl: PinName; sda: PinName };
      props?: { addr?: number };
    }
  | {
      id: string;
      type: "ds1302";
      x: number;
      y: number;
      pins: { rst: PinName; sclk: PinName; io: PinName };
      props?: { syncHostTime?: boolean };
    }
  | {
      id: string;
      type: "oled-ssd1306";
      x: number;
      y: number;
      pins: { scl: PinName; sda: PinName };
      props?: { i2cAddr?: number; color?: string };
    }
  | {
      id: string;
      type: "ws2812-strip";
      x: number;
      y: number;
      pins: { din: PinName };
      props?: { count?: number; channel?: number };
    }
  | {
      id: string;
      type: "adc-pot";
      x: number;
      y: number;
      pins: { pin: PinName };
      props?: { label?: string; initialMv?: number };
    }
  | {
      id: string;
      type: "tft-lcd";
      x: number;
      y: number;
      pins: {
        sck: PinName;
        mosi: PinName;
        dc: PinName;
        cs?: PinName;
        rst?: PinName;
        bl?: PinName;
      };
      props?: {
        controller?: "st7789" | "ili9341" | "st7735" | "gc9a01";
        width?: number;
        height?: number;
        xOffset?: number;
        yOffset?: number;
        round?: boolean;
        spiChannel?: number;
      };
    }
  | {
      id: string;
      type: "traffic-light";
      x: number;
      y: number;
      pins: { red: PinName; yellow: PinName; green: PinName };
      props?: { activeLow?: boolean };
    }
  | {
      id: string;
      type: "servo-sg90";
      x: number;
      y: number;
      pins: { pwm: PinName };
      props?: { initialAngle?: number };
    }
  | {
      id: string;
      type: "env-sensor";
      x: number;
      y: number;
      pins: { pin: PinName };
      props?: {
        kind?: "light" | "sound" | "distance";
        label?: string;
        initialValue?: number;
        threshold?: number;
        activeLow?: boolean;
      };
    }
  | PluginDeviceConfig;

/** 运行时加载的外设插件设备配置（type 统一以 `plugin:` 为前缀） */
export interface PluginDeviceConfig {
  id: string;
  type: `plugin:${string}`;
  x: number;
  y: number;
  pins: Record<string, string>;
  props?: Record<string, unknown>;
}

export type DeviceType = DeviceConfig["type"];

/** 由仿真核心执行协议时序的双向总线器件 */
export const BUS_DEVICE_TYPES = ["ds18b20", "at24c02", "ds1302"] as const;
export type BusDeviceConfig = Extract<DeviceConfig, { type: (typeof BUS_DEVICE_TYPES)[number] }>;

export function isBusDevice(dev: DeviceConfig): dev is BusDeviceConfig {
  return (BUS_DEVICE_TYPES as readonly string[]).includes(dev.type);
}

/** 生成传给核心 setBusDevices 的规格文本（行顺序即器件索引） */
export function busDeviceSpecLine(dev: BusDeviceConfig): string {
  switch (dev.type) {
    case "ds18b20":
      return `ds18b20 dq=${dev.pins.dq}`;
    case "at24c02":
      return `at24c02 scl=${dev.pins.scl} sda=${dev.pins.sda} addr=${Math.max(0, Math.min(7, dev.props?.addr ?? 0))}`;
    case "ds1302":
      return `ds1302 rst=${dev.pins.rst} sclk=${dev.pins.sclk} io=${dev.pins.io}`;
  }
}

/** 返回外设占用的全部单引脚（用于引脚图、冲突检测） */
export function namedDevicePins(dev: DeviceConfig): Array<[string, PinName]> {
  switch (dev.type) {
    case "shift-595":
    case "stepper":
    case "rgb-led":
    case "dc-motor":
    case "rotary-encoder":
    case "ds18b20":
    case "at24c02":
    case "ds1302":
    case "oled-ssd1306":
    case "ws2812-strip":
    case "adc-pot":
    case "tft-lcd":
    case "traffic-light":
    case "servo-sg90":
    case "env-sensor":
      return Object.entries(dev.pins).filter((e): e is [string, PinName] => typeof e[1] === "string");
    default:
      if (dev.type.startsWith("plugin:")) {
        return Object.entries(dev.pins).filter((e): e is [string, PinName] => {
          if (typeof e[1] !== "string") return false;
          try {
            parsePin(e[1]);
            return true;
          } catch {
            return false;
          }
        });
      }
      return [];
  }
}

export function parsePort(name: string): number {
  const m51 = /^P([0-3])$/.exec(name);
  if (m51) return Number(m51[1]);
  const mArm = /^P([A-I])$/.exec(name);
  if (mArm) return mArm[1].charCodeAt(0) - 65;
  throw new Error(`无效端口名: ${name}（应为 P0..P3 或 PA..PI）`);
}

export function parsePin(name: string): ParsedPin {
  const m51 = /^P([0-3])\.([0-7])$/.exec(name);
  if (m51) {
    const port = Number(m51[1]);
    const bit = Number(m51[2]);
    return {
      arch: "mcs51",
      bank: port,
      port,
      bit,
      pinId: port * 8 + bit,
      canonical: `P${port}.${bit}`,
    };
  }
  const mStm = /^P([A-I])(1[0-5]|[0-9])$/.exec(name);
  if (mStm) {
    const bank = mStm[1].charCodeAt(0) - 65;
    const bit = Number(mStm[2]);
    return {
      arch: "arm-cm",
      bank,
      port: bank,
      bit,
      pinId: bank * 16 + bit,
      canonical: `P${mStm[1]}${bit}`,
    };
  }
  const mEsp = /^GPIO([0-9]|[1-3][0-9]|4[0-8])$/.exec(name);
  if (mEsp) {
    const gpio = Number(mEsp[1]);
    const bank = Math.floor(gpio / 32);
    return {
      arch: "esp32",
      bank,
      port: bank,
      bit: gpio % 32,
      pinId: gpio,
      canonical: `GPIO${gpio}`,
    };
  }
  throw new Error(`无效引脚名: ${name}（支持 P0.0..P3.7、PA0..PI15、GPIO0..GPIO48）`);
}

export const parseUniversalPin = parsePin;

export function parsePinRange(range: string): { port: number; startBit: number; portPrefix: string } {
  const m51 = /^P([0-3])\.([0-4])\.\.([3-7])$/.exec(range);
  if (m51 && Number(m51[3]) - Number(m51[2]) === 3) {
    const port = Number(m51[1]);
    return { port, startBit: Number(m51[2]), portPrefix: `P${port}` };
  }
  const mArm = /^P([A-I])(\d+)\.\.(\d+)$/.exec(range);
  if (mArm) {
    const startBit = Number(mArm[2]);
    const endBit = Number(mArm[3]);
    if (startBit >= 0 && endBit <= 15 && endBit - startBit === 3) {
      return {
        port: mArm[1].charCodeAt(0) - 65,
        startBit,
        portPrefix: `P${mArm[1]}`,
      };
    }
  }
  throw new Error(`无效 4 位引脚范围: ${range}（例如 P2.0..3 或 PA0..3）`);
}

export interface ValidationResult {
  warnings: string[];
}

/** 校验板卡配置并返回共享引脚提示（不阻断合法的多路复用接法） */
export function validateBoardConfig(cfg: BoardConfig): ValidationResult {
  if (!cfg || typeof cfg !== "object") throw new Error("板卡配置必须是 JSON 对象");
  if (cfg.version !== "1.0" && cfg.version !== "2.0") {
    throw new Error(`不支持的板卡版本: ${String((cfg as { version?: unknown }).version)}`);
  }
  if (!cfg.mcu || typeof cfg.mcu.clockHz !== "number" || cfg.mcu.clockHz <= 0) {
    throw new Error("缺少有效的 mcu.clockHz");
  }
  if (!cfg.canvas || !(cfg.canvas.width > 0) || !(cfg.canvas.height > 0)) {
    throw new Error("缺少有效的 canvas.width / canvas.height");
  }
  if (!Array.isArray(cfg.devices)) throw new Error("devices 必须是数组");
  if (cfg.buses) {
    for (const bus of cfg.buses) {
      for (const pin of [bus.scl, bus.sda, bus.sck, bus.mosi, bus.miso, bus.cs, bus.tx, bus.rx]) {
        if (pin) parsePin(pin);
      }
    }
  }
  const warnings: string[] = [];
  const portUsers = new Map<string, string[]>();

  const portLabelForPin = (p: ParsedPin): string => {
    if (p.arch === "arm-cm") return `P${String.fromCharCode(65 + p.bank)}`;
    if (p.arch === "esp32") return `GPIO${p.bank * 32}..${p.bank * 32 + 31}`;
    return `P${p.port}`;
  };

  const trackPortName = (portName: string, devId: string) => {
    parsePort(portName);
    const list = portUsers.get(portName) ?? [];
    list.push(devId);
    portUsers.set(portName, list);
  };

  const trackPin = (pinStr: string, devId: string) => {
    const parsed = parsePin(pinStr);
    const key = portLabelForPin(parsed);
    const list = portUsers.get(key) ?? [];
    list.push(devId);
    portUsers.set(key, list);
  };

  for (const dev of cfg.devices) {
    switch (dev.type) {
      case "led-array":
      case "matrix-keypad":
        trackPortName(dev.pins.port, dev.id);
        break;
      case "logic-analyzer":
        parsePort(dev.pins.port); // 逻辑分析仪为只读观察者，不计入冲突
        break;
      case "seven-seg-4": {
        trackPortName(dev.pins.segments, `${dev.id}(段选)`);
        const dig = parsePinRange(dev.pins.digits);
        const digKey = dig.portPrefix;
        const list = portUsers.get(digKey) ?? [];
        list.push(`${dev.id}(位选)`);
        portUsers.set(digKey, list);
        break;
      }
      case "lcd1602": {
        trackPortName(dev.pins.data, `${dev.id}(数据)`);
        trackPin(dev.pins.rs, `${dev.id}(RS)`);
        trackPin(dev.pins.rw, `${dev.id}(RW)`);
        trackPin(dev.pins.e, `${dev.id}(E)`);
        break;
      }
      case "push-buttons": {
        for (const p of dev.pins.buttons) trackPin(p, `${dev.id}(按键)`);
        break;
      }
      case "dip-switch": {
        for (const p of dev.pins.switches) trackPin(p, `${dev.id}(拨杆)`);
        break;
      }
      case "buzzer": {
        parsePin(dev.pins.pin); // 纯输出外设，不计入端口冲突
        break;
      }
      case "led-matrix-8x8":
        trackPortName(dev.pins.rows, `${dev.id}(行)`);
        trackPortName(dev.pins.cols, `${dev.id}(列)`);
        break;
      // 以下外设按单引脚连接：只校验引脚名，并在下方按引脚粒度检测冲突
      case "shift-595":
      case "stepper":
      case "rgb-led":
      case "dc-motor":
      case "rotary-encoder":
      case "ds18b20":
      case "at24c02":
      case "ds1302":
      case "oled-ssd1306":
      case "ws2812-strip":
      case "adc-pot":
      case "tft-lcd":
      case "traffic-light":
      case "servo-sg90":
      case "env-sensor":
        for (const [, pin] of namedDevicePins(dev)) parsePin(pin);
        break;
      default:
        if (dev.type.startsWith("plugin:")) {
          for (const [k, raw] of Object.entries(dev.pins ?? {})) {
            if (typeof raw !== "string" || !raw.trim()) continue;
            if (/^P([0-3]|[A-I])$/.test(raw)) {
              trackPortName(raw, `${dev.id}(${k})`);
            } else {
              parsePin(raw);
            }
          }
        } else {
          warnings.push(`未知外设类型已忽略: ${(dev as { type?: string }).type}`);
        }
    }
  }

  for (const [portLabel, users] of portUsers) {
    if (users.length > 1) {
      warnings.push(`端口 ${portLabel} 被多个外设共用: ${users.join("、")}`);
    }
  }

  // 单引脚外设：同一引脚被多个外设使用时提示（同一外设内部重复也提示）
  const pinUsers = new Map<string, string[]>();
  for (const dev of cfg.devices) {
    for (const [sig, pin] of namedDevicePins(dev)) {
      const list = pinUsers.get(pin) ?? [];
      list.push(`${dev.id}.${sig}`);
      pinUsers.set(pin, list);
    }
  }
  for (const [pin, users] of pinUsers) {
    if (users.length > 1) warnings.push(`引脚 ${pin} 被多个信号共用: ${users.join("、")}`);
  }
  return { warnings };
}
