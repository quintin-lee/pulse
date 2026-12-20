import {
  namedDevicePins,
  parsePin,
  parsePinRange,
  parsePort,
  type BoardConfig,
  type DeviceConfig,
} from "./schema";

export interface PinAttachment {
  deviceId: string;
  deviceType: DeviceConfig["type"];
  role: string;
  shortTag: string;
  color: string;
}

export interface DeviceWiringSummary {
  deviceId: string;
  deviceType: DeviceConfig["type"];
  label: string;
  color: string;
  pins: string[];
}

export interface BoardPinMap {
  byPin: Map<string, PinAttachment[]>;
  devices: DeviceWiringSummary[];
}

const DEVICE_STYLE: Record<DeviceConfig["type"], { label: string; tag: string; color: string }> = {
  "led-array": { label: "LED 阵列", tag: "LED", color: "#22c55e" },
  "seven-seg-4": { label: "4位数码管", tag: "SEG", color: "#f59e0b" },
  lcd1602: { label: "LCD1602", tag: "LCD", color: "#06b6d4" },
  "matrix-keypad": { label: "矩阵键盘", tag: "KEY", color: "#a855f7" },
  "push-buttons": { label: "独立按键", tag: "BTN", color: "#3b82f6" },
  "dip-switch": { label: "拨码开关", tag: "SW", color: "#6366f1" },
  buzzer: { label: "蜂鸣器", tag: "BZZ", color: "#f43f5e" },
  "logic-analyzer": { label: "逻辑分析仪", tag: "LA", color: "#64748b" },
  "led-matrix-8x8": { label: "8×8 点阵", tag: "MTX", color: "#ef4444" },
  "shift-595": { label: "74HC595", tag: "595", color: "#10b981" },
  stepper: { label: "步进电机", tag: "STP", color: "#f97316" },
  "rgb-led": { label: "RGB LED", tag: "RGB", color: "#ec4899" },
  "dc-motor": { label: "直流电机", tag: "MOT", color: "#0ea5e9" },
  "rotary-encoder": { label: "旋转编码器", tag: "ENC", color: "#8b5cf6" },
  ds18b20: { label: "DS18B20 温度", tag: "1W", color: "#eab308" },
  at24c02: { label: "AT24C02 EEPROM", tag: "I2C", color: "#14b8a6" },
  ds1302: { label: "DS1302 时钟", tag: "RTC", color: "#84cc16" },
  "oled-ssd1306": { label: "SSD1306 OLED", tag: "OLED", color: "#38bdf8" },
  "ws2812-strip": { label: "WS2812 RGB 灯带", tag: "RGB", color: "#c084fc" },
  "adc-pot": { label: "ADC 电位器", tag: "ADC", color: "#fbbf24" },
};

function formatPortBit(portName: string, bit: number): string {
  if (/^P[A-I]$/.test(portName)) return `${portName}${bit}`;
  const port = parsePort(portName);
  return `P${port}.${bit}`;
}

