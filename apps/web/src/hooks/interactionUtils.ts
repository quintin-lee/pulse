import type { BlockNode, ExprNode } from "../blocks/types";

/**
 * Compute deterministic import priority so multi-file drops/selections
 * never clobber debug info (e.g. `.cdb` dropped alongside `.hex`).
 */
export function getImportPriority(fileName: string): number {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".pulseproj")) return 0;
  if (lower.endsWith(".pulseblocks.json")) return 5;
  if (lower.endsWith(".json") || lower.endsWith(".ioc")) return 1;
  if (
    lower.endsWith(".hex") ||
    lower.endsWith(".ihx") ||
    lower.endsWith(".elf") ||
    lower.endsWith(".bin")
  ) {
    return 2;
  }
  if (lower.endsWith(".cdb")) return 3;
  if (lower.endsWith(".c")) return 4;
  return 6;
}

export function sortImportFiles<T extends { name: string }>(files: readonly T[]): T[] {
  return files
    .map((file, index) => ({ file, index, prio: getImportPriority(file.name) }))
    .sort((a, b) => (a.prio !== b.prio ? a.prio - b.prio : a.index - b.index))
    .map((entry) => entry.file);
}

export const ZOOM_STOPS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4] as const;
export const MAX_ZOOM = 4;

export function clampZoom(v: number): number {
  if (!Number.isFinite(v)) return 1;
  const clamped = Math.min(MAX_ZOOM, Math.max(0.5, v));
  return Math.round(clamped * 100) / 100;
}

export function stepZoom(current: number, dir: 1 | -1): number {
  const eps = 0.02;
  if (dir === 1) {
    const next = ZOOM_STOPS.find((stop) => stop > current + eps);
    return next ?? ZOOM_STOPS[ZOOM_STOPS.length - 1];
  }
  for (let i = ZOOM_STOPS.length - 1; i >= 0; i--) {
    if (ZOOM_STOPS[i] < current - eps) return ZOOM_STOPS[i];
  }
  return ZOOM_STOPS[0];
}

export function extractExprDeviceId(expr: ExprNode | null | undefined): string | null {
  if (!expr) return null;
  switch (expr.kind) {
    case "button_pressed":
    case "dip_read":
    case "keypad_scan":
    case "ds18b20_read_c":
    case "ds1302_read":
    case "encoder_step":
    case "encoder_button":
    case "adc_read":
    case "env_sensor_read":
    case "tft_touch":
      return expr.deviceId || null;
    case "at24c02_read":
      return expr.deviceId || extractExprDeviceId(expr.addr);
    case "random_range":
      return extractExprDeviceId(expr.min) ?? extractExprDeviceId(expr.max);
    case "map_range":
      return extractExprDeviceId(expr.value);
    case "binary":
      return extractExprDeviceId(expr.left) ?? extractExprDeviceId(expr.right);
    case "unary":
      return extractExprDeviceId(expr.operand);
    default:
      return null;
  }
}

const EXPR_FIELDS = [
  "cond",
  "value",
  "from",
  "to",
  "r",
  "g",
  "b",
  "x",
  "y",
  "w",
  "h",
  "index",
  "pos",
  "angle",
  "steps",
  "speed",
  "row",
  "col",
  "mask",
  "freq",
  "addr",
  "val",
] as const;

export function extractBlockDeviceId(node: BlockNode | null | undefined): string | null {
  if (!node) return null;
  const rec = node as unknown as Record<string, unknown>;
  if (typeof rec.deviceId === "string" && rec.deviceId.length > 0) {
    return rec.deviceId;
  }
  for (const field of EXPR_FIELDS) {
    const candidate = rec[field];
    if (candidate && typeof candidate === "object" && "kind" in candidate) {
      const id = extractExprDeviceId(candidate as ExprNode);
      if (id) return id;
    }
  }
  return null;
}

export interface PaletteCommand {
  id: string;
  group: string;
  label: string;
  subtitle?: string;
  shortcut?: string;
  keywords?: string;
  disabled?: boolean;
  run: () => void;
}

export function filterPaletteCommands(
  commands: readonly PaletteCommand[],
  query: string,
): PaletteCommand[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return [...commands];

  const scored: Array<{ cmd: PaletteCommand; score: number; index: number }> = [];
  for (let i = 0; i < commands.length; i++) {
    const cmd = commands[i];
    const labelLower = cmd.label.toLowerCase();
    const haystack = [
      labelLower,
      cmd.group.toLowerCase(),
      cmd.subtitle?.toLowerCase() ?? "",
      cmd.keywords?.toLowerCase() ?? "",
      cmd.shortcut?.toLowerCase() ?? "",
    ].join(" ");

    let matched = true;
    let score = 0;
    for (const tok of tokens) {
      if (!haystack.includes(tok)) {
        matched = false;
        break;
      }
      if (labelLower.startsWith(tok)) score += 3;
      else if (labelLower.includes(tok)) score += 2;
      else score += 1;
    }
    if (matched) {
      scored.push({ cmd, score, index: i });
    }
  }

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));
  return scored.map((entry) => entry.cmd);
}
