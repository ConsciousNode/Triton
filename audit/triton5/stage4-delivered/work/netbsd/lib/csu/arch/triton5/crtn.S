/* Triton 5 crtn.S (MIT) */
  .section .init,"ax",@progbits
  MOV R8, R7
  POP R7
  RET

  .section .fini,"ax",@progbits
  MOV R8, R7
  POP R7
  RET
