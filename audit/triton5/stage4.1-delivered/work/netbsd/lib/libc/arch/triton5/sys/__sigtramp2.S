/* Triton 5 signal trampoline (MIT) */
#include "SYS.h"
ENTRY(__sigtramp_siginfo_2)
  /* R0 = ucontext_t * on return from handler */
  SYSTRAP(setcontext)
  LI R0, -1
  SYSTRAP(exit)
  HALT
END(__sigtramp_siginfo_2)
