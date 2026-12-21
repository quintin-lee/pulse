import { describe, expect, it } from "vitest";
import { validateBlockProgram } from "../blocks/treeOps";
import { BOARD_PRESETS } from "../board/presets";
import { LESSONS_CATALOG } from "./catalog";

describe("interactive coding lessons catalog", () => {
  it("contains 8 well-formed lessons with valid boards, starters, solutions, and grading", () => {
    expect(LESSONS_CATALOG).toHaveLength(8);
    const ids = new Set<string>();
    for (const lesson of LESSONS_CATALOG) {
      expect(ids.has(lesson.id)).toBe(false);
      ids.add(lesson.id);

      // Board preset exists
      expect(lesson.boardId in BOARD_PRESETS).toBe(true);
      expect(lesson.hints.length).toBeGreaterThanOrEqual(2);

      // Starter & solution validate cleanly
      const startOk = validateBlockProgram(lesson.starterProgram);
      expect(startOk.ok, `${lesson.id} starter invalid`).toBe(true);
      const solOk = validateBlockProgram(lesson.solutionProgram);
      expect(solOk.ok, `${lesson.id} solution invalid`).toBe(true);

      // Starter must NOT pass all checks
      const startChecks = lesson.grade(lesson.starterProgram);
      expect(startChecks.length, `${lesson.id} has checks`).toBeGreaterThanOrEqual(2);
      expect(
        startChecks.every((c) => c.passed),
        `${lesson.id} starter should fail at least one check`,
      ).toBe(false);

      // Solution must pass 100% of checks
      const solChecks = lesson.grade(lesson.solutionProgram);
      for (const c of solChecks) {
        expect(c.passed, `${lesson.id} solution failed check: ${c.label}`).toBe(true);
      }
    }
  });
});
