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

  it("builds all 9 starter templates cleanly for classic 8051 board", () => {
    const ctx = extractBoardBlockContext(BOARD_PRESETS["stc12-1t-lab"], null);
    expect(BLOCK_TEMPLATES.length).toBe(11);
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
    expect(mcs.code).toContain("int16_t f_0");
    expect(mcs.code).toContain("<= 255; f_0 += 5");
    expect(mcs.code).toContain(">= 0; f_1 -= 1");
    expect(mcs.code).toContain("continue;");
    expect(mcs.code).toContain("break;");
    expect(mcs.code).toContain("pulse_lcd_print_u8(");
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
});
