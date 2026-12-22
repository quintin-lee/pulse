import { describe, expect, it } from "vitest";
import type { McuProfileInfo } from "../backend/mcu";
import { ARM_CAP } from "../backend/mcu";
import { getStm32PeripheralCaps, parsePluginStatusMap } from "./Stm32PeripheralsPanel";

function armProfile(family: string, caps: number): McuProfileInfo {
  return {
    id: family.toLowerCase(),
    name: family,
    vendor: "ST",
    arch: "arm-cm",
    family,
    description: "",
    defaultClockHz: 72_000_000,
    clockMode: "1T",
    cyclesPerMachine: 1,
    romSize: 128 * 1024,
    iramSize: 32 * 1024,
    xramSize: 0,
    hasExternalBus: false,
    portCount: 4,
    irqCount: 64,
    features: { arch: "arm-cm", hasFpu: false, hasDma: true, hasCcmRam: false, hasIwdg: true, caps },
    sfrs: [],
  };
}

describe("Stm32PeripheralsPanel helpers", () => {
  it("gates ETH, DCMI, SDIO, and USB capabilities by family and caps", () => {
    expect(getStm32PeripheralCaps(null)).toEqual({
      hasEth: false,
      hasDcmi: false,
      hasSdio: false,
      hasUsb: false,
    });
    expect(getStm32PeripheralCaps(armProfile("STM32F4", ARM_CAP.ETH | ARM_CAP.DCMI))).toEqual({
      hasEth: true,
      hasDcmi: true,
      hasSdio: true,
      hasUsb: true,
    });
    expect(getStm32PeripheralCaps(armProfile("STM32H7", ARM_CAP.ETH | ARM_CAP.DCMI))).toEqual({
      hasEth: true,
      hasDcmi: true,
      hasSdio: true,
      hasUsb: true,
    });
    expect(getStm32PeripheralCaps(armProfile("STM32C0", 0))).toEqual({
      hasEth: false,
      hasDcmi: false,
      hasSdio: false,
      hasUsb: false,
    });
    expect(getStm32PeripheralCaps(armProfile("STM32L4", 0))).toEqual({
      hasEth: false,
      hasDcmi: false,
      hasSdio: false,
      hasUsb: true,
    });
  });

  it("parses loaded plugin summaries safely", () => {
    expect(parsePluginStatusMap("not-json")).toEqual({});
    const parsed = parsePluginStatusMap(
      JSON.stringify([
        { id: "virtual-lan", kind: "eth", transport: "runtime", detail: "tx=2;rx=2" },
        { id: "mem-sdhc", kind: "sdio", transport: "runtime", detail: "size=1024KB" },
      ]),
    );
    expect(parsed.eth?.detail).toBe("tx=2;rx=2");
    expect(parsed.sdio?.id).toBe("mem-sdhc");
  });
});
