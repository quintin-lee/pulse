import { describe, expect, it } from "vitest";
import { ARM_CAP, type McuProfileInfo } from "./mcu";
import {
  decodeBitField,
  formatFieldValue,
  loadPeripheralGroupsForProfile,
} from "./svdCatalog";

const F401_CAPS =
  ARM_CAP.TIM15_17 |
  ARM_CAP.SPI4 |
  ARM_CAP.SPI5 |
  ARM_CAP.I2C4 |
  ARM_CAP.I2C5 |
  ARM_CAP.USBPD |
  ARM_CAP.LSE |
  ARM_CAP.CSS;
const F411_CAPS = F401_CAPS;
const F407_CAPS =
  F401_CAPS |
  ARM_CAP.ETH |
  ARM_CAP.DCMI |
  ARM_CAP.CAN |
  ARM_CAP.RNG |
  ARM_CAP.OTG_HS |
  ARM_CAP.FSMC |
  ARM_CAP.P2P;

const C0_CAPS = ARM_CAP.LSE;
const G0_CAPS = ARM_CAP.LSE | ARM_CAP.CSS | ARM_CAP.USBPD | ARM_CAP.TIM15_17;
const L4_CAPS = ARM_CAP.RNG | ARM_CAP.CAN | ARM_CAP.LSE | ARM_CAP.CSS | ARM_CAP.TIM15_17;
const H7_CAPS =
  ARM_CAP.ETH |
  ARM_CAP.DCMI |
  ARM_CAP.CAN |
  ARM_CAP.RNG |
  ARM_CAP.OTG_HS |
  ARM_CAP.TIM15_17 |
  ARM_CAP.LSE |
  ARM_CAP.CSS;
const WB_CAPS = ARM_CAP.RNG | ARM_CAP.LSE | ARM_CAP.CSS | ARM_CAP.TIM15_17;

