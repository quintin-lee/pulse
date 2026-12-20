# STM32F407ZET6 Explorer Bare-Metal Example

This directory provides a minimal, self-contained `arm-none-eabi-gcc` project targeting Pulse51's `stm32f407zet6` (Cortex-M4F, FPv4-SP single-precision FPU, 168 MHz, 512 KB Flash, 128 KB SRAM, 64 KB CCM RAM) profile.

## Board Presets (Web / Desktop)

| Preset ID | Description | Key Peripherals |
| --- | --- | --- |
| `stm32f407zet6-lab` | Basic M4 lab board | `PF0..PF7` active-low LEDs, `KEY2(PE2)`/`KEY1(PE3)`/`KEY0(PE4)`/`WKUP(PA0)`, logic analyzer on `PF` |
| `stm32f407zet6-oled-lab` | Explorer combo board (matches built-in `stm32f407-explorer-demo`) | `I2C1` SSD1306 (`PB6/PB7`), `TIM2` WS2812 strip (`PA5`, ch2), `ADC1_IN0` slider (`PA0`), `PF0..PF7` active-low LEDs, `PE2/PE3/PE4` keys |

## What the Firmware Demonstrates

1. **Cortex-M4F `CPUID`, FPv4-SP FPU & 64 KB CCM RAM**: Enables `CPACR` (`CP10`/`CP11`), executes hardware single-precision `float` ops (`sqrtf`, multiply-add, `vcvt`), writes/reads `ccm_scratch` in `.ccmram` (`0x1000_0000`), and reads `SCB->CPUID` (`0x410FC241`).
2. **AHB1 / APB1 / APB2 Clock Enable**: Configures STM32F4 `RCC` (`0x4002_3800`) to enable `GPIOA`/`GPIOB`/`GPIOF`, `TIM2`/`I2C1`, and `USART1`/`ADC1`.
3. **`USART1` (`0x4001_1000`)**: Prints `CPUID` and `CCM` verification values.
4. **`I2C1` (`0x4000_5400`)**: Initializes SSD1306 (`0x3C`) and draws the `"F407 M4"` banner on pages 2–3.
5. **`ADC1` (`SWSTART` bit 30) -> `TIM2` PWM**: Reads `ADC1_IN0` (`PA0`) and updates `TIM2->CCR1` (`0..1000‰`).
6. **`GPIOF` (`0x4002_1400`)**: Active-low LED marquee on `PF0..PF7` via `BSRR`.

## Build & Run

```bash
make -C examples/stm32f407
cargo run -p pulse51-cli -- run --mcu stm32f407zet6 --max-cycles 20000 examples/stm32f407/build/stm32f407_explorer.elf
```

The built-in browser/desktop example (`stm32f407-explorer-demo`) uses the pre-generated raw binary `examples/firmware/stm32f407_explorer_demo.bin` (via `python3 examples/firmware/gen_multi_arch_examples.py`), so it runs without installing `arm-none-eabi-gcc`.
