export type PortName = "P0" | "P1" | "P2" | "P3";
export type PinName = `${PortName}.${0 | 1 | 2 | 3 | 4 | 5 | 6 | 7}`;

export interface BoardConfig {
  version: "1.0";
  id: string;
  name: string;
  mcu: {
    model: "8051" | "8052";
    clockHz: number;
    clockMode: "12T" | "6T" | "1T";
  };
  canvas: { width: number; height: number };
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
      pins: { segments: PortName; digits: `${PortName}.${0 | 4}..${3 | 7}` };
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
    };

export function parsePort(name: string): number {
  const m = /^P([0-3])$/.exec(name);
  if (!m) throw new Error(`无效端口名: ${name}（应为 P0..P3）`);
  return Number(m[1]);
}

export function parsePin(name: string): { port: number; bit: number } {
  const m = /^P([0-3])\.([0-7])$/.exec(name);
  if (!m) throw new Error(`无效引脚名: ${name}（应为 P0.0..P3.7）`);
  return { port: Number(m[1]), bit: Number(m[2]) };
}

export function parsePinRange(range: string): { port: number; startBit: number } {
  const m = /^P([0-3])\.([0-4])\.\.([3-7])$/.exec(range);
  if (!m || Number(m[3]) - Number(m[2]) !== 3) {
    throw new Error(`无效 4 位引脚范围: ${range}（例如 P2.0..3）`);
  }
  return { port: Number(m[1]), startBit: Number(m[2]) };
}

export interface ValidationResult {
  warnings: string[];
}

/** 校验板卡配置并返回共享引脚提示（不阻断合法的多路复用接法） */
export function validateBoardConfig(cfg: BoardConfig): ValidationResult {
  if (!cfg || typeof cfg !== "object") throw new Error("板卡配置必须是 JSON 对象");
  if (!cfg.mcu || typeof cfg.mcu.clockHz !== "number" || cfg.mcu.clockHz <= 0) {
    throw new Error("缺少有效的 mcu.clockHz");
  }
  if (!cfg.canvas || !(cfg.canvas.width > 0) || !(cfg.canvas.height > 0)) {
    throw new Error("缺少有效的 canvas.width / canvas.height");
  }
  if (!Array.isArray(cfg.devices)) throw new Error("devices 必须是数组");
  const warnings: string[] = [];
  const portUsers = new Map<number, string[]>();

  const track = (port: number, devId: string) => {
    const list = portUsers.get(port) ?? [];
    list.push(devId);
    portUsers.set(port, list);
  };

  for (const dev of cfg.devices) {
    switch (dev.type) {
      case "led-array":
      case "matrix-keypad":
        track(parsePort(dev.pins.port), dev.id);
        break;
      case "logic-analyzer":
        parsePort(dev.pins.port); // 逻辑分析仪为只读观察者，不计入冲突
        break;
      case "seven-seg-4":
        track(parsePort(dev.pins.segments), `${dev.id}(段选)`);
        track(parsePinRange(dev.pins.digits).port, `${dev.id}(位选)`);
        break;
      case "lcd1602": {
        track(parsePort(dev.pins.data), `${dev.id}(数据)`);
        const rs = parsePin(dev.pins.rs);
        const rw = parsePin(dev.pins.rw);
        const e = parsePin(dev.pins.e);
        track(rs.port, `${dev.id}(RS)`);
        track(rw.port, `${dev.id}(RW)`);
        track(e.port, `${dev.id}(E)`);
        break;
      }
      case "push-buttons": {
        for (const p of dev.pins.buttons) track(parsePin(p).port, `${dev.id}(按键)`);
        break;
      }
      case "dip-switch": {
        for (const p of dev.pins.switches) track(parsePin(p).port, `${dev.id}(拨杆)`);
        break;
      }
      case "buzzer": {
        parsePin(dev.pins.pin); // 纯输出外设，不计入端口冲突
        break;
      }
      default:
        warnings.push(`未知外设类型已忽略: ${(dev as { type?: string }).type}`);
    }
  }

  for (const [port, users] of portUsers) {
    if (users.length > 1) {
      warnings.push(`端口 P${port} 被多个外设共用: ${users.join("、")}`);
    }
  }
  return { warnings };
}
