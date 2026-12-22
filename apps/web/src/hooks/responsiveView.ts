import type { UiMode } from "./storage";

export const COMPACT_VIEWPORT_QUERY = "(max-width: 900px)";

export type CompactPane = "board" | "panel";

export interface CompactPaneVisibility {
  showLeft: boolean;
  showRight: boolean;
  showSwitcher: boolean;
}

/**
 * Determine which panes should be visible in compact (<=900px) vs desktop viewports.
 */
export function resolveCompactPaneVisibility(
  isCompactViewport: boolean,
  compactPane: CompactPane,
  hideRightDebugPane: boolean,
): CompactPaneVisibility {
  if (hideRightDebugPane) {
    return { showLeft: true, showRight: false, showSwitcher: false };
  }
  if (!isCompactViewport) {
    return { showLeft: true, showRight: true, showSwitcher: false };
  }
  return {
    showLeft: compactPane === "board",
    showRight: compactPane === "panel",
    showSwitcher: true,
  };
}

export function getCompactPanelLabel(uiMode: UiMode, rightTabLabel?: string): string {
  if (uiMode === "kids") {
    return rightTabLabel ? `学习区 · ${rightTabLabel}` : "积木";
  }
  return rightTabLabel ? `面板 · ${rightTabLabel}` : "编程与调试";
}
