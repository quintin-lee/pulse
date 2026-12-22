import {
  resolveDeviceOrFallback,
  type BoardBlockContext,
  type TftLcdDescriptor,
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
  OLED_FONT_5X7_C,
  clampByte,
  escapeCString,
  formatNumberLiteral,
  funcCIdent,
  parseStm32Pin,
  parseStm32Port,
  varCIdent,
} from "./common";

interface FamilyRegs {
  family: "F0" | "F1" | "F4";
  gpioBase: number;
  rccGpioReg: number;
  rccGpioShift: number;
  rccUsart1Reg: number;
  rccUsart1Bit: number;
  usart1Base: number;
  idrOff: number;
  odrOff: number;
  bsrrOff: number;
  usartSrOff: number;
  usartDrOff: number;
  usartBrrOff: number;
  usartCr1Off: number;
  usartTxeMask: number;
  usartRdrOff: number;
  usartRxneMask: number;
}

type Stm32FamilyKey = "C0" | "F0" | "G0" | "F1" | "F4" | "L4" | "H7" | "WB";

const FAMILY_REGS: Record<Stm32FamilyKey, FamilyRegs> = {
  C0: {
    family: "F0",
    gpioBase: 0x5000_0000,
    rccGpioReg: 0x4002_1014,
    rccGpioShift: 17,
    rccUsart1Reg: 0x4002_1018,
    rccUsart1Bit: 14,
    usart1Base: 0x4001_3800,
    idrOff: 0x10,
    odrOff: 0x14,
    bsrrOff: 0x18,
    usartSrOff: 0x1c,
    usartDrOff: 0x28,
    usartBrrOff: 0x0c,
    usartCr1Off: 0x00,
    usartTxeMask: 1 << 7,
    usartRdrOff: 0x24,
    usartRxneMask: 1 << 5,
  },
  G0: {
    family: "F0",
    gpioBase: 0x5000_0000,
    rccGpioReg: 0x4002_1014,
    rccGpioShift: 17,
    rccUsart1Reg: 0x4002_1018,
    rccUsart1Bit: 14,
    usart1Base: 0x4001_3800,
    idrOff: 0x10,
    odrOff: 0x14,
    bsrrOff: 0x18,
    usartSrOff: 0x1c,
    usartDrOff: 0x28,
    usartBrrOff: 0x0c,
    usartCr1Off: 0x00,
    usartTxeMask: 1 << 7,
    usartRdrOff: 0x24,
    usartRxneMask: 1 << 5,
  },
  F0: {
    family: "F0",
    gpioBase: 0x4800_0000,
    rccGpioReg: 0x4002_1014, // RCC_AHBENR
    rccGpioShift: 17, // GPIOA bit 17
    rccUsart1Reg: 0x4002_1018, // RCC_APB2ENR
    rccUsart1Bit: 14,
    usart1Base: 0x4001_3800,
    idrOff: 0x10,
    odrOff: 0x14,
    bsrrOff: 0x18,
    usartSrOff: 0x1c, // ISR
    usartDrOff: 0x28, // TDR
    usartBrrOff: 0x0c,
    usartCr1Off: 0x00,
    usartTxeMask: 1 << 7,
    usartRdrOff: 0x24, // RDR
    usartRxneMask: 1 << 5,
  },
  F1: {
    family: "F1",
    gpioBase: 0x4001_0800,
    rccGpioReg: 0x4002_1018, // RCC_APB2ENR
    rccGpioShift: 2, // IOPAEN bit 2
    rccUsart1Reg: 0x4002_1018,
    rccUsart1Bit: 14,
    usart1Base: 0x4001_3800,
    idrOff: 0x08,
    odrOff: 0x0c,
    bsrrOff: 0x10,
    usartSrOff: 0x00,
    usartDrOff: 0x04,
    usartBrrOff: 0x08,
    usartCr1Off: 0x0c,
    usartTxeMask: 1 << 7,
    usartRdrOff: 0x04,
    usartRxneMask: 1 << 5,
  },
  F4: {
    family: "F4",
    gpioBase: 0x4002_0000,
    rccGpioReg: 0x4002_3830, // RCC_AHB1ENR
    rccGpioShift: 0, // GPIOAEN bit 0
    rccUsart1Reg: 0x4002_3844, // RCC_APB2ENR
    rccUsart1Bit: 4,
    usart1Base: 0x4001_1000,
    idrOff: 0x10,
    odrOff: 0x14,
    bsrrOff: 0x18,
    usartSrOff: 0x00,
    usartDrOff: 0x04,
    usartBrrOff: 0x08,
    usartCr1Off: 0x0c,
    usartTxeMask: 1 << 7,
    usartRdrOff: 0x04,
    usartRxneMask: 1 << 5,
  },
  L4: {
    family: "F4",
    gpioBase: 0x4800_0000,
    rccGpioReg: 0x4002_104c,
    rccGpioShift: 0,
    rccUsart1Reg: 0x4002_1060,
    rccUsart1Bit: 14,
    usart1Base: 0x4001_3800,
    idrOff: 0x10,
    odrOff: 0x14,
    bsrrOff: 0x18,
    usartSrOff: 0x1c,
    usartDrOff: 0x28,
    usartBrrOff: 0x0c,
    usartCr1Off: 0x00,
    usartTxeMask: 1 << 7,
    usartRdrOff: 0x24,
    usartRxneMask: 1 << 5,
  },
  H7: {
    family: "F4",
    gpioBase: 0x5802_0000,
    rccGpioReg: 0x5802_44e0,
    rccGpioShift: 0,
    rccUsart1Reg: 0x5802_44f0,
    rccUsart1Bit: 4,
    usart1Base: 0x4001_1000,
    idrOff: 0x10,
    odrOff: 0x14,
    bsrrOff: 0x18,
    usartSrOff: 0x1c,
    usartDrOff: 0x28,
    usartBrrOff: 0x0c,
    usartCr1Off: 0x00,
    usartTxeMask: 1 << 7,
    usartRdrOff: 0x24,
    usartRxneMask: 1 << 5,
  },
  WB: {
    family: "F4",
    gpioBase: 0x4800_0000,
    rccGpioReg: 0x5800_004c,
    rccGpioShift: 0,
    rccUsart1Reg: 0x5800_0060,
    rccUsart1Bit: 14,
    usart1Base: 0x4001_3800,
    idrOff: 0x10,
    odrOff: 0x14,
    bsrrOff: 0x18,
    usartSrOff: 0x1c,
    usartDrOff: 0x28,
    usartBrrOff: 0x0c,
    usartCr1Off: 0x00,
    usartTxeMask: 1 << 7,
    usartRdrOff: 0x24,
    usartRxneMask: 1 << 5,
  },
};

function hex32(v: number): string {
  return `0x${(v >>> 0).toString(16).toUpperCase().padStart(8, "0")}UL`;
}

function recordPinUsage(
  pinStr: string,
  dir: "out" | "in",
  usedPorts: Set<number>,
  outPins: Set<string>,
  inPins: Set<string>,
): void {
  const p = parseStm32Pin(pinStr);
  if (!p) return;
  usedPorts.add(p.portIdx);
  const key = `P${p.portLetter}${p.bit}`;
  if (dir === "out") outPins.add(key);
  else inPins.add(key);
}

function recordPortUsage(portStr: string, usedPorts: Set<number>, outPorts: Set<number>): void {
  const p = parseStm32Port(portStr);
  if (!p) return;
  usedPorts.add(p.portIdx);
  outPorts.add(p.portIdx);
}

function scanExprPins(
  expr: ExprNode,
  ctx: BoardBlockContext,
  usedPorts: Set<number>,
  outPins: Set<string>,
  inPins: Set<string>,
): void {
  switch (expr.kind) {
    case "pin_read":
      recordPinUsage(expr.pin, "in", usedPorts, outPins, inPins);
      break;
    case "port_read": {
      const p = parseStm32Port(expr.port);
      if (p) usedPorts.add(p.portIdx);
      break;
    }
    case "button_pressed": {
      const dev = ctx.pushButtons.find((d) => d.id === expr.deviceId) ?? ctx.pushButtons[0];
      const pin = dev?.buttons[expr.index] ?? dev?.buttons[0] ?? "PA0";
      recordPinUsage(pin, "in", usedPorts, outPins, inPins);
      break;
    }
    case "dip_read": {
      const dev = ctx.dipSwitches.find((d) => d.id === expr.deviceId) ?? ctx.dipSwitches[0];
      const pin = dev?.switches[expr.index] ?? dev?.switches[0] ?? "PA0";
      recordPinUsage(pin, "in", usedPorts, outPins, inPins);
      break;
    }
    case "keypad_scan": {
      const dev = ctx.matrixKeypads.find((d) => d.id === expr.deviceId) ?? ctx.matrixKeypads[0];
      const p = parseStm32Port(dev?.port ?? "PB");
      if (p) usedPorts.add(p.portIdx);
      break;
    }
    case "ds18b20_read_c": {
      const dev = ctx.ds18b20s.find((d) => d.id === expr.deviceId) ?? ctx.ds18b20s[0];
      recordPinUsage(dev?.dq ?? "PA8", "out", usedPorts, outPins, inPins);
      break;
    }
    case "at24c02_read": {
      const dev = ctx.at24c02s.find((d) => d.id === expr.deviceId) ?? ctx.at24c02s[0];
      recordPinUsage(dev?.scl ?? "PB6", "out", usedPorts, outPins, inPins);
      recordPinUsage(dev?.sda ?? "PB7", "out", usedPorts, outPins, inPins);
      scanExprPins(expr.addr, ctx, usedPorts, outPins, inPins);
      break;
    }
    case "ds1302_read": {
      const dev = ctx.ds1302s.find((d) => d.id === expr.deviceId) ?? ctx.ds1302s[0];
      recordPinUsage(dev?.rst ?? "PB0", "out", usedPorts, outPins, inPins);
      recordPinUsage(dev?.sclk ?? "PB1", "out", usedPorts, outPins, inPins);
      recordPinUsage(dev?.io ?? "PB2", "out", usedPorts, outPins, inPins);
      break;
    }
    case "encoder_step":
    case "encoder_button": {
      const dev = ctx.rotaryEncoders.find((d) => d.id === expr.deviceId) ?? ctx.rotaryEncoders[0];
      recordPinUsage(dev?.a ?? "PA0", "in", usedPorts, outPins, inPins);
      recordPinUsage(dev?.b ?? "PA1", "in", usedPorts, outPins, inPins);
      recordPinUsage(dev?.sw ?? "PA2", "in", usedPorts, outPins, inPins);
      break;
    }
    case "binary":
      scanExprPins(expr.left, ctx, usedPorts, outPins, inPins);
      scanExprPins(expr.right, ctx, usedPorts, outPins, inPins);
      break;
    case "unary":
      scanExprPins(expr.operand, ctx, usedPorts, outPins, inPins);
      break;
    default:
      break;
  }
}

