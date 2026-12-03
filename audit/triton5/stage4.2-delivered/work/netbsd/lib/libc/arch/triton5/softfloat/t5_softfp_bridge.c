/*
 * Triton 5.0 Soft-Float Unification Bridge (MIT)
 * ConsciousNode SoftWorks
 *
 * Bridges tcc5's __t5_* soft-float ABI calls directly to NetBSD's own
 * lib/libc/softfloat (bits64/softfloat.c), ensuring a single IEEE 754
 * implementation shared by compiled code and NetBSD libc (printf/strtod/fenv).
 */
#include <stdint.h>
#include "softfloat-for-gcc.h"
#include "milieu.h"
#include "softfloat.h"
extern float32 uint32_to_float32(uint32_t);
extern float64 uint32_to_float64(uint32_t);

/* 64-bit integer <-> IEEE 754 conversions built on NetBSD softfloat primitives */
static float64 t5_u64_to_f64(uint64_t a) {
  uint32_t hi = (uint32_t)(a >> 32);
  uint32_t lo = (uint32_t)a;
  if (hi == 0) return uint32_to_float64(lo);
  /* hi * 2^32 + lo in exact IEEE 754 binary64 */
  float64 fhi = uint32_to_float64(hi);
  /* multiply fhi by 2^32 (add 32 to exponent) */
  fhi += ((uint64_t)32 << 52);
  if (lo == 0) return fhi;
  return float64_add(fhi, uint32_to_float64(lo));
}

float64 __floatdidf(int64_t a) {
  if (a < 0) return t5_u64_to_f64((uint64_t)(-a)) | 0x8000000000000000ULL;
  return t5_u64_to_f64((uint64_t)a);
}

float32 __floatdisf(int64_t a) {
  if (a == 0) return 0;
  uint32_t sign = 0;
  uint64_t mag = (uint64_t)a;
  if (a < 0) { sign = 0x80000000U; mag = (uint64_t)(-a); }
  /* Round exact 64-bit magnitude to 24-bit mantissa (ties-to-even) via float64 with sticky bit */
  if (mag <= 0x001FFFFFFFFFFFFFULL) {
    /* Exact in float64 -> single rounding to float32 */
    return float64_to_float32(t5_u64_to_f64(mag) | ((uint64_t)sign << 32));
  }
  /* Preserve sticky bit in LSB of upper 53 bits to prevent double rounding */
  int lz = __builtin_clzll(mag);
  int shift = 11 - lz;
  uint64_t truncated = (mag >> shift) | ((mag & ((1ULL << shift) - 1)) != 0 ? 1ULL : 0ULL);
  float64 f = t5_u64_to_f64(truncated);
  f += ((uint64_t)shift << 52);
  return float64_to_float32(f | ((uint64_t)sign << 32));
}

int64_t __fixdfdi(float64 a) {
  uint32_t sign = (uint32_t)(a >> 63);
  int32_t exp = (int32_t)((a >> 52) & 0x7FF) - 1023;
  if (exp < 0) return 0;
  if (exp >= 63) return sign ? (-9223372036854775807LL - 1LL) : 9223372036854775807LL;
  uint64_t sig = (a & 0x000FFFFFFFFFFFFFULL) | 0x0010000000000000ULL;
  uint64_t mag = (exp >= 52) ? (sig << (exp - 52)) : (sig >> (52 - exp));
  return sign ? -(int64_t)mag : (int64_t)mag;
}

int64_t __fixsfdi(float32 a) {
  return __fixdfdi(float32_to_float64(a));
}

/* Single-precision (float32 = uint32_t) */
uint32_t __t5_fadd(uint32_t a, uint32_t b) { return float32_add(a, b); }
uint32_t __t5_fsub(uint32_t a, uint32_t b) { return float32_sub(a, b); }
uint32_t __t5_fmul(uint32_t a, uint32_t b) { return float32_mul(a, b); }
uint32_t __t5_fdiv(uint32_t a, uint32_t b) { return float32_div(a, b); }

int32_t __t5_fcmp(uint32_t a, uint32_t b) {
  if (float32_eq(a, b)) return 0;
  if (float32_lt(a, b)) return -1;
  if (float32_lt(b, a)) return 1;
  return 2;
}

/* Double-precision (float64 = uint64_t) */
uint64_t __t5_dadd(uint64_t a, uint64_t b) { return float64_add(a, b); }
uint64_t __t5_dsub(uint64_t a, uint64_t b) { return float64_sub(a, b); }
uint64_t __t5_dmul(uint64_t a, uint64_t b) { return float64_mul(a, b); }
uint64_t __t5_ddiv(uint64_t a, uint64_t b) { return float64_div(a, b); }

int32_t __t5_dcmp(uint64_t a, uint64_t b) {
  if (float64_eq(a, b)) return 0;
  if (float64_lt(a, b)) return -1;
  if (float64_lt(b, a)) return 1;
  return 2;
}

/* Conversions */
uint64_t __t5_ftod(uint32_t a) { return float32_to_float64(a); }
uint32_t __t5_dtof(uint64_t a) { return float64_to_float32(a); }

uint32_t __t5_i32tof(int32_t a)  { return int32_to_float32(a); }
uint32_t __t5_u32tof(uint32_t a) { return uint32_to_float32(a); }
uint64_t __t5_i32tod(int32_t a)  { return int32_to_float64(a); }
uint64_t __t5_u32tod(uint32_t a) { return uint32_to_float64(a); }

uint32_t __t5_i64tof(int64_t a)  { return __floatdisf(a); }
uint64_t __t5_i64tod(int64_t a)  { return __floatdidf(a); }
uint32_t __t5_u64tof(uint64_t a) {
  if ((int64_t)a >= 0) return __floatdisf((int64_t)a);
  uint64_t half = (a >> 1) | (a & 1ULL);
  uint32_t r = __floatdisf((int64_t)half);
  return float32_add(r, r);
}
uint64_t __t5_u64tod(uint64_t a) { return t5_u64_to_f64(a); }

int32_t  __t5_ftoi32(uint32_t a) { return float32_to_int32_round_to_zero(a); }
uint32_t __t5_ftou32(uint32_t a) { return (uint32_t)__fixsfdi(a); }
int32_t  __t5_dtoi32(uint64_t a) { return float64_to_int32_round_to_zero(a); }
uint32_t __t5_dtou32(uint64_t a) { return (uint32_t)__fixdfdi(a); }
int64_t  __t5_ftoi64(uint32_t a) { return __fixsfdi(a); }
int64_t  __t5_dtoi64(uint64_t a) { return __fixdfdi(a); }
uint64_t __t5_ftou64(uint32_t a) {
  if (float32_lt(a, 0x5F000000U)) return (uint64_t)__fixsfdi(a);
  return ((uint64_t)__fixsfdi(float32_sub(a, 0x5F000000U))) | 0x8000000000000000ULL;
}
uint64_t __t5_dtou64(uint64_t a) {
  if (float64_lt(a, 0x43E0000000000000ULL)) return (uint64_t)__fixdfdi(a);
  return ((uint64_t)__fixdfdi(float64_sub(a, 0x43E0000000000000ULL))) | 0x8000000000000000ULL;
}
