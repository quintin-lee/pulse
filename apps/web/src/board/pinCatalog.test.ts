import { describe, expect, it } from "vitest";
import type { McuProfileInfo } from "../backend/index";
import {
  buildMultiArchPins,
  buildPinGroups,
  fallbackPinsForArch,
  getArchPinChoices,
} from "./pinCatalog";

function makeProfile(overrides: Partial<McuProfileInfo>): McuProfileInfo {
  return {
    id: "test",
    name: "Test MCU",
    vendor: "Test",
    family: "Test",
    arch: "mcs51",
    runtimeEngine: "wasm",
    clockMode: "12T",
    cyclesPerMachine: 12,
    defaultClockHz: 11_059_200,
    romSize: 8192,
    ramSize: 256,
    flashBase: 0,
    sramBase: 0,
    pinCount: 40,
    portCount: 4,
    supportsWifi: false,
    sfrs: [],
    features: { kind: "mcs51" },
    ...overrides,
  } as McuProfileInfo;
}

describe("pinCatalog", () => {
  it("builds grouped pins for MCS-51, ARM Cortex-M, and ESP32", () => {
    const g51 = buildPinGroups(makeProfile({ arch: "mcs51", portCount: 4 }));
    expect(g51.map((g) => g.label)).toEqual(["P0", "P1", "P2", "P3"]);
    expect(g51[1].pins[0].id).toBe("P1.0");

    const gArm = buildPinGroups(makeProfile({ arch: "arm-cm", portCount: 3 }));
    expect(gArm.map((g) => g.label)).toEqual(["PA", "PB", "PC"]);
    expect(gArm[2].pins).toHaveLength(16);

    const gEsp = buildPinGroups(makeProfile({ arch: "riscv32", pinCount: 22 }));
    expect(gEsp.map((g) => g.label)).toEqual(["G0", "G8", "G16"]);
    expect(gEsp[2].pins[gEsp[2].pins.length - 1].id).toBe("GPIO21");
  });

  it("builds flat multi-arch pin layouts and fallback pins", () => {
    const arm = buildMultiArchPins(
      makeProfile({ arch: "arm-cm", family: "STM32F4", portCount: 9, pinCount: 144 }),
    );
    expect(arm.packageLabel).toBe("LQFP-144");
    expect(arm.pins).toHaveLength(144);
    expect(arm.banks[8]).toBe("PI");

    const esp = buildMultiArchPins(makeProfile({ arch: "riscv32", pinCount: 22 }));
    expect(esp.packageLabel).toBe("QFN-22");
    expect(esp.pins[21]).toEqual({ pinId: 21, name: "GPIO21", bankLabel: "GPIO16–21" });

    expect(fallbackPinsForArch("arm-cm")).toContain("PA0");
    expect(fallbackPinsForArch("riscv32")).toContain("GPIO2");
    expect(fallbackPinsForArch("mcs51")).toContain("P1.0");
  });

  it("returns architecture pin choices for board builder models", () => {
    const mcs = getArchPinChoices("stc89c52rc");
    expect(mcs.ports).toEqual(["P0", "P1", "P2", "P3"]);
    expect(mcs.pins).toHaveLength(32);
    expect(mcs.isArm).toBe(false);
    expect(mcs.isEsp).toBe(false);

    const f1 = getArchPinChoices("stm32f103c8t6");
    expect(f1.ports).toEqual(["PA", "PB", "PC"]);
    expect(f1.pins).toHaveLength(48);
    expect(f1.isArm).toBe(true);

    const f4 = getArchPinChoices("stm32f407zet6");
    expect(f4.ports).toHaveLength(9);
    expect(f4.pins).toHaveLength(144);
    expect(f4.isArm).toBe(true);

    expect(getArchPinChoices("stm32c031c6t6").ports).toEqual(["PA", "PB", "PC", "PD", "PE", "PF"]);
    expect(getArchPinChoices("stm32g071rbt6").ports).toEqual(["PA", "PB", "PC", "PD", "PE", "PF"]);
    expect(getArchPinChoices("stm32l476rgt6").ports).toHaveLength(8);
    expect(getArchPinChoices("stm32h743vit6").ports).toHaveLength(9);
    expect(getArchPinChoices("stm32wb55rgv6").ports).toEqual(["PA", "PB", "PC", "PD", "PE"]);

    expect(getArchPinChoices("esp32-c3").pins).toHaveLength(22);
    expect(getArchPinChoices("esp32-devkitc").pins).toHaveLength(40);
    expect(getArchPinChoices("esp32-s3-devkitc").pins).toHaveLength(49);
    expect(getArchPinChoices("esp32-c3").isEsp).toBe(true);
  });
});
