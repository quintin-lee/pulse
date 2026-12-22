/* Minimal linker script for STM32L476RGT6 (1MB Flash, 96KB SRAM, 32KB SRAM2, 256B mailbox) */
ENTRY(Reset_Handler)

MEMORY
{
  FLASH (rx)  : ORIGIN = 0x08000000, LENGTH = 1024K
  SRAM  (rwx) : ORIGIN = 0x20000000, LENGTH = 96K
  SRAM2 (rw)  : ORIGIN = 0x10000000, LENGTH = 32K
}

_estack = ORIGIN(SRAM) + LENGTH(SRAM) - 256;

SECTIONS
{
  .isr_vector : { . = ALIGN(4); KEEP(*(.isr_vector)) . = ALIGN(4); } > FLASH
  .text : { . = ALIGN(4); *(.text*) *(.rodata*) . = ALIGN(4); _etext = .; } > FLASH
  _sidata = LOADADDR(.data);
  .data : { . = ALIGN(4); _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > SRAM AT > FLASH
  .bss (NOLOAD) : { . = ALIGN(4); _sbss = .; *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; } > SRAM
  .sram2 (NOLOAD) : { . = ALIGN(4); *(.sram2*) . = ALIGN(4); } > SRAM2
}
