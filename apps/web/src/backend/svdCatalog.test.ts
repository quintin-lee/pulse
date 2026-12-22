import { describe, expect, it } from "vitest";
import type { McuProfileInfo } from "./mcu";
import {
  decodeBitField,
  formatFieldValue,
  loadPeripheralGroupsForProfile,
} from "./svdCatalog";

function stubProfile(arch: McuProfileInfo["arch"], family: string): McuProfileInfo {
  return {
    id: family.toLowerCase(),
    name: family,
    vendor: "Test",
    arch,
    runtimeEngine: "rust-native",
    family,
    description: "",
    defaultClockHz: 48_000_000,
    clockMode: "1T",
    cyclesPerMachine: 1,
    flashBase: 0x0800_0000,
    ramBase: 0x2000_0000,
    romSize: 65536,
    iramSize: 8192,
    xramSize: 0,
    hasExternalBus: false,
    portCount: 3,
    pinCount: 48,
    irqCount: 32,
    supportsWifi: false,
    features:
      arch === "arm-cm"
        ? { arch: "arm-cm", hasFpu: family === "STM32F4", hasDma: true, hasCcmRam: family === "STM32F4", hasIwdg: true, caps: 0 }
        : arch === "riscv32"
          ? { arch: "riscv32", hasUsbJtag: true, hasLedc: true, hasSarAdc: true }
          : {
              arch: "mcs51",
              hasTimer2: true,
              hasUpperIram: true,
              hasAuxr: false,
              has1tTimers: false,
              hasWdt: false,
              hasDualDptr: false,
            },
    sfrs: [],
  };
}

