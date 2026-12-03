/* Triton 5 __flt_rounds (MIT) */
#include <sys/cdefs.h>
#include <float.h>
#include <ieeefp.h>

extern int _softfloat_float_rounding_mode;

int
__flt_rounds(void)
{
  switch (_softfloat_float_rounding_mode) {
  case 0: return 1; /* FE_TONEAREST -> 1 */
  case 1: return 0; /* FE_TOWARDZERO -> 0 */
  case 2: return 3; /* FE_DOWNWARD -> 3 */
  case 3: return 2; /* FE_UPWARD -> 2 */
  default: return 1;
  }
}

int fegetround(void) { return _softfloat_float_rounding_mode; }
int fesetround(int r) { _softfloat_float_rounding_mode = r; return 0; }
