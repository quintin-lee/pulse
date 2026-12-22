export const enum EventKind {
  None = 0,
  PinChange = 1,
  UartTx = 2,
  BreakpointHit = 3,
  I2cTx = 4,
  SpiXfer = 5,
  PwmDuty = 6,
  WifiEvent = 7,
  Fault = 8,
  Swo = 9,
}

export const enum ArchId {
  Mcs51 = 1,
  ArmCm = 2,
  Riscv32 = 3,
  Xtensa = 4,
}

export const enum TlvType {
  CoreRegsMcs51 = 0x01,
  CoreRegsArmCm = 0x02,
  CoreRegsRiscv32 = 0x03,
  CoreRegsXtensa = 0x04,
  FpuRegsArmCm = 0x05,
  GpioSnapshot = 0x10,
  NetStatus = 0x20,
}

export const WIRE_V2_HEADER_BYTES = 32;
export const EVENT_V2_BYTES = 12;
export const INVALID_BREAKPOINT_ADDR = 0xffffffff;

export interface SimEvent {
  cycleOffset: number;
  kind: EventKind;
  port: number;
  value: number;
  pinOrSub?: number;
}

export interface ArmCmRegs {
  r: Uint32Array; // R0..R15 (R13=SP, R14=LR, R15=PC)
  xpsr: number;
  msp: number;
  psp: number;
  primask: number;
  basepri?: number;
  faultmask?: number;
  control?: number;
}

export interface ArmCmFpuRegs {
  s: Uint32Array; // S0..S31 raw IEEE-754 bits
  fpscr: number;
  fpccr: number;
}

export interface Riscv32Regs {
  x: Uint32Array; // x0..x31
  pc: number;
  mstatus: number;
  mcause: number;
  mepc: number;
}

export interface XtensaRegs {
  a: Uint32Array; // A0..A15
  pc: number;
  ps: number;
  sar: number;
}

export interface GpioSnapshot {
  pinCount: number;
  levels: Uint8Array;
  dirs: Uint8Array;
}

export interface NetStatusSnapshot {
  connected: boolean;
  linkUp: boolean;
  ip: string;
  rxPackets: number;
  txPackets: number;
}

export interface CpuSnapshot {
  pc: number;
  totalCycles: bigint;
  pins: Uint8Array; // P0..P3 或前 4 个 GPIO Bank
  latches: Uint8Array; // P0..P3 锁存器或前 4 个 Bank 方向/输出
  status: number; // 0 = 正常, 1 = 命中断点, 2 = 异常, 3 = 休眠/停机, 4 = QEMU断开
  irqActiveMask: number;
  iram: Uint8Array; // 8051 256B IRAM（非 8051 为空视图）
  sfr: Uint8Array; // 8051 128B SFR（非 8051 为空视图）
  wireVersion?: 2;
  archId?: ArchId;
  flags?: number;
  armCm?: ArmCmRegs;
  armFpu?: ArmCmFpuRegs;
  riscv32?: Riscv32Regs;
  xtensa?: XtensaRegs;
  gpio?: GpioSnapshot;
  netStatus?: NetStatusSnapshot;
}

export type WorkerCommand =
  | { type: "loadFirmware"; format: "ihx" | "hex" | "elf" | "bin" | "esp-flash"; data: Uint8Array; baseAddr: number; reqId: number }
  | { type: "reset" }
  | { type: "step" }
  | { type: "runFrame"; budget: number }
  | { type: "setBreakpoint"; addr: number; enabled: boolean }
  | { type: "setPortIn"; port: number; value: number }
  | { type: "setKeypadMask"; port: number; mask: number }
  | { type: "setPinInput"; pinId: number; level: number; analogMv?: number }
  | { type: "uartRx"; bytes: Uint8Array }
  | { type: "readMemory"; space: number; addr: number; len: number; reqId: number }
  | { type: "writeRegisterOrMem"; space: number; addr: number; value: number }
  | { type: "loadCdb"; cdb: string }
  | { type: "lookupPc"; pc: number; reqId: number }
  | { type: "toggleSourceBreakpoint"; file: string; line: number; enabled: boolean; reqId: number }
  | { type: "stepSource"; mode: number; reqId: number }
  | { type: "getGlobals"; reqId: number }
  | { type: "getDebugInfo"; reqId: number }
  | { type: "getCallStack"; reqId: number }
  | { type: "getFrameLocals"; frameIdx: number; reqId: number }
  | { type: "disassemble"; start_pc: number; count: number; reqId: number }
  | { type: "fetchFrame"; reqId: number }
  | { type: "listMcuProfiles"; reqId: number }
  | { type: "getMcuProfile"; reqId: number }
  | { type: "setMcuModel"; modelId: string; reqId: number }
  | { type: "setClockHz"; hz: number }
  | { type: "setBusDevices"; spec: string }
  | { type: "setBusDeviceParam"; index: number; key: string; value: number }
  | { type: "getBusDeviceState"; index: number; reqId: number }
  | { type: "loadDeclarativePlugin"; manifestJson: string; reqId: number }
  | { type: "listLoadedPlugins"; reqId: number }
  | { type: "clearPlugins" }
  | {
      type: "attachTft";
      controller: string;
      width: number;
      height: number;
      xOffset: number;
      yOffset: number;
      round: boolean;
      spiChannel: number;
      dcPin: number;
      csPin: number;
      rstPin: number;
      blPin: number;
    }
  | { type: "detachTft" }
  | { type: "takeTftDirtyFrame"; reqId: number }
  | { type: "setCycleAccurateTiming"; enabled: boolean }
  | { type: "getCycleAccurateTiming"; reqId: number }
  | { type: "configureEthLan"; enabled: boolean; reqId: number }
  | { type: "configureSdImage"; data: Uint8Array; reqId: number }
  | { type: "detachSdImage" }
  | { type: "exportSdImage"; reqId: number }
  | { type: "configureUsbHost"; mode: string; reqId: number }
  | { type: "usbHostWrite"; data: Uint8Array }
  | { type: "usbHostTakeRx"; reqId: number }
  | { type: "configureCameraBars"; width: number; height: number; sensor: string; reqId: number }
  | { type: "configureCameraPpm"; ppmBytes: Uint8Array; sensor: string; reqId: number }
  | { type: "detachCamera" }
  | { type: "dcmiTriggerCapture"; reqId: number }
  | { type: "dcmiPreviewFrame"; reqId: number };

