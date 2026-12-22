import {
  registerPeripheralPlugin,
  type PluginVirtualDevice,
  type RegisteredPeripheralPlugin,
} from "./pluginSystem";

export interface WokwiChipControl {
  id: string;
  label: string;
  type: "range" | "checkbox";
  min?: number;
  max?: number;
  step?: number;
}

export interface WokwiChipManifest {
  name: string;
  author?: string;
  pins: string[];
  controls?: WokwiChipControl[];
}

interface PinWatchEntry {
  edge: number; // 1=RISING, 2=FALLING, 3=BOTH
  callbackIdx: number;
  userData: number;
}

interface TimerEntry {
  id: number;
  callbackIdx: number;
  userData: number;
  periodNanos: bigint;
  nextFireNanos: bigint;
  repeat: boolean;
  active: boolean;
}

interface I2cEntry {
  addr: number;
  connectIdx: number;
  readIdx: number;
  writeIdx: number;
  disconnectIdx: number;
  userData: number;
}

interface SpiEntry {
  csPin: number;
  doneIdx: number;
  userData: number;
}

interface UartEntry {
  rxDataIdx: number;
  writeDoneIdx: number;
  userData: number;
}

const PIN_INPUT = 0;
const PIN_OUTPUT = 1;
const PIN_INPUT_PULLUP = 2;

const EDGE_RISING = 1;
const EDGE_FALLING = 2;
const EDGE_BOTH = 3;

function readCStr(memory: WebAssembly.Memory, ptr: number, maxLen = 1024): string {
  const bytes = new Uint8Array(memory.buffer);
  if (ptr <= 0 || ptr >= bytes.length) return "";
  let end = ptr;
  const limit = Math.min(bytes.length, ptr + maxLen);
  while (end < limit && bytes[end] !== 0) end++;
  return new TextDecoder().decode(bytes.subarray(ptr, end));
}

function readU32(memory: WebAssembly.Memory, ptr: number): number {
  if (ptr < 0 || ptr + 4 > memory.buffer.byteLength) return 0;
  return new DataView(memory.buffer).getUint32(ptr, true);
}

/**
 * Wokwi Custom Chips API v1 零依赖浏览器/Node 运行时垫片。
 * 使用原生 `WebAssembly.instantiate` 托管标准 C/Rust 编译的 `.wasm` 芯片插件。
 */
export class WokwiChipInstance {
  public readonly manifest: WokwiChipManifest;
  private memory: WebAssembly.Memory | null = null;
  private table: WebAssembly.Table | null = null;
  private nextPinId = 1;
  private nextTimerId = 1;
  private nextAttrId = 1;
  private pinIds = new Map<string, number>();
  private pinNames = new Map<number, string>();
  private pinModes = new Map<number, number>();
  private pinValues = new Map<number, boolean>();
  private pinWatches = new Map<number, PinWatchEntry>();
  private timers = new Map<number, TimerEntry>();
  private attrsByName = new Map<string, number>();
  private attrsById = new Map<number, number>();
  private initialAttrs = new Map<string, number>();
  private i2cDevs: I2cEntry[] = [];
  private spiDevs: SpiEntry[] = [];
  private uartDevs: UartEntry[] = [];
  private simNanos = 0n;
  private debugLogs: string[] = [];

  private constructor(manifest: WokwiChipManifest, initialAttrs?: Record<string, number>) {
    this.manifest = manifest;
    if (initialAttrs) {
      for (const [k, v] of Object.entries(initialAttrs)) {
        this.initialAttrs.set(k, v);
      }
    }
  }

