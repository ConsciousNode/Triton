/*
 * Triton 5.0 machine-dependent header: signal.h
 * ConsciousNode SoftWorks — MIT License
 */
#ifndef _TRITON5_SIGNAL_H_
#define _TRITON5_SIGNAL_H_
#include <sys/featuretest.h>
typedef int sig_atomic_t;
#if defined(_NETBSD_SOURCE)
#include <machine/mcontext.h>
struct sigcontext {
  int sc_onstack;
  int __sc_mask13;
  __gregset_t sc_regs;
};
#endif
#endif
