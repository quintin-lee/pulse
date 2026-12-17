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
  | { type: "loadHex"; hex: string }
  | { type: "reset" }
  | { type: "step" }
  | { type: "runFrame"; budget: number }
  | { type: "setBreakpoint"; addr: number; enabled: boolean }
  | { type: "setPortIn"; port: number; value: number }
  | { type: "setKeypadMask"; port: number; mask: number }
  | { type: "uartRx"; bytes: Uint8Array }
  | { type: "disassemble"; start_pc: number; count: number };

export type WorkerMessage =
  | { type: "ready" }
  | { type: "loaded"; bytes: number }
  | { type: "error"; message: string }
  | { type: "frame"; frameCycles: number; snapshot: Uint8Array; events: Uint8Array }
  | { type: "disasm"; tsv: string };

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
