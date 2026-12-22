import { expect, test } from "@playwright/test";
import { attachErrorGuards, selectExample, waitForSimReady } from "./helpers";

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

  test("updates empty-stage quick-start examples when switching to STM32", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    await page.locator("header.top-toolbar .btn-mcu").click();
    const dialog = page.getByRole("dialog", { name: "选择目标 MCU" });
    await expect(dialog).toBeVisible();
    await dialog.locator('input[placeholder*="搜索型号"]').fill("STM32F103");
    await dialog.locator("button", { hasText: "STM32F103C8T6" }).first().click();
    await dialog.getByRole("button", { name: /应用 STM32F103C8T6/ }).click();
    await expect(dialog).toBeHidden();

    const quickStart = page.locator(".empty-stage-card");
    await expect(quickStart).toBeVisible();
    await expect(quickStart).toContainText(/STM32/);
    await expect(quickStart).not.toContainText("P1 流水灯");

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

    // Toolbar command trigger button opens palette and shows disabled reason for QEMU boards.
    await page.locator("header.top-toolbar .btn-cmd-trigger").click();
    await expect(palette).toBeVisible();
    await palette.locator("input").fill("ESP32-S3");
    await expect(palette.locator(".cmd-palette-disabled-reason").first()).toContainText(
      "仅桌面端 QEMU 可用",
    );
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();

    // ? opens shortcut cheat sheet mode.
    await page.keyboard.press("?");
    const cheatDialog = page.getByRole("dialog", { name: "快捷键速查" });
    await expect(cheatDialog).toBeVisible();
    await expect(cheatDialog).toContainText("打开快捷键速查");
    await expect(cheatDialog).toContainText("Alt+1..7");
    await page.keyboard.press("Escape");
    await expect(cheatDialog).toBeHidden();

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

  test("shows actionable breakpoint banner and notification center history", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    await selectExample(page, "P1 流水灯", "P1 流水灯");
    const toast = page.locator(".toast-item", { hasText: "已加载示例: P1 流水灯" });
    await expect(toast).toBeVisible();
    await toast.getByRole("button", { name: "关闭通知" }).click();
    await expect(toast).toBeHidden();

    const notifBtn = page.locator("footer.status-bar .status-notif-btn");
    await expect(notifBtn).toHaveAttribute("aria-label", /通知中心，\d+ 条未读/);
    await notifBtn.click();
    const panel = page.getByRole("region", { name: "通知中心" });
    await expect(panel).toBeVisible();
    await expect(panel.locator(".notification-entry", { hasText: "已加载示例: P1 流水灯" })).toBeVisible();
    await expect(panel.locator(".notification-entry.is-unread").first()).toBeVisible();

    await panel.getByRole("button", { name: "全部已读" }).click();
    await expect(panel.locator(".notification-count")).toHaveText("全部已读");
    await expect(notifBtn.locator(".status-notif-badge")).toHaveCount(0);

    await panel.getByRole("button", { name: "清空" }).click();
    await expect(panel.locator(".notification-empty")).toHaveText("暂无通知");
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();

    // Clicking outside the notification panel also closes it.
    await notifBtn.click();
    await expect(panel).toBeVisible();
    await page.locator("header.top-toolbar").click({ position: { x: 8, y: 8 } });
    await expect(panel).toBeHidden();

    // Jump to the LJMP target 004E, set a breakpoint there, run, and use the banner.
    const jumpInput = page.locator(".bottom-drawer input[placeholder*='hex']");
    await jumpInput.fill("004E");
    await jumpInput.press("Enter");
    const targetRow = page
      .locator(".bottom-drawer tbody tr")
      .filter({ has: page.locator("td", { hasText: /^004E$/ }) })
      .first();
    await targetRow.locator('td[title="点击设置断点"]').click();
    await page.locator("header.top-toolbar button", { hasText: "运行" }).click();
    const banner = page.locator(".feedback-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("断点命中");
    await expect(banner).toContainText("PC=0x004E");
    await banner.getByRole("button", { name: "单步" }).click();
    await expect(banner).toBeHidden();

    guard.assertNoErrors();
  });

  test("supports modal focus restore, tablist keyboard nav and keyboard splitters", async ({
    page,
  }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    // Modal focus trap & restore on Esc
    const mcuBtn = page.locator("header.top-toolbar .btn-mcu");
    await mcuBtn.click();
    const mcuDialog = page.getByRole("dialog", { name: "选择目标 MCU" });
    await expect(mcuDialog).toBeVisible();
    await expect
      .poll(() =>
        mcuDialog.evaluate((el) => el.contains(document.activeElement)),
      )
      .toBe(true);
    await page.keyboard.press("Escape");
    await expect(mcuDialog).toBeHidden();
    await expect(mcuBtn).toBeFocused();

    // PeripheralPluginsModal exposes dialog role and restores focus
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "命令面板" });
    await palette.locator("input").fill("管理外设插件");
    await palette.locator("input").press("Enter");
    const pluginsDialog = page.getByRole("dialog", { name: "外设插件管理" });
    await expect(pluginsDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(pluginsDialog).toBeHidden();

    // Right pane tablist supports ArrowRight navigation
    const regsTab = page.locator(".pane-right").getByRole("tab", { name: "寄存器" });
    await regsTab.focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator(".pane-right").getByRole("tab", { name: "内存" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // Vertical split handle adjusts ratio with ArrowLeft
    const sep = page.getByRole("separator", { name: "调整右侧检查面板宽度" });
    const beforeVal = Number((await sep.getAttribute("aria-valuenow")) ?? "0");
    await sep.focus();
    await page.keyboard.press("ArrowLeft");
    await expect
      .poll(async () => Number((await sep.getAttribute("aria-valuenow")) ?? "0"))
      .toBeGreaterThan(beforeVal);

    guard.assertNoErrors();
  });

  test("streamlines classroom workflow, inline draft rename and safe clear with undo", async ({
    page,
  }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    const rightPane = page.locator(".pane-right");
    await rightPane.getByRole("tab", { name: "积木" }).click();

    // Inline draft rename avoids window.prompt
    await rightPane.getByRole("button", { name: /作品 \(/ }).click();
    await rightPane.getByRole("button", { name: "重命名作品" }).first().click();
    const renameInput = rightPane.getByRole("textbox", { name: "作品名称", exact: true });
    await expect(renameInput).toBeVisible();
    await renameInput.fill("课堂演示作品");
    await renameInput.press("Enter");
    await expect(rightPane.locator(".blocks-draft-select .name").first()).toHaveText("课堂演示作品");
    await rightPane.getByRole("button", { name: /作品 \(/ }).click();

    // Safe clear via overflow menu offers undo toast
    const beforeCards = await rightPane.locator(".block-card").count();
    expect(beforeCards).toBeGreaterThan(0);
    await rightPane.getByRole("button", { name: /更多/ }).click();
    await page.getByRole("menuitem", { name: "清空积木" }).click();
    await expect(rightPane.locator(".block-card")).toHaveCount(0);
    const undoToast = page.locator(".toast-item", { hasText: "已清空全部积木" });
    await expect(undoToast).toBeVisible();
    await undoToast.getByRole("button", { name: "撤销" }).click();
    await expect(rightPane.locator(".block-card")).toHaveCount(beforeCards);

    // Lesson step bar + bottom action bar + clickable check highlight
    await page.locator("header.top-toolbar button", { hasText: "闯关课" }).click();
    await page.getByRole("dialog", { name: "互动闯关课" }).locator(".lesson-card").first().click();
    await expect(rightPane.locator(".lesson-step-bar")).toBeVisible();
    const actionBar = rightPane.getByRole("region", { name: "课堂操作栏" });
    await expect(actionBar).toBeVisible();
    await actionBar.getByRole("button", { name: "提交检查 ✓" }).click();
    await rightPane.locator(".lesson-check-item", { hasText: "包含延时控制节奏" }).click();
    await expect(rightPane.locator(".block-card.is-check-highlight").first()).toBeVisible();

    guard.assertNoErrors();
  });

  test("toggles single-pane board and panel view on tablet/small screens", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await page.setViewportSize({ width: 768, height: 1024 });
    await waitForSimReady(page);

    const switcher = page.getByRole("tablist", { name: "视图切换" });
    await expect(switcher).toBeVisible();
    await expect(page.locator(".pane-left")).toBeVisible();
    await expect(page.locator(".pane-right")).toBeHidden();

    await switcher.getByRole("tab", { name: /面板|积木/ }).click();
    await expect(page.locator(".pane-left")).toBeHidden();
    await expect(page.locator(".pane-right")).toBeVisible();
    const rightBox = await page.locator(".pane-right").boundingBox();
    expect(rightBox?.width ?? 0).toBeGreaterThan(700);

    // Landscape compact viewport stays clean without horizontal overflow
    await page.setViewportSize({ width: 820, height: 600 });
    await expect(switcher).toBeVisible();
    await switcher.getByRole("tab", { name: "开发板" }).click();
    await expect(page.locator(".pane-left")).toBeVisible();
    await expect(page.locator(".pane-right")).toBeHidden();

    guard.assertNoErrors();
  });

  test("opens board context menu, locates device in pinout, injects pin and toggles fullscreen", async ({
    page,
  }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    const canvas = page.locator(".pane-left canvas.board-canvas");
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    // On default minimal-led board, LED array covers (16, 16) in logical 560x108 coordinates.
    await canvas.click({
      button: "right",
      position: { x: Math.round(box!.width * 0.25), y: Math.round(box!.height * 0.5) },
    });

    const menu = page.getByRole("menu", { name: "器件上下文菜单" });
    await expect(menu).toBeVisible();
    await expect(menu).toContainText("(led)");

    await menu.getByRole("button", { name: "注入低 (0)" }).first().click();
    await expect(menu).toBeHidden();

    // Right-click again and locate in Pinout tab
    await canvas.click({
      button: "right",
      position: { x: Math.round(box!.width * 0.25), y: Math.round(box!.height * 0.5) },
    });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "在引脚图中定位" }).click();
    await expect(page.locator(".pane-right").getByRole("tab", { name: "芯片引脚" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // Fullscreen toggle uses aria-pressed and CSS fallback class
    const fsBtn = page.locator(".zoom-control button", { hasText: /全屏/ });
    await fsBtn.click();
    await expect(fsBtn).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(fsBtn).toHaveAttribute("aria-pressed", "false");

    guard.assertNoErrors();
  });

  test("applies light theme tokens to DarkSelect and status bar", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    await page.locator("header.top-toolbar").getByRole("button", { name: /更多/ }).click();
    await page.getByRole("menuitem", { name: /切换到明亮教学主题/ }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    const triggerBg = await page
      .locator("header.top-toolbar .dark-select-trigger")
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(triggerBg).not.toBe("rgb(22, 27, 34)");
    expect(triggerBg).not.toBe("rgb(30, 41, 59)");

    const fontPx = await page
      .locator("header.top-toolbar .dark-select-trigger")
      .first()
      .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(fontPx).toBeGreaterThanOrEqual(12);

    guard.assertNoErrors();
  });

  test("applies light theme tokens to UART, disasm and memory panels without #0b0d11", async ({
    page,
  }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    await page.locator("header.top-toolbar").getByRole("button", { name: /更多/ }).click();
    await page.getByRole("menuitem", { name: /切换到明亮教学主题/ }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    await page.locator(".pane-right").getByRole("tab", { name: "串口" }).click();
    await page.locator(".pane-right").getByRole("tab", { name: "内存" }).click();
    await page.locator(".bottom-drawer").getByRole("tab", { name: "反汇编" }).click();

    const hasHardcodedDark = await page.evaluate(() => {
      const els = Array.from(
        document.querySelectorAll(".pane-right div, .bottom-drawer div, .pane-right input, .bottom-drawer input"),
      );
      return els.some((el) => getComputedStyle(el).backgroundColor === "rgb(11, 13, 17)");
    });
    expect(hasHardcodedDark).toBe(false);

    guard.assertNoErrors();
  });

  test("shows floating simulation controls in fullscreen stage mode", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    await page.locator(".zoom-control button", { hasText: /全屏/ }).click();
    const fsToolbar = page.getByRole("toolbar", { name: "全屏仿真控制" });
    await expect(fsToolbar).toBeVisible();
    await fsToolbar.getByRole("button", { name: "运行" }).click();
    await expect(fsToolbar.getByRole("button", { name: "暂停" })).toBeVisible();
    await fsToolbar.getByRole("button", { name: "暂停" }).click();
    await fsToolbar.getByRole("button", { name: "退出全屏" }).click();
    await expect(fsToolbar).toBeHidden();

    guard.assertNoErrors();
  });

  test("collapses and expands the blocks palette", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    await page.locator(".pane-right").getByRole("tab", { name: "积木" }).click();
    const toggleBtn = page.locator(".blocks-shell").getByRole("button", { name: "收起积木库" });
    await expect(toggleBtn).toBeVisible();
    await toggleBtn.click();
    await expect(page.locator(".blocks-body")).toHaveClass(/palette-collapsed/);
    await expect(page.locator(".blocks-palette")).toBeHidden();

    await page.locator(".blocks-shell").getByRole("button", { name: "展开积木库" }).click();
    await expect(page.locator(".blocks-palette")).toBeVisible();

    guard.assertNoErrors();
  });

  test("guards dirty board builder close with inline discard confirmation", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    await page.locator("header.top-toolbar").getByRole("button", { name: "编辑板卡" }).click();
    const dialog = page.getByRole("dialog", { name: "可视化板卡编辑器" });
    await expect(dialog).toBeVisible();

    await dialog.getByRole("button", { name: "居中", exact: true }).click();
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(dialog).toContainText("存在未应用的板卡修改");
    await dialog.getByRole("button", { name: "继续编辑" }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "取消" }).click();
    await dialog.getByRole("button", { name: "确认放弃" }).click();
    await expect(dialog).toBeHidden();

    guard.assertNoErrors();
  });
});
