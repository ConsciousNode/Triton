/*
 * Triton 5.0 machine-dependent header: ieeefp.h
 * ConsciousNode SoftWorks — MIT License
 */
#ifndef _TRITON5_IEEEFP_H_
#define _TRITON5_IEEEFP_H_
#include <sys/featuretest.h>
#if defined(_NETBSD_SOURCE) || defined(_ISOC99_SOURCE)
#include <machine/fenv.h>
#if !defined(_ISOC99_SOURCE)
typedef int fp_except;
typedef int fp_rnd;
#define FP_X_INV FE_INVALID
#define FP_X_DZ  FE_DIVBYZERO
#define FP_X_OFL FE_OVERFLOW
#define FP_X_UFL FE_UNDERFLOW
#define FP_X_IMP FE_INEXACT
#define FP_RN    FE_TONEAREST
#define FP_RZ    FE_TOWARDZERO
#define FP_RM    FE_DOWNWARD
#define FP_RP    FE_UPWARD
#endif
#endif
#endif
