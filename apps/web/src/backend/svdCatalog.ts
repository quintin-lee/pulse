import type { McuProfileInfo } from "./mcu";
import type { SvdPeripheralGroup } from "./svd/types";

export {
  decodeBitField,
  formatFieldValue,
  type SvdFieldDesc,
  type SvdPeripheralGroup,
  type SvdRegisterDesc,
} from "./svd/types";

const familyCache = new Map<string, readonly SvdPeripheralGroup[]>();
let customSvdGroups: readonly SvdPeripheralGroup[] | null = null;
let customSvdSourceName: string | null = null;
const customSvdListeners = new Set<() => void>();

export function subscribeCustomSvd(fn: () => void): () => void {
  customSvdListeners.add(fn);
  return () => customSvdListeners.delete(fn);
}

export function setCustomSvdGroups(groups: readonly SvdPeripheralGroup[], sourceName: string): void {
  customSvdGroups = groups;
  customSvdSourceName = sourceName;
  for (const fn of customSvdListeners) fn();
}

export function clearCustomSvdGroups(): void {
  customSvdGroups = null;
  customSvdSourceName = null;
  for (const fn of customSvdListeners) fn();
}

export function getCustomSvdSourceName(): string | null {
  return customSvdSourceName;
}

function resolveFamilyKey(profile: McuProfileInfo | null | undefined): string | null {
  if (!profile) return null;
  if (profile.arch === "arm-cm") {
    if (profile.family === "STM32F4") return "stm32f4";
    return profile.family === "STM32F1" ? "stm32f1" : "stm32f0";
  }
  if (profile.arch === "riscv32") {
    return "esp32c3";
  }
  return null;
}

/** 按激活 MCU 档案异步懒加载对应外设语义寄存器组（8051 返回空数组，沿用 SFR 解码器） */
export async function loadPeripheralGroupsForProfile(
  profile: McuProfileInfo | null | undefined,
): Promise<readonly SvdPeripheralGroup[]> {
  if (customSvdGroups && customSvdGroups.length > 0) {
    return customSvdGroups;
  }
  const key = resolveFamilyKey(profile);
  if (!key) return [];
  const cached = familyCache.get(key);
  if (cached) return cached;

  let groups: readonly SvdPeripheralGroup[];
  switch (key) {
    case "stm32f4": {
      const mod = await import("./svd/stm32f4");
      groups = mod.STM32F4_GROUPS;
      break;
    }
    case "stm32f1": {
      const mod = await import("./svd/stm32f1");
      groups = mod.STM32F1_GROUPS;
      break;
    }
    case "stm32f0": {
      const mod = await import("./svd/stm32f0");
      groups = mod.STM32F0_GROUPS;
      break;
    }
    case "esp32c3": {
      const mod = await import("./svd/esp32c3");
      groups = mod.ESP32C3_GROUPS;
      break;
    }
    default:
      groups = [];
  }
  familyCache.set(key, groups);
  return groups;
}
