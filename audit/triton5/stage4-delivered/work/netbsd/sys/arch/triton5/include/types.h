/*
 * Triton 5.0 machine-dependent header: types.h
 * ConsciousNode SoftWorks — MIT License
 */
#ifndef _TRITON5_TYPES_H_
#define _TRITON5_TYPES_H_

#include <sys/cdefs.h>
#include <sys/featuretest.h>
#include <triton5/int_types.h>

#if defined(_KERNEL) || defined(_KMEMUSER) || defined(_KERNTYPES) || defined(_STANDALONE)
typedef __uint32_t paddr_t;
typedef __uint32_t psize_t;
typedef __uint32_t vaddr_t;
typedef __uint32_t vsize_t;
typedef __int32_t  register_t;
typedef __uint32_t uregister_t;
typedef __int32_t  register32_t;
typedef __uint32_t uregister32_t;
#endif

typedef unsigned int __cpu_simple_lock_nv_t;
typedef __int32_t    __register_t;

#define __SIMPLELOCK_LOCKED   1
#define __SIMPLELOCK_UNLOCKED 0

#define __HAVE_TLS_VARIANT_I
#define __HAVE___LWP_GETPRIVATE_FAST
#define __HAVE___LWP_GETTCB_FAST
#define __HAVE_SYSCALL_INTERN

#endif /* _TRITON5_TYPES_H_ */
