# STM32 Bare-Metal C Test Firmware Suite

Freestanding C verification firmwares for `pulse-arm-cm` covering STM32F030 (Cortex-M0), STM32C031/G071 (Cortex-M0+), STM32F103 (Cortex-M3), STM32F407/L476/WB55 (Cortex-M4F), and STM32H743 (Cortex-M7F, single-precision FPv4-SP compatible FPU).

## Result Mailbox Protocol

Each linker script reserves the top 256 bytes of SRAM starting at `_estack`:

| Word | Address | Meaning |
|---|---|---|
| `[0]` | `_estack + 0x00` | Magic: `0x50554C53` (`"PULS"`) |
| `[1]` | `_estack + 0x04` | Status: `1` = PASS, `0xDEADxxxx` = FAIL |
| `[2]` | `_estack + 0x08` | Data word 0 |
| `[3]` | `_estack + 0x0C` | Data word 1 |

Firmwares call `test_pass(d0, d1)` or `test_fail(code, d0)` and execute `WFI` in an infinite loop.

## Building

The `Makefile` prefers `arm-none-eabi-gcc` and automatically falls back to `clang --target=arm-none-eabi -fuse-ld=lld` + `llvm-objcopy`:

```bash
make -C tests/firmware/stm32
```

Deterministic raw `.bin` outputs are checked into `bin/` so `cargo test -p pulse-arm-cm --test firmware_e2e` runs without requiring a cross-compiler.

## Vendor-SDK corpus (`hal/`)

`hal/hal_gpio_toggle.c` is compiled against the real **STM32CubeF4 HAL** (not
`common/stm32_test.h`) and checked in as `hal/hal_gpio_toggle.bin` (6 KB). It
proves the vendor SDK boot path (`HAL_Init`, `SystemClock_Config`, `HAL_GPIO_Init`,
`HAL_GPIO_WritePin`) runs on Pulse without faulting and produces real PinChange
events. The HAL/CMSIS sources are not vendored; see `hal/README.md` for how to
rebuild against a local CubeMX project.
