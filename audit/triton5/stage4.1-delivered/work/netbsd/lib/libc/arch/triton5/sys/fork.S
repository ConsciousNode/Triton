/* Triton 5 fork (MIT) */
#include "SYS.h"
RSYSCALL(fork)
PSEUDO(__fork, fork)
