import { describe, expect, it } from "vitest";
import { BOARD_PRESETS } from "../board/presets";
import { extractBoardBlockContext } from "./boardContext";
import { generateBlockC } from "./codegen";
import { BLOCK_TEMPLATES } from "./templates";
import { BLOCK_PROGRAM_SCHEMA, type BlockProgram } from "./types";

describe("multi-arch block C codegen and templates", () => {
  it("generates STM32F0, STM32F1 and STM32F4 bare-metal register code", () => {
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "ARM GPIO",
      setup: [{ id: "u", type: "uart_init", baud: 115200 }],
      loop: [
        { id: "p1", type: "pin_write", pin: "PA5", level: 1 },
        { id: "p2", type: "pin_toggle", pin: "PA5" },
        { id: "pr", type: "uart_print", text: "Hi", newline: true },
        { id: "d", type: "delay_ms", ms: 100 },
      ],
    };

    const f1Ctx = {
      ...extractBoardBlockContext(BOARD_PRESETS["minimal-led"], null),
      arch: "arm-cm" as const,
      mcuModel: "stm32f103c8t6",
      stm32Family: "F1" as const,
      clockHz: 72_000_000,
      defaultPin: "PA0",
      defaultPort: "PA",
    };
    const f1 = generateBlockC(prog, f1Ctx);
    expect(f1.arch).toBe("arm-cm");
    expect(f1.code).toContain("0x40010800UL");
    expect(f1.code).toContain("0x40021018UL");
    expect(f1.code).toContain("pulse_gpio_mode(0, 5, 1);");
    expect(f1.blockIdToLine.get("p1")).toBeGreaterThan(0);

    const f0 = generateBlockC(prog, { ...f1Ctx, mcuModel: "stm32f030f4", stm32Family: "F0", clockHz: 48_000_000 });
    expect(f0.code).toContain("0x48000000UL");
    expect(f0.code).toContain("0x40021014UL");

    const f4 = generateBlockC(prog, { ...f1Ctx, mcuModel: "stm32f407vg", stm32Family: "F4", clockHz: 168_000_000 });
    expect(f4.code).toContain("0x40020000UL");
    expect(f4.code).toContain("0x40023830UL");
    expect(f4.code).toContain("0x40011000");
  });

  it("generates ESP32-C3 RV32IMC bare-metal GPIO and UART0 code", () => {
    const ctx = {
      ...extractBoardBlockContext(BOARD_PRESETS["minimal-led"], null),
      arch: "riscv32" as const,
      mcuModel: "esp32-c3",
      clockHz: 160_000_000,
      defaultPin: "GPIO2",
      defaultPort: "P1",
      rgbLeds: [{ id: "rgb", r: "GPIO2", g: "GPIO4", b: "GPIO5", commonAnode: false }],
    };
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "ESP32 Demo",
      setup: [],
      loop: [
        { id: "r1", type: "rgb_led_set", deviceId: "rgb", r: true, g: false, b: true },
        { id: "u1", type: "uart_print", text: "ESP OK", newline: true },
        { id: "d1", type: "delay_ms", ms: 200 },
      ],
    };
    const res = generateBlockC(prog, ctx);
    expect(res.arch).toBe("riscv32");
    expect(res.code).toContain("0x60004008UL");
    expect(res.code).toContain("0x60004024UL");
    expect(res.code).toContain("0x60000000UL");
    expect(res.code).toContain("ESP_GPIO_ENABLE_W1TS");
    expect(res.blockIdToLine.get("u1")).toBeGreaterThan(0);
  });

  it("builds all 15 starter templates cleanly for classic 8051 board", () => {
    const ctx = extractBoardBlockContext(BOARD_PRESETS["stc12-1t-lab"], null);
    expect(BLOCK_TEMPLATES.length).toBe(21);
    for (const tpl of BLOCK_TEMPLATES) {
      const prog = tpl.build(ctx);
      const res = generateBlockC(prog, ctx);
      expect(res.code).toContain("void main(void)");
      expect(res.lineToBlockId.size).toBeGreaterThan(0);
    }
  });

  it("generates shift-595, stepper, dc-motor and UART RX on STM32 and ESP32-C3", () => {
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Multi Periph",
      setup: [],
      loop: [
        { id: "h", type: "shift595_write", deviceId: "hc595", value: { kind: "number", value: 0x55, hex: true } },
        { id: "s", type: "stepper_step", deviceId: "stepper", steps: 4, dir: "cw", delayMs: 2 },
        { id: "m", type: "dc_motor_set", deviceId: "motor", on: true, forward: true },
        {
          id: "u",
          type: "if_else",
          cond: { kind: "uart_available" },
          thenBody: [{ id: "r", type: "var_set", name: "rx", value: { kind: "uart_read" } }],
          elseBody: [],
        },
      ],
    };

    const armCtx = {
      ...extractBoardBlockContext(BOARD_PRESETS["minimal-led"], null),
      arch: "arm-cm" as const,
      mcuModel: "stm32f103c8t6",
      stm32Family: "F1" as const,
      clockHz: 72_000_000,
      defaultPin: "PA0",
      defaultPort: "PA",
    };
    const arm = generateBlockC(prog, armCtx);
    expect(arm.code).toContain("pulse_hc595_write");
    expect(arm.code).toContain("pulse_stepper_step");
    expect(arm.code).toContain("0x00000020UL"); // RXNE bit 5

    const espCtx = {
      ...armCtx,
      arch: "riscv32" as const,
      mcuModel: "esp32-c3",
      clockHz: 160_000_000,
      defaultPin: "GPIO2",
    };
    const esp = generateBlockC(prog, espCtx);
    expect(esp.code).toContain("pulse_hc595_write");
    expect(esp.code).toContain("pulse_stepper_step");
    expect(esp.code).toContain("0x6000001CUL"); // UART0_STATUS_REG
  });

  it("emits safe div/mod helpers and logical ops across all archs, and hoists STM32 LCD init", () => {
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Ops Multi",
      setup: [],
      loop: [
        { id: "l", type: "lcd1602_print", deviceId: "lcd", row: 0, col: 0, text: "OK" },
        {
          id: "v1",
          type: "var_set",
          name: "q",
          value: { kind: "binary", op: "/", left: { kind: "number", value: 10 }, right: { kind: "number", value: 0 } },
        },
        {
          id: "v2",
          type: "var_set",
          name: "r",
          value: { kind: "binary", op: "%", left: { kind: "number", value: 10 }, right: { kind: "number", value: 3 } },
        },
        {
          id: "v3",
          type: "var_set",
          name: "m",
          value: {
            kind: "binary",
            op: "&&",
            left: { kind: "binary", op: "*", left: { kind: "number", value: 2 }, right: { kind: "number", value: 3 } },
            right: { kind: "binary", op: "||", left: { kind: "number", value: 0 }, right: { kind: "number", value: 1 } },
          },
        },
      ],
    };

    const mcs = generateBlockC(prog, extractBoardBlockContext(BOARD_PRESETS["classic-stc89c52"], null));
    expect(mcs.code).toContain("pulse_div(");
    expect(mcs.code).toContain("pulse_mod(");
    expect(mcs.code).toContain("&&");
    expect(mcs.code).toContain("||");

    const armCtx = {
      ...extractBoardBlockContext(BOARD_PRESETS["minimal-led"], null),
      arch: "arm-cm" as const,
      mcuModel: "stm32f103c8t6",
      stm32Family: "F1" as const,
      clockHz: 72_000_000,
      defaultPin: "PA0",
      defaultPort: "PA",
    };
    const arm = generateBlockC(prog, armCtx);
    expect(arm.code).toContain("pulse_div(");
    expect(arm.code).toContain("pulse_mod(");
    expect(arm.code.indexOf("pulse_lcd_init();")).toBeLessThan(arm.code.indexOf("while (1)"));

    const espCtx = { ...armCtx, arch: "riscv32" as const, mcuModel: "esp32-c3", defaultPin: "GPIO2" };
    const esp = generateBlockC(prog, espCtx);
    expect(esp.code).toContain("pulse_div(");
    expect(esp.code).toContain("pulse_mod(");
  });

  it("generates subroutines, 8x8 led matrix and 4x4 matrix keypad across archs", () => {
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Sub & Matrix",
      functions: [
        {
          id: "fn1",
          name: "show_row",
          body: [
            {
              id: "mr",
              type: "led_matrix_row",
              deviceId: "matrix",
              row: { kind: "number", value: 2 },
              pattern: { kind: "number", value: 0x3c, hex: true },
            },
          ],
        },
      ],
      setup: [],
      loop: [
        { id: "cf", type: "call_func", funcName: "show_row" },
        { id: "kp", type: "var_set", name: "k", value: { kind: "keypad_scan", deviceId: "keypad" } },
      ],
    };

    const mcs = generateBlockC(prog, extractBoardBlockContext(BOARD_PRESETS["display-lab"], null));
    expect(mcs.code).toContain("static void fn_show_row(void);");
    expect(mcs.code).toContain("fn_show_row();");
    expect(mcs.code).toContain("pulse_matrix_row(");
    expect(mcs.code).toContain("pulse_keypad_scan()");

    const armCtx = {
      ...extractBoardBlockContext(BOARD_PRESETS["minimal-led"], null),
      arch: "arm-cm" as const,
      mcuModel: "stm32f103c8t6",
      stm32Family: "F1" as const,
      clockHz: 72_000_000,
      defaultPin: "PA0",
      defaultPort: "PA",
    };
    const arm = generateBlockC(prog, armCtx);
    expect(arm.code).toContain("static void fn_show_row(void);");
    expect(arm.code).toContain("pulse_matrix_row(");
    expect(arm.code).toContain("pulse_keypad_scan()");

    const espCtx = { ...armCtx, arch: "riscv32" as const, mcuModel: "esp32-c3", defaultPin: "GPIO2" };
    const esp = generateBlockC(prog, espCtx);
    expect(esp.code).toContain("static void fn_show_row(void);");
    expect(esp.warnings.length).toBeGreaterThan(0);
  });

  it("generates for_range (asc/desc/255), break/continue and lcd1602_print_expr across archs", () => {
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Ctrl & LCD Num",
      setup: [{ id: "bad_b", type: "break_loop" }],
      loop: [
        {
          id: "fa",
          type: "for_range",
          varName: "i",
          from: 0,
          to: 255,
          step: 5,
          body: [
            {
              id: "if_c",
              type: "if_else",
              cond: { kind: "binary", op: "==", left: { kind: "var", name: "i" }, right: { kind: "number", value: 10 } },
              thenBody: [{ id: "ct", type: "continue_loop" }],
              elseBody: [],
            },
            { id: "br", type: "break_loop" },
          ],
        },
        {
          id: "fd",
          type: "for_range",
          varName: "j",
          from: 5,
          to: 0,
          step: 1,
          body: [
            {
              id: "le",
              type: "lcd1602_print_expr",
              deviceId: "lcd",
              row: 1,
              col: 0,
              label: "j=",
              value: { kind: "var", name: "j" },
            },
          ],
        },
      ],
    };

    const mcs = generateBlockC(prog, extractBoardBlockContext(BOARD_PRESETS["classic-stc89c52"], null));
    expect(mcs.code).toContain("int32_t f_0");
    expect(mcs.code).toContain("<= 255; f_0 += 5");
    expect(mcs.code).toContain(">= 0; f_1 -= 1");
    expect(mcs.code).toContain("continue;");
    expect(mcs.code).toContain("break;");
    expect(mcs.code).toContain("pulse_lcd_print_i16(");
    expect(mcs.warnings.some((w) => w.includes("break"))).toBe(true);

    const armCtx = {
      ...extractBoardBlockContext(BOARD_PRESETS["minimal-led"], null),
      arch: "arm-cm" as const,
      mcuModel: "stm32f103c8t6",
      stm32Family: "F1" as const,
      clockHz: 72_000_000,
      defaultPin: "PA0",
      defaultPort: "PA",
    };
    const arm = generateBlockC(prog, armCtx);
    expect(arm.code).toContain("int32_t f_0");
    expect(arm.code).toContain("pulse_lcd_print_u32(");
    expect(arm.code.indexOf("pulse_lcd_init();")).toBeLessThan(arm.code.indexOf("while (1)"));

    const espCtx = { ...armCtx, arch: "riscv32" as const, mcuModel: "esp32-c3", defaultPin: "GPIO2" };
    const esp = generateBlockC(prog, espCtx);
    expect(esp.code).toContain("int32_t f_0");
    expect(esp.code).toContain("break;");
  });

  it("generates DS18B20 and AT24C02 drivers across mcs51, arm-cm and riscv32", () => {
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Bus Sensors",
      setup: [
        {
          id: "w1",
          type: "at24c02_write",
          deviceId: "eeprom",
          addr: { kind: "number", value: 0, hex: true },
          value: { kind: "number", value: 0x42, hex: true },
        },
      ],
      loop: [
        {
          id: "t1",
          type: "var_set",
          name: "temp",
          value: { kind: "ds18b20_read_c", deviceId: "ds18b20" },
        },
        {
          id: "r1",
          type: "var_set",
          name: "saved",
          value: { kind: "at24c02_read", deviceId: "eeprom", addr: { kind: "number", value: 0, hex: true } },
        },
      ],
    };

    const mcs = generateBlockC(prog, extractBoardBlockContext(BOARD_PRESETS["sensor-lab"], null));
    expect(mcs.code).toContain("pulse_ds18b20_read_c()");
    expect(mcs.code).toContain("pulse_at24c02_write(");
    expect(mcs.code).toContain("pulse_at24c02_read(");
    expect(mcs.code).toContain("0xA0u");
    expect(mcs.code).toContain("0xA1u");

    const armCtx = {
      ...extractBoardBlockContext(BOARD_PRESETS["minimal-led"], null),
      arch: "arm-cm" as const,
      mcuModel: "stm32f407zet6",
      stm32Family: "F4" as const,
      clockHz: 168_000_000,
      defaultPin: "PA0",
      defaultPort: "PA",
    };
    const arm = generateBlockC(prog, armCtx);
    expect(arm.code).toContain("pulse_ds18b20_read_c()");
    expect(arm.code).toContain("pulse_at24c02_write(");
    expect(arm.code).toContain("pulse_at24c02_read(");

    const espCtx = { ...armCtx, arch: "riscv32" as const, mcuModel: "esp32-c3", defaultPin: "GPIO2" };
    const esp = generateBlockC(prog, espCtx);
    expect(esp.code).toContain("ESP_GPIO_ENABLE_W1TC");
    expect(esp.code).toContain("pulse_ds18b20_read_c()");
    expect(esp.code).toContain("pulse_at24c02_write(");
    expect(esp.code).toContain("pulse_at24c02_read(");
  });

  it("generates DS1302 RTC and rotary encoder drivers across mcs51, arm-cm and riscv32, and fixes 1-Wire delay loop", () => {
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "RTC & Encoder",
      setup: [
        {
          id: "st1",
          type: "ds1302_set_time",
          deviceId: "ds1302",
          hour: { kind: "number", value: 18 },
          minute: { kind: "number", value: 30 },
          second: { kind: "number", value: 0 },
        },
      ],
      loop: [
        { id: "r1", type: "var_set", name: "sec", value: { kind: "ds1302_read", deviceId: "ds1302", field: "second" } },
        { id: "r2", type: "var_set", name: "dir", value: { kind: "encoder_step", deviceId: "encoder" } },
        { id: "r3", type: "var_set", name: "btn", value: { kind: "encoder_button", deviceId: "encoder" } },
        { id: "r4", type: "var_set", name: "temp", value: { kind: "ds18b20_read_c", deviceId: "ds18b20" } },
      ],
    };

    const mcs = generateBlockC(prog, extractBoardBlockContext(BOARD_PRESETS["sensor-lab"], null));
    expect(mcs.code).toContain("pulse_ds1302_set_time(");
    expect(mcs.code).toContain("pulse_ds1302_read_field(0x81u, 0x7Fu, 1u)");
    expect(mcs.code).toContain("pulse_encoder_step()");
    // When scale === 1 (11.0592MHz 12T), pulse_ow_delay omits the constant for(s=0;s<1u;s++) loop
    expect(mcs.code).not.toContain("s < 1u;");
    expect(mcs.code).toContain("__asm nop __endasm;");

    const armCtx = {
      ...extractBoardBlockContext(BOARD_PRESETS["minimal-led"], null),
      arch: "arm-cm" as const,
      mcuModel: "stm32f103c8t6",
      stm32Family: "F1" as const,
      clockHz: 72_000_000,
      defaultPin: "PA0",
      defaultPort: "PA",
    };
    const arm = generateBlockC(prog, armCtx);
    expect(arm.code).toContain("pulse_ds1302_set_time(");
    expect(arm.code).toContain("pulse_ds1302_read_field(0x81U, 0x7FU, 1U)");
    expect(arm.code).toContain("pulse_encoder_step()");

    const espCtx = { ...armCtx, arch: "riscv32" as const, mcuModel: "esp32-c3", defaultPin: "GPIO2" };
    const esp = generateBlockC(prog, espCtx);
    expect(esp.code).toContain("pulse_ds1302_set_time(");
    expect(esp.code).toContain("pulse_ds1302_read_field(0x81U, 0x7FU, 1U)");
    expect(esp.code).toContain("pulse_encoder_step()");
  });

  it("generates ADC, OLED SSD1306 and WS2812 code for STM32 F0/F1/F4 and ESP32-C3, and warns on 8051", () => {
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "Smart OLED ADC",
      setup: [{ id: "o0", type: "oled_clear", deviceId: "oled" }],
      loop: [
        { id: "v0", type: "var_set", name: "adc", value: { kind: "adc_read", deviceId: "pot" } },
        { id: "o1", type: "oled_print", deviceId: "oled", page: 0, col: 0, text: "READY" },
        { id: "o2", type: "oled_print_expr", deviceId: "oled", page: 2, col: 0, label: "V=", value: { kind: "var", name: "adc" } },
        {
          id: "w1",
          type: "ws2812_set_all",
          deviceId: "ws2812",
          r: { kind: "number", value: 20 },
          g: { kind: "var", name: "adc" },
          b: { kind: "number", value: 180 },
        },
      ],
    };

    const baseCtx = extractBoardBlockContext(BOARD_PRESETS["minimal-led"], null);
    for (const family of ["F0", "F1", "F4"] as const) {
      const res = generateBlockC(prog, {
        ...baseCtx,
        arch: "arm-cm",
        mcuModel: family === "F0" ? "stm32f030f4p6" : family === "F1" ? "stm32f103c8t6" : "stm32f407zet6",
        stm32Family: family,
        clockHz: family === "F0" ? 48_000_000 : family === "F1" ? 72_000_000 : 168_000_000,
        adcPots: [{ id: "pot", pin: "PA0", label: "POT" }],
        oleds: [{ id: "oled", scl: "PB6", sda: "PB7", i2cAddr: 0x3c }],
        ws2812Strips: [{ id: "ws2812", din: "PA7", count: 8, channel: 0 }],
      });
      expect(res.code).toContain("pulse_adc_read(0U)");
      expect(res.code).toContain("pulse_oled_clear();");
      expect(res.code).toContain("pulse_oled_print_u32(2U, 0U, \"V=\",");
      expect(res.code).toContain("pulse_ws2812_set_all(8U,");
      expect(res.code).toContain("0x40013000UL");
      if (family === "F4") {
        expect(res.code).toContain("0x40012008UL");
      } else {
        expect(res.code).toContain("0x40012408UL");
      }
    }

    const esp = generateBlockC(prog, {
      ...baseCtx,
      arch: "riscv32",
      mcuModel: "esp32-c3",
      clockHz: 160_000_000,
      adcPots: [{ id: "pot", pin: "GPIO2", label: "POT" }],
      oleds: [{ id: "oled", scl: "GPIO8", sda: "GPIO9", i2cAddr: 0x3c }],
      ws2812Strips: [{ id: "ws2812", din: "GPIO8", count: 6, channel: 0 }],
    });
    expect(esp.code).toContain("0x60040000UL");
    expect(esp.code).toContain("0x600130F8UL");
    expect(esp.code).toContain("0x60016800UL");
    expect(esp.code).toContain("pulse_ws2812_set_all(6U,");

    const mcs = generateBlockC(prog, baseCtx);
    expect(mcs.warnings.some((w) => w.includes("ADC"))).toBe(true);
    expect(mcs.warnings.some((w) => w.includes("oled_clear"))).toBe(true);
    expect(mcs.warnings.some((w) => w.includes("ws2812_set_all"))).toBe(true);
  });

  it("generates TFT LCD code for STM32 SPI/FSMC and ESP32-C3 GPSPI2 presets, and warns on 8051", () => {
    const tpl = BLOCK_TEMPLATES.find((t) => t.id === "tft-dashboard");
    expect(tpl).toBeDefined();
    if (!tpl) return;

    const f1Ctx = extractBoardBlockContext(BOARD_PRESETS["stm32f1-st7789-tft"], null);
    expect(tpl.recommended?.(f1Ctx)).toBe(true);
    const f1 = generateBlockC(tpl.build(f1Ctx), f1Ctx);
    expect(f1.warnings).toEqual([]);
    expect(f1.code).toContain("0x4001300CUL"); // SPI1_DR
    expect(f1.code).toContain("pulse_tft_clear(0x0843U);");
    expect(f1.code).toContain("pulse_tft_fill_rect(");
    expect(f1.code).toContain("pulse_tft_puts(");
    expect(f1.code).toContain("pulse_tft_print_u32(");

    const f0Ctx = extractBoardBlockContext(BOARD_PRESETS["stm32f0-st7735-tft"], null);
    const f0 = generateBlockC(tpl.build(f0Ctx), f0Ctx);
    expect(f0.warnings).toEqual([]);
    expect(f0.code).toContain("#define PULSE_TFT_W 128U");
    expect(f0.code).toContain("#define PULSE_TFT_H 160U");
    expect(f0.code).toContain("0x4001300CUL"); // SPI1_DR

    const f4Ctx = extractBoardBlockContext(BOARD_PRESETS["stm32f407-ili9341-fsmc"], null);
    const f4 = generateBlockC(tpl.build(f4Ctx), f4Ctx);
    expect(f4.warnings).toEqual([]);
    expect(f4.code).toContain("0x6C000000UL"); // FSMC LCD_REG
    expect(f4.code).toContain("0x6C000080UL"); // FSMC LCD_RAM
    expect(f4.code).toContain("#define PULSE_TFT_H 320U");

    const espCtx = extractBoardBlockContext(BOARD_PRESETS["esp32c3-gc9a01-dial"], null);
    expect(tpl.recommended?.(espCtx)).toBe(true);
    const esp = generateBlockC(tpl.build(espCtx), espCtx);
    expect(esp.warnings).toEqual([]);
    expect(esp.code).toContain("0x60024000UL"); // SPI2_CMD
    expect(esp.code).toContain("0x60024098UL"); // SPI2_W0
    expect(esp.code).toContain("pulse_tft_clear(0x0843U);");

    const mcsCtx = extractBoardBlockContext(BOARD_PRESETS["minimal-led"], null);
    expect(tpl.recommended?.(mcsCtx)).toBe(false);
    const mcs = generateBlockC(tpl.build(mcsCtx), mcsCtx);
    expect(mcs.warnings.some((w) => w.includes("tft_clear"))).toBe(true);
    expect(mcs.warnings.some((w) => w.includes("tft_fill_rect"))).toBe(true);
    expect(mcs.warnings.some((w) => w.includes("tft_print"))).toBe(true);
  });

  it("generates per-pixel WS2812 and CST816S TFT touch code for STM32 F0/F1/F4 and ESP32-C3, and warns on 8051", () => {
    const chaseTpl = BLOCK_TEMPLATES.find((t) => t.id === "ws2812-chase");
    const touchTpl = BLOCK_TEMPLATES.find((t) => t.id === "tft-touch-paint");
    expect(chaseTpl).toBeDefined();
    expect(touchTpl).toBeDefined();
    if (!chaseTpl || !touchTpl) return;

    const f0Ctx = extractBoardBlockContext(BOARD_PRESETS["stm32f0-st7735-tft"], null);
    const f0Touch = generateBlockC(touchTpl.build(f0Ctx), f0Ctx);
    expect(f0Touch.warnings).toEqual([]);
    expect(f0Touch.code).toContain("0x40005424UL"); // F0 I2C1_RXDR
    expect(f0Touch.code).toContain("pulse_touch_is_pressed()");
    expect(f0Touch.code).toContain("pulse_touch_get_x()");
    expect(f0Touch.code).toContain("pulse_touch_get_y()");

    const f1Ctx = extractBoardBlockContext(BOARD_PRESETS["stm32f1-st7789-tft"], null);
    const f1Touch = generateBlockC(touchTpl.build(f1Ctx), f1Ctx);
    expect(f1Touch.warnings).toEqual([]);
    expect(f1Touch.code).toContain("0x40005410UL"); // F1 I2C1_DR
    expect(f1Touch.code).toContain("pulse_touch_fresh = 3U");

    const f4Ctx = extractBoardBlockContext(BOARD_PRESETS["stm32f407-ili9341-fsmc"], null);
    const f4Touch = generateBlockC(touchTpl.build(f4Ctx), f4Ctx);
    expect(f4Touch.warnings).toEqual([]);
    expect(f4Touch.code).toContain("0x40023840UL"); // F4 RCC_APB1ENR

    const f1Chase = generateBlockC(chaseTpl.build({
      ...f1Ctx,
      ws2812Strips: [{ id: "ws1", din: "PA7", count: 8, channel: 0 }],
    }), {
      ...f1Ctx,
      ws2812Strips: [{ id: "ws1", din: "PA7", count: 8, channel: 0 }],
    });
    expect(f1Chase.warnings).toEqual([]);
    expect(f1Chase.code).toContain("pulse_ws2812_buf[16U * 3U]");
    expect(f1Chase.code).toContain("pulse_ws2812_set_pixel(8U,");
    expect(f1Chase.code).toContain("pulse_ws2812_show(8U);");

    const espCtx = extractBoardBlockContext(BOARD_PRESETS["esp32c3-gc9a01-dial"], null);
    const espTouch = generateBlockC(touchTpl.build(espCtx), espCtx);
    expect(espTouch.warnings).toEqual([]);
    expect(espTouch.code).toContain("0x600130F8UL"); // I2C0 target addr
    expect(espTouch.code).toContain("0x60013058UL) = 0UL;"); // clear CMD0 after TRANS_START
    expect(espTouch.code).toContain("pulse_touch_get_x()");

    const espChase = generateBlockC(chaseTpl.build({
      ...espCtx,
      ws2812Strips: [{ id: "ws1", din: "GPIO8", count: 12, channel: 0 }],
    }), {
      ...espCtx,
      ws2812Strips: [{ id: "ws1", din: "GPIO8", count: 12, channel: 0 }],
    });
    expect(espChase.warnings).toEqual([]);
    expect(espChase.code).toContain("pulse_ws2812_set_pixel(12U,");
    expect(espChase.code).toContain("pulse_ws2812_show(12U);");

    const mcsCtx = extractBoardBlockContext(BOARD_PRESETS["minimal-led"], null);
    const mcsChase = generateBlockC(chaseTpl.build(mcsCtx), mcsCtx);
    expect(mcsChase.warnings.some((w) => w.includes("ws2812_set_pixel"))).toBe(true);
    expect(mcsChase.warnings.some((w) => w.includes("ws2812_show"))).toBe(true);
    const mcsTouch = generateBlockC(touchTpl.build(mcsCtx), mcsCtx);
    expect(mcsTouch.warnings.some((w) => w.includes("CST816S"))).toBe(true);
  });

  it("generates C code for buzzer_note, led_array_pattern, and led_matrix_bitmap across arches", () => {
    const pianoTpl = BLOCK_TEMPLATES.find((t) => t.id === "kids-twinkle-piano");
    const faceTpl = BLOCK_TEMPLATES.find((t) => t.id === "kids-matrix-face");
    expect(pianoTpl).toBeDefined();
    expect(faceTpl).toBeDefined();
    if (!pianoTpl || !faceTpl) return;

    const kidsCtx = extractBoardBlockContext(BOARD_PRESETS["kids-starter-board"], null);
    const mcsPiano = generateBlockC(pianoTpl.build(kidsCtx), kidsCtx);
    expect(mcsPiano.code).toContain("pulse_buzzer_beep(523u, 250u)");
    expect(mcsPiano.code).toContain("/* REST */");
    expect(mcsPiano.code).toContain("P1 = 0x");

    const dispCtx = extractBoardBlockContext(BOARD_PRESETS["display-lab"], null);
    const mcsFace = generateBlockC(faceTpl.build(dispCtx), dispCtx);
    expect(mcsFace.code).toContain("static const uint8_t bmp_");
    expect(mcsFace.code).toContain("pulse_matrix_row(_r");

    const armCtx = extractBoardBlockContext(BOARD_PRESETS["stm32f103-bluepill"], null);
    const armPiano = generateBlockC(pianoTpl.build(armCtx), armCtx);
    expect(armPiano.code).toContain("pulse_buzzer_beep(523U, 250U)");
    expect(armPiano.code).toContain("/* REST */");

    const rvCtx = extractBoardBlockContext(BOARD_PRESETS["esp32-c3-supermini"], null);
    const rvPiano = generateBlockC(pianoTpl.build(rvCtx), rvCtx);
    expect(rvPiano.code).toContain("pulse_buzzer_beep(523U, 250U)");
    const rvFace = generateBlockC(faceTpl.build(rvCtx), rvCtx);
    expect(rvFace.warnings.some((w) => w.includes("点阵画板"))).toBe(true);
  });

  it("generates random_range, map_range, and wait_until across all architectures", () => {
    const diceTpl = BLOCK_TEMPLATES.find((t) => t.id === "kids-dice-game");
    expect(diceTpl).toBeDefined();
    if (!diceTpl) return;

    const kidsCtx = extractBoardBlockContext(BOARD_PRESETS["kids-starter-board"], null);
    const prog = diceTpl.build(kidsCtx);
    prog.loop.push({
      id: "m1",
      type: "var_set",
      name: "mapped",
      value: {
        kind: "map_range",
        value: { kind: "var", name: "dice" },
        inMin: 1,
        inMax: 6,
        outMin: 0,
        outMax: 255,
      },
    });

    const mcs = generateBlockC(prog, kidsCtx);
    expect(mcs.code).toContain("pulse_random_range");
    expect(mcs.code).toContain("pulse_map_range");
    expect(mcs.code).toContain("while (!(");

    const armCtx = extractBoardBlockContext(BOARD_PRESETS["stm32f103-bluepill"], null);
    const arm = generateBlockC(prog, armCtx);
    expect(arm.code).toContain("pulse_random_range");
    expect(arm.code).toContain("pulse_map_range");
    expect(arm.code).toContain("while (!(");

    const rvCtx = extractBoardBlockContext(BOARD_PRESETS["esp32-c3-supermini"], null);
    const rv = generateBlockC(prog, rvCtx);
    expect(rv.code).toContain("pulse_random_range");
    expect(rv.code).toContain("pulse_map_range");
    expect(rv.code).toContain("while (!(");
  });

  it("generates authentic GPIO bases for STM32C0/G0/L4/H7/WB presets", () => {
    const cases: Array<[string, string, string]> = [
      ["nucleo-c031c6", "C0", "0x50000000UL"],
      ["nucleo-g071rb", "G0", "0x50000000UL"],
      ["nucleo-l476rg", "L4", "0x48000000UL"],
      ["stm32h743-lab", "H7", "0x58020000UL"],
      ["p-nucleo-wb55", "WB", "0x48000000UL"],
    ];
    for (const [presetId, fam, expectedBase] of cases) {
      const ctx = extractBoardBlockContext(BOARD_PRESETS[presetId], null);
      expect(ctx.stm32Family).toBe(fam);
      const prog: BlockProgram = {
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "STM32 Modern GPIO",
        setup: [],
        loop: [
          {
            id: "led1",
            type: "led_array_bit",
            deviceId: ctx.ledArrays[0]?.id ?? "led",
            index: 0,
            on: true,
          },
        ],
      };
      const res = generateBlockC(prog, ctx);
      expect(res.code).toContain(expectedBase);
      expect(res.blockIdToLine.get("led1")).toBeGreaterThan(0);
    }
  });
});
