import {
  resolveDeviceOrFallback,
  type BoardBlockContext,
} from "../boardContext";
import { collectVarNames, sanitizeVarName } from "../treeOps";
import {
  BUZZER_NOTE_FREQ,
  type BlockNode,
  type BlockProgram,
  type ExprNode,
  type GeneratedCResult,
} from "../types";
import {
  CodeBuilder,
  DS1302_FIELD_REGS,
  escapeCString,
  formatNumberLiteral,
  funcCIdent,
  parseMcs51Pin,
  parseMcs51Port,
  varCIdent,
} from "./common";

function emitDelayHelper(cb: CodeBuilder, ctx: BoardBlockContext): void {
  // 粗略按主频与 12T/6T/1T 计算 1ms 内循环计数
  const rawLoops = Math.round(
    (ctx.clockHz / (ctx.cyclesPerMachine * 1000)) / 8,
  );
  const innerLoops = Math.max(10, Math.min(2000, rawLoops));
  cb.addHelper(
    "delay_ms",
    `static void pulse_delay_ms(uint16_t ms) {
  uint16_t i;
  uint16_t j;
  for (i = 0; i < ms; i++) {
    for (j = 0; j < ${innerLoops}u; j++) {
    }
  }
}`,
  );
}

function emitUartHelpers(cb: CodeBuilder, baud: 9600 | 115200, ctx: BoardBlockContext): void {
  const reload = baud === 115200 ? 0xff : ctx.clockHz <= 12_000_000 ? 0xfd : 0xfa;
  cb.addHelper(
    `uart_init_${baud}`,
    `static void pulse_uart_init_${baud}(void) {
  TMOD = (TMOD & 0x0F) | 0x20;
  TH1 = 0x${reload.toString(16).toUpperCase().padStart(2, "0")};
  TL1 = 0x${reload.toString(16).toUpperCase().padStart(2, "0")};
  TR1 = 1;
  SCON = 0x50;
}`,
  );
  cb.addHelper(
    "uart_putc",
    `static void pulse_uart_putc(uint8_t c) {
  SBUF = c;
  while (!TI) {
  }
  TI = 0;
}`,
  );
  cb.addHelper(
    "uart_puts",
    `static void pulse_uart_puts(const char *s) {
  while (*s) {
    pulse_uart_putc((uint8_t)*s++);
  }
}`,
  );
}

function emitUartPrintI16(cb: CodeBuilder, ctx: BoardBlockContext): void {
  emitUartHelpers(cb, 9600, ctx);
  cb.addHelper(
    "uart_print_i16",
    `static void pulse_uart_print_i16(int16_t v) {
  char buf[6];
  uint8_t n = 0;
  uint16_t u;
  if (v < 0) {
    pulse_uart_putc('-');
    u = (uint16_t)(0 - v);
  } else {
    u = (uint16_t)v;
  }
  if (u == 0) {
    pulse_uart_putc('0');
    return;
  }
  while (u > 0) {
    buf[n++] = (char)('0' + (u % 10u));
    u /= 10u;
  }
  while (n > 0) {
    pulse_uart_putc((uint8_t)buf[--n]);
  }
}`,
  );
}

function emitLcd1602Helpers(
  cb: CodeBuilder,
  dataPort: string,
  rsPin: string,
  rwPin: string,
  ePin: string,
  ctx: BoardBlockContext,
): void {
  const rs = parseMcs51Pin(rsPin) ?? { port: 2, bit: 6, sfrName: "P2" as const, sfrAddr: 0xa0, bitAddr: 0xa6 };
  const rw = parseMcs51Pin(rwPin) ?? { port: 2, bit: 5, sfrName: "P2" as const, sfrAddr: 0xa0, bitAddr: 0xa5 };
  const en = parseMcs51Pin(ePin) ?? { port: 2, bit: 7, sfrName: "P2" as const, sfrAddr: 0xa0, bitAddr: 0xa7 };
  const dp = parseMcs51Port(dataPort)?.sfrName ?? "P0";
  emitDelayHelper(cb, ctx);
  cb.addHelper(
    "lcd1602",
    `#define PULSE_LCD_DATA ${dp}
static void pulse_lcd_pulse(void) {
  ${en.sfrName}_${en.bit} = 1;
  pulse_delay_ms(1);
  ${en.sfrName}_${en.bit} = 0;
}
static void pulse_lcd_cmd(uint8_t cmd) {
  ${rs.sfrName}_${rs.bit} = 0;
  ${rw.sfrName}_${rw.bit} = 0;
  PULSE_LCD_DATA = cmd;
  pulse_lcd_pulse();
}
static void pulse_lcd_data(uint8_t ch) {
  ${rs.sfrName}_${rs.bit} = 1;
  ${rw.sfrName}_${rw.bit} = 0;
  PULSE_LCD_DATA = ch;
  pulse_lcd_pulse();
}
static void pulse_lcd_init(void) {
  pulse_lcd_cmd(0x38);
  pulse_lcd_cmd(0x0C);
  pulse_lcd_cmd(0x06);
  pulse_lcd_cmd(0x01);
}
static void pulse_lcd_print(uint8_t row, uint8_t col, const char *s) {
  uint8_t addr = (uint8_t)((row ? 0xC0 : 0x80) + (col & 0x0F));
  pulse_lcd_cmd(addr);
  while (*s) {
    pulse_lcd_data((uint8_t)*s++);
  }
}`,
  );
}

function emitLcdPrintU8Helper(
  cb: CodeBuilder,
  dataPort: string,
  rsPin: string,
  rwPin: string,
  ePin: string,
  ctx: BoardBlockContext,
): void {
  emitLcd1602Helpers(cb, dataPort, rsPin, rwPin, ePin, ctx);
  cb.addHelper(
    "lcd1602_print_i16",
    `static void pulse_lcd_print_i16(int16_t v) {
  char buf[6];
  uint8_t i = 0;
  uint16_t u;
  if (v < 0) {
    pulse_lcd_data('-');
    u = (uint16_t)(0 - v);
  } else {
    u = (uint16_t)v;
  }
  if (u == 0) {
    pulse_lcd_data('0');
    return;
  }
  while (u > 0) {
    buf[i++] = (char)('0' + (u % 10u));
    u /= 10u;
  }
  while (i > 0) {
    pulse_lcd_data((uint8_t)buf[--i]);
  }
}`,
  );
}

function emitSeg4Helper(
  cb: CodeBuilder,
  segPort: string,
  digPortStr: string,
  segActiveHigh: boolean,
  digActiveLow: boolean,
): void {
  const seg = parseMcs51Port(segPort)?.sfrName ?? "P0";
  const digMatch = /^P([0-3])(?:\.([0-7]))?/i.exec(digPortStr.trim());
  const dig = digMatch ? (`P${digMatch[1]}` as "P0" | "P1" | "P2" | "P3") : "P2";
  const startBit = digMatch && digMatch[2] !== undefined ? Math.min(4, Number(digMatch[2])) : 0;
  cb.addHelper(
    "seg4",
    `static const uint8_t PULSE_SEG_LUT[10] = {
  0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F
};
static void pulse_seg4_show(int16_t val) {
  uint8_t segs[4];
  uint8_t i;
  uint8_t j;
  if (val < 0 && val >= -999) {
    uint16_t u = (uint16_t)(0 - val);
    segs[0] = 0x40; /* '-' */
    segs[1] = PULSE_SEG_LUT[(u / 100u) % 10u];
    segs[2] = PULSE_SEG_LUT[(u / 10u) % 10u];
    segs[3] = PULSE_SEG_LUT[u % 10u];
  } else {
    uint16_t u = val < 0 ? 0u : (uint16_t)val;
    segs[0] = PULSE_SEG_LUT[(u / 1000u) % 10u];
    segs[1] = PULSE_SEG_LUT[(u / 100u) % 10u];
    segs[2] = PULSE_SEG_LUT[(u / 10u) % 10u];
    segs[3] = PULSE_SEG_LUT[u % 10u];
  }
  for (i = 0; i < 4u; i++) {
    uint8_t pat = segs[i];
    uint8_t mask = (uint8_t)(1u << (${startBit}u + i));
    ${seg} = ${segActiveHigh ? "pat" : "(uint8_t)(~pat)"};
    ${dig} = ${digActiveLow ? "(uint8_t)(~mask)" : "mask"};
    for (j = 0; j < 20u; j++) {
    }
  }
}`,
  );
}

