/*
 * Triton 5.0 machine-dependent header: vmparam.h
 * ConsciousNode SoftWorks — MIT License
 */
#ifndef _TRITON5_VMPARAM_H_
#define _TRITON5_VMPARAM_H_
#include <machine/param.h>
#define USRSTACK          (2187 * 2000)
#define VM_MIN_ADDRESS    ((vaddr_t)2187)
#define VM_MAXUSER_ADDRESS ((vaddr_t)USRSTACK)
#define VM_MAX_ADDRESS    VM_MAXUSER_ADDRESS
#define MAXTSIZ           (16 * 1024 * 1024)
#define MAXDSIZ           (64 * 1024 * 1024)
#define MAXSSIZ           (4 * 1024 * 1024)
#define DFLDSIZ           (16 * 1024 * 1024)
#define DFLSSIZ           (1 * 1024 * 1024)
#endif
