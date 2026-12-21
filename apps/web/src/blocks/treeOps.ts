import {
  BLOCK_PROGRAM_SCHEMA,
  BINARY_OPS,
  type BlockNode,
  type BlockProgram,
  type ExprNode,
} from "./types";

export type BlockBranchName = "body" | "thenBody" | "elseBody";

export interface BlockSlotStep {
  blockId: string;
  branch: BlockBranchName;
}

export interface BlockSlotPath {
  root: "setup" | "loop";
  steps?: BlockSlotStep[];
}

let idCounter = 1;

export function createBlockId(prefix = "b"): string {
  const n = idCounter++;
  const rand = Math.floor(Math.random() * 0xffff)
    .toString(16)
    .padStart(4, "0");
  return `${prefix}_${n}_${rand}`;
}

export function createEmptyProgram(name = "Pulse 图形化工程"): BlockProgram {
  return {
    schema: BLOCK_PROGRAM_SCHEMA,
    name,
    setup: [],
    loop: [],
  };
}

function cloneExpr(expr: ExprNode): ExprNode {
  switch (expr.kind) {
    case "binary":
      return {
        ...expr,
        left: cloneExpr(expr.left),
        right: cloneExpr(expr.right),
      };
    case "unary":
      return { ...expr, operand: cloneExpr(expr.operand) };
    default:
      return { ...expr };
  }
}

export function cloneBlockNode(node: BlockNode, reassignIds = false): BlockNode {
  const id = reassignIds ? createBlockId() : node.id;
  switch (node.type) {
    case "repeat":
      return {
        ...node,
        id,
        body: node.body.map((c) => cloneBlockNode(c, reassignIds)),
      };
    case "while_cond":
      return {
        ...node,
        id,
        cond: cloneExpr(node.cond),
        body: node.body.map((c) => cloneBlockNode(c, reassignIds)),
      };
    case "if_else":
      return {
        ...node,
        id,
        cond: cloneExpr(node.cond),
        thenBody: node.thenBody.map((c) => cloneBlockNode(c, reassignIds)),
        elseBody: node.elseBody.map((c) => cloneBlockNode(c, reassignIds)),
      };
    case "var_set":
      return { ...node, id, value: cloneExpr(node.value) };
    case "port_write":
      return { ...node, id, value: cloneExpr(node.value) };
    case "led_array_write":
      return { ...node, id, mask: cloneExpr(node.mask) };
    case "seven_seg_show":
      return { ...node, id, value: cloneExpr(node.value) };
    case "shift595_write":
      return { ...node, id, value: cloneExpr(node.value) };
    case "uart_print_expr":
      return { ...node, id, value: cloneExpr(node.value) };
    default:
      return { ...node, id };
  }
}

export function cloneBlockProgram(program: BlockProgram): BlockProgram {
  return {
    schema: BLOCK_PROGRAM_SCHEMA,
    name: program.name,
    setup: program.setup.map((n) => cloneBlockNode(n)),
    loop: program.loop.map((n) => cloneBlockNode(n)),
  };
}

