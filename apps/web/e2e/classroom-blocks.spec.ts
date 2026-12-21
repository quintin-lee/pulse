import { expect, test } from "@playwright/test";
import { attachErrorGuards, readCycleCount, waitForSimReady } from "./helpers";

test.describe("Kids classroom mode & visual blocks", () => {
  test("toggles kids mode, theme, large font, and returns to pro mode", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    const toolbar = page.locator("header.top-toolbar");
    const rightPane = page.locator(".pane-right");

    await toolbar.getByRole("button", { name: "教学模式" }).click();
    await expect(toolbar.getByRole("button", { name: "切回专家模式" })).toBeVisible();
    await expect(toolbar.getByRole("button", { name: "大字号" })).toBeVisible();
    await expect(rightPane.locator(".tab-btn", { hasText: "积木" })).toHaveClass(/active/);
    await expect(rightPane.locator(".tab-btn", { hasText: "查看代码" })).toBeVisible();
    await expect(rightPane.locator(".tab-btn", { hasText: "寄存器" })).toHaveCount(0);

    const beforeFont = await page.evaluate(() => document.documentElement.dataset.fontScale);
    await toolbar.getByRole("button", { name: "大字号" }).click();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.fontScale))
      .not.toBe(beforeFont);

    const beforeTheme = await page.evaluate(() => document.documentElement.dataset.theme);
    await toolbar.getByRole("button", { name: /^(暗色|明亮)$/ }).click();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.theme))
      .not.toBe(beforeTheme);

    await toolbar.getByRole("button", { name: "切回专家模式" }).click();
    await expect(rightPane.locator(".tab-btn", { hasText: "寄存器" })).toBeVisible();

    guard.assertNoErrors();
  });

  test("compiles and runs 8051 visual blocks directly in WASM", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    const rightPane = page.locator(".pane-right");
    await rightPane.locator(".tab-btn", { hasText: "积木" }).click();

    const runBlocksBtn = rightPane.getByRole("button", { name: "直接运行 (8051)" });
    await expect(runBlocksBtn).toBeVisible();

    await rightPane.getByRole("button", { name: "C 预览" }).click();
    await expect(rightPane).toContainText("void main");

    await runBlocksBtn.click();
    const statusBar = page.locator("footer.status-bar");
    await expect(statusBar).toContainText("运行中");
    await expect.poll(() => readCycleCount(page)).toBeGreaterThan(0);

    await page.locator("header.top-toolbar button", { hasText: "暂停" }).click();

    guard.assertNoErrors();
  });

  test("opens 8 interactive lessons and activates lesson 1", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    await page.locator("header.top-toolbar button", { hasText: "闯关课" }).click();
    const dialog = page.getByRole("dialog", { name: "互动闯关课" });
    await expect(dialog).toBeVisible();

    const cards = dialog.locator(".lesson-card");
    await expect(cards).toHaveCount(8);
    await cards.first().click();

    await expect(dialog).toBeHidden();
    const rightPane = page.locator(".pane-right");
    await expect(rightPane.locator(".tab-btn", { hasText: "积木" })).toHaveClass(/active/);
    await expect(rightPane).toContainText("第 1 关");

    guard.assertNoErrors();
  });

  test("generates share link & QR and round-trips #share= URL on fresh load", async ({
    page,
    context,
  }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    const rightPane = page.locator(".pane-right");
    await rightPane.locator(".tab-btn", { hasText: "积木" }).click();
    await expect(rightPane.getByRole("button", { name: "直接运行 (8051)" })).toBeVisible();

    await rightPane.getByRole("button", { name: "分享" }).click();
    const dialog = page.getByRole("dialog", { name: "分享作品" });
    await expect(dialog).toBeVisible();

    await expect(dialog.locator(".share-qr-svg svg")).toBeVisible();
    const linkInput = dialog.locator(".share-link-input");
    await expect(linkInput).toHaveValue(/#share=/);
    const shareUrl = await linkInput.inputValue();

    const sharedPage = await context.newPage();
    const sharedGuard = attachErrorGuards(sharedPage);
    await waitForSimReady(sharedPage, shareUrl);
    await expect
      .poll(() => sharedPage.evaluate(() => window.location.hash))
      .toBe("");
    await expect(
      sharedPage.locator(".pane-right .tab-btn", { hasText: "积木" }),
    ).toHaveClass(/active/);

    sharedGuard.assertNoErrors();
    await sharedPage.close();
    guard.assertNoErrors();
  });
});
