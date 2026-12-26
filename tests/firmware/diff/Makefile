# Cortex-M differential-test corpora for `pulse-cli diff-qemu` (QEMU as the reference oracle).
# Regenerate checked-in .elf artifacts after editing the .c sources:
#   make -C tests/firmware/diff
HAS_GCC := $(shell command -v arm-none-eabi-gcc 2>/dev/null)

ifneq ($(HAS_GCC),)
CC := arm-none-eabi-gcc
TARGET_FLAGS :=
else
CC := clang
TARGET_FLAGS := --target=arm-none-eabi -fuse-ld=lld
endif

COMMON := -mthumb -O1 -ffreestanding -fno-builtin -Wall -Wextra -nostdlib -nostartfiles \
          -Wl,--build-id=none -Wl,--gc-sections -T cortexm_diff.ld

.PHONY: all clean

all: cortexm_alu.elf cortexm4f_fpu.elf

cortexm_alu.elf: cortexm_alu.c cortexm_diff.ld
	$(CC) $(TARGET_FLAGS) -mcpu=cortex-m3 $(COMMON) -o $@ $<

cortexm4f_fpu.elf: cortexm4f_fpu.c cortexm_diff.ld
	$(CC) $(TARGET_FLAGS) -mcpu=cortex-m4 -mfpu=fpv4-sp-d16 -mfloat-abi=hard $(COMMON) -o $@ $<

clean:
	rm -f cortexm_alu.elf cortexm4f_fpu.elf
