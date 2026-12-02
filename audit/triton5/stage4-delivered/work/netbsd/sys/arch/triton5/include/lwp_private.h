/*
 * Triton 5.0 machine-dependent header: lwp_private.h
 * ConsciousNode SoftWorks — MIT License
 */
#ifndef _TRITON5_LWP_PRIVATE_H_
#define _TRITON5_LWP_PRIVATE_H_
#include <sys/cdefs.h>
#include <sys/tls.h>

#define TLS_TP_OFFSET  0
#define TLS_TCB_ALIGN  4
#define TLS_DTV_OFFSET 0

__BEGIN_DECLS
void *_lwp_getprivate(void);
static __inline void *
__lwp_getprivate_fast(void)
{
  void *tp;
  __asm__ __volatile__("RDTLS %0" : "=r"(tp));
  return tp;
}
static __inline struct tls_tcb *
__lwp_gettcb_fast(void)
{
  return (struct tls_tcb *)__lwp_getprivate_fast();
}
__END_DECLS
#endif
