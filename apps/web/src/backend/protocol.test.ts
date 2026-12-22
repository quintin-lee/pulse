import { describe, expect, it } from "vitest";
import { decodeDcmiPreviewFrame, decodeTftDirtyFrame } from "./index";
import {
  ArchId,
  EVENT_V2_BYTES,
  EventKind,
  TlvType,
  WIRE_V2_HEADER_BYTES,
  decodeFrame,
  decodeSnapshot,
  isWireV2,
} from "./protocol";

interface TlvInput {
  type: TlvType;
  payload: Uint8Array;
}

interface EventV2Input {
  cycleOffset: number;
  kind: EventKind;
  channel: number;
  pinOrSub: number;
  value: number;
}

function buildWireV2Frame(opts: {
  archId: ArchId;
  pc: number;
  totalCycles: bigint;
  status?: number;
  irqActiveMask?: number;
  flags?: number;
  tlvs?: TlvInput[];
  events?: EventV2Input[];
}): Uint8Array {
  const tlvs = opts.tlvs ?? [];
  const events = opts.events ?? [];
  let tlvTotal = 0;
  for (const t of tlvs) tlvTotal += 4 + t.payload.byteLength;
  const eventsOffset = WIRE_V2_HEADER_BYTES + tlvTotal;
  const totalBytes = eventsOffset + events.length * EVENT_V2_BYTES;
  const buf = new Uint8Array(totalBytes);
  const view = new DataView(buf.buffer);

  buf[0] = 0x50; // 'P'
  buf[1] = 0x32; // '2'
  buf[2] = 2; // version
  buf[3] = opts.archId;
  view.setUint32(4, opts.pc, true);
  view.setBigUint64(8, opts.totalCycles, true);
  buf[16] = opts.status ?? 0;
  buf[17] = opts.irqActiveMask ?? 0;
  view.setUint16(18, tlvs.length, true);
  view.setUint32(20, eventsOffset, true);
  view.setUint32(24, events.length, true);
  view.setUint32(28, opts.flags ?? 0, true);

  let cursor = WIRE_V2_HEADER_BYTES;
  for (const t of tlvs) {
    buf[cursor] = t.type;
    buf[cursor + 1] = 0;
    view.setUint16(cursor + 2, t.payload.byteLength, true);
    buf.set(t.payload, cursor + 4);
    cursor += 4 + t.payload.byteLength;
  }

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const off = eventsOffset + i * EVENT_V2_BYTES;
    view.setUint32(off, ev.cycleOffset, true);
    buf[off + 4] = ev.kind;
    buf[off + 5] = ev.channel;
    view.setUint16(off + 6, ev.pinOrSub, true);
    view.setUint32(off + 8, ev.value, true);
  }
  return buf;
}