function resolveSlotArray(
  program: BlockProgram,
  path: BlockSlotPath,
): BlockNode[] | null {
  let list: BlockNode[] = program[path.root];
  for (const step of path.steps ?? []) {
    const owner = list.find((n) => n.id === step.blockId);
    if (!owner) return null;
    if (step.branch === "body" && (owner.type === "repeat" || owner.type === "while_cond")) {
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

export function insertBlockAt(
  program: BlockProgram,
  targetSlot: BlockSlotPath,
  index: number,
  node: BlockNode,
): BlockProgram {
  const next = cloneBlockProgram(program);
  const list = resolveSlotArray(next, targetSlot);
  if (!list) return program;
  const clamped = Math.max(0, Math.min(list.length, index));
  list.splice(clamped, 0, cloneBlockNode(node));
  return next;
}

function removeFromList(
  list: BlockNode[],
  blockId: string,
): { removed: BlockNode | null; list: BlockNode[] } {
  let removed: BlockNode | null = null;
  const out: BlockNode[] = [];
  for (const item of list) {
    if (item.id === blockId) {
      removed = item;
      continue;
    }
    if (item.type === "repeat" || item.type === "while_cond") {
      const sub = removeFromList(item.body, blockId);
      if (sub.removed) removed = sub.removed;
      out.push({ ...item, body: sub.list });
    } else if (item.type === "if_else") {
      const t = removeFromList(item.thenBody, blockId);
      const e = removeFromList(item.elseBody, blockId);
      if (t.removed) removed = t.removed;
      if (e.removed) removed = e.removed;
      out.push({ ...item, thenBody: t.list, elseBody: e.list });
    } else {
      out.push(item);
    }
  }
  return { removed, list: out };
}

export function removeBlockById(
  program: BlockProgram,
  blockId: string,
): { program: BlockProgram; removed: BlockNode | null } {
  const s = removeFromList(program.setup, blockId);
  const l = removeFromList(program.loop, blockId);
  const removed = s.removed ?? l.removed;
  if (!removed) return { program, removed: null };
  return {
    program: { ...program, setup: s.list, loop: l.list },
    removed,
  };
}

function containsBlockId(node: BlockNode, targetId: string): boolean {
  if (node.id === targetId) return true;
  if (node.type === "repeat" || node.type === "while_cond") {
    return node.body.some((c) => containsBlockId(c, targetId));
  }
  if (node.type === "if_else") {
    return (
      node.thenBody.some((c) => containsBlockId(c, targetId)) ||
      node.elseBody.some((c) => containsBlockId(c, targetId))
    );
  }
  return false;
}

function findBlockById(list: readonly BlockNode[], id: string): BlockNode | null {
  for (const item of list) {
    if (item.id === id) return item;
    if (item.type === "repeat" || item.type === "while_cond") {
      const found = findBlockById(item.body, id);
      if (found) return found;
    } else if (item.type === "if_else") {
      const found = findBlockById(item.thenBody, id) ?? findBlockById(item.elseBody, id);
      if (found) return found;
    }
  }
  return null;
}

export function moveBlockTo(
  program: BlockProgram,
  blockId: string,
  targetSlot: BlockSlotPath,
  index: number,
): BlockProgram {
  const sourceNode =
    findBlockById(program.setup, blockId) ?? findBlockById(program.loop, blockId);
  if (!sourceNode) return program;

  // 禁止把容器积木拖进自身或自身后代节点，避免成环丢失整棵子树
  for (const step of targetSlot.steps ?? []) {
    if (containsBlockId(sourceNode, step.blockId)) return program;
  }

  // 同槽位向下移动时，先移除会使目标索引左移 1 位
  const origList = resolveSlotArray(program, targetSlot);
  let adjustedIndex = index;
  if (origList) {
    const origIdx = origList.findIndex((n) => n.id === blockId);
    if (origIdx >= 0 && origIdx < index) {
      adjustedIndex = index - 1;
    }
  }

  const { program: without, removed } = removeBlockById(program, blockId);
  if (!removed) return program;
  return insertBlockAt(without, targetSlot, adjustedIndex, removed);
}

function updateInList(
  list: BlockNode[],
  blockId: string,
  updater: (node: BlockNode) => BlockNode,
): BlockNode[] {
  return list.map((item) => {
    if (item.id === blockId) {
      return updater(cloneBlockNode(item));
    }
    if (item.type === "repeat" || item.type === "while_cond") {
      return { ...item, body: updateInList(item.body, blockId, updater) };
    }
    if (item.type === "if_else") {
      return {
        ...item,
        thenBody: updateInList(item.thenBody, blockId, updater),
        elseBody: updateInList(item.elseBody, blockId, updater),
      };
    }
    return item;
  });
}

export function updateBlockById(
  program: BlockProgram,
  blockId: string,
  updater: (node: BlockNode) => BlockNode,
): BlockProgram {
  return {
    ...program,
    setup: updateInList(program.setup, blockId, updater),
    loop: updateInList(program.loop, blockId, updater),
  };
}

function duplicateInList(list: BlockNode[], blockId: string): { list: BlockNode[]; done: boolean } {
  const out: BlockNode[] = [];
  let done = false;
  for (const item of list) {
    if (item.id === blockId) {
      out.push(item);
      out.push(cloneBlockNode(item, true));
      done = true;
      continue;
    }
    if (item.type === "repeat" || item.type === "while_cond") {
      const sub = duplicateInList(item.body, blockId);
      if (sub.done) done = true;
      out.push({ ...item, body: sub.list });
    } else if (item.type === "if_else") {
      const t = duplicateInList(item.thenBody, blockId);
      const e = duplicateInList(item.elseBody, blockId);
      if (t.done || e.done) done = true;
      out.push({ ...item, thenBody: t.list, elseBody: e.list });
    } else {
      out.push(item);
    }
  }
  return { list: out, done };
}

export function duplicateBlockById(program: BlockProgram, blockId: string): BlockProgram {
  const s = duplicateInList(program.setup, blockId);
  if (s.done) return { ...program, setup: s.list };
  const l = duplicateInList(program.loop, blockId);
  if (l.done) return { ...program, loop: l.list };
  return program;
}

export function sanitizeVarName(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9_]/g, "_");
  if (!cleaned) return "v";
  return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
}

function collectExprVars(expr: ExprNode, out: Set<string>): void {
  switch (expr.kind) {
    case "var":
      out.add(sanitizeVarName(expr.name));
      break;
    case "binary":
      collectExprVars(expr.left, out);
      collectExprVars(expr.right, out);
      break;
    case "unary":
      collectExprVars(expr.operand, out);
      break;
    default:
      break;
  }
}

function collectListVars(list: readonly BlockNode[], out: Set<string>): void {
  for (const node of list) {
    switch (node.type) {
      case "var_set":
        out.add(sanitizeVarName(node.name));
        collectExprVars(node.value, out);
        break;
      case "var_change":
        out.add(sanitizeVarName(node.name));
        break;
      case "port_write":
        collectExprVars(node.value, out);
        break;
      case "led_array_write":
        collectExprVars(node.mask, out);
        break;
      case "seven_seg_show":
        collectExprVars(node.value, out);
        break;
      case "shift595_write":
        collectExprVars(node.value, out);
        break;
      case "uart_print_expr":
        collectExprVars(node.value, out);
        break;
      case "repeat":
        collectListVars(node.body, out);
        break;
      case "while_cond":
        collectExprVars(node.cond, out);
        collectListVars(node.body, out);
        break;
      case "if_else":
        collectExprVars(node.cond, out);
        collectListVars(node.thenBody, out);
        collectListVars(node.elseBody, out);
        break;
      default:
        break;
    }
  }
}

export function collectVarNames(program: BlockProgram): string[] {
  const vars = new Set<string>();
  collectListVars(program.setup, vars);
  collectListVars(program.loop, vars);
  return Array.from(vars).sort();
}

const VALID_BLOCK_TYPES = new Set<string>([
  "delay_ms",
  "repeat",
  "while_cond",
  "if_else",
  "comment",
  "var_set",
  "var_change",
  "pin_write",
  "pin_toggle",
  "port_write",
  "led_array_write",
  "led_array_bit",
  "seven_seg_show",
  "lcd1602_print",
  "lcd1602_clear",
  "rgb_led_set",
  "buzzer_beep",
  "shift595_write",
  "stepper_step",
  "dc_motor_set",
  "uart_init",
  "uart_print",
  "uart_print_expr",
]);

function isValidExpr(raw: unknown, depth: number): raw is ExprNode {
  if (depth > 24 || !raw || typeof raw !== "object") return false;
  const obj = raw as Record<string, unknown>;
  switch (obj.kind) {
    case "number":
      return typeof obj.value === "number" && Number.isFinite(obj.value);
    case "var":
      return typeof obj.name === "string" && obj.name.trim().length > 0;
    case "pin_read":
      return typeof obj.pin === "string" && obj.pin.trim().length > 0;
    case "port_read":
      return typeof obj.port === "string" && obj.port.trim().length > 0;
    case "button_pressed":
    case "dip_read":
      return (
        typeof obj.deviceId === "string" &&
        typeof obj.index === "number" &&
        Number.isInteger(obj.index)
      );
    case "uart_available":
    case "uart_read":
      return true;
    case "binary":
      return (
        typeof obj.op === "string" &&
        (BINARY_OPS as readonly string[]).includes(obj.op) &&
        isValidExpr(obj.left, depth + 1) &&
        isValidExpr(obj.right, depth + 1)
      );
    case "unary":
      return (
        (obj.op === "~" || obj.op === "!") && isValidExpr(obj.operand, depth + 1)
      );
    default:
      return false;
  }
}

function isValidBlockList(raw: unknown, depth: number): raw is BlockNode[] {
  if (depth > 24 || !Array.isArray(raw)) return false;
  for (const item of raw) {
    if (!item || typeof item !== "object") return false;
    const obj = item as Record<string, unknown>;
    if (typeof obj.id !== "string" || !obj.id.trim()) return false;
    if (typeof obj.type !== "string" || !VALID_BLOCK_TYPES.has(obj.type)) {
      return false;
    }
    if (obj.type === "repeat" && !isValidBlockList(obj.body, depth + 1)) {
      return false;
    }
    if (
      obj.type === "while_cond" &&
      (!isValidExpr(obj.cond, 0) || !isValidBlockList(obj.body, depth + 1))
    ) {
      return false;
    }
    if (
      obj.type === "if_else" &&
      (!isValidExpr(obj.cond, 0) ||
        !isValidBlockList(obj.thenBody, depth + 1) ||
        !isValidBlockList(obj.elseBody, depth + 1))
    ) {
      return false;
    }
  }
  return true;
}

export function validateBlockProgram(raw: unknown):
  | { ok: true; program: BlockProgram }
  | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "blockProgram 必须为对象" };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schema !== BLOCK_PROGRAM_SCHEMA) {
    return {
      ok: false,
      error: `不支持的积木程序格式: ${String(obj.schema ?? "(缺失)")}（期望 ${BLOCK_PROGRAM_SCHEMA}）`,
    };
  }
  if (!isValidBlockList(obj.setup, 0)) {
    return { ok: false, error: "blockProgram.setup 积木列表无效" };
  }
  if (!isValidBlockList(obj.loop, 0)) {
    return { ok: false, error: "blockProgram.loop 积木列表无效" };
  }
  return {
    ok: true,
    program: cloneBlockProgram({
      schema: BLOCK_PROGRAM_SCHEMA,
      name: typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : "Pulse Blocks",
      setup: obj.setup,
      loop: obj.loop,
    }),
  };
}
