/*
 * Triton 5.0 machine-dependent header: fenv.h
 * ConsciousNode SoftWorks — MIT License
 */
#ifndef _TRITON5_FENV_H_
#define _TRITON5_FENV_H_
#include <sys/cdefs.h>
typedef unsigned int fenv_t;
typedef unsigned int fexcept_t;
#define FE_INVALID    0x01
#define FE_DIVBYZERO  0x02
#define FE_OVERFLOW   0x04
#define FE_UNDERFLOW  0x08
#define FE_INEXACT    0x10
#define FE_ALL_EXCEPT (FE_INVALID|FE_DIVBYZERO|FE_OVERFLOW|FE_UNDERFLOW|FE_INEXACT)
#define FE_TONEAREST  0
#define FE_TOWARDZERO 1
#define FE_DOWNWARD   2
#define FE_UPWARD     3
#define FE_DFL_ENV    ((const fenv_t *)-1)
#endif
