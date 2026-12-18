export const enum EventKind {
  None = 0,
  PinChange = 1,
  UartTx = 2,
  BreakpointHit = 3,
}

export interface SimEvent {
  cycleOffset: number;
  kind: EventKind;
  port: number;
  value: number;
}

export interface CpuSnapshot {
  pc: number;
  totalCycles: bigint;
  pins: Uint8Array;      // P0..P3 外部引脚实时电平
  latches: Uint8Array;   // P0..P3 内部输出锁存器
  status: number;        // 0 = 正常, 1 = 命中断点
  irqActiveMask: number;
  iram: Uint8Array;      // 256B
  sfr: Uint8Array;       // 128B (偏移 0 对应 0x80)
}

export type WorkerCommand =
  | { type: "loadHex"; hex: string; reqId: number }
  | { type: "reset" }
  | { type: "step" }
  | { type: "runFrame"; budget: number }
  | { type: "setBreakpoint"; addr: number; enabled: boolean }
  | { type: "setPortIn"; port: number; value: number }
  | { type: "setKeypadMask"; port: number; mask: number }
  | { type: "uartRx"; bytes: Uint8Array }
  | { type: "readMemory"; space: number; addr: number; len: number; reqId: number }
  | { type: "writeRegisterOrMem"; space: number; addr: number; value: number }
  | { type: "loadCdb"; cdb: string }
  | { type: "lookupPc"; pc: number; reqId: number }
  | { type: "toggleSourceBreakpoint"; file: string; line: number; enabled: boolean; reqId: number }
  | { type: "stepSource"; mode: number; reqId: number }
  | { type: "getGlobals"; reqId: number }
  | { type: "disassemble"; start_pc: number; count: number; reqId: number }
  | { type: "fetchFrame"; reqId: number }
  | { type: "listMcuProfiles"; reqId: number }
  | { type: "getMcuProfile"; reqId: number }
  | { type: "setMcuModel"; modelId: string; reqId: number }
  | { type: "setClockHz"; hz: number }
  | { type: "setBusDevices"; spec: string }
  | { type: "setBusDeviceParam"; index: number; key: string; value: number }
  | { type: "getBusDeviceState"; index: number; reqId: number };

export type WorkerMessage =
  | { type: "ready" }
  | { type: "loaded"; reqId: number; bytes: number }
  | { type: "loadError"; reqId: number; message: string }
  | { type: "error"; message: string }
  | { type: "frame"; frameCycles: number; snapshot: Uint8Array; events: Uint8Array }
  | { type: "disasm"; tsv: string; reqId: number }
  | { type: "readMemory"; reqId: number; data: Uint8Array }
  | { type: "lookupPc"; reqId: number; tsv: string }
  | { type: "toggleSourceBreakpoint"; reqId: number; addr: number }
  | { type: "stepSource"; reqId: number; status: number }
  | { type: "getGlobals"; reqId: number; tsv: string }
  | { type: "fetchFrame"; reqId: number; snapshot: Uint8Array }
  | { type: "mcuProfiles"; reqId: number; json: string }
  | { type: "mcuProfile"; reqId: number; json: string }
  | { type: "mcuModelSet"; reqId: number; json: string }
  | { type: "mcuModelError"; reqId: number; message: string }
  | { type: "busDeviceState"; reqId: number; state: string };

export function decodeSnapshot(buf: Uint8Array): CpuSnapshot {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  return {
    pc: view.getUint16(0, true),
    totalCycles: view.getBigUint64(2, true),
    pins: buf.subarray(10, 14),
    latches: buf.subarray(14, 18),
    status: buf[18],
    irqActiveMask: buf[19],
    iram: buf.subarray(20, 276),
    sfr: buf.subarray(276, 404),
  };
}

export function decodeEvents(buf: Uint8Array): SimEvent[] {
  const count = buf.byteLength >> 3;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const list: SimEvent[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const off = i * 8;
    list[i] = {
      cycleOffset: view.getUint32(off, true),
      kind: buf[off + 4] as EventKind,
      port: buf[off + 5],
      value: buf[off + 6],
    };
  }
  return list;
}
