/*
 * Pulse STM32Cube HAL firmware corpus (our own code, built against the
 * vendor STM32F4 HAL driver at build time).
 *
 * Purpose: exercise real SDK startup (HAL_Init / SystemClock_Config /
 * HAL_GPIO_Init / HAL_GPIO_WritePin) on the Pulse STM32F407ZET6 core and
 * leave a verifiable marker in SRAM plus visible pin toggles on PF9/PF10.
 */
#include "stm32f4xx_hal.h"

#define PULSE_HAL_MARKER_ADDR ((volatile uint32_t *)0x2001FF00u)
#define PULSE_HAL_MARKER_MAGIC 0x50414C48u /* "PALH" */

static void system_clock_config(void)
{
  RCC_OscInitTypeDef osc = {0};
  RCC_ClkInitTypeDef clk = {0};

  __HAL_RCC_PWR_CLK_ENABLE();
  __HAL_PWR_VOLTAGESCALING_CONFIG(PWR_REGULATOR_VOLTAGE_SCALE1);

  osc.OscillatorType = RCC_OSCILLATORTYPE_HSE;
  osc.HSEState = RCC_HSE_BYPASS;
  osc.PLL.PLLState = RCC_PLL_ON;
  osc.PLL.PLLSource = RCC_PLLSOURCE_HSE;
  osc.PLL.PLLM = 4;
  osc.PLL.PLLN = 168;
  osc.PLL.PLLP = RCC_PLLP_DIV2;
  osc.PLL.PLLQ = 4;
  if (HAL_RCC_OscConfig(&osc) != HAL_OK) {
    while (1) { }
  }

  clk.ClockType = RCC_CLOCKTYPE_HCLK | RCC_CLOCKTYPE_SYSCLK
                | RCC_CLOCKTYPE_PCLK1 | RCC_CLOCKTYPE_PCLK2;
  clk.SYSCLKSource = RCC_SYSCLKSOURCE_PLLCLK;
  clk.AHBCLKDivider = RCC_SYSCLK_DIV1;
  clk.APB1CLKDivider = RCC_HCLK_DIV4;
  clk.APB2CLKDivider = RCC_HCLK_DIV2;
  if (HAL_RCC_ClockConfig(&clk, FLASH_LATENCY_5) != HAL_OK) {
    while (1) { }
  }
}

static void gpio_init(void)
{
  GPIO_InitTypeDef init = {0};

  __HAL_RCC_GPIOF_CLK_ENABLE();

  HAL_GPIO_WritePin(GPIOF, GPIO_PIN_9 | GPIO_PIN_10, GPIO_PIN_RESET);
  init.Pin = GPIO_PIN_9 | GPIO_PIN_10;
  init.Mode = GPIO_MODE_OUTPUT_PP;
  init.Pull = GPIO_NOPULL;
  init.Speed = GPIO_SPEED_FREQ_LOW;
  HAL_GPIO_Init(GPIOF, &init);
}

int main(void)
{
  HAL_Init();
  system_clock_config();
  gpio_init();

  *PULSE_HAL_MARKER_ADDR = PULSE_HAL_MARKER_MAGIC;

  while (1) {
    HAL_GPIO_WritePin(GPIOF, GPIO_PIN_9 | GPIO_PIN_10, GPIO_PIN_RESET);
    HAL_GPIO_WritePin(GPIOF, GPIO_PIN_9 | GPIO_PIN_10, GPIO_PIN_SET);
  }
}

