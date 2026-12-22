import type { UiMode } from "./storage";
import type { RightTab } from "./useWorkbenchLayout";

export interface RightTabItem {
  id: RightTab;
  label: string;
  paletteLabel: string;
  keywords: string;
  shortcut: string;
}

interface BuildRightTabItemsOptions {
  uiMode: UiMode;
  supportsWifi: boolean;
  supportsStm32Io: boolean;
}

const KIDS_TABS: ReadonlyArray<Omit<RightTabItem, "shortcut">> = [
  {
    id: "blocks",
    label: "积木",
    paletteLabel: "切换到图形化积木",
    keywords: "blocks visual scratch",
  },
  {
    id: "source",
    label: "查看代码",
    paletteLabel: "查看生成的 C 源码",
    keywords: "source code c debug",
  },
  {
    id: "uart",
    label: "串口",
    paletteLabel: "切换到串口终端",
    keywords: "uart serial terminal",
  },
  {
    id: "help",
    label: "说明",
    paletteLabel: "查看使用说明",
    keywords: "help docs shortcut",
  },
];

const PRO_BASE_TABS: ReadonlyArray<Omit<RightTabItem, "shortcut">> = [
  {
    id: "regs",
    label: "寄存器",
    paletteLabel: "切换到寄存器面板",
    keywords: "register sfr",
  },
  {
    id: "memory",
    label: "内存",
    paletteLabel: "切换到内存查看器",
    keywords: "memory xram iram sfr rom hex",
  },
  {
    id: "pinout",
    label: "芯片引脚",
    paletteLabel: "切换到芯片引脚",
    keywords: "pinout dip gpio",
  },
  {
    id: "blocks",
    label: "积木",
    paletteLabel: "切换到图形化积木",
    keywords: "blocks visual scratch",
  },
  {
    id: "source",
    label: "源码",
    paletteLabel: "切换到 C 源码调试",
    keywords: "source code c debug",
  },
  {
    id: "uart",
    label: "串口",
    paletteLabel: "切换到串口终端",
    keywords: "uart serial terminal",
  },
];

const WIFI_TAB: Omit<RightTabItem, "shortcut"> = {
  id: "wifi",
  label: "网络",
  paletteLabel: "切换到网络 (Wi-Fi)",
  keywords: "wifi network qemu",
};

const STM32_IO_TAB: Omit<RightTabItem, "shortcut"> = {
  id: "stm32-io",
  label: "外设后端",
  paletteLabel: "切换到 STM32 外设后端 (ETH/SDIO/USB/DCMI/时序)",
  keywords: "stm32 eth sdio usb dcmi timing",
};

const HELP_TAB: Omit<RightTabItem, "shortcut"> = {
  id: "help",
  label: "说明",
  paletteLabel: "查看使用说明",
  keywords: "help docs shortcut",
};

/** 按真实标签顺序生成右侧面板标签与 Alt+1..N 快捷键 */
export function buildRightTabItems({
  uiMode,
  supportsWifi,
  supportsStm32Io,
}: BuildRightTabItemsOptions): RightTabItem[] {
  const base: Array<Omit<RightTabItem, "shortcut">> =
    uiMode === "kids"
      ? KIDS_TABS.map((t) => ({ ...t }))
      : [
          ...PRO_BASE_TABS,
          ...(supportsWifi ? [WIFI_TAB] : []),
          ...(supportsStm32Io ? [STM32_IO_TAB] : []),
          HELP_TAB,
        ].map((t) => ({ ...t }));
  return base.map((tab, index) => ({
    ...tab,
    shortcut: `Alt+${index + 1}`,
  }));
}

export function resolveAltTabTarget(
  items: ReadonlyArray<RightTabItem>,
  key: string,
): RightTabItem | null {
  if (!/^[1-9]$/.test(key)) return null;
  return items[Number(key) - 1] ?? null;
}
