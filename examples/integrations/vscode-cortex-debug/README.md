# VS Code `cortex-debug` + Pulse

Copy `launch.json` and `tasks.json` into your project's `.vscode/` directory and adjust `executable` / `--mcu` as needed.

Press **F5** to launch `pulse-cli gdb` automatically and attach `cortex-debug` with hardware watchpoints (`Z2`–`Z4`), FPv4-SP FPU registers, and `monitor reset halt` / `monitor pin <name> <0|1>` support.
