# Embedded Rust on STM32F407 with Pulse

Copy `.cargo/config.toml` into your `cortex-m` / `stm32f4xx-hal` / `embassy-stm32` project to run firmware binaries without physical hardware:

```bash
cargo run --release
```

`pulse-cli` captures ARM Semihosting (`BKPT #0xAB`), SEGGER RTT (`_SEGGER_RTT` Up0), and propagates `SYS_EXIT_EXTENDED` exit codes and HardFault failures for `cargo test` / CI.

## Interactive GDB debugging

```bash
pulse-cli gdb target/thumbv7em-none-eabihf/debug/app --mcu stm32f407zet6 --port 3333 --uart-stdout
# In another terminal:
arm-none-eabi-gdb -ex "target remote 127.0.0.1:3333" -ex "monitor reset halt" target/thumbv7em-none-eabihf/debug/app
```
