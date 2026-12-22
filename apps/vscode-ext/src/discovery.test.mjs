import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { discoverWorkspaceProject } from "../out/discovery.js";
import { generateCortexDebugConfigs } from "../out/launchGen.js";

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-vscode-test-"));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("discovers PlatformIO STM32F103 project and generates valid cortex-debug configs", () => {
  withTempDir((dir) => {
    fs.writeFileSync(path.join(dir, "platformio.ini"), "[env:bluepill]\nboard = bluepill_f103c8\n");
    const fwDir = path.join(dir, ".pio", "build", "bluepill");
    fs.mkdirSync(fwDir, { recursive: true });
    fs.writeFileSync(path.join(fwDir, "firmware.elf"), "ELF");

    const proj = discoverWorkspaceProject(dir);
    assert.equal(proj.kind, "platformio");
    assert.equal(proj.mcuModel, "stm32f103c8t6");
    assert.ok(proj.firmwarePath?.endsWith("firmware.elf"));

    const { launchJson, tasksJson } = generateCortexDebugConfigs(proj, "pulse-cli", 3333);
    const launch = JSON.parse(launchJson);
    const tasks = JSON.parse(tasksJson);
    assert.equal(launch.configurations[0].type, "cortex-debug");
    assert.equal(launch.configurations[0].gdbTarget, "127.0.0.1:3333");
    assert.ok(tasks.tasks[0].command.includes("--mcu stm32f103c8t6"));
  });
});

test("discovers Embedded Rust ESP32-C3 project", () => {
  withTempDir((dir) => {
    fs.writeFileSync(path.join(dir, "Cargo.toml"), "[package]\nname = \"demo\"\n");
    fs.mkdirSync(path.join(dir, ".cargo"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, ".cargo", "config.toml"),
      "[build]\ntarget = \"riscv32imc-unknown-none-elf\"\n",
    );
    const proj = discoverWorkspaceProject(dir);
    assert.equal(proj.kind, "embedded-rust");
    assert.equal(proj.mcuModel, "esp32-c3");
  });
});

test("discovers CubeMX .ioc and Keil .uvprojx projects", () => {
  withTempDir((dir) => {
    fs.writeFileSync(path.join(dir, "app.ioc"), "Mcu.UserName=STM32F407ZET6\n");
    const proj = discoverWorkspaceProject(dir);
    assert.equal(proj.kind, "cubemx");
    assert.equal(proj.mcuModel, "stm32f407zet6");
    assert.ok(proj.iocPath?.endsWith("app.ioc"));
  });

  withTempDir((dir) => {
    fs.writeFileSync(path.join(dir, "blink.uvprojx"), "<Device>STC89C52RC</Device>");
    const proj = discoverWorkspaceProject(dir);
    assert.equal(proj.kind, "keil");
    assert.equal(proj.mcuModel, "stc89c52rc");
  });
});