function scanBlockPins(
  nodes: readonly BlockNode[],
  ctx: BoardBlockContext,
  usedPorts: Set<number>,
  outPins: Set<string>,
  inPins: Set<string>,
  outPorts: Set<number>,
): void {
  for (const node of nodes) {
    if (node.disabled) continue;
    switch (node.type) {
      case "pin_write":
      case "pin_toggle":
        recordPinUsage(node.pin, "out", usedPorts, outPins, inPins);
        break;
      case "port_write":
        recordPortUsage(node.port, usedPorts, outPorts);
        scanExprPins(node.value, ctx, usedPorts, outPins, inPins);
        break;
      case "led_array_write": {
        const dev = ctx.ledArrays.find((d) => d.id === node.deviceId) ?? ctx.ledArrays[0];
        recordPortUsage(dev?.port ?? ctx.defaultPort, usedPorts, outPorts);
        scanExprPins(node.mask, ctx, usedPorts, outPins, inPins);
        break;
      }
      case "led_array_bit": {
        const dev = ctx.ledArrays.find((d) => d.id === node.deviceId) ?? ctx.ledArrays[0];
        const port = dev?.port ?? ctx.defaultPort;
        recordPinUsage(`${port}${Math.max(0, Math.min(7, node.index))}`, "out", usedPorts, outPins, inPins);
        break;
      }
      case "rgb_led_set": {
        const dev = ctx.rgbLeds.find((d) => d.id === node.deviceId) ?? ctx.rgbLeds[0];
        recordPinUsage(dev?.r ?? "PA0", "out", usedPorts, outPins, inPins);
        recordPinUsage(dev?.g ?? "PA1", "out", usedPorts, outPins, inPins);
        recordPinUsage(dev?.b ?? "PA2", "out", usedPorts, outPins, inPins);
        break;
      }
      case "traffic_light_set": {
        const dev = ctx.trafficLights.find((d) => d.id === node.deviceId) ?? ctx.trafficLights[0];
        recordPinUsage(dev?.red ?? "PA0", "out", usedPorts, outPins, inPins);
        recordPinUsage(dev?.yellow ?? "PA1", "out", usedPorts, outPins, inPins);
        recordPinUsage(dev?.green ?? "PA2", "out", usedPorts, outPins, inPins);
        break;
      }
      case "servo_set_angle": {
        const dev = ctx.servos.find((d) => d.id === node.deviceId) ?? ctx.servos[0];
        recordPinUsage(dev?.pwm ?? "PA6", "out", usedPorts, outPins, inPins);
        scanExprPins(node.angle, ctx, usedPorts, outPins, inPins);
        break;
      }
      case "buzzer_beep": {
        const dev = ctx.buzzers.find((d) => d.id === node.deviceId) ?? ctx.buzzers[0];
        recordPinUsage(dev?.pin ?? "PA3", "out", usedPorts, outPins, inPins);
        break;
      }
      case "shift595_write": {
        const dev = ctx.shift595s.find((d) => d.id === node.deviceId) ?? ctx.shift595s[0];
        recordPinUsage(dev?.ser ?? "PA4", "out", usedPorts, outPins, inPins);
        recordPinUsage(dev?.sck ?? "PA5", "out", usedPorts, outPins, inPins);
        recordPinUsage(dev?.rck ?? "PA6", "out", usedPorts, outPins, inPins);
        scanExprPins(node.value, ctx, usedPorts, outPins, inPins);
        break;
      }
      case "stepper_step": {
        const dev = ctx.steppers.find((d) => d.id === node.deviceId) ?? ctx.steppers[0];
        recordPinUsage(dev?.a ?? "PB0", "out", usedPorts, outPins, inPins);
        recordPinUsage(dev?.b ?? "PB1", "out", usedPorts, outPins, inPins);
        recordPinUsage(dev?.c ?? "PB2", "out", usedPorts, outPins, inPins);
        recordPinUsage(dev?.d ?? "PB3", "out", usedPorts, outPins, inPins);
        break;
      }
      case "dc_motor_set": {
        const dev = ctx.dcMotors.find((d) => d.id === node.deviceId) ?? ctx.dcMotors[0];
        recordPinUsage(dev?.pwm ?? "PA7", "out", usedPorts, outPins, inPins);
        if (dev?.dir) recordPinUsage(dev.dir, "out", usedPorts, outPins, inPins);
        break;
      }
      case "led_matrix_row": {
        const dev = ctx.ledMatrices.find((d) => d.id === node.deviceId) ?? ctx.ledMatrices[0];
        recordPortUsage(dev?.rows ?? "PA", usedPorts, outPorts);
        recordPortUsage(dev?.cols ?? "PB", usedPorts, outPorts);
        scanExprPins(node.row, ctx, usedPorts, outPins, inPins);
        scanExprPins(node.pattern, ctx, usedPorts, outPins, inPins);
        break;
      }
      case "at24c02_write": {
        const dev = ctx.at24c02s.find((d) => d.id === node.deviceId) ?? ctx.at24c02s[0];
        recordPinUsage(dev?.scl ?? "PB6", "out", usedPorts, outPins, inPins);
        recordPinUsage(dev?.sda ?? "PB7", "out", usedPorts, outPins, inPins);
        scanExprPins(node.addr, ctx, usedPorts, outPins, inPins);
        scanExprPins(node.value, ctx, usedPorts, outPins, inPins);
        break;
      }
      case "ds1302_set_time": {
        const dev = ctx.ds1302s.find((d) => d.id === node.deviceId) ?? ctx.ds1302s[0];
        recordPinUsage(dev?.rst ?? "PB0", "out", usedPorts, outPins, inPins);
        recordPinUsage(dev?.sclk ?? "PB1", "out", usedPorts, outPins, inPins);
        recordPinUsage(dev?.io ?? "PB2", "out", usedPorts, outPins, inPins);
        scanExprPins(node.hour, ctx, usedPorts, outPins, inPins);
        scanExprPins(node.minute, ctx, usedPorts, outPins, inPins);
        scanExprPins(node.second, ctx, usedPorts, outPins, inPins);
        break;
      }
      case "lcd1602_print":
      case "lcd1602_print_expr":
      case "lcd1602_clear": {
        const dev = ctx.lcd1602s.find((d) => d.id === node.deviceId) ?? ctx.lcd1602s[0];
        recordPortUsage(dev?.data ?? "PA", usedPorts, outPorts);
        recordPinUsage(dev?.rs ?? "PB0", "out", usedPorts, outPins, inPins);
        recordPinUsage(dev?.rw ?? "PB1", "out", usedPorts, outPins, inPins);
        recordPinUsage(dev?.e ?? "PB2", "out", usedPorts, outPins, inPins);
        if (node.type === "lcd1602_print_expr") {
          scanExprPins(node.value, ctx, usedPorts, outPins, inPins);
        }
        break;
      }
      case "seven_seg_show": {
        const dev = ctx.sevenSegs.find((d) => d.id === node.deviceId) ?? ctx.sevenSegs[0];
        recordPortUsage(dev?.segments ?? "PA", usedPorts, outPorts);
        const dm = /^P([A-I])/i.exec(dev?.digits ?? "PB");
        if (dm) recordPortUsage(`P${dm[1].toUpperCase()}`, usedPorts, outPorts);
        scanExprPins(node.value, ctx, usedPorts, outPins, inPins);
        break;
      }
      case "oled_print_expr":
        scanExprPins(node.value, ctx, usedPorts, outPins, inPins);
        break;
      case "ws2812_set_all":
        scanExprPins(node.r, ctx, usedPorts, outPins, inPins);
        scanExprPins(node.g, ctx, usedPorts, outPins, inPins);
        scanExprPins(node.b, ctx, usedPorts, outPins, inPins);
        break;
      case "ws2812_set_pixel":
        scanExprPins(node.index, ctx, usedPorts, outPins, inPins);
        scanExprPins(node.r, ctx, usedPorts, outPins, inPins);
        scanExprPins(node.g, ctx, usedPorts, outPins, inPins);
        scanExprPins(node.b, ctx, usedPorts, outPins, inPins);
        break;
      case "tft_clear":
      case "tft_fill_rect":
      case "tft_print":
      case "tft_print_expr": {
        const dev = ctx.tfts.find((d) => d.id === node.deviceId) ?? ctx.tfts[0];
        recordPinUsage(dev?.dc ?? "PA3", "out", usedPorts, outPins, inPins);
        if (dev?.cs) recordPinUsage(dev.cs, "out", usedPorts, outPins, inPins);
        if (dev?.rst) recordPinUsage(dev.rst, "out", usedPorts, outPins, inPins);
        if (dev?.bl) recordPinUsage(dev.bl, "out", usedPorts, outPins, inPins);
        if (node.type === "tft_fill_rect") {
          scanExprPins(node.x, ctx, usedPorts, outPins, inPins);
          scanExprPins(node.y, ctx, usedPorts, outPins, inPins);
          scanExprPins(node.w, ctx, usedPorts, outPins, inPins);
          scanExprPins(node.h, ctx, usedPorts, outPins, inPins);
        } else if (node.type === "tft_print_expr") {
          scanExprPins(node.value, ctx, usedPorts, outPins, inPins);
        }
        break;
      }
      case "var_set":
        scanExprPins(node.value, ctx, usedPorts, outPins, inPins);
        break;
      case "uart_print_expr":
        scanExprPins(node.value, ctx, usedPorts, outPins, inPins);
        break;
      case "repeat":
      case "for_range":
        scanBlockPins(node.body, ctx, usedPorts, outPins, inPins, outPorts);
        break;
      case "while_cond":
        scanExprPins(node.cond, ctx, usedPorts, outPins, inPins);
        scanBlockPins(node.body, ctx, usedPorts, outPins, inPins, outPorts);
        break;
      case "if_else":
        scanExprPins(node.cond, ctx, usedPorts, outPins, inPins);
        scanBlockPins(node.thenBody, ctx, usedPorts, outPins, inPins, outPorts);
        scanBlockPins(node.elseBody, ctx, usedPorts, outPins, inPins, outPorts);
        break;
      default:
        break;
    }
  }
}

function emitBaseHelpers(cb: CodeBuilder, regs: FamilyRegs, ctx: BoardBlockContext): void {
  const iterPerMs = Math.max(100, Math.round(ctx.clockHz / 8000));
  cb.addHelper(
    "mmio",
    `#define REG32(addr) (*(volatile uint32_t *)(addr))
#define PULSE_GPIO_BASE(idx) (${hex32(regs.gpioBase)} + ((uint32_t)(idx) * 0x400UL))
#define PULSE_GPIO_IDR(idx)  REG32(PULSE_GPIO_BASE(idx) + ${regs.idrOff}UL)
#define PULSE_GPIO_ODR(idx)  REG32(PULSE_GPIO_BASE(idx) + ${regs.odrOff}UL)
#define PULSE_GPIO_BSRR(idx) REG32(PULSE_GPIO_BASE(idx) + ${regs.bsrrOff}UL)
#define PULSE_RCC_GPIO_ENR   REG32(${hex32(regs.rccGpioReg)})`,
  );

  if (regs.family === "F1") {
    cb.addHelper(
      "gpio_cfg",
      `static void pulse_gpio_mode(uint8_t port, uint8_t pin, uint8_t is_out) {
  volatile uint32_t *cr = (volatile uint32_t *)(PULSE_GPIO_BASE(port) + (pin >= 8 ? 4UL : 0UL));
  uint32_t shift = (uint32_t)((pin & 7U) * 4U);
  *cr = (*cr & ~(0xFUL << shift)) | ((is_out ? 0x2UL : 0x8UL) << shift);
}`,
    );
  } else {
    cb.addHelper(
      "gpio_cfg",
      `static void pulse_gpio_mode(uint8_t port, uint8_t pin, uint8_t is_out) {
  volatile uint32_t *moder = (volatile uint32_t *)PULSE_GPIO_BASE(port);
  uint32_t shift = (uint32_t)(pin * 2U);
  *moder = (*moder & ~(0x3UL << shift)) | ((is_out ? 0x1UL : 0x0UL) << shift);
}`,
    );
  }

  cb.addHelper(
    "delay_ms",
    `static void pulse_delay_ms(uint32_t ms) {
  volatile uint32_t i;
  volatile uint32_t j;
  for (i = 0; i < ms; i++) {
    for (j = 0; j < ${iterPerMs}UL; j++) {
    }
  }
}`,
  );
}

