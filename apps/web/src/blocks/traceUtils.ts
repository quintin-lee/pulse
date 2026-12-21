import { extractBlockDeviceId } from "../hooks/interactionUtils";
import { findBlockById } from "./treeOps";
import type { BlockProgram } from "./types";

export const SLOW_TRACE_SPEEDS = [
  { label: "慢速 (0.8s)", ms: 800 },
  { label: "标准 (0.45s)", ms: 450 },
  { label: "较快 (0.22s)", ms: 220 },
] as const;

/** 根据当前执行中的积木 ID 反查它驱动的板载外设 ID，用于画布脉冲联动高亮 */
export function resolveTraceDeviceId(
  program: BlockProgram,
  activeBlockId: string | null,
): string | null {
  if (!activeBlockId) return null;
  const node = findBlockById(program, activeBlockId);
  if (!node) return null;
  return extractBlockDeviceId(node);
}

/** 计算变量监视栏中较上一拍发生数值变化的变量名集合 */
export function diffWatchVars(
  prev: ReadonlyMap<string, number>,
  curr: ReadonlyArray<{ name: string; val: number }>,
): ReadonlySet<string> {
  const changed = new Set<string>();
  if (prev.size === 0) return changed;
  for (const item of curr) {
    const oldVal = prev.get(item.name);
    if (oldVal !== undefined && oldVal !== item.val) {
      changed.add(item.name);
    }
  }
  return changed;
}