function stubProfile(
  arch: McuProfileInfo["arch"],
  family: string,
  caps = 0,
  id?: string,
): McuProfileInfo {
  return {
    id: id ?? family.toLowerCase(),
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
        ? {
            arch: "arm-cm",
            hasFpu:
              family === "STM32F4" ||
              family === "STM32L4" ||
              family === "STM32H7" ||
              family === "STM32WB",
            hasDma: true,
            hasCcmRam: family === "STM32F4" && (caps & ARM_CAP.P2P) !== 0,
            hasIwdg: true,
            caps,
          }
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

  it("validates register alignment, uniqueness, and field bounds across all families", async () => {
    expect(await loadPeripheralGroupsForProfile(stubProfile("mcs51", "8052"))).toEqual([]);

    for (const prof of [
      stubProfile("arm-cm", "STM32C0", C0_CAPS, "stm32c031c6t6"),
      stubProfile("arm-cm", "STM32F0", 0, "stm32f030"),
      stubProfile("arm-cm", "STM32G0", G0_CAPS, "stm32g071rbt6"),
      stubProfile("arm-cm", "STM32F1", ARM_CAP.LSE | ARM_CAP.CSS, "stm32f103c8t6"),
      stubProfile("arm-cm", "STM32F4", F401_CAPS, "stm32f401ccu6"),
      stubProfile("arm-cm", "STM32F4", F411_CAPS, "stm32f411ceu6"),
      stubProfile("arm-cm", "STM32F4", F407_CAPS, "stm32f407zet6"),
      stubProfile("arm-cm", "STM32L4", L4_CAPS, "stm32l476rgt6"),
      stubProfile("arm-cm", "STM32H7", H7_CAPS, "stm32h743vit6"),
      stubProfile("arm-cm", "STM32WB", WB_CAPS, "stm32wb55rgv6"),
      stubProfile("riscv32", "ESP32-C3"),
    ]) {
      const groups = await loadPeripheralGroupsForProfile(prof);
      expect(groups.length).toBeGreaterThanOrEqual(5);

      const seenIds = new Set<string>();
      for (const g of groups) {
        expect(seenIds.has(g.id), `${prof.id}: duplicate group id ${g.id}`).toBe(false);
        seenIds.add(g.id);
        expect(g.registers.length).toBeGreaterThan(0);

        const seenAddrs = new Set<number>();
        for (const r of g.registers) {
          expect(r.addr % 4).toBe(0);
          expect(seenAddrs.has(r.addr), `${prof.id}/${g.id}: duplicate addr ${r.addr}`).toBe(false);
          seenAddrs.add(r.addr);
          expect(r.fields.length).toBeGreaterThan(0);
          for (const f of r.fields) {
            expect(f.lsb).toBeGreaterThanOrEqual(0);
            expect(f.width).toBeGreaterThanOrEqual(1);
            expect(f.lsb + f.width).toBeLessThanOrEqual(32);
          }
        }
      }

      if (prof.id === "stm32f407zet6") {
        expect(groups.some((g) => g.id === "rcc_f4" && g.baseAddr === 0x4002_3800)).toBe(true);
        expect(groups.some((g) => g.id === "syscfg_f4" && g.baseAddr === 0x4001_3800)).toBe(true);
        expect(groups.some((g) => g.id === "exti_f4" && g.baseAddr === 0x4001_3c00)).toBe(true);
        expect(groups.some((g) => g.id === "usart1_f4" && g.baseAddr === 0x4001_1000)).toBe(true);
        expect(groups.some((g) => g.id === "adc1_f4" && g.baseAddr === 0x4001_2000)).toBe(true);
        expect(groups.some((g) => g.id === "scb_fpu_f4" && g.baseAddr === 0xe000_ed00)).toBe(true);
        expect(groups.some((g) => g.id === "tim1_f4" && g.baseAddr === 0x4001_0000)).toBe(true);
        expect(groups.some((g) => g.id === "dac_f4" && g.baseAddr === 0x4000_7400)).toBe(true);
        expect(groups.some((g) => g.id === "sdio_f4" && g.baseAddr === 0x4001_2c00)).toBe(true);
        expect(groups.some((g) => g.id === "usb_otg_fs_f4" && g.baseAddr === 0x5000_0000)).toBe(true);
        expect(groups.some((g) => g.id === "dbgmcu_f4" && g.baseAddr === 0xe004_2000)).toBe(true);
        expect(groups.some((g) => g.id === "flash_f4" && g.baseAddr === 0x4002_3c00)).toBe(true);
        expect(groups.some((g) => g.id === "core_debug_f4" && g.baseAddr === 0xe000_1000)).toBe(true);
        expect(groups.some((g) => g.id === "mpu_f4" && g.baseAddr === 0xe000_ed90)).toBe(true);
        expect(groups.some((g) => g.id === "pwr")).toBe(true);
        expect(groups.some((g) => g.id === "crc")).toBe(true);
        expect(groups.some((g) => g.id === "wwdg")).toBe(true);
        expect(groups.some((g) => g.id === "dma1")).toBe(false);
      } else if (prof.arch === "arm-cm" && prof.family === "STM32F0") {
        expect(
          groups.some((g) => g.id === "rcc_f0" && g.registers.some((r) => r.addr === 0x4002_1014)),
        ).toBe(true);
        expect(groups.some((g) => g.id === "i2c1_f0" && g.baseAddr === 0x4000_5400)).toBe(true);
        expect(groups.some((g) => g.id === "tim1_f0" && g.baseAddr === 0x4001_2c00)).toBe(true);
        expect(groups.some((g) => g.id === "dbgmcu_f0" && g.baseAddr === 0x4001_5800)).toBe(true);
        expect(groups.some((g) => g.id === "flash_f0" && g.baseAddr === 0x4002_2000)).toBe(true);
        expect(groups.some((g) => g.id === "dma1")).toBe(true);
      } else if (prof.arch === "arm-cm" && prof.family === "STM32F1") {
        expect(groups.some((g) => g.id === "tim1_f1" && g.baseAddr === 0x4001_2c00)).toBe(true);
        expect(groups.some((g) => g.id === "bkp_f1" && g.baseAddr === 0x4000_6c00)).toBe(true);
        expect(groups.some((g) => g.id === "can1_f1" && g.baseAddr === 0x4000_6400)).toBe(true);
        expect(groups.some((g) => g.id === "usb_f1" && g.baseAddr === 0x4000_5c00)).toBe(true);
        expect(groups.some((g) => g.id === "sdio_f1" && g.baseAddr === 0x4001_8000)).toBe(true);
      } else if (prof.arch === "riscv32") {
        expect(groups.some((g) => g.id === "spi2")).toBe(true);
        expect(groups.some((g) => g.id === "i2c0" && g.baseAddr === 0x6001_3000)).toBe(true);
        expect(groups.some((g) => g.id === "sar_adc" && g.baseAddr === 0x6004_0000)).toBe(true);
      }
    }
  });

  it("filters STM32F4 peripheral groups and DMA1 P2P registers by caps without cache leaks", async () => {
    const f407 = stubProfile("arm-cm", "STM32F4", F407_CAPS, "stm32f407zet6");
    const f401 = stubProfile("arm-cm", "STM32F4", F401_CAPS, "stm32f401ccu6");
    const f411 = stubProfile("arm-cm", "STM32F4", F411_CAPS, "stm32f411ceu6");

    const f407Groups = await loadPeripheralGroupsForProfile(f407);
    const f407Ids = new Set(f407Groups.map((g) => g.id));
    for (const id of [
      "eth_f4",
      "dcmi_f4",
      "can1_f4",
      "can2_f4",
      "rng_f4",
      "usb_otg_hs_f4",
      "fsmc_f4",
    ]) {
      expect(f407Ids.has(id), `F407 should include ${id}`).toBe(true);
    }
    const f407Dma1 = f407Groups.find((g) => g.id === "dma1_f4");
    expect(f407Dma1?.registers.some((r) => r.name === "P2PMD0" && r.addr === 0x4002_60d0)).toBe(
      true,
    );
    expect(f407Dma1?.registers.some((r) => r.name === "P2PMD1" && r.addr === 0x4002_60d4)).toBe(
      true,
    );

    for (const prof of [f401, f411]) {
      const groups = await loadPeripheralGroupsForProfile(prof);
      const ids = new Set(groups.map((g) => g.id));
      for (const excluded of [
        "eth_f4",
        "dcmi_f4",
        "can1_f4",
        "can2_f4",
        "rng_f4",
        "usb_otg_hs_f4",
        "fsmc_f4",
      ]) {
        expect(ids.has(excluded), `${prof.id} must omit ${excluded}`).toBe(false);
      }
      for (const kept of [
        "usb_otg_fs_f4",
        "sdio_f4",
        "tim15_f4",
        "tim16_f4",
        "tim17_f4",
        "spi4_f4",
        "spi5_f4",
        "i2c4_f4",
        "i2c5_f4",
        "usbpd_f4",
      ]) {
        expect(ids.has(kept), `${prof.id} should keep ${kept}`).toBe(true);
      }
      const dma1 = groups.find((g) => g.id === "dma1_f4");
      expect(dma1?.registers.some((r) => r.name === "P2PMD0" || r.name === "P2PMD1")).toBe(false);
    }

    // Re-load F407 after F401/F411 to ensure cache stores raw groups and re-filters per profile
    const f407Again = await loadPeripheralGroupsForProfile(f407);
    expect(f407Again.some((g) => g.id === "eth_f4")).toBe(true);
    expect(
      f407Again.find((g) => g.id === "dma1_f4")?.registers.some((r) => r.name === "P2PMD0"),
    ).toBe(true);

    // Verify F4 USB-PD offsets match backend periph/usbpd.rs
    const usbpd = f407Again.find((g) => g.id === "usbpd_f4");
    expect(usbpd?.registers.some((r) => r.name === "PDCNTL" && r.addr === 0x5005_0414)).toBe(true);
    expect(usbpd?.registers.some((r) => r.name === "IMR" && r.addr === 0x5005_0424)).toBe(true);

    // Verify F4 RCC BDCR/CSR and CSS bits
    const rcc = f407Again.find((g) => g.id === "rcc_f4");
    expect(rcc?.registers.some((r) => r.name === "BDCR" && r.addr === 0x4002_3870)).toBe(true);
    expect(rcc?.registers.some((r) => r.name === "CSR" && r.addr === 0x4002_3874)).toBe(true);
  });

  it("exposes rich backend-aligned SVD views and caps gating for modern STM32 families", async () => {
    const c0 = await loadPeripheralGroupsForProfile(stubProfile("arm-cm", "STM32C0", C0_CAPS));
    const g0 = await loadPeripheralGroupsForProfile(stubProfile("arm-cm", "STM32G0", G0_CAPS));
    const l4 = await loadPeripheralGroupsForProfile(stubProfile("arm-cm", "STM32L4", L4_CAPS));
    const h7 = await loadPeripheralGroupsForProfile(stubProfile("arm-cm", "STM32H7", H7_CAPS));
    const wb = await loadPeripheralGroupsForProfile(stubProfile("arm-cm", "STM32WB", WB_CAPS));

    for (const [name, list] of [
      ["C0", c0],
      ["G0", g0],
      ["L4", l4],
      ["H7", h7],
      ["WB", wb],
    ] as const) {
      expect(list.length, `${name} should have >= 25 groups`).toBeGreaterThanOrEqual(25);
    }

    // Backend-aligned register offsets
    const c0Exti = c0.find((g) => g.id === "exti_c0");
    expect(c0Exti?.registers.some((r) => r.name === "IMR" && r.addr === 0x4002_1800)).toBe(true);
    expect(c0Exti?.registers.some((r) => r.name === "PR" && r.addr === 0x4002_1814)).toBe(true);

    const g0Ucpd = g0.find((g) => g.id === "ucpd1_g0");
    expect(g0Ucpd?.registers.some((r) => r.name === "STS" && r.addr === 0x4000_a008)).toBe(true);
    expect(g0Ucpd?.registers.some((r) => r.name === "PDCNTL" && r.addr === 0x4000_a014)).toBe(true);
    expect(g0Ucpd?.registers.some((r) => r.name === "IMR" && r.addr === 0x4000_a024)).toBe(true);

    expect(l4.some((g) => g.id === "lpuart1_l4" && g.baseAddr === 0x4000_8000)).toBe(true);
    expect(l4.some((g) => g.id === "can1_l4" && g.baseAddr === 0x4000_6400)).toBe(true);
    expect(l4.some((g) => g.id === "quadspi_l4" && g.baseAddr === 0xa000_1000)).toBe(true);
    expect(l4.some((g) => g.id === "rng_l4" && g.baseAddr === 0x5006_0800)).toBe(true);

    const h7Rcc = h7.find((g) => g.id === "rcc_h7");
    expect(h7Rcc?.registers.some((r) => r.name === "PLLCFGR" && r.addr === 0x5802_4404)).toBe(true);
    expect(h7Rcc?.registers.some((r) => r.name === "CFGR" && r.addr === 0x5802_4408)).toBe(true);
    expect(h7.some((g) => g.id === "fdcan1_h7" && g.baseAddr === 0x4000_a000)).toBe(true);
    expect(h7.some((g) => g.id === "usb_otg_hs_h7" && g.baseAddr === 0x4004_0000)).toBe(true);
    expect(h7.some((g) => g.id === "usb_otg_fs_h7" && g.baseAddr === 0x4008_0000)).toBe(true);
    expect(h7.some((g) => g.id === "eth_h7" && g.baseAddr === 0x4002_8000)).toBe(true);
    expect(h7.some((g) => g.id === "dcmi_h7" && g.baseAddr === 0x4802_0000)).toBe(true);
    expect(h7.some((g) => g.id === "sdmmc1_h7" && g.baseAddr === 0x5200_7000)).toBe(true);

    expect(wb.some((g) => g.id === "ipcc_wb" && g.baseAddr === 0x5800_0c00)).toBe(true);
    expect(wb.some((g) => g.id === "hsem_wb" && g.baseAddr === 0x5800_1400)).toBe(true);
    expect(wb.some((g) => g.id === "rng_wb" && g.baseAddr === 0x5800_1000)).toBe(true);
    expect(wb.some((g) => g.id === "usb_wb" && g.baseAddr === 0x4000_6800)).toBe(true);

    // Zero-caps gating on modern families
    const g0Zero = await loadPeripheralGroupsForProfile(stubProfile("arm-cm", "STM32G0", 0));
    expect(g0Zero.some((g) => g.id === "ucpd1_g0")).toBe(false);
    expect(g0Zero.some((g) => g.id === "tim15_g0")).toBe(false);

    const l4Zero = await loadPeripheralGroupsForProfile(stubProfile("arm-cm", "STM32L4", 0));
    expect(l4Zero.some((g) => g.id === "rng_l4")).toBe(false);
    expect(l4Zero.some((g) => g.id === "can1_l4")).toBe(false);
    expect(l4Zero.some((g) => g.id === "tim15_l4")).toBe(false);

    const h7Zero = await loadPeripheralGroupsForProfile(stubProfile("arm-cm", "STM32H7", 0));
    expect(h7Zero.some((g) => g.id === "eth_h7")).toBe(false);
    expect(h7Zero.some((g) => g.id === "dcmi_h7")).toBe(false);
    expect(h7Zero.some((g) => g.id === "fdcan1_h7")).toBe(false);
    expect(h7Zero.some((g) => g.id === "rng_h7")).toBe(false);
    expect(h7Zero.some((g) => g.id === "usb_otg_hs_h7")).toBe(false);

    const wbZero = await loadPeripheralGroupsForProfile(stubProfile("arm-cm", "STM32WB", 0));
    expect(wbZero.some((g) => g.id === "rng_wb")).toBe(false);
    expect(wbZero.some((g) => g.id === "tim16_wb")).toBe(false);
  });
});
