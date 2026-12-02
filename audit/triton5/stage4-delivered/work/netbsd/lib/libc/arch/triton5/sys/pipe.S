/* Triton 5 pipe (MIT) */
#include "SYS.h"
ENTRY(_pipe)
  PUSH R4
  MOV R4, R0
  LI R1, 0
  SYSTRAP(pipe2)
  CMPI R3, 0
  JNZX 1f
  POP R4
  RET
1:
  POP R4
  JUMP_TO_CERROR()
END(_pipe)
WEAK_ALIAS(pipe, _pipe)
