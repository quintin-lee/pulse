import { DEVICE_REGISTRY } from "./deviceRegistry";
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
    const desc = DEVICE_REGISTRY[dev.type];
    const style = desc
      ? { label: desc.label, tag: desc.shortTag, color: desc.color }
      : { label: dev.type, tag: "DEV", color: "#94a3b8" };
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