  static async instantiate(
    manifest: WokwiChipManifest,
    wasmBytes: Uint8Array | ArrayBuffer,
    initialAttrs?: Record<string, number>,
  ): Promise<WokwiChipInstance> {
    const inst = new WokwiChipInstance(manifest, initialAttrs);
    const bytes = wasmBytes instanceof Uint8Array ? wasmBytes : new Uint8Array(wasmBytes);
    const source = new Uint8Array(bytes.byteLength);
    source.set(bytes);

    const env: WebAssembly.ModuleImports = {
      pin_init: (namePtr: number, mode: number) => inst.apiPinInit(namePtr, mode),
      pin_mode: (pin: number, mode: number) => inst.apiPinMode(pin, mode),
      pin_read: (pin: number) => (inst.pinValues.get(pin) ? 1 : 0),
      pin_write: (pin: number, value: number) => {
        inst.pinValues.set(pin, value !== 0);
      },
      pin_watch: (pin: number, cfgPtr: number) => inst.apiPinWatch(pin, cfgPtr),
      pin_watch_stop: (pin: number) => {
        inst.pinWatches.delete(pin);
      },
      timer_init: (cfgPtr: number) => inst.apiTimerInit(cfgPtr),
      timer_start: (timerId: number, micros: bigint | number, repeat: number) =>
        inst.apiTimerStart(timerId, micros, repeat !== 0),
      timer_start_ns: (timerId: number, nanos: bigint | number, repeat: number) =>
        inst.apiTimerStartNs(timerId, nanos, repeat !== 0),
      timer_stop: (timerId: number) => {
        const t = inst.timers.get(timerId);
        if (t) t.active = false;
      },
      get_sim_nanos: () => inst.simNanos,
      attr_init: (namePtr: number, defaultVal: number) => inst.apiAttrInit(namePtr, defaultVal),
      attr_read: (attrId: number) => Math.trunc(inst.attrsById.get(attrId) ?? 0),
      attr_read_float: (attrId: number) => inst.attrsById.get(attrId) ?? 0,
      i2c_init: (cfgPtr: number) => inst.apiI2cInit(cfgPtr),
      spi_init: (cfgPtr: number) => inst.apiSpiInit(cfgPtr),
      spi_start: () => {},
      spi_stop: () => {},
      uart_init: (cfgPtr: number) => inst.apiUartInit(cfgPtr),
      uart_write: () => 0,
      debug_print: (msgPtr: number) => {
        if (!inst.memory) return;
        const msg = readCStr(inst.memory, msgPtr);
        if (inst.debugLogs.length < 64) inst.debugLogs.push(msg);
      },
    };

    const { instance } = await WebAssembly.instantiate(source.buffer, { env });
    const exp = instance.exports;
    if (exp.memory instanceof WebAssembly.Memory) {
      inst.memory = exp.memory;
    }
    if (exp.__indirect_function_table instanceof WebAssembly.Table) {
      inst.table = exp.__indirect_function_table;
    } else if (exp.table instanceof WebAssembly.Table) {
      inst.table = exp.table;
    }
    if (typeof exp.chip_init === "function") {
      (exp.chip_init as () => void)();
    }
    return inst;
  }

  private callFn(idx: number, ...args: number[]): number {
    if (!this.table || idx <= 0) return 0;
    const fn = this.table.get(idx);
    if (typeof fn !== "function") return 0;
    const ret = (fn as (...a: number[]) => unknown)(...args);
    return typeof ret === "number" ? ret : 0;
  }

  private apiPinInit(namePtr: number, mode: number): number {
    const name = this.memory ? readCStr(this.memory, namePtr) : `PIN${this.nextPinId}`;
    const existing = this.pinIds.get(name);
    if (existing !== undefined) {
      this.apiPinMode(existing, mode);
      return existing;
    }
    const id = this.nextPinId++;
    this.pinIds.set(name, id);
    this.pinNames.set(id, name);
    this.pinModes.set(id, mode);
    this.pinValues.set(id, mode === PIN_INPUT_PULLUP);
    return id;
  }

  private apiPinMode(pin: number, mode: number): void {
    this.pinModes.set(pin, mode);
    if (mode === PIN_INPUT_PULLUP && !this.pinValues.has(pin)) {
      this.pinValues.set(pin, true);
    }
  }

  private apiPinWatch(pin: number, cfgPtr: number): number {
    if (!this.memory) return 0;
    // Wokwi pin_watch_config_t: { user_data: u32, edge: u32, pin_change: u32 }
    const userData = readU32(this.memory, cfgPtr);
    const edge = readU32(this.memory, cfgPtr + 4);
    const callbackIdx = readU32(this.memory, cfgPtr + 8);
    this.pinWatches.set(pin, { edge, callbackIdx, userData });
    return 1;
  }

  private apiTimerInit(cfgPtr: number): number {
    if (!this.memory) return 0;
    // timer_config_t: { user_data: u32, timer_event: u32 }
    const userData = readU32(this.memory, cfgPtr);
    const callbackIdx = readU32(this.memory, cfgPtr + 4);
    const id = this.nextTimerId++;
    this.timers.set(id, {
      id,
      callbackIdx,
      userData,
      periodNanos: 0n,
      nextFireNanos: 0n,
      repeat: false,
      active: false,
    });
    return id;
  }

