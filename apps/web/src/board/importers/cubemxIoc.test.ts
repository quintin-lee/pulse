import { describe, expect, it } from "vitest";
import { validateBoardConfig } from "../schema";
import { importCubeMxIoc } from "./cubemxIoc";

describe("importCubeMxIoc", () => {
  it("imports STM32F103 BluePill .ioc with PC13-TAMPER-RTC, buttons, ADC and buses", () => {
    const ioc = `
#MicroXplorer Configuration settings
Mcu.Family=STM32F1
Mcu.UserName=STM32F103C8Tx
RCC.SYSCLKFreq_VALUE=72000000
PC13-TAMPER-RTC.Signal=GPIO_Output
PC13-TAMPER-RTC.GPIO_Label=LED_BUILTIN
PA0-WKUP.Signal=ADC1_IN0
PA0-WKUP.GPIO_Label=POT_V
PA1.Signal=GPIO_EXTI1
PA1.GPIO_Label=KEY0
PB6.Signal=I2C1_SCL
PB7.Signal=I2C1_SDA
PA9.Signal=USART1_TX
PA10.Signal=USART1_RX
PA5.Signal=SPI1_SCK
PA7.Signal=SPI1_MOSI
PA6.Signal=SPI1_MISO
PD0-OSC_IN.Signal=RCC_OSC_IN
`;
    const res = importCubeMxIoc(ioc, "bluepill.ioc");
    expect(res.summary.source).toBe("cubemx-ioc");
    expect(res.board.mcu.model).toBe("stm32f103c8t6");
    expect(res.board.mcu.clockHz).toBe(72_000_000);
    expect(res.board.devices.some((d) => d.type === "led-array" && d.pins.port === "PC")).toBe(true);
    expect(res.board.devices.some((d) => d.type === "push-buttons" && d.pins.buttons.includes("PA1"))).toBe(true);
    expect(res.board.devices.some((d) => d.type === "adc-pot" && d.pins.pin === "PA0")).toBe(true);
    expect(res.board.buses?.length).toBe(3);

    expect(() => validateBoardConfig(res.board)).not.toThrow();
  });

  it("imports STM32F407 .ioc and warns on unknown MCU/signal", () => {
    const ioc = `
Mcu.UserName=STM32F407ZET6
PF9.Signal=GPIO_Output
PF10.Signal=GPIO_Output
PE4.Signal=GPIO_Input
PE4.GPIO_Label=KEY0
PB1.Signal=TIM3_CH4
`;
    const res = importCubeMxIoc(ioc, "explorer.ioc");
    expect(res.board.mcu.model).toBe("stm32f407zet6");
    expect(res.board.mcu.clockHz).toBe(168_000_000);
    expect(res.warnings.some((w) => w.includes("TIM3_CH4"))).toBe(true);
    expect(() => validateBoardConfig(res.board)).not.toThrow();
  });

  it("maps STM32C0/G0/L4/H7/WB CubeMX MCU names accurately", () => {
    const cases: Array<[string, string, number]> = [
      ["STM32C031C6Tx", "stm32c031c6t6", 48_000_000],
      ["STM32G071RBTx", "stm32g071rbt6", 64_000_000],
      ["STM32L476RGTx", "stm32l476rgt6", 80_000_000],
      ["STM32H743VITx", "stm32h743vit6", 480_000_000],
      ["STM32WB55RGVx", "stm32wb55rgv6", 64_000_000],
    ];
    for (const [raw, model, clockHz] of cases) {
      const res = importCubeMxIoc(`Mcu.UserName=${raw}\nPA5.Signal=GPIO_Output\n`);
      expect(res.board.mcu.model).toBe(model);
      expect(res.board.mcu.clockHz).toBe(clockHz);
      expect(() => validateBoardConfig(res.board)).not.toThrow();
    }
  });
});
