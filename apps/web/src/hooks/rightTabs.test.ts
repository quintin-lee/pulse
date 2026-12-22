import { describe, expect, it } from "vitest";
import { buildRightTabItems, resolveAltTabTarget } from "./rightTabs";

describe("right tab shortcut model", () => {
  it("maps every pro tab to its actual order including ARM/WiFi extras", () => {
    const items = buildRightTabItems({
      uiMode: "pro",
      supportsWifi: true,
      supportsStm32Io: true,
    });
    expect(items.map((t) => t.id)).toEqual([
      "regs",
      "memory",
      "pinout",
      "blocks",
      "source",
      "uart",
      "wifi",
      "stm32-io",
      "help",
    ]);
    expect(items.map((t) => t.shortcut)).toEqual([
      "Alt+1",
      "Alt+2",
      "Alt+3",
      "Alt+4",
      "Alt+5",
      "Alt+6",
      "Alt+7",
      "Alt+8",
      "Alt+9",
    ]);
    expect(resolveAltTabTarget(items, "9")?.id).toBe("help");
    expect(resolveAltTabTarget(items, "10")).toBeNull();
    expect(resolveAltTabTarget(items, "0")).toBeNull();
  });

  it("uses the kids tab subset and labels for shortcuts", () => {
    const items = buildRightTabItems({
      uiMode: "kids",
      supportsWifi: true,
      supportsStm32Io: true,
    });
    expect(items.map((t) => `${t.label}:${t.shortcut}`)).toEqual([
      "积木:Alt+1",
      "查看代码:Alt+2",
      "串口:Alt+3",
      "说明:Alt+4",
    ]);
    expect(resolveAltTabTarget(items, "4")?.id).toBe("help");
  });
});
