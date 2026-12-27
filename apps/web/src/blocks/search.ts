import type { BlockMeta } from "./types";

/**
 * 积木搜索的纯函数实现：支持 label / type / 关键词的同义词匹配，多词 AND，
 * 并按「label 命中 > 关键词命中 > type 命中」优先排序。
 */

/** 常用同义词表（按 BlockType 键控）；未列出的 block 仅有 label + type 可搜 */
export const BLOCK_KEYWORDS: Readonly<Partial<Record<string, readonly string[]>>> = {
  delay_ms: ["等待", "暂停", "sleep", "wait", "定时"],
  repeat: ["循环", "次数", "loop", "for"],
  for_range: ["计数", "循环", "for", "range"],
  while_cond: ["当", "循环", "while", "条件"],
  wait_until: ["等待", "直到", "until", "条件"],
  if_else: ["如果", "判断", "条件", "else", "分支"],
  break_loop: ["跳出", "break", "中断"],
  continue_loop: ["继续", "continue", "跳过"],
  comment: ["注释", "说明", "remark"],
  call_func: ["调用", "子程序", "函数", "call", "function"],
  pin_write: ["引脚", "电平", "点亮", "灯", "pin", "led", "gpio"],
  pin_toggle: ["翻转", "闪烁", "引脚", "toggle", "blink"],
  port_write: ["端口", "写入", "port"],
  led_array_write: ["灯", "流水灯", "阵列", "led", "mask"],
  led_array_bit: ["灯", "单灯", "开关", "led"],
  led_array_pattern: ["灯", "图案", "流水灯", "pattern", "led"],
  led_matrix_bitmap: ["点阵", "画板", "图案", "matrix", "bitmap"],
  led_matrix_row: ["点阵", "行", "matrix"],
  seven_seg_show: ["数码管", "显示", "数字", "seg"],
  lcd1602_print: ["屏幕", "液晶", "显示", "文本", "lcd", "text"],
  lcd1602_print_expr: ["屏幕", "液晶", "显示", "数值", "lcd"],
  lcd1602_clear: ["屏幕", "液晶", "清屏", "lcd", "clear"],
  rgb_led_set: ["rgb", "三色", "彩灯", "颜色", "led"],
  traffic_light_set: ["红绿灯", "交通", "灯", "traffic"],
  servo_set_angle: ["舵机", "角度", "servo"],
  buzzer_note: ["声音", "音乐", "蜂鸣器", "音符", "演奏", "buzzer", "note"],
  buzzer_beep: ["声音", "蜂鸣器", "响", "buzzer", "beep"],
  shift595_write: ["74hc595", "移位", "595", "shift"],
  stepper_step: ["步进", "电机", "转动", "stepper"],
  dc_motor_set: ["直流", "电机", "motor"],
  at24c02_write: ["eeprom", "存储", "记忆", "at24c02"],
  ds1302_set_time: ["时钟", "时间", "rtc", "ds1302"],
  oled_clear: ["oled", "oled屏", "清屏"],
  oled_print: ["oled", "屏幕", "显示", "文本", "oled屏"],
  oled_print_expr: ["oled", "屏幕", "显示", "数值", "oled屏"],
  ws2812_set_all: ["灯带", "彩灯", "ws2812", "rgb"],
  ws2812_set_pixel: ["灯带", "灯珠", "ws2812"],
  ws2812_show: ["灯带", "刷新", "ws2812"],
  tft_clear: ["tft", "彩屏", "屏幕", "清屏"],
  tft_fill_rect: ["tft", "彩屏", "矩形", "画图"],
  tft_print: ["tft", "彩屏", "文本", "显示"],
  tft_print_expr: ["tft", "彩屏", "数值", "显示"],
  uart_init: ["串口", "初始化", "uart", "serial"],
  uart_print: ["串口", "打印", "输出", "uart", "print"],
  uart_print_expr: ["串口", "打印", "数值", "uart"],
  var_set: ["变量", "设置", "赋值", "var", "set"],
  var_change: ["变量", "增减", "加减", "var"],
};

/** 把查询切成小写词元（空格分隔，去重） */
export function tokenizeQuery(query: string): string[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0);
  return Array.from(new Set(tokens));
}

/** 单条积木对一个词元是否命中（label / type / keywords，均大小写不敏感） */
function matchesToken(meta: Pick<BlockMeta, "type" | "label">, token: string): boolean {
  if (meta.label.toLowerCase().includes(token)) return true;
  if (meta.type.toLowerCase().includes(token)) return true;
  const keywords = BLOCK_KEYWORDS[meta.type];
  if (keywords) {
    for (const kw of keywords) {
      if (kw.toLowerCase().includes(token)) return true;
    }
  }
  return false;
}

/** 词元命中的加权分：label 命中 3 分、关键词 2 分、type 1 分（用于排序） */
function scoreToken(meta: Pick<BlockMeta, "type" | "label">, token: string): number {
  if (meta.label.toLowerCase().includes(token)) return 3;
  const keywords = BLOCK_KEYWORDS[meta.type];
  if (keywords && keywords.some((kw) => kw.toLowerCase().includes(token))) return 2;
  if (meta.type.toLowerCase().includes(token)) return 1;
  return 0;
}

/**
 * 搜索积木：多词之间为 AND，结果按总分降序（同分保持目录原顺序）。
 * 空查询返回 `catalog` 原样。
 */
export function searchBlocks<T extends Pick<BlockMeta, "type" | "label">>(
  catalog: readonly T[],
  query: string,
): T[] {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) return catalog.slice();

  const hits: Array<{ item: T; score: number; order: number }> = [];
  catalog.forEach((item, order) => {
    let score = 0;
    for (const token of tokens) {
      if (!matchesToken(item, token)) return;
      score += scoreToken(item, token);
    }
    hits.push({ item, score, order });
  });
  hits.sort((a, b) => b.score - a.score || a.order - b.order);
  return hits.map((h) => h.item);
}

/** 搜索时是否应停止高亮当前分类（查询非空即视为搜索态） */
export function isSearching(query: string): boolean {
  return tokenizeQuery(query).length > 0;
}
