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
  parseEsp32Pin,
  varCIdent,
} from "./common";

const GPIO_OUT_REG = "0x60004004UL";
const GPIO_OUT_W1TS_REG = "0x60004008UL";
const GPIO_OUT_W1TC_REG = "0x6000400CUL";
const GPIO_ENABLE_W1TS_REG = "0x60004024UL";
const GPIO_ENABLE_W1TC_REG = "0x60004028UL";
const GPIO_IN_REG = "0x6000403CUL";
const UART0_FIFO_REG = "0x60000000UL";
const UART0_STATUS_REG = "0x6000001CUL";

function collectOutputPinMask(
  nodes: readonly BlockNode[],
  ctx: BoardBlockContext,
): number {
  let mask = 0;
  const add = (pinStr: string) => {
    const n = parseEsp32Pin(pinStr);
    if (n !== null && n < 32) mask |= 1 << n;
  };
  for (const node of nodes) {
    if (node.disabled) continue;
    switch (node.type) {
      case "pin_write":
      case "pin_toggle":
        add(node.pin);
        break;
      case "rgb_led_set": {
        const dev = ctx.rgbLeds.find((d) => d.id === node.deviceId) ?? ctx.rgbLeds[0];
        add(dev?.r ?? "GPIO2");
        add(dev?.g ?? "GPIO4");
        add(dev?.b ?? "GPIO5");
        break;
      }
      case "traffic_light_set": {
        const dev = ctx.trafficLights.find((d) => d.id === node.deviceId) ?? ctx.trafficLights[0];
        add(dev?.red ?? "GPIO2");
        add(dev?.yellow ?? "GPIO4");
        add(dev?.green ?? "GPIO5");
        break;
      }
      case "servo_set_angle": {
        const dev = ctx.servos.find((d) => d.id === node.deviceId) ?? ctx.servos[0];
        add(dev?.pwm ?? "GPIO10");
        break;
      }
      case "buzzer_beep": {
        const dev = ctx.buzzers.find((d) => d.id === node.deviceId) ?? ctx.buzzers[0];
        add(dev?.pin ?? "GPIO6");
        break;
      }
      case "shift595_write": {
        const dev = ctx.shift595s.find((d) => d.id === node.deviceId) ?? ctx.shift595s[0];
        add(dev?.ser ?? "GPIO4");
        add(dev?.sck ?? "GPIO5");
        add(dev?.rck ?? "GPIO6");
        break;
      }
      case "stepper_step": {
        const dev = ctx.steppers.find((d) => d.id === node.deviceId) ?? ctx.steppers[0];
        add(dev?.a ?? "GPIO4");
        add(dev?.b ?? "GPIO5");
        add(dev?.c ?? "GPIO6");
        add(dev?.d ?? "GPIO7");
        break;
      }
      case "dc_motor_set": {
        const dev = ctx.dcMotors.find((d) => d.id === node.deviceId) ?? ctx.dcMotors[0];
        add(dev?.pwm ?? "GPIO7");
        if (dev?.dir) add(dev.dir);
        break;
      }
      case "at24c02_write": {
        const dev = ctx.at24c02s.find((d) => d.id === node.deviceId) ?? ctx.at24c02s[0];
        add(dev?.scl ?? "GPIO8");
        break;
      }
      case "ds1302_set_time": {
        const dev = ctx.ds1302s.find((d) => d.id === node.deviceId) ?? ctx.ds1302s[0];
        add(dev?.rst ?? "GPIO10");
        add(dev?.sclk ?? "GPIO11");
        break;
      }
      case "tft_clear":
      case "tft_fill_rect":
      case "tft_print":
      case "tft_print_expr": {
        const dev = ctx.tfts.find((d) => d.id === node.deviceId) ?? ctx.tfts[0];
        add(dev?.dc ?? "GPIO2");
        if (dev?.cs) add(dev.cs);
        if (dev?.rst) add(dev.rst);
        if (dev?.bl) add(dev.bl);
        break;
      }
      case "repeat":
      case "for_range":
        mask |= collectOutputPinMask(node.body, ctx);
        break;
      case "while_cond":
        mask |= collectOutputPinMask(node.body, ctx);
        break;
      case "if_else":
        mask |= collectOutputPinMask(node.thenBody, ctx);
        mask |= collectOutputPinMask(node.elseBody, ctx);
        break;
      default:
        break;
    }
  }
  return mask >>> 0;
}

