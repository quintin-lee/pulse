import { describe, expect, it } from "vitest";
import {
  adjustSplitRatio,
  resolveTabCycleTarget,
  resolveTabListNavIndex,
} from "./focusTrapUtils";

describe("focusTrapUtils", () => {
  it("cycles tab focus forward and backward within dialog bounds", () => {
    expect(resolveTabCycleTarget(0, 0, false)).toBe(-1);
    expect(resolveTabCycleTarget(3, 0, false)).toBe(1);
    expect(resolveTabCycleTarget(3, 2, false)).toBe(0);
    expect(resolveTabCycleTarget(3, 0, true)).toBe(2);
    expect(resolveTabCycleTarget(3, 2, true)).toBe(1);
    expect(resolveTabCycleTarget(3, -1, false)).toBe(0);
  });

  it("navigates tablist indices with Arrow/Home/End keys", () => {
    expect(resolveTabListNavIndex(4, 0, "ArrowRight")).toBe(1);
    expect(resolveTabListNavIndex(4, 3, "ArrowRight")).toBe(0);
    expect(resolveTabListNavIndex(4, 0, "ArrowLeft")).toBe(3);
    expect(resolveTabListNavIndex(4, 2, "Home")).toBe(0);
    expect(resolveTabListNavIndex(4, 1, "End")).toBe(3);
    expect(resolveTabListNavIndex(4, 1, "Enter")).toBeNull();
    expect(resolveTabListNavIndex(0, 0, "ArrowRight")).toBeNull();
  });

  it("clamps splitter ratio adjustments safely", () => {
    expect(adjustSplitRatio(0.4, 0.25, 0.65, 0.03)).toBe(0.43);
    expect(adjustSplitRatio(0.26, 0.25, 0.65, -0.05)).toBe(0.25);
    expect(adjustSplitRatio(0.64, 0.25, 0.65, 0.05)).toBe(0.65);
  });
});
