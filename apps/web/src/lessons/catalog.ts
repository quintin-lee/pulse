import {
  BLOCK_PROGRAM_SCHEMA,
  MATRIX_ICON_PRESETS,
  type BlockNode,
  type BlockProgram,
} from "../blocks/types";
import { STORAGE_KEYS } from "../hooks/storage";
import { runProgramScenario } from "./grader";

export interface LessonCheckResult {
  label: string;
  passed: boolean;
  detail?: string;
}

export interface LessonDef {
  id: string;
  order: number;
  title: string;
  subtitle: string;
  boardId: string;
  difficulty: "入门" | "进阶" | "挑战";
  goal: string;
  hints: string[];
  starterProgram: BlockProgram;
  solutionProgram: BlockProgram;
  grade: (program: BlockProgram) => LessonCheckResult[];
}

export function loadCompletedLessons(): Set<string> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.lessonProgress);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((x): x is string => typeof x === "string"));
  } catch {
    return new Set();
  }
}

export function markLessonCompleted(lessonId: string): Set<string> {
  const next = loadCompletedLessons();
  next.add(lessonId);
  try {
    window.localStorage.setItem(STORAGE_KEYS.lessonProgress, JSON.stringify(Array.from(next)));
  } catch {
    // 忽略 localStorage 不可用环境
  }
  return next;
}

function collectTypes(list: readonly BlockNode[], out: Set<string>): void {
  for (const n of list) {
    if (n.disabled) continue;
    out.add(n.type);
    if (n.type === "repeat" || n.type === "for_range" || n.type === "while_cond") {
      collectTypes(n.body, out);
    } else if (n.type === "if_else") {
      collectTypes(n.thenBody, out);
      collectTypes(n.elseBody, out);
    }
  }
}

function programHasBlock(prog: BlockProgram, type: string): boolean {
  const set = new Set<string>();
  collectTypes(prog.setup, set);
  collectTypes(prog.loop, set);
  return set.has(type);
}

const HEART_ROWS = [...(MATRIX_ICON_PRESETS.find((p) => p.id === "heart")?.rows ?? [])];