export type WorkerMessage =
  | { type: "ready" }
  | { type: "loaded"; reqId: number; bytes: number }
  | { type: "loadError"; reqId: number; message: string }
  | { type: "error"; message: string }
  | { type: "frame"; frameCycles: number; frame: Uint8Array }
  | { type: "disasm"; tsv: string; reqId: number }
  | { type: "readMemory"; reqId: number; data: Uint8Array }
  | { type: "lookupPc"; reqId: number; tsv: string }
  | { type: "toggleSourceBreakpoint"; reqId: number; addr: number }
  | { type: "stepSource"; reqId: number; status: number }
  | { type: "getGlobals"; reqId: number; tsv: string }
  | { type: "debugInfo"; reqId: number; json: string }
  | { type: "getCallStack"; reqId: number; tsv: string }
  | { type: "getFrameLocals"; reqId: number; tsv: string }
  | { type: "fetchFrame"; reqId: number; snapshot: Uint8Array }
  | { type: "mcuProfiles"; reqId: number; json: string }
  | { type: "mcuProfile"; reqId: number; json: string }
  | { type: "mcuModelSet"; reqId: number; json: string }
  | { type: "mcuModelError"; reqId: number; message: string }
  | { type: "busDeviceState"; reqId: number; state: string }
  | { type: "pluginLoaded"; reqId: number; summary: string }
  | { type: "pluginError"; reqId: number; message: string }
  | { type: "pluginsListed"; reqId: number; json: string }
  | { type: "tftDirtyFrame"; reqId: number; bytes: Uint8Array }
  | { type: "cycleAccurateTiming"; reqId: number; enabled: boolean }
  | { type: "backendConfigured"; reqId: number; summary: string }
  | { type: "backendError"; reqId: number; message: string }
  | { type: "sdImageExported"; reqId: number; bytes: Uint8Array }
  | { type: "usbHostRx"; reqId: number; bytes: Uint8Array }
  | { type: "dcmiCaptureTriggered"; reqId: number; captured: boolean }
  | { type: "dcmiPreviewFrame"; reqId: number; bytes: Uint8Array };

const EMPTY_BYTES = new Uint8Array(0);
const EMPTY_PORT4 = new Uint8Array(4);

export function isWireV2(buf: Uint8Array): boolean {
  return buf.byteLength >= WIRE_V2_HEADER_BYTES && buf[0] === 0x50 && buf[1] === 0x32 && buf[2] === 2;
}

