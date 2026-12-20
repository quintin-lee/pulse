import { describe, expect, it } from "vitest";
import type { McuProfileInfo } from "../backend/index";
import { buildMultiArchPins, buildPinGroups, fallbackPinsForArch } from "./pinCatalog";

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
});
