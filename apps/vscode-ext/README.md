# Pulse VS Code Extension (`pulse-vscode`)

Lightweight, zero-dependency VS Code extension that auto-discovers embedded projects (`platformio.ini`, `Cargo.toml`, `*.ioc`, `CMakeLists.txt`, `*.uvprojx`, `board.json`, `diagram.json`) and connects them to `pulse-cli gdb` / `pulse-cli run`.

## Features

- **Status bar & Virtual Board panel**: Shows detected project kind, MCU model, firmware artifact, and GDB server status with one-click actions.
- **Zero-hardware GDB debugging**: Starts/stops `pulse-cli gdb` and generates `.vscode/launch.json` + `.vscode/tasks.json` for `cortex-debug`.
- **Headless run**: Runs `pulse-cli run --semihosting --fail-on-fault` straight into the Pulse Output channel.

## Build & Test

```bash
# Using the workspace TypeScript compiler (no extra npm install needed)
pnpm --filter @pulse/web exec tsc -p ../vscode-ext/tsconfig.json
node --test apps/vscode-ext/src/discovery.test.mjs
```

## Package

```bash
cd apps/vscode-ext && npx @vscode/vsce package
```
