/* Triton 5 sbrk (MIT) */
#include "SYS.h"
ENTRY(_sbrk)
  PUSH R4
  PUSH R5
  MOV R4, R0
  /* Load old __curbrk into R5 */
  LA R2, __curbrk
  LT R5, R2, -1090
  MULI R5, R5, 256
  LT R3, R2, -1091
  ADD R5, R5, R3
  MULI R5, R5, 256
  LT R3, R2, -1092
  ADD R5, R5, R3
  MULI R5, R5, 256
  LT R3, R2, -1093
  ADD R5, R5, R3
  WRAPS R5, R5, 32
  CMPI R4, 0
  JZX 2f
  ADD R0, R5, R4
  PUSH R0
  SYSTRAP(break)
  CMPI R3, 0
  JNZX 1f
  POP R4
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
2:
  MOV R0, R5
  POP R5
  POP R4
  RET
1:
  POP R4
  POP R5
  POP R4
  JUMP_TO_CERROR()
END(_sbrk)
WEAK_ALIAS(sbrk, _sbrk)
