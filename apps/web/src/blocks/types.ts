import type { BoardBlockContext } from "./boardContext";

export const BLOCK_PROGRAM_SCHEMA = "pulseblocks/v1" as const;

export type BlockTargetArch = "mcs51" | "arm-cm" | "riscv32";
export type BlockCategory = "control" | "gpio" | "devices" | "uart" | "vars";

export type BinaryOp =
  | "+"
  | "-"
  | "*"
  | "/"
  | "%"
  | "&"
  | "|"
  | "^"
  | "<<"
  | ">>"
  | "=="
  | "!="
  | "<"
  | ">"
  | "<="
  | ">="
  | "&&"
  | "||";

export type UnaryOp = "~" | "!";

export type Ds1302Field =
  | "hour"
  | "minute"
  | "second"
  | "year"
  | "month"
  | "day"
  | "weekday";

export const DS1302_FIELD_LABELS: Record<Ds1302Field, string> = {
  hour: "时",
  minute: "分",
  second: "秒",
  year: "年",
  month: "月",
  day: "日",
  weekday: "星期",
};

export const TFT_COLOR_PRESETS: ReadonlyArray<{
  label: string;
  value: number;
  hex: string;
}> = [
  { label: "黑", value: 0x0000, hex: "#000000" },
  { label: "深蓝", value: 0x0843, hex: "#080818" },
  { label: "白", value: 0xffff, hex: "#ffffff" },
  { label: "红", value: 0xf800, hex: "#ff0000" },
  { label: "橙", value: 0xfd20, hex: "#ffa400" },
  { label: "黄", value: 0xffe0, hex: "#ffff00" },
  { label: "绿", value: 0x07e0, hex: "#00ff00" },
  { label: "青", value: 0x07ff, hex: "#00ffff" },
  { label: "海蓝", value: 0x03bf, hex: "#0074ff" },
  { label: "蓝", value: 0x001f, hex: "#0000ff" },
  { label: "紫", value: 0xf81f, hex: "#ff00ff" },
];

export type TftTouchField = "pressed" | "x" | "y";

export const TFT_TOUCH_FIELD_LABELS: Record<TftTouchField, string> = {
  pressed: "是否按下",
  x: "X 坐标",
  y: "Y 坐标",
};

export type ExprNode =
  | { kind: "number"; value: number; hex?: boolean }
  | { kind: "var"; name: string }
  | { kind: "pin_read"; pin: string }
  | { kind: "port_read"; port: string }
  | { kind: "button_pressed"; deviceId: string; index: number }
  | { kind: "dip_read"; deviceId: string; index: number }
  | { kind: "keypad_scan"; deviceId: string }
  | { kind: "ds18b20_read_c"; deviceId: string }
  | { kind: "at24c02_read"; deviceId: string; addr: ExprNode }
  | { kind: "ds1302_read"; deviceId: string; field: Ds1302Field }
  | { kind: "encoder_step"; deviceId: string }
  | { kind: "encoder_button"; deviceId: string }
  | { kind: "adc_read"; deviceId: string }
  | { kind: "tft_touch"; deviceId: string; field: TftTouchField }
  | { kind: "uart_available" }
  | { kind: "uart_read" }
  | { kind: "binary"; op: BinaryOp; left: ExprNode; right: ExprNode }
  | { kind: "unary"; op: UnaryOp; operand: ExprNode };

