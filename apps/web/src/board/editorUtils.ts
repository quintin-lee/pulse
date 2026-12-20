import {
  namedDevicePins,
  parsePin,
  type BoardConfig,
  type DeviceConfig,
  type PinName,
} from "./schema";

/** 轻量计算画布内存在引脚/端口共享冲突或重复 ID 的外设下标集合 */
export function computeConflictIndices(devices: DeviceConfig[]): Set<number> {
  const conflicted = new Set<number>();
  const pinUsers = new Map<string, number[]>();
  const idUsers = new Map<string, number[]>();

  const track = (key: string, idx: number) => {
    const arr = pinUsers.get(key) ?? [];
    arr.push(idx);
    pinUsers.set(key, arr);
  };

  devices.forEach((dev, idx) => {
    const ids = idUsers.get(dev.id) ?? [];
    ids.push(idx);
    idUsers.set(dev.id, ids);

    if (dev.type === "led-array" || dev.type === "matrix-keypad") {
      track(`port:${dev.pins.port}`, idx);
    } else if (dev.type === "seven-seg-4") {
      track(`port:${dev.pins.segments}`, idx);
      const pm = /^(P[0-3])\./.exec(dev.pins.digits);
      if (pm) track(`port:${pm[1]}`, idx);
    } else if (dev.type === "lcd1602") {
      track(`port:${dev.pins.data}`, idx);
      track(`pin:${dev.pins.rs}`, idx);
      track(`pin:${dev.pins.rw}`, idx);
      track(`pin:${dev.pins.e}`, idx);
    } else if (dev.type === "led-matrix-8x8") {
      track(`port:${dev.pins.rows}`, idx);
      track(`port:${dev.pins.cols}`, idx);
    } else if (dev.type === "push-buttons") {
      for (const p of dev.pins.buttons) track(`pin:${p}`, idx);
    } else if (dev.type === "dip-switch") {
      for (const p of dev.pins.switches) track(`pin:${p}`, idx);
    } else if (dev.type === "tft-lcd") {
      if (dev.pins.dc) track(`pin:${dev.pins.dc}`, idx);
      if (dev.pins.cs) track(`pin:${dev.pins.cs}`, idx);
      if (dev.pins.rst) track(`pin:${dev.pins.rst}`, idx);
      if (dev.pins.bl) track(`pin:${dev.pins.bl}`, idx);
    } else {
      for (const [, p] of namedDevicePins(dev)) track(`pin:${p}`, idx);
    }
  });

  for (const users of pinUsers.values()) {
    if (users.length > 1) users.forEach((i) => conflicted.add(i));
  }
  for (const users of idUsers.values()) {
    if (users.length > 1) users.forEach((i) => conflicted.add(i));
  }
  return conflicted;
}

/** 解析逗号/空白分隔的多架构引脚列表（8051 / STM32 / ESP32） */
export function parsePinList(raw: string): { valid: PinName[]; invalid: string[] } {
  const valid: PinName[] = [];
  const invalid: string[] = [];
  for (const token of raw.split(/[,，\s]+/)) {
    const t = token.trim();
    if (!t) continue;
    try {
      const parsed = parsePin(t);
      valid.push(parsed.canonical as PinName);
    } catch {
      invalid.push(t);
    }
  }
  return { valid, invalid };
}

/** 根据画布宽度与外设尺寸自动流式排列外设 */
export function autoArrangeDevices(
  cfg: BoardConfig,
  getSize: (dev: DeviceConfig) => { w: number; h: number },
): BoardConfig {
  const pad = 16;
  const gap = 16;
  const maxW = Math.max(320, cfg.canvas.width);
  let cursorX = pad;
  let cursorY = pad;
  let rowH = 0;

  const arranged = cfg.devices.map((dev) => {
    const { w, h } = getSize(dev);
    if (cursorX > pad && cursorX + w + pad > maxW) {
      cursorX = pad;
      cursorY += rowH + gap;
      rowH = 0;
    }
    const next = { ...dev, x: cursorX, y: cursorY };
    cursorX += w + gap;
    rowH = Math.max(rowH, h);
    return next;
  });

  const neededH = Math.max(cfg.canvas.height, cursorY + rowH + pad);
  return {
    ...cfg,
    canvas: { ...cfg.canvas, height: Math.min(1200, Math.ceil(neededH / 16) * 16) },
    devices: arranged,
  };
}
