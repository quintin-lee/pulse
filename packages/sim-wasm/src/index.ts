import { decodeWireV2Summary, EVENT_FAULT, EVENT_PIN_CHANGE, EVENT_UART_TX } from "./wire.js";

export type FirmwareFormat = "ihx" | "hex" | "elf" | "bin" | "esp-flash";

export interface RawWasmSimulator {
  list_mcu_profiles(): string;
  get_mcu_profile(): string;
  set_mcu_model(modelId: string): string;
  reset(): void;
  load_firmware_bytes(format: string, data: Uint8Array, baseAddr: number): number;
  set_breakpoint(addr: number, enabled: boolean): void;
  set_pin_input(pinId: number, level: number, analogMv: number): void;
  uart_rx_bytes(bytes: Uint8Array): number;
  step(): number;
  run_frame(budget: bigint): number;
  take_frame(): Uint8Array;
  read_memory(space: number, addr: number, len: number): Uint8Array;
  load_declarative_plugin(manifestJson: string): string;
  clear_plugins(): void;
  set_semihosting?(enabled: boolean): void;
  take_semihost_output?(): Uint8Array;
  semihost_exit_code?(): number | undefined;
  free?(): void;
}

export interface WasmBindings {
  init: (moduleOrPath?: unknown) => Promise<unknown>;
  WasmSimulator: new () => RawWasmSimulator;
}

export interface PulseSimCreateOptions {
  mcu?: string;
  bindings: WasmBindings;
  wasmBytes?: Uint8Array | ArrayBuffer;
  semihosting?: boolean;
}

export interface RunResult {
  status: number;
  pc: number;
  totalCycles: bigint;
  uartTx: Uint8Array;
  pinChanges: number;
  faults: number;
}

export { decodeWireV2Summary, EVENT_FAULT, EVENT_PIN_CHANGE, EVENT_UART_TX } from "./wire.js";

/**
 * High-level TypeScript/Node/Browser facade over the Pulse WASM simulator core.
 */
export class PulseSim {
  private readonly raw: RawWasmSimulator;
  private uartListeners = new Set<(bytes: Uint8Array) => void>();
  private profile: { id: string; defaultClockHz: number; clockMode: string; flashBase: number };

  private constructor(raw: RawWasmSimulator) {
    this.raw = raw;
    this.profile = JSON.parse(raw.get_mcu_profile());
  }

  static async create(opts: PulseSimCreateOptions): Promise<PulseSim> {
    if (opts.wasmBytes) {
      await opts.bindings.init({ module_or_path: opts.wasmBytes });
    } else {
      await opts.bindings.init();
    }
    const raw = new opts.bindings.WasmSimulator();
    if (opts.mcu) {
      raw.set_mcu_model(opts.mcu);
    }
    if (opts.semihosting && raw.set_semihosting) {
      raw.set_semihosting(true);
    }
    return new PulseSim(raw);
  }

  get mcuId(): string {
    return this.profile.id;
  }

  listMcuProfiles(): unknown[] {
    return JSON.parse(this.raw.list_mcu_profiles()) as unknown[];
  }

  selectMcu(modelId: string): void {
    this.profile = JSON.parse(this.raw.set_mcu_model(modelId));
  }

  reset(): void {
    this.raw.reset();
  }

  loadFirmware(format: FirmwareFormat, data: Uint8Array | string, baseAddr?: number): number {
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    const base = baseAddr ?? this.profile.flashBase ?? 0;
    return this.raw.load_firmware_bytes(format, bytes, base >>> 0);
  }

  onUart(cb: (bytes: Uint8Array) => void): () => void {
    this.uartListeners.add(cb);
    return () => this.uartListeners.delete(cb);
  }

  sendUart(data: string | Uint8Array): number {
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    return this.raw.uart_rx_bytes(bytes);
  }

  setPin(pinId: number, level: 0 | 1 | 2 | 3, analogMv = 0): void {
    this.raw.set_pin_input(pinId, level, analogMv);
  }

  setBreakpoint(addr: number, enabled = true): void {
    this.raw.set_breakpoint(addr >>> 0, enabled);
  }

  readMemory(space: number, addr: number, len: number): Uint8Array {
    return this.raw.read_memory(space, addr >>> 0, len >>> 0);
  }

  loadDeclarativePlugin(manifest: string | Record<string, unknown>): string {
    const json = typeof manifest === "string" ? manifest : JSON.stringify(manifest);
    return this.raw.load_declarative_plugin(json);
  }

  clearPlugins(): void {
    this.raw.clear_plugins();
  }

  runCycles(budget: number): RunResult {
    const status = this.raw.run_frame(BigInt(Math.max(1, Math.floor(budget))));
    const frame = this.raw.take_frame();
    const decoded = decodeWireV2Summary(frame);
    const uartChunks: number[] = [];
    let pinChanges = 0;
    let faults = 0;
    if (decoded) {
      for (const ev of decoded.events) {
        if (ev.kind === EVENT_UART_TX) uartChunks.push(ev.value & 0xff);
        else if (ev.kind === EVENT_PIN_CHANGE) pinChanges++;
        else if (ev.kind === EVENT_FAULT) faults++;
      }
    }
    const uartTx = new Uint8Array(uartChunks);
    if (uartTx.length > 0) {
      for (const cb of this.uartListeners) cb(uartTx);
    }
    return {
      status,
      pc: decoded?.pc ?? 0,
      totalCycles: decoded?.totalCycles ?? 0n,
      uartTx,
      pinChanges,
      faults,
    };
  }

  runMs(ms: number): RunResult {
    const div = this.profile.clockMode === "12T" ? 12 : this.profile.clockMode === "6T" ? 6 : 1;
    const hz = this.profile.defaultClockHz || 11_059_200;
    const cycles = Math.max(1, Math.ceil(((hz / div) * ms) / 1000));
    return this.runCycles(cycles);
  }

  takeSemihostOutput(): Uint8Array {
    return this.raw.take_semihost_output ? this.raw.take_semihost_output() : new Uint8Array(0);
  }

  get semihostExitCode(): number | undefined {
    return this.raw.semihost_exit_code ? this.raw.semihost_exit_code() : undefined;
  }

  dispose(): void {
    this.raw.free?.();
  }
}
