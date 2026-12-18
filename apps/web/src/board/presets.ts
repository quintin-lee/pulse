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
  // 可继续在此注册更多预设，或通过拖拽导入 board.json 临时加载
};
