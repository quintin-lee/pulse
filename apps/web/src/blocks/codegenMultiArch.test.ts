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

  it("builds all 5 starter templates cleanly for classic 8051 board", () => {
    const ctx = extractBoardBlockContext(BOARD_PRESETS["stc12-1t-lab"], null);
    for (const tpl of BLOCK_TEMPLATES) {
      const prog = tpl.build(ctx);
      const res = generateBlockC(prog, ctx);
      expect(res.code).toContain("void main(void)");
      expect(res.lineToBlockId.size).toBeGreaterThan(0);
    }
  });
});
