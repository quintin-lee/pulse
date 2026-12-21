import { STORAGE_KEYS, writeStored } from "../hooks/storage";
import { cloneBlockProgram, validateBlockProgram } from "./treeOps";
import type { BlockProgram } from "./types";

export interface BlockDraftEntry {
  id: string;
  name: string;
  boardId?: string | null;
  updatedAt: number;
  program: BlockProgram;
}

export interface BlockDraftStore {
  activeId: string;
  drafts: BlockDraftEntry[];
}

function makeDraftId(): string {
  return `draft_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

/** 载入多作品草稿箱；若无新版数据则自动迁移旧版单份 pulse.blocks.program */
export function loadDraftStore(
  defaultProgram: BlockProgram,
  legacyRaw?: string | null,
  storedRaw?: string | null,
  activeIdRaw?: string | null,
): BlockDraftStore {
  if (storedRaw) {
    try {
      const parsed = JSON.parse(storedRaw) as unknown;
      if (parsed && typeof parsed === "object" && Array.isArray((parsed as { drafts?: unknown }).drafts)) {
        const rawDrafts = (parsed as { drafts: unknown[] }).drafts;
        const valid: BlockDraftEntry[] = [];
        for (const item of rawDrafts) {
          if (!item || typeof item !== "object") continue;
          const obj = item as Record<string, unknown>;
          if (typeof obj.id !== "string" || !obj.id.trim()) continue;
          const res = validateBlockProgram(obj.program);
          if (!res.ok) continue;
          valid.push({
            id: obj.id,
            name: typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : res.program.name,
            boardId: typeof obj.boardId === "string" ? obj.boardId : null,
            updatedAt: typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? obj.updatedAt : Date.now(),
            program: res.program,
          });
        }
        if (valid.length > 0) {
          const preferred =
            (activeIdRaw && valid.some((d) => d.id === activeIdRaw) && activeIdRaw) ||
            (typeof (parsed as { activeId?: unknown }).activeId === "string" &&
            valid.some((d) => d.id === (parsed as { activeId: string }).activeId)
              ? (parsed as { activeId: string }).activeId
              : valid[0].id);
          return { activeId: preferred, drafts: valid };
        }
      }
    } catch {
      // 忽略损坏的草稿箱数据，继续尝试迁移旧数据
    }
  }

  let seed = cloneBlockProgram(defaultProgram);
  if (legacyRaw) {
    try {
      const validated = validateBlockProgram(JSON.parse(legacyRaw));
      if (validated.ok) seed = validated.program;
    } catch {
      // ignore corrupted legacy draft
    }
  }

  const entry: BlockDraftEntry = {
    id: makeDraftId(),
    name: seed.name || "我的作品 1",
    boardId: null,
    updatedAt: Date.now(),
    program: seed,
  };
  return { activeId: entry.id, drafts: [entry] };
}

export function getActiveDraft(store: BlockDraftStore): BlockDraftEntry {
  return store.drafts.find((d) => d.id === store.activeId) ?? store.drafts[0];
}

export function saveDraftStore(store: BlockDraftStore): void {
  const active = getActiveDraft(store);
  writeStored(STORAGE_KEYS.blockDrafts, JSON.stringify(store));
  writeStored(STORAGE_KEYS.activeBlockDraftId, active.id);
  writeStored(STORAGE_KEYS.blockProgram, JSON.stringify(active.program));
}

export function updateActiveDraftProgram(
  store: BlockDraftStore,
  program: BlockProgram,
  boardId?: string | null,
): BlockDraftStore {
  const now = Date.now();
  return {
    ...store,
    drafts: store.drafts.map((d) =>
      d.id === store.activeId
        ? {
            ...d,
            name: program.name.trim() || d.name,
            boardId: boardId !== undefined ? boardId : d.boardId,
            updatedAt: now,
            program,
          }
        : d,
    ),
  };
}

export function createDraft(
  store: BlockDraftStore,
  name: string,
  program: BlockProgram,
  boardId?: string | null,
): BlockDraftStore {
  const cleanName = name.trim() || `我的作品 ${store.drafts.length + 1}`;
  const cloned = cloneBlockProgram({ ...program, name: cleanName });
  const entry: BlockDraftEntry = {
    id: makeDraftId(),
    name: cleanName,
    boardId: boardId ?? null,
    updatedAt: Date.now(),
    program: cloned,
  };
  return {
    activeId: entry.id,
    drafts: [entry, ...store.drafts],
  };
}

export function duplicateDraft(store: BlockDraftStore, id: string): BlockDraftStore {
  const target = store.drafts.find((d) => d.id === id);
  if (!target) return store;
  return createDraft(store, `${target.name} 副本`, target.program, target.boardId);
}

export function renameDraft(store: BlockDraftStore, id: string, nextName: string): BlockDraftStore {
  const clean = nextName.trim();
  if (!clean) return store;
  return {
    ...store,
    drafts: store.drafts.map((d) =>
      d.id === id
        ? { ...d, name: clean, updatedAt: Date.now(), program: { ...d.program, name: clean } }
        : d,
    ),
  };
}

export function selectDraft(store: BlockDraftStore, id: string): BlockDraftStore {
  if (!store.drafts.some((d) => d.id === id)) return store;
  return { ...store, activeId: id };
}

export function deleteDraft(
  store: BlockDraftStore,
  id: string,
  fallbackProgram: BlockProgram,
): BlockDraftStore {
  const remaining = store.drafts.filter((d) => d.id !== id);
  if (remaining.length === 0) {
    const entry: BlockDraftEntry = {
      id: makeDraftId(),
      name: fallbackProgram.name || "新作品",
      boardId: null,
      updatedAt: Date.now(),
      program: cloneBlockProgram(fallbackProgram),
    };
    return { activeId: entry.id, drafts: [entry] };
  }
  const activeId = remaining.some((d) => d.id === store.activeId) ? store.activeId : remaining[0].id;
  return { activeId, drafts: remaining };
}
