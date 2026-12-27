import {
  BLOCK_PROGRAM_SCHEMA,
  BINARY_OPS,
  BUZZER_NOTE_FREQ,
  DS1302_FIELD_LABELS,
  TFT_TOUCH_FIELD_LABELS,
  type BlockFunctionDef,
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
  root: "setup" | "loop" | "func";
  funcId?: string;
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
    case "at24c02_read":
      return { ...expr, addr: cloneExpr(expr.addr) };
    case "random_range":
      return { ...expr, min: cloneExpr(expr.min), max: cloneExpr(expr.max) };
    case "map_range":
      return { ...expr, value: cloneExpr(expr.value) };
    default:
      return { ...expr };
  }
}

export function cloneBlockNode(node: BlockNode, reassignIds = false): BlockNode {
  const id = reassignIds ? createBlockId() : node.id;
  switch (node.type) {
    case "repeat":
    case "for_range":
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
    case "wait_until":
      return { ...node, id, cond: cloneExpr(node.cond) };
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
    case "led_matrix_bitmap":
      return { ...node, id, rows: [...node.rows] };
    case "seven_seg_show":
      return { ...node, id, value: cloneExpr(node.value) };
    case "lcd1602_print_expr":
      return { ...node, id, value: cloneExpr(node.value) };
    case "shift595_write":
      return { ...node, id, value: cloneExpr(node.value) };
    case "led_matrix_row":
      return {
        ...node,
        id,
        row: cloneExpr(node.row),
        pattern: cloneExpr(node.pattern),
      };
    case "at24c02_write":
      return {
        ...node,
        id,
        addr: cloneExpr(node.addr),
        value: cloneExpr(node.value),
      };
    case "ds1302_set_time":
      return {
        ...node,
        id,
        hour: cloneExpr(node.hour),
        minute: cloneExpr(node.minute),
        second: cloneExpr(node.second),
      };
    case "oled_print_expr":
      return { ...node, id, value: cloneExpr(node.value) };
    case "ws2812_set_all":
      return {
        ...node,
        id,
        r: cloneExpr(node.r),
        g: cloneExpr(node.g),
        b: cloneExpr(node.b),
      };
    case "ws2812_set_pixel":
      return {
        ...node,
        id,
        index: cloneExpr(node.index),
        r: cloneExpr(node.r),
        g: cloneExpr(node.g),
        b: cloneExpr(node.b),
      };
    case "tft_fill_rect":
      return {
        ...node,
        id,
        x: cloneExpr(node.x),
        y: cloneExpr(node.y),
        w: cloneExpr(node.w),
        h: cloneExpr(node.h),
      };
    case "tft_print_expr":
      return { ...node, id, value: cloneExpr(node.value) };
    case "uart_print_expr":
      return { ...node, id, value: cloneExpr(node.value) };
    case "servo_set_angle":
      return { ...node, id, angle: cloneExpr(node.angle) };
    default:
      return { ...node, id };
  }
}

export function cloneBlockProgram(program: BlockProgram): BlockProgram {
  const out: BlockProgram = {
    schema: BLOCK_PROGRAM_SCHEMA,
    name: program.name,
    setup: program.setup.map((n) => cloneBlockNode(n)),
    loop: program.loop.map((n) => cloneBlockNode(n)),
  };
  if (program.functions && program.functions.length > 0) {
    out.functions = program.functions.map((fn) => ({
      id: fn.id,
      name: fn.name,
      body: fn.body.map((n) => cloneBlockNode(n)),
    }));
  }
  return out;
}