describe("svdCatalog", () => {
  it("extracts unsigned bit fields including bit 31 and 32-bit full width", () => {
    const val = 0x8002_0401;
    expect(decodeBitField(val, 0, 1)).toBe(1);
    expect(decodeBitField(val, 10, 1)).toBe(1);
    expect(decodeBitField(val, 16, 4)).toBe(2);
    expect(decodeBitField(val, 31, 1)).toBe(1);
    expect(decodeBitField(val, 0, 32)).toBe(0x8002_0401);

    expect(formatFieldValue(1, 1)).toBe("1");
    expect(formatFieldValue(9, 4)).toBe("9");
    expect(formatFieldValue(0x2a, 16)).toBe("0x002A");
  });

  it("validates register alignment and field bounds across STM32F0, STM32F1, STM32F4, and ESP32-C3", async () => {
    expect(await loadPeripheralGroupsForProfile(stubProfile("mcs51", "8052"))).toEqual([]);

    for (const prof of [
      stubProfile("arm-cm", "STM32C0"),
      stubProfile("arm-cm", "STM32F0"),
      stubProfile("arm-cm", "STM32G0"),
      stubProfile("arm-cm", "STM32F1"),
      stubProfile("arm-cm", "STM32F4"),
      stubProfile("arm-cm", "STM32L4"),
      stubProfile("arm-cm", "STM32H7"),
      stubProfile("arm-cm", "STM32WB"),
      stubProfile("riscv32", "ESP32-C3"),
    ]) {
      const groups = await loadPeripheralGroupsForProfile(prof);
      expect(groups.length).toBeGreaterThanOrEqual(5);
      if (prof.arch === "arm-cm" && prof.family === "STM32F4") {
        expect(groups.some((g) => g.id === "rcc_f4" && g.baseAddr === 0x4002_3800)).toBe(true);
        expect(groups.some((g) => g.id === "syscfg_f4" && g.baseAddr === 0x4001_3800)).toBe(true);
        expect(groups.some((g) => g.id === "exti_f4" && g.baseAddr === 0x4001_3c00)).toBe(true);
        expect(groups.some((g) => g.id === "usart1_f4" && g.baseAddr === 0x4001_1000)).toBe(true);
        expect(groups.some((g) => g.id === "adc1_f4" && g.baseAddr === 0x4001_2000)).toBe(true);
        expect(groups.some((g) => g.id === "scb_fpu_f4" && g.baseAddr === 0xe000_ed00)).toBe(true);
        expect(groups.some((g) => g.id === "tim1_f4" && g.baseAddr === 0x4001_0000)).toBe(true);
        expect(groups.some((g) => g.id === "dac_f4" && g.baseAddr === 0x4000_7400)).toBe(true);
        expect(groups.some((g) => g.id === "rng_f4" && g.baseAddr === 0x5006_0800)).toBe(true);
        expect(groups.some((g) => g.id === "can1_f4" && g.baseAddr === 0x4000_6400)).toBe(true);
        expect(groups.some((g) => g.id === "fsmc_f4" && g.baseAddr === 0xa000_0000)).toBe(true);
        expect(groups.some((g) => g.id === "sdio_f4" && g.baseAddr === 0x4001_2c00)).toBe(true);
        expect(groups.some((g) => g.id === "usb_otg_fs_f4" && g.baseAddr === 0x5000_0000)).toBe(true);
        expect(groups.some((g) => g.id === "eth_f4" && g.baseAddr === 0x4002_8000)).toBe(true);
        expect(groups.some((g) => g.id === "dcmi_f4" && g.baseAddr === 0x5005_0000)).toBe(true);
        expect(groups.some((g) => g.id === "dbgmcu_f4" && g.baseAddr === 0xe004_2000)).toBe(true);
        expect(groups.some((g) => g.id === "flash_f4" && g.baseAddr === 0x4002_3c00)).toBe(true);
        expect(groups.some((g) => g.id === "core_debug_f4" && g.baseAddr === 0xe000_1000)).toBe(true);
        expect(groups.some((g) => g.id === "mpu_f4" && g.baseAddr === 0xe000_ed90)).toBe(true);
        expect(groups.some((g) => g.id === "dma1_f4" && g.baseAddr === 0x4002_6000)).toBe(true);
        expect(groups.some((g) => g.id === "pwr")).toBe(true);
        expect(groups.some((g) => g.id === "crc")).toBe(true);
        expect(groups.some((g) => g.id === "wwdg")).toBe(true);
        expect(groups.some((g) => g.id === "dma1")).toBe(false);
        expect(groups.some((g) => g.id === "tim15_f4" && g.baseAddr === 0x4000_6c00)).toBe(true);
        expect(groups.some((g) => g.id === "usbpd_f4" && g.baseAddr === 0x5005_0400)).toBe(true);
      } else if (prof.arch === "arm-cm" && prof.family === "STM32C0") {
        expect(groups.some((g) => g.id === "gpioa_c0" && g.baseAddr === 0x5000_0000)).toBe(true);
        expect(groups.some((g) => g.id === "exti_c0" && g.baseAddr === 0x4002_1800)).toBe(true);
      } else if (prof.arch === "arm-cm" && prof.family === "STM32G0") {
        expect(groups.some((g) => g.id === "ucpd1_g0" && g.baseAddr === 0x4000_a000)).toBe(true);
        expect(groups.some((g) => g.id === "tim15_g0" && g.baseAddr === 0x4001_4000)).toBe(true);
      } else if (prof.arch === "arm-cm" && prof.family === "STM32L4") {
        expect(groups.some((g) => g.id === "lpuart1_l4" && g.baseAddr === 0x4000_8000)).toBe(true);
        expect(groups.some((g) => g.id === "rng_l4" && g.baseAddr === 0x5006_0800)).toBe(true);
      } else if (prof.arch === "arm-cm" && prof.family === "STM32H7") {
        expect(groups.some((g) => g.id === "eth_h7" && g.baseAddr === 0x4002_8000)).toBe(true);
        expect(groups.some((g) => g.id === "dcmi_h7" && g.baseAddr === 0x4802_0000)).toBe(true);
        expect(groups.some((g) => g.id === "sdmmc1_h7" && g.baseAddr === 0x5200_7000)).toBe(true);
      } else if (prof.arch === "arm-cm" && prof.family === "STM32WB") {
        expect(groups.some((g) => g.id === "ipcc_wb" && g.baseAddr === 0x5800_0c00)).toBe(true);
        expect(groups.some((g) => g.id === "hsem_wb" && g.baseAddr === 0x5800_1400)).toBe(true);
      } else if (prof.arch === "arm-cm" && prof.family === "STM32F0") {
        expect(groups.some((g) => g.id === "rcc_f0" && g.registers.some((r) => r.addr === 0x4002_1014))).toBe(true);
        expect(groups.some((g) => g.id === "i2c1_f0" && g.baseAddr === 0x4000_5400)).toBe(true);
        expect(groups.some((g) => g.id === "tim1_f0" && g.baseAddr === 0x4001_2c00)).toBe(true);
        expect(groups.some((g) => g.id === "dbgmcu_f0" && g.baseAddr === 0x4001_5800)).toBe(true);
        expect(groups.some((g) => g.id === "flash_f0" && g.baseAddr === 0x4002_2000)).toBe(true);
        expect(groups.some((g) => g.id === "pwr")).toBe(true);
        expect(groups.some((g) => g.id === "crc")).toBe(true);
        expect(groups.some((g) => g.id === "wwdg")).toBe(true);
        expect(groups.some((g) => g.id === "dma1")).toBe(true);
        expect(groups.some((g) => g.id === "iwdg")).toBe(true);
      } else if (prof.arch === "arm-cm") {
        expect(groups.some((g) => g.id === "tim1_f1" && g.baseAddr === 0x4001_2c00)).toBe(true);
        expect(groups.some((g) => g.id === "bkp_f1" && g.baseAddr === 0x4000_6c00)).toBe(true);
        expect(groups.some((g) => g.id === "can1_f1" && g.baseAddr === 0x4000_6400)).toBe(true);
        expect(groups.some((g) => g.id === "usb_f1" && g.baseAddr === 0x4000_5c00)).toBe(true);
        expect(groups.some((g) => g.id === "sdio_f1" && g.baseAddr === 0x4001_8000)).toBe(true);
        expect(groups.some((g) => g.id === "dbgmcu_f1" && g.baseAddr === 0xe004_2000)).toBe(true);
        expect(groups.some((g) => g.id === "flash_f1" && g.baseAddr === 0x4002_2000)).toBe(true);
        expect(groups.some((g) => g.id === "core_debug_f1" && g.baseAddr === 0xe000_1000)).toBe(true);
        expect(groups.some((g) => g.id === "pwr")).toBe(true);
        expect(groups.some((g) => g.id === "crc")).toBe(true);
        expect(groups.some((g) => g.id === "wwdg")).toBe(true);
        expect(groups.some((g) => g.id === "dma1")).toBe(true);
        expect(groups.some((g) => g.id === "iwdg")).toBe(true);
      } else if (prof.arch === "riscv32") {
        expect(groups.some((g) => g.id === "spi2")).toBe(true);
        expect(groups.some((g) => g.id === "i2c0" && g.baseAddr === 0x6001_3000)).toBe(true);
        expect(groups.some((g) => g.id === "sar_adc" && g.baseAddr === 0x6004_0000)).toBe(true);
      }
      for (const g of groups) {
        expect(g.registers.length).toBeGreaterThan(0);
        for (const r of g.registers) {
          expect(r.addr % 4).toBe(0);
          expect(r.fields.length).toBeGreaterThan(0);
          for (const f of r.fields) {
            expect(f.lsb).toBeGreaterThanOrEqual(0);
            expect(f.width).toBeGreaterThanOrEqual(1);
            expect(f.lsb + f.width).toBeLessThanOrEqual(32);
          }
        }
      }
    }
  });
});
