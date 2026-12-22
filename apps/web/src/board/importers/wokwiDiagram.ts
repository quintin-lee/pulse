import type { BoardBusConfig, BoardConfig, DeviceConfig, PinName, PortName } from "../schema";
import type { BoardImportResult } from "./cubemxIoc";

interface WokwiPart {
  type: string;
  id: string;
  top?: number;
  left?: number;
  attrs?: Record<string, string>;
}

interface WokwiDiagram {
  version?: number;
  author?: string;
  parts: WokwiPart[];
  connections: Array<[string, string, ...unknown[]]>;
}

const POWER_PINS = new Set(["GND", "VCC", "3V3", "3.3V", "5V", "VIN", "AREF", "AVCC", "VDD", "VSS"]);

export function isWokwiDiagram(value: unknown): value is WokwiDiagram {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return Array.isArray(obj.parts) && Array.isArray(obj.connections);
}

function isMcuPart(type: string): boolean {
  const t = type.toLowerCase();
  return (
    t.startsWith("board-") ||
    t.startsWith("wokwi-esp32") ||
    t.startsWith("wokwi-stm32") ||
    t.startsWith("wokwi-arduino") ||
    t.startsWith("wokwi-pi-pico")
  );
}

function mapWokwiMcu(
  mcuPart: WokwiPart | undefined,
  warnings: string[],
): { model: string; clockHz: number; arch: "arm-cm" | "esp32" } {
  const t = mcuPart?.type.toLowerCase() ?? "";
  if (t.includes("esp32-c3")) {
    return { model: "esp32-c3", clockHz: 160_000_000, arch: "esp32" };
  }
  if (t.includes("h743") || t.includes("stm32h7")) {
    return { model: "stm32h743vit6", clockHz: 480_000_000, arch: "arm-cm" };
  }
  if (t.includes("l476") || t.includes("stm32l4")) {
    return { model: "stm32l476rgt6", clockHz: 80_000_000, arch: "arm-cm" };
  }
  if (t.includes("wb55") || t.includes("stm32wb")) {
    return { model: "stm32wb55rgv6", clockHz: 64_000_000, arch: "arm-cm" };
  }
  if (t.includes("g071") || t.includes("stm32g0")) {
    return { model: "stm32g071rbt6", clockHz: 64_000_000, arch: "arm-cm" };
  }
  if (t.includes("c031") || t.includes("stm32c0")) {
    return { model: "stm32c031c6t6", clockHz: 48_000_000, arch: "arm-cm" };
  }
  if (t.includes("f407") || t.includes("f401") || t.includes("f411") || t.includes("stm32f4")) {
    return { model: "stm32f407zet6", clockHz: 168_000_000, arch: "arm-cm" };
  }
  if (t.includes("bluepill") || t.includes("f103") || t.includes("stm32f1")) {
    return { model: "stm32f103c8t6", clockHz: 72_000_000, arch: "arm-cm" };
  }
  if (t.includes("f030") || t.includes("stm32f0")) {
    return { model: "stm32f030", clockHz: 48_000_000, arch: "arm-cm" };
  }
  if (mcuPart) {
    warnings.push(`Wokwi 开发板 '${mcuPart.type}' 暂未精确匹配，已回退映射到 esp32-c3`);
  } else {
    warnings.push("未检测到 Wokwi MCU 器件，默认使用 esp32-c3");
  }
  return { model: "esp32-c3", clockHz: 160_000_000, arch: "esp32" };
}

function normalizeMcuPin(rawPin: string, arch: "arm-cm" | "esp32"): PinName | null {
  const upper = rawPin.trim().toUpperCase();
  if (POWER_PINS.has(upper) || upper.startsWith("GND")) return null;
  if (arch === "arm-cm") {
    const m = /^(P[A-I](?:1[0-5]|[0-9]))$/.exec(upper);
    if (m) return m[1] as PinName;
    const alt = /^([A-I])(\d{1,2})$/.exec(upper);
    if (alt) {
      const n = Number.parseInt(alt[2], 10);
      if (n <= 15) return `P${alt[1]}${n}` as PinName;
    }
    return null;
  }
  const m = /^(?:GPIO|IO|D)?(\d{1,2})$/.exec(upper);
  if (m) {
    const n = Number.parseInt(m[1], 10);
    if (n <= 21) return `GPIO${n}` as PinName;
  }
  return null;
}

function portOfPin(pin: PinName): PortName | null {
  if (/^P[A-I]\d+$/.test(pin)) return pin.slice(0, 2) as PortName;
  return null;
}