function resolveSlotArray(
  program: BlockProgram,
  path: BlockSlotPath,
): BlockNode[] | null {
  let list: BlockNode[];
  if (path.root === "func") {
    const fn = program.functions?.find((f) => f.id === path.funcId);
    if (!fn) return null;
    list = fn.body;
  } else {
    list = program[path.root];
  }
  for (const step of path.steps ?? []) {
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
      if (item.locked) {
        out.push(item);
        continue;
      }
      removed = item;
      continue;
    }
    if (item.type === "repeat" || item.type === "while_cond" || item.type === "for_range") {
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

function findInList(list: readonly BlockNode[], blockId: string): BlockNode | null {
  for (const item of list) {
    if (item.id === blockId) return item;
    if (item.type === "repeat" || item.type === "while_cond" || item.type === "for_range") {
      const found = findInList(item.body, blockId);
      if (found) return found;
    } else if (item.type === "if_else") {
      const found = findInList(item.thenBody, blockId) ?? findInList(item.elseBody, blockId);
      if (found) return found;
    }
  }
  return null;
}

export function findBlockById(program: BlockProgram, blockId: string): BlockNode | null {
  const inMain = findInList(program.setup, blockId) ?? findInList(program.loop, blockId);
  if (inMain) return inMain;
  if (program.functions) {
    for (const fn of program.functions) {
      const found = findInList(fn.body, blockId);
      if (found) return found;
    }
  }
  return null;
}

export function removeBlockById(
  program: BlockProgram,
  blockId: string,
): { program: BlockProgram; removed: BlockNode | null } {
  const s = removeFromList(program.setup, blockId);
  const l = removeFromList(program.loop, blockId);
  let removed = s.removed ?? l.removed;
  let nextFunctions = program.functions;
  if (program.functions && program.functions.length > 0) {
    nextFunctions = program.functions.map((fn) => {
      const f = removeFromList(fn.body, blockId);
      if (f.removed) removed = f.removed;
      return f.removed ? { ...fn, body: f.list } : fn;
    });
  }
  if (!removed) return { program, removed: null };
  return {
    program: {
      ...program,
      setup: s.list,
      loop: l.list,
      ...(nextFunctions ? { functions: nextFunctions } : {}),
    },
    removed,
  };
}

function containsBlockId(node: BlockNode, targetId: string): boolean {
  if (node.id === targetId) return true;
  if (node.type === "repeat" || node.type === "while_cond" || node.type === "for_range") {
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

export function moveBlockTo(
  program: BlockProgram,
  blockId: string,
  targetSlot: BlockSlotPath,
  index: number,
): BlockProgram {
  const sourceNode = findBlockById(program, blockId);
  if (!sourceNode || sourceNode.locked) return program;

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
    if (item.type === "repeat" || item.type === "while_cond" || item.type === "for_range") {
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
    ...(program.functions
      ? {
          functions: program.functions.map((fn) => ({
            ...fn,
            body: updateInList(fn.body, blockId, updater),
          })),
        }
      : {}),
  };
}

function duplicateInList(
  list: BlockNode[],
  blockId: string,
): { list: BlockNode[]; done: boolean; newId: string | null } {
  const out: BlockNode[] = [];
  let done = false;
  let newId: string | null = null;
  for (const item of list) {
    if (item.id === blockId) {
      const copy = cloneBlockNode(item, true);
      out.push(item);
      out.push(copy);
      done = true;
      newId = copy.id;
      continue;
    }
    if (item.type === "repeat" || item.type === "while_cond" || item.type === "for_range") {
      const sub = duplicateInList(item.body, blockId);
      if (sub.done) {
        done = true;
        newId = sub.newId;
      }
      out.push({ ...item, body: sub.list });
    } else if (item.type === "if_else") {
      const t = duplicateInList(item.thenBody, blockId);
      const e = duplicateInList(item.elseBody, blockId);
      if (t.done || e.done) {
        done = true;
        newId = t.newId ?? e.newId;
      }
      out.push({ ...item, thenBody: t.list, elseBody: e.list });
    } else {
      out.push(item);
    }
  }
  return { list: out, done, newId };
}

/** 复制积木并返回新副本的 id（便于复制后自动选中与定位） */
export function duplicateBlockWithNewId(
  program: BlockProgram,
  blockId: string,
): { program: BlockProgram; newId: string | null } {
  const s = duplicateInList(program.setup, blockId);
  if (s.done) return { program: { ...program, setup: s.list }, newId: s.newId };
  const l = duplicateInList(program.loop, blockId);
  if (l.done) return { program: { ...program, loop: l.list }, newId: l.newId };
  if (program.functions) {
    for (let i = 0; i < program.functions.length; i++) {
      const f = duplicateInList(program.functions[i].body, blockId);
      if (f.done) {
        const nextFunctions = program.functions.map((fn, idx) =>
          idx === i ? { ...fn, body: f.list } : fn,
        );
        return { program: { ...program, functions: nextFunctions }, newId: f.newId };
      }
    }
  }
  return { program, newId: null };
}

export function duplicateBlockById(program: BlockProgram, blockId: string): BlockProgram {
  return duplicateBlockWithNewId(program, blockId).program;
}

function renameCallsInList(list: BlockNode[], oldKey: string, newName: string): BlockNode[] {
  return list.map((item) => {
    if (item.type === "call_func" && sanitizeVarName(item.funcName) === oldKey) {
      return { ...item, funcName: newName };
    }
    if (item.type === "repeat" || item.type === "while_cond" || item.type === "for_range") {
      return { ...item, body: renameCallsInList(item.body, oldKey, newName) };
    }
    if (item.type === "if_else") {
      return {
        ...item,
        thenBody: renameCallsInList(item.thenBody, oldKey, newName),
        elseBody: renameCallsInList(item.elseBody, oldKey, newName),
      };
    }
    return item;
  });
}

export function addFunctionDef(
  program: BlockProgram,
  name?: string,
): { program: BlockProgram; funcId: string } {
  const existing = program.functions ?? [];
  const usedNames = new Set(existing.map((f) => sanitizeVarName(f.name)));
  let candidate = sanitizeVarName(name ?? "my_func");
  if (usedNames.has(candidate)) {
    let idx = 2;
    while (usedNames.has(`${candidate}_${idx}`)) idx++;
    candidate = `${candidate}_${idx}`;
  }
  const funcId = createBlockId("fn");
  const nextFn: BlockFunctionDef = { id: funcId, name: candidate, body: [] };
  return {
    program: { ...program, functions: [...existing, nextFn] },
    funcId,
  };
}

export function renameFunctionDef(
  program: BlockProgram,
  funcId: string,
  newName: string,
): BlockProgram {
  const existing = program.functions ?? [];
  const target = existing.find((f) => f.id === funcId);
  if (!target) return program;
  const cleaned = sanitizeVarName(newName);
  const oldKey = sanitizeVarName(target.name);
  if (cleaned === oldKey && target.name === cleaned) return program;
  return {
    ...program,
    setup: renameCallsInList(program.setup, oldKey, cleaned),
    loop: renameCallsInList(program.loop, oldKey, cleaned),
    functions: existing.map((f) =>
      f.id === funcId
        ? { ...f, name: cleaned, body: renameCallsInList(f.body, oldKey, cleaned) }
        : { ...f, body: renameCallsInList(f.body, oldKey, cleaned) },
    ),
  };
}

export function removeFunctionDef(program: BlockProgram, funcId: string): BlockProgram {
  const existing = program.functions ?? [];
  const next = existing.filter((f) => f.id !== funcId);
  if (next.length === existing.length) return program;
  const out: BlockProgram = { ...program };
  if (next.length > 0) out.functions = next;
  else delete out.functions;
  return out;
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
    case "at24c02_read":
      collectExprVars(expr.addr, out);
      break;
    case "random_range":
      collectExprVars(expr.min, out);
      collectExprVars(expr.max, out);
      break;
    case "map_range":
      collectExprVars(expr.value, out);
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
      case "led_matrix_row":
        collectExprVars(node.row, out);
        collectExprVars(node.pattern, out);
        break;
      case "at24c02_write":
        collectExprVars(node.addr, out);
        collectExprVars(node.value, out);
        break;
      case "ds1302_set_time":
        collectExprVars(node.hour, out);
        collectExprVars(node.minute, out);
        collectExprVars(node.second, out);
        break;
      case "oled_print_expr":
        collectExprVars(node.value, out);
        break;
      case "ws2812_set_all":
        collectExprVars(node.r, out);
        collectExprVars(node.g, out);
        collectExprVars(node.b, out);
        break;
      case "ws2812_set_pixel":
        collectExprVars(node.index, out);
        collectExprVars(node.r, out);
        collectExprVars(node.g, out);
        collectExprVars(node.b, out);
        break;
      case "tft_fill_rect":
        collectExprVars(node.x, out);
        collectExprVars(node.y, out);
        collectExprVars(node.w, out);
        collectExprVars(node.h, out);
        break;
      case "tft_print_expr":
        collectExprVars(node.value, out);
        break;
      case "uart_print_expr":
        collectExprVars(node.value, out);
        break;
      case "servo_set_angle":
        collectExprVars(node.angle, out);
        break;
      case "repeat":
        collectListVars(node.body, out);
        break;
      case "wait_until":
        collectExprVars(node.cond, out);
        break;
      case "for_range":
        out.add(sanitizeVarName(node.varName));
        collectListVars(node.body, out);
        break;
      case "lcd1602_print_expr":
        collectExprVars(node.value, out);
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
  for (const fn of program.functions ?? []) {
    collectListVars(fn.body, vars);
  }
  return Array.from(vars).sort();
}

const VALID_BLOCK_TYPES = new Set<string>([
  "delay_ms",
  "repeat",
  "for_range",
  "break_loop",
  "continue_loop",
  "while_cond",
  "wait_until",
  "if_else",
  "comment",
  "call_func",
  "var_set",
  "var_change",
  "pin_write",
  "pin_toggle",
  "port_write",
  "led_array_write",
  "led_array_pattern",
  "led_array_bit",
  "seven_seg_show",
  "lcd1602_print",
  "lcd1602_print_expr",
  "lcd1602_clear",
  "rgb_led_set",
  "traffic_light_set",
  "servo_set_angle",
  "buzzer_beep",
  "buzzer_note",
  "shift595_write",
  "stepper_step",
  "dc_motor_set",
  "led_matrix_row",
  "led_matrix_bitmap",
  "at24c02_write",
  "ds1302_set_time",
  "oled_clear",
  "oled_print",
  "oled_print_expr",
  "ws2812_set_all",
  "ws2812_set_pixel",
  "ws2812_show",
  "tft_clear",
  "tft_fill_rect",
  "tft_print",
  "tft_print_expr",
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
    case "keypad_scan":
    case "ds18b20_read_c":
      return typeof obj.deviceId === "string";
    case "at24c02_read":
      return typeof obj.deviceId === "string" && isValidExpr(obj.addr, depth + 1);
    case "ds1302_read":
      return (
        typeof obj.deviceId === "string" &&
        typeof obj.field === "string" &&
        obj.field in DS1302_FIELD_LABELS
      );
    case "tft_touch":
      return (
        typeof obj.deviceId === "string" &&
        typeof obj.field === "string" &&
        obj.field in TFT_TOUCH_FIELD_LABELS
      );
    case "encoder_step":
    case "encoder_button":
    case "adc_read":
    case "env_sensor_read":
      return typeof obj.deviceId === "string";
    case "uart_available":
    case "uart_read":
      return true;
    case "random_range":
      return isValidExpr(obj.min, depth + 1) && isValidExpr(obj.max, depth + 1);
    case "map_range":
      return (
        isValidExpr(obj.value, depth + 1) &&
        typeof obj.inMin === "number" &&
        Number.isFinite(obj.inMin) &&
        typeof obj.inMax === "number" &&
        Number.isFinite(obj.inMax) &&
        typeof obj.outMin === "number" &&
        Number.isFinite(obj.outMin) &&
        typeof obj.outMax === "number" &&
        Number.isFinite(obj.outMax)
      );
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
    if (obj.disabled !== undefined && typeof obj.disabled !== "boolean") return false;
    if (obj.locked !== undefined && typeof obj.locked !== "boolean") return false;
    if (typeof obj.type !== "string" || !VALID_BLOCK_TYPES.has(obj.type)) {
      return false;
    }
    if (obj.type === "repeat" && !isValidBlockList(obj.body, depth + 1)) {
      return false;
    }
    if (
      obj.type === "for_range" &&
      (typeof obj.varName !== "string" ||
        !obj.varName.trim() ||
        typeof obj.from !== "number" ||
        !Number.isFinite(obj.from) ||
        typeof obj.to !== "number" ||
        !Number.isFinite(obj.to) ||
        typeof obj.step !== "number" ||
        !Number.isFinite(obj.step) ||
        !isValidBlockList(obj.body, depth + 1))
    ) {
      return false;
    }
    if (obj.type === "var_set" && !isValidExpr(obj.value, 0)) {
      return false;
    }
    if (obj.type === "lcd1602_print_expr" && !isValidExpr(obj.value, 0)) {
      return false;
    }
    if (
      obj.type === "at24c02_write" &&
      (!isValidExpr(obj.addr, 0) || !isValidExpr(obj.value, 0))
    ) {
      return false;
    }
    if (
      obj.type === "ds1302_set_time" &&
      (!isValidExpr(obj.hour, 0) ||
        !isValidExpr(obj.minute, 0) ||
        !isValidExpr(obj.second, 0))
    ) {
      return false;
    }
    if (obj.type === "oled_print_expr" && !isValidExpr(obj.value, 0)) {
      return false;
    }
    if (
      obj.type === "ws2812_set_all" &&
      (!isValidExpr(obj.r, 0) || !isValidExpr(obj.g, 0) || !isValidExpr(obj.b, 0))
    ) {
      return false;
    }
    if (
      obj.type === "ws2812_set_pixel" &&
      (typeof obj.deviceId !== "string" ||
        !isValidExpr(obj.index, 0) ||
        !isValidExpr(obj.r, 0) ||
        !isValidExpr(obj.g, 0) ||
        !isValidExpr(obj.b, 0))
    ) {
      return false;
    }
    if (obj.type === "ws2812_show" && typeof obj.deviceId !== "string") {
      return false;
    }
    if (
      obj.type === "tft_clear" &&
      (typeof obj.deviceId !== "string" ||
        typeof obj.color !== "number" ||
        !Number.isFinite(obj.color))
    ) {
      return false;
    }
    if (
      obj.type === "tft_fill_rect" &&
      (typeof obj.deviceId !== "string" ||
        typeof obj.color !== "number" ||
        !Number.isFinite(obj.color) ||
        !isValidExpr(obj.x, 0) ||
        !isValidExpr(obj.y, 0) ||
        !isValidExpr(obj.w, 0) ||
        !isValidExpr(obj.h, 0))
    ) {
      return false;
    }
    if (
      obj.type === "tft_print" &&
      (typeof obj.deviceId !== "string" ||
        typeof obj.x !== "number" ||
        !Number.isFinite(obj.x) ||
        typeof obj.y !== "number" ||
        !Number.isFinite(obj.y) ||
        typeof obj.text !== "string" ||
        typeof obj.color !== "number" ||
        !Number.isFinite(obj.color) ||
        typeof obj.bg !== "number" ||
        !Number.isFinite(obj.bg))
    ) {
      return false;
    }
    if (
      obj.type === "tft_print_expr" &&
      (typeof obj.deviceId !== "string" ||
        typeof obj.x !== "number" ||
        !Number.isFinite(obj.x) ||
        typeof obj.y !== "number" ||
        !Number.isFinite(obj.y) ||
        typeof obj.label !== "string" ||
        typeof obj.color !== "number" ||
        !Number.isFinite(obj.color) ||
        typeof obj.bg !== "number" ||
        !Number.isFinite(obj.bg) ||
        !isValidExpr(obj.value, 0))
    ) {
      return false;
    }
    if (
      obj.type === "led_array_pattern" &&
      (typeof obj.deviceId !== "string" ||
        typeof obj.mask !== "number" ||
        !Number.isFinite(obj.mask))
    ) {
      return false;
    }
    if (
      obj.type === "buzzer_note" &&
      (typeof obj.deviceId !== "string" ||
        typeof obj.note !== "string" ||
        !(obj.note in BUZZER_NOTE_FREQ) ||
        typeof obj.beatMs !== "number" ||
        !Number.isFinite(obj.beatMs))
    ) {
      return false;
    }
    if (
      obj.type === "led_matrix_bitmap" &&
      (typeof obj.deviceId !== "string" ||
        !Array.isArray(obj.rows) ||
        obj.rows.length !== 8 ||
        !obj.rows.every((r) => typeof r === "number" && Number.isFinite(r)) ||
        typeof obj.holdMs !== "number" ||
        !Number.isFinite(obj.holdMs))
    ) {
      return false;
    }
    if (obj.type === "wait_until" && !isValidExpr(obj.cond, 0)) {
      return false;
    }
    if (
      obj.type === "traffic_light_set" &&
      (typeof obj.deviceId !== "string" ||
        typeof obj.red !== "boolean" ||
        typeof obj.yellow !== "boolean" ||
        typeof obj.green !== "boolean")
    ) {
      return false;
    }
    if (
      obj.type === "servo_set_angle" &&
      (typeof obj.deviceId !== "string" || !isValidExpr(obj.angle, 0))
    ) {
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

export function setProgramBlocksLocked(
  program: BlockProgram,
  locked: boolean,
): BlockProgram {
  const mapList = (list: BlockNode[]): BlockNode[] =>
    list.map((item) => {
      const base: BlockNode =
        item.type === "repeat" || item.type === "while_cond" || item.type === "for_range"
          ? { ...item, body: mapList(item.body) }
          : item.type === "if_else"
            ? {
                ...item,
                thenBody: mapList(item.thenBody),
                elseBody: mapList(item.elseBody),
              }
            : { ...item };
      if (locked) {
        return { ...base, locked: true };
      }
      const next = { ...base };
      delete next.locked;
      return next;
    });
  return {
    ...program,
    setup: mapList(program.setup),
    loop: mapList(program.loop),
    ...(program.functions
      ? {
          functions: program.functions.map((fn) => ({
            ...fn,
            body: mapList(fn.body),
          })),
        }
      : {}),
  };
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
  let functions: BlockFunctionDef[] | undefined;
  if (obj.functions !== undefined) {
    if (!Array.isArray(obj.functions)) {
      return { ok: false, error: "blockProgram.functions 必须为数组" };
    }
    functions = [];
    for (const fnRaw of obj.functions) {
      if (!fnRaw || typeof fnRaw !== "object") {
        return { ok: false, error: "blockProgram.functions 中存在无效子程序定义" };
      }
      const fn = fnRaw as Record<string, unknown>;
      if (typeof fn.id !== "string" || !fn.id.trim()) {
        return { ok: false, error: "子程序缺少有效 id" };
      }
      if (typeof fn.name !== "string" || !fn.name.trim()) {
        return { ok: false, error: "子程序缺少有效名称" };
      }
      if (!isValidBlockList(fn.body, 0)) {
        return { ok: false, error: `子程序 "${fn.name}" 的积木列表无效` };
      }
      functions.push({ id: fn.id, name: fn.name, body: fn.body });
    }
  }
  return {
    ok: true,
    program: cloneBlockProgram({
      schema: BLOCK_PROGRAM_SCHEMA,
      name: typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : "Pulse Blocks",
      setup: obj.setup,
      loop: obj.loop,
      ...(functions && functions.length > 0 ? { functions } : {}),
    }),
  };
}
