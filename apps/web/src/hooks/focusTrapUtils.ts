export const FOCUSABLE_SELECTOR =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

export function resolveTabCycleTarget(
  count: number,
  currentIndex: number,
  shiftKey: boolean,
): number {
  if (count <= 0) return -1;
  if (shiftKey) {
    return currentIndex <= 0 ? count - 1 : currentIndex - 1;
  }
  return currentIndex < 0 || currentIndex >= count - 1 ? 0 : currentIndex + 1;
}

export function resolveTabListNavIndex(
  count: number,
  currentIndex: number,
  key: string,
): number | null {
  if (count <= 0) return null;
  if (key === "ArrowRight" || key === "ArrowDown") {
    return (currentIndex + 1 + count) % count;
  }
  if (key === "ArrowLeft" || key === "ArrowUp") {
    return (currentIndex - 1 + count) % count;
  }
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

export function adjustSplitRatio(
  current: number,
  min: number,
  max: number,
  delta: number,
): number {
  const safe = Number.isFinite(current) ? current : min;
  const next = Math.min(max, Math.max(min, safe + delta));
  return Math.round(next * 10000) / 10000;
}
