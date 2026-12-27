import type { BlockNode, BlockProgram } from "./types";
import type { BlockSlotPath } from "./treeOps";
import { moveBlockTo, removeBlockById } from "./treeOps";

/** 一个积木在其所属槽位中的位置（用于键盘导航与删除后的相邻选中） */
export interface BlockLocation {
  slotPath: BlockSlotPath;
  index: number;
  list: BlockNode[];
  ancestors: string[];
}

function listOfSlot(program: BlockProgram, slotPath: BlockSlotPath): BlockNode[] | null {
  let list: BlockNode[];
  if (slotPath.root === "func") {
    const fn = program.functions?.find((f) => f.id === slotPath.funcId);
    if (!fn) return null;
    list = fn.body;
  } else {
    list = program[slotPath.root];
  }
  for (const step of slotPath.steps ?? []) {
    const owner = list.find((n) => n.id === step.blockId);
    if (!owner) return null;
    if (
      step.branch === "body" &&
      (owner.type === "repeat" || owner.type === "while_cond" || owner.type === "for_range")
    ) {
      list = owner.body;
    } else if (step.branch === "thenBody" && owner.type === "if_else") {
      list = owner.thenBody;
    } else if (step.branch === "elseBody" && owner.type === "if_else") {
      list = owner.elseBody;
    } else {
      return null;
    }
  }
  return list;
}

function locateInList(
  list: BlockNode[],
  blockId: string,
  slotPath: BlockSlotPath,
  ancestors: string[],
): BlockLocation | null {
  const index = list.findIndex((n) => n.id === blockId);
  if (index >= 0) {
    return { slotPath, index, list, ancestors };
  }
  for (const node of list) {
    const childAncestors = [...ancestors, node.id];
    const childSlot = (branch: "body" | "thenBody" | "elseBody"): BlockSlotPath => ({
      root: slotPath.root,
      ...(slotPath.funcId ? { funcId: slotPath.funcId } : {}),
      steps: [...(slotPath.steps ?? []), { blockId: node.id, branch }],
    });
    if (node.type === "repeat" || node.type === "while_cond" || node.type === "for_range") {
      const found = locateInList(node.body, blockId, childSlot("body"), childAncestors);
      if (found) return found;
    } else if (node.type === "if_else") {
      const t = locateInList(node.thenBody, blockId, childSlot("thenBody"), childAncestors);
      if (t) return t;
      const e = locateInList(node.elseBody, blockId, childSlot("elseBody"), childAncestors);
      if (e) return e;
    }
  }
  return null;
}

/** 在整个程序中定位积木所在的槽位列表与下标 */
export function locateBlock(program: BlockProgram, blockId: string): BlockLocation | null {
  const roots: BlockSlotPath[] = [{ root: "setup" }, { root: "loop" }];
  for (const fn of program.functions ?? []) {
    roots.push({ root: "func", funcId: fn.id });
  }
  for (const root of roots) {
    const list = listOfSlot(program, root);
    if (!list) continue;
    const found = locateInList(list, blockId, root, []);
    if (found) return found;
  }
  return null;
}

function isContainer(node: BlockNode): boolean {
  return (
    node.type === "repeat" ||
    node.type === "for_range" ||
    node.type === "while_cond" ||
    node.type === "if_else"
  );
}

/** 删除积木后应选中的相邻积木：优先同槽位后一个，其次前一个；若删除的是唯一子积木则回退到父容器 */
export function selectionAfterRemoving(program: BlockProgram, removedId: string): string | null {
  const loc = locateBlock(program, removedId);
  if (!loc) return null;
  if (loc.index < loc.list.length - 1) return loc.list[loc.index + 1].id;
  if (loc.index > 0) return loc.list[loc.index - 1].id;
  const parent = loc.ancestors[loc.ancestors.length - 1];
  return parent ?? null;
}

/** 删除积木并返回新的程序与建议选中的下一块（不修改输入） */
export function removeBlockWithSelection(
  program: BlockProgram,
  blockId: string,
): { program: BlockProgram; nextSelectedId: string | null } {
  const nextSelectedId = selectionAfterRemoving(program, blockId);
  const { program: next, removed } = removeBlockById(program, blockId);
  if (!removed) {
    return { program, nextSelectedId: null };
  }
  return { program: next, nextSelectedId };
}

/** 把焦点移回积木工作区（用于键盘快捷键），不改变滚动位置 */
export function focusWorkspaceShell(shell: HTMLElement | null): void {
  if (!shell) return;
  if (shell.contains(document.activeElement) && document.activeElement !== shell) return;
  shell.focus({ preventScroll: true });
}