export type BlockNode = (
  | { id: string; type: "delay_ms"; ms: number }
  | { id: string; type: "repeat"; times: number; body: BlockNode[] }
  | {
      id: string;
      type: "for_range";
      varName: string;
      from: number;
      to: number;
      step: number;
      body: BlockNode[];
    }
  | { id: string; type: "break_loop" }
  | { id: string; type: "continue_loop" }
  | { id: string; type: "while_cond"; cond: ExprNode; body: BlockNode[] }
  | {
      id: string;
      type: "if_else";
      cond: ExprNode;
      thenBody: BlockNode[];
      elseBody: BlockNode[];
    }
  | { id: string; type: "comment"; text: string }
  | { id: string; type: "call_func"; funcName: string }
  | { id: string; type: "var_set"; name: string; value: ExprNode }
  | { id: string; type: "var_change"; name: string; delta: number }
  | { id: string; type: "pin_write"; pin: string; level: 0 | 1 }
  | { id: string; type: "pin_toggle"; pin: string }
  | { id: string; type: "port_write"; port: string; value: ExprNode }
  | { id: string; type: "led_array_write"; deviceId: string; mask: ExprNode }
  | {
      id: string;
      type: "led_array_bit";
      deviceId: string;
      index: number;
      on: boolean;
    }
  | { id: string; type: "seven_seg_show"; deviceId: string; value: ExprNode }
  | {
      id: string;
      type: "lcd1602_print";
      deviceId: string;
      row: 0 | 1;
      col: number;
      text: string;
    }
  | {
      id: string;
      type: "lcd1602_print_expr";
      deviceId: string;
      row: 0 | 1;
      col: number;
      label: string;
      value: ExprNode;
    }
  | { id: string; type: "lcd1602_clear"; deviceId: string }
  | {
      id: string;
      type: "rgb_led_set";
      deviceId: string;
      r: boolean;
      g: boolean;
      b: boolean;
    }
  | {
      id: string;
      type: "buzzer_beep";
      deviceId: string;
      freqHz: number;
      durationMs: number;
    }
  | { id: string; type: "shift595_write"; deviceId: string; value: ExprNode }
  | {
      id: string;
      type: "stepper_step";
      deviceId: string;
      steps: number;
      dir: "cw" | "ccw";
      delayMs: number;
    }
  | {
      id: string;
      type: "dc_motor_set";
      deviceId: string;
      on: boolean;
      forward: boolean;
    }
  | {
      id: string;
      type: "led_matrix_row";
      deviceId: string;
      row: ExprNode;
      pattern: ExprNode;
    }
  | {
      id: string;
      type: "at24c02_write";
      deviceId: string;
      addr: ExprNode;
      value: ExprNode;
    }
  | {
      id: string;
      type: "ds1302_set_time";
      deviceId: string;
      hour: ExprNode;
      minute: ExprNode;
      second: ExprNode;
    }
  | { id: string; type: "oled_clear"; deviceId: string }
  | {
      id: string;
      type: "oled_print";
      deviceId: string;
      page: number;
      col: number;
      text: string;
    }
  | {
      id: string;
      type: "oled_print_expr";
      deviceId: string;
      page: number;
      col: number;
      label: string;
      value: ExprNode;
    }
  | {
      id: string;
      type: "ws2812_set_all";
      deviceId: string;
      r: ExprNode;
      g: ExprNode;
      b: ExprNode;
    }
  | {
      id: string;
      type: "ws2812_set_pixel";
      deviceId: string;
      index: ExprNode;
      r: ExprNode;
      g: ExprNode;
      b: ExprNode;
    }
  | {
      id: string;
      type: "ws2812_show";
      deviceId: string;
    }
  | {
      id: string;
      type: "tft_clear";
      deviceId: string;
      color: number;
    }
  | {
      id: string;
      type: "tft_fill_rect";
      deviceId: string;
      x: ExprNode;
      y: ExprNode;
      w: ExprNode;
      h: ExprNode;
      color: number;
    }
  | {
      id: string;
      type: "tft_print";
      deviceId: string;
      x: number;
      y: number;
      text: string;
      color: number;
      bg: number;
      scale: 1 | 2;
    }
  | {
      id: string;
      type: "tft_print_expr";
      deviceId: string;
      x: number;
      y: number;
      label: string;
      value: ExprNode;
      color: number;
      bg: number;
      scale: 1 | 2;
    }
  | { id: string; type: "uart_init"; baud: 9600 | 115200 }
  | { id: string; type: "uart_print"; text: string; newline: boolean }
  | {
      id: string;
      type: "uart_print_expr";
      label: string;
      value: ExprNode;
      newline: boolean;
    }
) & { disabled?: boolean };

