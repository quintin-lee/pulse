# Embedded Rust on ESP32-C3 (RV32IMC) with Pulse

Copy `.cargo/config.toml` into your ESP32-C3 bare-metal / `esp-hal` project:

```bash
cargo run --release
```

For interactive debugging with `riscv32-esp-elf-gdb` or `gdb-multiarch`:

```bash
pulse-cli gdb target/riscv32imc-unknown-none-elf/debug/app --mcu esp32-c3 --port 3333 --uart-stdout
```
