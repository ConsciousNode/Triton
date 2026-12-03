# Triton 5 libc architecture Makefile.inc (MIT)
SOFTFLOAT_BITS=64
.include "softfloat/Makefile.inc"
SRCS+= t5_softfp_bridge.c
SRCS+= _setjmp.S __setjmp14.S __sigsetjmp14.S _lwp.c flt_rounds.c nanf.c
SRCS+= atomic_cas_triton5.S
