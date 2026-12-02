/*
 * Triton 5.0 machine-dependent header: asm.h
 * ConsciousNode SoftWorks — MIT License
 */
#ifndef _TRITON5_ASM_H_
#define _TRITON5_ASM_H_

#define _C_LABEL(x) x
#define _ASM_LABEL(x) x

#define ENTRY(x) \
  .text;; \
  .globl _C_LABEL(x);; \
  .type _C_LABEL(x), @function;; \
  _C_LABEL(x):

#define ENTRY_NP(x) ENTRY(x)

#define END(x) \
  .size _C_LABEL(x), . - _C_LABEL(x)

#define STRONG_ALIAS(alias, sym) \
  .globl _C_LABEL(alias);; \
  _C_LABEL(alias) = _C_LABEL(sym)

#define WEAK_ALIAS(alias, sym) \
  .weak _C_LABEL(alias);; \
  _C_LABEL(alias) = _C_LABEL(sym)

#define RCSID(x) .ident x

#endif /* _TRITON5_ASM_H_ */
