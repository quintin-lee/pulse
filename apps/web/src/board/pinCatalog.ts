import type { McuProfileInfo } from "../backend/index";
import type { PinName, PortName } from "./schema";

export interface MultiArchPinDef {
  pinId: number;
  name: string;
  bankLabel: string;
}

export interface PinGroup {
  label: string;
  pins: Array<{ id: string; shortLabel: string }>;
}

const FALLBACK_PINS_MCS51 = ["P1.0", "P1.1", "P1.2", "P1.3", "P3.1", "P3.2"] as const;
const FALLBACK_PINS_ARM = ["PA0", "PA1", "PA2", "PA3", "PA9", "PA10"] as const;
const FALLBACK_PINS_ESP = ["GPIO2", "GPIO4", "GPIO5", "GPIO6", "GPIO7", "GPIO8"] as const;

/** 构建 STM32 / ESP32 多架构扁平引脚目录与封装标签（供 PinoutPanel 使用） */
export function buildMultiArchPins(profile: McuProfileInfo): {
  packageLabel: string;
  pins: MultiArchPinDef[];
  banks: string[];
} {
  if (profile.arch === "arm-cm") {
    const portCount = Math.max(
      1,
      Math.min(9, profile.portCount || Math.ceil((profile.pinCount || 48) / 16)),
    );
    const banks: string[] = [];
    const pins: MultiArchPinDef[] = [];
    for (let b = 0; b < portCount; b++) {
      const bankName = `P${String.fromCharCode(65 + b)}`;
      banks.push(bankName);
      for (let bit = 0; bit < 16; bit++) {
        pins.push({
          pinId: b * 16 + bit,
          name: `${bankName}${bit}`,
          bankLabel: bankName,
        });
      }
    }
    const pkg =
      profile.family === "STM32F4"
        ? "LQFP-144"
        : profile.family === "STM32H7"
          ? "LQFP-100"
          : `LQFP-${profile.pinCount || 48}`;
    return { packageLabel: pkg, pins, banks };
  }
  const totalPins = Math.max(1, profile.pinCount || (profile.arch === "riscv32" ? 22 : 40));
  const banks: string[] = [];
  const pins: MultiArchPinDef[] = [];
  for (let i = 0; i < totalPins; i++) {
    const groupStart = Math.floor(i / 16) * 16;
    const bankLabel = `GPIO${groupStart}–${Math.min(totalPins - 1, groupStart + 15)}`;
    if (!banks.includes(bankLabel)) banks.push(bankLabel);
    pins.push({
      pinId: i,
      name: `GPIO${i}`,
      bankLabel,
    });
  }
  const pkg = profile.arch === "riscv32" ? `QFN-${totalPins}` : `${totalPins}-Pin`;
  return { packageLabel: pkg, pins, banks };
}

/** 按端口/分组构建全架构可选引脚列表（供 LogicAnalyzerDrawer 等组件使用） */
export function buildPinGroups(mcuProfile: McuProfileInfo | null): PinGroup[] {
  const arch = mcuProfile?.arch ?? "mcs51";
  if (arch === "arm-cm") {
    const portCount = Math.min(9, Math.max(1, mcuProfile?.portCount ?? 3));
    return Array.from({ length: portCount }, (_, p) => {
      const prefix = `P${String.fromCharCode(65 + p)}`;
      return {
        label: prefix,
        pins: Array.from({ length: 16 }, (_, b) => ({
          id: `${prefix}${b}`,
          shortLabel: `${b}`,
        })),
      };
    });
  }
  if (arch === "riscv32" || arch === "xtensa") {
    const pinCount = Math.min(48, Math.max(8, mcuProfile?.pinCount ?? 22));
    const groups: PinGroup[] = [];
    for (let start = 0; start < pinCount; start += 8) {
      const end = Math.min(pinCount, start + 8);
      groups.push({
        label: `G${start}`,
        pins: Array.from({ length: end - start }, (_, i) => {
          const n = start + i;
          return { id: `GPIO${n}`, shortLabel: `${n}` };
        }),
      });
    }
    return groups;
  }
  const portCount = Math.min(4, Math.max(1, mcuProfile?.portCount ?? 4));
  return Array.from({ length: portCount }, (_, p) => ({
    label: `P${p}`,
    pins: Array.from({ length: 8 }, (_, b) => ({
      id: `P${p}.${b}`,
      shortLabel: `.${b}`,
    })),
  }));
}

