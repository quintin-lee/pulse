import { describe, expect, it } from "vitest";
import {
  clearCustomSvdGroups,
  getCustomSvdSourceName,
  loadPeripheralGroupsForProfile,
  setCustomSvdGroups,
} from "../svdCatalog";
import { parseCmsisSvdXml } from "./svdXmlParser";

const SAMPLE_SVD = `<?xml version="1.0" encoding="utf-8"?>
<device schemaVersion="1.3">
  <name>STM32F407_MINI</name>
  <peripherals>
    <peripheral>
      <name>GPIOA</name>
      <baseAddress>0x40020000</baseAddress>
      <registers>
        <register>
          <name>MODER</name>
          <addressOffset>0x00</addressOffset>
          <description>GPIO port mode register</description>
          <fields>
            <field>
              <name>MODER0</name>
              <bitOffset>0</bitOffset>
              <bitWidth>2</bitWidth>
              <description>Port x pin 0</description>
            </field>
            <field>
              <name>MODER1</name>
              <lsb>2</lsb>
              <msb>3</msb>
              <description>Port x pin 1</description>
            </field>
            <field>
              <name>MODER15</name>
              <bitRange>[31:30]</bitRange>
              <description>Port x pin 15</description>
            </field>
          </fields>
        </register>
      </registers>
    </peripheral>
    <peripheral derivedFrom="GPIOA">
      <name>GPIOB</name>
      <baseAddress>0x40020400</baseAddress>
    </peripheral>
    <peripheral>
      <name>TIM2</name>
      <baseAddress>0x40000000</baseAddress>
      <registers>
        <register>
          <dim>4</dim>
          <dimIncrement>4</dimIncrement>
          <dimIndex>1-4</dimIndex>
          <name>CCR%s</name>
          <addressOffset>0x34</addressOffset>
          <description>Capture/Compare register %s</description>
        </register>
      </registers>
    </peripheral>
  </peripherals>
</device>`;

describe("parseCmsisSvdXml", () => {
  it("parses peripherals, derivedFrom inheritance, dim arrays, and all 3 bitfield encodings", () => {
    const res = parseCmsisSvdXml(SAMPLE_SVD);
    expect(res.deviceName).toBe("STM32F407_MINI");
    expect(res.warnings).toEqual([]);
    expect(res.groups.map((g) => g.name)).toEqual(["GPIOA", "GPIOB", "TIM2"]);

    const gpioa = res.groups[0];
    expect(gpioa.registers[0].addr).toBe(0x4002_0000);
    expect(gpioa.registers[0].fields).toEqual([
      { name: "MODER0", lsb: 0, width: 2, desc: "Port x pin 0" },
      { name: "MODER1", lsb: 2, width: 2, desc: "Port x pin 1" },
      { name: "MODER15", lsb: 30, width: 2, desc: "Port x pin 15" },
    ]);

    const gpiob = res.groups[1];
    expect(gpiob.baseAddr).toBe(0x4002_0400);
    expect(gpiob.registers[0].addr).toBe(0x4002_0400);

    const tim2 = res.groups[2];
    expect(tim2.registers.map((r) => [r.name, r.addr])).toEqual([
      ["CCR1", 0x4000_0034],
      ["CCR2", 0x4000_0038],
      ["CCR3", 0x4000_003c],
      ["CCR4", 0x4000_0040],
    ]);
  });

  it("overrides and restores custom SVD groups in svdCatalog", async () => {
    const parsed = parseCmsisSvdXml(SAMPLE_SVD);
    setCustomSvdGroups(parsed.groups, "STM32F407.svd");
    expect(getCustomSvdSourceName()).toBe("STM32F407.svd");
    const active = await loadPeripheralGroupsForProfile(null);
    expect(active.length).toBe(3);
    expect(active[0].name).toBe("GPIOA");

    clearCustomSvdGroups();
    expect(getCustomSvdSourceName()).toBeNull();
    expect(await loadPeripheralGroupsForProfile(null)).toEqual([]);
  });
});
