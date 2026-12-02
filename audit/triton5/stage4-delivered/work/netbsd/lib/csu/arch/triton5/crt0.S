/*
 * Triton 5.0 NetBSD Program Startup (lib/csu/arch/triton5/crt0.S)
 * ConsciousNode SoftWorks — MIT License
 *
 * Kernel enters _start with:
 *   R0 = ps_strings pointer (C address space)
 *   R8 = initial C stack pointer pointing at [argc, argv..., NULL, envp..., NULL, auxv...]
 *   SPR_TLS = initial TLS TCB pointer (if PT_TLS present)
 * Calls NetBSD ___start(void (*cleanup)(void), struct ps_strings *ps_strings).
 */
#include <machine/asm.h>

  .text
  .globl _start
  .type _start, @function
_start:
  MOV R7, R8
  /* ___start(cleanup = NULL, ps_strings = R0) */
  MOV R1, R0
  LI R0, 0
  CALL_SYM ___start
  /* Should never return; exit(127) if it does */
  LI R0, 127
  SYSCALL 1
  HALT
END(_start)