/** 按架构返回默认回退观测引脚 */
export function fallbackPinsForArch(arch: string | undefined): readonly string[] {
  if (arch === "arm-cm") return FALLBACK_PINS_ARM;
  if (arch === "riscv32" || arch === "xtensa") return FALLBACK_PINS_ESP;
  return FALLBACK_PINS_MCS51;
}

const MCS51_PORTS: PortName[] = ["P0", "P1", "P2", "P3"];
const MCS51_PINS: PinName[] = MCS51_PORTS.flatMap((p) =>
  Array.from({ length: 8 }, (_, b) => `${p}.${b}` as PinName),
);
const STM32_PORTS_BASE: PortName[] = ["PA", "PB", "PC"];
const STM32_PORTS_WB: PortName[] = ["PA", "PB", "PC", "PD", "PE"];
const STM32_PORTS_CG: PortName[] = ["PA", "PB", "PC", "PD", "PE", "PF"];
const STM32_PORTS_L4: PortName[] = ["PA", "PB", "PC", "PD", "PE", "PF", "PG", "PH"];
const STM32_PORTS_F4: PortName[] = ["PA", "PB", "PC", "PD", "PE", "PF", "PG", "PH", "PI"];

/** 根据 MCU 型号输出板卡编辑器可选端口与引脚列表 */
export function getArchPinChoices(model: string): {
  ports: PortName[];
  pins: PinName[];
  isArm: boolean;
  isEsp: boolean;
} {
  const m = model.trim().toLowerCase();
  if (m.startsWith("stm32f4") || m.startsWith("stm32h7")) {
    const pins = STM32_PORTS_F4.flatMap((p) =>
      Array.from({ length: 16 }, (_, b) => `${p}${b}` as PinName),
    );
    return { ports: STM32_PORTS_F4, pins, isArm: true, isEsp: false };
  }
  if (m.startsWith("stm32l4")) {
    const pins = STM32_PORTS_L4.flatMap((p) =>
      Array.from({ length: 16 }, (_, b) => `${p}${b}` as PinName),
    );
    return { ports: STM32_PORTS_L4, pins, isArm: true, isEsp: false };
  }
  if (m.startsWith("stm32c0") || m.startsWith("stm32g0")) {
    const pins = STM32_PORTS_CG.flatMap((p) =>
      Array.from({ length: 16 }, (_, b) => `${p}${b}` as PinName),
    );
    return { ports: STM32_PORTS_CG, pins, isArm: true, isEsp: false };
  }
  if (m.startsWith("stm32wb")) {
    const pins = STM32_PORTS_WB.flatMap((p) =>
      Array.from({ length: 16 }, (_, b) => `${p}${b}` as PinName),
    );
    return { ports: STM32_PORTS_WB, pins, isArm: true, isEsp: false };
  }
  if (m.startsWith("stm32")) {
    const pins = STM32_PORTS_BASE.flatMap((p) =>
      Array.from({ length: 16 }, (_, b) => `${p}${b}` as PinName),
    );
    return { ports: STM32_PORTS_BASE, pins, isArm: true, isEsp: false };
  }
  if (m.startsWith("esp32")) {
    const count = m.includes("c3") ? 22 : m.includes("s3") ? 49 : 40;
    const pins = Array.from({ length: count }, (_, i) => `GPIO${i}` as PinName);
    return { ports: MCS51_PORTS, pins, isArm: false, isEsp: true };
  }
  return { ports: MCS51_PORTS, pins: MCS51_PINS, isArm: false, isEsp: false };
}
