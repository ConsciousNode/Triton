/* Triton 5 crti.S (MIT) */
  .section .init,"ax",@progbits
  .globl _init
_init:
  PUSH R7
  MOV R7, R8

  .section .fini,"ax",@progbits
  .globl _fini
_fini:
  PUSH R7
  MOV R7, R8