export type BlockType = BlockNode["type"];

export interface BlockFunctionDef {
  id: string;
  name: string;
  body: BlockNode[];
}

export interface BlockProgram {
  schema: typeof BLOCK_PROGRAM_SCHEMA;
  name: string;
  setup: BlockNode[];
  loop: BlockNode[];
  functions?: BlockFunctionDef[];
}

export interface GeneratedCResult {
  arch: BlockTargetArch;
  fileName: string;
  code: string;
  lineToBlockId: Map<number, string>;
  blockIdToLine: Map<string, number>;
  warnings: string[];
}

export type BoardDeviceListKey =
  | "ledArrays"
  | "sevenSegs"
  | "lcd1602s"
  | "rgbLeds"
  | "buzzers"
  | "pushButtons"
  | "dipSwitches"
  | "shift595s"
  | "steppers"
  | "dcMotors"
  | "ledMatrices"
  | "matrixKeypads"
  | "ds18b20s"
  | "at24c02s"
  | "ds1302s"
  | "rotaryEncoders"
  | "adcPots"
  | "oleds"
  | "ws2812Strips"
  | "tfts";

export interface BlockMeta {
  type: BlockType;
  category: BlockCategory;
  label: string;
  color: string;
  isContainer: boolean;
  archOnly?: readonly BlockTargetArch[];
  deviceKey?: BoardDeviceListKey;
  defaultNode: (ctx: BoardBlockContext, id: string) => BlockNode;
}

export interface BlockAvailability {
  available: boolean;
  reason: "arch" | "device" | null;
  badge: string | null;
}

export function getBlockAvailability(
  meta: Pick<BlockMeta, "archOnly" | "deviceKey">,
  ctx: BoardBlockContext,
): BlockAvailability {
  if (meta.archOnly && !meta.archOnly.includes(ctx.arch)) {
    return { available: false, reason: "arch", badge: "仅32位" };
  }
  if (meta.deviceKey && ctx[meta.deviceKey].length === 0) {
    return { available: false, reason: "device", badge: "未挂载" };
  }
  return { available: true, reason: null, badge: null };
}

export const BLOCK_CATEGORY_META: ReadonlyArray<{
  id: BlockCategory;
  label: string;
  color: string;
}> = [
  { id: "control", label: "控制", color: "#f59e0b" },
  { id: "gpio", label: "引脚", color: "#3b82f6" },
  { id: "devices", label: "外设", color: "#22c55e" },
  { id: "uart", label: "串口", color: "#06b6d4" },
  { id: "vars", label: "变量", color: "#a855f7" },
];

export const BINARY_OPS: ReadonlyArray<BinaryOp> = [
  "+",
  "-",
  "*",
  "/",
  "%",
  "&",
  "|",
  "^",
  "<<",
  ">>",
  "==",
  "!=",
  "<",
  ">",
  "<=",
  ">=",
  "&&",
  "||",
];

