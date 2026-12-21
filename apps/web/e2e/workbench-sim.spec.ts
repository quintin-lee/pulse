import { expect, test } from "@playwright/test";
import {
  attachErrorGuards,
  readCycleCount,
  readUartCounters,
  selectExample,
  waitForSimReady,
} from "./helpers";

test.describe("Workbench & 8051 simulation", () => {
  test("boots WASM simulator and shows initial 8051 state", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    await expect(page).toHaveTitle(/Pulse/);
    const statusBar = page.locator("footer.status-bar");
    await expect(statusBar).toContainText("已暂停");
    await expect(statusBar).toContainText("PC 0x0000");
    await expect(statusBar).toContainText("AT89C51");

    const rightPane = page.locator(".pane-right");
    await expect(rightPane.getByRole("button", { name: "寄存器" })).toBeVisible();
    await expect(rightPane).toContainText("内存查看器");

    guard.assertNoErrors();
  });

  test("runs, pauses, steps, and resets 8051 blink example", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    await selectExample(page, "P1 流水灯", "P1 流水灯");
    const statusBar = page.locator("footer.status-bar");
    await expect(statusBar).toContainText("STC89C52RC");

    // SDCC .cdb debug info indicator on source tab
    const sourceTab = page.locator(".pane-right .tab-btn", { hasText: "源码" });
    await expect(sourceTab.locator(".tab-dot")).toBeVisible();

    await page.locator("header.top-toolbar button", { hasText: "运行" }).click();
    await expect(statusBar).toContainText("运行中");
    await expect.poll(() => readCycleCount(page)).toBeGreaterThan(0);

    await page.locator("header.top-toolbar button", { hasText: "暂停" }).click();
    await expect(statusBar).toContainText("已暂停");

    const beforeStep = await readCycleCount(page);
    await page.locator("header.top-toolbar button", { hasText: "单步" }).click();
    await expect.poll(() => readCycleCount(page)).toBeGreaterThan(beforeStep);
    await expect(statusBar).toContainText(/cyc/);

    await page.locator("header.top-toolbar button", { hasText: "复位" }).click();
    await expect(statusBar).toContainText("PC 0x0000");
    await expect.poll(() => readCycleCount(page)).toBe(0);

    guard.assertNoErrors();
  });

  test("echoes UART text bidirectionally on 8051 firmware", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    await selectExample(page, "UART 回显", "UART 回显 + 键盘扫描");
    await page.locator(".pane-right .tab-btn", { hasText: "串口" }).click();
    await page.locator("header.top-toolbar button", { hasText: "运行" }).click();

    const uartInput = page.locator('.pane-right input[placeholder*="向单片机发送"]');
    await uartInput.fill("Hi");
    await page.locator(".pane-right button", { hasText: /^发送$/ }).click();

    await expect
      .poll(async () => {
        const c = await readUartCounters(page);
        return c.rx >= 2 && c.tx >= 2;
      }, { timeout: 15_000 })
      .toBe(true);

    await expect(page.locator(".pane-right")).toContainText(/«.*Hi/);
    await page.locator("header.top-toolbar button", { hasText: "暂停" }).click();

    guard.assertNoErrors();
  });

  test("opens disasm, logic analyzer, and navigates via command palette", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    const drawer = page.locator(".bottom-drawer");
    await drawer.locator(".tab-btn", { hasText: "反汇编" }).click();
    await expect(drawer).toHaveClass(/expanded/);
    await expect(drawer).toContainText(/0000/);

    await drawer.locator(".tab-btn", { hasText: "逻辑分析仪" }).click();
    const logicCanvas = drawer.locator("canvas").first();
    await expect(logicCanvas).toBeVisible();
    const logicBox = await logicCanvas.boundingBox();
    expect(logicBox).not.toBeNull();
    expect(logicBox!.width).toBeGreaterThan(100);
    expect(logicBox!.height).toBeGreaterThan(40);

    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "命令面板" });
    await expect(palette).toBeVisible();
    await palette.locator("input").fill("芯片引脚");
    await palette.locator("input").press("Enter");
    await expect(palette).toBeHidden();

    const pinoutTab = page.locator(".pane-right .tab-btn", { hasText: "芯片引脚" });
    await expect(pinoutTab).toHaveClass(/active/);

    guard.assertNoErrors();
  });
});
