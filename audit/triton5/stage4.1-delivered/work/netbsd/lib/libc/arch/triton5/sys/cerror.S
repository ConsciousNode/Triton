/* Triton 5 __cerror (MIT) */
#include "SYS.h"

ENTRY(__cerror)
  PUSH R7
  MOV R7, R8
  PUSH R4
  MOV R4, R0
  CALL_SYM __errno
  /* Store 32-bit errno R4 to [R0 - 1093 .. R0 - 1090] */
  WRAPU R3, R4, 8
  ST R3, R0, -1093
  LI R3, 8
  BSHR R3, R4, R3
  WRAPU R3, R3, 8
  ST R3, R0, -1092
  LI R3, 16
  BSHR R3, R4, R3
  WRAPU R3, R3, 8
  ST R3, R0, -1091
  LI R3, 24
  BSHR R3, R4, R3
  WRAPU R3, R3, 8
  ST R3, R0, -1090
  POP R4
  LI R0, -1
  LI R1, -1
  MOV R8, R7
  POP R7
  RET
END(__cerror)
