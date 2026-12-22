import type {
  BoardBusConfig,
  BoardConfig,
  DeviceConfig,
  PinName,
  PortName,
  Stm32PinName,
  Stm32PortName,
} from "../schema";

export interface BoardImportResult {
  board: BoardConfig;
  warnings: string[];
  summary: {
    source: "cubemx-ioc" | "wokwi-diagram";
    mcuModel: string;
    deviceCount: number;
    busCount: number;
  };
}

interface PinEntry {
  pin: Stm32PinName;
  port: Stm32PortName;
  bit: number;
  signal: string;
  label?: string;
}

const STM32_PIN_RE = /^(P[A-I](?:1[0-5]|[0-9]))(?:[-_].*)?$/;

function mapCubeMxMcu(rawName: string, warnings: string[]): { model: string; clockHz: number } {
  const upper = rawName.trim().toUpperCase();
  if (upper.includes("STM32H7") || upper.includes("H743")) {
    return { model: "stm32h743vit6", clockHz: 480_000_000 };
  }
  if (upper.includes("STM32L4") || upper.includes("L476")) {
    return { model: "stm32l476rgt6", clockHz: 80_000_000 };
  }
  if (upper.includes("STM32WB") || upper.includes("WB55")) {
    return { model: "stm32wb55rgv6", clockHz: 64_000_000 };
  }
  if (upper.includes("STM32G0") || upper.includes("G071")) {
    return { model: "stm32g071rbt6", clockHz: 64_000_000 };
  }
  if (upper.includes("STM32C0") || upper.includes("C031")) {
    return { model: "stm32c031c6t6", clockHz: 48_000_000 };
  }
  if (upper.includes("STM32F4") || upper.includes("F407") || upper.includes("F401") || upper.includes("F411")) {
    return { model: "stm32f407zet6", clockHz: 168_000_000 };
  }
  if (upper.includes("STM32F1") || upper.includes("F103")) {
    return { model: "stm32f103c8t6", clockHz: 72_000_000 };
  }
  if (upper.includes("STM32F0") || upper.includes("F030")) {
    return { model: "stm32f030", clockHz: 48_000_000 };
  }
  if (upper) {
    warnings.push(`MCU '${rawName}' 无精确内置档案，已近似映射到 stm32f030`);
  }
  return { model: "stm32f030", clockHz: 48_000_000 };
}

function slugId(raw: string): string {
  const s = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || "cubemx-board";
}

function parsePinKey(raw: string): { pin: Stm32PinName; port: Stm32PortName; bit: number } | null {
  const m = STM32_PIN_RE.exec(raw.trim().toUpperCase());
  if (!m) return null;
  const pin = m[1] as Stm32PinName;
  const port = pin.slice(0, 2) as Stm32PortName;
  const bit = Number.parseInt(pin.slice(2), 10);
  return { pin, port, bit };
}

/**
 * 解析 STM32CubeMX `.ioc` 配置文件并转换为 Pulse `board.json v2` 配置。
 */