export const BLOCK_CATALOG: ReadonlyArray<BlockMeta> = [
  {
    type: "delay_ms",
    category: "control",
    label: "延时 (ms)",
    color: "#f59e0b",
    isContainer: false,
    defaultNode: (_ctx, id) => ({ id, type: "delay_ms", ms: 200 }),
  },
  {
    type: "repeat",
    category: "control",
    label: "重复执行 N 次",
    color: "#f59e0b",
    isContainer: true,
    defaultNode: (_ctx, id) => ({ id, type: "repeat", times: 4, body: [] }),
  },
  {
    type: "for_range",
    category: "control",
    label: "计数循环 (for)",
    color: "#f59e0b",
    isContainer: true,
    defaultNode: (_ctx, id) => ({
      id,
      type: "for_range",
      varName: "i",
      from: 0,
      to: 7,
      step: 1,
      body: [],
    }),
  },
  {
    type: "break_loop",
    category: "control",
    label: "跳出循环 (break)",
    color: "#f59e0b",
    isContainer: false,
    defaultNode: (_ctx, id) => ({ id, type: "break_loop" }),
  },
  {
    type: "continue_loop",
    category: "control",
    label: "跳过本次 (continue)",
    color: "#f59e0b",
    isContainer: false,
    defaultNode: (_ctx, id) => ({ id, type: "continue_loop" }),
  },
  {
    type: "while_cond",
    category: "control",
    label: "当条件成立时循环",
    color: "#f59e0b",
    isContainer: true,
    defaultNode: (_ctx, id) => ({
      id,
      type: "while_cond",
      cond: { kind: "number", value: 1 },
      body: [],
    }),
  },
  {
    type: "if_else",
    category: "control",
    label: "如果 / 否则",
    color: "#f59e0b",
    isContainer: true,
    defaultNode: (ctx, id) => ({
      id,
      type: "if_else",
      cond:
        ctx.pushButtons.length > 0
          ? {
              kind: "button_pressed",
              deviceId: ctx.pushButtons[0].id,
              index: 0,
            }
          : {
              kind: "binary",
              op: "==",
              left: { kind: "var", name: "count" },
              right: { kind: "number", value: 0 },
            },
      thenBody: [],
      elseBody: [],
    }),
  },
  {
    type: "comment",
    category: "control",
    label: "注释",
    color: "#64748b",
    isContainer: false,
    defaultNode: (_ctx, id) => ({ id, type: "comment", text: "说明" }),
  },
  {
    type: "call_func",
    category: "control",
    label: "调用子程序",
    color: "#f59e0b",
    isContainer: false,
    defaultNode: (_ctx, id) => ({ id, type: "call_func", funcName: "my_func" }),
  },
  {
    type: "pin_write",
    category: "gpio",
    label: "设置引脚电平",
    color: "#3b82f6",
    isContainer: false,
    defaultNode: (ctx, id) => ({
      id,
      type: "pin_write",
      pin: ctx.defaultPin,
      level: 0,
    }),
  },
  {
    type: "pin_toggle",
    category: "gpio",
    label: "翻转引脚电平",
    color: "#3b82f6",
    isContainer: false,
    defaultNode: (ctx, id) => ({
      id,
      type: "pin_toggle",
      pin: ctx.defaultPin,
    }),
  },
  {
    type: "port_write",
    category: "gpio",
    label: "写入整个端口",
    color: "#3b82f6",
    isContainer: false,
    defaultNode: (ctx, id) => ({
      id,
      type: "port_write",
      port: ctx.defaultPort,
      value: { kind: "number", value: 0x55, hex: true },
    }),
  },
  {
    type: "led_array_write",
    category: "devices",
    label: "LED 阵列写入掩码",
    color: "#22c55e",
    isContainer: false,
    deviceKey: "ledArrays",
    defaultNode: (ctx, id) => ({
      id,
      type: "led_array_write",
      deviceId: ctx.ledArrays[0]?.id ?? "led",
      mask: { kind: "var", name: "mask" },
    }),
  },
  {
    type: "led_array_bit",
    category: "devices",
    label: "LED 阵列单灯开关",
    color: "#22c55e",
    isContainer: false,
    deviceKey: "ledArrays",
    defaultNode: (ctx, id) => ({
      id,
      type: "led_array_bit",
      deviceId: ctx.ledArrays[0]?.id ?? "led",
      index: 0,
      on: true,
    }),
  },
  {
    type: "seven_seg_show",
    category: "devices",
    label: "数码管显示数字",
    color: "#22c55e",
    isContainer: false,
    deviceKey: "sevenSegs",
    defaultNode: (ctx, id) => ({
      id,
      type: "seven_seg_show",
      deviceId: ctx.sevenSegs[0]?.id ?? "seg4",
      value: { kind: "var", name: "count" },
    }),
  },
  {
    type: "lcd1602_print",
    category: "devices",
    label: "LCD1602 显示文本",
    color: "#22c55e",
    isContainer: false,
    deviceKey: "lcd1602s",
    defaultNode: (ctx, id) => ({
      id,
      type: "lcd1602_print",
      deviceId: ctx.lcd1602s[0]?.id ?? "lcd",
      row: 0,
      col: 0,
      text: "Hello Pulse!",
    }),
  },
  {
    type: "lcd1602_print_expr",
    category: "devices",
    label: "LCD1602 显示数值",
    color: "#22c55e",
    isContainer: false,
    deviceKey: "lcd1602s",
    defaultNode: (ctx, id) => ({
      id,
      type: "lcd1602_print_expr",
      deviceId: ctx.lcd1602s[0]?.id ?? "lcd",
      row: 1,
      col: 0,
      label: "Val:",
      value: { kind: "var", name: "count" },
    }),
  },
  {
    type: "lcd1602_clear",
    category: "devices",
    label: "LCD1602 清屏",
    color: "#22c55e",
    isContainer: false,
    deviceKey: "lcd1602s",
    defaultNode: (ctx, id) => ({
      id,
      type: "lcd1602_clear",
      deviceId: ctx.lcd1602s[0]?.id ?? "lcd",
    }),
  },
  {
    type: "rgb_led_set",
    category: "devices",
    label: "RGB 三色灯设置",
    color: "#22c55e",
    isContainer: false,
    deviceKey: "rgbLeds",
    defaultNode: (ctx, id) => ({
      id,
      type: "rgb_led_set",
      deviceId: ctx.rgbLeds[0]?.id ?? "rgb",
      r: true,
      g: false,
      b: false,
    }),
  },
  {
    type: "buzzer_beep",
    category: "devices",
    label: "蜂鸣器发声",
    color: "#22c55e",
    isContainer: false,
    deviceKey: "buzzers",
    defaultNode: (ctx, id) => ({
      id,
      type: "buzzer_beep",
      deviceId: ctx.buzzers[0]?.id ?? "buzzer",
      freqHz: 1000,
      durationMs: 120,
    }),
  },
  {
    type: "shift595_write",
    category: "devices",
    label: "74HC595 输出字节",
    color: "#22c55e",
    isContainer: false,
    deviceKey: "shift595s",
    defaultNode: (ctx, id) => ({
      id,
      type: "shift595_write",
      deviceId: ctx.shift595s[0]?.id ?? "hc595",
      value: { kind: "number", value: 0xaa, hex: true },
    }),
  },
  {
    type: "stepper_step",
    category: "devices",
    label: "步进电机转动",
    color: "#22c55e",
    isContainer: false,
    deviceKey: "steppers",
    defaultNode: (ctx, id) => ({
      id,
      type: "stepper_step",
      deviceId: ctx.steppers[0]?.id ?? "stepper",
      steps: 8,
      dir: "cw",
      delayMs: 5,
    }),
  },
  {
    type: "dc_motor_set",
    category: "devices",
    label: "直流电机控制",
    color: "#22c55e",
    isContainer: false,
    deviceKey: "dcMotors",
    defaultNode: (ctx, id) => ({
      id,
      type: "dc_motor_set",
      deviceId: ctx.dcMotors[0]?.id ?? "motor",
      on: true,
      forward: true,
    }),
  },
  {
    type: "led_matrix_row",
    category: "devices",
    label: "8×8 点阵写一行",
    color: "#22c55e",
    isContainer: false,
    deviceKey: "ledMatrices",
    defaultNode: (ctx, id) => ({
      id,
      type: "led_matrix_row",
      deviceId: ctx.ledMatrices[0]?.id ?? "matrix",
      row: { kind: "number", value: 0 },
      pattern: { kind: "number", value: 0xaa, hex: true },
    }),
  },
  {
    type: "at24c02_write",
    category: "devices",
    label: "AT24C02 写入 EEPROM",
    color: "#22c55e",
    isContainer: false,
    deviceKey: "at24c02s",
    defaultNode: (ctx, id) => ({
      id,
      type: "at24c02_write",
      deviceId: ctx.at24c02s[0]?.id ?? "eeprom",
      addr: { kind: "number", value: 0, hex: true },
      value: { kind: "var", name: "count" },
    }),
  },
  {
    type: "ds1302_set_time",
    category: "devices",
    label: "DS1302 设置时间",
    color: "#22c55e",
    isContainer: false,
    deviceKey: "ds1302s",
    defaultNode: (ctx, id) => ({
      id,
      type: "ds1302_set_time",
      deviceId: ctx.ds1302s[0]?.id ?? "ds1302",
      hour: { kind: "number", value: 12 },
      minute: { kind: "number", value: 0 },
      second: { kind: "number", value: 0 },
    }),
  },
  {
    type: "oled_clear",
    category: "devices",
    label: "OLED 清屏",
    color: "#22c55e",
    isContainer: false,
    archOnly: ["arm-cm", "riscv32"],
    deviceKey: "oleds",
    defaultNode: (ctx, id) => ({
      id,
      type: "oled_clear",
      deviceId: ctx.oleds[0]?.id ?? "oled",
    }),
  },
  {
    type: "oled_print",
    category: "devices",
    label: "OLED 显示文本",
    color: "#22c55e",
    isContainer: false,
    archOnly: ["arm-cm", "riscv32"],
    deviceKey: "oleds",
    defaultNode: (ctx, id) => ({
      id,
      type: "oled_print",
      deviceId: ctx.oleds[0]?.id ?? "oled",
      page: 0,
      col: 0,
      text: "HELLO PULSE",
    }),
  },
  {
    type: "oled_print_expr",
    category: "devices",
    label: "OLED 显示数值",
    color: "#22c55e",
    isContainer: false,
    archOnly: ["arm-cm", "riscv32"],
    deviceKey: "oleds",
    defaultNode: (ctx, id) => ({
      id,
      type: "oled_print_expr",
      deviceId: ctx.oleds[0]?.id ?? "oled",
      page: 2,
      col: 0,
      label: "VAL=",
      value: { kind: "adc_read", deviceId: ctx.adcPots[0]?.id ?? "pot" },
    }),
  },
  {
    type: "ws2812_set_all",
    category: "devices",
    label: "WS2812 灯带全亮颜色",
    color: "#22c55e",
    isContainer: false,
    archOnly: ["arm-cm", "riscv32"],
    deviceKey: "ws2812Strips",
    defaultNode: (ctx, id) => ({
      id,
      type: "ws2812_set_all",
      deviceId: ctx.ws2812Strips[0]?.id ?? "ws2812",
      r: { kind: "number", value: 0 },
      g: { kind: "number", value: 128 },
      b: { kind: "number", value: 255 },
    }),
  },
  {
    type: "ws2812_set_pixel",
    category: "devices",
    label: "WS2812 设置单颗灯珠",
    color: "#22c55e",
    isContainer: false,
    archOnly: ["arm-cm", "riscv32"],
    deviceKey: "ws2812Strips",
    defaultNode: (ctx, id) => ({
      id,
      type: "ws2812_set_pixel",
      deviceId: ctx.ws2812Strips[0]?.id ?? "ws2812",
      index: { kind: "number", value: 0 },
      r: { kind: "number", value: 0 },
      g: { kind: "number", value: 180 },
      b: { kind: "number", value: 255 },
    }),
  },
  {
    type: "ws2812_show",
    category: "devices",
    label: "WS2812 刷新灯带",
    color: "#22c55e",
    isContainer: false,
    archOnly: ["arm-cm", "riscv32"],
    deviceKey: "ws2812Strips",
    defaultNode: (ctx, id) => ({
      id,
      type: "ws2812_show",
      deviceId: ctx.ws2812Strips[0]?.id ?? "ws2812",
    }),
  },
  {
    type: "tft_clear",
    category: "devices",
    label: "TFT 彩屏清屏",
    color: "#22c55e",
    isContainer: false,
    archOnly: ["arm-cm", "riscv32"],
    deviceKey: "tfts",
    defaultNode: (ctx, id) => ({
      id,
      type: "tft_clear",
      deviceId: ctx.tfts[0]?.id ?? "tft",
      color: 0x0843,
    }),
  },
  {
    type: "tft_fill_rect",
    category: "devices",
    label: "TFT 彩屏画矩形",
    color: "#22c55e",
    isContainer: false,
    archOnly: ["arm-cm", "riscv32"],
    deviceKey: "tfts",
    defaultNode: (ctx, id) => ({
      id,
      type: "tft_fill_rect",
      deviceId: ctx.tfts[0]?.id ?? "tft",
      x: { kind: "number", value: 16 },
      y: { kind: "number", value: 48 },
      w: { kind: "number", value: 96 },
      h: { kind: "number", value: 48 },
      color: 0x07ff,
    }),
  },
  {
    type: "tft_print",
    category: "devices",
    label: "TFT 彩屏显示文本",
    color: "#22c55e",
    isContainer: false,
    archOnly: ["arm-cm", "riscv32"],
    deviceKey: "tfts",
    defaultNode: (ctx, id) => ({
      id,
      type: "tft_print",
      deviceId: ctx.tfts[0]?.id ?? "tft",
      x: 12,
      y: 12,
      text: "HELLO PULSE",
      color: 0xffff,
      bg: 0x0843,
      scale: 2,
    }),
  },
  {
    type: "tft_print_expr",
    category: "devices",
    label: "TFT 彩屏显示数值",
    color: "#22c55e",
    isContainer: false,
    archOnly: ["arm-cm", "riscv32"],
    deviceKey: "tfts",
    defaultNode: (ctx, id) => ({
      id,
      type: "tft_print_expr",
      deviceId: ctx.tfts[0]?.id ?? "tft",
      x: 12,
      y: 40,
      label: "VAL=",
      value: { kind: "adc_read", deviceId: ctx.adcPots[0]?.id ?? "pot" },
      color: 0xffe0,
      bg: 0x0843,
      scale: 2,
    }),
  },
  {
    type: "uart_init",
    category: "uart",
    label: "串口初始化",
    color: "#06b6d4",
    isContainer: false,
    defaultNode: (_ctx, id) => ({ id, type: "uart_init", baud: 9600 }),
  },
  {
    type: "uart_print",
    category: "uart",
    label: "串口打印文本",
    color: "#06b6d4",
    isContainer: false,
    defaultNode: (_ctx, id) => ({
      id,
      type: "uart_print",
      text: "Hello Pulse",
      newline: true,
    }),
  },
  {
    type: "uart_print_expr",
    category: "uart",
    label: "串口打印数值",
    color: "#06b6d4",
    isContainer: false,
    defaultNode: (_ctx, id) => ({
      id,
      type: "uart_print_expr",
      label: "val=",
      value: { kind: "var", name: "count" },
      newline: true,
    }),
  },
  {
    type: "var_set",
    category: "vars",
    label: "设置变量",
    color: "#a855f7",
    isContainer: false,
    defaultNode: (_ctx, id) => ({
      id,
      type: "var_set",
      name: "count",
      value: { kind: "number", value: 0 },
    }),
  },
  {
    type: "var_change",
    category: "vars",
    label: "变量增减",
    color: "#a855f7",
    isContainer: false,
    defaultNode: (_ctx, id) => ({
      id,
      type: "var_change",
      name: "count",
      delta: 1,
    }),
  },
];

export const BLOCK_META_MAP: ReadonlyMap<BlockType, BlockMeta> = new Map(
  BLOCK_CATALOG.map((m) => [m.type, m]),
);
