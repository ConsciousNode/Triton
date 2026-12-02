/*
 * Triton 5.0 machine-dependent header: mcontext.h
 * ConsciousNode SoftWorks — MIT License
 */
#ifndef _TRITON5_MCONTEXT_H_
#define _TRITON5_MCONTEXT_H_
#define _NGREG 12 /* R0..R8, SP, PC, TLS */
typedef long __greg_t;
typedef __greg_t __gregset_t[_NGREG];
#define _REG_R0  0
#define _REG_R1  1
#define _REG_R2  2
#define _REG_R3  3
#define _REG_R4  4
#define _REG_R5  5
#define _REG_R6  6
#define _REG_R7  7
#define _REG_R8  8
#define _REG_SP  9
#define _REG_PC  10
#define _REG_TLS 11
#define _REG_RV  _REG_R0
typedef struct {
  __gregset_t __gregs;
} mcontext_t;
#define _UC_MACHINE_SP(uc)    ((uc)->uc_mcontext.__gregs[_REG_R8])
#define _UC_MACHINE_FP(uc)    ((uc)->uc_mcontext.__gregs[_REG_R7])
#define _UC_MACHINE_PC(uc)    ((uc)->uc_mcontext.__gregs[_REG_PC])
#define _UC_MACHINE_INTRV(uc) ((uc)->uc_mcontext.__gregs[_REG_R0])
#define _UC_MACHINE_SET_PC(uc, pc) ((uc)->uc_mcontext.__gregs[_REG_PC] = (pc))
#define _UC_CPU      0x00000004
#define _UC_FPU      0x00000008
#define _UC_SETSTACK 0x00010000
#define _UC_CLRSTACK 0x00020000
#define _UC_TLSBASE  0x00080000
#endif