export const LESSONS_CATALOG: readonly LessonDef[] = [
  {
    id: "l1-first-led",
    order: 1,
    title: "点亮第一颗灯",
    subtitle: "学会控制 LED 闪烁",
    boardId: "kids-starter-board",
    difficulty: "入门",
    goal: "让 LED 阵列先亮起（至少 1 颗灯为亮），再熄灭，循环往复闪烁。",
    hints: [
      "在「外设」分类拖入「LED 排灯图案」或「控制单颗 LED」。",
      "用「延时」积木在亮灯和灭灯之间停顿 300ms。",
      "确保循环里同时出现“有灯亮”（mask≠0）和“全灭”（mask=0）两种状态。",
    ],
    starterProgram: {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "第1关：点亮第一颗灯",
      setup: [],
      loop: [
        {
          id: "l1_hint",
          type: "comment",
          text: "请在这里添加：点亮 LED → 延时 → 熄灭 LED → 延时",
          locked: true,
        },
        { id: "l1_d1", type: "delay_ms", ms: 300, locked: true },
      ],
    },
    solutionProgram: {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "第1关参考答案",
      setup: [],
      loop: [
        { id: "l1_on", type: "led_array_pattern", deviceId: "led", mask: 0x01 },
        { id: "l1_d1", type: "delay_ms", ms: 300 },
        { id: "l1_off", type: "led_array_pattern", deviceId: "led", mask: 0x00 },
        { id: "l1_d2", type: "delay_ms", ms: 300 },
      ],
    },
    grade(program) {
      const res = runProgramScenario(program, 24);
      const hasOn = res.host.ledMasks.some((m) => m > 0);
      const hasOff = res.host.ledMasks.some((m) => m === 0);
      return [
        { label: "点亮至少 1 颗 LED", passed: hasOn },
        { label: "熄灭 LED 形成闪烁", passed: hasOff },
        { label: "包含延时控制节奏", passed: res.host.delayCount >= 1 },
      ];
    },
  },
  {
    id: "l2-traffic-rgb",
    order: 2,
    title: "小小红绿灯",
    subtitle: "用 RGB 彩灯切换三色",
    boardId: "kids-starter-board",
    difficulty: "入门",
    goal: "让 RGB 彩灯依次亮起红灯、黄灯（红+绿）和绿灯，模拟十字路口红绿灯。",
    hints: [
      "在「外设」分类拖入 3 块「RGB 彩灯」积木。",
      "红灯：R 亮；黄灯：R+G 同时亮；绿灯：G 亮。",
      "每换一种颜色后加上「延时」积木，让变化看得清。",
    ],
    starterProgram: {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "第2关：小小红绿灯",
      setup: [],
      loop: [
        {
          id: "l2_r",
          type: "rgb_led_set",
          deviceId: "rgb",
          r: true,
          g: false,
          b: false,
          locked: true,
        },
        { id: "l2_d1", type: "delay_ms", ms: 500, locked: true },
        {
          id: "l2_hint",
          type: "comment",
          text: "请补全黄灯（红+绿）和绿灯切换",
          locked: true,
        },
      ],
    },
    solutionProgram: {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "第2关参考答案",
      setup: [],
      loop: [
        { id: "l2_r", type: "rgb_led_set", deviceId: "rgb", r: true, g: false, b: false },
        { id: "l2_d1", type: "delay_ms", ms: 600 },
        { id: "l2_y", type: "rgb_led_set", deviceId: "rgb", r: true, g: true, b: false },
        { id: "l2_d2", type: "delay_ms", ms: 400 },
        { id: "l2_g", type: "rgb_led_set", deviceId: "rgb", r: false, g: true, b: false },
        { id: "l2_d3", type: "delay_ms", ms: 600 },
      ],
    },
    grade(program) {
      const res = runProgramScenario(program, 36);
      const hist = res.host.rgbHistory;
      const hasRed = hist.some((c) => c.r && !c.g && !c.b);
      const hasYellow = hist.some((c) => c.r && c.g && !c.b);
      const hasGreen = hist.some((c) => !c.r && c.g && !c.b);
      return [
        { label: "亮起红灯 (R)", passed: hasRed },
        { label: "亮起黄灯 (R+G)", passed: hasYellow },
        { label: "亮起绿灯 (G)", passed: hasGreen },
      ];
    },
  },
  {
    id: "l3-button-doorbell",
    order: 3,
    title: "按键小门铃",
    subtitle: "条件判断响应按键输入",
    boardId: "kids-starter-board",
    difficulty: "入门",
    goal: "当按键 A(K1) 未按下时保持安静；当按下按键 A(K1) 时让蜂鸣器响起。",
    hints: [
      "把「蜂鸣器音符」或「蜂鸣器发声」放进“如果按键 A 按下”分支里。",
      "未按下按键时不要发声，这样才是真正的门铃！",
    ],
    starterProgram: {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "第3关：按键小门铃",
      setup: [],
      loop: [
        {
          id: "l3_if",
          type: "if_else",
          locked: true,
          cond: { kind: "button_pressed", deviceId: "buttons", index: 0 },
          thenBody: [
            { id: "l3_c1", type: "comment", text: "在这里拖入蜂鸣器音符积木", locked: true },
          ],
          elseBody: [],
        },
        { id: "l3_d", type: "delay_ms", ms: 50, locked: true },
      ],
    },
    solutionProgram: {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "第3关参考答案",
      setup: [],
      loop: [
        {
          id: "l3_if",
          type: "if_else",
          cond: { kind: "button_pressed", deviceId: "buttons", index: 0 },
          thenBody: [
            { id: "l3_b", type: "buzzer_note", deviceId: "buzzer", note: "C5", beatMs: 250 },
          ],
          elseBody: [],
        },
        { id: "l3_d", type: "delay_ms", ms: 50 },
      ],
    },
    grade(program) {
      const idle = runProgramScenario(program, 20, (h) => h.setButton(0, false));
      const pressed = runProgramScenario(program, 20, (h) => h.setButton(0, true));
      return [
        {
          label: "松开按键时保持安静",
          passed: idle.host.buzzerNotes.length === 0,
        },
        {
          label: "按下按键 A 时蜂鸣器响起",
          passed: pressed.host.buzzerNotes.some((n) => n.freqHz > 0),
        },
      ];
    },
  },
  {
    id: "l4-little-musician",
    order: 4,
    title: "小小音乐家",
    subtitle: "用音符积木谱写旋律",
    boardId: "kids-starter-board",
    difficulty: "入门",
    goal: "让蜂鸣器至少播放 3 个不同的音符（例如 Do-Re-Mi），组成一段小旋律。",
    hints: [
      "在「外设」分类使用「播放音符」积木，可以直接点选音名并试听！",
      "例如依次添加 C4 (Do)、D4 (Re)、E4 (Mi) 或 C5、G4、E4。",
    ],
    starterProgram: {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "第4关：小小音乐家",
      setup: [],
      loop: [
        {
          id: "l4_n1",
          type: "buzzer_note",
          deviceId: "buzzer",
          note: "C4",
          beatMs: 250,
          locked: true,
        },
        { id: "l4_c", type: "comment", text: "再添加至少 2 个不同音高的音符", locked: true },
      ],
    },
    solutionProgram: {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "第4关参考答案",
      setup: [],
      loop: [
        { id: "l4_n1", type: "buzzer_note", deviceId: "buzzer", note: "C4", beatMs: 250 },
        { id: "l4_n2", type: "buzzer_note", deviceId: "buzzer", note: "D4", beatMs: 250 },
        { id: "l4_n3", type: "buzzer_note", deviceId: "buzzer", note: "E4", beatMs: 500 },
        { id: "l4_rest", type: "buzzer_note", deviceId: "buzzer", note: "REST", beatMs: 250 },
      ],
    },
    grade(program) {
      const res = runProgramScenario(program, 24);
      const valid = res.host.buzzerNotes.filter((n) => n.freqHz > 0);
      const uniqueFreqs = new Set(valid.map((n) => n.freqHz));
      return [
        { label: "至少播放 3 个有效音符", passed: valid.length >= 3, detail: `当前 ${valid.length} 个` },
        {
          label: "至少包含 3 种不同音高",
          passed: uniqueFreqs.size >= 3,
          detail: `当前 ${uniqueFreqs.size} 种`,
        },
      ];
    },
  },
  {
    id: "l5-matrix-heart",
    order: 5,
    title: "点阵爱心灯",
    subtitle: "用 8×8 点阵画出图案",
    boardId: "display-lab",
    difficulty: "进阶",
    goal: "在 8×8 LED 点阵上绘制一个至少点亮 12 个像素点的图案（例如爱心或笑脸）。",
    hints: [
      "在「外设」分类拖入「点阵图案画板」积木。",
      "点击预设图标「爱心」或「笑脸」，也可以手动画出自己的像素画！",
    ],
    starterProgram: {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "第5关：点阵爱心灯",
      setup: [],
      loop: [
        {
          id: "l5_c",
          type: "comment",
          text: "请拖入「点阵图案画板」积木并画出一个图形",
          locked: true,
        },
      ],
    },
    solutionProgram: {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "第5关参考答案",
      setup: [],
      loop: [
        {
          id: "l5_bmp",
          type: "led_matrix_bitmap",
          deviceId: "matrix",
          rows: HEART_ROWS,
          holdMs: 500,
        },
      ],
    },
    grade(program) {
      const res = runProgramScenario(program, 12);
      const maxLit = res.host.matrixBitmaps.reduce((best, rows) => {
        let count = 0;
        for (const r of rows) {
          for (let b = 0; b < 8; b++) if ((r >> b) & 1) count++;
        }
        return Math.max(best, count);
      }, 0);
      return [
        { label: "使用点阵画板显示图案", passed: res.host.matrixBitmaps.length >= 1 },
        {
          label: "图案至少点亮 12 颗灯珠",
          passed: maxLit >= 12,
          detail: `当前最多 ${maxLit} 颗`,
        },
      ];
    },
  },
  {
    id: "l6-score-counter",
    order: 6,
    title: "数码管计分器",
    subtitle: "用变量累计并显示分数",
    boardId: "kids-starter-board",
    difficulty: "进阶",
    goal: "定义一个变量 score 从 0 开始，每次循环增加 1 并在四位数码管上显示递增的数值。",
    hints: [
      "在「启动一次」区域设置变量 score = 0。",
      "在「循环」区域使用「变量增加」让 score 每次 +1，再拖入「数码管显示」显示变量 score。",
    ],
    starterProgram: {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "第6关：数码管计分器",
      setup: [
        {
          id: "l6_init",
          type: "var_set",
          name: "score",
          value: { kind: "number", value: 0 },
          locked: true,
        },
      ],
      loop: [
        { id: "l6_c", type: "comment", text: "在这里增加 score 并显示到数码管", locked: true },
        { id: "l6_d", type: "delay_ms", ms: 200, locked: true },
      ],
    },
    solutionProgram: {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "第6关参考答案",
      setup: [
        {
          id: "l6_init",
          type: "var_set",
          name: "score",
          value: { kind: "number", value: 0 },
        },
      ],
      loop: [
        { id: "l6_inc", type: "var_change", name: "score", delta: 1 },
        {
          id: "l6_show",
          type: "seven_seg_show",
          deviceId: "seg4",
          value: { kind: "var", name: "score" },
        },
        { id: "l6_d", type: "delay_ms", ms: 200 },
      ],
    },
    grade(program) {
      const res = runProgramScenario(program, 25);
      const vals = res.host.sevenSegValues;
      let increasing = false;
      for (let i = 1; i < vals.length; i++) {
        if (vals[i] > vals[i - 1]) {
          increasing = true;
          break;
        }
      }
      return [
        { label: "数码管至少刷新显示 2 次", passed: vals.length >= 2 },
        { label: "显示数值逐步递增", passed: increasing },
        { label: "使用了变量累加", passed: programHasBlock(program, "var_change") || res.vars.size > 0 },
      ];
    },
  },
  {
    id: "l7-temp-alarm",
    order: 7,
    title: "温度报警器",
    subtitle: "传感器 + 条件阈值报警",
    boardId: "kids-starter-board",
    difficulty: "挑战",
    goal: "读取 DS18B20 温度传感器：当温度大于 30℃ 时蜂鸣器报警并亮红灯；否则安静且亮绿灯。",
    hints: [
      "在「如果 / 否则」条件中使用「DS18B20 温度 > 30」。",
      "条件成立分支（过热）：RGB 设红灯 + 蜂鸣器响。",
      "否则分支（正常）：RGB 设绿灯，不要报警。",
    ],
    starterProgram: {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "第7关：温度报警器",
      setup: [],
      loop: [
        {
          id: "l7_if",
          type: "if_else",
          locked: true,
          cond: {
            kind: "binary",
            op: ">",
            left: { kind: "ds18b20_read_c", deviceId: "ds18b20" },
            right: { kind: "number", value: 30 },
          },
          thenBody: [
            { id: "l7_c1", type: "comment", text: "高温报警：亮红灯 + 蜂鸣器", locked: true },
          ],
          elseBody: [
            { id: "l7_c2", type: "comment", text: "温度正常：亮绿灯", locked: true },
          ],
        },
        { id: "l7_d", type: "delay_ms", ms: 200, locked: true },
      ],
    },
    solutionProgram: {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "第7关参考答案",
      setup: [],
      loop: [
        {
          id: "l7_if",
          type: "if_else",
          cond: {
            kind: "binary",
            op: ">",
            left: { kind: "ds18b20_read_c", deviceId: "ds18b20" },
            right: { kind: "number", value: 30 },
          },
          thenBody: [
            { id: "l7_r", type: "rgb_led_set", deviceId: "rgb", r: true, g: false, b: false },
            { id: "l7_b", type: "buzzer_note", deviceId: "buzzer", note: "A5", beatMs: 250 },
          ],
          elseBody: [
            { id: "l7_g", type: "rgb_led_set", deviceId: "rgb", r: false, g: true, b: false },
          ],
        },
        { id: "l7_d", type: "delay_ms", ms: 200 },
      ],
    },
    grade(program) {
      const cool = runProgramScenario(program, 20, (h) => h.setTempC(24));
      const hot = runProgramScenario(program, 20, (h) => h.setTempC(35));
      return [
        {
          label: "24℃ 时不报警且亮绿灯",
          passed:
            cool.host.buzzerNotes.length === 0 &&
            cool.host.rgbHistory.some((c) => !c.r && c.g && !c.b),
        },
        {
          label: "35℃ 时触发蜂鸣器报警",
          passed: hot.host.buzzerNotes.some((n) => n.freqHz > 0),
        },
        {
          label: "35℃ 时亮起红色警示灯",
          passed: hot.host.rgbHistory.some((c) => c.r && !c.g && !c.b),
        },
      ];
    },
  },
  {
    id: "l8-electronic-dice",
    order: 8,
    title: "电子骰子",
    subtitle: "随机数生成与结果显示",
    boardId: "kids-starter-board",
    difficulty: "挑战",
    goal: "每次摇出 1 到 6 之间的随机点数，并把结果实时显示在四位数码管上！",
    hints: [
      "在「变量」分类拖入「设置变量 dice = 随机数(1, 6)」。",
      "再用「数码管显示」显示变量 dice，加上短暂延时便于观察点数变化。",
    ],
    starterProgram: {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "第8关：电子骰子",
      setup: [],
      loop: [
        {
          id: "l8_c",
          type: "comment",
          text: "请用「随机数 1~6」赋值给 dice 并显示在数码管",
          locked: true,
        },
        { id: "l8_d", type: "delay_ms", ms: 300, locked: true },
      ],
    },
    solutionProgram: {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "第8关参考答案",
      setup: [],
      loop: [
        {
          id: "l8_set",
          type: "var_set",
          name: "dice",
          value: {
            kind: "random_range",
            min: { kind: "number", value: 1 },
            max: { kind: "number", value: 6 },
          },
        },
        {
          id: "l8_show",
          type: "seven_seg_show",
          deviceId: "seg4",
          value: { kind: "var", name: "dice" },
        },
        { id: "l8_d", type: "delay_ms", ms: 300 },
      ],
    },
    grade(program) {
      const res = runProgramScenario(program, 80);
      const vals = res.host.sevenSegValues;
      const inRange = vals.length >= 6 && vals.every((v) => v >= 1 && v <= 6);
      const distinct = new Set(vals).size;
      return [
        { label: "所有点数均在 1~6 之间", passed: inRange, detail: `共采集 ${vals.length} 次` },
        {
          label: "摇出了至少 3 种不同的随机点数",
          passed: distinct >= 3,
          detail: `当前 ${distinct} 种`,
        },
      ];
    },
  },
];
