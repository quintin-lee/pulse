/* Minimal linker script for STM32H743VIT6 (2MB Flash, 128KB DTCM, 512KB AXI SRAM, 64KB ITCM) */
ENTRY(Reset_Handler)

MEMORY
{
  FLASH   (rx)  : ORIGIN = 0x08000000, LENGTH = 2048K
  DTCM    (rwx) : ORIGIN = 0x20000000, LENGTH = 128K
  AXISRAM (rw)  : ORIGIN = 0x24000000, LENGTH = 512K
  ITCM    (rwx) : ORIGIN = 0x00000000, LENGTH = 64K
}

_estack = ORIGIN(DTCM) + LENGTH(DTCM) - 256;

SECTIONS
{
  .isr_vector : { . = ALIGN(4); KEEP(*(.isr_vector)) . = ALIGN(4); } > FLASH
  .text : { . = ALIGN(4); *(.text*) *(.rodata*) . = ALIGN(4); _etext = .; } > FLASH
  _sidata = LOADADDR(.data);
  .data : { . = ALIGN(4); _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > DTCM AT > FLASH
  .bss (NOLOAD) : { . = ALIGN(4); _sbss = .; *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; } > DTCM
  .axisram (NOLOAD) : { . = ALIGN(4); *(.axisram*) . = ALIGN(4); } > AXISRAM
}
