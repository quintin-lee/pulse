import type { BoardBlockContext } from "./boardContext";
import { createBlockId } from "./treeOps";
import { BLOCK_PROGRAM_SCHEMA, MATRIX_ICON_PRESETS, type BlockProgram } from "./types";

export interface BlockTemplate {
  id: string;
  label: string;
  description: string;
  recommended?: (ctx: BoardBlockContext) => boolean;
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
    recommended: (ctx) => ctx.lcd1602s.length > 0,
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
    recommended: (ctx) => ctx.rgbLeds.length > 0,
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
  {
    id: "uart-echo",
    label: "串口接收回显",
    description: "检测串口接收标志，读取字节后打印 rx=<字节值> 并翻转指示灯",
    build: (ctx) => ({
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "串口接收回显",
      setup: [
        { id: createBlockId("t"), type: "uart_init", baud: 9600 },
        { id: createBlockId("t"), type: "uart_print", text: "Echo Ready", newline: true },
        { id: createBlockId("t"), type: "var_set", name: "ch", value: { kind: "number", value: 0 } },
      ],
      loop: [
        {
          id: createBlockId("t"),
          type: "if_else",
          cond: { kind: "uart_available" },
          thenBody: [
            { id: createBlockId("t"), type: "var_set", name: "ch", value: { kind: "uart_read" } },
            { id: createBlockId("t"), type: "pin_toggle", pin: ctx.defaultPin },
            {
              id: createBlockId("t"),
              type: "uart_print_expr",
              label: "rx=",
              value: { kind: "var", name: "ch" },
              newline: true,
            },
          ],
          elseBody: [],
        },
      ],
    }),
  },
  {
    id: "motor-demo",
    label: "电机与 74HC595",
    description: "适配电机/点阵实验板：驱动步进电机正反转、直流电机或 74HC595 移位输出",
    recommended: (ctx) =>
      ctx.steppers.length > 0 || ctx.dcMotors.length > 0 || ctx.shift595s.length > 0,
    build: (ctx) => {
      const hasStepper = ctx.steppers.length > 0;
      const hasMotor = ctx.dcMotors.length > 0;
      const has595 = ctx.shift595s.length > 0;
      return {
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "电机与 74HC595",
        setup: has595
          ? [{ id: createBlockId("t"), type: "var_set", name: "pat", value: { kind: "number", value: 0x01, hex: true } }]
          : [],
        loop: [
          ...(hasStepper
            ? [
                {
                  id: createBlockId("t"),
                  type: "stepper_step" as const,
                  deviceId: ctx.steppers[0].id,
                  steps: 8,
                  dir: "cw" as const,
                  delayMs: 5,
                },
                {
                  id: createBlockId("t"),
                  type: "stepper_step" as const,
                  deviceId: ctx.steppers[0].id,
                  steps: 8,
                  dir: "ccw" as const,
                  delayMs: 5,
                },
              ]
            : []),
          ...(hasMotor
            ? [
                {
                  id: createBlockId("t"),
                  type: "dc_motor_set" as const,
                  deviceId: ctx.dcMotors[0].id,
                  on: true,
                  forward: true,
                },
                { id: createBlockId("t"), type: "delay_ms" as const, ms: 200 },
                {
                  id: createBlockId("t"),
                  type: "dc_motor_set" as const,
                  deviceId: ctx.dcMotors[0].id,
                  on: false,
                  forward: true,
                },
              ]
            : []),
          ...(has595
            ? [
                {
                  id: createBlockId("t"),
                  type: "shift595_write" as const,
                  deviceId: ctx.shift595s[0].id,
                  value: { kind: "var" as const, name: "pat" },
                },
                { id: createBlockId("t"), type: "delay_ms" as const, ms: 120 },
                {
                  id: createBlockId("t"),
                  type: "var_set" as const,
                  name: "pat",
                  value: {
                    kind: "binary" as const,
                    op: "<<" as const,
                    left: { kind: "var" as const, name: "pat" },
                    right: { kind: "number" as const, value: 1 },
                  },
                },
                {
                  id: createBlockId("t"),
                  type: "if_else" as const,
                  cond: {
                    kind: "binary" as const,
                    op: "==" as const,
                    left: { kind: "var" as const, name: "pat" },
                    right: { kind: "number" as const, value: 0 },
                  },
                  thenBody: [
                    {
                      id: createBlockId("t"),
                      type: "var_set" as const,
                      name: "pat",
                      value: { kind: "number" as const, value: 1 },
                    },
                  ],
                  elseBody: [],
                },
              ]
            : []),
          ...(!hasStepper && !hasMotor && !has595
            ? [
                { id: createBlockId("t"), type: "pin_toggle" as const, pin: ctx.defaultPin },
                { id: createBlockId("t"), type: "delay_ms" as const, ms: 200 },
              ]
            : []),
        ],
      };
    },
  },
  {
    id: "subroutine-demo",
    label: "子程序调用演示",
    description: "定义 blink_twice 子程序并在主循环调用，同时串口输出 count * 2",
    build: (ctx) => {
      const fnName = "blink_twice";
      return {
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "子程序调用演示",
        functions: [
          {
            id: createBlockId("fn"),
            name: fnName,
            body: [
              {
                id: createBlockId("t"),
                type: "repeat",
                times: 2,
                body: [
                  { id: createBlockId("t"), type: "pin_toggle", pin: ctx.defaultPin },
                  { id: createBlockId("t"), type: "delay_ms", ms: 80 },
                ],
              },
            ],
          },
        ],
        setup: [
          { id: createBlockId("t"), type: "uart_init", baud: 9600 },
          { id: createBlockId("t"), type: "uart_print", text: "Subroutine Demo", newline: true },
          { id: createBlockId("t"), type: "var_set", name: "count", value: { kind: "number", value: 1 } },
        ],
        loop: [
          { id: createBlockId("t"), type: "call_func", funcName: fnName },
          {
            id: createBlockId("t"),
            type: "uart_print_expr",
            label: "dbl=",
            value: {
              kind: "binary",
              op: "*",
              left: { kind: "var", name: "count" },
              right: { kind: "number", value: 2 },
            },
            newline: true,
          },
          { id: createBlockId("t"), type: "var_change", name: "count", delta: 1 },
        ],
      };
    },
  },
  {
    id: "keypad-display",
    label: "矩阵键盘扫描显示",
    description: "扫描 4×4 矩阵键盘，按键按下时打印键值并更新数码管或 LED",
    recommended: (ctx) => ctx.matrixKeypads.length > 0,
    build: (ctx) => {
      const kpId = ctx.matrixKeypads[0]?.id ?? "keypad";
      const segId = ctx.sevenSegs[0]?.id;
      const ledId = ctx.ledArrays[0]?.id;
      return {
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "矩阵键盘扫描显示",
        setup: [
          { id: createBlockId("t"), type: "uart_init", baud: 9600 },
          { id: createBlockId("t"), type: "uart_print", text: "Keypad Ready", newline: true },
          { id: createBlockId("t"), type: "var_set", name: "key", value: { kind: "number", value: 0 } },
        ],
        loop: [
          {
            id: createBlockId("t"),
            type: "var_set",
            name: "key",
            value: { kind: "keypad_scan", deviceId: kpId },
          },
          {
            id: createBlockId("t"),
            type: "if_else",
            cond: {
              kind: "binary",
              op: "!=",
              left: { kind: "var", name: "key" },
              right: { kind: "number", value: 0 },
            },
            thenBody: [
              {
                id: createBlockId("t"),
                type: "uart_print_expr",
                label: "key=",
                value: { kind: "var", name: "key" },
                newline: true,
              },
              ...(segId
                ? [{ id: createBlockId("t"), type: "seven_seg_show" as const, deviceId: segId, value: { kind: "var" as const, name: "key" } }]
                : ledId
                  ? [{ id: createBlockId("t"), type: "led_array_write" as const, deviceId: ledId, mask: { kind: "var" as const, name: "key" } }]
                  : []),
              { id: createBlockId("t"), type: "delay_ms", ms: 120 },
            ],
            elseBody: [],
          },
        ],
      };
    },
  },
  {
    id: "ds18b20-lcd",
    label: "温度计 (DS18B20 + LCD)",
    description: "通过 1-Wire 读取 DS18B20 温度并显示到 LCD1602 与串口，超温点亮 LED",
    recommended: (ctx) => ctx.ds18b20s.length > 0,
    build: (ctx) => {
      const dsId = ctx.ds18b20s[0]?.id ?? "ds18b20";
      const lcdId = ctx.lcd1602s[0]?.id ?? "lcd";
      const ledId = ctx.ledArrays[0]?.id;
      return {
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "温度计 (DS18B20 + LCD)",
        setup: [
          { id: createBlockId("t"), type: "uart_init", baud: 9600 },
          { id: createBlockId("t"), type: "uart_print", text: "DS18B20 Ready", newline: true },
          {
            id: createBlockId("t"),
            type: "lcd1602_print",
            deviceId: lcdId,
            row: 0,
            col: 0,
            text: "Thermometer",
          },
          { id: createBlockId("t"), type: "var_set", name: "temp", value: { kind: "number", value: 0 } },
        ],
        loop: [
          {
            id: createBlockId("t"),
            type: "var_set",
            name: "temp",
            value: { kind: "ds18b20_read_c", deviceId: dsId },
          },
          {
            id: createBlockId("t"),
            type: "lcd1602_print_expr",
            deviceId: lcdId,
            row: 1,
            col: 0,
            label: "Temp:",
            value: { kind: "var", name: "temp" },
          },
          {
            id: createBlockId("t"),
            type: "uart_print_expr",
            label: "T=",
            value: { kind: "var", name: "temp" },
            newline: true,
          },
          ...(ledId
            ? [
                {
                  id: createBlockId("t"),
                  type: "if_else" as const,
                  cond: {
                    kind: "binary" as const,
                    op: ">=" as const,
                    left: { kind: "var" as const, name: "temp" },
                    right: { kind: "number" as const, value: 30 },
                  },
                  thenBody: [
                    {
                      id: createBlockId("t"),
                      type: "led_array_write" as const,
                      deviceId: ledId,
                      mask: { kind: "number" as const, value: 0xff, hex: true },
                    },
                  ],
                  elseBody: [
                    {
                      id: createBlockId("t"),
                      type: "led_array_write" as const,
                      deviceId: ledId,
                      mask: { kind: "number" as const, value: 0 },
                    },
                  ],
                },
              ]
            : []),
          { id: createBlockId("t"), type: "delay_ms", ms: 500 },
        ],
      };
    },
  },
  {
    id: "eeprom-counter",
    label: "EEPROM 开机计数 (AT24C02)",
    description: "从 AT24C02 0x00 地址读取开机次数，自增写回并通过 LCD/串口输出",
    recommended: (ctx) => ctx.at24c02s.length > 0,
    build: (ctx) => {
      const eeId = ctx.at24c02s[0]?.id ?? "eeprom";
      const lcdId = ctx.lcd1602s[0]?.id ?? "lcd";
      const ledId = ctx.ledArrays[0]?.id;
      return {
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "EEPROM 开机计数 (AT24C02)",
        setup: [
          { id: createBlockId("t"), type: "uart_init", baud: 9600 },
          {
            id: createBlockId("t"),
            type: "var_set",
            name: "boots",
            value: {
              kind: "at24c02_read",
              deviceId: eeId,
              addr: { kind: "number", value: 0, hex: true },
            },
          },
          {
            id: createBlockId("t"),
            type: "if_else",
            cond: {
              kind: "binary",
              op: "==",
              left: { kind: "var", name: "boots" },
              right: { kind: "number", value: 0xff, hex: true },
            },
            thenBody: [
              {
                id: createBlockId("t"),
                type: "var_set",
                name: "boots",
                value: { kind: "number", value: 0 },
              },
            ],
            elseBody: [],
          },
          { id: createBlockId("t"), type: "var_change", name: "boots", delta: 1 },
          {
            id: createBlockId("t"),
            type: "at24c02_write",
            deviceId: eeId,
            addr: { kind: "number", value: 0, hex: true },
            value: { kind: "var", name: "boots" },
          },
          {
            id: createBlockId("t"),
            type: "lcd1602_print_expr",
            deviceId: lcdId,
            row: 0,
            col: 0,
            label: "Boot:",
            value: { kind: "var", name: "boots" },
          },
          {
            id: createBlockId("t"),
            type: "uart_print_expr",
            label: "BOOT=",
            value: { kind: "var", name: "boots" },
            newline: true,
          },
        ],
        loop: [
          {
            id: createBlockId("t"),
            type: "for_range",
            varName: "i",
            from: 0,
            to: 7,
            step: 1,
            body: [
              ledId
                ? {
                    id: createBlockId("t"),
                    type: "led_array_write",
                    deviceId: ledId,
                    mask: {
                      kind: "binary",
                      op: "<<",
                      left: { kind: "number", value: 1 },
                      right: { kind: "var", name: "i" },
                    },
                  }
                : { id: createBlockId("t"), type: "pin_toggle", pin: ctx.defaultPin },
              { id: createBlockId("t"), type: "delay_ms", ms: 120 },
            ],
          },
        ],
      };
    },
  },
  {
    id: "ds1302-clock",
    label: "实时时钟 (DS1302 + LCD)",
    description: "初始化 DS1302 时间并循环读取时/分/秒输出到串口与 LCD1602",
    recommended: (ctx) => ctx.ds1302s.length > 0,
    build: (ctx) => {
      const rtcId = ctx.ds1302s[0]?.id ?? "ds1302";
      const lcdId = ctx.lcd1602s[0]?.id;
      return {
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "实时时钟 (DS1302 + LCD)",
        setup: [
          { id: createBlockId("t"), type: "uart_init", baud: 9600 },
          {
            id: createBlockId("t"),
            type: "ds1302_set_time",
            deviceId: rtcId,
            hour: { kind: "number", value: 18 },
            minute: { kind: "number", value: 30 },
            second: { kind: "number", value: 0 },
          },
          ...(lcdId
            ? [
                { id: createBlockId("t"), type: "lcd1602_clear" as const, deviceId: lcdId },
                { id: createBlockId("t"), type: "lcd1602_print" as const, deviceId: lcdId, row: 0 as const, col: 0, text: "DS1302 Clock" },
              ]
            : []),
          { id: createBlockId("t"), type: "uart_print", text: "DS1302 Ready", newline: true },
        ],
        loop: [
          { id: createBlockId("t"), type: "var_set", name: "hh", value: { kind: "ds1302_read", deviceId: rtcId, field: "hour" } },
          { id: createBlockId("t"), type: "var_set", name: "mm", value: { kind: "ds1302_read", deviceId: rtcId, field: "minute" } },
          { id: createBlockId("t"), type: "var_set", name: "ss", value: { kind: "ds1302_read", deviceId: rtcId, field: "second" } },
          { id: createBlockId("t"), type: "uart_print_expr", label: "TIME=", value: { kind: "var", name: "hh" }, newline: false },
          { id: createBlockId("t"), type: "uart_print_expr", label: ":", value: { kind: "var", name: "mm" }, newline: false },
          { id: createBlockId("t"), type: "uart_print_expr", label: ":", value: { kind: "var", name: "ss" }, newline: true },
          ...(lcdId
            ? [
                { id: createBlockId("t"), type: "lcd1602_print_expr" as const, deviceId: lcdId, row: 1 as const, col: 0, label: "S=", value: { kind: "var" as const, name: "ss" } },
              ]
            : []),
          { id: createBlockId("t"), type: "pin_toggle", pin: ctx.defaultPin },
          { id: createBlockId("t"), type: "delay_ms", ms: 200 },
        ],
      };
    },
  },
  {
    id: "rotary-stepper",
    label: "旋钮控步进电机 (编码器 + 步进)",
    description: "读取 EC11 编码器旋转方向驱动步进电机正反转，按压旋钮打印状态",
    recommended: (ctx) => ctx.rotaryEncoders.length > 0,
    build: (ctx) => {
      const encId = ctx.rotaryEncoders[0]?.id ?? "encoder";
      const stepId = ctx.steppers[0]?.id;
      const rgbId = ctx.rgbLeds[0]?.id;
      return {
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "旋钮控步进电机 (编码器 + 步进)",
        setup: [
          { id: createBlockId("t"), type: "uart_init", baud: 9600 },
          { id: createBlockId("t"), type: "uart_print", text: "Encoder Ready", newline: true },
          { id: createBlockId("t"), type: "var_set", name: "pos", value: { kind: "number", value: 0 } },
        ],
        loop: [
          { id: createBlockId("t"), type: "var_set", name: "dir", value: { kind: "encoder_step", deviceId: encId } },
          {
            id: createBlockId("t"),
            type: "if_else",
            cond: { kind: "binary", op: "==", left: { kind: "var", name: "dir" }, right: { kind: "number", value: 1 } },
            thenBody: [
              { id: createBlockId("t"), type: "var_change", name: "pos", delta: 1 },
              ...(stepId
                ? [{ id: createBlockId("t"), type: "stepper_step" as const, deviceId: stepId, steps: 4, dir: "cw" as const, delayMs: 20 }]
                : []),
              { id: createBlockId("t"), type: "uart_print_expr", label: "CW=", value: { kind: "var", name: "pos" }, newline: true },
            ],
            elseBody: [
              {
                id: createBlockId("t"),
                type: "if_else",
                cond: { kind: "binary", op: "==", left: { kind: "var", name: "dir" }, right: { kind: "number", value: 2 } },
                thenBody: [
                  { id: createBlockId("t"), type: "var_change", name: "pos", delta: -1 },
                  ...(stepId
                    ? [{ id: createBlockId("t"), type: "stepper_step" as const, deviceId: stepId, steps: 4, dir: "ccw" as const, delayMs: 20 }]
                    : []),
                  { id: createBlockId("t"), type: "uart_print_expr", label: "CCW=", value: { kind: "var", name: "pos" }, newline: true },
                ],
                elseBody: [],
              },
            ],
          },
          {
            id: createBlockId("t"),
            type: "if_else",
            cond: { kind: "encoder_button", deviceId: encId },
            thenBody: [
              ...(rgbId
                ? [{ id: createBlockId("t"), type: "rgb_led_set" as const, deviceId: rgbId, r: true, g: false, b: true }]
                : []),
              { id: createBlockId("t"), type: "uart_print", text: "BTN=1", newline: true },
              { id: createBlockId("t"), type: "delay_ms", ms: 150 },
            ],
            elseBody: [],
          },
        ],
      };
    },
  },
  {
    id: "smart-oled-adc",
    label: "OLED 电位器与灯带 (STM32/ESP32)",
    description: "采集 ADC 电位器数值显示在 SSD1306 OLED 上，并实时驱动 WS2812 灯带色彩",
    recommended: (ctx) =>
      ctx.arch !== "mcs51" && (ctx.oleds.length > 0 || ctx.ws2812Strips.length > 0),
    build: (ctx) => {
      const potId = ctx.adcPots[0]?.id ?? "pot";
      const oledId = ctx.oleds[0]?.id ?? "oled";
      const wsId = ctx.ws2812Strips[0]?.id ?? "ws2812";
      return {
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "OLED 电位器与灯带 (STM32/ESP32)",
        setup: [
          { id: createBlockId("t"), type: "oled_clear", deviceId: oledId },
          { id: createBlockId("t"), type: "oled_print", deviceId: oledId, page: 0, col: 0, text: "PULSE ADC DEMO" },
        ],
        loop: [
          { id: createBlockId("t"), type: "var_set", name: "raw", value: { kind: "adc_read", deviceId: potId } },
          {
            id: createBlockId("t"),
            type: "var_set",
            name: "lvl",
            value: { kind: "binary", op: ">>", left: { kind: "var", name: "raw" }, right: { kind: "number", value: 4 } },
          },
          { id: createBlockId("t"), type: "oled_print_expr", deviceId: oledId, page: 2, col: 0, label: "ADC=", value: { kind: "var", name: "raw" } },
          {
            id: createBlockId("t"),
            type: "ws2812_set_all",
            deviceId: wsId,
            r: { kind: "var", name: "lvl" },
            g: { kind: "binary", op: "-", left: { kind: "number", value: 255 }, right: { kind: "var", name: "lvl" } },
            b: { kind: "number", value: 120 },
          },
          { id: createBlockId("t"), type: "delay_ms", ms: 100 },
        ],
      };
    },
  },
  {
    id: "tft-dashboard",
    label: "TFT 彩屏仪表盘 (STM32/ESP32)",
    description: "自适应屏宽绘制彩屏标题栏、实时数值与进度条（兼容 ST7789/ST7735/ILI9341/GC9A01）",
    recommended: (ctx) => ctx.arch !== "mcs51" && ctx.tfts.length > 0,
    build: (ctx) => {
      const tft = ctx.tfts[0];
      const tftId = tft?.id ?? "tft";
      const potId = ctx.adcPots[0]?.id;
      const screenW = tft?.width ?? 240;
      const screenH = tft?.height ?? 240;
      const compact = screenW < 200;
      const titleScale: 1 | 2 = compact ? 1 : 2;
      const barX = compact ? 8 : 16;
      const barW = Math.max(40, screenW - barX * 2);
      const bannerH = compact ? 22 : 34;
      const valY = compact ? 38 : 60;
      const barY = Math.min(screenH - 36, compact ? 72 : 112);
      const barH = compact ? 18 : 26;
      const barExpr = potId
        ? {
            kind: "binary" as const,
            op: ">>" as const,
            left: {
              kind: "binary" as const,
              op: "*" as const,
              left: { kind: "var" as const, name: "val" },
              right: { kind: "number" as const, value: barW },
            },
            right: { kind: "number" as const, value: 12 },
          }
        : {
            kind: "binary" as const,
            op: ">>" as const,
            left: {
              kind: "binary" as const,
              op: "*" as const,
              left: { kind: "var" as const, name: "val" },
              right: { kind: "number" as const, value: barW },
            },
            right: { kind: "number" as const, value: 8 },
          };
      return {
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "TFT 彩屏仪表盘 (STM32/ESP32)",
        setup: [
          { id: createBlockId("t"), type: "tft_clear", deviceId: tftId, color: 0x0843 },
          {
            id: createBlockId("t"),
            type: "tft_fill_rect",
            deviceId: tftId,
            x: { kind: "number", value: 0 },
            y: { kind: "number", value: 0 },
            w: { kind: "number", value: screenW },
            h: { kind: "number", value: bannerH },
            color: 0x03bf,
          },
          {
            id: createBlockId("t"),
            type: "tft_print",
            deviceId: tftId,
            x: barX,
            y: compact ? 7 : 9,
            text: "PULSE TFT",
            color: 0xffff,
            bg: 0x03bf,
            scale: titleScale,
          },
          { id: createBlockId("t"), type: "var_set", name: "val", value: { kind: "number", value: 0 } },
        ],
        loop: [
          potId
            ? {
                id: createBlockId("t"),
                type: "var_set",
                name: "val",
                value: { kind: "adc_read", deviceId: potId },
              }
            : {
                id: createBlockId("t"),
                type: "var_set",
                name: "val",
                value: {
                  kind: "binary",
                  op: "&",
                  left: {
                    kind: "binary",
                    op: "+",
                    left: { kind: "var", name: "val" },
                    right: { kind: "number", value: 16 },
                  },
                  right: { kind: "number", value: 255 },
                },
              },
          {
            id: createBlockId("t"),
            type: "tft_print_expr",
            deviceId: tftId,
            x: barX,
            y: valY,
            label: potId ? "ADC=" : "VAL=",
            value: { kind: "var", name: "val" },
            color: 0xffe0,
            bg: 0x0843,
            scale: titleScale,
          },
          {
            id: createBlockId("t"),
            type: "tft_fill_rect",
            deviceId: tftId,
            x: { kind: "number", value: barX },
            y: { kind: "number", value: barY },
            w: { kind: "number", value: barW },
            h: { kind: "number", value: barH },
            color: 0x0000,
          },
          {
            id: createBlockId("t"),
            type: "tft_fill_rect",
            deviceId: tftId,
            x: { kind: "number", value: barX },
            y: { kind: "number", value: barY },
            w: barExpr,
            h: { kind: "number", value: barH },
            color: 0x07ff,
          },
          { id: createBlockId("t"), type: "delay_ms", ms: 120 },
        ],
      };
    },
  },
  {
    id: "ws2812-chase",
    label: "WS2812 彩虹跑马灯 (STM32/ESP32)",
    description: "逐颗设置 WS2812 灯珠缓冲并统一刷新，实现双色拖尾跑马灯",
    recommended: (ctx) => ctx.arch !== "mcs51" && ctx.ws2812Strips.length > 0,
    build: (ctx) => {
      const strip = ctx.ws2812Strips[0];
      const stripId = strip?.id ?? "ws2812";
      const count = strip?.count ?? 8;
      return {
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "WS2812 彩虹跑马灯",
        setup: [
          { id: createBlockId("t"), type: "var_set", name: "pos", value: { kind: "number", value: 0 } },
        ],
        loop: [
          {
            id: createBlockId("t"),
            type: "ws2812_set_all",
            deviceId: stripId,
            r: { kind: "number", value: 0 },
            g: { kind: "number", value: 0 },
            b: { kind: "number", value: 0 },
          },
          {
            id: createBlockId("t"),
            type: "ws2812_set_pixel",
            deviceId: stripId,
            index: { kind: "var", name: "pos" },
            r: { kind: "number", value: 255 },
            g: { kind: "number", value: 64 },
            b: { kind: "number", value: 180 },
          },
          {
            id: createBlockId("t"),
            type: "ws2812_set_pixel",
            deviceId: stripId,
            index: {
              kind: "binary",
              op: "%",
              left: {
                kind: "binary",
                op: "+",
                left: { kind: "var", name: "pos" },
                right: { kind: "number", value: 1 },
              },
              right: { kind: "number", value: count },
            },
            r: { kind: "number", value: 0 },
            g: { kind: "number", value: 220 },
            b: { kind: "number", value: 255 },
          },
          { id: createBlockId("t"), type: "ws2812_show", deviceId: stripId },
          {
            id: createBlockId("t"),
            type: "var_set",
            name: "pos",
            value: {
              kind: "binary",
              op: "%",
              left: {
                kind: "binary",
                op: "+",
                left: { kind: "var", name: "pos" },
                right: { kind: "number", value: 1 },
              },
              right: { kind: "number", value: count },
            },
          },
          { id: createBlockId("t"), type: "delay_ms", ms: 120 },
        ],
      };
    },
  },
  {
    id: "tft-touch-paint",
    label: "TFT 触摸画板 (CST816S)",
    description: "通过 I2C 读取 CST816S 电容触摸坐标，在彩屏上实时绘制青色画笔方块",
    recommended: (ctx) => ctx.arch !== "mcs51" && ctx.tfts.length > 0,
    build: (ctx) => {
      const tft = ctx.tfts[0];
      const tftId = tft?.id ?? "tft";
      const screenW = tft?.width ?? 240;
      const compact = screenW < 200;
      return {
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "TFT 触摸画板",
        setup: [
          { id: createBlockId("t"), type: "tft_clear", deviceId: tftId, color: 0x0843 },
          {
            id: createBlockId("t"),
            type: "tft_print",
            deviceId: tftId,
            x: 8,
            y: 8,
            text: "TOUCH PAINT",
            color: 0xffff,
            bg: 0x0843,
            scale: compact ? 1 : 2,
          },
        ],
        loop: [
          {
            id: createBlockId("t"),
            type: "if_else",
            cond: { kind: "tft_touch", deviceId: tftId, field: "pressed" },
            thenBody: [
              {
                id: createBlockId("t"),
                type: "tft_fill_rect",
                deviceId: tftId,
                x: { kind: "tft_touch", deviceId: tftId, field: "x" },
                y: { kind: "tft_touch", deviceId: tftId, field: "y" },
                w: { kind: "number", value: 8 },
                h: { kind: "number", value: 8 },
                color: 0x07ff,
              },
            ],
            elseBody: [],
          },
          { id: createBlockId("t"), type: "delay_ms", ms: 20 },
        ],
      };
    },
  },
  {
    id: "kids-twinkle-piano",
    label: "小星星电子琴（音符积木）",
    description: "用音符积木演奏《小星星》旋律并同步 LED 节奏闪灯",
    recommended: (ctx) => ctx.buzzers.length > 0,
    build: (ctx) => {
      const bzId = ctx.buzzers[0]?.id ?? "buzzer";
      const ledId = ctx.ledArrays[0]?.id;
      const melody: Array<{ note: "C5" | "D5" | "E5" | "F5" | "G5" | "A5"; ms: number; mask: number }> = [
        { note: "C5", ms: 250, mask: 0b00000001 },
        { note: "C5", ms: 250, mask: 0b00000010 },
        { note: "G5", ms: 250, mask: 0b00010000 },
        { note: "G5", ms: 250, mask: 0b00100000 },
        { note: "A5", ms: 250, mask: 0b01000000 },
        { note: "A5", ms: 250, mask: 0b10000000 },
        { note: "G5", ms: 500, mask: 0b11111111 },
      ];
      return {
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "小星星电子琴",
        setup: [],
        loop: [
          ...melody.flatMap((step) => [
            ...(ledId
              ? [
                  {
                    id: createBlockId("t"),
                    type: "led_array_pattern" as const,
                    deviceId: ledId,
                    mask: step.mask,
                  },
                ]
              : []),
            {
              id: createBlockId("t"),
              type: "buzzer_note" as const,
              deviceId: bzId,
              note: step.note,
              beatMs: step.ms,
            },
          ]),
          { id: createBlockId("t"), type: "buzzer_note", deviceId: bzId, note: "REST", beatMs: 250 },
        ],
      };
    },
  },
  {
    id: "kids-matrix-face",
    label: "点阵表情动画（8×8画板）",
    description: "用可视化 8×8 点阵画板交替显示爱心和笑脸",
    recommended: (ctx) => ctx.ledMatrices.length > 0,
    build: (ctx) => {
      const mId = ctx.ledMatrices[0]?.id ?? "matrix";
      const heart = MATRIX_ICON_PRESETS.find((p) => p.id === "heart")?.rows ?? [0, 0, 0, 0, 0, 0, 0, 0];
      const smile = MATRIX_ICON_PRESETS.find((p) => p.id === "smile")?.rows ?? [0, 0, 0, 0, 0, 0, 0, 0];
      return {
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "点阵表情动画",
        setup: [],
        loop: [
          { id: createBlockId("t"), type: "led_matrix_bitmap", deviceId: mId, rows: [...heart], holdMs: 320 },
          { id: createBlockId("t"), type: "led_matrix_bitmap", deviceId: mId, rows: [...smile], holdMs: 320 },
        ],
      };
    },
  },
  {
    id: "kids-dice-game",
    label: "电子摇骰子（按键 + 随机数）",
    description: "等待按下按键后随机摇出 1~6 点并显示在数码管/LCD/LED 上",
    recommended: (ctx) =>
      ctx.pushButtons.length > 0 &&
      (ctx.sevenSegs.length > 0 || ctx.lcd1602s.length > 0 || ctx.ledArrays.length > 0),
    build: (ctx) => {
      const btnId = ctx.pushButtons[0]?.id ?? "buttons";
      const segId = ctx.sevenSegs[0]?.id;
      const lcdId = ctx.lcd1602s[0]?.id;
      const ledId = ctx.ledArrays[0]?.id;
      const bzId = ctx.buzzers[0]?.id;
      return {
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "电子摇骰子",
        setup: [
          {
            id: createBlockId("t"),
            type: "var_set",
            name: "dice",
            value: { kind: "number", value: 1 },
          },
          ...(lcdId
            ? [
                {
                  id: createBlockId("t"),
                  type: "lcd1602_print" as const,
                  deviceId: lcdId,
                  row: 0 as const,
                  col: 0,
                  text: "Press K1 Dice",
                },
              ]
            : []),
        ],
        loop: [
          {
            id: createBlockId("t"),
            type: "wait_until",
            cond: { kind: "button_pressed", deviceId: btnId, index: 0 },
          },
          {
            id: createBlockId("t"),
            type: "var_set",
            name: "dice",
            value: {
              kind: "random_range",
              min: { kind: "number", value: 1 },
              max: { kind: "number", value: 6 },
            },
          },
          ...(bzId
            ? [
                {
                  id: createBlockId("t"),
                  type: "buzzer_note" as const,
                  deviceId: bzId,
                  note: "G5" as const,
                  beatMs: 125,
                },
              ]
            : []),
          ...(segId
            ? [
                {
                  id: createBlockId("t"),
                  type: "seven_seg_show" as const,
                  deviceId: segId,
                  value: { kind: "var" as const, name: "dice" },
                },
              ]
            : []),
          ...(lcdId
            ? [
                {
                  id: createBlockId("t"),
                  type: "lcd1602_print_expr" as const,
                  deviceId: lcdId,
                  row: 1 as const,
                  col: 0,
                  label: "DICE=",
                  value: { kind: "var" as const, name: "dice" },
                },
              ]
            : []),
          ...(ledId
            ? [
                {
                  id: createBlockId("t"),
                  type: "led_array_write" as const,
                  deviceId: ledId,
                  mask: { kind: "var" as const, name: "dice" },
                },
              ]
            : []),
          { id: createBlockId("t"), type: "delay_ms", ms: 250 },
        ],
      };
    },
  },
  {
    id: "kids-smart-gate",
    label: "智能红绿灯道闸 (舵机+光敏)",
    description: "光线充足或按下开关时亮绿灯抬起舵机栏杆，否则亮红灯放下栏杆",
    recommended: (ctx) => ctx.trafficLights.length > 0 && ctx.servos.length > 0,
    build: (ctx) => {
      const trfId = ctx.trafficLights[0]?.id ?? "traffic";
      const srvId = ctx.servos[0]?.id ?? "servo";
      const envId = ctx.envSensors[0]?.id ?? "light";
      return {
        schema: BLOCK_PROGRAM_SCHEMA,
        name: "智能红绿灯道闸",
        setup: [
          {
            id: createBlockId("t"),
            type: "traffic_light_set",
            deviceId: trfId,
            red: true,
            yellow: false,
            green: false,
          },
          {
            id: createBlockId("t"),
            type: "servo_set_angle",
            deviceId: srvId,
            angle: { kind: "number", value: 0 },
          },
        ],
        loop: [
          {
            id: createBlockId("t"),
            type: "if_else",
            cond: {
              kind: "binary",
              op: ">=",
              left: { kind: "env_sensor_read", deviceId: envId },
              right: { kind: "number", value: 50 },
            },
            thenBody: [
              {
                id: createBlockId("t"),
                type: "traffic_light_set",
                deviceId: trfId,
                red: false,
                yellow: false,
                green: true,
              },
              {
                id: createBlockId("t"),
                type: "servo_set_angle",
                deviceId: srvId,
                angle: { kind: "number", value: 90 },
              },
            ],
            elseBody: [
              {
                id: createBlockId("t"),
                type: "traffic_light_set",
                deviceId: trfId,
                red: true,
                yellow: false,
                green: false,
              },
              {
                id: createBlockId("t"),
                type: "servo_set_angle",
                deviceId: srvId,
                angle: { kind: "number", value: 0 },
              },
            ],
          },
          { id: createBlockId("t"), type: "delay_ms", ms: 200 },
        ],
      };
    },
  },
];