function emitBaseHelpers(cb: CodeBuilder, ctx: BoardBlockContext): void {
  const iterPerMs = Math.max(100, Math.round(ctx.clockHz / 10000));
  cb.addHelper(
    "mmio",
    `#define REG32(addr) (*(volatile uint32_t *)(addr))
#define ESP_GPIO_OUT         REG32(${GPIO_OUT_REG})
#define ESP_GPIO_OUT_W1TS    REG32(${GPIO_OUT_W1TS_REG})
#define ESP_GPIO_OUT_W1TC    REG32(${GPIO_OUT_W1TC_REG})
#define ESP_GPIO_ENABLE_W1TS REG32(${GPIO_ENABLE_W1TS_REG})
#define ESP_GPIO_ENABLE_W1TC REG32(${GPIO_ENABLE_W1TC_REG})
#define ESP_GPIO_IN          REG32(${GPIO_IN_REG})
#define ESP_UART0_FIFO       REG32(${UART0_FIFO_REG})`,
  );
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

function emitDelayUsHelper(cb: CodeBuilder, ctx: BoardBlockContext): void {
  const iterPerUs = Math.max(1, Math.round(ctx.clockHz / 10_000_000));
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

function emitEspDs18b20Helper(cb: CodeBuilder, dqPin: string, ctx: BoardBlockContext): void {
  const dq = parseEsp32Pin(dqPin) ?? 4;
  emitDelayUsHelper(cb, ctx);
  cb.addHelper(
    "ds18b20",
    `static void pulse_ow_low(void) {
  ESP_GPIO_ENABLE_W1TS = (1UL << ${dq}U);
  ESP_GPIO_OUT_W1TC = (1UL << ${dq}U);
}
static void pulse_ow_release(void) {
  ESP_GPIO_ENABLE_W1TC = (1UL << ${dq}U);
}
static uint8_t pulse_ow_sample(void) {
  return (uint8_t)((ESP_GPIO_IN >> ${dq}U) & 1UL);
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

function emitEspAt24c02Helper(
  cb: CodeBuilder,
  sclPin: string,
  sdaPin: string,
  addr: number,
  ctx: BoardBlockContext,
): void {
  const scl = parseEsp32Pin(sclPin) ?? 8;
  const sda = parseEsp32Pin(sdaPin) ?? 9;
  const devW = (0xa0 | ((addr & 7) << 1)) & 0xff;
  const devR = (devW | 1) & 0xff;
  emitDelayUsHelper(cb, ctx);
  cb.addHelper(
    "at24c02",
    `static void pulse_i2c_scl(uint8_t high) {
  if (high) ESP_GPIO_OUT_W1TS = (1UL << ${scl}U);
  else ESP_GPIO_OUT_W1TC = (1UL << ${scl}U);
}
static void pulse_i2c_sda(uint8_t high) {
  if (high) {
    ESP_GPIO_ENABLE_W1TC = (1UL << ${sda}U);
  } else {
    ESP_GPIO_ENABLE_W1TS = (1UL << ${sda}U);
    ESP_GPIO_OUT_W1TC = (1UL << ${sda}U);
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
    if ((ESP_GPIO_IN >> ${sda}U) & 1UL) dat |= 1U;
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

function emitEspDs1302Helper(
  cb: CodeBuilder,
  rstPin: string,
  sclkPin: string,
  ioPin: string,
): void {
  const rst = parseEsp32Pin(rstPin) ?? 10;
  const sclk = parseEsp32Pin(sclkPin) ?? 11;
  const io = parseEsp32Pin(ioPin) ?? 12;
  cb.addHelper(
    "ds1302",
    `static uint8_t pulse_ds1302_to_bcd(uint8_t v) {
  return (uint8_t)(((v / 10U) << 4) | (v % 10U));
}
static uint8_t pulse_ds1302_from_bcd(uint8_t b) {
  return (uint8_t)(((b >> 4) * 10U) + (b & 0x0FU));
}
static void pulse_ds1302_rst(uint8_t high) {
  ESP_GPIO_ENABLE_W1TS = (1UL << ${rst}U);
  if (high) ESP_GPIO_OUT_W1TS = (1UL << ${rst}U);
  else ESP_GPIO_OUT_W1TC = (1UL << ${rst}U);
}
static void pulse_ds1302_sclk(uint8_t high) {
  ESP_GPIO_ENABLE_W1TS = (1UL << ${sclk}U);
  if (high) ESP_GPIO_OUT_W1TS = (1UL << ${sclk}U);
  else ESP_GPIO_OUT_W1TC = (1UL << ${sclk}U);
}
static void pulse_ds1302_io_out(uint8_t high) {
  ESP_GPIO_ENABLE_W1TS = (1UL << ${io}U);
  if (high) ESP_GPIO_OUT_W1TS = (1UL << ${io}U);
  else ESP_GPIO_OUT_W1TC = (1UL << ${io}U);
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
  ESP_GPIO_ENABLE_W1TC = (1UL << ${io}U);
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
  ESP_GPIO_ENABLE_W1TC = (1UL << ${io}U);
  for (uint8_t i = 0; i < 8U; i++) {
    pulse_ds1302_sclk(0);
    dat >>= 1;
    if ((ESP_GPIO_IN >> ${io}U) & 1UL) dat |= 0x80U;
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

function emitEspEncoderHelper(cb: CodeBuilder, aPin: string, bPin: string): void {
  const a = parseEsp32Pin(aPin) ?? 0;
  const b = parseEsp32Pin(bPin) ?? 1;
  cb.addHelper(
    "rotary_encoder",
    `static uint8_t pulse_enc_prev = 1U;
static uint8_t pulse_encoder_step(void) {
  uint8_t a = (uint8_t)((ESP_GPIO_IN >> ${a}U) & 1UL);
  uint8_t dir = 0U;
  if (pulse_enc_prev && !a) {
    dir = ((ESP_GPIO_IN >> ${b}U) & 1UL) ? 1U : 2U;
  }
  pulse_enc_prev = a;
  return dir;
}`,
  );
}

function emitEspAdcHelper(cb: CodeBuilder): void {
  cb.addHelper(
    "sar_adc",
    `static uint32_t pulse_adc_read(uint32_t ch) {
  return REG32(0x60040000UL + ((ch & 7UL) * 4UL)) & 0x0FFFUL;
}`,
  );
}

function emitEspOledHelper(cb: CodeBuilder, i2cAddr: number): void {
  const addr7 = i2cAddr & 0x7f;
  cb.addHelper("oled_font", OLED_FONT_5X7_C);
  cb.addHelper(
    "oled_ssd1306",
    `static void pulse_oled_tx(uint8_t ctrl, const uint8_t *buf, uint8_t len) {
  REG32(0x600130F8UL) = 0x${addr7.toString(16).toUpperCase()}UL;
  REG32(0x6001301CUL) = ctrl;
  for (uint8_t i = 0; i < len; i++) {
    REG32(0x6001301CUL) = buf[i];
  }
  REG32(0x60013004UL) = (1UL << 5);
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

function emitEspWs2812Helper(cb: CodeBuilder): void {
  cb.addHelper(
    "ws2812",
    `static uint8_t pulse_ws2812_buf[16U * 3U];
static void pulse_ws2812_send_pixel(uint8_t g, uint8_t r, uint8_t b) {
  uint32_t grb = ((uint32_t)g << 16) | ((uint32_t)r << 8) | (uint32_t)b;
  for (uint8_t i = 0; i < 24U; i++) {
    uint8_t bit = (uint8_t)((grb >> (23U - i)) & 1UL);
    REG32(0x60016800UL + ((uint32_t)i * 4UL)) = bit ? ((45UL << 16) | 80UL) : ((85UL << 16) | 40UL);
  }
  REG32(0x60016860UL) = 0UL;
  REG32(0x60016020UL) = 1UL;
}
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
  for (uint8_t i = 0; i < count; i++) {
    pulse_ws2812_send_pixel(
      pulse_ws2812_buf[(uint32_t)i * 3U],
      pulse_ws2812_buf[(uint32_t)i * 3U + 1U],
      pulse_ws2812_buf[(uint32_t)i * 3U + 2U]
    );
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

function emitEspTftTouchHelper(cb: CodeBuilder): void {
  cb.addHelper(
    "tft_touch",
    `static uint8_t pulse_touch_down = 0U;
static uint16_t pulse_touch_x = 0U;
static uint16_t pulse_touch_y = 0U;
static uint8_t pulse_touch_fresh = 0U;
static void pulse_touch_poll(void) {
  REG32(0x600130F8UL) = 0x15UL;
  REG32(0x6001301CUL) = 0x02UL;
  REG32(0x60013058UL) = (3UL << 11) | 5UL;
  REG32(0x6001305CUL) = 0UL;
  REG32(0x60013004UL) = (1UL << 5);
  REG32(0x60013058UL) = 0UL;
  uint8_t fn = (uint8_t)REG32(0x6001301CUL);
  uint8_t xh = (uint8_t)REG32(0x6001301CUL);
  uint8_t xl = (uint8_t)REG32(0x6001301CUL);
  uint8_t yh = (uint8_t)REG32(0x6001301CUL);
  uint8_t yl = (uint8_t)REG32(0x6001301CUL);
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

function emitEspTftHelper(cb: CodeBuilder, dev: TftLcdDescriptor): void {
  cb.addHelper("oled_font", OLED_FONT_5X7_C);
  const w = dev.width;
  const h = dev.height;
  const dc = parseEsp32Pin(dev.dc) ?? 2;
  const cs = dev.cs ? parseEsp32Pin(dev.cs) : null;
  const rst = dev.rst ? parseEsp32Pin(dev.rst) : null;
  const bl = dev.bl ? parseEsp32Pin(dev.bl) : null;
  const csLow = cs !== null ? `  ESP_GPIO_OUT_W1TC = (1UL << ${cs}U);\n` : "";
  const csHigh = cs !== null ? `  ESP_GPIO_OUT_W1TS = (1UL << ${cs}U);\n` : "";
  const rstHigh = rst !== null ? `  ESP_GPIO_OUT_W1TS = (1UL << ${rst}U);\n` : "";
  const blHigh = bl !== null ? `  ESP_GPIO_OUT_W1TS = (1UL << ${bl}U);\n` : "";

  cb.addHelper(
    "tft",
    `#define PULSE_TFT_W ${w}U
#define PULSE_TFT_H ${h}U
#define PULSE_SPI2_CMD     REG32(0x60024000UL)
#define PULSE_SPI2_USER    REG32(0x60024010UL)
#define PULSE_SPI2_MS_DLEN REG32(0x6002401CUL)
#define PULSE_SPI2_W0      REG32(0x60024098UL)
static uint8_t pulse_tft_inited = 0U;
static void pulse_tft_spi_tx(uint8_t is_data, uint32_t w0, uint32_t nbytes) {
${csLow}  if (is_data) { ESP_GPIO_OUT_W1TS = (1UL << ${dc}U); } else { ESP_GPIO_OUT_W1TC = (1UL << ${dc}U); }
  PULSE_SPI2_W0 = w0;
  PULSE_SPI2_MS_DLEN = (nbytes * 8UL) - 1UL;
  PULSE_SPI2_CMD = (1UL << 24);
}
static void pulse_tft_cmd(uint8_t cmd) {
  pulse_tft_spi_tx(0U, (uint32_t)cmd, 1UL);
}
static void pulse_tft_data1(uint8_t d) {
  pulse_tft_spi_tx(1U, (uint32_t)d, 1UL);
}
static void pulse_tft_data4(uint8_t b0, uint8_t b1, uint8_t b2, uint8_t b3) {
  uint32_t w0 = (uint32_t)b0 | ((uint32_t)b1 << 8) | ((uint32_t)b2 << 16) | ((uint32_t)b3 << 24);
  pulse_tft_spi_tx(1U, w0, 4UL);
}
static void pulse_tft_end(void) {
${csHigh || "  (void)0;\n"}}
static void pulse_tft_init(void) {
  if (pulse_tft_inited) return;
  pulse_tft_inited = 1U;
  PULSE_SPI2_USER = (1UL << 27);
${rstHigh}${blHigh}${csHigh}  pulse_tft_cmd(0x11U);
  pulse_tft_cmd(0x3AU);
  pulse_tft_data1(0x55U);
  pulse_tft_cmd(0x36U);
  pulse_tft_data1(0x00U);
  pulse_tft_cmd(0x20U);
  pulse_tft_cmd(0x29U);
  pulse_tft_end();
}
static void pulse_tft_set_window(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1) {
  pulse_tft_cmd(0x2AU);
  pulse_tft_data4((uint8_t)(x0 >> 8), (uint8_t)(x0 & 0xFFU), (uint8_t)(x1 >> 8), (uint8_t)(x1 & 0xFFU));
  pulse_tft_cmd(0x2BU);
  pulse_tft_data4((uint8_t)(y0 >> 8), (uint8_t)(y0 & 0xFFU), (uint8_t)(y1 >> 8), (uint8_t)(y1 & 0xFFU));
  pulse_tft_cmd(0x2CU);
}
static void pulse_tft_fill_rect(uint16_t x, uint16_t y, uint16_t rw, uint16_t rh, uint16_t color) {
  pulse_tft_init();
  if (rw == 0U || rh == 0U || x >= PULSE_TFT_W || y >= PULSE_TFT_H) return;
  if ((uint32_t)x + (uint32_t)rw > PULSE_TFT_W) rw = (uint16_t)(PULSE_TFT_W - x);
  if ((uint32_t)y + (uint32_t)rh > PULSE_TFT_H) rh = (uint16_t)(PULSE_TFT_H - y);
  pulse_tft_set_window(x, y, (uint16_t)(x + rw - 1U), (uint16_t)(y + rh - 1U));
  uint8_t hi = (uint8_t)(color >> 8);
  uint8_t lo = (uint8_t)(color & 0xFFU);
  uint32_t pair = (uint32_t)hi | ((uint32_t)lo << 8) | ((uint32_t)hi << 16) | ((uint32_t)lo << 24);
  uint32_t total = (uint32_t)rw * (uint32_t)rh;
  uint32_t pairs = total >> 1;
  for (uint32_t i = 0; i < pairs; i++) {
    pulse_tft_spi_tx(1U, pair, 4UL);
  }
  if (total & 1UL) {
    pulse_tft_spi_tx(1U, (uint32_t)hi | ((uint32_t)lo << 8), 2UL);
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
        uint32_t px2 = (uint32_t)(px >> 8) | ((uint32_t)(px & 0xFFU) << 8);
        for (uint8_t sx = 0U; sx < scale; sx++) {
          pulse_tft_spi_tx(1U, px2, 2UL);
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

function emitUartHelpers(cb: CodeBuilder): void {
  cb.addHelper(
    "uart_puts",
    `static void pulse_uart_putc(uint8_t c) {
  ESP_UART0_FIFO = c;
}
static void pulse_uart_puts(const char *s) {
  while (*s) {
    pulse_uart_putc((uint8_t)*s++);
  }
}`,
  );
}

function emitUartPrintU32(cb: CodeBuilder): void {
  emitUartHelpers(cb);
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

function emitBuzzerHelper(cb: CodeBuilder, pinNum: number, passive: boolean): void {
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
      ESP_GPIO_OUT ^= (1UL << ${pinNum}U);
    }
  }
  ESP_GPIO_OUT_W1TC = (1UL << ${pinNum}U);`
      : `(void)freq;
  ESP_GPIO_OUT_W1TS = (1UL << ${pinNum}U);
  pulse_delay_ms(ms);
  ESP_GPIO_OUT_W1TC = (1UL << ${pinNum}U);`
  }
}`,
  );
}

function renderExpr(expr: ExprNode, ctx: BoardBlockContext, cb: CodeBuilder): string {
  const warnings = cb.warnings;
  switch (expr.kind) {
    case "number":
      return formatNumberLiteral(expr.value, expr.hex);
    case "var":
      return varCIdent(expr.name);
    case "pin_read": {
      const n = parseEsp32Pin(expr.pin);
      if (n === null) {
        warnings.push(`无效的 ESP32 GPIO 引脚: ${expr.pin}`);
        return "0";
      }
      return `((ESP_GPIO_IN >> ${n}U) & 1UL)`;
    }
    case "port_read":
      warnings.push(`ESP32-C3 不支持 8 位整端口读取 "${expr.port}"，已按低 8 位 GPIO 代替`);
      return `(ESP_GPIO_IN & 0xFFUL)`;
    case "button_pressed": {
      const dev = resolveDeviceOrFallback(
        ctx.pushButtons,
        expr.deviceId,
        { id: expr.deviceId, buttons: ["GPIO9"], labels: ["BOOT"], activeLow: true },
        "按键组",
        warnings,
      );
      const n = parseEsp32Pin(dev.buttons[expr.index] ?? dev.buttons[0] ?? "GPIO9") ?? 9;
      const bitExpr = `((ESP_GPIO_IN >> ${n}U) & 1UL)`;
      return dev.activeLow ? `(!${bitExpr})` : bitExpr;
    }
    case "dip_read": {
      const dev = resolveDeviceOrFallback(
        ctx.dipSwitches,
        expr.deviceId,
        { id: expr.deviceId, switches: ["GPIO9"] },
        "拨码开关",
        warnings,
      );
      const n = parseEsp32Pin(dev.switches[expr.index] ?? dev.switches[0] ?? "GPIO9") ?? 9;
      return `((ESP_GPIO_IN >> ${n}U) & 1UL)`;
    }
    case "keypad_scan":
      warnings.push("ESP32-C3 暂未映射 8 位端口矩阵键盘扫描，已返回 0");
      return "0U";
    case "ds18b20_read_c": {
      const dev = resolveDeviceOrFallback(
        ctx.ds18b20s,
        expr.deviceId,
        { id: expr.deviceId, dq: "GPIO4" },
        "DS18B20",
        warnings,
      );
      emitEspDs18b20Helper(cb, dev.dq, ctx);
      return "pulse_ds18b20_read_c()";
    }
    case "at24c02_read": {
      const dev = resolveDeviceOrFallback(
        ctx.at24c02s,
        expr.deviceId,
        { id: expr.deviceId, scl: "GPIO8", sda: "GPIO9", addr: 0 },
        "AT24C02",
        warnings,
      );
      emitEspAt24c02Helper(cb, dev.scl, dev.sda, dev.addr, ctx);
      return `pulse_at24c02_read((uint8_t)(${renderExpr(expr.addr, ctx, cb)}))`;
    }
    case "ds1302_read": {
      const dev = resolveDeviceOrFallback(
        ctx.ds1302s,
        expr.deviceId,
        { id: expr.deviceId, rst: "GPIO10", sclk: "GPIO11", io: "GPIO12" },
        "DS1302",
        warnings,
      );
      emitEspDs1302Helper(cb, dev.rst, dev.sclk, dev.io);
      const spec = DS1302_FIELD_REGS[expr.field];
      return `pulse_ds1302_read_field(0x${spec.readCmd.toString(16).toUpperCase()}U, 0x${spec.mask.toString(16).toUpperCase()}U, ${spec.bcd ? "1U" : "0U"})`;
    }
    case "encoder_step": {
      const dev = resolveDeviceOrFallback(
        ctx.rotaryEncoders,
        expr.deviceId,
        { id: expr.deviceId, a: "GPIO0", b: "GPIO1", sw: "GPIO2" },
        "旋转编码器",
        warnings,
      );
      emitEspEncoderHelper(cb, dev.a, dev.b);
      return "pulse_encoder_step()";
    }
    case "encoder_button": {
      const dev = resolveDeviceOrFallback(
        ctx.rotaryEncoders,
        expr.deviceId,
        { id: expr.deviceId, a: "GPIO0", b: "GPIO1", sw: "GPIO2" },
        "旋转编码器",
        warnings,
      );
      const sw = parseEsp32Pin(dev.sw) ?? 2;
      return `(!((ESP_GPIO_IN >> ${sw}U) & 1UL))`;
    }
    case "adc_read": {
      const dev = resolveDeviceOrFallback(
        ctx.adcPots,
        expr.deviceId,
        { id: expr.deviceId, pin: "GPIO0", label: expr.deviceId },
        "ADC 电位器",
        warnings,
      );
      emitEspAdcHelper(cb);
      const ch = parseEsp32Pin(dev.pin) ?? 0;
      return `pulse_adc_read(${ch}U)`;
    }
    case "env_sensor_read": {
      const dev = resolveDeviceOrFallback(
        ctx.envSensors,
        expr.deviceId,
        {
          id: expr.deviceId,
          pin: "GPIO0",
          kind: "light",
          label: expr.deviceId,
          threshold: 50,
          activeLow: true,
        },
        "环境传感器",
        warnings,
      );
      emitEspAdcHelper(cb);
      const ch = parseEsp32Pin(dev.pin) ?? 0;
      return `((pulse_adc_read(${ch}U) * 100U) / 4095U)`;
    }
    case "tft_touch": {
      emitEspTftTouchHelper(cb);
      if (expr.field === "pressed") return "pulse_touch_is_pressed()";
      if (expr.field === "x") return "pulse_touch_get_x()";
      return "pulse_touch_get_y()";
    }
    case "uart_available":
      return `((REG32(${UART0_STATUS_REG}) & 0xFFUL) > 0UL)`;
    case "uart_read":
      return `(ESP_UART0_FIFO & 0xFFUL)`;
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
      return `pulse_random_range((uint32_t)(${renderExpr(expr.min, ctx, cb)}), (uint32_t)(${renderExpr(expr.max, ctx, cb)}))`;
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
      return `pulse_map_range((int32_t)(${renderExpr(expr.value, ctx, cb)}), ${Math.trunc(expr.inMin)}, ${Math.trunc(expr.inMax)}, ${Math.trunc(expr.outMin)}, ${Math.trunc(expr.outMax)})`;
    }
    case "unary":
      return `(${expr.op}${renderExpr(expr.operand, ctx, cb)})`;
    case "binary": {
      const left = renderExpr(expr.left, ctx, cb);
      const right = renderExpr(expr.right, ctx, cb);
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

function emitNodes(
  cb: CodeBuilder,
  nodes: readonly BlockNode[],
  indent: number,
  ctx: BoardBlockContext,
  state: { repeatIdx: number; loopDepth: number; funcSet: Set<string> },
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
        emitNodes(cb, node.body, indent + 1, ctx, state);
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
        emitNodes(cb, node.body, indent + 1, ctx, state);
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
        cb.emit(indent, `while (${renderExpr(node.cond, ctx, cb)}) {`, node.id);
        state.loopDepth++;
        emitNodes(cb, node.body, indent + 1, ctx, state);
        state.loopDepth--;
        cb.emit(indent, `}`);
        break;
      case "wait_until":
        cb.emit(indent, `while (!(${renderExpr(node.cond, ctx, cb)})) { pulse_delay_ms(10UL); }`, node.id);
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
          `${varCIdent(node.name)} = (uint32_t)(${renderExpr(node.value, ctx, cb)});`,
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
        const n = parseEsp32Pin(node.pin);
        if (n === null) {
          cb.warn(`无效的 ESP32 GPIO 引脚: ${node.pin}`);
          break;
        }
        cb.emit(
          indent,
          node.level
            ? `ESP_GPIO_OUT_W1TS = (1UL << ${n}U);`
            : `ESP_GPIO_OUT_W1TC = (1UL << ${n}U);`,
          node.id,
        );
        break;
      }
      case "pin_toggle": {
        const n = parseEsp32Pin(node.pin);
        if (n === null) {
          cb.warn(`无效的 ESP32 GPIO 引脚: ${node.pin}`);
          break;
        }
        cb.emit(indent, `ESP_GPIO_OUT ^= (1UL << ${n}U);`, node.id);
        break;
      }
      case "port_write":
        cb.warn(`ESP32-C3 不支持整端口写入 "${node.port}"，已改为写入 GPIO0..7`);
        cb.emit(
          indent,
          `ESP_GPIO_OUT = (ESP_GPIO_OUT & ~0xFFUL) | ((uint32_t)(${renderExpr(node.value, ctx, cb)}) & 0xFFUL);`,
          node.id,
        );
        break;
      case "led_array_write":
        cb.warn("ESP32-C3 示例已将 LED 阵列映射至 GPIO0..7");
        cb.emit(
          indent,
          `ESP_GPIO_OUT = (ESP_GPIO_OUT & ~0xFFUL) | ((uint32_t)(${renderExpr(node.mask, ctx, cb)}) & 0xFFUL);`,
          node.id,
        );
        break;
      case "led_array_pattern": {
        const raw = Math.trunc(node.mask) & 0xff;
        cb.warn("ESP32-C3 示例已将 LED 阵列映射至 GPIO0..7");
        cb.emit(
          indent,
          `ESP_GPIO_OUT = (ESP_GPIO_OUT & ~0xFFUL) | 0x${raw.toString(16).toUpperCase().padStart(2, "0")}UL;`,
          node.id,
        );
        break;
      }
      case "led_array_bit": {
        const bit = Math.max(0, Math.min(7, Math.trunc(node.index)));
        cb.warn("ESP32-C3 示例已将 LED 阵列单灯映射至 GPIO0..7");
        cb.emit(
          indent,
          node.on
            ? `ESP_GPIO_OUT_W1TS = (1UL << ${bit}U);`
            : `ESP_GPIO_OUT_W1TC = (1UL << ${bit}U);`,
          node.id,
        );
        break;
      }
      case "rgb_led_set": {
        const dev = resolveDeviceOrFallback(
          ctx.rgbLeds,
          node.deviceId,
          { id: node.deviceId, r: "GPIO2", g: "GPIO4", b: "GPIO5", commonAnode: false },
          "RGB LED",
          cb.warnings,
        );
        const set = (pinStr: string, on: boolean) => {
          const n = parseEsp32Pin(pinStr) ?? 2;
          const high = on !== dev.commonAnode;
          return `${high ? "ESP_GPIO_OUT_W1TS" : "ESP_GPIO_OUT_W1TC"} = (1UL << ${n}U);`;
        };
        cb.emit(indent, `${set(dev.r, node.r)} ${set(dev.g, node.g)} ${set(dev.b, node.b)}`, node.id);
        break;
      }
      case "traffic_light_set": {
        const dev = resolveDeviceOrFallback(
          ctx.trafficLights,
          node.deviceId,
          { id: node.deviceId, red: "GPIO2", yellow: "GPIO4", green: "GPIO5", activeLow: false },
          "红绿灯",
          cb.warnings,
        );
        const set = (pinStr: string, on: boolean) => {
          const n = parseEsp32Pin(pinStr) ?? 2;
          const high = on !== dev.activeLow;
          return `${high ? "ESP_GPIO_OUT_W1TS" : "ESP_GPIO_OUT_W1TC"} = (1UL << ${n}U);`;
        };
        cb.emit(indent, `${set(dev.red, node.red)} ${set(dev.yellow, node.yellow)} ${set(dev.green, node.green)}`, node.id);
        break;
      }
      case "servo_set_angle": {
        const dev = resolveDeviceOrFallback(
          ctx.servos,
          node.deviceId,
          { id: node.deviceId, pwm: "GPIO10", initialAngle: 90 },
          "SG90 舵机",
          cb.warnings,
        );
        const n = parseEsp32Pin(dev.pwm) ?? 10;
        const angleExpr = renderExpr(node.angle, ctx, cb);
        cb.addHelper(
          "servo_sg90",
          `static void pulse_servo_write(int32_t angle) {
    if (angle < 0) angle = 0;
    if (angle > 180) angle = 180;
    uint32_t high_us = (uint32_t)(500 + (angle * 2000) / 180);
    for (int k = 0; k < 2; k++) {
        ESP_GPIO_OUT_W1TS = (1UL << ${n}U);
        pulse_delay_us(high_us);
        ESP_GPIO_OUT_W1TC = (1UL << ${n}U);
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
          { id: node.deviceId, pin: "GPIO6", passive: true },
          "蜂鸣器",
          cb.warnings,
        );
        const n = parseEsp32Pin(dev.pin) ?? 6;
        emitBuzzerHelper(cb, n, dev.passive);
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
            { id: node.deviceId, pin: "GPIO6", passive: true },
            "蜂鸣器",
            cb.warnings,
          );
          const n = parseEsp32Pin(dev.pin) ?? 6;
          emitBuzzerHelper(cb, n, dev.passive);
          cb.emit(indent, `pulse_buzzer_beep(${freq}U, ${dur}U); /* ${node.note} */`, node.id);
        }
        break;
      }
      case "shift595_write": {
        const dev = resolveDeviceOrFallback(
          ctx.shift595s,
          node.deviceId,
          { id: node.deviceId, ser: "GPIO4", sck: "GPIO5", rck: "GPIO6", activeLow: false },
          "74HC595",
          cb.warnings,
        );
        const ser = parseEsp32Pin(dev.ser) ?? 4;
        const sck = parseEsp32Pin(dev.sck) ?? 5;
        const rck = parseEsp32Pin(dev.rck) ?? 6;
        cb.addHelper(
          "hc595",
          `static void pulse_hc595_write(uint8_t val) {
  uint8_t data = ${dev.activeLow ? "(uint8_t)(~val)" : "val"};
  for (uint8_t i = 0; i < 8U; i++) {
    if (data & 0x80U) ESP_GPIO_OUT_W1TS = (1UL << ${ser}U);
    else ESP_GPIO_OUT_W1TC = (1UL << ${ser}U);
    ESP_GPIO_OUT_W1TS = (1UL << ${sck}U);
    ESP_GPIO_OUT_W1TC = (1UL << ${sck}U);
    data <<= 1;
  }
  ESP_GPIO_OUT_W1TS = (1UL << ${rck}U);
  ESP_GPIO_OUT_W1TC = (1UL << ${rck}U);
}`,
        );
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
          { id: node.deviceId, a: "GPIO4", b: "GPIO5", c: "GPIO6", d: "GPIO7", activeHigh: true },
          "步进电机",
          cb.warnings,
        );
        const pa = parseEsp32Pin(dev.a) ?? 4;
        const pb = parseEsp32Pin(dev.b) ?? 5;
        const pc = parseEsp32Pin(dev.c) ?? 6;
        const pd = parseEsp32Pin(dev.d) ?? 7;
        const drv = (n: number, m: number) =>
          `if ((ph & ${m}U) ${dev.activeHigh ? "!= 0U" : "== 0U"}) ESP_GPIO_OUT_W1TS = (1UL << ${n}U); else ESP_GPIO_OUT_W1TC = (1UL << ${n}U);`;
        cb.addHelper(
          "stepper",
          `static const uint8_t PULSE_STEP_SEQ[4] = { 0x01, 0x02, 0x04, 0x08 };
static void pulse_stepper_step(uint8_t steps, uint8_t ccw, uint16_t delay_ms) {
  for (uint8_t i = 0; i < steps; i++) {
    uint8_t ph = PULSE_STEP_SEQ[ccw ? ((3U - (i & 3U)) & 3U) : (i & 3U)];
    ${drv(pa, 1)}
    ${drv(pb, 2)}
    ${drv(pc, 4)}
    ${drv(pd, 8)}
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
          { id: node.deviceId, pwm: "GPIO7", activeHigh: true },
          "直流电机",
          cb.warnings,
        );
        const pwm = parseEsp32Pin(dev.pwm) ?? 7;
        const high = node.on === dev.activeHigh;
        const pwmStmt = `${high ? "ESP_GPIO_OUT_W1TS" : "ESP_GPIO_OUT_W1TC"} = (1UL << ${pwm}U);`;
        const dirN = dev.dir ? parseEsp32Pin(dev.dir) : null;
        const dirStmt = dirN !== null
          ? ` ${node.forward ? "ESP_GPIO_OUT_W1TS" : "ESP_GPIO_OUT_W1TC"} = (1UL << ${dirN}U);`
          : "";
        cb.emit(indent, `${pwmStmt}${dirStmt}`, node.id);
        break;
      }
      case "led_matrix_row":
        cb.warn("ESP32-C3 暂未映射 8 位端口 8×8 点阵驱动");
        cb.emit(
          indent,
          `/* led_matrix_row(${renderExpr(node.row, ctx, cb)}, ${renderExpr(node.pattern, ctx, cb)}) */`,
          node.id,
        );
        break;
      case "led_matrix_bitmap":
        cb.warn("ESP32-C3 暂未映射 8 位端口 8×8 点阵画板驱动");
        cb.emit(
          indent,
          `/* led_matrix_bitmap([${node.rows.slice(0, 8).map((r) => `0x${(r & 0xff).toString(16).toUpperCase().padStart(2, "0")}`).join(",")}], ${Math.trunc(node.holdMs)}ms) */`,
          node.id,
        );
        break;
      case "at24c02_write": {
        const dev = resolveDeviceOrFallback(
          ctx.at24c02s,
          node.deviceId,
          { id: node.deviceId, scl: "GPIO8", sda: "GPIO9", addr: 0 },
          "AT24C02",
          cb.warnings,
        );
        emitEspAt24c02Helper(cb, dev.scl, dev.sda, dev.addr, ctx);
        cb.emit(
          indent,
          `pulse_at24c02_write((uint8_t)(${renderExpr(node.addr, ctx, cb)}), (uint8_t)(${renderExpr(node.value, ctx, cb)}));`,
          node.id,
        );
        break;
      }
      case "ds1302_set_time": {
        const dev = resolveDeviceOrFallback(
          ctx.ds1302s,
          node.deviceId,
          { id: node.deviceId, rst: "GPIO10", sclk: "GPIO11", io: "GPIO12" },
          "DS1302",
          cb.warnings,
        );
        emitEspDs1302Helper(cb, dev.rst, dev.sclk, dev.io);
        cb.emit(
          indent,
          `pulse_ds1302_set_time((uint8_t)(${renderExpr(node.hour, ctx, cb)}), (uint8_t)(${renderExpr(node.minute, ctx, cb)}), (uint8_t)(${renderExpr(node.second, ctx, cb)}));`,
          node.id,
        );
        break;
      }
      case "oled_clear": {
        const dev = resolveDeviceOrFallback(
          ctx.oleds,
          node.deviceId,
          { id: node.deviceId, scl: "GPIO8", sda: "GPIO9", i2cAddr: 0x3c },
          "OLED SSD1306",
          cb.warnings,
        );
        emitEspOledHelper(cb, dev.i2cAddr);
        cb.emit(indent, "pulse_oled_clear();", node.id);
        break;
      }
      case "oled_print": {
        const dev = resolveDeviceOrFallback(
          ctx.oleds,
          node.deviceId,
          { id: node.deviceId, scl: "GPIO8", sda: "GPIO9", i2cAddr: 0x3c },
          "OLED SSD1306",
          cb.warnings,
        );
        emitEspOledHelper(cb, dev.i2cAddr);
        const page = Math.max(0, Math.min(7, Math.trunc(node.page)));
        const col = Math.max(0, Math.min(127, Math.trunc(node.col)));
        cb.emit(indent, `pulse_oled_puts(${page}U, ${col}U, "${escapeCString(node.text)}");`, node.id);
        break;
      }
      case "oled_print_expr": {
        const dev = resolveDeviceOrFallback(
          ctx.oleds,
          node.deviceId,
          { id: node.deviceId, scl: "GPIO8", sda: "GPIO9", i2cAddr: 0x3c },
          "OLED SSD1306",
          cb.warnings,
        );
        emitEspOledHelper(cb, dev.i2cAddr);
        const page = Math.max(0, Math.min(7, Math.trunc(node.page)));
        const col = Math.max(0, Math.min(127, Math.trunc(node.col)));
        cb.emit(
          indent,
          `pulse_oled_print_u32(${page}U, ${col}U, "${escapeCString(node.label)}", (uint32_t)(${renderExpr(node.value, ctx, cb)}));`,
          node.id,
        );
        break;
      }
      case "ws2812_set_all": {
        const dev = resolveDeviceOrFallback(
          ctx.ws2812Strips,
          node.deviceId,
          { id: node.deviceId, din: "GPIO8", count: 8, channel: 0 },
          "WS2812 灯带",
          cb.warnings,
        );
        emitEspWs2812Helper(cb);
        cb.emit(
          indent,
          `pulse_ws2812_set_all(${dev.count}U, (uint8_t)(${renderExpr(node.r, ctx, cb)}), (uint8_t)(${renderExpr(node.g, ctx, cb)}), (uint8_t)(${renderExpr(node.b, ctx, cb)}));`,
          node.id,
        );
        break;
      }
      case "ws2812_set_pixel": {
        const dev = resolveDeviceOrFallback(
          ctx.ws2812Strips,
          node.deviceId,
          { id: node.deviceId, din: "GPIO8", count: 8, channel: 0 },
          "WS2812 灯带",
          cb.warnings,
        );
        emitEspWs2812Helper(cb);
        cb.emit(
          indent,
          `pulse_ws2812_set_pixel(${dev.count}U, (uint8_t)(${renderExpr(node.index, ctx, cb)}), (uint8_t)(${renderExpr(node.r, ctx, cb)}), (uint8_t)(${renderExpr(node.g, ctx, cb)}), (uint8_t)(${renderExpr(node.b, ctx, cb)}));`,
          node.id,
        );
        break;
      }
      case "ws2812_show": {
        const dev = resolveDeviceOrFallback(
          ctx.ws2812Strips,
          node.deviceId,
          { id: node.deviceId, din: "GPIO8", count: 8, channel: 0 },
          "WS2812 灯带",
          cb.warnings,
        );
        emitEspWs2812Helper(cb);
        cb.emit(indent, `pulse_ws2812_show(${dev.count}U);`, node.id);
        break;
      }
      case "tft_clear": {
        const dev = resolveDeviceOrFallback(
          ctx.tfts,
          node.deviceId,
          {
            id: node.deviceId,
            controller: "gc9a01",
            width: 240,
            height: 240,
            round: true,
            spiChannel: 2,
            sck: "GPIO6",
            mosi: "GPIO7",
            dc: "GPIO2",
            cs: "GPIO10",
          },
          "TFT 彩屏",
          cb.warnings,
        );
        emitEspTftHelper(cb, dev);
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
            controller: "gc9a01",
            width: 240,
            height: 240,
            round: true,
            spiChannel: 2,
            sck: "GPIO6",
            mosi: "GPIO7",
            dc: "GPIO2",
            cs: "GPIO10",
          },
          "TFT 彩屏",
          cb.warnings,
        );
        emitEspTftHelper(cb, dev);
        const col = Math.trunc(node.color) & 0xffff;
        cb.emit(
          indent,
          `pulse_tft_fill_rect((uint16_t)(${renderExpr(node.x, ctx, cb)}), (uint16_t)(${renderExpr(node.y, ctx, cb)}), (uint16_t)(${renderExpr(node.w, ctx, cb)}), (uint16_t)(${renderExpr(node.h, ctx, cb)}), 0x${col.toString(16).toUpperCase().padStart(4, "0")}U);`,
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
            controller: "gc9a01",
            width: 240,
            height: 240,
            round: true,
            spiChannel: 2,
            sck: "GPIO6",
            mosi: "GPIO7",
            dc: "GPIO2",
            cs: "GPIO10",
          },
          "TFT 彩屏",
          cb.warnings,
        );
        emitEspTftHelper(cb, dev);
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
            controller: "gc9a01",
            width: 240,
            height: 240,
            round: true,
            spiChannel: 2,
            sck: "GPIO6",
            mosi: "GPIO7",
            dc: "GPIO2",
            cs: "GPIO10",
          },
          "TFT 彩屏",
          cb.warnings,
        );
        emitEspTftHelper(cb, dev);
        const x = Math.max(0, Math.trunc(node.x));
        const y = Math.max(0, Math.trunc(node.y));
        const fg = Math.trunc(node.color) & 0xffff;
        const bg = Math.trunc(node.bg) & 0xffff;
        const sc = node.scale === 2 ? 2 : 1;
        cb.emit(
          indent,
          `pulse_tft_print_u32(${x}U, ${y}U, "${escapeCString(node.label)}", (uint32_t)(${renderExpr(node.value, ctx, cb)}), 0x${fg.toString(16).toUpperCase().padStart(4, "0")}U, 0x${bg.toString(16).toUpperCase().padStart(4, "0")}U, ${sc}U);`,
          node.id,
        );
        break;
      }
      case "seven_seg_show":
      case "lcd1602_print":
      case "lcd1602_print_expr":
      case "lcd1602_clear":
        cb.warn(`ESP32-C3 裸机生成器暂未内置 ${node.type} 驱动，已输出占位注释`);
        cb.emit(indent, `/* TODO: ${node.type} on ESP32-C3 */`, node.id);
        break;
      case "uart_init":
        emitUartHelpers(cb);
        cb.emit(indent, `/* ESP32-C3 UART0 默认就绪 (${node.baud} bps) */`, node.id);
        break;
      case "uart_print":
        emitUartHelpers(cb);
        cb.emit(
          indent,
          `pulse_uart_puts("${escapeCString(node.text)}${node.newline ? "\\r\\n" : ""}");`,
          node.id,
        );
        break;
      case "uart_print_expr":
        emitUartPrintU32(cb);
        if (node.label) {
          cb.emit(indent, `pulse_uart_puts("${escapeCString(node.label)}");`, node.id);
        }
        cb.emit(
          indent,
          `pulse_uart_print_u32((uint32_t)(${renderExpr(node.value, ctx, cb)}));`,
          node.id,
        );
        if (node.newline) {
          cb.emit(indent, `pulse_uart_puts("\\r\\n");`);
        }
        break;
    }
  }
}

/** 将图形化积木程序生成为适用于 ESP32-C3 RV32IMC 裸机 GCC 的 C 源码 */
export function generateRiscv32C(
  program: BlockProgram,
  ctx: BoardBlockContext,
): GeneratedCResult {
  const cb = new CodeBuilder();
  cb.addHeader("<stdint.h>");

  for (const name of collectVarNames(program)) {
    cb.addGlobal(`static uint32_t g_${name} = 0;`);
  }

  emitBaseHelpers(cb, ctx);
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

  let outMask =
    (collectOutputPinMask(program.setup, ctx) | collectOutputPinMask(program.loop, ctx)) >>> 0;
  for (const f of uniqueFuncs) {
    outMask = (outMask | collectOutputPinMask(f.body, ctx)) >>> 0;
  }

  const state = { repeatIdx: 0, loopDepth: 0, funcSet };

  if (uniqueFuncs.length > 0) {
    for (const f of uniqueFuncs) {
      cb.emit(0, `static void ${f.ident}(void);`);
    }
    cb.emit(0, ``);
    for (const f of uniqueFuncs) {
      cb.emit(0, `static void ${f.ident}(void) {`);
      emitNodes(cb, f.body, 1, ctx, state);
      cb.emit(0, `}`);
      cb.emit(0, ``);
    }
  }

  cb.emit(0, `int main(void) {`);
  if (outMask !== 0) {
    cb.emit(1, `ESP_GPIO_ENABLE_W1TS = 0x${outMask.toString(16).toUpperCase().padStart(8, "0")}UL;`);
  }
  emitNodes(cb, program.setup, 1, ctx, state);
  cb.emit(1, `while (1) {`);
  emitNodes(cb, program.loop, 2, ctx, state);
  cb.emit(1, `}`);
  cb.emit(0, `}`);

  return cb.build("riscv32", "blocks_main.c");
}
