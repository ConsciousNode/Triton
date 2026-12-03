/*
 * Triton 5.0 _setjmp / _longjmp (lib/libc/arch/triton5/gen/_setjmp.S)
 * ConsciousNode SoftWorks — MIT License
 *
 * Saves R4, R5, R6, R7 (fp), R8 (csp), hardware SP (via SYS_sysarch op=1),
 * and return PC into jmp_buf (each slot 4 bytes LE).
 */
#include <machine/asm.h>
#include <machine/setjmp.h>
#include <sys/syscall.h>

/* Helper macro to store 32-bit reg into [R2 + slot*4 - 1093] */
#define JB_ST(reg, slot)   WRAPU R3, reg, 8;;   ST R3, R2, (slot)*4 - 1093;;   LI R3, 8;; BSHR R3, reg, R3;; WRAPU R3, R3, 8;;   ST R3, R2, (slot)*4 - 1092;;   LI R3, 16;; BSHR R3, reg, R3;; WRAPU R3, R3, 8;;   ST R3, R2, (slot)*4 - 1091;;   LI R3, 24;; BSHR R3, reg, R3;; WRAPU R3, R3, 8;;   ST R3, R2, (slot)*4 - 1090

#define JB_LD(reg, slot)   LT reg, R2, (slot)*4 - 1090;;   MULI reg, reg, 256;;   LT R3, R2, (slot)*4 - 1091;; ADD reg, reg, R3;;   MULI reg, reg, 256;;   LT R3, R2, (slot)*4 - 1092;; ADD reg, reg, R3;;   MULI reg, reg, 256;;   LT R3, R2, (slot)*4 - 1093;; ADD reg, reg, R3;;   WRAPS reg, reg, 32

ENTRY(_setjmp)
  MOV R2, R0
  /* Pop return PC from hw shadow stack, save it, push it back */
  POP R1
  PUSH R1
  JB_ST(R1, _JB_PC)
  /* Save magic */
  LC R1, 0x54354A42
  JB_ST(R1, _JB_MAGIC)
  /* Save callee-saved registers R4, R5, R6, R7 (fp), R8 (csp) */
  JB_ST(R4, _JB_R4)
  JB_ST(R5, _JB_R5)
  JB_ST(R6, _JB_R6)
  JB_ST(R7, _JB_R7)
  JB_ST(R8, _JB_R8)
  /* Query hardware SP via SYS_sysarch(1 = TRITON5_GET_HWSP, 0) */
  LI R0, 1
  LI R1, 0
  SYSCALL SYS_sysarch
  JB_ST(R0, _JB_HWSP)
  /* Return 0 */
  LI R0, 0
  RET
END(_setjmp)

ENTRY(_longjmp)
  MOV R2, R0
  /* Prepare return value in R1: if val == 0, val = 1 */
  CMPI R1, 0
  JNZX 1f
  LI R1, 1
1:
  PUSH R1
  /* Restore callee-saved registers R4..R8 */
  JB_LD(R4, _JB_R4)
  JB_LD(R5, _JB_R5)
  JB_LD(R6, _JB_R6)
  JB_LD(R7, _JB_R7)
  JB_LD(R8, _JB_R8)
  /* Restore hardware SP via SYS_sysarch(2 = TRITON5_SET_HWSP, saved_hwsp) */
  POP R0
  /* Keep return value in R0 across sysarch? Save in R1? No, pass hwsp in R1, save val on C stack or use R0 after */
  /* Wait: R8 is restored! Store retval temporarily at [R8 - 4], restore hwsp, reload retval */
  MOV R1, R0
  /* Save retval into R2? R2 holds jmp_buf! Save jmp_buf in R0 temporarily */
  PUSH R1
  JB_LD(R1, _JB_HWSP)
  /* Load saved PC before sysarch? We can load after sysarch since R2 is preserved across SYSCALL? Kernel preserves R4..R8, so save R2 & retval in R0? No, let's load PC into R3! */
  /* Better: put retval in [R8 - 1097..-1094] (below csp), load hwsp into R1, call sysarch(2, hwsp) */
  POP R0
  /* Save retval (R0) at [R8 - 4] (below C stack, safe since we don't call anything) */
  WRAPU R3, R0, 8
  ST R3, R8, -1097
  LI R3, 8;; BSHR R3, R0, R3;; WRAPU R3, R3, 8
  ST R3, R8, -1096
  LI R3, 16;; BSHR R3, R0, R3;; WRAPU R3, R3, 8
  ST R3, R8, -1095
  LI R3, 24;; BSHR R3, R0, R3;; WRAPU R3, R3, 8
  ST R3, R8, -1094
  /* Save PC at [R8 - 8] */
  JB_LD(R0, _JB_PC)
  WRAPU R3, R0, 8
  ST R3, R8, -1101
  LI R3, 8;; BSHR R3, R0, R3;; WRAPU R3, R3, 8
  ST R3, R8, -1100
  LI R3, 16;; BSHR R3, R0, R3;; WRAPU R3, R3, 8
  ST R3, R8, -1099
  LI R3, 24;; BSHR R3, R0, R3;; WRAPU R3, R3, 8
  ST R3, R8, -1098
  /* Restore hw SP via SYS_sysarch(2, saved_hwsp) */
  JB_LD(R1, _JB_HWSP)
  LI R0, 2
  SYSCALL SYS_sysarch
  /* Pop the return address slot that was on hwsp when _setjmp was called */
  POP R3
  /* Reload return value into R0 */
  LT R0, R8, -1094
  MULI R0, R0, 256
  LT R3, R8, -1095;; ADD R0, R0, R3
  MULI R0, R0, 256
  LT R3, R8, -1096;; ADD R0, R0, R3
  MULI R0, R0, 256
  LT R3, R8, -1097;; ADD R0, R0, R3
  WRAPS R0, R0, 32
  /* Reload saved PC into R3 and jump */
  LT R3, R8, -1098
  MULI R3, R3, 256
  LT R1, R8, -1099;; ADD R3, R3, R1
  MULI R3, R3, 256
  LT R1, R8, -1100;; ADD R3, R3, R1
  MULI R3, R3, 256
  LT R1, R8, -1101;; ADD R3, R3, R1
  WRAPS R3, R3, 32
  JR R3
END(_longjmp)