function emitBuzzerHelper(cb: CodeBuilder, pinStr: string, passive: boolean): void {
  const pin = parseMcs51Pin(pinStr) ?? { port: 1, bit: 5, sfrName: "P1" as const, sfrAddr: 0x90, bitAddr: 0x95 };
  cb.addHelper(
    "buzzer",
    `static void pulse_buzzer_beep(uint16_t freq, uint16_t ms) {
  uint16_t i;
  uint16_t j;
  ${
    passive
      ? `uint16_t cycles = (uint16_t)((freq > 0 ? freq : 1000) / 10);
  for (i = 0; i < ms; i++) {
    for (j = 0; j < (cycles > 0 ? cycles : 1); j++) {
      ${pin.sfrName}_${pin.bit} = !${pin.sfrName}_${pin.bit};
    }
  }
  ${pin.sfrName}_${pin.bit} = 0;`
      : `(void)freq;
  ${pin.sfrName}_${pin.bit} = 1;
  for (i = 0; i < ms; i++) {
    for (j = 0; j < 100; j++) {}
  }
  ${pin.sfrName}_${pin.bit} = 0;`
  }
}`,
  );
}

function renderExpr(
  expr: ExprNode,
  ctx: BoardBlockContext,
  cb: CodeBuilder,
): string {
  const warnings = cb.warnings;
  switch (expr.kind) {
    case "number":
      return formatNumberLiteral(expr.value, expr.hex);
    case "var":
      return varCIdent(expr.name);
    case "pin_read": {
      const p = parseMcs51Pin(expr.pin);
      if (!p) {
        warnings.push(`无效的 8051 引脚: ${expr.pin}`);
        return "0";
      }
      return `${p.sfrName}_${p.bit}`;
    }
    case "port_read": {
      const p = parseMcs51Port(expr.port);
      if (!p) {
        warnings.push(`无效的 8051 端口: ${expr.port}`);
        return "0";
      }
      return p.sfrName;
    }
    case "button_pressed": {
      const dev = resolveDeviceOrFallback(
        ctx.pushButtons,
        expr.deviceId,
        { id: expr.deviceId, buttons: ["P3.2"], labels: ["K1"], activeLow: true },
        "按键组",
        warnings,
      );
      const pinStr = dev.buttons[expr.index] ?? dev.buttons[0] ?? "P3.2";
      const p = parseMcs51Pin(pinStr);
      if (!p) return "0";
      return dev.activeLow ? `(!${p.sfrName}_${p.bit})` : `${p.sfrName}_${p.bit}`;
    }
    case "dip_read": {
      const dev = resolveDeviceOrFallback(
        ctx.dipSwitches,
        expr.deviceId,
        { id: expr.deviceId, switches: ["P1.0"] },
        "拨码开关",
        warnings,
      );
      const pinStr = dev.switches[expr.index] ?? dev.switches[0] ?? "P1.0";
      const p = parseMcs51Pin(pinStr);
      return p ? `${p.sfrName}_${p.bit}` : "0";
    }
    case "keypad_scan": {
      const dev = resolveDeviceOrFallback(
        ctx.matrixKeypads,
        expr.deviceId,
        { id: expr.deviceId, port: "P1", labels: [] },
        "矩阵键盘",
        warnings,
      );
      const port = parseMcs51Port(dev.port) ?? { port: 1, sfrName: "P1" as const, sfrAddr: 0x90 };
      cb.addHelper(
        "keypad_scan",
        `static uint8_t pulse_keypad_scan(void) {
  uint8_t r;
  uint8_t c;
  uint8_t cols;
  for (r = 0; r < 4; r++) {
    ${port.sfrName} = (uint8_t)~(1u << r);
    cols = (uint8_t)((~${port.sfrName} >> 4) & 0x0Fu);
    if (cols != 0) {
      for (c = 0; c < 4; c++) {
        if ((cols >> c) & 1u) {
          ${port.sfrName} = 0xFF;
          return (uint8_t)(r * 4u + c + 1u);
        }
      }
    }
  }
  ${port.sfrName} = 0xFF;
  return 0;
}`,
      );
      return "pulse_keypad_scan()";
    }
    case "ds18b20_read_c": {
      const dev = resolveDeviceOrFallback(
        ctx.ds18b20s,
        expr.deviceId,
        { id: expr.deviceId, dq: "P3.7" },
        "DS18B20",
        warnings,
      );
      emitDs18b20Helper(cb, dev.dq, ctx);
      return "pulse_ds18b20_read_c()";
    }
    case "at24c02_read": {
      const dev = resolveDeviceOrFallback(
        ctx.at24c02s,
        expr.deviceId,
        { id: expr.deviceId, scl: "P2.1", sda: "P2.0", addr: 0 },
        "AT24C02",
        warnings,
      );
      emitAt24c02Helper(cb, dev.scl, dev.sda, dev.addr);
      return `pulse_at24c02_read((uint8_t)(${renderExpr(expr.addr, ctx, cb)}))`;
    }
    case "ds1302_read": {
      const dev = resolveDeviceOrFallback(
        ctx.ds1302s,
        expr.deviceId,
        { id: expr.deviceId, rst: "P3.5", sclk: "P3.6", io: "P3.4" },
        "DS1302",
        warnings,
      );
      emitDs1302Helper(cb, dev.rst, dev.sclk, dev.io);
      const spec = DS1302_FIELD_REGS[expr.field];
      return `pulse_ds1302_read_field(0x${spec.readCmd.toString(16).toUpperCase()}u, 0x${spec.mask.toString(16).toUpperCase()}u, ${spec.bcd ? "1u" : "0u"})`;
    }
    case "encoder_step": {
      const dev = resolveDeviceOrFallback(
        ctx.rotaryEncoders,
        expr.deviceId,
        { id: expr.deviceId, a: "P3.2", b: "P3.4", sw: "P3.3" },
        "旋转编码器",
        warnings,
      );
      emitEncoderHelper(cb, dev.a, dev.b);
      return "pulse_encoder_step()";
    }
    case "encoder_button": {
      const dev = resolveDeviceOrFallback(
        ctx.rotaryEncoders,
        expr.deviceId,
        { id: expr.deviceId, a: "P3.2", b: "P3.4", sw: "P3.3" },
        "旋转编码器",
        warnings,
      );
      const sw = parseMcs51Pin(dev.sw) ?? { port: 3, bit: 3, sfrName: "P3" as const, sfrAddr: 0xb0, bitAddr: 0xb3 };
      return `(${sw.sfrName}_${sw.bit} ? 0u : 1u)`;
    }
    case "adc_read":
      warnings.push("8051 内核不含片上 ADC，已返回 0（请在 STM32/ESP32 目标下使用）");
      return "0u";
    case "env_sensor_read": {
      const dev = resolveDeviceOrFallback(
        ctx.envSensors,
        expr.deviceId,
        {
          id: expr.deviceId,
          pin: "P3.2",
          kind: "light",
          label: expr.deviceId,
          threshold: 50,
          activeLow: true,
        },
        "环境传感器",
        warnings,
      );
      const p = parseMcs51Pin(dev.pin) ?? { port: 3, bit: 2, sfrName: "P3" as const, sfrAddr: 0xb0, bitAddr: 0xb2 };
      return dev.activeLow ? `(${p.sfrName}_${p.bit} ? 0 : 100)` : `(${p.sfrName}_${p.bit} ? 100 : 0)`;
    }
    case "tft_touch":
      warnings.push("8051 内核不支持 TFT 电容触摸 (CST816S)，已返回 0");
      return "0u";
    case "uart_available":
      return "RI";
    case "uart_read":
      return "pulse_uart_getc()";
    case "random_range": {
      cb.addHelper(
        "rng",
        `static uint8_t pulse_rng_seed = 0xA7u;
static uint8_t pulse_random_range(uint8_t min_v, uint8_t max_v) {
  if (min_v >= max_v) return min_v;
  if (pulse_rng_seed == 0u) pulse_rng_seed = 0xA7u;
  pulse_rng_seed = (uint8_t)((pulse_rng_seed >> 1) ^ ((pulse_rng_seed & 1u) ? 0xB8u : 0u));
  uint8_t span = (uint8_t)(max_v - min_v + 1u);
  if (span == 0u) return pulse_rng_seed;
  return (uint8_t)(min_v + (pulse_rng_seed % span));
}`,
      );
      return `pulse_random_range((uint8_t)(${renderExpr(expr.min, ctx, cb)}), (uint8_t)(${renderExpr(expr.max, ctx, cb)}))`;
    }
    case "map_range": {
      cb.addHelper(
        "map_range",
        `static int16_t pulse_map_range(int16_t v, int16_t in_min, int16_t in_max, int16_t out_min, int16_t out_max) {
  if (in_max == in_min) return out_min;
  if (in_min < in_max) {
    if (v < in_min) v = in_min;
    if (v > in_max) v = in_max;
  } else {
    if (v > in_min) v = in_min;
    if (v < in_max) v = in_max;
  }
  return (int16_t)(out_min + ((int32_t)(v - in_min) * (out_max - out_min)) / (in_max - in_min));
}`,
      );
      return `pulse_map_range((int16_t)(${renderExpr(expr.value, ctx, cb)}), ${Math.trunc(expr.inMin)}, ${Math.trunc(expr.inMax)}, ${Math.trunc(expr.outMin)}, ${Math.trunc(expr.outMax)})`;
    }
    case "unary":
      return `(${expr.op}${renderExpr(expr.operand, ctx, cb)})`;
    case "binary": {
      const left = renderExpr(expr.left, ctx, cb);
      const right = renderExpr(expr.right, ctx, cb);
      if (expr.op === "/") {
        cb.addHelper(
          "safe_div",
          `static int16_t pulse_div(int16_t a, int16_t b) {\n  if (b == 0) return 0;\n  if (a == -32768 && b == -1) return 32767;\n  return (int16_t)(a / b);\n}`,
        );
        return `pulse_div((int16_t)(${left}), (int16_t)(${right}))`;
      }
      if (expr.op === "%") {
        cb.addHelper(
          "safe_mod",
          `static int16_t pulse_mod(int16_t a, int16_t b) {\n  if (b == 0) return 0;\n  if (a == -32768 && b == -1) return 0;\n  return (int16_t)(a % b);\n}`,
        );
        return `pulse_mod((int16_t)(${left}), (int16_t)(${right}))`;
      }
      return `(${left} ${expr.op} ${right})`;
    }
  }
}

