import type { McuProfileInfo } from "../backend/index";
import { fallbackPinsForArch } from "../board/pinCatalog";
import { extractBoardPinMap } from "../board/pinMap";
import { parsePin, type BoardConfig } from "../board/schema";
import type { WaveformChannelSpec as ChannelSpec } from "../devices/logicWaveformRenderer";

export const CHANNEL_PALETTE = [
  "#60a5fa",
  "#34d399",
  "#fbbf24",
  "#f87171",
  "#a78bfa",
  "#2dd4bf",
  "#fb923c",
  "#f472b6",
];

export function parsePinSafe(id: string): { pinId: number; byteIdx: number; bit: number } | null {
  try {
    const p = parsePin(id);
    return { pinId: p.pinId, byteIdx: p.pinId >> 3, bit: p.pinId & 7 };
  } catch {
    return null;
  }
}

export function seedDefaultChannels(
  boardConfig: BoardConfig | null,
  mcuProfile: McuProfileInfo | null,
): ChannelSpec[] {
  const pinMap = extractBoardPinMap(boardConfig);
  const arch = mcuProfile?.arch ?? "mcs51";
  const picked: string[] = [];

  for (const dev of pinMap.devices) {
    if (dev.deviceType === "logic-analyzer") continue;
    for (const pin of dev.pins) {
      const parsed = parsePinSafe(pin);
      if (!parsed) continue;
      if (arch === "mcs51" && !/^P[0-3]\.[0-7]$/.test(pin)) continue;
      if (arch === "arm-cm" && !/^P[A-I]\d+$/.test(pin)) continue;
      if ((arch === "riscv32" || arch === "xtensa") && !/^GPIO\d+$/.test(pin)) continue;
      if (!picked.includes(pin)) picked.push(pin);
      if (picked.length >= 6) break;
    }
    if (picked.length >= 6) break;
  }

  for (const fallback of fallbackPinsForArch(arch)) {
    if (picked.length >= 6) break;
    if (!picked.includes(fallback)) picked.push(fallback);
  }

  return picked
    .map((id, idx) => {
      const parsed = parsePinSafe(id);
      if (!parsed) return null;
      return {
        id,
        pinId: parsed.pinId,
        byteIdx: parsed.byteIdx,
        bit: parsed.bit,
        color: CHANNEL_PALETTE[idx % CHANNEL_PALETTE.length],
      };
    })
    .filter((c): c is ChannelSpec => c !== null);
}
