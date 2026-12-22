import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PulseSim } from "../dist/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

async function loadWorkspaceWasm() {
  const wasmDir = path.join(repoRoot, "apps/web/src/wasm");
  const mod = await import(pathToFileURL(path.join(wasmDir, "pulse_wasm.js")).href);
  const wasmBytes = fs.readFileSync(path.join(wasmDir, "pulse_wasm_bg.wasm"));
  return { bindings: { init: mod.default, WasmSimulator: mod.WasmSimulator }, wasmBytes };
}

test("PulseSim runs 8051 marquee_uart.hex and captures UART TX", async () => {
  const { bindings, wasmBytes } = await loadWorkspaceWasm();
  const sim = await PulseSim.create({ mcu: "stc89c52rc", bindings, wasmBytes });
  try {
    const hex = fs.readFileSync(path.join(repoRoot, "examples/firmware/marquee_uart.hex"), "utf8");
    const loaded = sim.loadFirmware("hex", hex);
    assert.ok(loaded > 0);

    let uart = "";
    sim.onUart((bytes) => {
      uart += new TextDecoder().decode(bytes);
    });
    const res = sim.runCycles(200_000);
    assert.ok(res.totalCycles > 0n);
    assert.ok(uart.length > 0, "expected UART TX output from marquee_uart.hex");
    assert.equal(sim.readMemory(0, 0, 4).length, 4);
  } finally {
    sim.dispose();
  }
});

test("PulseSim runs STM32F030 binary and reads flash memory", async () => {
  const { bindings, wasmBytes } = await loadWorkspaceWasm();
  const sim = await PulseSim.create({ mcu: "stm32f030", bindings, wasmBytes });
  try {
    const bin = fs.readFileSync(path.join(repoRoot, "examples/firmware/stm32f030_blink_uart.bin"));
    const loaded = sim.loadFirmware("bin", bin);
    assert.ok(loaded > 0);
    const res = sim.runCycles(50_000);
    assert.ok(res.totalCycles > 0n);
    assert.equal(res.faults, 0);
    assert.equal(sim.readMemory(2, 0x0800_0000, 4).length, 4);
  } finally {
    sim.dispose();
  }
});