export function extractBoardPinMap(config: BoardConfig | null): BoardPinMap {
  const byPin = new Map<string, PinAttachment[]>();
  const devices: DeviceWiringSummary[] = [];
  if (!config) return { byPin, devices };

  const attach = (
    pin: string,
    dev: DeviceConfig,
    role: string,
    shortTag: string,
    color: string,
    devPins: string[],
  ) => {
    const list = byPin.get(pin) ?? [];
    list.push({
      deviceId: dev.id,
      deviceType: dev.type,
      role,
      shortTag,
      color,
    });
    byPin.set(pin, list);
    if (!devPins.includes(pin)) devPins.push(pin);
  };

  for (const dev of config.devices) {
    const style = DEVICE_STYLE[dev.type] ?? {
      label: dev.type,
      tag: "DEV",
      color: "#94a3b8",
    };
    const devPins: string[] = [];

    try {
      switch (dev.type) {
        case "led-array": {
          parsePort(dev.pins.port);
          for (let b = 0; b < 8; b++) {
            attach(formatPortBit(dev.pins.port, b), dev, `D${b}`, style.tag, style.color, devPins);
          }
          break;
        }
        case "seven-seg-4": {
          parsePort(dev.pins.segments);
          const segNames = ["a", "b", "c", "d", "e", "f", "g", "dp"];
          for (let b = 0; b < 8; b++) {
            attach(
              formatPortBit(dev.pins.segments, b),
              dev,
              `SEG.${segNames[b]}`,
              "SEG",
              style.color,
              devPins,
            );
          }
          const dig = parsePinRange(dev.pins.digits);
          for (let i = 0; i < 4; i++) {
            attach(
              formatPortBit(dig.portPrefix, dig.startBit + i),
              dev,
              `DIG${i}`,
              "DIG",
              style.color,
              devPins,
            );
          }
          break;
        }
        case "lcd1602": {
          parsePort(dev.pins.data);
          for (let b = 0; b < 8; b++) {
            attach(formatPortBit(dev.pins.data, b), dev, `D${b}`, style.tag, style.color, devPins);
          }
          const rs = parsePin(dev.pins.rs);
          const rw = parsePin(dev.pins.rw);
          const e = parsePin(dev.pins.e);
          attach(rs.canonical, dev, "RS", style.tag, style.color, devPins);
          attach(rw.canonical, dev, "RW", style.tag, style.color, devPins);
          attach(e.canonical, dev, "E", style.tag, style.color, devPins);
          break;
        }
        case "matrix-keypad": {
          parsePort(dev.pins.port);
          for (let b = 0; b < 8; b++) {
            const rc = b < 4 ? `R${b}` : `C${b - 4}`;
            attach(formatPortBit(dev.pins.port, b), dev, rc, style.tag, style.color, devPins);
          }
          break;
        }
        case "push-buttons": {
          dev.pins.buttons.forEach((pinStr, idx) => {
            const parsed = parsePin(pinStr);
            const lbl = dev.props?.labels?.[idx] ?? `BTN${idx}`;
            attach(
              parsed.canonical,
              dev,
              lbl,
              style.tag,
              style.color,
              devPins,
            );
          });
          break;
        }
        case "dip-switch": {
          dev.pins.switches.forEach((pinStr, idx) => {
            const parsed = parsePin(pinStr);
            attach(
              parsed.canonical,
              dev,
              `SW${idx}`,
              style.tag,
              style.color,
              devPins,
            );
          });
          break;
        }
        case "buzzer": {
          const parsed = parsePin(dev.pins.pin);
          attach(
            parsed.canonical,
            dev,
            "BUZZER",
            style.tag,
            style.color,
            devPins,
          );
          break;
        }
        case "logic-analyzer": {
          parsePort(dev.pins.port);
          for (let b = 0; b < 8; b++) {
            attach(formatPortBit(dev.pins.port, b), dev, `CH${b}`, style.tag, style.color, devPins);
          }
          break;
        }
        case "led-matrix-8x8": {
          parsePort(dev.pins.rows);
          parsePort(dev.pins.cols);
          for (let b = 0; b < 8; b++) {
            attach(formatPortBit(dev.pins.rows, b), dev, `ROW${b}`, style.tag, style.color, devPins);
            attach(formatPortBit(dev.pins.cols, b), dev, `COL${b}`, style.tag, style.color, devPins);
          }
          break;
        }
        default: {
          // 单引脚外设：信号名即引脚角色（SER / SCK / DQ / SDA …）
          for (const [sig, pin] of namedDevicePins(dev)) {
            const parsed = parsePin(pin);
            attach(parsed.canonical, dev, sig.toUpperCase(), style.tag, style.color, devPins);
          }
          break;
        }
      }
    } catch {
      // 忽略格式异常的引脚配置，保证引脚图稳定渲染
    }

    if (devPins.length > 0) {
      devices.push({
        deviceId: dev.id,
        deviceType: dev.type,
        label: `${style.label} (${dev.id})`,
        color: style.color,
        pins: devPins,
      });
    }
  }

  return { byPin, devices };
}
