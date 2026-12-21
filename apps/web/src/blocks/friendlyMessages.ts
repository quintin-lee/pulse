import type { BlockNode, BlockProgram } from "./types";

function walkActiveNodes(
  nodes: readonly BlockNode[],
  visit: (node: BlockNode) => void,
): void {
  for (const node of nodes) {
    if (node.disabled) continue;
    visit(node);
    if (node.type === "repeat" || node.type === "for_range" || node.type === "while_cond") {
      walkActiveNodes(node.body, visit);
    } else if (node.type === "if_else") {
      walkActiveNodes(node.thenBody, visit);
      walkActiveNodes(node.elseBody, visit);
    }
  }
}

function walkProgramActiveNodes(
  program: BlockProgram,
  visit: (node: BlockNode) => void,
): void {
  walkActiveNodes(program.setup, visit);
  walkActiveNodes(program.loop, visit);
  for (const fn of program.functions ?? []) {
    walkActiveNodes(fn.body, visit);
  }
}

/** 判断积木程序是否包含未禁用的蜂鸣器发声积木 */
export function programUsesBuzzer(program: BlockProgram): boolean {
  let found = false;
  walkProgramActiveNodes(program, (node) => {
    if (node.type === "buzzer_beep" || (node.type === "buzzer_note" && node.note !== "REST")) {
      found = true;
    }
  });
  return found;
}

/** 判断积木文本输出是否包含非 ASCII 字符（8051 LCD/串口会显示为 ?） */
export function programHasNonAsciiText(program: BlockProgram): boolean {
  const nonAscii = /[^\x20-\x7e]/;
  let found = false;
  walkProgramActiveNodes(program, (node) => {
    if (found) return;
    if (
      node.type === "lcd1602_print" ||
      node.type === "oled_print" ||
      node.type === "tft_print" ||
      node.type === "uart_print"
    ) {
      if (nonAscii.test(node.text)) found = true;
    } else if (
      node.type === "lcd1602_print_expr" ||
      node.type === "oled_print_expr" ||
      node.type === "tft_print_expr" ||
      node.type === "uart_print_expr"
    ) {
      if (nonAscii.test(node.label)) found = true;
    }
  });
  return found;
}

export interface FriendlyWarning {
  message: string;
  suggestedBoardId?: string;
}

/** 将底层编译告警转换为面向少儿与教师的温和中文提示，并推荐合适板卡 */
export function formatFriendlyBlockWarning(raw: string): FriendlyWarning {
  if (/未挂载.*(点阵|74HC595|移位寄存器)/.test(raw)) {
    return {
      message: "当前板子没有点阵或 74HC595，可以一键切换到“点阵 + 74HC595 实验板”",
      suggestedBoardId: "display-lab",
    };
  }
  if (/未挂载.*(步进电机|直流电机|编码器)/.test(raw)) {
    return {
      message: "当前板子没有电机或旋转编码器，可以一键切换到“电机实验板”",
      suggestedBoardId: "motor-lab",
    };
  }
  if (/未挂载.*(AT24C02|EEPROM|DS1302|时钟)/.test(raw)) {
    return {
      message: "当前板子没有 EEPROM 或实时时钟，可以一键切换到“传感器实验板”",
      suggestedBoardId: "sensor-lab",
    };
  }
  if (/OLED|WS2812|ADC|电位器/.test(raw) && /(仅|32\s*位|不支持|未挂载)/.test(raw)) {
    return {
      message: "OLED 屏幕、彩灯带或电位器需要 32 位开发板（如 ESP32-C3）",
      suggestedBoardId: "esp32-c3-supermini",
    };
  }
  if (/TFT|触摸|CST816/.test(raw) && /(仅|32\s*位|不支持|未挂载)/.test(raw)) {
    return {
      message: "彩色 TFT 触摸屏需要 32 位彩屏开发板（如 STM32F1 + ST7789）",
      suggestedBoardId: "stm32f1-st7789-tft",
    };
  }
  if (/未挂载.*(LED|数码管|LCD1602|RGB|蜂鸣器|按键|DS18B20|温度)/.test(raw)) {
    return {
      message: `${raw}（推荐切换到“少儿编程全能教学板”）`,
      suggestedBoardId: "kids-starter-board",
    };
  }
  if (/矩阵键盘/.test(raw) && /未挂载/.test(raw)) {
    return {
      message: "当前板子没有 4×4 矩阵键盘，可以一键切换到“经典 51 学习板”",
      suggestedBoardId: "classic-stc89c52",
    };
  }
  if (/非\s*ASCII|中文/.test(raw)) {
    return {
      message: "LCD/串口屏幕暂仅支持英文和数字，中文会显示为 ?",
    };
  }
  return { message: raw };
}

/** 将底层编译错误转换为儿童友好的中文说明 */
export function formatFriendlyBlockError(raw: string): string {
  if (/最多支持\s*(?:24|32)\s*个变量/.test(raw)) {
    return "积木里的变量太多啦（最多 24 个），可以试着删掉或合并几个不用的变量";
  }
  if (/超过\s*64KB/.test(raw)) {
    return "程序太长，芯片放不下啦！可以减少一点重复积木或改用循环积木";
  }
  if (/短跳超出范围/.test(raw)) {
    return "循环里的积木太长啦，试着把一部分积木拆到“子程序”里再调用";
  }
  if (/未定义/.test(raw)) {
    return `积木生成遇到了一点小问题：${raw}`;
  }
  return raw;
}
