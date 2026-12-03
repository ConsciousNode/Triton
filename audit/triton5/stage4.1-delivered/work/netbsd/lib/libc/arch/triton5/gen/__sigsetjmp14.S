/* Triton 5 __sigsetjmp14 / __siglongjmp14 (MIT) */
#include <machine/asm.h>
#include <machine/setjmp.h>

ENTRY(__sigsetjmp14)
  /* Save savemask flag (R1) at env[_JB_SAVEMASK] */
  WRAPU R3, R1, 8
  ST R3, R0, _JB_SAVEMASK * 4 - 1093
  CMPI R1, 0
  JZX 1f
  JMP_SYM __setjmp14
1:
  JMP_SYM _setjmp
END(__sigsetjmp14)

ENTRY(__siglongjmp14)
  LT R3, R0, _JB_SAVEMASK * 4 - 1093
  CMPI R3, 0
  JZX 1f
  JMP_SYM __longjmp14
1:
  JMP_SYM _longjmp
END(__siglongjmp14)