  private apiTimerStart(timerId: number, micros: bigint | number, repeat: boolean): void {
    const us = typeof micros === "bigint" ? micros : BigInt(Math.max(0, Math.round(micros)));
    this.apiTimerStartNs(timerId, us * 1000n, repeat);
  }

  private apiTimerStartNs(timerId: number, nanos: bigint | number, repeat: boolean): void {
    const t = this.timers.get(timerId);
    if (!t) return;
    const ns = typeof nanos === "bigint" ? nanos : BigInt(Math.max(0, Math.round(nanos)));
    t.periodNanos = ns;
    t.nextFireNanos = this.simNanos + ns;
    t.repeat = repeat;
    t.active = true;
  }

  private apiAttrInit(namePtr: number, defaultVal: number): number {
    const name = this.memory ? readCStr(this.memory, namePtr) : `attr_${this.nextAttrId}`;
    const existing = this.attrsByName.get(name);
    if (existing !== undefined) return existing;
    const id = this.nextAttrId++;
    this.attrsByName.set(name, id);
    const initial = this.initialAttrs.get(name);
    this.attrsById.set(id, initial !== undefined ? initial : defaultVal);
    return id;
  }

  private apiI2cInit(cfgPtr: number): number {
    if (!this.memory) return 0;
    const entry: I2cEntry = {
      userData: readU32(this.memory, cfgPtr),
      addr: readU32(this.memory, cfgPtr + 4) & 0x7f,
      connectIdx: readU32(this.memory, cfgPtr + 16),
      readIdx: readU32(this.memory, cfgPtr + 20),
      writeIdx: readU32(this.memory, cfgPtr + 24),
      disconnectIdx: readU32(this.memory, cfgPtr + 28),
    };
    this.i2cDevs.push(entry);
    return this.i2cDevs.length;
  }

  private apiSpiInit(cfgPtr: number): number {
    if (!this.memory) return 0;
    const entry: SpiEntry = {
      userData: readU32(this.memory, cfgPtr),
      csPin: readU32(this.memory, cfgPtr + 12),
      doneIdx: readU32(this.memory, cfgPtr + 20),
    };
    this.spiDevs.push(entry);
    return this.spiDevs.length;
  }

  private apiUartInit(cfgPtr: number): number {
    if (!this.memory) return 0;
    const entry: UartEntry = {
      userData: readU32(this.memory, cfgPtr),
      rxDataIdx: readU32(this.memory, cfgPtr + 16),
      writeDoneIdx: readU32(this.memory, cfgPtr + 20),
    };
    this.uartDevs.push(entry);
    return this.uartDevs.length;
  }

  public setExternalPin(name: string, high: boolean): void {
    const id = this.pinIds.get(name);
    if (id === undefined) return;
    const prev = this.pinValues.get(id) ?? false;
    this.pinValues.set(id, high);
    if (prev === high) return;
    const watch = this.pinWatches.get(id);
    if (!watch) return;
    const matched =
      watch.edge === EDGE_BOTH ||
      (watch.edge === EDGE_RISING && !prev && high) ||
      (watch.edge === EDGE_FALLING && prev && !high);
    if (matched) {
      this.callFn(watch.callbackIdx, watch.userData, id, high ? 1 : 0);
    }
  }

  public getPinValue(name: string): boolean {
    const id = this.pinIds.get(name);
    return id !== undefined ? (this.pinValues.get(id) ?? false) : false;
  }

  public getOutputPins(): Array<{ name: string; high: boolean }> {
    const out: Array<{ name: string; high: boolean }> = [];
    for (const [id, name] of this.pinNames.entries()) {
      const mode = this.pinModes.get(id) ?? PIN_INPUT;
      if (mode === PIN_OUTPUT) {
        out.push({ name, high: this.pinValues.get(id) ?? false });
      }
    }
    return out;
  }

  public advanceNanos(dtNanos: bigint | number): void {
    const dt = typeof dtNanos === "bigint" ? dtNanos : BigInt(Math.max(0, Math.round(dtNanos)));
    const target = this.simNanos + dt;
    let guard = 0;
    while (guard < 256) {
      let earliest: TimerEntry | null = null;
      for (const t of this.timers.values()) {
        if (!t.active || t.nextFireNanos > target) continue;
        if (!earliest || t.nextFireNanos < earliest.nextFireNanos) {
          earliest = t;
        }
      }
      if (!earliest) break;
      this.simNanos = earliest.nextFireNanos;
      if (earliest.repeat && earliest.periodNanos > 0n) {
        earliest.nextFireNanos += earliest.periodNanos;
      } else {
        earliest.active = false;
      }
      this.callFn(earliest.callbackIdx, earliest.userData);
      guard++;
    }
    this.simNanos = target;
  }