function emitUartGetc(cb: CodeBuilder, ctx: BoardBlockContext): void {
  emitUartHelpers(cb, 9600, ctx);
  cb.addHelper(
    "uart_getc",
    `static uint8_t pulse_uart_getc(void) {
  uint8_t ch = SBUF;
  RI = 0;
  return ch;
}`,
  );
}

function emitHc595Helper(
  cb: CodeBuilder,
  serPin: string,
  sckPin: string,
  rckPin: string,
  activeLow: boolean,
): void {
  const ser = parseMcs51Pin(serPin) ?? { port: 3, bit: 4, sfrName: "P3" as const, sfrAddr: 0xb0, bitAddr: 0xb4 };
  const sck = parseMcs51Pin(sckPin) ?? { port: 3, bit: 6, sfrName: "P3" as const, sfrAddr: 0xb0, bitAddr: 0xb6 };
  const rck = parseMcs51Pin(rckPin) ?? { port: 3, bit: 5, sfrName: "P3" as const, sfrAddr: 0xb0, bitAddr: 0xb5 };
  cb.addHelper(
    "hc595",
    `static void pulse_hc595_write(uint8_t val) {
  uint8_t i;
  uint8_t data = ${activeLow ? "(uint8_t)(~val)" : "val"};
  for (i = 0; i < 8u; i++) {
    ${ser.sfrName}_${ser.bit} = (data & 0x80u) ? 1 : 0;
    ${sck.sfrName}_${sck.bit} = 1;
    ${sck.sfrName}_${sck.bit} = 0;
    data <<= 1;
  }
  ${rck.sfrName}_${rck.bit} = 1;
  ${rck.sfrName}_${rck.bit} = 0;
}`,
  );
}

function emitStepperHelper(
  cb: CodeBuilder,
  aPin: string,
  bPin: string,
  cPin: string,
  dPin: string,
  activeHigh: boolean,
  ctx: BoardBlockContext,
): void {
  const pa = parseMcs51Pin(aPin) ?? { port: 1, bit: 0, sfrName: "P1" as const, sfrAddr: 0x90, bitAddr: 0x90 };
  const pb = parseMcs51Pin(bPin) ?? { port: 1, bit: 1, sfrName: "P1" as const, sfrAddr: 0x90, bitAddr: 0x91 };
  const pc = parseMcs51Pin(cPin) ?? { port: 1, bit: 2, sfrName: "P1" as const, sfrAddr: 0x90, bitAddr: 0x92 };
  const pd = parseMcs51Pin(dPin) ?? { port: 1, bit: 3, sfrName: "P1" as const, sfrAddr: 0x90, bitAddr: 0x93 };
  emitDelayHelper(cb, ctx);
  cb.addHelper(
    "stepper",
    `static const uint8_t PULSE_STEP_SEQ[4] = { 0x01, 0x02, 0x04, 0x08 };
static void pulse_stepper_step(uint8_t steps, uint8_t ccw, uint16_t delay_ms) {
  uint8_t i;
  for (i = 0; i < steps; i++) {
    uint8_t ph = PULSE_STEP_SEQ[ccw ? ((3u - (i & 3u)) & 3u) : (i & 3u)];
    ${pa.sfrName}_${pa.bit} = ${activeHigh ? "(ph & 0x01u) ? 1 : 0" : "(ph & 0x01u) ? 0 : 1"};
    ${pb.sfrName}_${pb.bit} = ${activeHigh ? "(ph & 0x02u) ? 1 : 0" : "(ph & 0x02u) ? 0 : 1"};
    ${pc.sfrName}_${pc.bit} = ${activeHigh ? "(ph & 0x04u) ? 1 : 0" : "(ph & 0x04u) ? 0 : 1"};
    ${pd.sfrName}_${pd.bit} = ${activeHigh ? "(ph & 0x08u) ? 1 : 0" : "(ph & 0x08u) ? 0 : 1"};
    pulse_delay_ms(delay_ms);
  }
}`,
  );
}

function emitDs18b20Helper(cb: CodeBuilder, dqPin: string, ctx: BoardBlockContext): void {
  const dq = parseMcs51Pin(dqPin) ?? { port: 3, bit: 7, sfrName: "P3" as const, sfrAddr: 0xb0, bitAddr: 0xb7 };
  const scale = Math.max(1, Math.min(12, Math.round(ctx.clockHz / (ctx.cyclesPerMachine * 921_600))));
  cb.addHelper(
    "ds18b20",
    `static void pulse_ow_delay(uint8_t n) {
${
  scale <= 1
    ? `  while (n--) {
    __asm nop __endasm;
  }`
    : `  uint8_t s;
  while (n--) {
    for (s = 0; s < ${scale}u; s++) {
    }
  }`
}
}
static uint8_t pulse_ow_reset(void) {
  uint8_t present;
  ${dq.sfrName}_${dq.bit} = 1;
  ${dq.sfrName}_${dq.bit} = 0;
  pulse_ow_delay(150);
  pulse_ow_delay(150);
  ${dq.sfrName}_${dq.bit} = 1;
  pulse_ow_delay(30);
  present = ${dq.sfrName}_${dq.bit} ? 0 : 1;
  pulse_ow_delay(200);
  return present;
}
static void pulse_ow_write_byte(uint8_t dat) {
  uint8_t i;
  for (i = 0; i < 8u; i++) {
    ${dq.sfrName}_${dq.bit} = 0;
    if (dat & 0x01u) ${dq.sfrName}_${dq.bit} = 1;
    pulse_ow_delay(30);
    ${dq.sfrName}_${dq.bit} = 1;
    dat >>= 1;
  }
}
static uint8_t pulse_ow_read_bit(void) {
  uint8_t b;
  ${dq.sfrName}_${dq.bit} = 0;
  ${dq.sfrName}_${dq.bit} = 1;
  __asm nop __endasm;
  b = ${dq.sfrName}_${dq.bit};
  pulse_ow_delay(25);
  return b;
}
static uint8_t pulse_ow_read_byte(void) {
  uint8_t i;
  uint8_t dat = 0;
  for (i = 0; i < 8u; i++) {
    dat >>= 1;
    if (pulse_ow_read_bit()) dat |= 0x80u;
  }
  return dat;
}
static uint8_t pulse_ds18b20_read_c(void) {
  uint16_t wait = 0;
  uint8_t lo;
  uint8_t hi;
  if (!pulse_ow_reset()) return 0;
  pulse_ow_write_byte(0xCCu);
  pulse_ow_write_byte(0x44u);
  while (!pulse_ow_read_bit() && wait < 40000u) {
    wait++;
  }
  if (!pulse_ow_reset()) return 0;
  pulse_ow_write_byte(0xCCu);
  pulse_ow_write_byte(0xBEu);
  lo = pulse_ow_read_byte();
  hi = pulse_ow_read_byte();
  if (hi & 0x80u) return 0;
  return (uint8_t)(((hi << 4) & 0xF0u) | ((lo >> 4) & 0x0Fu));
}`,
  );
}

