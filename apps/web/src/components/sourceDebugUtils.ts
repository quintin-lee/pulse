export function readLittleEndian(bytes: Uint8Array, offset: number, size: number): number {
  let val = 0;
  const count = Math.min(4, Math.max(1, size));
  for (let i = 0; i < count && offset + i < bytes.length; i++) {
    val |= bytes[offset + i] << (i * 8);
  }
  return val >>> 0;
}

export function fmtAddrHex(a: number, wide = false): string {
  return a.toString(16).toUpperCase().padStart(wide || a > 0xffff ? 8 : 4, "0");
}
