import type { BoardBlockContext } from "../boardContext";
import type { BlockProgram, GeneratedCResult } from "../types";
import { generateArmCmC } from "./armCm";
import { generateMcs51C } from "./mcs51";
import { generateRiscv32C } from "./riscv32";

/** 根据当前 MCU 目标架构将积木程序生成为 C 源码与行号映射 */
export function generateBlockC(
  program: BlockProgram,
  ctx: BoardBlockContext,
): GeneratedCResult {
  switch (ctx.arch) {
    case "arm-cm":
      return generateArmCmC(program, ctx);
    case "riscv32":
      return generateRiscv32C(program, ctx);
    default:
      return generateMcs51C(program, ctx);
  }
}