function emitAt24c02Helper(cb: CodeBuilder, sclPin: string, sdaPin: string, addr: number): void {
  const scl = parseMcs51Pin(sclPin) ?? { port: 2, bit: 1, sfrName: "P2" as const, sfrAddr: 0xa0, bitAddr: 0xa1 };
  const sda = parseMcs51Pin(sdaPin) ?? { port: 2, bit: 0, sfrName: "P2" as const, sfrAddr: 0xa0, bitAddr: 0xa0 };
  const devW = (0xa0 | ((addr & 7) << 1)) & 0xff;
  const devR = (devW | 1) & 0xff;
  cb.addHelper(
    "at24c02",
    `static void pulse_i2c_delay(void) {
  __asm nop __endasm;
  __asm nop __endasm;
  __asm nop __endasm;
  __asm nop __endasm;
}
static void pulse_i2c_start(void) {
  ${sda.sfrName}_${sda.bit} = 1;
  ${scl.sfrName}_${scl.bit} = 1;
  pulse_i2c_delay();
  ${sda.sfrName}_${sda.bit} = 0;
  pulse_i2c_delay();
  ${scl.sfrName}_${scl.bit} = 0;
}
static void pulse_i2c_stop(void) {
  ${sda.sfrName}_${sda.bit} = 0;
  ${scl.sfrName}_${scl.bit} = 1;
  pulse_i2c_delay();
  ${sda.sfrName}_${sda.bit} = 1;
  pulse_i2c_delay();
}
static void pulse_i2c_send(uint8_t dat) {
  uint8_t i;
  for (i = 0; i < 8u; i++) {
    ${sda.sfrName}_${sda.bit} = (dat & 0x80u) ? 1 : 0;
    dat <<= 1;
    ${scl.sfrName}_${scl.bit} = 1;
    pulse_i2c_delay();
    ${scl.sfrName}_${scl.bit} = 0;
  }
  ${sda.sfrName}_${sda.bit} = 1;
  ${scl.sfrName}_${scl.bit} = 1;
  pulse_i2c_delay();
  ${scl.sfrName}_${scl.bit} = 0;
}
static uint8_t pulse_i2c_recv_nack(void) {
  uint8_t i;
  uint8_t dat = 0;
  ${sda.sfrName}_${sda.bit} = 1;
  for (i = 0; i < 8u; i++) {
    dat <<= 1;
    ${scl.sfrName}_${scl.bit} = 1;
    pulse_i2c_delay();
    if (${sda.sfrName}_${sda.bit}) dat |= 1u;
    ${scl.sfrName}_${scl.bit} = 0;
  }
  ${sda.sfrName}_${sda.bit} = 1;
  ${scl.sfrName}_${scl.bit} = 1;
  pulse_i2c_delay();
  ${scl.sfrName}_${scl.bit} = 0;
  return dat;
}
static void pulse_at24c02_write(uint8_t word_addr, uint8_t val) {
  pulse_i2c_start();
  pulse_i2c_send(0x${devW.toString(16).toUpperCase().padStart(2, "0")}u);
  pulse_i2c_send(word_addr);
  pulse_i2c_send(val);
  pulse_i2c_stop();
}
static uint8_t pulse_at24c02_read(uint8_t word_addr) {
  uint8_t val;
  pulse_i2c_start();
  pulse_i2c_send(0x${devW.toString(16).toUpperCase().padStart(2, "0")}u);
  pulse_i2c_send(word_addr);
  pulse_i2c_start();
  pulse_i2c_send(0x${devR.toString(16).toUpperCase().padStart(2, "0")}u);
  val = pulse_i2c_recv_nack();
  pulse_i2c_stop();
  return val;
}`,
  );
}

function emitDs1302Helper(cb: CodeBuilder, rstPin: string, sclkPin: string, ioPin: string): void {
  const rst = parseMcs51Pin(rstPin) ?? { port: 3, bit: 5, sfrName: "P3" as const, sfrAddr: 0xb0, bitAddr: 0xb5 };
  const sclk = parseMcs51Pin(sclkPin) ?? { port: 3, bit: 6, sfrName: "P3" as const, sfrAddr: 0xb0, bitAddr: 0xb6 };
  const io = parseMcs51Pin(ioPin) ?? { port: 3, bit: 4, sfrName: "P3" as const, sfrAddr: 0xb0, bitAddr: 0xb4 };
  cb.addHelper(
    "ds1302",
    `static uint8_t pulse_ds1302_to_bcd(uint8_t v) {
  return (uint8_t)(((v / 10u) << 4) | (v % 10u));
}
static uint8_t pulse_ds1302_from_bcd(uint8_t b) {
  return (uint8_t)(((b >> 4) * 10u) + (b & 0x0Fu));
}
static void pulse_ds1302_write_byte(uint8_t dat) {
  uint8_t i;
  for (i = 0; i < 8u; i++) {
    ${io.sfrName}_${io.bit} = (dat & 0x01u) ? 1 : 0;
    ${sclk.sfrName}_${sclk.bit} = 1;
    ${sclk.sfrName}_${sclk.bit} = 0;
    dat >>= 1;
  }
}
static void pulse_ds1302_write_reg(uint8_t cmd, uint8_t val) {
  ${rst.sfrName}_${rst.bit} = 0;
  ${sclk.sfrName}_${sclk.bit} = 0;
  ${rst.sfrName}_${rst.bit} = 1;
  pulse_ds1302_write_byte(cmd);
  pulse_ds1302_write_byte(val);
  ${rst.sfrName}_${rst.bit} = 0;
  ${io.sfrName}_${io.bit} = 1;
}
static uint8_t pulse_ds1302_read_reg(uint8_t cmd) {
  uint8_t i;
  uint8_t dat = 0;
  ${rst.sfrName}_${rst.bit} = 0;
  ${sclk.sfrName}_${sclk.bit} = 0;
  ${rst.sfrName}_${rst.bit} = 1;
  for (i = 0; i < 7u; i++) {
    ${io.sfrName}_${io.bit} = (cmd & 0x01u) ? 1 : 0;
    ${sclk.sfrName}_${sclk.bit} = 1;
    ${sclk.sfrName}_${sclk.bit} = 0;
    cmd >>= 1;
  }
  ${io.sfrName}_${io.bit} = (cmd & 0x01u) ? 1 : 0;
  ${sclk.sfrName}_${sclk.bit} = 1;
  ${io.sfrName}_${io.bit} = 1;
  for (i = 0; i < 8u; i++) {
    ${sclk.sfrName}_${sclk.bit} = 0;
    dat >>= 1;
    if (${io.sfrName}_${io.bit}) dat |= 0x80u;
    if (i < 7u) ${sclk.sfrName}_${sclk.bit} = 1;
  }
  ${rst.sfrName}_${rst.bit} = 0;
  return dat;
}
static uint8_t pulse_ds1302_read_field(uint8_t cmd, uint8_t mask, uint8_t is_bcd) {
  uint8_t raw = (uint8_t)(pulse_ds1302_read_reg(cmd) & mask);
  return is_bcd ? pulse_ds1302_from_bcd(raw) : raw;
}
static void pulse_ds1302_set_time(uint8_t h, uint8_t m, uint8_t s) {
  pulse_ds1302_write_reg(0x8Eu, 0x00u);
  pulse_ds1302_write_reg(0x80u, (uint8_t)(pulse_ds1302_to_bcd((uint8_t)(s % 60u)) & 0x7Fu));
  pulse_ds1302_write_reg(0x82u, pulse_ds1302_to_bcd((uint8_t)(m % 60u)));
  pulse_ds1302_write_reg(0x84u, (uint8_t)(pulse_ds1302_to_bcd((uint8_t)(h % 24u)) & 0x3Fu));
  pulse_ds1302_write_reg(0x8Eu, 0x80u);
}`,
  );
}

