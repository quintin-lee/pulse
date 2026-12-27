# Rebuild the STM32Cube HAL corpus (hal_gpio_toggle.bin) for Pulse.
#
# The vendor STM32F4 HAL / CMSIS sources are NOT vendored in this repo.
# Point HAL_DIR at a local STM32CubeF4 tree or a CubeMX-generated project
# (the one used to produce the checked-in bin was a CubeMX F407ZGTx template
# with STM32F4xx HAL v1.8.1):
#
#   make -C tests/firmware/stm32/hal HAL_DIR=/path/to/cubemx-project
#
# Notes:
# - startup_stm32f407zgtx.s in this directory is the CubeMX startup with the
#   `bl __libc_init_array` call removed, so the image links without newlib
#   (freestanding, like the rest of the Pulse test firmware).
# - The checked-in hal_gpio_toggle.bin is 6 KB; it needs no cross-compiler
#   to run the regression test.
TARGET := hal_gpio_toggle
BUILD_DIR := build
HAL_DIR ?= /home/quintin/Data/source/mcu/stm32/stm32cube-workspace/Template
CC := arm-none-eabi-gcc
OBJCOPY := arm-none-eabi-objcopy

C_SOURCES := \
hal_gpio_toggle.c \
$(HAL_DIR)/Core/Src/stm32f4xx_it.c \
$(HAL_DIR)/Core/Src/stm32f4xx_hal_msp.c \
$(HAL_DIR)/Core/Src/system_stm32f4xx.c \
$(wildcard $(HAL_DIR)/Drivers/STM32F4xx_HAL_Driver/Src/*.c)

C_INCLUDES := \
-I$(HAL_DIR)/Drivers/STM32F4xx_HAL_Driver/Inc \
-I$(HAL_DIR)/Drivers/STM32F4xx_HAL_Driver/Inc/Legacy \
-I$(HAL_DIR)/Drivers/CMSIS/Device/ST/STM32F4xx/Include \
-I$(HAL_DIR)/Drivers/CMSIS/Include \
-I$(HAL_DIR)/Core/Inc

CFLAGS := -mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard -O1 -g \
  -ffreestanding -fno-builtin -Wall -Wextra $(C_INCLUDES) \
  -DSTM32F407xx -DUSE_HAL_DRIVER

LDFLAGS := -T $(HAL_DIR)/STM32F407ZGTX_FLASH.ld -nostdlib -Wl,--gc-sections

.PHONY: all clean

all: $(BUILD_DIR)/$(TARGET).bin

$(BUILD_DIR):
	mkdir -p $@

$(BUILD_DIR)/$(TARGET).elf: hal_gpio_toggle.c startup_stm32f407zgtx.s $(HAL_DIR)/STM32F407ZGTX_FLASH.ld | $(BUILD_DIR)
	$(CC) $(CFLAGS) startup_stm32f407zgtx.s $(C_SOURCES) $(LDFLAGS) -o $@

$(BUILD_DIR)/$(TARGET).bin: $(BUILD_DIR)/$(TARGET).elf
	$(OBJCOPY) -O binary $< $@

clean:
	rm -rf $(BUILD_DIR)
