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

export interface DipSwitchDescriptor {
  id: string;
  switches: string[];
}

export interface Shift595Descriptor {
  id: string;
  ser: string;
  sck: string;
  rck: string;
  activeLow: boolean;
}

export interface StepperDescriptor {
  id: string;
  a: string;
  b: string;
  c: string;
  d: string;
  activeHigh: boolean;
}

export interface DcMotorDescriptor {
  id: string;
  pwm: string;
  dir?: string;
  activeHigh: boolean;
}

export interface LedMatrixDescriptor {
  id: string;
  rows: string;
  cols: string;
  rowActiveHigh: boolean;
  colActiveLow: boolean;
}

export interface MatrixKeypadDescriptor {
  id: string;
  port: string;
  labels: string[];
}

export interface Ds18b20Descriptor {
  id: string;
  dq: string;
}

export interface At24c02Descriptor {
  id: string;
  scl: string;
  sda: string;
  addr: number;
}

export interface Ds1302Descriptor {
  id: string;
  rst: string;
  sclk: string;
  io: string;
}

export interface RotaryEncoderDescriptor {
  id: string;
  a: string;
  b: string;
  sw: string;
}

export interface AdcPotDescriptor {
  id: string;
  pin: string;
  label: string;
}

export interface OledSsd1306Descriptor {
  id: string;
  scl: string;
  sda: string;
  i2cAddr: number;
}

export interface Ws2812StripDescriptor {
  id: string;
  din: string;
  count: number;
  channel: number;
}

export interface TftLcdDescriptor {
  id: string;
  controller: "st7789" | "ili9341" | "st7735" | "gc9a01";
  width: number;
  height: number;
  round: boolean;
  spiChannel: number;
  sck: string;
  mosi: string;
  dc: string;
  cs?: string;
  rst?: string;
  bl?: string;
}

export interface TrafficLightDescriptor {
  id: string;
  red: string;
  yellow: string;
  green: string;
  activeLow: boolean;
}

export interface ServoSg90Descriptor {
  id: string;
  pwm: string;
  initialAngle: number;
}

export interface EnvSensorDescriptor {
  id: string;
  pin: string;
  kind: "light" | "sound" | "distance";
  label: string;
  threshold: number;
  activeLow: boolean;
}

