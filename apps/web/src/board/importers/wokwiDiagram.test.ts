import { describe, expect, it } from "vitest";
import { validateBoardConfig } from "../schema";
import { importWokwiDiagram, isWokwiDiagram } from "./wokwiDiagram";

describe("importWokwiDiagram", () => {
  it("1. maps ESP32-C3 LED via resistor + pushbutton", () => {
    const diag = {
      version: 1,
      parts: [
        { type: "board-esp32-c3-devkitm-1", id: "esp" },
        { type: "wokwi-resistor", id: "r1", attrs: { value: "220" } },
        { type: "wokwi-led", id: "led1", attrs: { color: "red" } },
        { type: "wokwi-pushbutton", id: "btn1" },
      ],
      connections: [
        ["esp:GPIO2", "r1:1"],
        ["r1:2", "led1:A"],
        ["led1:C", "esp:GND.1"],
        ["esp:GPIO9", "btn1:1.l"],
        ["btn1:2.l", "esp:GND.2"],
      ],
    };
    expect(isWokwiDiagram(diag)).toBe(true);
    const res = importWokwiDiagram(diag, "esp-led.json");
    expect(res.board.mcu.model).toBe("esp32-c3");
    expect(res.board.devices.some((d) => d.type === "push-buttons" && d.pins.buttons[0] === "GPIO9")).toBe(true);
    expect(res.board.devices.some((d) => d.type === "led-array")).toBe(true);
    expect(() => validateBoardConfig(res.board)).not.toThrow();
  });

  it("2. maps STM32 BluePill SSD1306 OLED + potentiometer", () => {
    const diag = {
      parts: [
        { type: "board-stm32-bluepill", id: "mcu" },
        { type: "wokwi-ssd1306", id: "oled" },
        { type: "wokwi-potentiometer", id: "pot1" },
      ],
      connections: [
        ["mcu:PB6", "oled:SCL"],
        ["mcu:PB7", "oled:SDA"],
        ["mcu:PA0", "pot1:SIG"],
      ],
    };
    const res = importWokwiDiagram(diag, "bluepill-oled.json");
    expect(res.board.mcu.model).toBe("stm32f103c8t6");
    expect(res.board.devices.some((d) => d.type === "oled-ssd1306" && d.pins.scl === "PB6")).toBe(true);
    expect(res.board.devices.some((d) => d.type === "adc-pot" && d.pins.pin === "PA0")).toBe(true);
    expect(res.board.buses?.some((b) => b.kind === "i2c")).toBe(true);
    expect(() => validateBoardConfig(res.board)).not.toThrow();
  });

  it("3. maps ESP32-C3 + ILI9341 TFT LCD", () => {
    const diag = {
      parts: [
        { type: "board-esp32-c3-devkitm-1", id: "esp" },
        { type: "wokwi-ili9341", id: "tft" },
      ],
      connections: [
        ["esp:GPIO4", "tft:SCK"],
        ["esp:GPIO6", "tft:MOSI"],
        ["esp:GPIO2", "tft:D/C"],
        ["esp:GPIO7", "tft:CS"],
      ],
    };
    const res = importWokwiDiagram(diag, "c3-tft.json");
    const tft = res.board.devices.find((d) => d.type === "tft-lcd");
    expect(tft?.type === "tft-lcd" && tft.pins.dc).toBe("GPIO2");
    expect(tft?.type === "tft-lcd" && tft.props?.controller).toBe("ili9341");
    expect(() => validateBoardConfig(res.board)).not.toThrow();
  });

  it("4. maps servo + neopixel + buzzer + red/yellow/green traffic light", () => {
    const diag = {
      parts: [
        { type: "board-esp32-c3-devkitm-1", id: "esp" },
        { type: "wokwi-servo", id: "srv" },
        { type: "wokwi-neopixel", id: "strip", attrs: { pixels: "12" } },
        { type: "wokwi-buzzer", id: "bz" },
        { type: "wokwi-led", id: "l1", attrs: { color: "red" } },
        { type: "wokwi-led", id: "l2", attrs: { color: "yellow" } },
        { type: "wokwi-led", id: "l3", attrs: { color: "green" } },
      ],
      connections: [
        ["esp:GPIO10", "srv:PWM"],
        ["esp:GPIO8", "strip:DIN"],
        ["esp:GPIO3", "bz:2"],
        ["esp:GPIO0", "l1:A"],
        ["esp:GPIO1", "l2:A"],
        ["esp:GPIO4", "l3:A"],
      ],
    };
    const res = importWokwiDiagram(diag, "maker.json");
    expect(res.board.devices.some((d) => d.type === "servo-sg90" && d.pins.pwm === "GPIO10")).toBe(true);
    expect(res.board.devices.some((d) => d.type === "ws2812-strip" && d.props?.count === 12)).toBe(true);
    expect(res.board.devices.some((d) => d.type === "buzzer")).toBe(true);
    expect(res.board.devices.some((d) => d.type === "traffic-light" && d.pins.red === "GPIO0")).toBe(true);
    expect(() => validateBoardConfig(res.board)).not.toThrow();
  });

  it("5. maps rotary encoder and warns on unsupported parts", () => {
    const diag = {
      parts: [
        { type: "board-esp32-c3-devkitm-1", id: "esp" },
        { type: "wokwi-ky-040", id: "enc" },
        { type: "wokwi-hx711", id: "scale" },
      ],
      connections: [
        ["esp:GPIO4", "enc:CLK"],
        ["esp:GPIO5", "enc:DT"],
        ["esp:GPIO6", "enc:SW"],
      ],
    };
    const res = importWokwiDiagram(diag, "enc.json");
    expect(res.board.devices.some((d) => d.type === "rotary-encoder" && d.pins.a === "GPIO4")).toBe(true);
    expect(res.warnings.some((w) => w.includes("wokwi-hx711"))).toBe(true);
    expect(() => validateBoardConfig(res.board)).not.toThrow();
  });

  it("6. maps modern STM32 Wokwi board IDs (C0/G0/L4/H7/WB)", () => {
    const cases: Array<[string, string, number]> = [
      ["board-st-nucleo-c031c6", "stm32c031c6t6", 48_000_000],
      ["board-st-nucleo-g071rb", "stm32g071rbt6", 64_000_000],
      ["board-st-nucleo-l476rg", "stm32l476rgt6", 80_000_000],
      ["board-stm32h743", "stm32h743vit6", 480_000_000],
      ["board-stm32wb55", "stm32wb55rgv6", 64_000_000],
    ];
    for (const [partType, model, clockHz] of cases) {
      const res = importWokwiDiagram({ parts: [{ type: partType, id: "mcu" }], connections: [] });
      expect(res.board.mcu.model).toBe(model);
      expect(res.board.mcu.clockHz).toBe(clockHz);
      expect(() => validateBoardConfig(res.board)).not.toThrow();
    }
  });
});