function emitEncoderHelper(cb: CodeBuilder, aPin: string, bPin: string): void {
  const pa = parseMcs51Pin(aPin) ?? { port: 3, bit: 2, sfrName: "P3" as const, sfrAddr: 0xb0, bitAddr: 0xb2 };
  const pb = parseMcs51Pin(bPin) ?? { port: 3, bit: 4, sfrName: "P3" as const, sfrAddr: 0xb0, bitAddr: 0xb4 };
  cb.addHelper(
    "rotary_encoder",
    `static uint8_t pulse_enc_prev = 1u;
static uint8_t pulse_encoder_step(void) {
  uint8_t a = ${pa.sfrName}_${pa.bit} ? 1u : 0u;
  uint8_t dir = 0u;
  if (pulse_enc_prev && !a) {
    dir = ${pb.sfrName}_${pb.bit} ? 1u : 2u;
  }
  pulse_enc_prev = a;
  return dir;
}`,
  );
}

function exprUsesUartRx(expr: ExprNode): boolean {
  switch (expr.kind) {
    case "uart_available":
    case "uart_read":
      return true;
    case "at24c02_read":
      return exprUsesUartRx(expr.addr);
    case "binary":
      return exprUsesUartRx(expr.left) || exprUsesUartRx(expr.right);
    case "unary":
      return exprUsesUartRx(expr.operand);
    default:
      return false;
  }
}

function scanUartRxInNodes(nodes: readonly BlockNode[]): boolean {
  for (const node of nodes) {
    if (node.disabled) continue;
    switch (node.type) {
      case "var_set":
        if (exprUsesUartRx(node.value)) return true;
        break;
      case "port_write":
        if (exprUsesUartRx(node.value)) return true;
        break;
      case "led_array_write":
        if (exprUsesUartRx(node.mask)) return true;
        break;
      case "led_matrix_row":
        if (exprUsesUartRx(node.row) || exprUsesUartRx(node.pattern)) return true;
        break;
      case "at24c02_write":
        if (exprUsesUartRx(node.addr) || exprUsesUartRx(node.value)) return true;
        break;
      case "ds1302_set_time":
        if (
          exprUsesUartRx(node.hour) ||
          exprUsesUartRx(node.minute) ||
          exprUsesUartRx(node.second)
        ) {
          return true;
        }
        break;
      case "oled_print_expr":
        if (exprUsesUartRx(node.value)) return true;
        break;
      case "ws2812_set_all":
        if (
          exprUsesUartRx(node.r) ||
          exprUsesUartRx(node.g) ||
          exprUsesUartRx(node.b)
        ) {
          return true;
        }
        break;
      case "ws2812_set_pixel":
        if (
          exprUsesUartRx(node.index) ||
          exprUsesUartRx(node.r) ||
          exprUsesUartRx(node.g) ||
          exprUsesUartRx(node.b)
        ) {
          return true;
        }
        break;
      case "ws2812_show":
        break;
      case "tft_fill_rect":
        if (
          exprUsesUartRx(node.x) ||
          exprUsesUartRx(node.y) ||
          exprUsesUartRx(node.w) ||
          exprUsesUartRx(node.h)
        ) {
          return true;
        }
        break;
      case "tft_print_expr":
        if (exprUsesUartRx(node.value)) return true;
        break;
      case "seven_seg_show":
      case "shift595_write":
      case "uart_print_expr":
      case "lcd1602_print_expr":
        if (exprUsesUartRx(node.value)) return true;
        break;
      case "while_cond":
        if (exprUsesUartRx(node.cond) || scanUartRxInNodes(node.body)) return true;
        break;
      case "if_else":
        if (exprUsesUartRx(node.cond) || scanUartRxInNodes(node.thenBody) || scanUartRxInNodes(node.elseBody)) return true;
        break;
      case "repeat":
      case "for_range":
        if (scanUartRxInNodes(node.body)) return true;
        break;
      default:
        break;
    }
  }
  return false;
}

function findFirstLcdInNodes(nodes: readonly BlockNode[]): Extract<BlockNode, { type: "lcd1602_print" | "lcd1602_print_expr" | "lcd1602_clear" }> | null {
  for (const node of nodes) {
    if (node.disabled) continue;
    if (node.type === "lcd1602_print" || node.type === "lcd1602_print_expr" || node.type === "lcd1602_clear") {
      return node;
    }
    if (node.type === "repeat" || node.type === "while_cond" || node.type === "for_range") {
      const found = findFirstLcdInNodes(node.body);
      if (found) return found;
    } else if (node.type === "if_else") {
      const found = findFirstLcdInNodes(node.thenBody) ?? findFirstLcdInNodes(node.elseBody);
      if (found) return found;
    }
  }
  return null;
}

