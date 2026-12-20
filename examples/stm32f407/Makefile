CROSS_COMPILE ?= arm-none-eabi-
CC            := $(CROSS_COMPILE)gcc
OBJCOPY       := $(CROSS_COMPILE)objcopy

CFLAGS  := -mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard -fno-math-errno -O1 -g -ffreestanding -fno-builtin -Wall -Wextra
LDFLAGS := -T stm32f407zet6.ld -nostdlib -nostartfiles -Wl,--gc-sections

BUILD_DIR := build
ELF       := $(BUILD_DIR)/stm32f407_explorer.elf
BIN       := $(BUILD_DIR)/stm32f407_explorer.bin

.PHONY: all clean

all: $(ELF) $(BIN)

$(BUILD_DIR):
	mkdir -p $(BUILD_DIR)

$(ELF): main.c stm32f407zet6.ld | $(BUILD_DIR)
	$(CC) $(CFLAGS) $(LDFLAGS) -o $@ main.c

$(BIN): $(ELF)
	$(OBJCOPY) -O binary $< $@

clean:
	rm -rf $(BUILD_DIR)