function emitUartHelpers(cb: CodeBuilder, regs: FamilyRegs, baud: 9600 | 115200, ctx: BoardBlockContext): void {
  const brr = Math.max(1, Math.round(ctx.clockHz / baud));
  cb.addHelper(
    `uart_init_${baud}`,
    `static void pulse_uart_init_${baud}(void) {
  REG32(${hex32(regs.rccUsart1Reg)}) |= (1UL << ${regs.rccUsart1Bit}U);
  REG32(${hex32(regs.usart1Base + regs.usartBrrOff)}) = ${brr}UL;
  REG32(${hex32(regs.usart1Base + regs.usartCr1Off)}) = ${regs.family === "F0" ? "0x000CUL | 0x0001UL" : "0x200CUL"};
}`,
  );
  cb.addHelper(
    "uart_putc",
    `static void pulse_uart_putc(uint8_t c) {
  while ((REG32(${hex32(regs.usart1Base + regs.usartSrOff)}) & ${hex32(regs.usartTxeMask)}) == 0UL) {
  }
  REG32(${hex32(regs.usart1Base + regs.usartDrOff)}) = c;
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

function emitUartPrintU32(cb: CodeBuilder, regs: FamilyRegs, ctx: BoardBlockContext): void {
  emitUartHelpers(cb, regs, 9600, ctx);
  cb.addHelper(
    "uart_print_u32",
    `static void pulse_uart_print_u32(uint32_t v) {
  char buf[12];
  uint8_t n = 0;
  if (v == 0UL) {
    pulse_uart_putc('0');
    return;
  }
  while (v > 0UL) {
    buf[n++] = (char)('0' + (v % 10UL));
    v /= 10UL;
  }
  while (n > 0) {
    pulse_uart_putc((uint8_t)buf[--n]);
  }
}`,
  );
}

function emitSeg4Helper(
  cb: CodeBuilder,
  segPortIdx: number,
  digPortIdx: number,
  digStartBit: number,
  segActiveHigh: boolean,
  digActiveLow: boolean,
): void {
  const start = Math.max(0, Math.min(12, Math.trunc(digStartBit)));
  const maskHex = `0x${(0x0f << start).toString(16).toUpperCase()}UL`;
  cb.addHelper(
    "seg4",
    `static const uint8_t PULSE_SEG_LUT[10] = {
  0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F
};
static void pulse_seg4_show(uint16_t val) {
  uint8_t digits[4];
  digits[0] = (uint8_t)((val / 1000U) % 10U);
  digits[1] = (uint8_t)((val / 100U) % 10U);
  digits[2] = (uint8_t)((val / 10U) % 10U);
  digits[3] = (uint8_t)(val % 10U);
  for (uint8_t i = 0; i < 4U; i++) {
    uint8_t pat = PULSE_SEG_LUT[digits[i]];
    uint32_t bit = (1UL << (${start}U + i));
    PULSE_GPIO_ODR(${segPortIdx}) = (PULSE_GPIO_ODR(${segPortIdx}) & ~0xFFUL) | (${segActiveHigh ? "pat" : "(uint8_t)(~pat)"});
    PULSE_GPIO_ODR(${digPortIdx}) = (PULSE_GPIO_ODR(${digPortIdx}) & ~${maskHex}) | (${digActiveLow ? `((~bit) & ${maskHex})` : "bit"});
    for (volatile uint32_t j = 0; j < 40UL; j++) {
    }
  }
}`,
  );
}

function emitLcdHelper(
  cb: CodeBuilder,
  dataPortIdx: number,
  rs: { portIdx: number; bit: number },
  rw: { portIdx: number; bit: number },
  en: { portIdx: number; bit: number },
): void {
  cb.addHelper(
    "lcd1602",
    `static void pulse_lcd_pulse(void) {
  PULSE_GPIO_BSRR(${en.portIdx}) = (1UL << ${en.bit}U);
  pulse_delay_ms(1);
  PULSE_GPIO_BSRR(${en.portIdx}) = (1UL << (${en.bit}U + 16U));
}
static void pulse_lcd_write(uint8_t rs_val, uint8_t byte) {
  PULSE_GPIO_BSRR(${rs.portIdx}) = rs_val ? (1UL << ${rs.bit}U) : (1UL << (${rs.bit}U + 16U));
  PULSE_GPIO_BSRR(${rw.portIdx}) = (1UL << (${rw.bit}U + 16U));
  PULSE_GPIO_ODR(${dataPortIdx}) = (PULSE_GPIO_ODR(${dataPortIdx}) & ~0xFFUL) | byte;
  pulse_lcd_pulse();
}
static void pulse_lcd_init(void) {
  pulse_lcd_write(0, 0x38);
  pulse_lcd_write(0, 0x0C);
  pulse_lcd_write(0, 0x06);
  pulse_lcd_write(0, 0x01);
}
static void pulse_lcd_print(uint8_t row, uint8_t col, const char *s) {
  pulse_lcd_write(0, (uint8_t)((row ? 0xC0 : 0x80) + (col & 0x0F)));
  while (*s) {
    pulse_lcd_write(1, (uint8_t)*s++);
  }
}`,
  );
}

function emitLcdPrintU32Helper(
  cb: CodeBuilder,
  dataPortIdx: number,
  rs: { portIdx: number; bit: number },
  rw: { portIdx: number; bit: number },
  en: { portIdx: number; bit: number },
): void {
  emitLcdHelper(cb, dataPortIdx, rs, rw, en);
  cb.addHelper(
    "lcd1602_print_u32",
    `static void pulse_lcd_print_u32(uint32_t v) {
  char buf[11];
  uint8_t i = 0;
  if (v == 0UL) {
    pulse_lcd_write(1, '0');
    return;
  }
  while (v > 0UL) {
    buf[i++] = (char)('0' + (v % 10UL));
    v /= 10UL;
  }
  while (i > 0) {
    pulse_lcd_write(1, (uint8_t)buf[--i]);
  }
}`,
  );
}

function emitDelayUsHelper(cb: CodeBuilder, ctx: BoardBlockContext): void {
  const iterPerUs = Math.max(1, Math.round(ctx.clockHz / 8_000_000));
  cb.addHelper(
    "delay_us",
    `static void pulse_delay_us(uint32_t us) {
  volatile uint32_t i;
  volatile uint32_t j;
  for (i = 0; i < us; i++) {
    for (j = 0; j < ${iterPerUs}UL; j++) {
    }
  }
}`,
  );
}

function emitArmDs18b20Helper(cb: CodeBuilder, dqPin: string, ctx: BoardBlockContext): void {
  const dq = parseStm32Pin(dqPin) ?? { portLetter: "A", portIdx: 0, bit: 8 };
  emitDelayUsHelper(cb, ctx);
  cb.addHelper(
    "ds18b20",
    `static void pulse_ow_low(void) {
  pulse_gpio_mode(${dq.portIdx}, ${dq.bit}, 1);
  PULSE_GPIO_BSRR(${dq.portIdx}) = (1UL << (${dq.bit}U + 16U));
}
static void pulse_ow_release(void) {
  pulse_gpio_mode(${dq.portIdx}, ${dq.bit}, 0);
}
static uint8_t pulse_ow_sample(void) {
  return (uint8_t)((PULSE_GPIO_IDR(${dq.portIdx}) >> ${dq.bit}U) & 1UL);
}
static uint8_t pulse_ow_reset(void) {
  pulse_ow_low();
  pulse_delay_us(500);
  pulse_ow_release();
  pulse_delay_us(65);
  uint8_t present = pulse_ow_sample() ? 0U : 1U;
  pulse_delay_us(420);
  return present;
}
static void pulse_ow_write_byte(uint8_t dat) {
  for (uint8_t i = 0; i < 8U; i++) {
    pulse_ow_low();
    if (dat & 1U) pulse_ow_release();
    pulse_delay_us(60);
    pulse_ow_release();
    dat >>= 1;
  }
}
static uint8_t pulse_ow_read_bit(void) {
  pulse_ow_low();
  pulse_delay_us(2);
  pulse_ow_release();
  pulse_delay_us(10);
  uint8_t b = pulse_ow_sample();
  pulse_delay_us(50);
  return b;
}
static uint8_t pulse_ow_read_byte(void) {
  uint8_t dat = 0;
  for (uint8_t i = 0; i < 8U; i++) {
    dat >>= 1;
    if (pulse_ow_read_bit()) dat |= 0x80U;
  }
  return dat;
}
static uint8_t pulse_ds18b20_read_c(void) {
  if (!pulse_ow_reset()) return 0U;
  pulse_ow_write_byte(0xCCU);
  pulse_ow_write_byte(0x44U);
  for (uint32_t w = 0; w < 40000UL && !pulse_ow_read_bit(); w++) {}
  if (!pulse_ow_reset()) return 0U;
  pulse_ow_write_byte(0xCCU);
  pulse_ow_write_byte(0xBEU);
  uint8_t lo = pulse_ow_read_byte();
  uint8_t hi = pulse_ow_read_byte();
  if (hi & 0x80U) return 0U;
  return (uint8_t)(((hi << 4) & 0xF0U) | ((lo >> 4) & 0x0FU));
}`,
  );
}

function emitArmAt24c02Helper(
  cb: CodeBuilder,
  sclPin: string,
  sdaPin: string,
  addr: number,
  ctx: BoardBlockContext,
): void {
  const scl = parseStm32Pin(sclPin) ?? { portLetter: "B", portIdx: 1, bit: 6 };
  const sda = parseStm32Pin(sdaPin) ?? { portLetter: "B", portIdx: 1, bit: 7 };
  const devW = (0xa0 | ((addr & 7) << 1)) & 0xff;
  const devR = (devW | 1) & 0xff;
  emitDelayUsHelper(cb, ctx);
  cb.addHelper(
    "at24c02",
    `static void pulse_i2c_scl(uint8_t high) {
  PULSE_GPIO_BSRR(${scl.portIdx}) = high ? (1UL << ${scl.bit}U) : (1UL << (${scl.bit}U + 16U));
}
static void pulse_i2c_sda(uint8_t high) {
  if (high) {
    pulse_gpio_mode(${sda.portIdx}, ${sda.bit}, 0);
  } else {
    pulse_gpio_mode(${sda.portIdx}, ${sda.bit}, 1);
    PULSE_GPIO_BSRR(${sda.portIdx}) = (1UL << (${sda.bit}U + 16U));
  }
}
static void pulse_i2c_start(void) {
  pulse_i2c_sda(1); pulse_i2c_scl(1); pulse_delay_us(5);
  pulse_i2c_sda(0); pulse_delay_us(5); pulse_i2c_scl(0);
}
static void pulse_i2c_stop(void) {
  pulse_i2c_sda(0); pulse_i2c_scl(1); pulse_delay_us(5);
  pulse_i2c_sda(1); pulse_delay_us(5);
}
static void pulse_i2c_send(uint8_t dat) {
  for (uint8_t i = 0; i < 8U; i++) {
    pulse_i2c_sda((dat & 0x80U) ? 1U : 0U);
    dat <<= 1;
    pulse_i2c_scl(1); pulse_delay_us(5); pulse_i2c_scl(0);
  }
  pulse_i2c_sda(1); pulse_i2c_scl(1); pulse_delay_us(5); pulse_i2c_scl(0);
}
static uint8_t pulse_i2c_recv_nack(void) {
  uint8_t dat = 0;
  pulse_i2c_sda(1);
  for (uint8_t i = 0; i < 8U; i++) {
    dat <<= 1;
    pulse_i2c_scl(1); pulse_delay_us(5);
    if ((PULSE_GPIO_IDR(${sda.portIdx}) >> ${sda.bit}U) & 1UL) dat |= 1U;
    pulse_i2c_scl(0);
  }
  pulse_i2c_sda(1); pulse_i2c_scl(1); pulse_delay_us(5); pulse_i2c_scl(0);
  return dat;
}
static void pulse_at24c02_write(uint8_t word_addr, uint8_t val) {
  pulse_i2c_start();
  pulse_i2c_send(0x${devW.toString(16).toUpperCase().padStart(2, "0")}U);
  pulse_i2c_send(word_addr);
  pulse_i2c_send(val);
  pulse_i2c_stop();
}
static uint8_t pulse_at24c02_read(uint8_t word_addr) {
  pulse_i2c_start();
  pulse_i2c_send(0x${devW.toString(16).toUpperCase().padStart(2, "0")}U);
  pulse_i2c_send(word_addr);
  pulse_i2c_start();
  pulse_i2c_send(0x${devR.toString(16).toUpperCase().padStart(2, "0")}U);
  uint8_t val = pulse_i2c_recv_nack();
  pulse_i2c_stop();
  return val;
}`,
  );
}

function emitArmDs1302Helper(
  cb: CodeBuilder,
  rstPin: string,
  sclkPin: string,
  ioPin: string,
): void {
  const rst = parseStm32Pin(rstPin) ?? { portLetter: "B", portIdx: 0, bit: 0 };
  const sclk = parseStm32Pin(sclkPin) ?? { portLetter: "B", portIdx: 0, bit: 1 };
  const io = parseStm32Pin(ioPin) ?? { portLetter: "B", portIdx: 0, bit: 2 };
  cb.addHelper(
    "ds1302",
    `static uint8_t pulse_ds1302_to_bcd(uint8_t v) {
  return (uint8_t)(((v / 10U) << 4) | (v % 10U));
}
static uint8_t pulse_ds1302_from_bcd(uint8_t b) {
  return (uint8_t)(((b >> 4) * 10U) + (b & 0x0FU));
}
static void pulse_ds1302_rst(uint8_t high) {
  PULSE_GPIO_BSRR(${rst.portIdx}) = high ? (1UL << ${rst.bit}U) : (1UL << (${rst.bit}U + 16U));
}
static void pulse_ds1302_sclk(uint8_t high) {
  PULSE_GPIO_BSRR(${sclk.portIdx}) = high ? (1UL << ${sclk.bit}U) : (1UL << (${sclk.bit}U + 16U));
}
static void pulse_ds1302_io_out(uint8_t high) {
  pulse_gpio_mode(${io.portIdx}, ${io.bit}, 1);
  PULSE_GPIO_BSRR(${io.portIdx}) = high ? (1UL << ${io.bit}U) : (1UL << (${io.bit}U + 16U));
}
static void pulse_ds1302_write_byte(uint8_t dat) {
  for (uint8_t i = 0; i < 8U; i++) {
    pulse_ds1302_io_out((dat & 0x01U) ? 1U : 0U);
    pulse_ds1302_sclk(1);
    pulse_ds1302_sclk(0);
    dat >>= 1;
  }
}
static void pulse_ds1302_write_reg(uint8_t cmd, uint8_t val) {
  pulse_ds1302_rst(0);
  pulse_ds1302_sclk(0);
  pulse_ds1302_rst(1);
  pulse_ds1302_write_byte(cmd);
  pulse_ds1302_write_byte(val);
  pulse_ds1302_rst(0);
  pulse_gpio_mode(${io.portIdx}, ${io.bit}, 0);
}
static uint8_t pulse_ds1302_read_reg(uint8_t cmd) {
  uint8_t dat = 0;
  pulse_ds1302_rst(0);
  pulse_ds1302_sclk(0);
  pulse_ds1302_rst(1);
  for (uint8_t i = 0; i < 7U; i++) {
    pulse_ds1302_io_out((cmd & 0x01U) ? 1U : 0U);
    pulse_ds1302_sclk(1);
    pulse_ds1302_sclk(0);
    cmd >>= 1;
  }
  pulse_ds1302_io_out((cmd & 0x01U) ? 1U : 0U);
  pulse_ds1302_sclk(1);
  pulse_gpio_mode(${io.portIdx}, ${io.bit}, 0);
  for (uint8_t i = 0; i < 8U; i++) {
    pulse_ds1302_sclk(0);
    dat >>= 1;
    if ((PULSE_GPIO_IDR(${io.portIdx}) >> ${io.bit}U) & 1UL) dat |= 0x80U;
    if (i < 7U) pulse_ds1302_sclk(1);
  }
  pulse_ds1302_rst(0);
  return dat;
}
static uint8_t pulse_ds1302_read_field(uint8_t cmd, uint8_t mask, uint8_t is_bcd) {
  uint8_t raw = (uint8_t)(pulse_ds1302_read_reg(cmd) & mask);
  return is_bcd ? pulse_ds1302_from_bcd(raw) : raw;
}
static void pulse_ds1302_set_time(uint8_t h, uint8_t m, uint8_t s) {
  pulse_ds1302_write_reg(0x8EU, 0x00U);
  pulse_ds1302_write_reg(0x80U, (uint8_t)(pulse_ds1302_to_bcd((uint8_t)(s % 60U)) & 0x7FU));
  pulse_ds1302_write_reg(0x82U, pulse_ds1302_to_bcd((uint8_t)(m % 60U)));
  pulse_ds1302_write_reg(0x84U, (uint8_t)(pulse_ds1302_to_bcd((uint8_t)(h % 24U)) & 0x3FU));
  pulse_ds1302_write_reg(0x8EU, 0x80U);
}`,
  );
}

function emitArmEncoderHelper(cb: CodeBuilder, aPin: string, bPin: string): void {
  const pa = parseStm32Pin(aPin) ?? { portLetter: "A", portIdx: 0, bit: 0 };
  const pb = parseStm32Pin(bPin) ?? { portLetter: "A", portIdx: 0, bit: 1 };
  cb.addHelper(
    "rotary_encoder",
    `static uint8_t pulse_enc_prev = 1U;
static uint8_t pulse_encoder_step(void) {
  uint8_t a = (uint8_t)((PULSE_GPIO_IDR(${pa.portIdx}) >> ${pa.bit}U) & 1UL);
  uint8_t dir = 0U;
  if (pulse_enc_prev && !a) {
    dir = ((PULSE_GPIO_IDR(${pb.portIdx}) >> ${pb.bit}U) & 1UL) ? 1U : 2U;
  }
  pulse_enc_prev = a;
  return dir;
}`,
  );
}

function stm32PinToAdcChannel(pinStr: string): number {
  const p = parseStm32Pin(pinStr);
  if (!p) return 0;
  if (p.portIdx === 0 && p.bit <= 7) return p.bit;
  if (p.portIdx === 1 && p.bit <= 1) return 8 + p.bit;
  if (p.portIdx === 2 && p.bit <= 5) return 10 + p.bit;
  return 0;
}

function emitArmAdcHelper(cb: CodeBuilder, regs: FamilyRegs): void {
  const isF4 = regs.family === "F4";
  const isF0 = regs.family === "F0";
  const adcBase = isF4 ? 0x4001_2000 : 0x4001_2400;
  const rccReg = isF4 ? 0x4002_3844 : 0x4002_1018;
  const rccBit = isF4 ? 8 : 9;
  cb.addHelper(
    "adc1",
    `static uint32_t pulse_adc_read(uint32_t ch) {
  REG32(${hex32(rccReg)}) |= (1UL << ${rccBit}U);
${
  isF0
    ? `  REG32(${hex32(adcBase + 0x08)}) = 1UL;
  REG32(${hex32(adcBase + 0x28)}) = (1UL << (ch & 15UL));
  REG32(${hex32(adcBase + 0x08)}) = (1UL << 2) | 1UL;
  return REG32(${hex32(adcBase + 0x40)}) & 0x0FFFUL;`
    : `  REG32(${hex32(adcBase + 0x34)}) = ch & 0x1FUL;
  REG32(${hex32(adcBase + 0x08)}) = (1UL << ${isF4 ? 30 : 22}) | 1UL;
  return REG32(${hex32(adcBase + 0x4c)}) & 0x0FFFUL;`
}
}`,
  );
}

function emitArmOledHelper(cb: CodeBuilder, regs: FamilyRegs, i2cAddr: number): void {
  const isF0 = regs.family === "F0";
  const isF4 = regs.family === "F4";
  const i2cRcc = isF4 ? 0x4002_3840 : 0x4002_101c;
  const i2cBase = 0x4000_5400;
  const addr7 = i2cAddr & 0x7f;
  cb.addHelper("oled_font", OLED_FONT_5X7_C);
  cb.addHelper(
    "oled_ssd1306",
    `static void pulse_oled_tx(uint8_t ctrl, const uint8_t *buf, uint8_t len) {
  REG32(${hex32(i2cRcc)}) |= (1UL << 21);
${
  isF0
    ? `  REG32(${hex32(i2cBase + 0x00)}) = 1UL;
  REG32(${hex32(i2cBase + 0x04)}) = ((uint32_t)0x${addr7.toString(16).toUpperCase()}U << 1) | ((uint32_t)(len + 1U) << 16) | (1UL << 13) | (1UL << 25);
  REG32(${hex32(i2cBase + 0x28)}) = ctrl;
  for (uint8_t i = 0; i < len; i++) {
    REG32(${hex32(i2cBase + 0x28)}) = buf[i];
  }`
    : `  REG32(${hex32(i2cBase + 0x00)}) = (1UL << 8) | 1UL;
  REG32(${hex32(i2cBase + 0x10)}) = ((uint32_t)0x${addr7.toString(16).toUpperCase()}U << 1);
  REG32(${hex32(i2cBase + 0x10)}) = ctrl;
  for (uint8_t i = 0; i < len; i++) {
    REG32(${hex32(i2cBase + 0x10)}) = buf[i];
  }
  REG32(${hex32(i2cBase + 0x00)}) = (1UL << 9) | 1UL;`
}
}
static void pulse_oled_cmd(uint8_t cmd) {
  pulse_oled_tx(0x00U, &cmd, 1U);
}
static void pulse_oled_set_pos(uint8_t page, uint8_t col) {
  uint8_t cmds[3];
  cmds[0] = (uint8_t)(0xB0U | (page & 7U));
  cmds[1] = (uint8_t)(col & 0x0FU);
  cmds[2] = (uint8_t)(0x10U | ((col >> 4) & 0x0FU));
  pulse_oled_tx(0x00U, cmds, 3U);
}
static void pulse_oled_clear(void) {
  uint8_t zeros[16];
  for (uint8_t i = 0; i < 16U; i++) zeros[i] = 0U;
  pulse_oled_cmd(0xAFU);
  for (uint8_t p = 0; p < 8U; p++) {
    pulse_oled_set_pos(p, 0U);
    for (uint8_t c = 0; c < 8U; c++) {
      pulse_oled_tx(0x40U, zeros, 16U);
    }
  }
}
static void pulse_oled_putc(char ch) {
  uint8_t c = (uint8_t)ch;
  if (c >= 'a' && c <= 'z') c = (uint8_t)(c - 32U);
  if (c < 0x20U || c > 0x5FU) c = 0x20U;
  uint8_t glyph[6];
  for (uint8_t i = 0; i < 5U; i++) glyph[i] = PULSE_FONT5X7[c - 0x20U][i];
  glyph[5] = 0x00U;
  pulse_oled_tx(0x40U, glyph, 6U);
}
static void pulse_oled_puts(uint8_t page, uint8_t col, const char *s) {
  pulse_oled_cmd(0xAFU);
  pulse_oled_set_pos(page, col);
  while (*s) pulse_oled_putc(*s++);
}
static void pulse_oled_print_u32(uint8_t page, uint8_t col, const char *label, uint32_t v) {
  char buf[11];
  uint8_t n = 0;
  pulse_oled_puts(page, col, label);
  if (v == 0UL) { pulse_oled_putc('0'); return; }
  while (v > 0UL) { buf[n++] = (char)('0' + (v % 10UL)); v /= 10UL; }
  while (n > 0U) pulse_oled_putc(buf[--n]);
}`,
  );
}

function emitArmWs2812Helper(cb: CodeBuilder, regs: FamilyRegs): void {
  const spiRcc = regs.family === "F4" ? 0x4002_3844 : 0x4002_1018;
  const spiBase = 0x4001_3000;
  cb.addHelper(
    "ws2812",
    `static uint8_t pulse_ws2812_buf[16U * 3U];
static void pulse_ws2812_set_pixel(uint8_t count, uint8_t idx, uint8_t r, uint8_t g, uint8_t b) {
  if (count > 16U) count = 16U;
  if (idx < count) {
    pulse_ws2812_buf[(uint32_t)idx * 3U] = g;
    pulse_ws2812_buf[(uint32_t)idx * 3U + 1U] = r;
    pulse_ws2812_buf[(uint32_t)idx * 3U + 2U] = b;
  }
}
static void pulse_ws2812_show(uint8_t count) {
  if (count > 16U) count = 16U;
  REG32(${hex32(spiRcc)}) |= (1UL << 12);
  REG32(${hex32(spiBase + 0x00)}) = (1UL << 6) | (1UL << 2);
  for (uint8_t i = 0; i < count; i++) {
    REG32(${hex32(spiBase + 0x0c)}) = pulse_ws2812_buf[(uint32_t)i * 3U];
    REG32(${hex32(spiBase + 0x0c)}) = pulse_ws2812_buf[(uint32_t)i * 3U + 1U];
    REG32(${hex32(spiBase + 0x0c)}) = pulse_ws2812_buf[(uint32_t)i * 3U + 2U];
  }
}
static void pulse_ws2812_set_all(uint8_t count, uint8_t r, uint8_t g, uint8_t b) {
  if (count > 16U) count = 16U;
  for (uint8_t i = 0; i < count; i++) {
    pulse_ws2812_buf[(uint32_t)i * 3U] = g;
    pulse_ws2812_buf[(uint32_t)i * 3U + 1U] = r;
    pulse_ws2812_buf[(uint32_t)i * 3U + 2U] = b;
  }
  pulse_ws2812_show(count);
}`,
  );
}

function emitArmTftTouchHelper(cb: CodeBuilder, regs: FamilyRegs): void {
  const isF0 = regs.family === "F0";
  const isF4 = regs.family === "F4";
  const i2cRcc = isF4 ? 0x4002_3840 : 0x4002_101c;
  const i2cBase = 0x4000_5400;
  cb.addHelper(
    "tft_touch",
    `static uint8_t pulse_touch_down = 0U;
static uint16_t pulse_touch_x = 0U;
static uint16_t pulse_touch_y = 0U;
static uint8_t pulse_touch_fresh = 0U;
static void pulse_touch_poll(void) {
  REG32(${hex32(i2cRcc)}) |= (1UL << 21);
${
  isF0
    ? `  REG32(${hex32(i2cBase + 0x00)}) = 1UL;
  REG32(${hex32(i2cBase + 0x04)}) = (0x15UL << 1) | (1UL << 16) | (1UL << 13) | (1UL << 25);
  REG32(${hex32(i2cBase + 0x28)}) = 0x02UL;
  REG32(${hex32(i2cBase + 0x04)}) = (0x15UL << 1) | (5UL << 16) | (1UL << 13) | (1UL << 10) | (1UL << 25);
  uint8_t fn = (uint8_t)REG32(${hex32(i2cBase + 0x24)});
  uint8_t xh = (uint8_t)REG32(${hex32(i2cBase + 0x24)});
  uint8_t xl = (uint8_t)REG32(${hex32(i2cBase + 0x24)});
  uint8_t yh = (uint8_t)REG32(${hex32(i2cBase + 0x24)});
  uint8_t yl = (uint8_t)REG32(${hex32(i2cBase + 0x24)});`
    : `  REG32(${hex32(i2cBase + 0x00)}) = (1UL << 8) | 1UL;
  REG32(${hex32(i2cBase + 0x10)}) = (0x15UL << 1);
  REG32(${hex32(i2cBase + 0x10)}) = 0x02UL;
  REG32(${hex32(i2cBase + 0x00)}) = (1UL << 9) | 1UL;
  REG32(${hex32(i2cBase + 0x00)}) = (1UL << 8) | (1UL << 10) | 1UL;
  REG32(${hex32(i2cBase + 0x10)}) = (0x15UL << 1) | 1UL;
  uint8_t fn = (uint8_t)REG32(${hex32(i2cBase + 0x10)});
  uint8_t xh = (uint8_t)REG32(${hex32(i2cBase + 0x10)});
  uint8_t xl = (uint8_t)REG32(${hex32(i2cBase + 0x10)});
  uint8_t yh = (uint8_t)REG32(${hex32(i2cBase + 0x10)});
  uint8_t yl = (uint8_t)REG32(${hex32(i2cBase + 0x10)});
  REG32(${hex32(i2cBase + 0x00)}) = (1UL << 9) | 1UL;`
}
  pulse_touch_down = (fn > 0U) ? 1U : 0U;
  pulse_touch_x = (uint16_t)(((uint16_t)(xh & 0x0FU) << 8) | (uint16_t)xl);
  pulse_touch_y = (uint16_t)(((uint16_t)(yh & 0x0FU) << 8) | (uint16_t)yl);
  pulse_touch_fresh = 3U;
}
static uint32_t pulse_touch_is_pressed(void) {
  pulse_touch_poll();
  return (uint32_t)pulse_touch_down;
}
static uint32_t pulse_touch_get_x(void) {
  if ((pulse_touch_fresh & 1U) == 0U) pulse_touch_poll();
  pulse_touch_fresh = (uint8_t)(pulse_touch_fresh & (uint8_t)~1U);
  return (uint32_t)pulse_touch_x;
}
static uint32_t pulse_touch_get_y(void) {
  if ((pulse_touch_fresh & 2U) == 0U) pulse_touch_poll();
  pulse_touch_fresh = (uint8_t)(pulse_touch_fresh & (uint8_t)~2U);
  return (uint32_t)pulse_touch_y;
}`,
  );
}

function emitArmTftHelper(cb: CodeBuilder, regs: FamilyRegs, dev: TftLcdDescriptor): void {
  cb.addHelper("oled_font", OLED_FONT_5X7_C);
  const w = dev.width;
  const h = dev.height;
  const isFsmc = regs.family === "F4" && dev.spiChannel === 0;
  const dc = parseStm32Pin(dev.dc) ?? { portLetter: "A", portIdx: 0, bit: 3 };
  const cs = dev.cs ? parseStm32Pin(dev.cs) : null;
  const rst = dev.rst ? parseStm32Pin(dev.rst) : null;
  const bl = dev.bl ? parseStm32Pin(dev.bl) : null;

  let busHeader: string;
  let busInit: string;
  if (isFsmc) {
    busHeader = `#define PULSE_TFT_REG (*(volatile uint16_t *)0x6C000000UL)
#define PULSE_TFT_RAM (*(volatile uint16_t *)0x6C000080UL)
static void pulse_tft_cmd(uint8_t cmd) {
  PULSE_TFT_REG = cmd;
}
static void pulse_tft_data8(uint8_t d) {
  PULSE_TFT_RAM = d;
}
static void pulse_tft_pixel(uint16_t c) {
  PULSE_TFT_RAM = c;
}
static void pulse_tft_end(void) {}`;
    busInit = `  (void)0;`;
  } else {
    const isSpi2 = dev.spiChannel === 2;
    const spiBase = isSpi2 ? 0x4000_3800 : 0x4001_3000;
    const spiRcc = isSpi2
      ? regs.family === "F4"
        ? 0x4002_3840
        : 0x4002_101c
      : regs.family === "F4"
        ? 0x4002_3844
        : 0x4002_1018;
    const rccBit = isSpi2 ? 14 : 12;
    const csLow = cs ? `  PULSE_GPIO_BSRR(${cs.portIdx}) = (1UL << (${cs.bit}U + 16U));\n` : "";
    const csHigh = cs ? `  PULSE_GPIO_BSRR(${cs.portIdx}) = (1UL << ${cs.bit}U);\n` : "";
    const rstHigh = rst ? `  PULSE_GPIO_BSRR(${rst.portIdx}) = (1UL << ${rst.bit}U);\n` : "";
    const blHigh = bl ? `  PULSE_GPIO_BSRR(${bl.portIdx}) = (1UL << ${bl.bit}U);\n` : "";
    busHeader = `static void pulse_tft_cmd(uint8_t cmd) {
${csLow}  PULSE_GPIO_BSRR(${dc.portIdx}) = (1UL << (${dc.bit}U + 16U));
  REG32(${hex32(spiBase + 0x0c)}) = cmd;
}
static void pulse_tft_data8(uint8_t d) {
${csLow}  PULSE_GPIO_BSRR(${dc.portIdx}) = (1UL << ${dc.bit}U);
  REG32(${hex32(spiBase + 0x0c)}) = d;
}
static void pulse_tft_pixel(uint16_t c) {
${csLow}  PULSE_GPIO_BSRR(${dc.portIdx}) = (1UL << ${dc.bit}U);
  REG32(${hex32(spiBase + 0x0c)}) = (uint8_t)(c >> 8);
  REG32(${hex32(spiBase + 0x0c)}) = (uint8_t)(c & 0xFFU);
}
static void pulse_tft_end(void) {
${csHigh || "  (void)0;\n"}}`;
    busInit = `  REG32(${hex32(spiRcc)}) |= (1UL << ${rccBit}U);
  REG32(${hex32(spiBase + 0x00)}) = (1UL << 6) | (1UL << 2);
${rstHigh}${blHigh}${csHigh}`;
  }

  cb.addHelper(
    "tft",
    `#define PULSE_TFT_W ${w}U
#define PULSE_TFT_H ${h}U
static uint8_t pulse_tft_inited = 0U;
${busHeader}
static void pulse_tft_init(void) {
  if (pulse_tft_inited) return;
  pulse_tft_inited = 1U;
${busInit}
  pulse_tft_cmd(0x11U);
  pulse_tft_cmd(0x3AU);
  pulse_tft_data8(0x55U);
  pulse_tft_cmd(0x36U);
  pulse_tft_data8(0x00U);
  pulse_tft_cmd(0x20U);
  pulse_tft_cmd(0x29U);
  pulse_tft_end();
}
static void pulse_tft_set_window(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1) {
  pulse_tft_cmd(0x2AU);
  pulse_tft_data8((uint8_t)(x0 >> 8));
  pulse_tft_data8((uint8_t)(x0 & 0xFFU));
  pulse_tft_data8((uint8_t)(x1 >> 8));
  pulse_tft_data8((uint8_t)(x1 & 0xFFU));
  pulse_tft_cmd(0x2BU);
  pulse_tft_data8((uint8_t)(y0 >> 8));
  pulse_tft_data8((uint8_t)(y0 & 0xFFU));
  pulse_tft_data8((uint8_t)(y1 >> 8));
  pulse_tft_data8((uint8_t)(y1 & 0xFFU));
  pulse_tft_cmd(0x2CU);
}
static void pulse_tft_fill_rect(uint16_t x, uint16_t y, uint16_t rw, uint16_t rh, uint16_t color) {
  pulse_tft_init();
  if (rw == 0U || rh == 0U || x >= PULSE_TFT_W || y >= PULSE_TFT_H) return;
  if ((uint32_t)x + (uint32_t)rw > PULSE_TFT_W) rw = (uint16_t)(PULSE_TFT_W - x);
  if ((uint32_t)y + (uint32_t)rh > PULSE_TFT_H) rh = (uint16_t)(PULSE_TFT_H - y);
  pulse_tft_set_window(x, y, (uint16_t)(x + rw - 1U), (uint16_t)(y + rh - 1U));
  uint32_t total = (uint32_t)rw * (uint32_t)rh;
  for (uint32_t i = 0; i < total; i++) {
    pulse_tft_pixel(color);
  }
  pulse_tft_end();
}
static void pulse_tft_clear(uint16_t color) {
  pulse_tft_fill_rect(0U, 0U, PULSE_TFT_W, PULSE_TFT_H, color);
}
static void pulse_tft_draw_char(uint16_t x, uint16_t y, char ch, uint16_t fg, uint16_t bg, uint8_t scale) {
  if (scale == 0U) scale = 1U;
  uint16_t cw = (uint16_t)(6U * scale);
  uint16_t ch_h = (uint16_t)(8U * scale);
  if ((uint32_t)x + (uint32_t)cw > PULSE_TFT_W || (uint32_t)y + (uint32_t)ch_h > PULSE_TFT_H) return;
  uint8_t c = (uint8_t)ch;
  if (c >= 'a' && c <= 'z') c = (uint8_t)(c - 32U);
  if (c < 0x20U || c > 0x5FU) c = 0x20U;
  pulse_tft_init();
  pulse_tft_set_window(x, y, (uint16_t)(x + cw - 1U), (uint16_t)(y + ch_h - 1U));
  for (uint8_t row = 0U; row < 8U; row++) {
    for (uint8_t sy = 0U; sy < scale; sy++) {
      for (uint8_t col = 0U; col < 6U; col++) {
        uint8_t on = (uint8_t)(col < 5U && row < 7U && ((PULSE_FONT5X7[c - 0x20U][col] >> row) & 1U));
        uint16_t px = on ? fg : bg;
        for (uint8_t sx = 0U; sx < scale; sx++) {
          pulse_tft_pixel(px);
        }
      }
    }
  }
  pulse_tft_end();
}
static void pulse_tft_puts(uint16_t x, uint16_t y, const char *s, uint16_t fg, uint16_t bg, uint8_t scale) {
  if (scale == 0U) scale = 1U;
  uint16_t cx = x;
  while (*s) {
    pulse_tft_draw_char(cx, y, *s++, fg, bg, scale);
    cx = (uint16_t)(cx + 6U * scale);
  }
}
static void pulse_tft_print_u32(uint16_t x, uint16_t y, const char *label, uint32_t v, uint16_t fg, uint16_t bg, uint8_t scale) {
  char buf[11];
  uint8_t n = 0U;
  if (scale == 0U) scale = 1U;
  uint16_t cx = x;
  while (*label) {
    pulse_tft_draw_char(cx, y, *label++, fg, bg, scale);
    cx = (uint16_t)(cx + 6U * scale);
  }
  if (v == 0UL) {
    pulse_tft_draw_char(cx, y, '0', fg, bg, scale);
    return;
  }
  while (v > 0UL) { buf[n++] = (char)('0' + (v % 10UL)); v /= 10UL; }
  while (n > 0U) {
    pulse_tft_draw_char(cx, y, buf[--n], fg, bg, scale);
    cx = (uint16_t)(cx + 6U * scale);
  }
}`,
  );
}

function emitBuzzerHelper(cb: CodeBuilder, pin: { portIdx: number; bit: number }, passive: boolean): void {
  cb.addHelper(
    "buzzer",
    `static void pulse_buzzer_beep(uint16_t freq, uint16_t ms) {
  volatile uint32_t i;
  volatile uint32_t j;
  ${
    passive
      ? `uint32_t cycles = (uint32_t)((freq > 0 ? freq : 1000) / 10);
  for (i = 0; i < ms; i++) {
    for (j = 0; j < (cycles > 0 ? cycles : 1); j++) {
      PULSE_GPIO_ODR(${pin.portIdx}) ^= (1UL << ${pin.bit}U);
    }
  }
  PULSE_GPIO_BSRR(${pin.portIdx}) = (1UL << (${pin.bit}U + 16U));`
      : `(void)freq;
  PULSE_GPIO_BSRR(${pin.portIdx}) = (1UL << ${pin.bit}U);
  pulse_delay_ms(ms);
  PULSE_GPIO_BSRR(${pin.portIdx}) = (1UL << (${pin.bit}U + 16U));`
  }
}`,
  );
}

function renderExpr(expr: ExprNode, regs: FamilyRegs, ctx: BoardBlockContext, cb: CodeBuilder): string {
  const warnings = cb.warnings;
  switch (expr.kind) {
    case "number":
      return formatNumberLiteral(expr.value, expr.hex);
    case "var":
      return varCIdent(expr.name);
    case "pin_read": {
      const p = parseStm32Pin(expr.pin);
      if (!p) {
        warnings.push(`无效的 STM32 引脚: ${expr.pin}`);
        return "0";
      }
      return `((PULSE_GPIO_IDR(${p.portIdx}) >> ${p.bit}U) & 1UL)`;
    }
    case "port_read": {
      const p = parseStm32Port(expr.port);
      if (!p) {
        warnings.push(`无效的 STM32 端口: ${expr.port}`);
        return "0";
      }
      return `(PULSE_GPIO_IDR(${p.portIdx}) & 0xFFUL)`;
    }
    case "button_pressed": {
      const dev = resolveDeviceOrFallback(
        ctx.pushButtons,
        expr.deviceId,
        { id: expr.deviceId, buttons: ["PA0"], labels: ["K1"], activeLow: true },
        "按键组",
        warnings,
      );
      const p = parseStm32Pin(dev.buttons[expr.index] ?? dev.buttons[0] ?? "PA0");
      if (!p) return "0";
      const bitExpr = `((PULSE_GPIO_IDR(${p.portIdx}) >> ${p.bit}U) & 1UL)`;
      return dev.activeLow ? `(!${bitExpr})` : bitExpr;
    }
    case "dip_read": {
      const dev = resolveDeviceOrFallback(
        ctx.dipSwitches,
        expr.deviceId,
        { id: expr.deviceId, switches: ["PA0"] },
        "拨码开关",
        warnings,
      );
      const p = parseStm32Pin(dev.switches[expr.index] ?? dev.switches[0] ?? "PA0");
      return p ? `((PULSE_GPIO_IDR(${p.portIdx}) >> ${p.bit}U) & 1UL)` : "0";
    }
    case "keypad_scan": {
      const dev = resolveDeviceOrFallback(
        ctx.matrixKeypads,
        expr.deviceId,
        { id: expr.deviceId, port: "PB", labels: [] },
        "矩阵键盘",
        warnings,
      );
      const p = parseStm32Port(dev.port) ?? { portLetter: "B", portIdx: 1 };
      cb.addHelper(
        "keypad_scan",
        `static uint8_t pulse_keypad_scan(void) {
  for (uint8_t r = 0; r < 4U; r++) {
    uint32_t out_val = (~(1UL << r)) & 0xFFUL;
    PULSE_GPIO_ODR(${p.portIdx}) = (PULSE_GPIO_ODR(${p.portIdx}) & ~0xFFUL) | out_val;
    uint32_t cols = ((~PULSE_GPIO_IDR(${p.portIdx})) >> 4U) & 0x0FUL;
    if (cols != 0U) {
      for (uint8_t c = 0; c < 4U; c++) {
        if ((cols >> c) & 1U) {
          PULSE_GPIO_ODR(${p.portIdx}) = (PULSE_GPIO_ODR(${p.portIdx}) & ~0xFFUL) | 0xFFUL;
          return (uint8_t)(r * 4U + c + 1U);
        }
      }
    }
  }
  PULSE_GPIO_ODR(${p.portIdx}) = (PULSE_GPIO_ODR(${p.portIdx}) & ~0xFFUL) | 0xFFUL;
  return 0U;
}`,
      );
      return "pulse_keypad_scan()";
    }
    case "ds18b20_read_c": {
      const dev = resolveDeviceOrFallback(
        ctx.ds18b20s,
        expr.deviceId,
        { id: expr.deviceId, dq: "PA8" },
        "DS18B20",
        warnings,
      );
      emitArmDs18b20Helper(cb, dev.dq, ctx);
      return "pulse_ds18b20_read_c()";
    }
    case "at24c02_read": {
      const dev = resolveDeviceOrFallback(
        ctx.at24c02s,
        expr.deviceId,
        { id: expr.deviceId, scl: "PB6", sda: "PB7", addr: 0 },
        "AT24C02",
        warnings,
      );
      emitArmAt24c02Helper(cb, dev.scl, dev.sda, dev.addr, ctx);
      return `pulse_at24c02_read((uint8_t)(${renderExpr(expr.addr, regs, ctx, cb)}))`;
    }
    case "ds1302_read": {
      const dev = resolveDeviceOrFallback(
        ctx.ds1302s,
        expr.deviceId,
        { id: expr.deviceId, rst: "PB0", sclk: "PB1", io: "PB2" },
        "DS1302",
        warnings,
      );
      emitArmDs1302Helper(cb, dev.rst, dev.sclk, dev.io);
      const spec = DS1302_FIELD_REGS[expr.field];
      return `pulse_ds1302_read_field(0x${spec.readCmd.toString(16).toUpperCase()}U, 0x${spec.mask.toString(16).toUpperCase()}U, ${spec.bcd ? "1U" : "0U"})`;
    }
    case "adc_read": {
      const dev = resolveDeviceOrFallback(
        ctx.adcPots,
        expr.deviceId,
        { id: expr.deviceId, pin: "PA0", label: expr.deviceId },
        "ADC 电位器",
        warnings,
      );
      emitArmAdcHelper(cb, regs);
      const ch = stm32PinToAdcChannel(dev.pin);
      return `pulse_adc_read(${ch}U)`;
    }
    case "env_sensor_read": {
      const dev = resolveDeviceOrFallback(
        ctx.envSensors,
        expr.deviceId,
        {
          id: expr.deviceId,
          pin: "PA0",
          kind: "light",
          label: expr.deviceId,
          threshold: 50,
          activeLow: true,
        },
        "环境传感器",
        warnings,
      );
      emitArmAdcHelper(cb, regs);
      const ch = stm32PinToAdcChannel(dev.pin);
      return `((pulse_adc_read(${ch}U) * 100U) / 4095U)`;
    }
    case "tft_touch": {
      emitArmTftTouchHelper(cb, regs);
      if (expr.field === "pressed") return "pulse_touch_is_pressed()";
      if (expr.field === "x") return "pulse_touch_get_x()";
      return "pulse_touch_get_y()";
    }
    case "encoder_step": {
      const dev = resolveDeviceOrFallback(
        ctx.rotaryEncoders,
        expr.deviceId,
        { id: expr.deviceId, a: "PA0", b: "PA1", sw: "PA2" },
        "旋转编码器",
        warnings,
      );
      emitArmEncoderHelper(cb, dev.a, dev.b);
      return "pulse_encoder_step()";
    }
    case "encoder_button": {
      const dev = resolveDeviceOrFallback(
        ctx.rotaryEncoders,
        expr.deviceId,
        { id: expr.deviceId, a: "PA0", b: "PA1", sw: "PA2" },
        "旋转编码器",
        warnings,
      );
      const sw = parseStm32Pin(dev.sw) ?? { portLetter: "A", portIdx: 0, bit: 2 };
      return `(!((PULSE_GPIO_IDR(${sw.portIdx}) >> ${sw.bit}U) & 1UL))`;
    }
    case "uart_available":
      return `((REG32(${hex32(regs.usart1Base + regs.usartSrOff)}) & ${hex32(regs.usartRxneMask)}) != 0UL)`;
    case "uart_read":
      return `(REG32(${hex32(regs.usart1Base + regs.usartRdrOff)}) & 0xFFUL)`;
    case "random_range": {
      cb.addHelper(
        "rng",
        `static uint32_t pulse_rng_seed = 0xA7351234UL;
static uint32_t pulse_random_range(uint32_t min_v, uint32_t max_v) {
  if (min_v >= max_v) return min_v;
  if (pulse_rng_seed == 0UL) pulse_rng_seed = 0xA7351234UL;
  pulse_rng_seed = (pulse_rng_seed >> 1) ^ ((pulse_rng_seed & 1UL) ? 0xD0000001UL : 0UL);
  uint32_t span = (max_v - min_v) + 1UL;
  return span ? (min_v + (pulse_rng_seed % span)) : pulse_rng_seed;
}`,
      );
      return `pulse_random_range((uint32_t)(${renderExpr(expr.min, regs, ctx, cb)}), (uint32_t)(${renderExpr(expr.max, regs, ctx, cb)}))`;
    }
    case "map_range": {
      cb.addHelper(
        "map_range",
        `static int32_t pulse_map_range(int32_t v, int32_t in_min, int32_t in_max, int32_t out_min, int32_t out_max) {
  if (in_max == in_min) return out_min;
  if (in_min < in_max) {
    if (v < in_min) v = in_min;
    if (v > in_max) v = in_max;
  } else {
    if (v > in_min) v = in_min;
    if (v < in_max) v = in_max;
  }
  return out_min + ((v - in_min) * (out_max - out_min)) / (in_max - in_min);
}`,
      );
      return `pulse_map_range((int32_t)(${renderExpr(expr.value, regs, ctx, cb)}), ${Math.trunc(expr.inMin)}, ${Math.trunc(expr.inMax)}, ${Math.trunc(expr.outMin)}, ${Math.trunc(expr.outMax)})`;
    }
    case "unary":
      return `(${expr.op}${renderExpr(expr.operand, regs, ctx, cb)})`;
    case "binary": {
      const left = renderExpr(expr.left, regs, ctx, cb);
      const right = renderExpr(expr.right, regs, ctx, cb);
      if (expr.op === "/") {
        cb.addHelper(
          "safe_div",
          `static uint32_t pulse_div(uint32_t a, uint32_t b) {\n  return b ? (a / b) : 0U;\n}`,
        );
        return `pulse_div((uint32_t)(${left}), (uint32_t)(${right}))`;
      }
      if (expr.op === "%") {
        cb.addHelper(
          "safe_mod",
          `static uint32_t pulse_mod(uint32_t a, uint32_t b) {\n  return b ? (a % b) : 0U;\n}`,
        );
        return `pulse_mod((uint32_t)(${left}), (uint32_t)(${right}))`;
      }
      return `(${left} ${expr.op} ${right})`;
    }
  }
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
  regs: FamilyRegs,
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
        cb.emit(indent, `pulse_delay_ms(${Math.max(1, Math.min(60000, Math.trunc(node.ms)))}UL);`, node.id);
        break;
      case "repeat": {
        const idx = state.repeatIdx++;
        const times = Math.max(1, Math.min(255, Math.trunc(node.times)));
        const lv = `r_${idx}`;
        cb.emit(indent, `for (uint32_t ${lv} = 0; ${lv} < ${times}UL; ${lv}++) {`, node.id);
        state.loopDepth++;
        emitNodes(cb, regs, node.body, indent + 1, ctx, state);
        state.loopDepth--;
        cb.emit(indent, `}`);
        break;
      }
      case "for_range": {
        const idx = state.repeatIdx++;
        const from = clampByte(node.from);
        const to = clampByte(node.to);
        const step = Math.max(1, Math.min(255, Math.abs(Math.trunc(node.step)) || 1));
        const lv = `f_${idx}`;
        const vIdent = varCIdent(node.varName);
        const header =
          from <= to
            ? `for (int32_t ${lv} = ${from}; ${lv} <= ${to}; ${lv} += ${step}) {`
            : `for (int32_t ${lv} = ${from}; ${lv} >= ${to}; ${lv} -= ${step}) {`;
        cb.emit(indent, header, node.id);
        cb.emit(indent + 1, `${vIdent} = (uint32_t)${lv};`);
        state.loopDepth++;
        emitNodes(cb, regs, node.body, indent + 1, ctx, state);
        state.loopDepth--;
        cb.emit(indent, `}`);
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
        cb.emit(indent, `while (${renderExpr(node.cond, regs, ctx, cb)}) {`, node.id);
        state.loopDepth++;
        emitNodes(cb, regs, node.body, indent + 1, ctx, state);
        state.loopDepth--;
        cb.emit(indent, `}`);
        break;
      case "wait_until":
        cb.emit(indent, `while (!(${renderExpr(node.cond, regs, ctx, cb)})) { pulse_delay_ms(10UL); }`, node.id);
        break;
      case "if_else":
        cb.emit(indent, `if (${renderExpr(node.cond, regs, ctx, cb)}) {`, node.id);
        emitNodes(cb, regs, node.thenBody, indent + 1, ctx, state);
        if (node.elseBody.length > 0) {
          cb.emit(indent, `} else {`);
          emitNodes(cb, regs, node.elseBody, indent + 1, ctx, state);
        }
        cb.emit(indent, `}`);
        break;
      case "var_set":
        cb.emit(
          indent,
          `${varCIdent(node.name)} = (uint32_t)(${renderExpr(node.value, regs, ctx, cb)});`,
          node.id,
        );
        break;
      case "var_change": {
        const d = Math.trunc(node.delta);
        const ident = varCIdent(node.name);
        cb.emit(
          indent,
          d >= 0 ? `${ident} += ${clampByte(d)}UL;` : `${ident} -= ${clampByte(-d)}UL;`,
          node.id,
        );
        break;
      }
      case "pin_write": {
        const p = parseStm32Pin(node.pin);
        if (!p) {
          cb.warn(`无效的 STM32 引脚: ${node.pin}`);
          break;
        }
        cb.emit(
          indent,
          node.level
            ? `PULSE_GPIO_BSRR(${p.portIdx}) = (1UL << ${p.bit}U);`
            : `PULSE_GPIO_BSRR(${p.portIdx}) = (1UL << (${p.bit}U + 16U));`,
          node.id,
        );
        break;
      }
      case "pin_toggle": {
        const p = parseStm32Pin(node.pin);
        if (!p) {
          cb.warn(`无效的 STM32 引脚: ${node.pin}`);
          break;
        }
        cb.emit(indent, `PULSE_GPIO_ODR(${p.portIdx}) ^= (1UL << ${p.bit}U);`, node.id);
        break;
      }
      case "port_write": {
        const p = parseStm32Port(node.port);
        if (!p) {
          cb.warn(`无效的 STM32 端口: ${node.port}`);
          break;
        }
        cb.emit(
          indent,
          `PULSE_GPIO_ODR(${p.portIdx}) = (PULSE_GPIO_ODR(${p.portIdx}) & ~0xFFUL) | ((uint32_t)(${renderExpr(node.value, regs, ctx, cb)}) & 0xFFUL);`,
          node.id,
        );
        break;
      }
      case "led_array_write": {
        const dev = resolveDeviceOrFallback(
          ctx.ledArrays,
          node.deviceId,
          { id: node.deviceId, port: ctx.defaultPort, activeLow: false },
          "LED 阵列",
          cb.warnings,
        );
        const p = parseStm32Port(dev.port) ?? { portLetter: "A", portIdx: 0 };
        const exprStr = renderExpr(node.mask, regs, ctx, cb);
        const val = dev.activeLow ? `((uint32_t)(~(${exprStr})) & 0xFFUL)` : `((uint32_t)(${exprStr}) & 0xFFUL)`;
        cb.emit(
          indent,
          `PULSE_GPIO_ODR(${p.portIdx}) = (PULSE_GPIO_ODR(${p.portIdx}) & ~0xFFUL) | ${val};`,
          node.id,
        );
        break;
      }
      case "led_array_pattern": {
        const dev = resolveDeviceOrFallback(
          ctx.ledArrays,
          node.deviceId,
          { id: node.deviceId, port: ctx.defaultPort, activeLow: false },
          "LED 阵列",
          cb.warnings,
        );
        const p = parseStm32Port(dev.port) ?? { portLetter: "A", portIdx: 0 };
        const raw = Math.trunc(node.mask) & 0xff;
        const val = dev.activeLow ? (~raw) & 0xff : raw;
        cb.emit(
          indent,
          `PULSE_GPIO_ODR(${p.portIdx}) = (PULSE_GPIO_ODR(${p.portIdx}) & ~0xFFUL) | 0x${val.toString(16).toUpperCase().padStart(2, "0")}UL;`,
          node.id,
        );
        break;
      }
      case "led_array_bit": {
        const dev = resolveDeviceOrFallback(
          ctx.ledArrays,
          node.deviceId,
          { id: node.deviceId, port: ctx.defaultPort, activeLow: false },
          "LED 阵列",
          cb.warnings,
        );
        const p = parseStm32Port(dev.port) ?? { portLetter: "A", portIdx: 0 };
        const bit = Math.max(0, Math.min(7, Math.trunc(node.index)));
        const high = node.on !== dev.activeLow;
        cb.emit(
          indent,
          high
            ? `PULSE_GPIO_BSRR(${p.portIdx}) = (1UL << ${bit}U);`
            : `PULSE_GPIO_BSRR(${p.portIdx}) = (1UL << (${bit}U + 16U));`,
          node.id,
        );
        break;
      }
      case "seven_seg_show": {
        const dev = resolveDeviceOrFallback(
          ctx.sevenSegs,
          node.deviceId,
          { id: node.deviceId, segments: "PA", digits: "PB0..3", segActiveHigh: true, digActiveLow: true },
          "数码管",
          cb.warnings,
        );
        const seg = parseStm32Port(dev.segments)?.portIdx ?? 0;
        const dm = /^P([A-I])(\d{1,2})?/i.exec(dev.digits);
        const dig = dm ? dm[1].toUpperCase().charCodeAt(0) - 65 : 1;
        const digStart = dm && dm[2] !== undefined ? Number(dm[2]) : 0;
        emitSeg4Helper(cb, seg, dig, digStart, dev.segActiveHigh, dev.digActiveLow);
        cb.emit(
          indent,
          `pulse_seg4_show((uint16_t)(${renderExpr(node.value, regs, ctx, cb)}));`,
          node.id,
        );
        break;
      }
      case "lcd1602_clear":
      case "lcd1602_print":
      case "lcd1602_print_expr": {
        const dev = resolveDeviceOrFallback(
          ctx.lcd1602s,
          node.deviceId,
          { id: node.deviceId, data: "PA", rs: "PB0", rw: "PB1", e: "PB2" },
          "LCD1602",
          cb.warnings,
        );
        const dp = parseStm32Port(dev.data)?.portIdx ?? 0;
        const rs = parseStm32Pin(dev.rs) ?? { portLetter: "B", portIdx: 1, bit: 0 };
        const rw = parseStm32Pin(dev.rw) ?? { portLetter: "B", portIdx: 1, bit: 1 };
        const en = parseStm32Pin(dev.e) ?? { portLetter: "B", portIdx: 1, bit: 2 };
        if (node.type === "lcd1602_print_expr") {
          emitLcdPrintU32Helper(cb, dp, rs, rw, en);
        } else {
          emitLcdHelper(cb, dp, rs, rw, en);
        }
        if (!state.lcdInited) {
          cb.emit(indent, `pulse_lcd_init();`, node.id);
          state.lcdInited = true;
        }
        if (node.type === "lcd1602_clear") {
          cb.emit(indent, `pulse_lcd_write(0, 0x01);`, node.id);
        } else if (node.type === "lcd1602_print") {
          cb.emit(
            indent,
            `pulse_lcd_print(${node.row ? 1 : 0}, ${Math.max(0, Math.min(15, Math.trunc(node.col)))}, "${escapeCString(node.text)}");`,
            node.id,
          );
        } else {
          cb.emit(
            indent,
            `pulse_lcd_print(${node.row ? 1 : 0}, ${Math.max(0, Math.min(15, Math.trunc(node.col)))}, "${escapeCString(node.label)}");`,
            node.id,
          );
          cb.emit(
            indent,
            `pulse_lcd_print_u32((uint32_t)(${renderExpr(node.value, regs, ctx, cb)}));`,
          );
        }
        break;
      }
      case "rgb_led_set": {
        const dev = resolveDeviceOrFallback(
          ctx.rgbLeds,
          node.deviceId,
          { id: node.deviceId, r: "PA0", g: "PA1", b: "PA2", commonAnode: false },
          "RGB LED",
          cb.warnings,
        );
        const rp = parseStm32Pin(dev.r) ?? { portLetter: "A", portIdx: 0, bit: 0 };
        const gp = parseStm32Pin(dev.g) ?? { portLetter: "A", portIdx: 0, bit: 1 };
        const bp = parseStm32Pin(dev.b) ?? { portLetter: "A", portIdx: 0, bit: 2 };
        const setPin = (p: { portIdx: number; bit: number }, on: boolean) => {
          const high = on !== dev.commonAnode;
          return `PULSE_GPIO_BSRR(${p.portIdx}) = (1UL << ${high ? `${p.bit}U` : `(${p.bit}U + 16U)`});`;
        };
        cb.emit(indent, `${setPin(rp, node.r)} ${setPin(gp, node.g)} ${setPin(bp, node.b)}`, node.id);
        break;
      }
      case "traffic_light_set": {
        const dev = resolveDeviceOrFallback(
          ctx.trafficLights,
          node.deviceId,
          { id: node.deviceId, red: "PA0", yellow: "PA1", green: "PA2", activeLow: false },
          "红绿灯",
          cb.warnings,
        );
        const rp = parseStm32Pin(dev.red) ?? { portLetter: "A", portIdx: 0, bit: 0 };
        const yp = parseStm32Pin(dev.yellow) ?? { portLetter: "A", portIdx: 0, bit: 1 };
        const gp = parseStm32Pin(dev.green) ?? { portLetter: "A", portIdx: 0, bit: 2 };
        const setPin = (p: { portIdx: number; bit: number }, on: boolean) => {
          const high = on !== dev.activeLow;
          return `PULSE_GPIO_BSRR(${p.portIdx}) = (1UL << ${high ? `${p.bit}U` : `(${p.bit}U + 16U)`});`;
        };
        cb.emit(indent, `${setPin(rp, node.red)} ${setPin(yp, node.yellow)} ${setPin(gp, node.green)}`, node.id);
        break;
      }
      case "servo_set_angle": {
        const dev = resolveDeviceOrFallback(
          ctx.servos,
          node.deviceId,
          { id: node.deviceId, pwm: "PA6", initialAngle: 90 },
          "SG90 舵机",
          cb.warnings,
        );
        const p = parseStm32Pin(dev.pwm) ?? { portLetter: "A", portIdx: 0, bit: 6 };
        const angleExpr = renderExpr(node.angle, regs, ctx, cb);
        cb.addHelper(
          "servo_sg90",
          `static void pulse_servo_write(int32_t angle) {
    if (angle < 0) angle = 0;
    if (angle > 180) angle = 180;
    uint32_t high_us = (uint32_t)(500 + (angle * 2000) / 180);
    for (int k = 0; k < 2; k++) {
        PULSE_GPIO_BSRR(${p.portIdx}) = (1UL << ${p.bit}U);
        pulse_delay_us(high_us);
        PULSE_GPIO_BSRR(${p.portIdx}) = (1UL << (${p.bit}U + 16U));
        pulse_delay_ms(18U);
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
          { id: node.deviceId, pin: "PA3", passive: true },
          "蜂鸣器",
          cb.warnings,
        );
        const bp = parseStm32Pin(dev.pin) ?? { portLetter: "A", portIdx: 0, bit: 3 };
        emitBuzzerHelper(cb, bp, dev.passive);
        cb.emit(
          indent,
          `pulse_buzzer_beep(${Math.max(100, Math.min(8000, Math.trunc(node.freqHz)))}U, ${Math.max(10, Math.min(5000, Math.trunc(node.durationMs)))}U);`,
          node.id,
        );
        break;
      }
      case "buzzer_note": {
        const freq = BUZZER_NOTE_FREQ[node.note] ?? 0;
        const dur = Math.max(20, Math.min(5000, Math.trunc(node.beatMs)));
        if (freq <= 0) {
          cb.emit(indent, `pulse_delay_ms(${dur}U); /* REST */`, node.id);
        } else {
          const dev = resolveDeviceOrFallback(
            ctx.buzzers,
            node.deviceId,
            { id: node.deviceId, pin: "PA3", passive: true },
            "蜂鸣器",
            cb.warnings,
          );
          const bp = parseStm32Pin(dev.pin) ?? { portLetter: "A", portIdx: 0, bit: 3 };
          emitBuzzerHelper(cb, bp, dev.passive);
          cb.emit(indent, `pulse_buzzer_beep(${freq}U, ${dur}U); /* ${node.note} */`, node.id);
        }
        break;
      }
      case "shift595_write": {
        const dev = resolveDeviceOrFallback(
          ctx.shift595s,
          node.deviceId,
          { id: node.deviceId, ser: "PA4", sck: "PA5", rck: "PA6", activeLow: false },
          "74HC595",
          cb.warnings,
        );
        const ser = parseStm32Pin(dev.ser) ?? { portLetter: "A", portIdx: 0, bit: 4 };
        const sck = parseStm32Pin(dev.sck) ?? { portLetter: "A", portIdx: 0, bit: 5 };
        const rck = parseStm32Pin(dev.rck) ?? { portLetter: "A", portIdx: 0, bit: 6 };
        cb.addHelper(
          "hc595",
          `static void pulse_hc595_write(uint8_t val) {
  uint8_t data = ${dev.activeLow ? "(uint8_t)(~val)" : "val"};
  for (uint8_t i = 0; i < 8U; i++) {
    PULSE_GPIO_BSRR(${ser.portIdx}) = (data & 0x80U) ? (1UL << ${ser.bit}U) : (1UL << (${ser.bit}U + 16U));
    PULSE_GPIO_BSRR(${sck.portIdx}) = (1UL << ${sck.bit}U);
    PULSE_GPIO_BSRR(${sck.portIdx}) = (1UL << (${sck.bit}U + 16U));
    data <<= 1;
  }
  PULSE_GPIO_BSRR(${rck.portIdx}) = (1UL << ${rck.bit}U);
  PULSE_GPIO_BSRR(${rck.portIdx}) = (1UL << (${rck.bit}U + 16U));
}`,
        );
        cb.emit(
          indent,
          `pulse_hc595_write((uint8_t)(${renderExpr(node.value, regs, ctx, cb)}));`,
          node.id,
        );
        break;
      }
      case "stepper_step": {
        const dev = resolveDeviceOrFallback(
          ctx.steppers,
          node.deviceId,
          { id: node.deviceId, a: "PB0", b: "PB1", c: "PB2", d: "PB3", activeHigh: true },
          "步进电机",
          cb.warnings,
        );
        const pa = parseStm32Pin(dev.a) ?? { portLetter: "B", portIdx: 1, bit: 0 };
        const pb = parseStm32Pin(dev.b) ?? { portLetter: "B", portIdx: 1, bit: 1 };
        const pc = parseStm32Pin(dev.c) ?? { portLetter: "B", portIdx: 1, bit: 2 };
        const pd = parseStm32Pin(dev.d) ?? { portLetter: "B", portIdx: 1, bit: 3 };
        const drive = (p: { portIdx: number; bit: number }, mask: number) =>
          `PULSE_GPIO_BSRR(${p.portIdx}) = ((ph & ${mask}U) ${dev.activeHigh ? "!= 0U" : "== 0U"}) ? (1UL << ${p.bit}U) : (1UL << (${p.bit}U + 16U));`;
        cb.addHelper(
          "stepper",
          `static const uint8_t PULSE_STEP_SEQ[4] = { 0x01, 0x02, 0x04, 0x08 };
static void pulse_stepper_step(uint8_t steps, uint8_t ccw, uint16_t delay_ms) {
  for (uint8_t i = 0; i < steps; i++) {
    uint8_t ph = PULSE_STEP_SEQ[ccw ? ((3U - (i & 3U)) & 3U) : (i & 3U)];
    ${drive(pa, 1)}
    ${drive(pb, 2)}
    ${drive(pc, 4)}
    ${drive(pd, 8)}
    pulse_delay_ms(delay_ms);
  }
}`,
        );
        cb.emit(
          indent,
          `pulse_stepper_step(${Math.max(1, Math.min(255, Math.trunc(node.steps)))}U, ${node.dir === "ccw" ? 1 : 0}U, ${Math.max(1, Math.min(200, Math.trunc(node.delayMs)))}U);`,
          node.id,
        );
        break;
      }
      case "dc_motor_set": {
        const dev = resolveDeviceOrFallback(
          ctx.dcMotors,
          node.deviceId,
          { id: node.deviceId, pwm: "PA7", activeHigh: true },
          "直流电机",
          cb.warnings,
        );
        const pwm = parseStm32Pin(dev.pwm) ?? { portLetter: "A", portIdx: 0, bit: 7 };
        const high = node.on === dev.activeHigh;
        const pwmStmt = `PULSE_GPIO_BSRR(${pwm.portIdx}) = (1UL << ${high ? `${pwm.bit}U` : `(${pwm.bit}U + 16U)`});`;
        const dirP = dev.dir ? parseStm32Pin(dev.dir) : null;
        const dirStmt = dirP
          ? ` PULSE_GPIO_BSRR(${dirP.portIdx}) = (1UL << ${node.forward ? `${dirP.bit}U` : `(${dirP.bit}U + 16U)`});`
          : "";
        cb.emit(indent, `${pwmStmt}${dirStmt}`, node.id);
        break;
      }
      case "led_matrix_row": {
        const dev = resolveDeviceOrFallback(
          ctx.ledMatrices,
          node.deviceId,
          { id: node.deviceId, rows: "PA", cols: "PB", rowActiveHigh: true, colActiveLow: true },
          "8×8 点阵",
          cb.warnings,
        );
        const rowP = parseStm32Port(dev.rows) ?? { portLetter: "A", portIdx: 0 };
        const colP = parseStm32Port(dev.cols) ?? { portLetter: "B", portIdx: 1 };
        cb.addHelper(
          "matrix_row",
          `static void pulse_matrix_row(uint8_t r, uint8_t pat) {
  uint8_t row_mask = (uint8_t)(1U << (r & 7U));
  uint32_t rv = ${dev.rowActiveHigh ? "row_mask" : "(uint8_t)(~row_mask)"};
  uint32_t cv = ${dev.colActiveLow ? "(uint8_t)(~pat)" : "pat"};
  PULSE_GPIO_ODR(${rowP.portIdx}) = (PULSE_GPIO_ODR(${rowP.portIdx}) & ~0xFFUL) | rv;
  PULSE_GPIO_ODR(${colP.portIdx}) = (PULSE_GPIO_ODR(${colP.portIdx}) & ~0xFFUL) | cv;
}`,
        );
        cb.emit(
          indent,
          `pulse_matrix_row((uint8_t)(${renderExpr(node.row, regs, ctx, cb)}), (uint8_t)(${renderExpr(node.pattern, regs, ctx, cb)}));`,
          node.id,
        );
        break;
      }
      case "led_matrix_bitmap": {
        const dev = resolveDeviceOrFallback(
          ctx.ledMatrices,
          node.deviceId,
          { id: node.deviceId, rows: "PA", cols: "PB", rowActiveHigh: true, colActiveLow: true },
          "8×8 点阵",
          cb.warnings,
        );
        const rowP = parseStm32Port(dev.rows) ?? { portLetter: "A", portIdx: 0 };
        const colP = parseStm32Port(dev.cols) ?? { portLetter: "B", portIdx: 1 };
        cb.addHelper(
          "matrix_row",
          `static void pulse_matrix_row(uint8_t r, uint8_t pat) {
  uint8_t row_mask = (uint8_t)(1U << (r & 7U));
  uint32_t rv = ${dev.rowActiveHigh ? "row_mask" : "(uint8_t)(~row_mask)"};
  uint32_t cv = ${dev.colActiveLow ? "(uint8_t)(~pat)" : "pat"};
  PULSE_GPIO_ODR(${rowP.portIdx}) = (PULSE_GPIO_ODR(${rowP.portIdx}) & ~0xFFUL) | rv;
  PULSE_GPIO_ODR(${colP.portIdx}) = (PULSE_GPIO_ODR(${colP.portIdx}) & ~0xFFUL) | cv;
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
          `for (uint32_t _t = 0; _t < ${rounds}U; _t++) { for (uint8_t _r = 0; _r < 8U; _r++) { pulse_matrix_row(_r, ${bmpName}[_r]); pulse_delay_ms(1U); } }`,
          node.id,
        );
        break;
      }
      case "at24c02_write": {
        const dev = resolveDeviceOrFallback(
          ctx.at24c02s,
          node.deviceId,
          { id: node.deviceId, scl: "PB6", sda: "PB7", addr: 0 },
          "AT24C02",
          cb.warnings,
        );
        emitArmAt24c02Helper(cb, dev.scl, dev.sda, dev.addr, ctx);
        cb.emit(
          indent,
          `pulse_at24c02_write((uint8_t)(${renderExpr(node.addr, regs, ctx, cb)}), (uint8_t)(${renderExpr(node.value, regs, ctx, cb)}));`,
          node.id,
        );
        break;
      }
      case "ds1302_set_time": {
        const dev = resolveDeviceOrFallback(
          ctx.ds1302s,
          node.deviceId,
          { id: node.deviceId, rst: "PB0", sclk: "PB1", io: "PB2" },
          "DS1302",
          cb.warnings,
        );
        emitArmDs1302Helper(cb, dev.rst, dev.sclk, dev.io);
        cb.emit(
          indent,
          `pulse_ds1302_set_time((uint8_t)(${renderExpr(node.hour, regs, ctx, cb)}), (uint8_t)(${renderExpr(node.minute, regs, ctx, cb)}), (uint8_t)(${renderExpr(node.second, regs, ctx, cb)}));`,
          node.id,
        );
        break;
      }
      case "oled_clear": {
        const dev = resolveDeviceOrFallback(
          ctx.oleds,
          node.deviceId,
          { id: node.deviceId, scl: "PB6", sda: "PB7", i2cAddr: 0x3c },
          "OLED SSD1306",
          cb.warnings,
        );
        emitArmOledHelper(cb, regs, dev.i2cAddr);
        cb.emit(indent, "pulse_oled_clear();", node.id);
        break;
      }
      case "oled_print": {
        const dev = resolveDeviceOrFallback(
          ctx.oleds,
          node.deviceId,
          { id: node.deviceId, scl: "PB6", sda: "PB7", i2cAddr: 0x3c },
          "OLED SSD1306",
          cb.warnings,
        );
        emitArmOledHelper(cb, regs, dev.i2cAddr);
        const page = Math.max(0, Math.min(7, Math.trunc(node.page)));
        const col = Math.max(0, Math.min(127, Math.trunc(node.col)));
        cb.emit(indent, `pulse_oled_puts(${page}U, ${col}U, "${escapeCString(node.text)}");`, node.id);
        break;
      }
      case "oled_print_expr": {
        const dev = resolveDeviceOrFallback(
          ctx.oleds,
          node.deviceId,
          { id: node.deviceId, scl: "PB6", sda: "PB7", i2cAddr: 0x3c },
          "OLED SSD1306",
          cb.warnings,
        );
        emitArmOledHelper(cb, regs, dev.i2cAddr);
        const page = Math.max(0, Math.min(7, Math.trunc(node.page)));
        const col = Math.max(0, Math.min(127, Math.trunc(node.col)));
        cb.emit(
          indent,
          `pulse_oled_print_u32(${page}U, ${col}U, "${escapeCString(node.label)}", (uint32_t)(${renderExpr(node.value, regs, ctx, cb)}));`,
          node.id,
        );
        break;
      }
      case "ws2812_set_all": {
        const dev = resolveDeviceOrFallback(
          ctx.ws2812Strips,
          node.deviceId,
          { id: node.deviceId, din: "PA7", count: 8, channel: 0 },
          "WS2812 灯带",
          cb.warnings,
        );
        emitArmWs2812Helper(cb, regs);
        cb.emit(
          indent,
          `pulse_ws2812_set_all(${dev.count}U, (uint8_t)(${renderExpr(node.r, regs, ctx, cb)}), (uint8_t)(${renderExpr(node.g, regs, ctx, cb)}), (uint8_t)(${renderExpr(node.b, regs, ctx, cb)}));`,
          node.id,
        );
        break;
      }
      case "ws2812_set_pixel": {
        const dev = resolveDeviceOrFallback(
          ctx.ws2812Strips,
          node.deviceId,
          { id: node.deviceId, din: "PA7", count: 8, channel: 0 },
          "WS2812 灯带",
          cb.warnings,
        );
        emitArmWs2812Helper(cb, regs);
        cb.emit(
          indent,
          `pulse_ws2812_set_pixel(${dev.count}U, (uint8_t)(${renderExpr(node.index, regs, ctx, cb)}), (uint8_t)(${renderExpr(node.r, regs, ctx, cb)}), (uint8_t)(${renderExpr(node.g, regs, ctx, cb)}), (uint8_t)(${renderExpr(node.b, regs, ctx, cb)}));`,
          node.id,
        );
        break;
      }
      case "ws2812_show": {
        const dev = resolveDeviceOrFallback(
          ctx.ws2812Strips,
          node.deviceId,
          { id: node.deviceId, din: "PA7", count: 8, channel: 0 },
          "WS2812 灯带",
          cb.warnings,
        );
        emitArmWs2812Helper(cb, regs);
        cb.emit(indent, `pulse_ws2812_show(${dev.count}U);`, node.id);
        break;
      }
      case "tft_clear": {
        const dev = resolveDeviceOrFallback(
          ctx.tfts,
          node.deviceId,
          {
            id: node.deviceId,
            controller: "st7789",
            width: 240,
            height: 240,
            round: false,
            spiChannel: 1,
            sck: "PA5",
            mosi: "PA7",
            dc: "PA3",
            cs: "PA4",
          },
          "TFT 彩屏",
          cb.warnings,
        );
        emitArmTftHelper(cb, regs, dev);
        const col = Math.trunc(node.color) & 0xffff;
        cb.emit(indent, `pulse_tft_clear(0x${col.toString(16).toUpperCase().padStart(4, "0")}U);`, node.id);
        break;
      }
      case "tft_fill_rect": {
        const dev = resolveDeviceOrFallback(
          ctx.tfts,
          node.deviceId,
          {
            id: node.deviceId,
            controller: "st7789",
            width: 240,
            height: 240,
            round: false,
            spiChannel: 1,
            sck: "PA5",
            mosi: "PA7",
            dc: "PA3",
            cs: "PA4",
          },
          "TFT 彩屏",
          cb.warnings,
        );
        emitArmTftHelper(cb, regs, dev);
        const col = Math.trunc(node.color) & 0xffff;
        cb.emit(
          indent,
          `pulse_tft_fill_rect((uint16_t)(${renderExpr(node.x, regs, ctx, cb)}), (uint16_t)(${renderExpr(node.y, regs, ctx, cb)}), (uint16_t)(${renderExpr(node.w, regs, ctx, cb)}), (uint16_t)(${renderExpr(node.h, regs, ctx, cb)}), 0x${col.toString(16).toUpperCase().padStart(4, "0")}U);`,
          node.id,
        );
        break;
      }
      case "tft_print": {
        const dev = resolveDeviceOrFallback(
          ctx.tfts,
          node.deviceId,
          {
            id: node.deviceId,
            controller: "st7789",
            width: 240,
            height: 240,
            round: false,
            spiChannel: 1,
            sck: "PA5",
            mosi: "PA7",
            dc: "PA3",
            cs: "PA4",
          },
          "TFT 彩屏",
          cb.warnings,
        );
        emitArmTftHelper(cb, regs, dev);
        const x = Math.max(0, Math.trunc(node.x));
        const y = Math.max(0, Math.trunc(node.y));
        const fg = Math.trunc(node.color) & 0xffff;
        const bg = Math.trunc(node.bg) & 0xffff;
        const sc = node.scale === 2 ? 2 : 1;
        cb.emit(
          indent,
          `pulse_tft_puts(${x}U, ${y}U, "${escapeCString(node.text)}", 0x${fg.toString(16).toUpperCase().padStart(4, "0")}U, 0x${bg.toString(16).toUpperCase().padStart(4, "0")}U, ${sc}U);`,
          node.id,
        );
        break;
      }
      case "tft_print_expr": {
        const dev = resolveDeviceOrFallback(
          ctx.tfts,
          node.deviceId,
          {
            id: node.deviceId,
            controller: "st7789",
            width: 240,
            height: 240,
            round: false,
            spiChannel: 1,
            sck: "PA5",
            mosi: "PA7",
            dc: "PA3",
            cs: "PA4",
          },
          "TFT 彩屏",
          cb.warnings,
        );
        emitArmTftHelper(cb, regs, dev);
        const x = Math.max(0, Math.trunc(node.x));
        const y = Math.max(0, Math.trunc(node.y));
        const fg = Math.trunc(node.color) & 0xffff;
        const bg = Math.trunc(node.bg) & 0xffff;
        const sc = node.scale === 2 ? 2 : 1;
        cb.emit(
          indent,
          `pulse_tft_print_u32(${x}U, ${y}U, "${escapeCString(node.label)}", (uint32_t)(${renderExpr(node.value, regs, ctx, cb)}), 0x${fg.toString(16).toUpperCase().padStart(4, "0")}U, 0x${bg.toString(16).toUpperCase().padStart(4, "0")}U, ${sc}U);`,
          node.id,
        );
        break;
      }
      case "uart_init":
        emitUartHelpers(cb, regs, node.baud, ctx);
        cb.emit(indent, `pulse_uart_init_${node.baud}();`, node.id);
        state.uartInited = true;
        break;
      case "uart_print":
        if (!state.uartInited) {
          emitUartHelpers(cb, regs, 9600, ctx);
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
          emitUartHelpers(cb, regs, 9600, ctx);
          cb.emit(indent, `pulse_uart_init_9600();`);
          state.uartInited = true;
        }
        emitUartPrintU32(cb, regs, ctx);
        if (node.label) {
          cb.emit(indent, `pulse_uart_puts("${escapeCString(node.label)}");`, node.id);
        }
        cb.emit(
          indent,
          `pulse_uart_print_u32((uint32_t)(${renderExpr(node.value, regs, ctx, cb)}));`,
          node.id,
        );
        if (node.newline) {
          cb.emit(indent, `pulse_uart_puts("\\r\\n");`);
        }
        break;
    }
  }
}

/** 将图形化积木程序生成为适用于 STM32F0/F1/F4 裸机 ARM GCC 的 C 源码 */
export function generateArmCmC(
  program: BlockProgram,
  ctx: BoardBlockContext,
): GeneratedCResult {
  const regs = FAMILY_REGS[ctx.stm32Family];
  const cb = new CodeBuilder();
  cb.addHeader("<stdint.h>");

  for (const name of collectVarNames(program)) {
    cb.addGlobal(`static uint32_t g_${name} = 0;`);
  }

  emitBaseHelpers(cb, regs, ctx);

  const usedPorts = new Set<number>();
  const outPins = new Set<string>();
  const inPins = new Set<string>();
  const outPorts = new Set<number>();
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

  scanBlockPins(program.setup, ctx, usedPorts, outPins, inPins, outPorts);
  scanBlockPins(program.loop, ctx, usedPorts, outPins, inPins, outPorts);
  for (const f of uniqueFuncs) {
    scanBlockPins(f.body, ctx, usedPorts, outPins, inPins, outPorts);
  }

  const state = { lcdInited: false, uartInited: false, repeatIdx: 0, loopDepth: 0, funcSet };

  if (uniqueFuncs.length > 0) {
    for (const f of uniqueFuncs) {
      cb.emit(0, `static void ${f.ident}(void);`);
    }
    cb.emit(0, ``);
    for (const f of uniqueFuncs) {
      cb.emit(0, `static void ${f.ident}(void) {`);
      emitNodes(cb, regs, f.body, 1, ctx, state);
      cb.emit(0, `}`);
      cb.emit(0, ``);
    }
  }

  cb.emit(0, `int main(void) {`);
  if (usedPorts.size > 0) {
    let enrMask = 0;
    for (const pIdx of usedPorts) {
      enrMask |= 1 << (regs.rccGpioShift + pIdx);
    }
    cb.emit(1, `PULSE_RCC_GPIO_ENR |= ${hex32(enrMask)};`);
  }
  for (const pIdx of outPorts) {
    cb.emit(1, `for (uint8_t b = 0; b < 8; b++) { pulse_gpio_mode(${pIdx}, b, 1); }`);
  }
  for (const pinKey of outPins) {
    const p = parseStm32Pin(pinKey);
    if (p && !outPorts.has(p.portIdx)) {
      cb.emit(1, `pulse_gpio_mode(${p.portIdx}, ${p.bit}, 1);`);
    }
  }
  for (const pinKey of inPins) {
    const p = parseStm32Pin(pinKey);
    if (p) {
      cb.emit(1, `pulse_gpio_mode(${p.portIdx}, ${p.bit}, 0);`);
    }
  }

  emitNodes(cb, regs, program.setup, 1, ctx, state);
  if (!state.lcdInited) {
    const lcdNode =
      findFirstLcdInNodes(program.loop) ??
      uniqueFuncs.map((f) => findFirstLcdInNodes(f.body)).find((x) => x !== null) ??
      null;
    if (lcdNode) {
      const dev = resolveDeviceOrFallback(
        ctx.lcd1602s,
        lcdNode.deviceId,
        { id: lcdNode.deviceId, data: "PA", rs: "PB0", rw: "PB1", e: "PB2" },
        "LCD1602",
        cb.warnings,
      );
      const dp = parseStm32Port(dev.data)?.portIdx ?? 0;
      const rs = parseStm32Pin(dev.rs) ?? { portLetter: "B", portIdx: 1, bit: 0 };
      const rw = parseStm32Pin(dev.rw) ?? { portLetter: "B", portIdx: 1, bit: 1 };
      const en = parseStm32Pin(dev.e) ?? { portLetter: "B", portIdx: 1, bit: 2 };
      emitLcdHelper(cb, dp, rs, rw, en);
      cb.emit(1, `pulse_lcd_init();`);
      state.lcdInited = true;
    }
  }
  cb.emit(1, `while (1) {`);
  emitNodes(cb, regs, program.loop, 2, ctx, state);
  cb.emit(1, `}`);
  cb.emit(0, `}`);

  return cb.build("arm-cm", "blocks_main.c");
}
