import type { BoardConfig } from "./schema";
import classicStc89c52 from "./classic-stc89c52.board.json";

export const BOARD_PRESETS: Record<string, BoardConfig> = {
  "minimal-led": {
    version: "1.0",
    id: "minimal-led",
    name: "极简流水灯 + 波形板",
    mcu: { model: "at89c51", clockHz: 11_059_200, clockMode: "12T" },
    canvas: { width: 560, height: 290 },
    devices: [
      { id: "led", type: "led-array", x: 16, y: 16, pins: { port: "P1" } },
      { id: "la", type: "logic-analyzer", x: 16, y: 88, pins: { port: "P1" }, props: { width: 528, height: 184 } },
    ],
  },
  "classic-stc89c52": classicStc89c52 as BoardConfig,
  "stc12-1t-lab": {
    version: "1.0",
    id: "stc12-1t-lab",
    name: "STC12 1T 高速实验板 (24MHz)",
    mcu: { model: "stc12c5a60s2", clockHz: 24_000_000, clockMode: "1T" },
    canvas: { width: 560, height: 390 },
    devices: [
      {
        id: "led",
        type: "led-array",
        x: 16,
        y: 16,
        pins: { port: "P1" },
        props: { activeLow: true, color: "#38bdf8" },
      },
      {
        id: "seg4",
        type: "seven-seg-4",
        x: 312,
        y: 16,
        pins: { segments: "P0", digits: "P2.0..3" },
        props: { segActiveHigh: true, digActiveLow: true },
      },
      {
        id: "lcd",
        type: "lcd1602",
        x: 16,
        y: 112,
        pins: { data: "P0", rs: "P2.6", rw: "P2.5", e: "P2.7" },
      },
      {
        id: "buttons",
        type: "push-buttons",
        x: 312,
        y: 120,
        pins: { buttons: ["P3.2", "P3.3", "P3.4", "P3.5"] },
        props: { labels: ["K1(INT0)", "K2(INT1)", "K3(T0)", "K4(T1)"], activeLow: true },
      },
      {
        id: "buzzer",
        type: "buzzer",
        x: 312,
        y: 184,
        pins: { pin: "P1.5" },
        props: { type: "passive", muted: true, maxFreq: 5000 },
      },
      {
        id: "la-p1",
        type: "logic-analyzer",
        x: 16,
        y: 238,
        pins: { port: "P1" },
        props: { width: 528, height: 136, windowCycles: 20000 },
      },
    ],
  },
  // 可继续在此注册更多预设，或通过拖拽导入 board.json 临时加载
};
