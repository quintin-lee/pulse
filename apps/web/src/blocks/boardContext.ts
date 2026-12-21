import type { McuProfileInfo } from "../backend/index";
import { getArchPinChoices } from "../board/pinCatalog";
import type { BoardConfig } from "../board/schema";
import type { BlockTargetArch } from "./types";

export interface LedArrayDescriptor {
  id: string;
  port: string;
  activeLow: boolean;
}

export interface SevenSegDescriptor {
  id: string;
  segments: string;
  digits: string;
  segActiveHigh: boolean;
  digActiveLow: boolean;
}

export interface Lcd1602Descriptor {
  id: string;
  data: string;
  rs: string;
  rw: string;
  e: string;
}

export interface RgbLedDescriptor {
  id: string;
  r: string;
  g: string;
  b: string;
  commonAnode: boolean;
}

export interface BuzzerDescriptor {
  id: string;
  pin: string;
  passive: boolean;
}

export interface PushButtonDescriptor {
  id: string;
  buttons: string[];
  labels: string[];
  activeLow: boolean;
}

export interface BoardBlockContext {
  arch: BlockTargetArch;
  mcuModel: string;
  stm32Family: "F0" | "F1" | "F4";
  clockHz: number;
  cyclesPerMachine: 1 | 6 | 12;
  pins: string[];
  ports: string[];
  defaultPin: string;
  defaultPort: string;
  ledArrays: LedArrayDescriptor[];
  sevenSegs: SevenSegDescriptor[];
  lcd1602s: Lcd1602Descriptor[];
  rgbLeds: RgbLedDescriptor[];
  buzzers: BuzzerDescriptor[];
  pushButtons: PushButtonDescriptor[];
}

export function resolveBlockArch(
  mcuProfile: McuProfileInfo | null,
  boardConfig: BoardConfig | null,
): BlockTargetArch {
  if (mcuProfile?.arch === "arm-cm") return "arm-cm";
  if (mcuProfile?.arch === "riscv32" || mcuProfile?.arch === "xtensa") {
    return "riscv32";
  }
  const model = (mcuProfile?.id ?? boardConfig?.mcu.model ?? "").toLowerCase();
  if (model.startsWith("stm32")) return "arm-cm";
  if (model.startsWith("esp32")) return "riscv32";
  return "mcs51";
}

function detectStm32Family(model: string): "F0" | "F1" | "F4" {
  const m = model.toLowerCase();
  if (m.startsWith("stm32f0")) return "F0";
  if (m.startsWith("stm32f4")) return "F4";
  return "F1";
}

/** 从当前板卡与 MCU 配置提取图形化积木所需的引脚、外设与时钟上下文 */
export function extractBoardBlockContext(
  boardConfig: BoardConfig | null,
  mcuProfile: McuProfileInfo | null,
): BoardBlockContext {
  const arch = resolveBlockArch(mcuProfile, boardConfig);
  const mcuModel = mcuProfile?.id ?? boardConfig?.mcu.model ?? "stc89c52rc";
  const pinChoices = getArchPinChoices(mcuModel);
  const clockHz =
    mcuProfile?.defaultClockHz ?? boardConfig?.mcu.clockHz ?? 11_059_200;
  const clockMode = boardConfig?.mcu.clockMode ?? "12T";
  const cyclesPerMachine: 1 | 6 | 12 =
    clockMode === "1T" ? 1 : clockMode === "6T" ? 6 : 12;

  const ledArrays: LedArrayDescriptor[] = [];
  const sevenSegs: SevenSegDescriptor[] = [];
  const lcd1602s: Lcd1602Descriptor[] = [];
  const rgbLeds: RgbLedDescriptor[] = [];
  const buzzers: BuzzerDescriptor[] = [];
  const pushButtons: PushButtonDescriptor[] = [];

  for (const dev of boardConfig?.devices ?? []) {
    switch (dev.type) {
      case "led-array":
        ledArrays.push({
          id: dev.id,
          port: dev.pins.port,
          activeLow: dev.props?.activeLow ?? arch === "mcs51",
        });
        break;
      case "seven-seg-4":
        sevenSegs.push({
          id: dev.id,
          segments: dev.pins.segments,
          digits: dev.pins.digits,
          segActiveHigh: dev.props?.segActiveHigh ?? true,
          digActiveLow: dev.props?.digActiveLow ?? true,
        });
        break;
      case "lcd1602":
        lcd1602s.push({
          id: dev.id,
          data: dev.pins.data,
          rs: dev.pins.rs,
          rw: dev.pins.rw,
          e: dev.pins.e,
        });
        break;
      case "rgb-led":
        rgbLeds.push({
          id: dev.id,
          r: dev.pins.r,
          g: dev.pins.g,
          b: dev.pins.b,
          commonAnode: dev.props?.commonAnode ?? arch === "mcs51",
        });
        break;
      case "buzzer":
        buzzers.push({
          id: dev.id,
          pin: dev.pins.pin,
          passive: (dev.props?.type ?? "passive") === "passive",
        });
        break;
      case "push-buttons":
        pushButtons.push({
          id: dev.id,
          buttons: dev.pins.buttons,
          labels:
            dev.props?.labels ??
            dev.pins.buttons.map((_, i) => `K${i + 1}`),
          activeLow: dev.props?.activeLow ?? true,
        });
        break;
      default:
        break;
    }
  }

  const defaultPin =
    arch === "arm-cm"
      ? "PA0"
      : arch === "riscv32"
        ? "GPIO2"
        : "P1.0";
  const defaultPort =
    ledArrays[0]?.port ?? (arch === "arm-cm" ? "PA" : "P1");

  return {
    arch,
    mcuModel,
    stm32Family: detectStm32Family(mcuModel),
    clockHz,
    cyclesPerMachine,
    pins: pinChoices.pins,
    ports: pinChoices.ports,
    defaultPin: pinChoices.pins.includes(defaultPin as never)
      ? defaultPin
      : (pinChoices.pins[0] ?? defaultPin),
    defaultPort: pinChoices.ports.includes(defaultPort as never)
      ? defaultPort
      : (pinChoices.ports[0] ?? defaultPort),
    ledArrays,
    sevenSegs,
    lcd1602s,
    rgbLeds,
    buzzers,
    pushButtons,
  };
}

/** 查找指定 ID 的板载外设；未找到时回退至首个同类型外设或默认配置并记录告警 */
export function resolveDeviceOrFallback<T extends { id: string }>(
  list: readonly T[],
  deviceId: string,
  fallback: T,
  label: string,
  warnings: string[],
): T {
  const exact = list.find((d) => d.id === deviceId);
  if (exact) return exact;
  if (list.length > 0) {
    warnings.push(`当前板卡未找到 ${label} "${deviceId}"，已自动回退到 "${list[0].id}"`);
    return list[0];
  }
  warnings.push(`当前板卡缺少 ${label} "${deviceId}"，已使用默认引脚生成代码`);
  return fallback;
}