export interface BoardBlockContext {
  arch: BlockTargetArch;
  mcuModel: string;
  stm32Family: "C0" | "F0" | "G0" | "F1" | "F4" | "L4" | "H7" | "WB";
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
  dipSwitches: DipSwitchDescriptor[];
  shift595s: Shift595Descriptor[];
  steppers: StepperDescriptor[];
  dcMotors: DcMotorDescriptor[];
  ledMatrices: LedMatrixDescriptor[];
  matrixKeypads: MatrixKeypadDescriptor[];
  ds18b20s: Ds18b20Descriptor[];
  at24c02s: At24c02Descriptor[];
  ds1302s: Ds1302Descriptor[];
  rotaryEncoders: RotaryEncoderDescriptor[];
  adcPots: AdcPotDescriptor[];
  oleds: OledSsd1306Descriptor[];
  ws2812Strips: Ws2812StripDescriptor[];
  tfts: TftLcdDescriptor[];
  trafficLights: TrafficLightDescriptor[];
  servos: ServoSg90Descriptor[];
  envSensors: EnvSensorDescriptor[];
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

function detectStm32Family(model: string): "C0" | "F0" | "G0" | "F1" | "F4" | "L4" | "H7" | "WB" {
  const m = model.toLowerCase();
  if (m.startsWith("stm32c0")) return "C0";
  if (m.startsWith("stm32f0")) return "F0";
  if (m.startsWith("stm32g0")) return "G0";
  if (m.startsWith("stm32f4")) return "F4";
  if (m.startsWith("stm32l4")) return "L4";
  if (m.startsWith("stm32h7")) return "H7";
  if (m.startsWith("stm32wb")) return "WB";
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
  const dipSwitches: DipSwitchDescriptor[] = [];
  const shift595s: Shift595Descriptor[] = [];
  const steppers: StepperDescriptor[] = [];
  const dcMotors: DcMotorDescriptor[] = [];
  const ledMatrices: LedMatrixDescriptor[] = [];
  const matrixKeypads: MatrixKeypadDescriptor[] = [];
  const ds18b20s: Ds18b20Descriptor[] = [];
  const at24c02s: At24c02Descriptor[] = [];
  const ds1302s: Ds1302Descriptor[] = [];
  const rotaryEncoders: RotaryEncoderDescriptor[] = [];
  const adcPots: AdcPotDescriptor[] = [];
  const oleds: OledSsd1306Descriptor[] = [];
  const ws2812Strips: Ws2812StripDescriptor[] = [];
  const tfts: TftLcdDescriptor[] = [];
  const trafficLights: TrafficLightDescriptor[] = [];
  const servos: ServoSg90Descriptor[] = [];
  const envSensors: EnvSensorDescriptor[] = [];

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
      case "dip-switch":
        dipSwitches.push({
          id: dev.id,
          switches: dev.pins.switches,
        });
        break;
      case "shift-595":
        shift595s.push({
          id: dev.id,
          ser: dev.pins.ser,
          sck: dev.pins.sck,
          rck: dev.pins.rck,
          activeLow: dev.props?.activeLow ?? false,
        });
        break;
      case "stepper":
        steppers.push({
          id: dev.id,
          a: dev.pins.a,
          b: dev.pins.b,
          c: dev.pins.c,
          d: dev.pins.d,
          activeHigh: dev.props?.activeHigh ?? true,
        });
        break;
      case "dc-motor":
        dcMotors.push({
          id: dev.id,
          pwm: dev.pins.pwm,
          dir: dev.pins.dir,
          activeHigh: dev.props?.activeHigh ?? true,
        });
        break;
      case "led-matrix-8x8":
        ledMatrices.push({
          id: dev.id,
          rows: dev.pins.rows,
          cols: dev.pins.cols,
          rowActiveHigh: dev.props?.rowActiveHigh ?? true,
          colActiveLow: dev.props?.colActiveLow ?? true,
        });
        break;
      case "matrix-keypad":
        matrixKeypads.push({
          id: dev.id,
          port: dev.pins.port,
          labels: dev.props?.labels ?? [
            "1", "2", "3", "A",
            "4", "5", "6", "B",
            "7", "8", "9", "C",
            "*", "0", "#", "D",
          ],
        });
        break;
      case "ds18b20":
        ds18b20s.push({
          id: dev.id,
          dq: dev.pins.dq,
        });
        break;
      case "at24c02":
        at24c02s.push({
          id: dev.id,
          scl: dev.pins.scl,
          sda: dev.pins.sda,
          addr: Math.max(0, Math.min(7, dev.props?.addr ?? 0)),
        });
        break;
      case "ds1302":
        ds1302s.push({
          id: dev.id,
          rst: dev.pins.rst,
          sclk: dev.pins.sclk,
          io: dev.pins.io,
        });
        break;
      case "rotary-encoder":
        rotaryEncoders.push({
          id: dev.id,
          a: dev.pins.a,
          b: dev.pins.b,
          sw: dev.pins.sw,
        });
        break;
      case "adc-pot":
        adcPots.push({
          id: dev.id,
          pin: dev.pins.pin,
          label: dev.props?.label ?? dev.id,
        });
        break;
      case "oled-ssd1306":
        oleds.push({
          id: dev.id,
          scl: dev.pins.scl,
          sda: dev.pins.sda,
          i2cAddr: dev.props?.i2cAddr ?? 0x3c,
        });
        break;
      case "ws2812-strip":
        ws2812Strips.push({
          id: dev.id,
          din: dev.pins.din,
          count: Math.max(1, Math.min(16, dev.props?.count ?? 8)),
          channel: dev.props?.channel ?? 0,
        });
        break;
      case "tft-lcd": {
        const controller = dev.props?.controller ?? "st7789";
        const defaultDims =
          controller === "ili9341"
            ? { width: 240, height: 320, round: false }
            : controller === "st7735"
              ? { width: 128, height: 160, round: false }
              : controller === "gc9a01"
                ? { width: 240, height: 240, round: true }
                : { width: 240, height: 240, round: false };
        tfts.push({
          id: dev.id,
          controller,
          width: Math.max(16, dev.props?.width ?? defaultDims.width),
          height: Math.max(16, dev.props?.height ?? defaultDims.height),
          round: dev.props?.round ?? defaultDims.round,
          spiChannel: dev.props?.spiChannel ?? (arch === "riscv32" ? 2 : 1),
          sck: dev.pins.sck,
          mosi: dev.pins.mosi,
          dc: dev.pins.dc,
          cs: dev.pins.cs,
          rst: dev.pins.rst,
          bl: dev.pins.bl,
        });
        break;
      }
      case "traffic-light":
        trafficLights.push({
          id: dev.id,
          red: dev.pins.red,
          yellow: dev.pins.yellow,
          green: dev.pins.green,
          activeLow: dev.props?.activeLow ?? arch === "mcs51",
        });
        break;
      case "servo-sg90":
        servos.push({
          id: dev.id,
          pwm: dev.pins.pwm,
          initialAngle: dev.props?.initialAngle ?? 90,
        });
        break;
      case "env-sensor": {
        const kind = dev.props?.kind ?? "light";
        const defLabel =
          kind === "sound" ? "声音传感器" : kind === "distance" ? "超声波测距" : "光线传感器";
        envSensors.push({
          id: dev.id,
          pin: dev.pins.pin,
          kind,
          label: dev.props?.label ?? defLabel,
          threshold: dev.props?.threshold ?? 50,
          activeLow: dev.props?.activeLow ?? true,
        });
        break;
      }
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
    dipSwitches,
    shift595s,
    steppers,
    dcMotors,
    ledMatrices,
    matrixKeypads,
    ds18b20s,
    at24c02s,
    ds1302s,
    rotaryEncoders,
    adcPots,
    oleds,
    ws2812Strips,
    tfts,
    trafficLights,
    servos,
    envSensors,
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
