/*
 * Triton 5.0 SoftFloat milieu.h (MIT)
 * ConsciousNode SoftWorks
 */
#ifndef _TRITON5_SOFTFLOAT_MILIEU_H_
#define _TRITON5_SOFTFLOAT_MILIEU_H_

#define LITTLEENDIAN
#include <ieeefp.h>

typedef char flag;
typedef unsigned char uint8;
typedef signed char int8;
typedef int uint16;
typedef int int16;
typedef unsigned int uint32;
typedef signed int int32;
typedef unsigned long long uint64;
typedef signed long long int64;

typedef unsigned char bits8;
typedef signed char sbits8;
typedef unsigned short bits16;
typedef signed short sbits16;
typedef unsigned int bits32;
typedef signed int sbits32;
typedef unsigned long long bits64;
typedef signed long long sbits64;

#define LIT64(a) a##ULL
#define INLINE static __inline

#endif
