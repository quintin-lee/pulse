# STM32Cube HAL corpus firmware (STM32F407ZET6)

`hal_gpio_toggle.bin` is built against the vendor **STM32CubeF4 HAL** (HAL v1.8.1,
BSD-3-Clause) instead of Pulse's hand-written `common/stm32_test.h` register
shims used by the other firmware in `../`. It is the "does real vendor SDK code
actually boot and run" check for the Cortex-M4F core and the F4 peripheral set.

## What it does

1. `HAL_Init()` — resets peripherals, initialises Flash prefetch, configures the
   SysTick time base (HAL Tick source defaults to SysTick).
2. `SystemClock_Config()` — the CubeMX HSE-bypass → PLL 168 MHz / AHB 1 /
   APB1 ÷4 / APB2 ÷2 sequence, including `HAL_RCC_OscConfig` and
   `HAL_RCC_ClockConfig(…, FLASH_LATENCY_5)`.
3. `HAL_GPIO_Init(GPIOF, PF9|PF10, push-pull output)` and then an infinite loop
   of `HAL_GPIO_WritePin(GPIOF, PF9|PF10, RESET/SET)`.
4. Writes `0x50414C48` ("PALH") to `0x2001FF00` (top of SRAM) after init so a
   test can assert the SDK startup path completed without faulting.

## What it proves (and does not)

- Proves: the vendor HAL boot sequence (RCC/PWR/FLASH/SysTick register touches)
  runs without HardFault on Pulse, and `HAL_GPIO_WritePin` produces real
  `PinChange` events on PF9/PF10.
- Does **not** prove: cycle accuracy of any peripheral (it only checks
  "boots and toggles pins"), or that the full CubeMX middleware stack works.
  The HAL's `HAL_Delay` / timeouts depend on SysTick, which Pulse models, but
  no assertion in this corpus depends on wall-clock accuracy.

## Rebuild

The vendor HAL/CMSIS tree is not vendored here. With a local CubeMX project:

```bash
make -C tests/firmware/stm32/hal HAL_DIR=/path/to/cubemx-project
cp tests/firmware/stm32/hal/build/hal_gpio_toggle.bin tests/firmware/stm32/hal/
```

`startup_stm32f407zgtx.s` is the CubeMX startup with `bl __libc_init_array`
removed so the image links freestanding without newlib (same convention as
the other bare-metal firmware in this repo).

Regression test: `crates/pulse-arm-cm/tests/firmware_e2e.rs::e2e_f407_cubemx_hal_boots_and_toggles_pins`.
