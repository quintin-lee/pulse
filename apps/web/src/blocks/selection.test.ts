import { describe, expect, it } from "vitest";
import { createEmptyProgram, duplicateBlockWithNewId, insertBlockAt, removeBlockById } from "./treeOps";
import {
  canToggleCollapse,
  isContainerBlock,
  locateBlock,
  moveBlockInSlot,
  neighborInOrder,
  removeBlockWithSelection,
  resolveQuickAddTarget,
  selectionAfterRemoving,
} from "./selection";
import { BLOCK_PROGRAM_SCHEMA, type BlockProgram } from "./types";

function sampleProgram(): BlockProgram {
  let prog = createEmptyProgram("Selection");
  prog = insertBlockAt(prog, { root: "setup" }, 0, { id: "a", type: "delay_ms", ms: 10 });
  prog = insertBlockAt(prog, { root: "setup" }, 1, { id: "b", type: "delay_ms", ms: 20 });
  prog = insertBlockAt(prog, { root: "loop" }, 0, {
    id: "c",
    type: "if_else",
    cond: { kind: "number", value: 1 },
    thenBody: [{ id: "d", type: "delay_ms", ms: 30 }],
    elseBody: [{ id: "e", type: "delay_ms", ms: 40 }],
  });
  prog = insertBlockAt(prog, { root: "loop" }, 1, { id: "f", type: "delay_ms", ms: 50 });
  prog = {
    ...prog,
    functions: [
      {
        id: "fn1",
        name: "blink",
        body: [
          { id: "g", type: "repeat", times: 2, body: [{ id: "h", type: "delay_ms", ms: 60 }] },
        ],
      },
    ],
  };
  return prog;
}

