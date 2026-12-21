import type { BoardBlockContext } from "../boardContext";
import type { BlockProgram, GeneratedCResult } from "../types";
import { generateMcs51C } from "./mcs51";

/** 根据当前 MCU 目标架构将积木程序生成为 C 源码与行号映射 */
export function generateBlockC(
  program: BlockProgram,
  ctx: BoardBlockContext,
): GeneratedCResult {
  if (ctx.arch === "mcs51") {
    return generateMcs51C(program, ctx);
  }
  const fallback = generateMcs51C(program, ctx);
  fallback.arch = ctx.arch;
  fallback.warnings.push(`当前目标架构 ${ctx.arch} 代码生成器将在后续阶段补齐`);
  return fallback;
}
