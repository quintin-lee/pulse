import type { ExampleFirmwareMeta } from "../examples/firmware";

export interface RecommendedExampleOptions {
  presetId: string | null;
  arch?: string | null;
}

function matchesArchCategory(ex: ExampleFirmwareMeta, arch: string | null | undefined): boolean {
  if (arch === "arm-cm") return ex.category === "STM32 (ARM)";
  if (arch === "riscv32" || arch === "xtensa") return ex.category === "ESP32 (RISC-V)";
  return ex.category !== "STM32 (ARM)" && ex.category !== "ESP32 (RISC-V)";
}

/**
 * Pick recommended firmware examples for the empty-stage quick-start card.
 * Priority: exact board preset match -> architecture match -> fallback order.
 */
export function pickRecommendedExamples(
  examples: readonly ExampleFirmwareMeta[],
  opts: RecommendedExampleOptions,
  limit = 3,
): ExampleFirmwareMeta[] {
  if (limit <= 0 || examples.length === 0) return [];
  const seen = new Set<string>();
  const picked: ExampleFirmwareMeta[] = [];

  const pushUnique = (ex: ExampleFirmwareMeta) => {
    if (picked.length >= limit || seen.has(ex.id)) return;
    seen.add(ex.id);
    picked.push(ex);
  };

  if (opts.presetId) {
    for (const ex of examples) {
      if (ex.recommendedBoard === opts.presetId) pushUnique(ex);
    }
  }

  for (const ex of examples) {
    if (matchesArchCategory(ex, opts.arch)) pushUnique(ex);
  }

  for (const ex of examples) {
    pushUnique(ex);
  }

  return picked;
}
