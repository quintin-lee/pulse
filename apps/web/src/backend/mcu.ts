export interface McuSfrDef {
  addr: number;
  name: string;
  resetValue: number;
  group: string;
  watch: boolean;
  editable: boolean;
}

export interface McuFeatures {
  hasTimer2: boolean;
  hasUpperIram: boolean;
  hasAuxr: boolean;
  has1tTimers: boolean;
  hasWdt: boolean;
  hasDualDptr: boolean;
}

export interface McuProfileInfo {
  id: string;
  name: string;
  vendor: string;
  arch: string;
  runtimeEngine?: "rust-native" | "qemu";
  family: string;
  description: string;
  defaultClockHz: number;
  clockMode: "12T" | "6T" | "1T";
  cyclesPerMachine: number;
  flashBase?: number;
  ramBase?: number;
  romSize: number;
  iramSize: number;
  xramSize: number;
  hasExternalBus: boolean;
  portCount: number;
  pinCount?: number;
  irqCount: number;
  supportsWifi?: boolean;
  features: McuFeatures;
  sfrs: McuSfrDef[];
}

export function formatMemorySize(bytes: number): string {
  if (bytes <= 0) return "0B";
  if (bytes >= 1024 && bytes % 1024 === 0) {
    return `${bytes / 1024}KB`;
  }
  return `${bytes}B`;
}
