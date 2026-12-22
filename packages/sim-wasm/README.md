# `@pulse/sim-wasm`

Standalone TypeScript/Node/Browser wrapper around the Pulse multi-architecture MCU simulator WASM core (`8051/STC`, `STM32 Cortex-M0/M3/M4F`, `ESP32-C3 RV32IMC`).

## Usage

```ts
import initWasm, { WasmSimulator } from "./pulse_wasm.js";
import { PulseSim } from "@pulse/sim-wasm";

const sim = await PulseSim.create({
  mcu: "stm32f030",
  bindings: { init: initWasm, WasmSimulator },
  wasmBytes, // optional Uint8Array for Node.js
});

sim.onUart((bytes) => console.log(new TextDecoder().decode(bytes)));
sim.loadFirmware("bin", firmwareBytes);
const result = sim.runMs(10);
sim.dispose();
```

## Build & Test

```bash
./scripts/wasm.sh
pnpm --filter @pulse/web exec tsc -p ../../packages/sim-wasm/tsconfig.json
node --test packages/sim-wasm/src/sim.test.mjs
```