describe("protocol Wire v2 decoder", () => {
  it("decodes Wire v2 MCS-51 CoreRegsMcs51, GpioSnapshot, and 12B EventV2 stream", () => {
    const regsPayload = new Uint8Array(4 + 4 + 256 + 128);
    regsPayload.set([0xaa, 0x55, 0xff, 0x0f], 0); // pins
    regsPayload.set([0xaa, 0x55, 0xff, 0x0e], 4); // latches
    regsPayload[8 + 0x10] = 0x42; // iram[0x10]
    regsPayload[264 + 0x60] = 0x77; // sfr[0xE0 - 0x80]

    const gpioPayload = new Uint8Array(4 + 8);
    const gv = new DataView(gpioPayload.buffer);
    gv.setUint16(0, 32, true);
    gv.setUint16(2, 4, true);
    gpioPayload.set([0xaa, 0x55, 0xff, 0x0f], 4);
    gpioPayload.set([0xaa, 0x55, 0xff, 0x0e], 8);

    const buf = buildWireV2Frame({
      archId: ArchId.Mcs51,
      pc: 0x0123,
      totalCycles: 987654n,
      status: 1,
      irqActiveMask: 0x04,
      tlvs: [
        { type: TlvType.CoreRegsMcs51, payload: regsPayload },
        { type: TlvType.GpioSnapshot, payload: gpioPayload },
      ],
      events: [
        { cycleOffset: 12, kind: EventKind.UartTx, channel: 0, pinOrSub: 0, value: 0x41 },
        { cycleOffset: 24, kind: EventKind.PinChange, channel: 1, pinOrSub: 1, value: 0xfe },
      ],
    });

    expect(isWireV2(buf)).toBe(true);
    const { snapshot, events } = decodeFrame(buf);
    expect(snapshot.wireVersion).toBe(2);
    expect(snapshot.archId).toBe(ArchId.Mcs51);
    expect(snapshot.pc).toBe(0x0123);
    expect(snapshot.totalCycles).toBe(987654n);
    expect(Array.from(snapshot.pins)).toEqual([0xaa, 0x55, 0xff, 0x0f]);
    expect(snapshot.iram[0x10]).toBe(0x42);
    expect(snapshot.sfr[0x60]).toBe(0x77);
    expect(events).toEqual([
      { cycleOffset: 12, kind: EventKind.UartTx, port: 0, pinOrSub: 0, value: 0x41 },
      { cycleOffset: 24, kind: EventKind.PinChange, port: 1, pinOrSub: 1, value: 0xfe },
    ]);
  });

  it("rejects non-Wire-v2 buffers", () => {
    const legacy = new Uint8Array(64);
    expect(isWireV2(legacy)).toBe(false);
    expect(() => decodeFrame(legacy)).toThrow(/Wire v2/);
    expect(() => decodeSnapshot(legacy)).toThrow(/Wire v2/);
  });

  it("decodes Wire v2 ARM Cortex-M registers, GpioSnapshot, and events", () => {
    const armPayload = new Uint8Array(80);
    const av = new DataView(armPayload.buffer);
    av.setUint32(0, 0x11223344, true); // R0
    av.setUint32(13 * 4, 0x20001ff0, true); // SP
    av.setUint32(14 * 4, 0x08000105, true); // LR
    av.setUint32(15 * 4, 0x08000200, true); // PC
    av.setUint32(64, 0x61000000, true); // xPSR
    av.setUint32(68, 0x20001ff0, true); // MSP
    av.setUint32(72, 0x20001000, true); // PSP
    av.setUint32(76, 1, true); // PRIMASK

    // 24 pins => 3 bank bytes
    const gpioPayload = new Uint8Array(4 + 6);
    const gv = new DataView(gpioPayload.buffer);
    gv.setUint16(0, 24, true);
    gv.setUint16(2, 3, true);
    gpioPayload.set([0x01, 0x02, 0x04], 4);
    gpioPayload.set([0xff, 0x00, 0xaa], 7);

    const raw = buildWireV2Frame({
      archId: ArchId.ArmCm,
      pc: 0x08000200,
      totalCycles: 123456n,
      tlvs: [
        { type: TlvType.CoreRegsArmCm, payload: armPayload },
        { type: TlvType.GpioSnapshot, payload: gpioPayload },
      ],
      events: [
        { cycleOffset: 100, kind: EventKind.I2cTx, channel: 0, pinOrSub: 0x3c, value: 0x1ae },
        { cycleOffset: 200, kind: EventKind.PwmDuty, channel: 2, pinOrSub: 0, value: 750 },
      ],
    });

    expect(isWireV2(raw)).toBe(true);
    const { snapshot, events } = decodeFrame(raw);
    expect(snapshot.wireVersion).toBe(2);
    expect(snapshot.archId).toBe(ArchId.ArmCm);
    expect(snapshot.pc).toBe(0x08000200);
    expect(snapshot.totalCycles).toBe(123456n);
    expect(snapshot.armCm?.r[0]).toBe(0x11223344);
    expect(snapshot.armCm?.xpsr).toBe(0x61000000);
    expect(snapshot.armCm?.primask).toBe(1);
    expect(snapshot.gpio?.pinCount).toBe(24);
    expect(Array.from(snapshot.gpio?.levels ?? [])).toEqual([0x01, 0x02, 0x04]);
    expect(Array.from(snapshot.pins)).toEqual([0x01, 0x02, 0x04, 0x00]);
    expect(events).toEqual([
      { cycleOffset: 100, kind: EventKind.I2cTx, port: 0, pinOrSub: 0x3c, value: 0x1ae },
      { cycleOffset: 200, kind: EventKind.PwmDuty, port: 2, pinOrSub: 0, value: 750 },
    ]);
  });

  it("decodes Wire v2 RISC-V, Xtensa, and NetStatus TLVs", () => {
    const rvPayload = new Uint8Array(144);
    const rvView = new DataView(rvPayload.buffer);
    rvView.setUint32(10 * 4, 0xdeadbeef, true); // a0 (x10)
    rvView.setUint32(128, 0x42000100, true); // pc
    rvView.setUint32(132, 0x00001888, true); // mstatus

    const netPayload = new Uint8Array(16);
    const nv = new DataView(netPayload.buffer);
    netPayload[0] = 1; // connected
    netPayload[1] = 1; // linkUp
    netPayload.set([10, 0, 2, 15], 2);
    nv.setUint32(8, 42, true);
    nv.setUint32(12, 99, true);

    const rvFrame = buildWireV2Frame({
      archId: ArchId.Riscv32,
      pc: 0x42000100,
      totalCycles: 500n,
      tlvs: [
        { type: TlvType.CoreRegsRiscv32, payload: rvPayload },
        { type: TlvType.NetStatus, payload: netPayload },
      ],
    });
    const snap = decodeSnapshot(rvFrame);
    expect(snap.riscv32?.x[10]).toBe(0xdeadbeef);
    expect(snap.riscv32?.mstatus).toBe(0x00001888);
    expect(snap.netStatus).toEqual({
      connected: true,
      linkUp: true,
      ip: "10.0.2.15",
      rxPackets: 42,
      txPackets: 99,
    });

    const xtPayload = new Uint8Array(76);
    const xv = new DataView(xtPayload.buffer);
    xv.setUint32(4, 0x3ffb0000, true); // A1
    xv.setUint32(64, 0x400d1234, true); // PC
    xv.setUint32(72, 16, true); // SAR
    const xtFrame = buildWireV2Frame({
      archId: ArchId.Xtensa,
      pc: 0x400d1234,
      totalCycles: 1n,
      tlvs: [{ type: TlvType.CoreRegsXtensa, payload: xtPayload }],
    });
    const xtSnap = decodeSnapshot(xtFrame);
    expect(xtSnap.xtensa?.a[1]).toBe(0x3ffb0000);
    expect(xtSnap.xtensa?.sar).toBe(16);
  });

  it("handles truncated Wire v2 event payloads without throwing", () => {
    const valid = buildWireV2Frame({
      archId: ArchId.Mcs51,
      pc: 0,
      totalCycles: 10n,
      events: [{ cycleOffset: 1, kind: EventKind.WifiEvent, channel: 0, pinOrSub: 1, value: 0 }],
    });
    // Truncate last 4 bytes so event_count=1 exceeds buffer
    const truncated = valid.subarray(0, valid.byteLength - 4);
    const { snapshot, events } = decodeFrame(truncated);
    expect(snapshot.totalCycles).toBe(10n);
    expect(events).toHaveLength(0);
  });

  it("decodes Wire v2 FpuRegsArmCm (0x05) TLV with S0..S31, FPSCR, and FPCCR", () => {
    const fpuPayload = new Uint8Array(136);
    const fv = new DataView(fpuPayload.buffer);
    fv.setFloat32(0, 3.5, true);
    fv.setFloat32(31 * 4, -12.25, true);
    fv.setUint32(128, 0x6040_0001, true); // FPSCR
    fv.setUint32(132, 0xc000_0009, true); // FPCCR (ASPEN | LSPEN | THREAD | LSPACT)

    const frame = buildWireV2Frame({
      archId: ArchId.ArmCm,
      pc: 0x08000400,
      totalCycles: 2048n,
      tlvs: [{ type: TlvType.FpuRegsArmCm, payload: fpuPayload }],
    });
    const snap = decodeSnapshot(frame);
    expect(snap.armFpu).toBeDefined();
    const s0View = new DataView(snap.armFpu!.s.buffer);
    expect(s0View.getFloat32(0, true)).toBeCloseTo(3.5);
    expect(s0View.getFloat32(31 * 4, true)).toBeCloseTo(-12.25);
    expect(snap.armFpu?.fpscr).toBe(0x6040_0001);
    expect(snap.armFpu?.fpccr).toBe(0xc000_0009);
  });

  it("decodes extended 92-byte CoreRegsArmCm with BASEPRI, FAULTMASK, and CONTROL", () => {
    const p = new Uint8Array(92);
    const pv = new DataView(p.buffer);
    pv.setUint32(64, 0x0100_0000, true);
    pv.setUint32(68, 0x2000_2000, true);
    pv.setUint32(72, 0x2000_1000, true);
    pv.setUint32(76, 1, true);
    pv.setUint32(80, 0x40, true); // BASEPRI
    pv.setUint32(84, 1, true); // FAULTMASK
    pv.setUint32(88, 0x06, true); // CONTROL

    const frame = buildWireV2Frame({
      archId: ArchId.ArmCm,
      pc: 0x08000100,
      totalCycles: 1n,
      tlvs: [{ type: TlvType.CoreRegsArmCm, payload: p }],
    });
    const snap = decodeSnapshot(frame);
    expect(snap.armCm?.basepri).toBe(0x40);
    expect(snap.armCm?.faultmask).toBe(1);
    expect(snap.armCm?.control).toBe(0x06);
  });
});

