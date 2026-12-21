import { expect, test } from "@playwright/test";
import {
  attachErrorGuards,
  readCycleCount,
  readUartCounters,
  selectExample,
  waitForSimReady,
} from "./helpers";

test.describe("Multi-architecture switching & execution", () => {
  test("switches MCU to STM32F103C8T6 via MCU picker modal", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    await page.locator("header.top-toolbar .btn-mcu").click();
    const dialog = page.getByRole("dialog", { name: "选择目标 MCU" });
    await expect(dialog).toBeVisible();

    await dialog.locator('input[placeholder*="搜索型号"]').fill("STM32F103");
    await dialog.locator("button", { hasText: "STM32F103C8T6" }).first().click();
    await dialog.getByRole("button", { name: /应用 STM32F103C8T6/ }).click();

    await expect(dialog).toBeHidden();
    const statusBar = page.locator("footer.status-bar");
    await expect(statusBar).toContainText("STM32F103C8T6");
    await expect(statusBar).toContainText(/PC 0x[0-9A-F]{8}/);

    guard.assertNoErrors();
  });

  test("runs STM32F030 Cortex-M0 firmware and emits UART TX", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    await selectExample(page, "STM32F030", "STM32F030 Cortex-M0 流水灯 + 串口");
    const statusBar = page.locator("footer.status-bar");
    await expect(statusBar).toContainText("STM32F030");

    await page.locator(".pane-right .tab-btn", { hasText: "串口" }).click();
    await page.locator("header.top-toolbar button", { hasText: "运行" }).click();

    await expect.poll(() => readCycleCount(page)).toBeGreaterThan(0);
    await expect
      .poll(async () => (await readUartCounters(page)).tx, { timeout: 15_000 })
      .toBeGreaterThan(0);

    await page.locator("header.top-toolbar button", { hasText: "暂停" }).click();

    guard.assertNoErrors();
  });

  test("runs ESP32-C3 RV32IMC firmware in WASM", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    await selectExample(page, "ESP32-C3 RV32IMC", "ESP32-C3 RV32IMC OLED + ADC 调光");
    const statusBar = page.locator("footer.status-bar");
    await expect(statusBar).toContainText("ESP32-C3");

    await page.locator("header.top-toolbar button", { hasText: "运行" }).click();
    await expect.poll(() => readCycleCount(page)).toBeGreaterThan(0);
    await page.locator("header.top-toolbar button", { hasText: "暂停" }).click();

    guard.assertNoErrors();
  });
});
