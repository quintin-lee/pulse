import { validateBlockProgram } from "../blocks/treeOps";
import type { BlockProgram } from "../blocks/types";
import { validateBoardConfig, type BoardConfig } from "./schema";

export const PULSE_PROJECT_SCHEMA = "pulseproj/v1" as const;

export interface PulseProjectBundle {
  schema: typeof PULSE_PROJECT_SCHEMA;
  exportedAt: string;
  name: string;
  mcuId: string;
  boardConfig: BoardConfig;
  sourceFile: string;
  sourceCode: string;
  breakpoints: number[];
  programmingMode?: "c" | "blocks";
  blockProgram?: BlockProgram;
}

export function serializeProjectBundle(
  input: Omit<PulseProjectBundle, "schema" | "exportedAt"> & { exportedAt?: string },
): string {
  const bundle: PulseProjectBundle = {
    schema: PULSE_PROJECT_SCHEMA,
    exportedAt: input.exportedAt ?? new Date().toISOString(),
    name: input.name.trim() || "pulse-project",
    mcuId: input.mcuId,
    boardConfig: input.boardConfig,
    sourceFile: input.sourceFile || "main.c",
    sourceCode: input.sourceCode ?? "",
    breakpoints: Array.from(new Set(input.breakpoints.filter((a) => Number.isInteger(a) && a >= 0))).sort(
      (a, b) => a - b,
    ),
    ...(input.programmingMode ? { programmingMode: input.programmingMode } : {}),
    ...(input.blockProgram ? { blockProgram: input.blockProgram } : {}),
  };
  return JSON.stringify(bundle, null, 2);
}

export function parseProjectBundle(rawText: string): {
  ok: true;
  bundle: PulseProjectBundle;
} | {
  ok: false;
  error: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (e) {
    return { ok: false, error: `JSON 解析失败: ${String(e)}` };
  }
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, error: "无效的工程文件：根节点必须为 JSON 对象" };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== PULSE_PROJECT_SCHEMA) {
    return {
      ok: false,
      error: `不支持的工程格式版本: ${String(obj.schema ?? "(缺失)")}（期望 ${PULSE_PROJECT_SCHEMA}）`,
    };
  }
  if (typeof obj.mcuId !== "string" || !obj.mcuId.trim()) {
    return { ok: false, error: "工程文件缺少有效的 mcuId" };
  }
  const board = obj.boardConfig as Record<string, unknown> | undefined;
  if (!board || typeof board !== "object" || !Array.isArray(board.devices)) {
    return { ok: false, error: "工程文件缺少有效的 boardConfig.devices" };
  }
  try {
    validateBoardConfig(board as unknown as BoardConfig);
  } catch (err) {
    return { ok: false, error: `工程板卡配置无效: ${err instanceof Error ? err.message : String(err)}` };
  }
  const breakpoints = Array.isArray(obj.breakpoints)
    ? obj.breakpoints.filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0)
    : [];

  let blockProgram: BlockProgram | undefined;
  if (obj.blockProgram !== undefined) {
    const validated = validateBlockProgram(obj.blockProgram);
    if (!validated.ok) {
      return { ok: false, error: `工程积木程序无效: ${validated.error}` };
    }
    blockProgram = validated.program;
  }

  const programmingMode =
    obj.programmingMode === "c" || obj.programmingMode === "blocks"
      ? obj.programmingMode
      : undefined;

  return {
    ok: true,
    bundle: {
      schema: PULSE_PROJECT_SCHEMA,
      exportedAt: typeof obj.exportedAt === "string" ? obj.exportedAt : new Date().toISOString(),
      name: typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : "pulse-project",
      mcuId: obj.mcuId.trim(),
      boardConfig: obj.boardConfig as BoardConfig,
      sourceFile: typeof obj.sourceFile === "string" && obj.sourceFile.trim() ? obj.sourceFile.trim() : "main.c",
      sourceCode: typeof obj.sourceCode === "string" ? obj.sourceCode : "",
      breakpoints: Array.from(new Set(breakpoints)).sort((a, b) => a - b),
      ...(programmingMode ? { programmingMode } : {}),
      ...(blockProgram ? { blockProgram } : {}),
    },
  };
}