describe("decodeTftDirtyFrame", () => {
  it("returns null for empty, short, zero-sized, or truncated payloads", () => {
    expect(decodeTftDirtyFrame(new Uint8Array(0))).toBeNull();
    expect(decodeTftDirtyFrame(new ArrayBuffer(0))).toBeNull();
    expect(decodeTftDirtyFrame(new Uint8Array(7))).toBeNull();

    // width = 0
    const zeroW = new Uint8Array(8);
    new DataView(zeroW.buffer).setUint16(6, 2, true);
    expect(decodeTftDirtyFrame(zeroW)).toBeNull();

    // height = 0
    const zeroH = new Uint8Array(8);
    new DataView(zeroH.buffer).setUint16(4, 2, true);
    expect(decodeTftDirtyFrame(zeroH)).toBeNull();

    // 2x1 requires 8 + 8 bytes, give 8 + 7 bytes
    const truncated = new Uint8Array(15);
    const tv = new DataView(truncated.buffer);
    tv.setUint16(4, 2, true);
    tv.setUint16(6, 1, true);
    expect(decodeTftDirtyFrame(truncated)).toBeNull();
  });

  it("decodes u16 LE header and RGBA bytes from Uint8Array and ArrayBuffer", () => {
    const raw = new Uint8Array(8 + 8);
    const view = new DataView(raw.buffer);
    view.setUint16(0, 0x0102, true); // x
    view.setUint16(2, 0x0304, true); // y
    view.setUint16(4, 2, true); // width
    view.setUint16(6, 1, true); // height
    const rgba = [10, 20, 30, 255, 40, 50, 60, 128];
    raw.set(rgba, 8);

    const fromU8 = decodeTftDirtyFrame(raw);
    expect(fromU8).not.toBeNull();
    expect(fromU8?.x).toBe(0x0102);
    expect(fromU8?.y).toBe(0x0304);
    expect(fromU8?.width).toBe(2);
    expect(fromU8?.height).toBe(1);
    expect(Array.from(fromU8?.rgba ?? [])).toEqual(rgba);

    const fromBuf = decodeTftDirtyFrame(raw.buffer);
    expect(fromBuf).toEqual(fromU8);
  });
});

