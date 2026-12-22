export const STORAGE_KEYS = {
  rightRatio: "pulse.layout.rightRatio",
  rightTab: "pulse.layout.rightTab",
  bottomRatio: "pulse.layout.bottomRatio",
  bottomTab: "pulse.layout.bottomTab",
  bottomCollapsed: "pulse.layout.bottomCollapsed",
  boardZoom: "pulse.layout.boardZoom",
  boardScale: "pulse.layout.boardScale",
  viewMode: "pulse.layout.viewMode",
  speed: "pulse.sim.speed",
  blockProgram: "pulse.blocks.program",
  blockDrafts: "pulse.blocks.drafts",
  activeBlockDraftId: "pulse.blocks.activeDraftId",
  uiMode: "pulse.ui.mode",
  theme: "pulse.ui.theme",
  largeFont: "pulse.ui.largeFont",
  lessonProgress: "pulse.lessons.completed",
} as const;

export type UiMode = "pro" | "kids";
export type UiTheme = "dark" | "light";

export interface EmbedConfig {
  enabled: boolean;
  board?: string;
  example?: string;
  autorun: boolean;
  hideDebug: boolean;
  hideToolbar: boolean;
}

function parseBoolParam(raw: string | null): boolean | null {
  if (raw === null) return null;
  const v = raw.trim().toLowerCase();
  if (v === "1" || v === "true") return true;
  if (v === "0" || v === "false") return false;
  return null;
}

/** 解析 ?embed=1 嵌入模式查询参数 */
export function resolveEmbedConfig(search: string): EmbedConfig {
  try {
    const params = new URLSearchParams(search);
    const enabled = parseBoolParam(params.get("embed")) === true;
    const board = params.get("board")?.trim() || undefined;
    const example = params.get("example")?.trim() || undefined;
    const autorun = parseBoolParam(params.get("autorun")) === true;
    const hideDebugParam = parseBoolParam(params.get("hideDebug"));
    const hideToolbarParam = parseBoolParam(params.get("hideToolbar"));
    return {
      enabled,
      board,
      example,
      autorun,
      hideDebug: enabled ? hideDebugParam !== false : false,
      hideToolbar: enabled ? hideToolbarParam === true : false,
    };
  } catch {
    return {
      enabled: false,
      autorun: false,
      hideDebug: false,
      hideToolbar: false,
    };
  }
}

/** 解析初始界面模式：URL ?mode=kids|classroom|pro|expert 优先于本地存储，默认回退 pro */
export function resolveInitialUiMode(search: string, stored: string | null): UiMode {
  try {
    const raw = new URLSearchParams(search).get("mode")?.trim().toLowerCase();
    if (raw === "kids" || raw === "classroom") return "kids";
    if (raw === "pro" || raw === "expert") return "pro";
  } catch {
    // 忽略异常查询串
  }
  return stored === "kids" ? "kids" : "pro";
}

/** 分栏按窗口比例自适应；像素级下限由 CSS min/max 兜底 */
export const RIGHT_RATIO = { def: 0.32, min: 0.2, max: 0.72 } as const;
export const BOTTOM_RATIO = { def: 0.3, min: 0.12, max: 0.7 } as const;
/** 底部抽屉收起后的高度（标签栏 34px + 顶边框 1px） */
export const DRAWER_COLLAPSED_H = 35;
/** fit 模式缩放范围 */
export const FIT_SCALE = { min: 0.5, max: 2 } as const;
/** 画布外框占用：frame padding 8×2 + frame border 1×2 + canvas border 1×2 */
export const FRAME_EXTRA = 20;

export function readStoredNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  } catch {
    return fallback;
  }
}

export function readStoredBool(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw === "true";
  } catch {
    return fallback;
  }
}

export function readStoredEnum<T extends string>(
  key: string,
  allowed: readonly T[],
  fallback: T,
): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw !== null && (allowed as readonly string[]).includes(raw)) {
      return raw as T;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // 忽略禁用 localStorage 的环境
  }
}

export interface CdbMaps {
  validLines: Map<string, ReadonlySet<number>>;
  lineToAddr: Map<string, Map<number, number>>;
  addrToLoc: Map<number, { file: string; line: number }>;
}

/** 从 SDCC .cdb 文本提取各源码文件可设断点行集合、行->首ROM地址映射及 ROM地址->源码位置反向映射 */
export function parseCdbMaps(cdb: string): CdbMaps {
  const validLines = new Map<string, Set<number>>();
  const lineToAddr = new Map<string, Map<number, number>>();
  const addrToLoc = new Map<number, { file: string; line: number }>();

  for (const raw of cdb.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("L:C$")) continue;
    const colon = line.indexOf(":", 4);
    if (colon < 0) continue;
    const meta = line.slice(4, colon);
    const parts = meta.split("$");
    if (parts.length < 2) continue;
    const file = parts[0];
    const lineNo = parseInt(parts[1], 10);
    const addr = parseInt(line.slice(colon + 1), 16);
    if (!file || !Number.isFinite(lineNo)) continue;

    let set = validLines.get(file);
    if (!set) {
      set = new Set<number>();
      validLines.set(file, set);
    }
    set.add(lineNo);

    if (Number.isFinite(addr)) {
      let l2a = lineToAddr.get(file);
      if (!l2a) {
        l2a = new Map<number, number>();
        lineToAddr.set(file, l2a);
      }
      const prevAddr = l2a.get(lineNo);
      if (prevAddr === undefined || addr < prevAddr) {
        l2a.set(lineNo, addr);
      }
      if (!addrToLoc.has(addr)) {
        addrToLoc.set(addr, { file, line: lineNo });
      }
    }
  }
  return { validLines, lineToAddr, addrToLoc };
}
