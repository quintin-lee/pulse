# PlatformIO + Pulse (STM32F103 BluePill)

Merge the `[env:pulse_stm32f103]` block from `platformio.ini` into your project.

- **Build**: `pio run -e pulse_stm32f103`
- **Debug**: Click **Run and Debug** in VS Code PlatformIO IDE (`pulse-cli` acts as a zero-hardware drop-in for OpenOCD/ST-Link)
- **Headless run**: `pulse-cli run .pio/build/pulse_stm32f103/firmware.elf --mcu stm32f103c8t6 --uart-tcp 127.0.0.1:4000 --vcd wave.vcd`