/** 删除后把选中切到建议的相邻积木并滚动到可见 */
export function selectAndReveal(
  container: ParentNode | null,
  blockId: string | null,
  onSelect: (id: string | null) => void,
): void {
  onSelect(blockId);
  if (!blockId || !container) return;
  const el = container.querySelector(`[data-block-id="${blockId}"]`);
  if (el instanceof HTMLElement) {
    el.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
}

/** 容器积木（repeat / for_range / while_cond / if_else）才可折叠 */
export function isContainerBlock(node: BlockNode): boolean {
  return isContainer(node);
}

/** 按 DOM 渲染顺序（未折叠、跨 setup/loop/functions）取全部可见积木的 data-block-id */
export function orderedRenderedBlockIds(container: ParentNode | null): string[] {
  if (!container) return [];
  const nodes = container.querySelectorAll("[data-block-id]");
  const out: string[] = [];
  nodes.forEach((el) => {
    const id = el.getAttribute("data-block-id");
    if (id) out.push(id);
  });
  return out;
}

/** 在已渲染顺序中找选中块的上一个/下一个；找不到当前块时退回第一个 */
export function neighborInOrder(
  ordered: readonly string[],
  currentId: string | null,
  delta: -1 | 1,
): string | null {
  if (ordered.length === 0) return null;
  if (!currentId) return delta > 0 ? ordered[0] : ordered[ordered.length - 1];
  const idx = ordered.indexOf(currentId);
  if (idx < 0) return ordered[0];
  const next = idx + delta;
  if (next < 0 || next >= ordered.length) return null;
  return ordered[next];
}

/** 在所属槽位内上移/下移选中积木（不影响其他槽位），锁定或越界时原样返回 */
export function moveBlockInSlot(
  program: BlockProgram,
  blockId: string,
  delta: -1 | 1,
): BlockProgram {
  const loc = locateBlock(program, blockId);
  if (!loc) return program;
  const node = loc.list[loc.index];
  if (!node || node.locked) return program;
  const nextIndex = loc.index + delta;
  if (nextIndex < 0 || nextIndex >= loc.list.length) return program;
  // moveBlockTo 在向下移动时会自动把目标下标左移一位，这里传入移除前的目标位置
  const targetIndex = delta < 0 ? loc.index - 1 : loc.index + 2;
  return moveBlockTo(program, blockId, loc.slotPath, targetIndex);
}

/** 点击左侧积木“快添”时的插入目标 */
export interface QuickAddTarget {
  slotPath: BlockSlotPath;
  index: number;
  label: string;
  anchored: boolean;
}

function fallbackSlotLabel(program: BlockProgram, slot: BlockSlotPath): string {
  if (slot.root === "setup") return "初始化末尾";
  if (slot.root === "loop") return "主循环末尾";
  const fn = program.functions?.find((f) => f.id === slot.funcId);
  return fn ? `子程序 ${fn.name} 末尾` : "子程序末尾";
}

/**
 * 解析快添积木的插入位置：选中普通积木时插入到其后，选中容器时插入到容器体内末尾；
 * 未选中时回退到“快添到”分栏指定的槽位末尾。
 */
export function resolveQuickAddTarget(
  program: BlockProgram,
  selectedBlockId: string | null,
  fallback: BlockSlotPath,
): QuickAddTarget {
  const fallbackList = listOfSlot(program, fallback);
  const fallbackTarget: QuickAddTarget = {
    slotPath: fallback,
    index: fallbackList?.length ?? 0,
    label: fallbackSlotLabel(program, fallback),
    anchored: false,
  };
  if (!selectedBlockId) return fallbackTarget;
  const loc = locateBlock(program, selectedBlockId);
  if (!loc) return fallbackTarget;
  const node = loc.list[loc.index];
  if (!node) return fallbackTarget;
  let branch: "body" | "thenBody" | null = null;
  let childList: BlockNode[] = [];
  let label = "";
  if (node.type === "if_else") {
    branch = "thenBody";
    childList = node.thenBody;
    label = "“如果”分支末尾";
  } else if (
    node.type === "repeat" ||
    node.type === "for_range" ||
    node.type === "while_cond"
  ) {
    branch = "body";
    childList = node.body;
    label =
      node.type === "repeat"
        ? "重复块内末尾"
        : node.type === "for_range"
          ? "计数循环内末尾"
          : "当条件循环内末尾";
  }
  if (branch) {
    return {
      slotPath: {
        root: loc.slotPath.root,
        ...(loc.slotPath.funcId ? { funcId: loc.slotPath.funcId } : {}),
        steps: [...(loc.slotPath.steps ?? []), { blockId: node.id, branch }],
      },
      index: childList.length,
      label,
      anchored: true,
    };
  }
  return {
    slotPath: loc.slotPath,
    index: loc.index + 1,
    label: "选中块之后",
    anchored: true,
  };
}

/** 当前选中块是否可折叠（仅容器块） */
export function canToggleCollapse(program: BlockProgram, blockId: string): boolean {
  const loc = locateBlock(program, blockId);
  if (!loc) return false;
  return isContainer(loc.list[loc.index]);
}

/** 选中块在 DOM 中的折叠按钮元素（用于键盘 ←/→ 驱动与鼠标点击相同的折叠行为） */
export function collapseButtonFor(
  container: ParentNode | null,
  blockId: string,
): HTMLButtonElement | null {
  if (!container) return null;
  const card = container.querySelector(`[data-block-id="${blockId}"]`);
  if (!card) return null;
  const btn = card.querySelector(":scope > .block-row > .block-collapse-btn");
  return btn instanceof HTMLButtonElement ? btn : null;
}