  public setAttr(name: string, value: number): void {
    this.initialAttrs.set(name, value);
    const id = this.attrsByName.get(name);
    if (id !== undefined) {
      this.attrsById.set(id, value);
    }
  }

  public i2cTransfer(addr: number, isRead: boolean, writeByte?: number): number | null {
    const dev = this.i2cDevs.find((d) => d.addr === (addr & 0x7f));
    if (!dev) return null;
    if (dev.connectIdx > 0) this.callFn(dev.connectIdx, dev.userData, addr & 0x7f, isRead ? 1 : 0);
    const ret = isRead
      ? this.callFn(dev.readIdx, dev.userData) & 0xff
      : this.callFn(dev.writeIdx, dev.userData, (writeByte ?? 0) & 0xff);
    if (dev.disconnectIdx > 0) this.callFn(dev.disconnectIdx, dev.userData);
    return isRead ? ret : null;
  }

  public getDebugLogs(): readonly string[] {
    return this.debugLogs;
  }

  public getSimNanos(): bigint {
    return this.simNanos;
  }
}

function slugId(raw: string): string {
  const s = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `wokwi-${s || "chip"}`;
}

/**
 * 将 Wokwi Custom Chip (`chip.json` + `.wasm`) 注册为 Pulse Web 外设插件。
 */
export async function registerWokwiChipPlugin(
  manifest: WokwiChipManifest,
  wasmBytes: Uint8Array | ArrayBuffer,
  filename?: string,
): Promise<RegisteredPeripheralPlugin> {
  const chip = await WokwiChipInstance.instantiate(manifest, wasmBytes);
  const id = slugId(manifest.name);
  const pinSpecs = manifest.pins.slice(0, 8).map((p, idx) => ({
    key: p,
    label: p,
    kind: "pin" as const,
    default51: `P1.${idx % 8}`,
    defaultArm: `PA${idx}`,
    defaultEsp: `GPIO${idx}`,
    optional: true,
  }));

  return registerPeripheralPlugin(
    {
      apiVersion: 1,
      id,
      name: `${manifest.name} (Wokwi WASM)`,
      shortTag: "WASM",
      category: "bus",
      color: "#a855f7",
      size: { w: 180, h: Math.max(88, 36 + pinSpecs.length * 16) },
      description: `Wokwi Custom Chip (${filename ?? manifest.name})`,
      pins: pinSpecs,
      createDevice(config, host): PluginVirtualDevice {
        let lastLevels: Array<{ pinId: number; high: boolean }> = [];
        return {
          id: config.id,
          reset() {},
          update(_events, _prevPins, snapshot, frameCycles) {
            const dtNanos = Math.round((frameCycles * 1_000_000_000) / 72_000_000);
            for (const p of manifest.pins) {
              const bound = config.pins[p];
              if (!bound) continue;
              const high = host.readPinLevel(snapshot, bound);
              chip.setExternalPin(p, high);
            }
            if (dtNanos > 0) chip.advanceNanos(dtNanos);
            lastLevels = [];
            for (const out of chip.getOutputPins()) {
              const bound = config.pins[out.name];
              if (!bound) continue;
              const parsed = host.parsePin(bound);
              if (parsed) {
                lastLevels.push({ pinId: parsed.pinId, high: out.high });
              }
            }
          },
          universalPinLevels() {
            return lastLevels;
          },
          render(ctx) {
            const cw = 180;
            const ch = Math.max(88, 36 + pinSpecs.length * 16);
            ctx.fillStyle = "#1f1630";
            ctx.strokeStyle = "#a855f7";
            ctx.lineWidth = 2;
            ctx.fillRect(0, 0, cw, ch);
            ctx.strokeRect(1, 1, cw - 2, ch - 2);
            ctx.fillStyle = "#e9d5ff";
            ctx.font = "bold 12px monospace";
            ctx.fillText(manifest.name, 10, 20);
            ctx.font = "11px monospace";
            pinSpecs.forEach((p, idx) => {
              const high = chip.getPinValue(p.key);
              ctx.fillStyle = high ? "#22c55e" : "#64748b";
              ctx.fillText(`${p.key}: ${high ? "H" : "L"}`, 10, 40 + idx * 16);
            });
          },
        };
      },
    },
    { source: "js", filename },
  );
}
