/*
 * Triton 5.0 machine-dependent header: param.h
 * ConsciousNode SoftWorks — MIT License
 */
#ifndef _TRITON5_PARAM_H_
#define _TRITON5_PARAM_H_

#define _MACHINE      triton5
#define MACHINE       "triton5"
#define _MACHINE_ARCH triton5
#define MACHINE_ARCH  "triton5"
#define MID_MACHINE   MID_TRITON5

/* Balanced-3^7 page geometry (DECISION-PAGE-SIZE.md) */
#define NBPG          2187
#define PAGE_SIZE     2187
#define PAGE_BIAS     1093
#define PGOFSET       (NBPG - 1)

/* Exact non-power-of-two page rounding/truncation */
#define triton5_trunc_page(x) (((unsigned long)(x) / 2187UL) * 2187UL)
#define triton5_round_page(x) ((((unsigned long)(x) + 2186UL) / 2187UL) * 2187UL)

#define ALIGNBYTES    3
#define ALIGN(p)      (((unsigned long)(p) + ALIGNBYTES) & ~ALIGNBYTES)
#define STACK_ALIGNBYTES 3

#define DEV_BSHIFT    9
#define DEV_BSIZE     (1 << DEV_BSHIFT)
#define BLKDEV_IOSIZE 2048
#ifndef MAXPHYS
#define MAXPHYS       (64 * 1024)
#endif

#define COHERENCY_UNIT 32
#define CACHE_LINE_SIZE 32

#define MSGBUFSIZE    (2 * NBPG)

#endif /* _TRITON5_PARAM_H_ */
