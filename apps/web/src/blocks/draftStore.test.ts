import { describe, expect, it } from "vitest";
import {
  createDraft,
  deleteDraft,
  duplicateDraft,
  getActiveDraft,
  loadDraftStore,
  renameDraft,
  selectDraft,
  updateActiveDraftProgram,
} from "./draftStore";
import { BLOCK_PROGRAM_SCHEMA, type BlockProgram } from "./types";

const sampleProg = (name: string): BlockProgram => ({
  schema: BLOCK_PROGRAM_SCHEMA,
  name,
  setup: [],
  loop: [{ id: "d1", type: "delay_ms", ms: 200 }],
});

describe("draftStore", () => {
  it("migrates legacy single block program when draft store is absent", () => {
    const legacy = JSON.stringify(sampleProg("Legacy Marquee"));
    const store = loadDraftStore(sampleProg("Default"), legacy, null, null);
    expect(store.drafts).toHaveLength(1);
    expect(getActiveDraft(store).name).toBe("Legacy Marquee");
  });

  it("falls back safely on corrupted JSON payloads", () => {
    const store = loadDraftStore(sampleProg("Fallback"), "{bad", "{also_bad", "nope");
    expect(store.drafts).toHaveLength(1);
    expect(getActiveDraft(store).name).toBe("Fallback");
  });

  it("supports create, duplicate, rename, select, update, and deleting the last draft", () => {
    let store = loadDraftStore(sampleProg("First"), null, null, null);
    const firstId = store.activeId;

    store = createDraft(store, "Second", sampleProg("Second"), "kids-starter-board");
    expect(store.drafts).toHaveLength(2);
    expect(getActiveDraft(store).name).toBe("Second");
    const secondId = store.activeId;

    store = duplicateDraft(store, secondId);
    expect(store.drafts).toHaveLength(3);
    expect(getActiveDraft(store).name).toContain("副本");

    store = renameDraft(store, store.activeId, "Third");
    expect(getActiveDraft(store).name).toBe("Third");

    store = updateActiveDraftProgram(store, sampleProg("Third Edited"));
    expect(getActiveDraft(store).program.name).toBe("Third Edited");

    store = selectDraft(store, firstId);
    expect(store.activeId).toBe(firstId);

    // Delete all drafts down to last -> creates fallback
    store = deleteDraft(store, secondId, sampleProg("Empty"));
    store = deleteDraft(store, store.drafts[0].id, sampleProg("Empty"));
    store = deleteDraft(store, store.drafts[0].id, sampleProg("Empty"));
    expect(store.drafts).toHaveLength(1);
    expect(getActiveDraft(store).name).toBe("Empty");
  });
});