describe("blocks selection helpers", () => {
  it("locates blocks in setup, loop, nested branches and functions", () => {
    const prog = sampleProgram();

    const a = locateBlock(prog, "a")!;
    expect(a.slotPath).toEqual({ root: "setup" });
    expect(a.index).toBe(0);
    expect(a.ancestors).toEqual([]);

    const d = locateBlock(prog, "d")!;
    expect(d.slotPath.root).toBe("loop");
    expect(d.slotPath.steps).toEqual([{ blockId: "c", branch: "thenBody" }]);
    expect(d.index).toBe(0);
    expect(d.ancestors).toEqual(["c"]);

    const e = locateBlock(prog, "e")!;
    expect(e.slotPath.steps).toEqual([{ blockId: "c", branch: "elseBody" }]);
    expect(e.index).toBe(0);

    const h = locateBlock(prog, "h")!;
    expect(h.slotPath).toEqual({
      root: "func",
      funcId: "fn1",
      steps: [{ blockId: "g", branch: "body" }],
    });
    expect(h.ancestors).toEqual(["g"]);

    expect(locateBlock(prog, "missing")).toBeNull();
  });

  it("picks the next sibling when removing a block, else previous, else parent", () => {
    const prog = sampleProgram();
    // setup: [a, b] -> removing a selects b
    expect(selectionAfterRemoving(prog, "a")).toBe("b");
    // removing b (last in setup) selects a
    expect(selectionAfterRemoving(prog, "b")).toBe("a");
    // only child d inside if_else.thenBody -> falls back to parent c
    expect(selectionAfterRemoving(prog, "d")).toBe("c");
    // h is the only child of repeat g -> falls back to g
    expect(selectionAfterRemoving(prog, "h")).toBe("g");
    // c is not the last in loop ([c, f]) -> next sibling f
    expect(selectionAfterRemoving(prog, "c")).toBe("f");
    // f is last -> previous c
    expect(selectionAfterRemoving(prog, "f")).toBe("c");
  });

  it("returns null when the only root block is removed", () => {
    const prog = insertBlockAt(createEmptyProgram("Single"), { root: "setup" }, 0, {
      id: "only",
      type: "delay_ms",
      ms: 1,
    });
    expect(selectionAfterRemoving(prog, "only")).toBeNull();
  });

  it("removes the block and returns the neighbour to select", () => {
    const prog = sampleProgram();
    const { program: next, nextSelectedId } = removeBlockWithSelection(prog, "a");
    expect(nextSelectedId).toBe("b");
    expect(next.setup.map((n) => n.id)).toEqual(["b"]);
    // input not mutated
    expect(prog.setup.map((n) => n.id)).toEqual(["a", "b"]);
  });

  it("does not remove a locked block and returns no selection", () => {
    const prog: BlockProgram = {
      ...sampleProgram(),
      setup: [
        { id: "locked", type: "delay_ms", ms: 1, locked: true },
        { id: "other", type: "delay_ms", ms: 2 },
      ],
    };
    const { program: next, nextSelectedId } = removeBlockWithSelection(prog, "locked");
    expect(next.setup.map((n) => n.id)).toEqual(["locked", "other"]);
    expect(nextSelectedId).toBeNull();
    // sanity: treeOps agree the block was not removed
    expect(removeBlockById(prog, "locked").removed).toBeNull();
  });

  it("identifies container blocks", () => {
    expect(isContainerBlock({ id: "1", type: "repeat", times: 2, body: [] })).toBe(true);
    expect(
      isContainerBlock({ id: "2", type: "for_range", varName: "i", from: 0, to: 1, step: 1, body: [] }),
    ).toBe(true);
    expect(isContainerBlock({ id: "3", type: "delay_ms", ms: 1 })).toBe(false);
    expect(isContainerBlock({ id: "4", type: "if_else", cond: { kind: "number", value: 0 }, thenBody: [], elseBody: [] })).toBe(true);
  });

  it("works on a program without functions", () => {
    const prog: BlockProgram = {
      schema: BLOCK_PROGRAM_SCHEMA,
      name: "NoFunc",
      setup: [],
      loop: [{ id: "x", type: "delay_ms", ms: 5 }],
    };
    expect(locateBlock(prog, "x")?.slotPath).toEqual({ root: "loop" });
    expect(selectionAfterRemoving(prog, "x")).toBeNull();
  });

  it("moves through the rendered order with neighbourInOrder", () => {
    const ordered = ["a", "b", "c", "d"];
    expect(neighborInOrder(ordered, "a", 1)).toBe("b");
    expect(neighborInOrder(ordered, "b", -1)).toBe("a");
    expect(neighborInOrder(ordered, "d", 1)).toBeNull();
    expect(neighborInOrder(ordered, "a", -1)).toBeNull();
    // 未选中时：↓ 选第一个，↑ 选最后一个
    expect(neighborInOrder(ordered, null, 1)).toBe("a");
    expect(neighborInOrder(ordered, null, -1)).toBe("d");
    // 当前 id 不在可见集合（已被折叠隐藏）：退回第一个
    expect(neighborInOrder(ordered, "hidden", 1)).toBe("a");
    expect(neighborInOrder([], "a", 1)).toBeNull();
  });

  it("canToggleCollapse is true only for container blocks", () => {
    const prog = sampleProgram();
    expect(canToggleCollapse(prog, "c")).toBe(true); // if_else
    expect(canToggleCollapse(prog, "g")).toBe(true); // repeat
    expect(canToggleCollapse(prog, "a")).toBe(false); // delay_ms
    expect(canToggleCollapse(prog, "missing")).toBe(false);
  });

  it("moves the selected block up/down within its own slot only", () => {
    const prog = sampleProgram();
    // setup: [a, b] -> move a down, then move b (now a) down again is a no-op
    const down = moveBlockInSlot(prog, "a", 1);
    expect(down.setup.map((n) => n.id)).toEqual(["b", "a"]);
    expect(moveBlockInSlot(down, "a", 1)).toBe(down);
    // b at index 1 -> up
    const up = moveBlockInSlot(prog, "b", -1);
    expect(up.setup.map((n) => n.id)).toEqual(["b", "a"]);
    expect(moveBlockInSlot(prog, "a", -1)).toBe(prog);
    // nested elseBody block moves inside elseBody only
    const nested = moveBlockInSlot(prog, "e", 1);
    expect(nested).toBe(prog);
    // locked blocks are immovable
    const lockedProg: BlockProgram = {
      ...prog,
      setup: [{ ...prog.setup[0], locked: true }, prog.setup[1]],
    };
    expect(moveBlockInSlot(lockedProg, "a", 1)).toBe(lockedProg);
  });

  it("resolves quick-add targets from selection with a fallback to the chosen slot", () => {
    const prog = sampleProgram();
    // no selection -> end of the fallback slot
    expect(resolveQuickAddTarget(prog, null, { root: "setup" })).toEqual({
      slotPath: { root: "setup" },
      index: 2,
      label: "初始化末尾",
      anchored: false,
    });
    // selected plain block -> right after it in the same slot
    expect(resolveQuickAddTarget(prog, "a", { root: "loop" })).toEqual({
      slotPath: { root: "setup" },
      index: 1,
      label: "选中块之后",
      anchored: true,
    });
    // selected if_else -> end of its then branch
    const inIf = resolveQuickAddTarget(prog, "c", { root: "setup" });
    expect(inIf.slotPath).toEqual({
      root: "loop",
      steps: [{ blockId: "c", branch: "thenBody" }],
    });
    expect(inIf.index).toBe(1);
    expect(inIf.anchored).toBe(true);
    // selected repeat inside a function keeps the function root
    const inFunc = resolveQuickAddTarget(prog, "g", { root: "loop" });
    expect(inFunc.slotPath).toEqual({
      root: "func",
      funcId: "fn1",
      steps: [{ blockId: "g", branch: "body" }],
    });
    expect(inFunc.index).toBe(1);
    // unknown selection id falls back to the chosen slot
    expect(resolveQuickAddTarget(prog, "ghost", { root: "loop" })).toMatchObject({
      anchored: false,
      index: 2,
    });
  });

  it("reports the id of the duplicated copy", () => {
    const prog = sampleProgram();
    const { program: next, newId } = duplicateBlockWithNewId(prog, "a");
    expect(next.setup.map((n) => n.id)).toEqual(["a", newId, "b"]);
    expect(newId).not.toBe("a");
    // cloning a container reassigns child ids too
    const container = duplicateBlockWithNewId(prog, "g");
    expect(container.newId).not.toBeNull();
    const copy = container.program.functions?.[0].body[1];
    expect(copy?.type).toBe("repeat");
    if (copy?.type === "repeat") {
      expect(copy.body[0]?.id).not.toBe("h");
    }
    expect(duplicateBlockWithNewId(prog, "missing").newId).toBeNull();
  });
});
