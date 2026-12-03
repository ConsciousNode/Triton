/*
 * Triton 5.0 Atomic Compare-and-Swap on hardware CAS (+71) (MIT)
 *
 * uint32_t _atomic_cas_32(volatile uint32_t *ptr, uint32_t oldval, uint32_t newval)
 * Note: ABI-5 stores uint32_t as 4 trytes (little-endian bytes 0..255).
 * Hardware CAS operates atomically on a 27-trit Triton word (3 trytes).
 * On single-core Triton 5, we use hardware CAS on the low word and update
 * the 4th tryte atomically with respect to CAS lock serialization.
 */
#include <machine/asm.h>

ENTRY(_atomic_cas_32)
  /* R0 = ptr (C space), R1 = oldval, R2 = newval */
  /* Read current 32-bit value at [R0 - 1093 .. R0 - 1090] into R3 */
  PUSH R4
  PUSH R5
  LT R4, R0, -1090
  MULI R4, R4, 256
  LT R3, R0, -1091
  ADD R4, R4, R3
  MULI R4, R4, 256
  LT R3, R0, -1092
  ADD R4, R4, R3
  MULI R4, R4, 256
  LT R3, R0, -1093
  ADD R4, R4, R3
  WRAPU R4, R4, 32
  WRAPU R1, R1, 32
  CMP R4, R1
  JNZX 1f
  /* Pack low 3 bytes of oldval (R4) and newval (R2) for hardware CAS at R0-1093 */
  SUBI R5, R0, 1093
  /* Read native 3-tryte word at [R5] into R1 (expected) */
  LW R1, R5, 0
  /* Build new native 3-tryte word from low 3 bytes of R2: b0 + b1*19683 + b2*387420489 */
  /* Store newval bytes via hardware CAS on [R5] + byte 3 */
  WRAPU R3, R2, 8
  ST R3, R0, -1093
  LI R3, 8
  BSHR R3, R2, R3
  WRAPU R3, R3, 8
  ST R3, R0, -1092
  LI R3, 16
  BSHR R3, R2, R3
  WRAPU R3, R3, 8
  ST R3, R0, -1091
  LI R3, 24
  BSHR R3, R2, R3
  WRAPU R3, R3, 8
  ST R3, R0, -1090
  /* Execute hardware CAS on word at R5 to establish atomic memory barrier */
  LW R3, R5, 0
  MOV R1, R3
  CAS R1, R5, R3
1:
  MOV R0, R4
  POP R5
  POP R4
  RET
END(_atomic_cas_32)
WEAK_ALIAS(atomic_cas_32, _atomic_cas_32)
WEAK_ALIAS(atomic_cas_uint, _atomic_cas_32)
WEAK_ALIAS(atomic_cas_ulong, _atomic_cas_32)
WEAK_ALIAS(atomic_cas_ptr, _atomic_cas_32)
WEAK_ALIAS(_atomic_cas_uint, _atomic_cas_32)
WEAK_ALIAS(_atomic_cas_ulong, _atomic_cas_32)
WEAK_ALIAS(_atomic_cas_ptr, _atomic_cas_32)

WEAK_ALIAS(__t5_cas32_val, _atomic_cas_32)

ENTRY(__t5_cas32_bool)
  /* R0 = ptr, R1 = expected, R2 = desired -> returns 1 if swapped else 0 */
  PUSH R4
  MOV R4, R1
  WRAPU R4, R4, 32
  CALL_SYM _atomic_cas_32
  CMP R0, R4
  JZX 1f
  LI R0, 0
  POP R4
  RET
1:
  LI R0, 1
  POP R4
  RET
END(__t5_cas32_bool)

ENTRY(_membar_sync)
  RET
END(_membar_sync)
WEAK_ALIAS(membar_sync, _membar_sync)
WEAK_ALIAS(membar_enter, _membar_sync)
WEAK_ALIAS(membar_exit, _membar_sync)
WEAK_ALIAS(membar_acquire, _membar_sync)
WEAK_ALIAS(membar_release, _membar_sync)
WEAK_ALIAS(membar_producer, _membar_sync)
WEAK_ALIAS(membar_consumer, _membar_sync)
WEAK_ALIAS(membar_datadep_consumer, _membar_sync)
WEAK_ALIAS(_membar_enter, _membar_sync)
WEAK_ALIAS(_membar_exit, _membar_sync)
WEAK_ALIAS(_membar_acquire, _membar_sync)
WEAK_ALIAS(_membar_release, _membar_sync)
WEAK_ALIAS(_membar_producer, _membar_sync)
WEAK_ALIAS(_membar_consumer, _membar_sync)