function decodeFrameV2(raw: Uint8Array): { snapshot: CpuSnapshot; events: SimEvent[] } {
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const archId = raw[3] as ArchId;
  const pc = view.getUint32(4, true);
  const totalCycles = view.getBigUint64(8, true);
  const status = raw[16];
  const irqActiveMask = raw[17];
  const tlvCount = view.getUint16(18, true);
  const eventsOffset = view.getUint32(20, true);
  const eventCount = view.getUint32(24, true);
  const flags = view.getUint32(28, true);

  let pins: Uint8Array = EMPTY_PORT4;
  let latches: Uint8Array = EMPTY_PORT4;
  let iram: Uint8Array = EMPTY_BYTES;
  let sfr: Uint8Array = EMPTY_BYTES;
  let armCm: ArmCmRegs | undefined;
  let armFpu: ArmCmFpuRegs | undefined;
  let riscv32: Riscv32Regs | undefined;
  let xtensa: XtensaRegs | undefined;
  let gpio: GpioSnapshot | undefined;
  let netStatus: NetStatusSnapshot | undefined;

  let cursor = WIRE_V2_HEADER_BYTES;
  const tlvLimit = Math.min(eventsOffset, raw.byteLength);
  for (let i = 0; i < tlvCount && cursor + 4 <= tlvLimit; i++) {
    const tlvType = raw[cursor];
    const len = view.getUint16(cursor + 2, true);
    cursor += 4;
    if (cursor + len > tlvLimit) break;
    const payload = raw.subarray(cursor, cursor + len);
    const pv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);

    switch (tlvType) {
      case TlvType.CoreRegsMcs51:
        if (payload.byteLength >= 392) {
          pins = payload.subarray(0, 4);
          latches = payload.subarray(4, 8);
          iram = payload.subarray(8, 264);
          sfr = payload.subarray(264, 392);
        }
        break;
      case TlvType.CoreRegsArmCm:
        if (payload.byteLength >= 80) {
          const r = new Uint32Array(16);
          for (let k = 0; k < 16; k++) r[k] = pv.getUint32(k * 4, true);
          armCm = {
            r,
            xpsr: pv.getUint32(64, true),
            msp: pv.getUint32(68, true),
            psp: pv.getUint32(72, true),
            primask: pv.getUint32(76, true),
            ...(payload.byteLength >= 92
              ? {
                  basepri: pv.getUint32(80, true),
                  faultmask: pv.getUint32(84, true),
                  control: pv.getUint32(88, true),
                }
              : {}),
          };
        }
        break;
      case TlvType.FpuRegsArmCm:
        if (payload.byteLength >= 136) {
          const s = new Uint32Array(32);
          for (let k = 0; k < 32; k++) s[k] = pv.getUint32(k * 4, true);
          armFpu = {
            s,
            fpscr: pv.getUint32(128, true),
            fpccr: pv.getUint32(132, true),
          };
        }
        break;
      case TlvType.CoreRegsRiscv32:
        if (payload.byteLength >= 144) {
          const x = new Uint32Array(32);
          for (let k = 0; k < 32; k++) x[k] = pv.getUint32(k * 4, true);
          riscv32 = {
            x,
            pc: pv.getUint32(128, true),
            mstatus: pv.getUint32(132, true),
            mcause: pv.getUint32(136, true),
            mepc: pv.getUint32(140, true),
          };
        }
        break;
      case TlvType.CoreRegsXtensa:
        if (payload.byteLength >= 76) {
          const a = new Uint32Array(16);
          for (let k = 0; k < 16; k++) a[k] = pv.getUint32(k * 4, true);
          xtensa = {
            a,
            pc: pv.getUint32(64, true),
            ps: pv.getUint32(68, true),
            sar: pv.getUint32(72, true),
          };
        }
        break;
      case TlvType.GpioSnapshot:
        if (payload.byteLength >= 4) {
          const pinCount = pv.getUint16(0, true);
          const bankBytes = Math.ceil(pinCount / 8);
          if (payload.byteLength >= 4 + bankBytes * 2) {
            const levels = payload.subarray(4, 4 + bankBytes);
            const dirs = payload.subarray(4 + bankBytes, 4 + bankBytes * 2);
            gpio = { pinCount, levels, dirs };
            if (pins === EMPTY_PORT4) {
              const p4 = new Uint8Array(4);
              p4.set(levels.subarray(0, 4));
              pins = p4;
              const d4 = new Uint8Array(4);
              d4.set(dirs.subarray(0, 4));
              latches = d4;
            }
          }
        }
        break;
      case TlvType.NetStatus:
        if (payload.byteLength >= 16) {
          netStatus = {
            connected: payload[0] !== 0,
            linkUp: payload[1] !== 0,
            ip: `${payload[2]}.${payload[3]}.${payload[4]}.${payload[5]}`,
            rxPackets: pv.getUint32(8, true),
            txPackets: pv.getUint32(12, true),
          };
        }
        break;
    }

    cursor += len;
  }

  const maxAvail =
    eventsOffset <= raw.byteLength ? Math.floor((raw.byteLength - eventsOffset) / EVENT_V2_BYTES) : 0;
  const safeCount = Math.min(eventCount, maxAvail);
  const events: SimEvent[] = new Array(safeCount);
  for (let i = 0; i < safeCount; i++) {
    const off = eventsOffset + i * EVENT_V2_BYTES;
    events[i] = {
      cycleOffset: view.getUint32(off, true),
      kind: raw[off + 4] as EventKind,
      port: raw[off + 5],
      pinOrSub: view.getUint16(off + 6, true),
      value: view.getUint32(off + 8, true),
    };
  }

  return {
    snapshot: {
      wireVersion: 2,
      archId,
      pc,
      totalCycles,
      pins,
      latches,
      status,
      irqActiveMask,
      iram,
      sfr,
      flags,
      armCm,
      armFpu,
      riscv32,
      xtensa,
      gpio,
      netStatus,
    },
    events,
  };
}

export function decodeFrame(raw: Uint8Array): { snapshot: CpuSnapshot; events: SimEvent[] } {
  if (!isWireV2(raw)) {
    throw new Error(`Invalid Wire v2 frame (len=${raw.byteLength})`);
  }
  return decodeFrameV2(raw);
}

export function decodeSnapshot(buf: Uint8Array): CpuSnapshot {
  if (!isWireV2(buf)) {
    throw new Error(`Invalid Wire v2 snapshot (len=${buf.byteLength})`);
  }
  return decodeFrameV2(buf).snapshot;
}
