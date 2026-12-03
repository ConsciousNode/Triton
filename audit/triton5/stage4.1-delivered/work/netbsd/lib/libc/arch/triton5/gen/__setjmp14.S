/* Triton 5 __setjmp14 / __longjmp14 (MIT) */
#include <machine/asm.h>
#include <machine/setjmp.h>
#include <sys/syscall.h>

/* __setjmp14 saves signal mask then delegates to _setjmp */
ENTRY(__setjmp14)
  PUSH R7
  MOV R7, R8
  PUSH R4
  MOV R4, R0
  /* sigprocmask(SIG_BLOCK=1, NULL, &env[_JB_SIGMASK]) */
  LI R0, 1
  LI R1, 0
  ADDI R2, R4, _JB_SIGMASK * 4
  SYSCALL SYS___sigprocmask14
  MOV R0, R4
  POP R4
  MOV R8, R7
  POP R7
  JMP_SYM _setjmp
END(__setjmp14)

ENTRY(__longjmp14)
  PUSH R4
  PUSH R5
  MOV R4, R0
  MOV R5, R1
  /* sigprocmask(SIG_SETMASK=3, &env[_JB_SIGMASK], NULL) */
  LI R0, 3
  ADDI R1, R4, _JB_SIGMASK * 4
  LI R2, 0
  SYSCALL SYS___sigprocmask14
  MOV R0, R4
  MOV R1, R5
  POP R5
  POP R4
  JMP_SYM _longjmp
END(__longjmp14)