function emitNodes(
  cb: CodeBuilder,
  nodes: readonly BlockNode[],
  indent: number,
  ctx: BoardBlockContext,
  state: { lcdInited: boolean; uartInited: boolean; repeatIdx: number; loopDepth: number; funcSet: Set<string> },
): void {
  for (const node of nodes) {
    if (node.disabled) {
      cb.emit(indent, `/* [已禁用] ${node.type} */`, node.id);
      continue;
    }
    switch (node.type) {
      case "comment":
        cb.emit(indent, `/* ${node.text.replace(/\*\//g, "* /")} */`, node.id);
        break;
      case "call_func": {
        const key = sanitizeVarName(node.funcName);
        if (!state.funcSet.has(key)) {
          cb.warn(`未定义的子程序: ${node.funcName}`);
          cb.emit(indent, `/* undefined function: ${node.funcName} */`, node.id);
        } else {
          cb.emit(indent, `${funcCIdent(node.funcName)}();`, node.id);
        }
        break;
      }
      case "delay_ms":
        emitDelayHelper(cb, ctx);
        cb.emit(indent, `pulse_delay_ms(${Math.max(1, Math.min(60000, Math.trunc(node.ms)))}u);`, node.id);
        break;
      case "repeat": {
        const idx = state.repeatIdx++;
        const times = Math.max(1, Math.min(255, Math.trunc(node.times)));
        const loopVar = `r_${idx}`;
        cb.emit(indent, `{ uint8_t ${loopVar}; for (${loopVar} = 0; ${loopVar} < ${times}u; ${loopVar}++) {`, node.id);
        state.loopDepth++;
        emitNodes(cb, node.body, indent + 1, ctx, state);
        state.loopDepth--;
        cb.emit(indent, `} }`);
        break;
      }
      case "for_range": {
        const idx = state.repeatIdx++;
        const from = Math.max(-32768, Math.min(32767, Math.trunc(node.from)));
        const to = Math.max(-32768, Math.min(32767, Math.trunc(node.to)));
        const step = Math.max(1, Math.min(32767, Math.abs(Math.trunc(node.step)) || 1));
        const lv = `f_${idx}`;
        const vIdent = varCIdent(node.varName);
        const header =
          from <= to
            ? `{ int32_t ${lv}; for (${lv} = ${from}; ${lv} <= ${to}; ${lv} += ${step}) {`
            : `{ int32_t ${lv}; for (${lv} = ${from}; ${lv} >= ${to}; ${lv} -= ${step}) {`;
        cb.emit(indent, header, node.id);
        cb.emit(indent + 1, `${vIdent} = (int16_t)${lv};`);
        state.loopDepth++;
        emitNodes(cb, node.body, indent + 1, ctx, state);
        state.loopDepth--;
        cb.emit(indent, `} }`);
        break;
      }
      case "break_loop":
        if (state.loopDepth > 0) {
          cb.emit(indent, `break;`, node.id);
        } else {
          cb.warn("break 必须位于循环积木内部");
          cb.emit(indent, `/* break outside loop */`, node.id);
        }
        break;
      case "continue_loop":
        if (state.loopDepth > 0) {
          cb.emit(indent, `continue;`, node.id);
        } else {
          cb.warn("continue 必须位于循环积木内部");
          cb.emit(indent, `/* continue outside loop */`, node.id);
        }
        break;
      case "while_cond":
        cb.emit(indent, `while (${renderExpr(node.cond, ctx, cb)}) {`, node.id);
        state.loopDepth++;
        emitNodes(cb, node.body, indent + 1, ctx, state);
        state.loopDepth--;
        cb.emit(indent, `}`);
        break;
      case "wait_until":
        emitDelayHelper(cb, ctx);
        cb.emit(indent, `while (!(${renderExpr(node.cond, ctx, cb)})) { pulse_delay_ms(10u); }`, node.id);
        break;
      case "if_else":
        cb.emit(indent, `if (${renderExpr(node.cond, ctx, cb)}) {`, node.id);
        emitNodes(cb, node.thenBody, indent + 1, ctx, state);
        if (node.elseBody.length > 0) {
          cb.emit(indent, `} else {`);
          emitNodes(cb, node.elseBody, indent + 1, ctx, state);
        }
        cb.emit(indent, `}`);
        break;
      case "var_set":
        cb.emit(
          indent,
          `${varCIdent(node.name)} = (int16_t)(${renderExpr(node.value, ctx, cb)});`,
          node.id,
        );
        break;
      case "var_change": {
        const d = Math.max(-32768, Math.min(32767, Math.trunc(node.delta)));
        const ident = varCIdent(node.name);
        cb.emit(
          indent,
          d >= 0 ? `${ident} += ${d};` : `${ident} -= ${-d};`,
          node.id,
        );
        break;
      }
      case "pin_write": {
        const p = parseMcs51Pin(node.pin);
        if (!p) {
          cb.warn(`无效的 8051 引脚: ${node.pin}`);
          break;
        }
        cb.emit(indent, `${p.sfrName}_${p.bit} = ${node.level ? 1 : 0};`, node.id);
        break;
      }
      case "pin_toggle": {
        const p = parseMcs51Pin(node.pin);
        if (!p) {
          cb.warn(`无效的 8051 引脚: ${node.pin}`);
          break;
        }
        cb.emit(indent, `${p.sfrName}_${p.bit} = !${p.sfrName}_${p.bit};`, node.id);
        break;
      }
      case "port_write": {
        const p = parseMcs51Port(node.port);
        if (!p) {
          cb.warn(`无效的 8051 端口: ${node.port}`);
          break;
        }
        cb.emit(indent, `${p.sfrName} = (uint8_t)(${renderExpr(node.value, ctx, cb)});`, node.id);
        break;
      }
      case "led_array_write": {
        const dev = resolveDeviceOrFallback(
          ctx.ledArrays,
          node.deviceId,
          { id: node.deviceId, port: "P1", activeLow: true },
          "LED 阵列",
          cb.warnings,
        );
        const port = parseMcs51Port(dev.port)?.sfrName ?? "P1";
        const exprStr = renderExpr(node.mask, ctx, cb);
        cb.emit(
          indent,
          dev.activeLow
            ? `${port} = (uint8_t)(~(${exprStr}));`
            : `${port} = (uint8_t)(${exprStr});`,
          node.id,
        );
        break;
      }
      case "led_array_pattern": {
        const dev = resolveDeviceOrFallback(
          ctx.ledArrays,
          node.deviceId,
          { id: node.deviceId, port: "P1", activeLow: true },
          "LED 阵列",
          cb.warnings,
        );
        const port = parseMcs51Port(dev.port)?.sfrName ?? "P1";
        const raw = Math.trunc(node.mask) & 0xff;
        const val = dev.activeLow ? (~raw) & 0xff : raw;
        cb.emit(
          indent,
          `${port} = 0x${val.toString(16).toUpperCase().padStart(2, "0")};`,
          node.id,
        );
        break;
      }
      case "led_array_bit": {
        const dev = resolveDeviceOrFallback(
          ctx.ledArrays,
          node.deviceId,
          { id: node.deviceId, port: "P1", activeLow: true },
          "LED 阵列",
          cb.warnings,
        );
        const bit = Math.max(0, Math.min(7, Math.trunc(node.index)));
        const physLevel = node.on !== dev.activeLow ? 1 : 0;
        const port = parseMcs51Port(dev.port)?.sfrName ?? "P1";
        cb.emit(indent, `${port}_${bit} = ${physLevel};`, node.id);
        break;
      }
      case "seven_seg_show": {
        const dev = resolveDeviceOrFallback(
          ctx.sevenSegs,
          node.deviceId,
          { id: node.deviceId, segments: "P0", digits: "P2.0..3", segActiveHigh: true, digActiveLow: true },
          "数码管",
          cb.warnings,
        );
        emitSeg4Helper(cb, dev.segments, dev.digits, dev.segActiveHigh, dev.digActiveLow);
        cb.emit(
          indent,
          `pulse_seg4_show((int16_t)(${renderExpr(node.value, ctx, cb)}));`,
          node.id,
        );
        break;
      }
      case "lcd1602_clear": {
        const dev = resolveDeviceOrFallback(
          ctx.lcd1602s,
          node.deviceId,
          { id: node.deviceId, data: "P0", rs: "P2.6", rw: "P2.5", e: "P2.7" },
          "LCD1602",
          cb.warnings,
        );
        emitLcd1602Helpers(cb, dev.data, dev.rs, dev.rw, dev.e, ctx);
        if (!state.lcdInited) {
          cb.emit(indent, `pulse_lcd_init();`, node.id);
          state.lcdInited = true;
        }
        cb.emit(indent, `pulse_lcd_cmd(0x01);`, node.id);
        break;
      }
      case "lcd1602_print": {
        const dev = resolveDeviceOrFallback(
          ctx.lcd1602s,
          node.deviceId,
          { id: node.deviceId, data: "P0", rs: "P2.6", rw: "P2.5", e: "P2.7" },
          "LCD1602",
          cb.warnings,
        );
        emitLcd1602Helpers(cb, dev.data, dev.rs, dev.rw, dev.e, ctx);
        if (!state.lcdInited) {
          cb.emit(indent, `pulse_lcd_init();`);
          state.lcdInited = true;
        }
        const col = Math.max(0, Math.min(15, Math.trunc(node.col)));
        cb.emit(
          indent,
          `pulse_lcd_print(${node.row ? 1 : 0}, ${col}, "${escapeCString(node.text)}");`,
          node.id,
        );
        break;
      }
      case "lcd1602_print_expr": {
        const dev = resolveDeviceOrFallback(
          ctx.lcd1602s,
          node.deviceId,
          { id: node.deviceId, data: "P0", rs: "P2.6", rw: "P2.5", e: "P2.7" },
          "LCD1602",
          cb.warnings,
        );
        emitLcdPrintU8Helper(cb, dev.data, dev.rs, dev.rw, dev.e, ctx);
        if (!state.lcdInited) {
          cb.emit(indent, `pulse_lcd_init();`);
          state.lcdInited = true;
        }
        const col = Math.max(0, Math.min(15, Math.trunc(node.col)));
        cb.emit(
          indent,
          `pulse_lcd_print(${node.row ? 1 : 0}, ${col}, "${escapeCString(node.label)}");`,
          node.id,
        );
        cb.emit(
          indent,
          `pulse_lcd_print_i16((int16_t)(${renderExpr(node.value, ctx, cb)}));`,
        );
        break;
      }
      case "rgb_led_set": {
        const dev = resolveDeviceOrFallback(
          ctx.rgbLeds,
          node.deviceId,
          { id: node.deviceId, r: "P1.0", g: "P1.1", b: "P1.2", commonAnode: true },
          "RGB LED",
          cb.warnings,
        );
        const rp = parseMcs51Pin(dev.r);
        const gp = parseMcs51Pin(dev.g);
        const bp = parseMcs51Pin(dev.b);
        const lv = (on: boolean) => (on !== dev.commonAnode ? 1 : 0);
        if (rp && gp && bp) {
          cb.emit(
            indent,
            `${rp.sfrName}_${rp.bit} = ${lv(node.r)}; ${gp.sfrName}_${gp.bit} = ${lv(node.g)}; ${bp.sfrName}_${bp.bit} = ${lv(node.b)};`,
            node.id,
          );
        } else {
          cb.warn("RGB LED 引脚格式不支持 8051");
        }
        break;
      }
      case "traffic_light_set": {
        const dev = resolveDeviceOrFallback(
          ctx.trafficLights,
          node.deviceId,
          { id: node.deviceId, red: "P1.0", yellow: "P1.1", green: "P1.2", activeLow: true },
          "红绿灯",
          cb.warnings,
        );
        const rp = parseMcs51Pin(dev.red);
        const yp = parseMcs51Pin(dev.yellow);
        const gp = parseMcs51Pin(dev.green);
        const lv = (on: boolean) => (on !== dev.activeLow ? 1 : 0);
        if (rp && yp && gp) {
          cb.emit(
            indent,
            `${rp.sfrName}_${rp.bit} = ${lv(node.red)}; ${yp.sfrName}_${yp.bit} = ${lv(node.yellow)}; ${gp.sfrName}_${gp.bit} = ${lv(node.green)};`,
            node.id,
          );
        } else {
          cb.warn("红绿灯引脚格式不支持 8051");
        }
        break;
      }
      case "servo_set_angle": {
        const dev = resolveDeviceOrFallback(
          ctx.servos,
          node.deviceId,
          { id: node.deviceId, pwm: "P1.3", initialAngle: 90 },
          "SG90 舵机",
          cb.warnings,
        );
        const p = parseMcs51Pin(dev.pwm) ?? { port: 1, bit: 3, sfrName: "P1" as const, sfrAddr: 0x90, bitAddr: 0x93 };
        const angleExpr = renderExpr(node.angle, ctx, cb);
        cb.addHelper(
          "servo_sg90",
          `static void pulse_servo_write(int16_t angle) {
    uint8_t k, i, units;
    if (angle < 0) angle = 0;
    if (angle > 180) angle = 180;
    units = (uint8_t)(10 + (angle / 9) * 2);
    for (k = 0; k < 2; k++) {
        ${p.sfrName}_${p.bit} = 1;
        for (i = 0; i < units; i++) { /* ~50us */ __asm nop __endasm; }
        ${p.sfrName}_${p.bit} = 0;
        pulse_delay_ms(18);
    }
}`,
        );
        cb.emit(indent, `pulse_servo_write(${angleExpr});`, node.id);
        break;
      }
      case "buzzer_beep": {
        const dev = resolveDeviceOrFallback(
          ctx.buzzers,
          node.deviceId,
          { id: node.deviceId, pin: "P1.5", passive: true },
          "蜂鸣器",
          cb.warnings,
        );
        emitBuzzerHelper(cb, dev.pin, dev.passive);
        const freq = Math.max(100, Math.min(8000, Math.trunc(node.freqHz)));
        const dur = Math.max(10, Math.min(5000, Math.trunc(node.durationMs)));
        cb.emit(indent, `pulse_buzzer_beep(${freq}u, ${dur}u);`, node.id);
        break;
      }
      case "buzzer_note": {
        const freq = BUZZER_NOTE_FREQ[node.note] ?? 0;
        const dur = Math.max(20, Math.min(5000, Math.trunc(node.beatMs)));
        if (freq <= 0) {
          emitDelayHelper(cb, ctx);
          cb.emit(indent, `pulse_delay_ms(${dur}u); /* REST */`, node.id);
        } else {
          const dev = resolveDeviceOrFallback(
            ctx.buzzers,
            node.deviceId,
            { id: node.deviceId, pin: "P1.5", passive: true },
            "蜂鸣器",
            cb.warnings,
          );
          emitBuzzerHelper(cb, dev.pin, dev.passive);
          cb.emit(indent, `pulse_buzzer_beep(${freq}u, ${dur}u); /* ${node.note} */`, node.id);
        }
        break;
      }
      case "shift595_write": {
        const dev = resolveDeviceOrFallback(
          ctx.shift595s,
          node.deviceId,
          { id: node.deviceId, ser: "P3.4", sck: "P3.6", rck: "P3.5", activeLow: false },
          "74HC595",
          cb.warnings,
        );
        emitHc595Helper(cb, dev.ser, dev.sck, dev.rck, dev.activeLow);
        cb.emit(
          indent,
          `pulse_hc595_write((uint8_t)(${renderExpr(node.value, ctx, cb)}));`,
          node.id,
        );
        break;
      }
      case "stepper_step": {
        const dev = resolveDeviceOrFallback(
          ctx.steppers,
          node.deviceId,
          { id: node.deviceId, a: "P1.0", b: "P1.1", c: "P1.2", d: "P1.3", activeHigh: true },
          "步进电机",
          cb.warnings,
        );
        emitStepperHelper(cb, dev.a, dev.b, dev.c, dev.d, dev.activeHigh, ctx);
        const steps = Math.max(1, Math.min(255, Math.trunc(node.steps)));
        const delayMs = Math.max(1, Math.min(200, Math.trunc(node.delayMs)));
        cb.emit(
          indent,
          `pulse_stepper_step(${steps}u, ${node.dir === "ccw" ? 1 : 0}u, ${delayMs}u);`,
          node.id,
        );
        break;
      }
      case "dc_motor_set": {
        const dev = resolveDeviceOrFallback(
          ctx.dcMotors,
          node.deviceId,
          { id: node.deviceId, pwm: "P1.7", dir: "P3.7", activeHigh: true },
          "直流电机",
          cb.warnings,
        );
        const pwmPin = parseMcs51Pin(dev.pwm);
        const dirPin = dev.dir ? parseMcs51Pin(dev.dir) : null;
        if (pwmPin) {
          const onLevel = node.on === dev.activeHigh ? 1 : 0;
          const dirPart = dirPin ? ` ${dirPin.sfrName}_${dirPin.bit} = ${node.forward ? 1 : 0};` : "";
          cb.emit(indent, `${pwmPin.sfrName}_${pwmPin.bit} = ${onLevel};${dirPart}`, node.id);
        } else {
          cb.warn("直流电机引脚格式不支持 8051");
        }
        break;
      }
      case "led_matrix_row": {
        const dev = resolveDeviceOrFallback(
          ctx.ledMatrices,
          node.deviceId,
          { id: node.deviceId, rows: "P2", cols: "P0", rowActiveHigh: true, colActiveLow: true },
          "8×8 点阵",
          cb.warnings,
        );
        const rowP = parseMcs51Port(dev.rows) ?? { port: 2, sfrName: "P2" as const, sfrAddr: 0xa0 };
        const colP = parseMcs51Port(dev.cols) ?? { port: 0, sfrName: "P0" as const, sfrAddr: 0x80 };
        cb.addHelper(
          "matrix_row",
          `static void pulse_matrix_row(uint8_t r, uint8_t pat) {
  uint8_t row_mask = (uint8_t)(1u << (r & 7u));
  ${rowP.sfrName} = ${dev.rowActiveHigh ? "row_mask" : "(uint8_t)(~row_mask)"};
  ${colP.sfrName} = ${dev.colActiveLow ? "(uint8_t)(~pat)" : "pat"};
}`,
        );
        const rExpr = renderExpr(node.row, ctx, cb);
        const pExpr = renderExpr(node.pattern, ctx, cb);
        cb.emit(indent, `pulse_matrix_row((uint8_t)(${rExpr}), (uint8_t)(${pExpr}));`, node.id);
        break;
      }
      case "led_matrix_bitmap": {
        const dev = resolveDeviceOrFallback(
          ctx.ledMatrices,
          node.deviceId,
          { id: node.deviceId, rows: "P2", cols: "P0", rowActiveHigh: true, colActiveLow: true },
          "8×8 点阵",
          cb.warnings,
        );
        const rowP = parseMcs51Port(dev.rows) ?? { port: 2, sfrName: "P2" as const, sfrAddr: 0xa0 };
        const colP = parseMcs51Port(dev.cols) ?? { port: 0, sfrName: "P0" as const, sfrAddr: 0x80 };
        emitDelayHelper(cb, ctx);
        cb.addHelper(
          "matrix_row",
          `static void pulse_matrix_row(uint8_t r, uint8_t pat) {
  uint8_t row_mask = (uint8_t)(1u << (r & 7u));
  ${rowP.sfrName} = ${dev.rowActiveHigh ? "row_mask" : "(uint8_t)(~row_mask)"};
  ${colP.sfrName} = ${dev.colActiveLow ? "(uint8_t)(~pat)" : "pat"};
}`,
        );
        const bmpName = `bmp_${node.id.replace(/[^a-zA-Z0-9_]/g, "_")}`;
        const bytes = Array.from({ length: 8 }, (_, i) =>
          `0x${((node.rows[i] ?? 0) & 0xff).toString(16).toUpperCase().padStart(2, "0")}`,
        ).join(", ");
        const rounds = Math.max(1, Math.min(200, Math.round((node.holdMs || 200) / 8)));
        cb.addGlobal(`static const uint8_t ${bmpName}[8] = { ${bytes} };`);
        cb.emit(
          indent,
          `for (uint8_t _t = 0; _t < ${rounds}u; _t++) { for (uint8_t _r = 0; _r < 8u; _r++) { pulse_matrix_row(_r, ${bmpName}[_r]); pulse_delay_ms(1u); } }`,
          node.id,
        );
        break;
      }
      case "at24c02_write": {
        const dev = resolveDeviceOrFallback(
          ctx.at24c02s,
          node.deviceId,
          { id: node.deviceId, scl: "P2.1", sda: "P2.0", addr: 0 },
          "AT24C02",
          cb.warnings,
        );
        emitAt24c02Helper(cb, dev.scl, dev.sda, dev.addr);
        const aExpr = renderExpr(node.addr, ctx, cb);
        const vExpr = renderExpr(node.value, ctx, cb);
        cb.emit(indent, `pulse_at24c02_write((uint8_t)(${aExpr}), (uint8_t)(${vExpr}));`, node.id);
        break;
      }
      case "ds1302_set_time": {
        const dev = resolveDeviceOrFallback(
          ctx.ds1302s,
          node.deviceId,
          { id: node.deviceId, rst: "P3.5", sclk: "P3.6", io: "P3.4" },
          "DS1302",
          cb.warnings,
        );
        emitDs1302Helper(cb, dev.rst, dev.sclk, dev.io);
        const hExpr = renderExpr(node.hour, ctx, cb);
        const mExpr = renderExpr(node.minute, ctx, cb);
        const sExpr = renderExpr(node.second, ctx, cb);
        cb.emit(
          indent,
          `pulse_ds1302_set_time((uint8_t)(${hExpr}), (uint8_t)(${mExpr}), (uint8_t)(${sExpr}));`,
          node.id,
        );
        break;
      }
      case "oled_clear":
      case "oled_print":
      case "oled_print_expr":
      case "ws2812_set_all":
      case "ws2812_set_pixel":
      case "ws2812_show":
      case "tft_clear":
      case "tft_fill_rect":
      case "tft_print":
      case "tft_print_expr":
        cb.warn(`8051 暂不支持 ${node.type}（面向 STM32/ESP32 板卡），已输出占位注释`);
        cb.emit(indent, `/* ${node.type} is only supported on STM32/ESP32 */`, node.id);
        break;
      case "uart_init":
        emitUartHelpers(cb, node.baud, ctx);
        cb.emit(indent, `pulse_uart_init_${node.baud}();`, node.id);
        state.uartInited = true;
        break;
      case "uart_print":
        if (!state.uartInited) {
          emitUartHelpers(cb, 9600, ctx);
          cb.emit(indent, `pulse_uart_init_9600();`);
          state.uartInited = true;
        }
        cb.emit(
          indent,
          `pulse_uart_puts("${escapeCString(node.text)}${node.newline ? "\\r\\n" : ""}");`,
          node.id,
        );
        break;
      case "uart_print_expr":
        if (!state.uartInited) {
          emitUartHelpers(cb, 9600, ctx);
          cb.emit(indent, `pulse_uart_init_9600();`);
          state.uartInited = true;
        }
        emitUartPrintI16(cb, ctx);
        if (node.label) {
          cb.emit(indent, `pulse_uart_puts("${escapeCString(node.label)}");`, node.id);
        }
        cb.emit(
          indent,
          `pulse_uart_print_i16((int16_t)(${renderExpr(node.value, ctx, cb)}));`,
          node.id,
        );
        if (node.newline) {
          cb.emit(indent, `pulse_uart_puts("\\r\\n");`);
        }
        break;
    }
  }
}

