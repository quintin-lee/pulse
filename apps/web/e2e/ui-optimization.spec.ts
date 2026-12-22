import { expect, test } from "@playwright/test";
import { attachErrorGuards, waitForSimReady } from "./helpers";

test.describe("UI optimization regressions", () => {
  test("toolbar exposes a single primary run CTA and secondary step/reset", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    const run = page.locator("header.top-toolbar button", { hasText: "运行" });
    const step = page.locator("header.top-toolbar button", { hasText: "单步" });
    const reset = page.locator("header.top-toolbar button", { hasText: "复位" });

    await expect(run).toHaveClass(/btn-success/);
    await expect(step).not.toHaveClass(/btn-primary/);
    await expect(step).toHaveClass(/btn-secondary/);
    await expect(reset).toHaveClass(/btn-ghost/);

    await run.click();
    const pause = page.locator("header.top-toolbar button", { hasText: "暂停" });
    await expect(pause).toHaveClass(/btn-danger/);
    await expect(page.locator("header.top-toolbar .btn-primary")).toHaveCount(0);
    await pause.click();

    guard.assertNoErrors();
  });

  test("keeps text labels and moves low-frequency actions into labeled overflow at 1024px", async ({
    page,
  }) => {
    const guard = attachErrorGuards(page);
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForSimReady(page);

    const toolbar = page.locator("header.top-toolbar");
    await expect(toolbar.locator("button", { hasText: "运行" })).toBeVisible();
    await expect(toolbar.getByRole("button", { name: /更多/ })).toBeVisible();

    // Low-frequency actions are no longer icon-only standalone buttons.
    await expect(toolbar.locator("button", { hasText: "加载固件" })).toHaveCount(0);
    await toolbar.getByRole("button", { name: /更多/ }).click();
    await expect(page.getByRole("menuitem", { name: /加载固件/ })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: /编辑板卡/ })).toBeVisible();

    // Every visible icon button still has an accessible name.
    const unnamed = await toolbar.locator("button:visible").evaluateAll((buttons) =>
      buttons.filter((b) => !(b.getAttribute("aria-label") || b.textContent?.trim())).length,
    );
    expect(unnamed).toBe(0);

    guard.assertNoErrors();
  });

  test("auto-collapses empty drawer and shows quick-start card until firmware loads", async ({
    page,
  }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    const drawer = page.locator(".bottom-drawer");
    await expect(drawer).not.toHaveClass(/expanded/);

    const quickStart = page.locator(".empty-stage-card");
    await expect(quickStart).toBeVisible();
    await expect(quickStart).toContainText("拖拽固件");
    await expect(quickStart).toContainText("运行");

    await quickStart.locator("button", { hasText: "P1 流水灯" }).click();
    await expect(quickStart).toBeHidden();
    await expect(drawer).toHaveClass(/expanded/);

    guard.assertNoErrors();
  });

  test("enforces readable minimum font sizes, muted contrast and expert large-font toggle", async ({
    page,
  }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    const sizes = await page.evaluate(() => {
      const px = (sel: string) => {
        const el = document.querySelector(sel);
        return el ? parseFloat(getComputedStyle(el).fontSize) : 0;
      };
      return {
        status: px("footer.status-bar"),
        tab: px(".pane-right .tab-btn"),
        muted: getComputedStyle(document.documentElement).getPropertyValue("--text-muted").trim(),
      };
    });
    expect(sizes.status).toBeGreaterThanOrEqual(12);
    expect(sizes.tab).toBeGreaterThanOrEqual(12);
    expect(sizes.muted).not.toBe("#64748b");

    const toolbar = page.locator("header.top-toolbar");
    const fontBtn = toolbar.getByRole("button", { name: "大字号" });
    await expect(fontBtn).toBeVisible();
    await fontBtn.click();
    await expect(page.locator("html")).toHaveAttribute("data-font-scale", "large");
    await fontBtn.click();
    await expect(page.locator("html")).toHaveAttribute("data-font-scale", "normal");

    guard.assertNoErrors();
  });

  test("keeps block controls wrapping as whole units at 1024px", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForSimReady(page);
    await page.locator(".pane-right .tab-btn", { hasText: "积木" }).click();
    await expect(page.locator(".blocks-shell")).toBeVisible();

    const bad = await page.evaluate(() => {
      const out: string[] = [];
      document.querySelectorAll(".blocks-shell .block-kw, .blocks-shell .block-pill-select, .blocks-shell .block-pill-input").forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return;
        if (el.classList.contains("block-kw") && r.height > 24) {
          out.push(`${el.textContent}:kw-height=${r.height}`);
        }
        if (el.classList.contains("block-pill-select") && r.width < 44) {
          out.push(`${el.textContent?.trim()}:select-width=${r.width}`);
        }
      });
      return out;
    });
    expect(bad).toEqual([]);

    guard.assertNoErrors();
  });

  test("syncs command palette shortcuts and Alt+N with actual right tabs", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "命令面板" });
    await palette.locator("input").fill("使用说明");
    await expect(palette.locator(".cmd-palette-item", { hasText: "查看使用说明" })).toContainText(
      "Alt+7",
    );
    await expect(palette.locator(".cmd-palette-footer")).toContainText("Alt+1..7");
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();

    await page.keyboard.press("Alt+7");
    await expect(page.locator(".pane-right .tab-btn", { hasText: "说明" })).toHaveClass(/active/);
    await expect(page.locator(".pane-right")).toContainText("Alt+1..7");

    guard.assertNoErrors();
  });

  test("splits memory into its own tab and collapses the SFR decoder by default", async ({
    page,
  }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    const rightPane = page.locator(".pane-right");
    const regsTab = rightPane.locator(".tab-btn", { hasText: "寄存器" });
    const memoryTab = rightPane.locator(".tab-btn", { hasText: "内存" });
    await expect(memoryTab).toBeVisible();

    await regsTab.click();
    await expect(rightPane.getByRole("heading", { name: "寄存器" })).toBeVisible();
    await expect(rightPane.getByRole("heading", { name: "内存查看器" })).toBeHidden();

    await memoryTab.click();
    await expect(rightPane.getByRole("heading", { name: "内存查看器" })).toBeVisible();
    await expect(rightPane.getByRole("heading", { name: "寄存器" })).toBeHidden();

    await regsTab.click();
    const decoder = rightPane.getByRole("button", { name: /SFR 位域解码器/ });
    await expect(decoder).toHaveAttribute("aria-expanded", "false");
    await decoder.click();
    await expect(decoder).toHaveAttribute("aria-expanded", "true");
    await expect(rightPane.locator(".reg-section-body", { hasText: "位" }).first()).toBeVisible();

    guard.assertNoErrors();
  });

  test("focus mode hides side panes and fit zoom can exceed 200%", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);
    await page.locator(".zoom-control button[title*='专注']").click();

    await expect(page.locator(".pane-right")).toBeHidden();
    await expect(page.locator(".bottom-drawer")).toBeHidden();
    const focusBtn = page.locator(".zoom-control button[title*='专注']");
    await expect(focusBtn).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(async () => Number.parseInt((await page.locator(".zoom-value").textContent()) ?? "0", 10))
      .toBeGreaterThan(200);

    await page.keyboard.press("Control+Backslash");
    await expect(page.locator(".pane-right")).toBeVisible();
    await expect(page.locator(".bottom-drawer")).toBeVisible();
    await expect(focusBtn).toHaveAttribute("aria-pressed", "false");

    guard.assertNoErrors();
  });
});
