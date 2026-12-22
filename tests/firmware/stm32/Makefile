# Auto-detect arm-none-eabi-gcc; fall back to clang + ld.lld + llvm-objcopy.
HAS_GCC := $(shell command -v arm-none-eabi-gcc 2>/dev/null)

ifneq ($(HAS_GCC),)
CC            := arm-none-eabi-gcc
OBJCOPY       := arm-none-eabi-objcopy
TARGET_FLAGS  :=
LD_TOOL_FLAGS :=
else
CC            := clang
OBJCOPY       := llvm-objcopy
TARGET_FLAGS  := --target=arm-none-eabi
LD_TOOL_FLAGS := -fuse-ld=lld
endif

COMMON_CFLAGS := -mthumb -O1 -ffreestanding -fno-builtin -Wall -Wextra -Icommon
COMMON_LD     := $(LD_TOOL_FLAGS) -nostdlib -nostartfiles -Wl,--gc-sections -Wl,--build-id=none

CFLAGS_F0 := $(TARGET_FLAGS) -mcpu=cortex-m0 $(COMMON_CFLAGS)
CFLAGS_M0P := $(TARGET_FLAGS) -mcpu=cortex-m0plus $(COMMON_CFLAGS)
CFLAGS_F1 := $(TARGET_FLAGS) -mcpu=cortex-m3 $(COMMON_CFLAGS)
CFLAGS_F4 := $(TARGET_FLAGS) -mcpu=cortex-m4 -mfpu=fpv4-sp-d16 -mfloat-abi=hard -fno-math-errno $(COMMON_CFLAGS)
CFLAGS_H7 := $(TARGET_FLAGS) -mcpu=cortex-m7 -mfpu=fpv4-sp-d16 -mfloat-abi=hard -fno-math-errno $(COMMON_CFLAGS)

BUILD_DIR := build
BIN_DIR   := bin

SRCS_F0 := $(wildcard f030_*.c)
SRCS_C0 := $(wildcard c031_*.c)
SRCS_G0 := $(wildcard g071_*.c)
SRCS_F1 := $(wildcard f103_*.c)
SRCS_F4 := $(wildcard f407_*.c)
SRCS_L4 := $(wildcard l476_*.c)
SRCS_H7 := $(wildcard h743_*.c)
SRCS_WB := $(wildcard wb55_*.c)

BINS := $(patsubst %.c,$(BIN_DIR)/%.bin,$(SRCS_F0) $(SRCS_C0) $(SRCS_G0) $(SRCS_F1) $(SRCS_F4) $(SRCS_L4) $(SRCS_H7) $(SRCS_WB))

.PHONY: all clean

all: $(BINS)

$(BUILD_DIR) $(BIN_DIR):
	mkdir -p $@

$(BUILD_DIR)/f030_%.elf: f030_%.c common/stm32f030.ld common/stm32_test.h | $(BUILD_DIR)
	$(CC) $(CFLAGS_F0) $(COMMON_LD) -T common/stm32f030.ld -o $@ $<

$(BUILD_DIR)/f103_%.elf: f103_%.c common/stm32f103.ld common/stm32_test.h | $(BUILD_DIR)
	$(CC) $(CFLAGS_F1) $(COMMON_LD) -T common/stm32f103.ld -o $@ $<

$(BUILD_DIR)/f407_%.elf: f407_%.c common/stm32f407.ld common/stm32_test.h | $(BUILD_DIR)
	$(CC) $(CFLAGS_F4) $(COMMON_LD) -T common/stm32f407.ld -o $@ $<

$(BUILD_DIR)/c031_%.elf: c031_%.c common/stm32c031.ld common/stm32_test.h | $(BUILD_DIR)
	$(CC) $(CFLAGS_M0P) $(COMMON_LD) -T common/stm32c031.ld -o $@ $<

$(BUILD_DIR)/g071_%.elf: g071_%.c common/stm32g071.ld common/stm32_test.h | $(BUILD_DIR)
	$(CC) $(CFLAGS_M0P) $(COMMON_LD) -T common/stm32g071.ld -o $@ $<

$(BUILD_DIR)/l476_%.elf: l476_%.c common/stm32l476.ld common/stm32_test.h | $(BUILD_DIR)
	$(CC) $(CFLAGS_F4) $(COMMON_LD) -T common/stm32l476.ld -o $@ $<

$(BUILD_DIR)/h743_%.elf: h743_%.c common/stm32h743.ld common/stm32_test.h | $(BUILD_DIR)
	$(CC) $(CFLAGS_H7) $(COMMON_LD) -T common/stm32h743.ld -o $@ $<

$(BUILD_DIR)/wb55_%.elf: wb55_%.c common/stm32wb55.ld common/stm32_test.h | $(BUILD_DIR)
	$(CC) $(CFLAGS_F4) $(COMMON_LD) -T common/stm32wb55.ld -o $@ $<

$(BIN_DIR)/%.bin: $(BUILD_DIR)/%.elf | $(BIN_DIR)
	$(OBJCOPY) -O binary $< $@

clean:
	rm -rf $(BUILD_DIR)
