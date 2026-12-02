/*
 * Triton 5.0 machine-dependent header: elf_machdep.h
 * ConsciousNode SoftWorks — MIT License
 */
#ifndef _TRITON5_ELF_MACHDEP_H_
#define _TRITON5_ELF_MACHDEP_H_

#define ELF32_MACHDEP_ENDIANNESS ELFDATA2LSB
#define ELF32_MACHDEP_ID_CASES case EM_TRITON5:
#define ELF32_MACHDEP_ID EM_TRITON5
#define ELF64_MACHDEP_ENDIANNESS XXX
#define ELF64_MACHDEP_ID_CASES
#define ELF64_MACHDEP_ID 0

#define KERN_ELFSIZE 32
#define ARCH_ELFSIZE 32

/* Unregistered e_machine value for Triton 5 (see ABI-5.md) */
#ifndef EM_TRITON5
#define EM_TRITON5 0x5435
#endif

/* Triton 5 RELA relocation types (see ABI-5.md) */
#define R_TRITON5_NONE        0
#define R_TRITON5_REL9        1
#define R_TRITON5_ABS27_LO    2
#define R_TRITON5_ABS27_MID   3
#define R_TRITON5_ABS27_HI    4
#define R_TRITON5_CADDR27_LO  5
#define R_TRITON5_CADDR27_MID 6
#define R_TRITON5_CADDR27_HI  7
#define R_TRITON5_CADDR32     8
#define R_TRITON5_ABS32       9
#define R_TRITON5_TLS_LE_LO   10
#define R_TRITON5_TLS_LE_MID  11
#define R_TRITON5_TLS_LE_HI   12
#define R_TRITON5_TLS_LE32    13
#define R_TRITON5_TLS_IE_LO   14
#define R_TRITON5_TLS_IE_MID  15
#define R_TRITON5_TLS_IE_HI   16

#define R_TYPE(name) R_TRITON5_##name

#endif /* _TRITON5_ELF_MACHDEP_H_ */