/** 将图形化积木程序生成为可由 SDCC 编译的 8051/STC C 源码 */
export function generateMcs51C(
  program: BlockProgram,
  ctx: BoardBlockContext,
): GeneratedCResult {
  const cb = new CodeBuilder();
  cb.addHeader("<8052.h>");
  cb.addHeader("<stdint.h>");

  for (const name of collectVarNames(program)) {
    cb.addGlobal(`static int16_t g_${name} = 0;`);
  }

  const funcSet = new Set<string>();
  const uniqueFuncs: Array<{ name: string; ident: string; body: BlockNode[] }> = [];
  for (const fn of program.functions ?? []) {
    const key = sanitizeVarName(fn.name);
    if (funcSet.has(key)) {
      cb.warn(`重复的子程序名: ${fn.name}`);
      continue;
    }
    funcSet.add(key);
    uniqueFuncs.push({ name: fn.name, ident: funcCIdent(fn.name), body: fn.body });
  }

  const state = { lcdInited: false, uartInited: false, repeatIdx: 0, loopDepth: 0, funcSet };
  const usesUartRx =
    scanUartRxInNodes(program.setup) ||
    scanUartRxInNodes(program.loop) ||
    uniqueFuncs.some((f) => scanUartRxInNodes(f.body));
  if (usesUartRx) {
    emitUartGetc(cb, ctx);
  }

  if (uniqueFuncs.length > 0) {
    for (const f of uniqueFuncs) {
      cb.emit(0, `static void ${f.ident}(void);`);
    }
    cb.emit(0, "");
    for (const f of uniqueFuncs) {
      cb.emit(0, `static void ${f.ident}(void) {`);
      emitNodes(cb, f.body, 1, ctx, state);
      cb.emit(0, `}`);
      cb.emit(0, "");
    }
  }

  cb.emit(0, "void main(void) {");
  if (usesUartRx && !program.setup.some((n) => n.type === "uart_init")) {
    cb.emit(1, "pulse_uart_init_9600();");
    state.uartInited = true;
  }
  emitNodes(cb, program.setup, 1, ctx, state);
  if (!state.lcdInited) {
    const lcdNode =
      findFirstLcdInNodes(program.loop) ??
      uniqueFuncs.map((f) => findFirstLcdInNodes(f.body)).find((x) => x !== null) ??
      null;
    if (lcdNode) {
      const dev = resolveDeviceOrFallback(
        ctx.lcd1602s,
        lcdNode.deviceId,
        { id: lcdNode.deviceId, data: "P0", rs: "P2.6", rw: "P2.5", e: "P2.7" },
        "LCD1602",
        cb.warnings,
      );
      emitLcd1602Helpers(cb, dev.data, dev.rs, dev.rw, dev.e, ctx);
      cb.emit(1, "pulse_lcd_init();");
      state.lcdInited = true;
    }
  }
  cb.emit(1, "while (1) {");
  emitNodes(cb, program.loop, 2, ctx, state);
  cb.emit(1, "}");
  cb.emit(0, "}");

  return cb.build("mcs51", "blocks_main.c");
}
