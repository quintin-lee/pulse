export const EVENT_PIN_CHANGE = 1;
export const EVENT_UART_TX = 2;
export const EVENT_BREAKPOINT_HIT = 3;
export const EVENT_I2C_TX = 4;
export const EVENT_SPI_XFER = 5;
export const EVENT_PWM_DUTY = 6;
export const EVENT_FAULT = 8;

export interface WireV2Event {
  cycleOffset: number;
  kind: number;
  channel: number;
  pinOrSub: number;
  value: number;
}

export interface WireV2Frame {
  pc: number;
  totalCycles: bigint;
  status: number;
  events: WireV2Event[];
}

/**
 * 紧凑零依赖 Wire v2 ("P2") 二进制帧解码器。
 */
export function decodeWireV2Summary(buf: Uint8Array): WireV2Frame | null {
  if (buf.byteLength < 32) return null;
  if (buf[0] !== 0x50 || buf[1] !== 0x32 || buf[2] !== 2) return null; // "P2" v2
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const pc = dv.getUint32(4, true);
  const totalCycles = dv.getBigUint64(8, true);
  const status = buf[16];
  const eventsOffset = dv.getUint32(20, true);
  const eventCount = dv.getUint32(24, true);

  let off = eventsOffset;
  if (off < 32 || off > buf.byteLength) return null;

  const events: WireV2Event[] = [];
  for (let i = 0; i < eventCount; i++) {
    if (off + 12 > buf.byteLength) break;
    events.push({
      cycleOffset: dv.getUint32(off, true),
      kind: buf[off + 4],
      channel: buf[off + 5],
      pinOrSub: dv.getUint16(off + 6, true),
      value: dv.getUint32(off + 8, true),
    });
    off += 12;
  }

  return { pc, totalCycles, status, events };
}
