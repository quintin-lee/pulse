/// <reference types="node" />
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BOARD_PRESETS } from "./board/presets";
import { DEVICE_PALETTE_LIST } from "./board/deviceRegistry";
import { EXAMPLE_FIRMWARE } from "./examples/firmware";
import { BLOCK_TEMPLATES } from "./blocks/templates";
import { LESSONS_CATALOG } from "./lessons/catalog";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

function walk(dir: string, visit: (file: string) => void) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "target" || entry.name === ".git") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, visit);
    else visit(full);
  }
}

function countLinesMatching(files: string[], pattern: RegExp): number {
  let total = 0;
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    total += text.split("\n").filter((line: string) => pattern.test(line)).length;
  }
  return total;
}

function read(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function collectRustTestFiles(): string[] {
  const out: string[] = [];
  for (const dir of ["crates", "apps/desktop/src-tauri"]) {
    const root = path.join(REPO_ROOT, dir);
    if (!fs.existsSync(root)) continue;
    walk(root, (file) => {
      if (file.endsWith(".rs")) out.push(file);
    });
  }
  return out;
}

describe("docs stay in sync with code", () => {
  it("README and architecture test counts match the real suites", () => {
    const rustTests = countLinesMatching(collectRustTestFiles(), /^\s*#\[test\]/);
    const webTestFiles: string[] = [];
    walk(path.join(REPO_ROOT, "apps/web/src"), (file) => {
      if (/\.test\.tsx?$/.test(file)) webTestFiles.push(file);
    });
    const webCases = countLinesMatching(webTestFiles, /^\s*(it|test)\(/);
    const e2eFiles: string[] = [];
    walk(path.join(REPO_ROOT, "apps/web/e2e"), (file) => {
      if (file.endsWith(".spec.ts")) e2eFiles.push(file);
    });
    const e2eCases = countLinesMatching(e2eFiles, /^\s*test\(/);

    const readme = read("README.md");
    expect(readme).toContain(`tests-${rustTests + webCases}%20passed`);
    expect(readme).toContain(`Rust 工作空间 (${rustTests}) 与 Web Vitest (${webCases})`);

    const arch = read("docs/architecture.md");
    expect(arch).toContain(
      `Rust ${rustTests} 个 + Web ${webTestFiles.length} 个测试套件（${webCases} 个用例） + Playwright E2E ${e2eCases} 个用例`,
    );
  });

  it("README / web.md product counts match the registries", () => {
    const presets = Object.keys(BOARD_PRESETS).length;
    const deviceTypes = DEVICE_PALETTE_LIST.length;
    const examples = EXAMPLE_FIRMWARE.length;
    const templates = BLOCK_TEMPLATES.length;
    const lessons = LESSONS_CATALOG.length;

    const readme = read("README.md");
    expect(readme).toContain(`${presets} 套预设板卡`);
    expect(readme).toContain(`${deviceTypes} 种可交互 2D/3D 外设`);
    expect(readme).toContain(`${examples} 个内置示例固件`);
    expect(readme).toContain(`${templates} 套模板`);
    expect(readme).toContain(`${lessons} 关自动批改闯关课`);

    const webDoc = read("docs/web.md");
    expect(webDoc).toContain(`内置 **${presets} 套**预设板卡`);
    expect(webDoc).toContain(`全部 ${deviceTypes} 种板载外设`);
    expect(webDoc).toContain(`全部 **${deviceTypes} 类**虚拟外设`);
    expect(webDoc).toContain(`覆盖 **${deviceTypes}/${deviceTypes}** 类板载外设`);
    expect(webDoc).toContain(`内置 **${templates}** 个示例模板`);
    expect(webDoc).toContain(`${examples} 个内置经典示例`);
  });

  it("no docs claim no_std support that the crates do not implement", () => {
    const readme = read("README.md");
    expect(readme).not.toContain("no_std` 友好");
    expect(readme).not.toContain("WASM/`no_std`");
  });
});