describe("decodeDcmiPreviewFrame", () => {
  it("returns null for empty, zero-sized, or truncated frames", () => {
    expect(decodeDcmiPreviewFrame(new Uint8Array(0))).toBeNull();
    expect(decodeDcmiPreviewFrame(new Uint8Array(3))).toBeNull();

    const zeroH = new Uint8Array(8);
    new DataView(zeroH.buffer).setUint16(0, 2, true);
    expect(decodeDcmiPreviewFrame(zeroH)).toBeNull();

    const truncated = new Uint8Array(4 + 7);
    const tv = new DataView(truncated.buffer);
    tv.setUint16(0, 2, true);
    tv.setUint16(2, 1, true);
    expect(decodeDcmiPreviewFrame(truncated)).toBeNull();
  });

  it("decodes u16 LE dimensions and RGBA pixels", () => {
    const raw = new Uint8Array(4 + 8);
    const dv = new DataView(raw.buffer);
    dv.setUint16(0, 2, true);
    dv.setUint16(2, 1, true);
    const rgba = [255, 0, 0, 255, 0, 255, 0, 255];
    raw.set(rgba, 4);

    const decoded = decodeDcmiPreviewFrame(raw);
    expect(decoded).not.toBeNull();
    expect(decoded?.width).toBe(2);
    expect(decoded?.height).toBe(1);
    expect(Array.from(decoded?.rgba ?? [])).toEqual(rgba);
    expect(decodeDcmiPreviewFrame(raw.buffer)).toEqual(decoded);
  });
});
