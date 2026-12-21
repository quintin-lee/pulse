import { expect, test } from "@playwright/test";
import { attachErrorGuards, waitForSimReady } from "./helpers";

test.describe("Board builder & runtime peripheral plugins", () => {
  test("installs sample relay plugin and adds it in board builder", async ({ page }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    await page.locator("header.top-toolbar button", { hasText: "编辑板卡" }).click();
    const builder = page.getByRole("dialog", { name: "可视化板卡编辑器" });
    await expect(builder).toBeVisible();
    await expect(builder).toContainText("板卡校验通过");

    const beforeMatch = ((await builder.textContent()) ?? "").match(/共\s+(\d+)\s+个外设/);
    const beforeCount = beforeMatch ? Number(beforeMatch[1]) : 0;

    await builder.getByRole("button", { name: "外设插件" }).click();
    const pluginsHeading = page.getByText("外设插件管理（运行时加载）");
    await expect(pluginsHeading).toBeVisible();

    const pluginsModal = pluginsHeading.locator("xpath=ancestor::div[3]");
    const relayCard = pluginsModal.locator("div", { hasText: "GPIO 继电器模块" }).filter({
      has: page.getByRole("button", { name: /安装到组件库|重新加载/ }),
    }).last();
    await relayCard.getByRole("button", { name: /安装到组件库|重新加载/ }).click();

    await expect(pluginsModal).toContainText("已注册外设插件 (1)");
    await expect(pluginsModal).toContainText("plugin:relay-module");
    await pluginsModal.getByRole("button", { name: "关闭" }).click();
    await expect(pluginsHeading).toBeHidden();

    await builder.locator('input[placeholder*="搜索外设名称或类型"]').fill("relay");
    const pluginItem = builder.locator("button", { hasText: /继电器|relay-module/ }).first();
    await expect(pluginItem).toBeVisible();
    await pluginItem.click();

    await expect
      .poll(async () => {
        const text = (await builder.textContent()) ?? "";
        const m = text.match(/共\s+(\d+)\s+个外设/);
        return m ? Number(m[1]) : 0;
      })
      .toBe(beforeCount + 1);

    await builder.getByRole("button", { name: "应用到工作台" }).click();
    await expect(builder).toBeHidden();

    guard.assertNoErrors();
  });

  test("installs declarative BME280 I2C plugin, persists across reload, and uninstalls", async ({
    page,
  }) => {
    const guard = attachErrorGuards(page);
    await waitForSimReady(page);

    const openPluginsViaPalette = async () => {
      await page.keyboard.press("Control+k");
      const palette = page.getByRole("dialog", { name: "命令面板" });
      await expect(palette).toBeVisible();
      await palette.locator("input").fill("管理外设插件");
      await palette.locator("input").press("Enter");
      await expect(palette).toBeHidden();
      const heading = page.getByText("外设插件管理（运行时加载）");
      await expect(heading).toBeVisible();
      return heading.locator("xpath=ancestor::div[3]");
    };

    const modal = await openPluginsViaPalette();
    const bmeCard = modal
      .locator("div", { hasText: "BME280 I2C 传感器" })
      .filter({ has: page.getByRole("button", { name: /安装到组件库|重新加载/ }) })
      .last();
    await bmeCard.getByRole("button", { name: /安装到组件库|重新加载/ }).click();

    await expect(modal).toContainText("plugin:bme280-i2c");
    await expect(modal).toContainText("含核心 I2C 桥接");

    // Reload and verify localStorage persistence
    await waitForSimReady(page);
    const reloadedModal = await openPluginsViaPalette();
    await expect(reloadedModal).toContainText("plugin:bme280-i2c");

    const pluginRow = reloadedModal
      .locator("div", { hasText: "plugin:bme280-i2c" })
      .filter({ has: page.getByRole("button", { name: "卸载" }) })
      .last();
    await pluginRow.getByRole("button", { name: "卸载" }).click();

    await expect(reloadedModal).toContainText("已注册外设插件 (0)");
    await reloadedModal.getByRole("button", { name: "关闭" }).click();

    guard.assertNoErrors();
  });
});
