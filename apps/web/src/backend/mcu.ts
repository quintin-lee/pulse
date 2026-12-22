export interface McuSfrDef {
  addr: number;
  name: string;
  resetValue: number;
  group: string;
  watch: boolean;
  editable: boolean;
}

export interface Mcs51Features {
  arch: "mcs51";
  hasTimer2: boolean;
  hasUpperIram: boolean;
  hasAuxr: boolean;
  has1tTimers: boolean;
  hasWdt: boolean;
  hasDualDptr: boolean;
}

export interface ArmCmFeatures {
  arch: "arm-cm";
  hasFpu: boolean;
  hasDma: boolean;
  hasCcmRam: boolean;
  hasIwdg: boolean;
  caps: number;
}

/** 与 crates/pulse-arm-cm/src/periph/caps.rs 保持一致的能力掩码位定义 */
export const ARM_CAP = {
  ETH: 1 << 0,
  DCMI: 1 << 1,
  CAN: 1 << 2,
  RNG: 1 << 3,
  OTG_HS: 1 << 4,
  FSMC: 1 << 5,
  P2P: 1 << 6,
  TIM15_17: 1 << 7,
  SPI4: 1 << 8,
  SPI5: 1 << 9,
  I2C4: 1 << 10,
  I2C5: 1 << 11,
  USBPD: 1 << 12,
  LSE: 1 << 13,
  CSS: 1 << 14,
} as const;

export function armCaps(profile?: McuProfileInfo | null): number {
  return profile?.features.arch === "arm-cm" ? profile.features.caps : 0;
}

export interface Riscv32Features {
  arch: "riscv32";
  hasUsbJtag: boolean;
  hasLedc: boolean;
  hasSarAdc: boolean;
}

export interface XtensaFeatures {
  arch: "xtensa";
  dualCore: boolean;
  hasOpeneth: boolean;
  hasPsram: boolean;
}

export type McuFeatures =
  | Mcs51Features
  | ArmCmFeatures
  | Riscv32Features
  | XtensaFeatures;

export function mcs51Features(profile?: McuProfileInfo | null): Mcs51Features | null {
  return profile?.features.arch === "mcs51" ? profile.features : null;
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
