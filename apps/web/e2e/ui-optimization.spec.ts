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
});
