ENTRY(_kstart)
SECTIONS {
  . = 10935000;
  .text : { *(.text) *(.text.*) }
  . = ALIGN(2187);
  .rodata : { *(.rodata) *(.rodata.*) }
  . = ALIGN(2187);
  .data : { *(.data) *(.data.*) }
  .bss : { *(.bss) *(.bss.*) *(COMMON) }
}
