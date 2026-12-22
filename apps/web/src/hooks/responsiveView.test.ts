import { describe, expect, it } from "vitest";
import { getCompactPanelLabel, resolveCompactPaneVisibility } from "./responsiveView";

describe("responsiveView helpers", () => {
  it("shows both panes and hides switcher on desktop viewports", () => {
    expect(resolveCompactPaneVisibility(false, "board", false)).toEqual({
      showLeft: true,
      showRight: true,
      showSwitcher: false,
    });
  });

  it("shows only the selected pane and exposes switcher on compact viewports", () => {
    expect(resolveCompactPaneVisibility(true, "board", false)).toEqual({
      showLeft: true,
      showRight: false,
      showSwitcher: true,
    });
    expect(resolveCompactPaneVisibility(true, "panel", false)).toEqual({
      showLeft: false,
      showRight: true,
      showSwitcher: true,
    });
  });

  it("forces board-only view with no switcher when right pane is hidden", () => {
    expect(resolveCompactPaneVisibility(true, "panel", true)).toEqual({
      showLeft: true,
      showRight: false,
      showSwitcher: false,
    });
  });

  it("formats compact panel switcher labels for kids and pro modes", () => {
    expect(getCompactPanelLabel("kids", "积木")).toBe("学习区 · 积木");
    expect(getCompactPanelLabel("pro", "寄存器")).toBe("面板 · 寄存器");
    expect(getCompactPanelLabel("kids")).toBe("积木");
    expect(getCompactPanelLabel("pro")).toBe("编程与调试");
  });
});
