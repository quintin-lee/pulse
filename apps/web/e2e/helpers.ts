import { expect, type Page } from "@playwright/test";

export interface ErrorGuard {
  assertNoErrors: () => void;
}

export function attachErrorGuards(page: Page): ErrorGuard {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  page.on("pageerror", (err) => {
    pageErrors.push(err.stack || err.message || String(err));
  });

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });

  return {
    assertNoErrors() {
      const details: string[] = [];
      if (pageErrors.length > 0) {
        details.push(`Page errors:\n- ${pageErrors.join("\n- ")}`);
      }
      if (consoleErrors.length > 0) {
        details.push(`Console errors:\n- ${consoleErrors.join("\n- ")}`);
      }
      expect(details, details.join("\n\n")).toEqual([]);
    },
  };
}

export async function waitForSimReady(page: Page, url = "/"): Promise<void> {
  await page.goto(url);
  const runBtn = page.locator("header.top-toolbar button", { hasText: "运行" });
  await expect(runBtn).toBeVisible({ timeout: 15_000 });
  await expect(runBtn).toBeEnabled({ timeout: 15_000 });
  await expect(page.locator("footer.status-bar")).toContainText("已加载板卡", {
    timeout: 15_000,
  });

  const canvas = page.locator(".pane-left canvas").first();
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThan(100);
  expect(box!.height).toBeGreaterThan(100);
}

export async function selectExample(
  page: Page,
  query: string,
  optionText: string,
): Promise<void> {
  await page.locator('header.top-toolbar button[title*="选择示例模板"]').click();
  await page.locator('input[placeholder*="搜索示例"]').fill(query);
  await page.getByRole("option", { name: optionText }).first().click();
  await expect(page.locator("footer.status-bar")).toContainText(
    `已加载示例: ${optionText}`,
    { timeout: 15_000 },
  );
}

export async function readCycleCount(page: Page): Promise<number> {
  const span = page.locator("footer.status-bar span", { hasText: /^周期\s+[\d,]+$/ }).first();
  const text = (await span.textContent()) ?? "";
  const match = text.match(/周期\s+([\d,]+)/);
  if (!match) return 0;
  return Number(match[1].replace(/,/g, ""));
}

export async function readUartCounters(
  page: Page,
): Promise<{ tx: number; rx: number }> {
  const text = (await page.locator(".pane-right").textContent()) ?? "";
  const match = text.match(/TX\s+(\d+)B\s*·\s*RX\s+(\d+)B/);
  if (!match) return { tx: 0, rx: 0 };
  return { tx: Number(match[1]), rx: Number(match[2]) };
}