export function importCubeMxIoc(iocText: string, fileName = "cubemx.ioc"): BoardImportResult {
  const kv = new Map<string, string>();
  for (const rawLine of iocText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    kv.set(key, val);
  }

  const warnings: string[] = [];
  const mcuRaw = kv.get("Mcu.UserName") || kv.get("Mcu.Name") || kv.get("Mcu.Family") || "";
  const { model, clockHz: defaultClock } = mapCubeMxMcu(mcuRaw, warnings);

  const hseRaw = kv.get("RCC.HSE_VALUE");
  const sysClkRaw = kv.get("RCC.SYSCLKFreq_VALUE") || kv.get("RCC.CortexFreq_Value");
  const parsedClk = Number.parseInt(sysClkRaw || hseRaw || "", 10);
  const clockHz = Number.isFinite(parsedClk) && parsedClk >= 100_000 ? parsedClk : defaultClock;

  const pinMap = new Map<Stm32PinName, PinEntry>();
  for (const [key, val] of kv.entries()) {
    const dot = key.lastIndexOf(".");
    if (dot <= 0) continue;
    const pinPart = key.slice(0, dot);
    const prop = key.slice(dot + 1);
    if (prop !== "Signal" && prop !== "GPIO_Label") continue;

    const parsed = parsePinKey(pinPart);
    if (!parsed) {
      if (prop === "Signal" && /^P[A-Z]/.test(pinPart)) {
        warnings.push(`跳过无法识别的引脚键: ${pinPart}`);
      }
      continue;
    }
    const existing = pinMap.get(parsed.pin) ?? {
      ...parsed,
      signal: "",
    };
    if (prop === "Signal") {
      existing.signal = val;
    } else if (prop === "GPIO_Label") {
      existing.label = val;
    }
    pinMap.set(parsed.pin, existing);
  }

  const outByPort = new Map<Stm32PortName, PinEntry[]>();
  const inputs: PinEntry[] = [];
  const adcs: PinEntry[] = [];
  const i2cMap = new Map<string, { scl?: PinName; sda?: PinName }>();
  const spiMap = new Map<string, { sck?: PinName; mosi?: PinName; miso?: PinName; cs?: PinName }>();
  const uartMap = new Map<string, { tx?: PinName; rx?: PinName }>();

  const entries = Array.from(pinMap.values()).sort((a, b) =>
    a.port !== b.port ? a.port.localeCompare(b.port) : a.bit - b.bit,
  );

  for (const entry of entries) {
    const sig = entry.signal.trim();
    if (!sig) continue;
    const upperSig = sig.toUpperCase();

    if (upperSig === "GPIO_OUTPUT") {
      const list = outByPort.get(entry.port) ?? [];
      list.push(entry);
      outByPort.set(entry.port, list);
      continue;
    }
    if (upperSig === "GPIO_INPUT" || upperSig.startsWith("GPIO_EXTI")) {
      inputs.push(entry);
      continue;
    }
    if (/^ADC\d*_IN\d+/.test(upperSig)) {
      adcs.push(entry);
      continue;
    }
    const i2cM = /^(I2C\d+)_(SCL|SDA)$/.exec(upperSig);
    if (i2cM) {
      const bus = i2cMap.get(i2cM[1]) ?? {};
      if (i2cM[2] === "SCL") bus.scl = entry.pin;
      else bus.sda = entry.pin;
      i2cMap.set(i2cM[1], bus);
      continue;
    }
    const spiM = /^(SPI\d+)_(SCK|MOSI|MISO|NSS)$/.exec(upperSig);
    if (spiM) {
      const bus = spiMap.get(spiM[1]) ?? {};
      if (spiM[2] === "SCK") bus.sck = entry.pin;
      else if (spiM[2] === "MOSI") bus.mosi = entry.pin;
      else if (spiM[2] === "MISO") bus.miso = entry.pin;
      else bus.cs = entry.pin;
      spiMap.set(spiM[1], bus);
      continue;
    }
    const uartM = /^(L?U(?:S)?ART\d+)_(TX|RX)$/.exec(upperSig);
    if (uartM) {
      const bus = uartMap.get(uartM[1]) ?? {};
      if (uartM[2] === "TX") bus.tx = entry.pin;
      else bus.rx = entry.pin;
      uartMap.set(uartM[1], bus);
      continue;
    }
    if (!upperSig.startsWith("RCC_") && !upperSig.startsWith("SYS_")) {
      warnings.push(`未映射信号 ${entry.pin}=${sig}`);
    }
  }

  const buses: BoardBusConfig[] = [];
  for (const [id, b] of i2cMap.entries()) {
    buses.push({ id: id.toLowerCase(), kind: "i2c", scl: b.scl, sda: b.sda });
  }
  for (const [id, b] of spiMap.entries()) {
    buses.push({ id: id.toLowerCase(), kind: "spi", sck: b.sck, mosi: b.mosi, miso: b.miso, cs: b.cs });
  }
  for (const [id, b] of uartMap.entries()) {
    buses.push({ id: id.toLowerCase(), kind: "uart", tx: b.tx, rx: b.rx });
  }

  const devices: DeviceConfig[] = [];
  let x = 24;
  let y = 28;
  const maxWidth = 840;
  const advance = (w: number, h: number) => {
    const pos = { x, y };
    x += w + 24;
    if (x + 200 > maxWidth) {
      x = 24;
      y += h + 28;
    }
    return pos;
  };

  for (const [port] of outByPort.entries()) {
    const pos = advance(230, 74);
    devices.push({
      id: `leds-${port.toLowerCase()}`,
      type: "led-array",
      x: pos.x,
      y: pos.y,
      pins: { port: port as PortName },
      props: { activeLow: false, color: "#22c55e" },
    });
  }

  if (inputs.length > 0) {
    const pos = advance(Math.max(160, Math.min(340, inputs.length * 52)), 76);
    devices.push({
      id: "ioc-buttons",
      type: "push-buttons",
      x: pos.x,
      y: pos.y,
      pins: { buttons: inputs.map((e) => e.pin) },
      props: {
        labels: inputs.map((e) => e.label || e.pin),
        activeLow: true,
      },
    });
  }

  for (const adc of adcs) {
    const pos = advance(160, 72);
    devices.push({
      id: slugId(adc.label || `adc-${adc.pin}`),
      type: "adc-pot",
      x: pos.x,
      y: pos.y,
      pins: { pin: adc.pin },
      props: {
        label: adc.label || adc.signal,
        initialMv: 1650,
      },
    });
  }

  const baseName = fileName.replace(/\.ioc$/i, "");
  const board: BoardConfig = {
    version: "2.0",
    id: slugId(baseName),
    name: `${baseName} (${mcuRaw || model})`,
    mcu: {
      model,
      clockHz,
      clockMode: "1T",
    },
    canvas: {
      width: 880,
      height: Math.max(520, y + 140),
    },
    buses: buses.length > 0 ? buses : undefined,
    devices,
  };

  return {
    board,
    warnings,
    summary: {
      source: "cubemx-ioc",
      mcuModel: model,
      deviceCount: devices.length,
      busCount: buses.length,
    },
  };
}
