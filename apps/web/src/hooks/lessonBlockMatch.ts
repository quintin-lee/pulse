import type { BlockNode, BlockProgram } from "../blocks/types";

interface MatchRule {
  keywords: readonly string[];
  prefixes: readonly string[];
  types: readonly string[];
}

const CHECK_MATCH_RULES: readonly MatchRule[] = [
  {
    keywords: ["led", "点亮", "熄灭", "亮起"],
    prefixes: ["led_array_"],
    types: ["gpio_write"],
  },
  {
    keywords: ["rgb", "红", "黄", "绿", "彩灯"],
    prefixes: ["ws2812_"],
    types: ["rgb_led_set", "traffic_light_set"],
  },
  {
    keywords: ["延时", "节奏", "停顿", "延迟"],
    prefixes: [],
    types: ["delay_ms"],
  },
  {
    keywords: ["蜂鸣器", "音符", "声音", "音乐", "发声"],
    prefixes: ["buzzer_"],
    types: [],
  },
  {
    keywords: ["数码管"],
    prefixes: ["seven_seg_"],
    types: [],
  },
  {
    keywords: ["lcd", "屏幕", "显示", "文字"],
    prefixes: ["lcd1602_", "oled_", "tft_"],
    types: [],
  },
  {
    keywords: ["点阵", "爱心", "图案"],
    prefixes: ["led_matrix_"],
    types: [],
  },
  {
    keywords: ["按键", "如果", "条件", "判断"],
    prefixes: [],
    types: ["if_else", "while_cond"],
  },
  {
    keywords: ["循环", "重复"],
    prefixes: [],
    types: ["repeat", "for_range", "while_cond"],
  },
  {
    keywords: ["变量", "计数"],
    prefixes: ["var_"],
    types: [],
  },
  {
    keywords: ["串口", "uart"],
    prefixes: ["uart_"],
    types: [],
  },
  {
    keywords: ["红绿灯", "交通灯"],
    prefixes: ["traffic_light_"],
    types: [],
  },
  {
    keywords: ["舵机", "角度"],
    prefixes: ["servo_"],
    types: [],
  },
];

function nodeMatchesRule(node: BlockNode, rule: MatchRule): boolean {
  if (rule.types.includes(node.type)) return true;
  return rule.prefixes.some((p) => node.type.startsWith(p));
}

function walkBlocks(
  nodes: readonly BlockNode[],
  rules: readonly MatchRule[],
  out: Set<string>,
): void {
  for (const node of nodes) {
    if (!node.disabled) {
      if (rules.some((r) => nodeMatchesRule(node, r))) {
        out.add(node.id);
      }
      if (node.type === "repeat" || node.type === "for_range" || node.type === "while_cond") {
        walkBlocks(node.body, rules, out);
      } else if (node.type === "if_else") {
        walkBlocks(node.thenBody, rules, out);
        walkBlocks(node.elseBody, rules, out);
      }
    }
  }
}

/**
 * Find non-disabled block IDs relevant to a lesson check label so clicking
 * a check pill highlights and scrolls to the corresponding block(s).
 */
export function matchCheckLabelToBlockIds(program: BlockProgram, checkLabel: string): string[] {
  const labelLower = checkLabel.toLowerCase();
  const activeRules = CHECK_MATCH_RULES.filter((rule) =>
    rule.keywords.some((kw) => labelLower.includes(kw)),
  );
  if (activeRules.length === 0) return [];
  const matched = new Set<string>();
  walkBlocks(program.setup, activeRules, matched);
  walkBlocks(program.loop, activeRules, matched);
  for (const fn of program.functions ?? []) {
    walkBlocks(fn.body, activeRules, matched);
  }
  return Array.from(matched);
}
