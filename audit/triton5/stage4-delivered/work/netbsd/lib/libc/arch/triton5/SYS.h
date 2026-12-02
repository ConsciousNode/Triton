/*
 * Triton 5.0 NetBSD System Call Stubs (lib/libc/arch/triton5/SYS.h)
 * ConsciousNode SoftWorks — MIT License
 *
 * Syscall ABI:
 *   SYSCALL SYS_<name> traps to Vector 6 with SPR_ECAUSE = SYS_<name>.
 *   Args 0..2 in R0..R2;; args 3+ on C stack [R8 + 0], [R8 + 4], ...
 *   Return: R3 == 0 => success (R0 / (R0, R1));; R3 != 0 => error (R0 = errno).
 */
#include <sys/syscall.h>
#include <machine/asm.h>

#define SYSTRAP(x)      SYSCALL SYS_##x

#define JUMP_TO_CERROR() JMP_SYM _C_LABEL(__cerror)

#define _SYSCALL_NOERROR(x, y)   ENTRY(x);;   SYSTRAP(y)

#define _SYSCALL(x, y)   _SYSCALL_NOERROR(x, y);;   CMPI R3, 0;;   JNZX 1f;;   RET;; 1: JUMP_TO_CERROR()

#define SYSCALL_NOERROR(x)   _SYSCALL_NOERROR(x, x);;   RET;;   END(x)

#define SYSCALL(x)   _SYSCALL(x, x);;   END(x)

#define PSEUDO_NOERROR(x, y)   _SYSCALL_NOERROR(x, y);;   RET;;   END(x)

#define PSEUDO(x, y)   _SYSCALL(x, y);;   END(x)

#define RSYSCALL_NOERROR(x) PSEUDO_NOERROR(x, x)
#define RSYSCALL(x)         PSEUDO(x, x)
#define WSYSCALL(weak, strong)   WEAK_ALIAS(weak, strong);;   PSEUDO(strong, weak)
