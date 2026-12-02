/*
 * Triton 5.0 machine-dependent header: setjmp.h
 * ConsciousNode SoftWorks — MIT License
 */
#ifndef _TRITON5_SETJMP_H_
#define _TRITON5_SETJMP_H_
/*
 * Triton 5 jmp_buf layout (32-bit slots):
 *   [0] magic (0x54354A42 = 'T5JB')
 *   [1] R4 (s0)
 *   [2] R5 (s1)
 *   [3] R6 (s2)
 *   [4] R7 (fp)
 *   [5] R8 (csp)
 *   [6] hw SP (saved shadow stack depth/pointer)
 *   [7] return PC (machine address)
 *   [8] save_mask flag (1 for sigsetjmp with savemask)
 *   [9..12] sigset_t (4 x uint32_t)
 */
#define _JB_MAGIC    0
#define _JB_R4       1
#define _JB_R5       2
#define _JB_R6       3
#define _JB_R7       4
#define _JB_R8       5
#define _JB_HWSP     6
#define _JB_PC       7
#define _JB_SAVEMASK 8
#define _JB_SIGMASK  9
#define _JBLEN       16
#ifndef _BSD_JBSLOT_T_
#define _BSD_JBSLOT_T_ long
#endif
#endif /* _TRITON5_SETJMP_H_ */
