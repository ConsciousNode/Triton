/*
 * Triton 5.0 machine-dependent header: lock.h
 * ConsciousNode SoftWorks — MIT License
 */
#ifndef _TRITON5_LOCK_H_
#define _TRITON5_LOCK_H_
#include <machine/types.h>
static __inline int
__SIMPLELOCK_LOCKED_P(const __cpu_simple_lock_nv_t *__ptr)
{ return *__ptr != __SIMPLELOCK_UNLOCKED; }
static __inline int
__SIMPLELOCK_UNLOCKED_P(const __cpu_simple_lock_nv_t *__ptr)
{ return *__ptr == __SIMPLELOCK_UNLOCKED; }
static __inline void
__cpu_simple_lock_clear(__cpu_simple_lock_nv_t *__ptr)
{ *__ptr = __SIMPLELOCK_UNLOCKED; }
static __inline void
__cpu_simple_lock_set(__cpu_simple_lock_nv_t *__ptr)
{ *__ptr = __SIMPLELOCK_LOCKED; }
static __inline void
__cpu_simple_lock_init(__cpu_simple_lock_nv_t *__ptr)
{ *__ptr = __SIMPLELOCK_UNLOCKED; }
static __inline int
__cpu_simple_lock_try(__cpu_simple_lock_nv_t *__ptr)
{ return __sync_bool_compare_and_swap(__ptr, __SIMPLELOCK_UNLOCKED, __SIMPLELOCK_LOCKED); }
static __inline void
__cpu_simple_lock(__cpu_simple_lock_nv_t *__ptr)
{ while (!__cpu_simple_lock_try(__ptr)) {} }
static __inline void
__cpu_simple_unlock(__cpu_simple_lock_nv_t *__ptr)
{ __sync_synchronize(); *__ptr = __SIMPLELOCK_UNLOCKED; }
#endif
