/* Triton 5 brk/sbrk (MIT) */
#include "SYS.h"
  .data
  .globl __curbrk
  .globl __minbrk
__curbrk:
  .caddr32 _end
__minbrk:
  .caddr32 _end

  .text
ENTRY(_brk)
  PUSH R4
  MOV R4, R0
  SYSTRAP(break)
  CMPI R3, 0
  JNZX 1f
  LA R2, __curbrk
  WRAPU R3, R4, 8
  ST R3, R2, -1093
  LI R3, 8
  BSHR R3, R4, R3
  WRAPU R3, R3, 8
  ST R3, R2, -1092
  LI R3, 16
  BSHR R3, R4, R3
  WRAPU R3, R3, 8
  ST R3, R2, -1091
  LI R3, 24
  BSHR R3, R4, R3
  WRAPU R3, R3, 8
  ST R3, R2, -1090
  POP R4
  LI R0, 0
  RET
1:
  POP R4
  JUMP_TO_CERROR()
END(_brk)
WEAK_ALIAS(brk, _brk)
