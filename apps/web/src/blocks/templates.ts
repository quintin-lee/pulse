import type { BoardBlockContext } from "./boardContext";
import { createBlockId } from "./treeOps";
import { BLOCK_PROGRAM_SCHEMA, type BlockProgram } from "./types";

export interface BlockTemplate {
  id: string;
  label: string;
  description: string;
  build: (ctx: BoardBlockContext) => BlockProgram;
}

export const BLOCK_TEMPLATES: ReadonlyArray<BlockTemplate> = [
  {
    id: "blink-marquee",
    label: "LED 流水灯",
    description: "循环移位点亮板载 LED（无 LED 阵列时翻转默认引脚）",
    build: (ctx) => {
      const led = ctx.ledArrays[0];
      if (led) {
        return {
          schema: BLOCK_PROGRAM_SCHEMA,
          name: "LED 流水灯",
          setup: [
            {
              id: createBlockId("t"),
              type: "var_set",
              name: "mask",
              value: { kind: "number", value: 1 },
            },
          ],
          loop: [
            {
              id: createBlockId("t"),
              type: "led_array_write",
              deviceId: led.id,
              mask: { kind: "var", name: "mask" },
            },
            { id: createBlockId("t"), type: "delay_ms", ms: 200 },
            {
              id: createBlockId("t"),
              type: "var_set",
              name: "mask",
              value: {
                kind: "binary",
                op: "<<",
                left: { kind: "var", name: "mask" },
                right: { kind: "number", value: 1 },
              },
            },
            {
              id: createBlockId("t"),
              type: "if_else",
              cond: {
                kind: "binary",
                op: "==",
                left: { kind: "var", name: "mask" },
                right: { kind: "number", value: 0 },
              },
              thenBody: [
                {
                  id: createBlockId("t"),
                  type: "var_set",
                  name: "mask",
                  value: { kind: "number", value: 1 },
                },
              ],
              elseBody: [],
            },
          ],
        };
      }
      return {
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "LED 闪烁",
        setup: [
          {
            id: createBlockId("t"),
            type: "pin_write",
            pin: ctx.defaultPin,
            level: 0,
          },
        ],
        loop: [
          { id: createBlockId("t"), type: "pin_toggle", pin: ctx.defaultPin },
          { id: createBlockId("t"), type: "delay_ms", ms: 250 },
        ],
      };
    },
  },
  {
    id: "button-led",
    label: "按键控灯与蜂鸣",
    description: "检测板卡首个按键状态，按下时点亮 LED 并鸣响蜂鸣器",
    build: (ctx) => {
      const btn = ctx.pushButtons[0];
      const led = ctx.ledArrays[0];
      const bz = ctx.buzzers[0];
      return {
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "按键控灯与蜂鸣",
        setup: [],
        loop: [
          {
            id: createBlockId("t"),
            type: "if_else",
            cond: btn
              ? { kind: "button_pressed", deviceId: btn.id, index: 0 }
              : {
                  kind: "unary",
                  op: "!",
                  operand: { kind: "pin_read", pin: ctx.defaultPin },
                },
            thenBody: [
              led
                ? {
                    id: createBlockId("t"),
                    type: "led_array_write",
                    deviceId: led.id,
                    mask: { kind: "number", value: 0xff, hex: true },
                  }
                : {
                    id: createBlockId("t"),
                    type: "pin_write",
                    pin: ctx.defaultPin,
                    level: 1,
                  },
              ...(bz
                ? [
                    {
                      id: createBlockId("t"),
                      type: "buzzer_beep" as const,
                      deviceId: bz.id,
                      freqHz: 1000,
                      durationMs: 80,
                    },
                  ]
                : []),
            ],
            elseBody: [
              led
                ? {
                    id: createBlockId("t"),
                    type: "led_array_write",
                    deviceId: led.id,
                    mask: { kind: "number", value: 0 },
                  }
                : {
                    id: createBlockId("t"),
                    type: "pin_write",
                    pin: ctx.defaultPin,
                    level: 0,
                  },
            ],
          },
          { id: createBlockId("t"), type: "delay_ms", ms: 40 },
        ],
      };
    },
  },
  {
    id: "uart-counter",
    label: "串口计数器",
    description: "初始化串口 9600 波特率并循环输出递增计数值",
    build: (ctx) => ({
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "串口计数器",
      setup: [
        { id: createBlockId("t"), type: "uart_init", baud: 9600 },
        {
          id: createBlockId("t"),
          type: "uart_print",
          text: "Pulse Blocks Ready",
          newline: true,
        },
        {
          id: createBlockId("t"),
          type: "var_set",
          name: "count",
          value: { kind: "number", value: 0 },
        },
      ],
      loop: [
        {
          id: createBlockId("t"),
          type: "uart_print_expr",
          label: "cnt=",
          value: { kind: "var", name: "count" },
          newline: true,
        },
        { id: createBlockId("t"), type: "pin_toggle", pin: ctx.defaultPin },
        { id: createBlockId("t"), type: "var_change", name: "count", delta: 1 },
        { id: createBlockId("t"), type: "delay_ms", ms: 300 },
      ],
    }),
  },
  {
    id: "lcd-banner",
    label: "LCD1602 欢迎屏",
    description: "在 LCD1602 显示欢迎标题并配合 LED 指示灯心跳",
    build: (ctx) => {
      const lcd = ctx.lcd1602s[0];
      const led = ctx.ledArrays[0];
      return {
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "LCD1602 欢迎屏",
        setup: [
          {
            id: createBlockId("t"),
            type: "lcd1602_print",
            deviceId: lcd?.id ?? "lcd",
            row: 0,
            col: 0,
            text: "Hello Pulse!",
          },
          {
            id: createBlockId("t"),
            type: "lcd1602_print",
            deviceId: lcd?.id ?? "lcd",
            row: 1,
            col: 0,
            text: "Blockly Ready",
          },
        ],
        loop: [
          led
            ? {
                id: createBlockId("t"),
                type: "led_array_bit",
                deviceId: led.id,
                index: 0,
                on: true,
              }
            : { id: createBlockId("t"), type: "pin_toggle", pin: ctx.defaultPin },
          { id: createBlockId("t"), type: "delay_ms", ms: 300 },
          ...(led
            ? [
                {
                  id: createBlockId("t"),
                  type: "led_array_bit" as const,
                  deviceId: led.id,
                  index: 0,
                  on: false,
                },
                { id: createBlockId("t"), type: "delay_ms" as const, ms: 300 },
              ]
            : []),
        ],
      };
    },
  },
  {
    id: "rgb-cycle",
    label: "RGB 三色循环",
    description: "依次切换红 / 绿 / 蓝三色灯光",
    build: (ctx) => {
      const rgbId = ctx.rgbLeds[0]?.id ?? "rgb";
      return {
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "RGB 三色循环",
        setup: [],
        loop: [
          { id: createBlockId("t"), type: "rgb_led_set", deviceId: rgbId, r: true, g: false, b: false },
          { id: createBlockId("t"), type: "delay_ms", ms: 250 },
          { id: createBlockId("t"), type: "rgb_led_set", deviceId: rgbId, r: false, g: true, b: false },
          { id: createBlockId("t"), type: "delay_ms", ms: 250 },
          { id: createBlockId("t"), type: "rgb_led_set", deviceId: rgbId, r: false, g: false, b: true },
          { id: createBlockId("t"), type: "delay_ms", ms: 250 },
        ],
      };
    },
  },
];