function slugId(raw: string): string {
  const s = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || "wokwi-board";
}

/**
 * 解析 Wokwi `diagram.json` 并转换为 Pulse `board.json v2` 配置。
 * 自动处理限流电阻直通、电源轨过滤与高频外设映射。
 */
export function importWokwiDiagram(raw: unknown, fileName = "diagram.json"): BoardImportResult {
  if (!isWokwiDiagram(raw)) {
    throw new Error("非有效的 Wokwi diagram.json（缺少 parts 或 connections 数组）");
  }

  const warnings: string[] = [];
  const partById = new Map<string, WokwiPart>();
  const resistorIds = new Set<string>();
  let mcuPart: WokwiPart | undefined;

  for (const part of raw.parts) {
    if (!part || typeof part.id !== "string" || typeof part.type !== "string") continue;
    partById.set(part.id, part);
    if (part.type.toLowerCase() === "wokwi-resistor") {
      resistorIds.add(part.id);
    } else if (!mcuPart && isMcuPart(part.type)) {
      mcuPart = part;
    }
  }

  const { model, clockHz, arch } = mapWokwiMcu(mcuPart, warnings);
  const mcuId = mcuPart?.id;

  // 构建连接邻接表，并自动短接电阻 :1 <-> :2
  const adj = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    let sa = adj.get(a);
    if (!sa) {
      sa = new Set();
      adj.set(a, sa);
    }
    sa.add(b);
    let sb = adj.get(b);
    if (!sb) {
      sb = new Set();
      adj.set(b, sb);
    }
    sb.add(a);
  };

  for (const conn of raw.connections) {
    if (!Array.isArray(conn) || conn.length < 2) continue;
    const [a, b] = conn;
    if (typeof a === "string" && typeof b === "string") {
      link(a, b);
    }
  }
  for (const rid of resistorIds) {
    link(`${rid}:1`, `${rid}:2`);
  }

  /** 从某个外设端点 BFS 查找直连/经电阻连接的 MCU 引脚 */
  const resolveMcuPin = (partId: string, terminals: string[]): PinName | null => {
    if (!mcuId) return null;
    for (const term of terminals) {
      const start = `${partId}:${term}`;
      const visited = new Set<string>([start]);
      const queue = [start];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        const sep = cur.indexOf(":");
        if (sep > 0) {
          const cid = cur.slice(0, sep);
          const cpin = cur.slice(sep + 1);
          if (cid === mcuId) {
            const norm = normalizeMcuPin(cpin, arch);
            if (norm) return norm;
          }
        }
        const nexts = adj.get(cur);
        if (!nexts) continue;
        for (const nxt of nexts) {
          if (!visited.has(nxt)) {
            visited.add(nxt);
            queue.push(nxt);
          }
        }
      }
    }
    return null;
  };

  const defaultPin = (armPin: PinName, espPin: PinName): PinName =>
    arch === "arm-cm" ? armPin : espPin;

  const devices: DeviceConfig[] = [];
  const buses: BoardBusConfig[] = [];
  const buttons: Array<{ id: string; pin: PinName }> = [];
  const ledPins: Array<{ id: string; pin: PinName; color: string }> = [];

  let x = 24;
  let y = 28;
  const advance = (w: number, h: number) => {
    const pos = { x, y };
    x += w + 24;
    if (x + 200 > 860) {
      x = 24;
      y += h + 28;
    }
    return pos;
  };

  for (const part of raw.parts) {
    if (!part || part.id === mcuId || resistorIds.has(part.id)) continue;
    const t = part.type.toLowerCase();

    if (t === "wokwi-led") {
      const pin = resolveMcuPin(part.id, ["A", "C"]) ?? defaultPin("PA0", "GPIO2");
      ledPins.push({ id: part.id, pin, color: part.attrs?.color || "green" });
      continue;
    }
    if (t === "wokwi-pushbutton") {
      const pin =
        resolveMcuPin(part.id, ["1.l", "1.r", "2.l", "2.r", "1", "2"]) ??
        defaultPin("PA1", "GPIO9");
      buttons.push({ id: part.id, pin });
      continue;
    }
    if (t === "wokwi-rgb-led") {
      const pos = advance(150, 96);
      devices.push({
        id: slugId(part.id),
        type: "rgb-led",
        x: pos.x,
        y: pos.y,
        pins: {
          r: resolveMcuPin(part.id, ["R"]) ?? defaultPin("PA0", "GPIO2"),
          g: resolveMcuPin(part.id, ["G"]) ?? defaultPin("PA1", "GPIO3"),
          b: resolveMcuPin(part.id, ["B"]) ?? defaultPin("PA2", "GPIO4"),
        },
        props: { commonAnode: part.attrs?.common === "anode" },
      });
      continue;
    }
    if (t === "wokwi-slide-potentiometer" || t === "wokwi-potentiometer") {
      const pos = advance(160, 72);
      devices.push({
        id: slugId(part.id),
        type: "adc-pot",
        x: pos.x,
        y: pos.y,
        pins: {
          pin: resolveMcuPin(part.id, ["SIG", "OUT"]) ?? defaultPin("PA0", "GPIO0"),
        },
        props: { label: part.id, initialMv: 1650 },
      });
      continue;
    }
    if (t === "wokwi-ssd1306") {
      const scl = resolveMcuPin(part.id, ["SCL"]) ?? defaultPin("PB6", "GPIO6");
      const sda = resolveMcuPin(part.id, ["SDA"]) ?? defaultPin("PB7", "GPIO5");
      buses.push({ id: slugId(`${part.id}-i2c`), kind: "i2c", scl, sda });
      const pos = advance(220, 120);
      devices.push({
        id: slugId(part.id),
        type: "oled-ssd1306",
        x: pos.x,
        y: pos.y,
        pins: { scl, sda },
        props: { i2cAddr: 0x3c },
      });
      continue;
    }
    if (t === "wokwi-lcd1602") {
      const pos = advance(240, 96);
      devices.push({
        id: slugId(part.id),
        type: "lcd1602",
        x: pos.x,
        y: pos.y,
        pins: {
          data: (arch === "arm-cm" ? "PB" : "P0") as PortName,
          rs: resolveMcuPin(part.id, ["RS"]) ?? defaultPin("PA0", "GPIO4"),
          rw: resolveMcuPin(part.id, ["RW"]) ?? defaultPin("PA1", "GPIO5"),
          e: resolveMcuPin(part.id, ["E"]) ?? defaultPin("PA2", "GPIO6"),
        },
        props: { bitMode: 4, cgram: true },
      });
      continue;
    }
    if (t === "wokwi-servo") {
      const pos = advance(160, 110);
      devices.push({
        id: slugId(part.id),
        type: "servo-sg90",
        x: pos.x,
        y: pos.y,
        pins: { pwm: resolveMcuPin(part.id, ["PWM"]) ?? defaultPin("PA8", "GPIO10") },
      });
      continue;
    }
    if (t === "wokwi-neopixel" || t === "wokwi-neopixel-matrix" || t === "wokwi-led-ring") {
      const pos = advance(200, 72);
      const count = Number.parseInt(part.attrs?.pixels || part.attrs?.rows || "8", 10);
      devices.push({
        id: slugId(part.id),
        type: "ws2812-strip",
        x: pos.x,
        y: pos.y,
        pins: { din: resolveMcuPin(part.id, ["DIN", "IN"]) ?? defaultPin("PA7", "GPIO8") },
        props: { count: Number.isFinite(count) && count > 0 ? Math.min(64, count) : 8 },
      });
      continue;
    }
    if (t === "wokwi-buzzer") {
      const pos = advance(110, 74);
      devices.push({
        id: slugId(part.id),
        type: "buzzer",
        x: pos.x,
        y: pos.y,
        pins: { pin: resolveMcuPin(part.id, ["2", "1"]) ?? defaultPin("PA2", "GPIO3") },
        props: { type: "passive" },
      });
      continue;
    }
    if (t === "wokwi-ili9341") {
      const sck = resolveMcuPin(part.id, ["SCK"]) ?? defaultPin("PA5", "GPIO4");
      const mosi = resolveMcuPin(part.id, ["MOSI"]) ?? defaultPin("PA7", "GPIO6");
      const dc = resolveMcuPin(part.id, ["D/C", "DC"]) ?? defaultPin("PA3", "GPIO2");
      const cs = resolveMcuPin(part.id, ["CS"]) ?? undefined;
      const rst = resolveMcuPin(part.id, ["RST"]) ?? undefined;
      buses.push({ id: slugId(`${part.id}-spi`), kind: "spi", sck, mosi, cs });
      const pos = advance(240, 260);
      devices.push({
        id: slugId(part.id),
        type: "tft-lcd",
        x: pos.x,
        y: pos.y,
        pins: { sck, mosi, dc, cs, rst },
        props: { controller: "ili9341", width: 240, height: 320, spiChannel: arch === "esp32" ? 2 : 1 },
      });
      continue;
    }
    if (t === "wokwi-ds18b20") {
      const pos = advance(150, 74);
      devices.push({
        id: slugId(part.id),
        type: "ds18b20",
        x: pos.x,
        y: pos.y,
        pins: { dq: resolveMcuPin(part.id, ["DQ"]) ?? defaultPin("PA4", "GPIO4") },
      });
      continue;
    }
    if (t === "wokwi-membrane-keypad") {
      const pos = advance(190, 190);
      devices.push({
        id: slugId(part.id),
        type: "matrix-keypad",
        x: pos.x,
        y: pos.y,
        pins: { port: (arch === "arm-cm" ? "PB" : "P1") as PortName },
      });
      continue;
    }
    if (t === "wokwi-dip-switch-8") {
      const basePort = arch === "arm-cm" ? "PB" : "GPIO";
      const swPins: PinName[] = Array.from({ length: 8 }, (_, idx) =>
        (arch === "arm-cm" ? `${basePort}${idx}` : `${basePort}${idx}`) as PinName,
      );
      const pos = advance(210, 72);
      devices.push({
        id: slugId(part.id),
        type: "dip-switch",
        x: pos.x,
        y: pos.y,
        pins: { switches: swPins },
      });
      continue;
    }
    if (t === "wokwi-ky-040") {
      const pos = advance(150, 110);
      devices.push({
        id: slugId(part.id),
        type: "rotary-encoder",
        x: pos.x,
        y: pos.y,
        pins: {
          a: resolveMcuPin(part.id, ["CLK"]) ?? defaultPin("PA0", "GPIO4"),
          b: resolveMcuPin(part.id, ["DT"]) ?? defaultPin("PA1", "GPIO5"),
          sw: resolveMcuPin(part.id, ["SW"]) ?? defaultPin("PA2", "GPIO6"),
        },
      });
      continue;
    }

    warnings.push(`未支持的 Wokwi 器件: ${part.id} (${part.type})`);
  }

  // 如果正好是 red/yellow/green 三颗 LED，自动合成为 traffic-light
  if (ledPins.length === 3) {
    const r = ledPins.find((l) => l.color.toLowerCase().includes("red"));
    const yl = ledPins.find((l) => l.color.toLowerCase().includes("yellow"));
    const g = ledPins.find((l) => l.color.toLowerCase().includes("green"));
    if (r && yl && g) {
      const pos = advance(120, 140);
      devices.push({
        id: "wokwi-traffic-light",
        type: "traffic-light",
        x: pos.x,
        y: pos.y,
        pins: { red: r.pin, yellow: yl.pin, green: g.pin },
      });
    } else {
      const port = portOfPin(ledPins[0].pin) ?? (arch === "arm-cm" ? "PA" : "P1");
      const pos = advance(230, 72);
      devices.push({
        id: "wokwi-leds",
        type: "led-array",
        x: pos.x,
        y: pos.y,
        pins: { port },
      });
    }
  } else if (ledPins.length > 0) {
    const grouped = new Map<PortName, string>();
    for (const l of ledPins) {
      const port = portOfPin(l.pin) ?? (arch === "arm-cm" ? "PA" : "P1");
      if (!grouped.has(port)) grouped.set(port, l.color);
    }
    for (const [port, color] of grouped.entries()) {
      const pos = advance(230, 72);
      devices.push({
        id: `leds-${port.toLowerCase()}`,
        type: "led-array",
        x: pos.x,
        y: pos.y,
        pins: { port },
        props: { activeLow: false, color },
      });
    }
  }

  if (buttons.length > 0) {
    const pos = advance(Math.max(150, Math.min(340, buttons.length * 52)), 76);
    devices.push({
      id: "wokwi-buttons",
      type: "push-buttons",
      x: pos.x,
      y: pos.y,
      pins: { buttons: buttons.map((b) => b.pin) },
      props: { labels: buttons.map((b) => b.id), activeLow: true },
    });
  }

  const baseName = fileName.replace(/\.json$/i, "");
  const board: BoardConfig = {
    version: "2.0",
    id: slugId(baseName),
    name: `Wokwi: ${baseName}`,
    mcu: {
      model,
      clockHz,
      clockMode: "1T",
    },
    canvas: {
      width: 880,
      height: Math.max(520, y + 160),
    },
    buses: buses.length > 0 ? buses : undefined,
    devices,
  };

  return {
    board,
    warnings,
    summary: {
      source: "wokwi-diagram",
      mcuModel: model,
      deviceCount: devices.length,
      busCount: buses.length,
    },
  };
}
