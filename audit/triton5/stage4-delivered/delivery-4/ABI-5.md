# Triton 5.0 C ABI, ELF32 & TLS Specification (`ABI-5.md`)

**ConsciousNode SoftWorks · Normative ABI Specification (Triton 5 Stage 4)**
**License:** MIT · **Target Architecture:** Triton 5.0 (`ISA-5.md`, balanced-3⁷ 2,187-tryte pages)

## 1. Compiler & Toolchain Name
- **Compiler:** `tcc5` (*Triton C Compiler for Architecture 5*).
- **NetBSD Cross-Toolchain Target:** `triton5--netbsd` (`triton5--netbsd-gcc`, `-cpp`, `-as`, `-ld`, `-ar`, `-ranlib`, `-nm`, `-objcopy`, `-strip`, `-size`, `-objdump`).

## 2. C Data Model (ILP32, Little-Endian Byte-Per-Tryte)
Triton 5's smallest addressable memory unit is **1 tryte** (9 balanced trits, range `[-9841, +9841]`, 19,683 states). General-purpose registers (`R0..R8`) hold **1 Triton word** = **27 balanced trits** (`[-3,812,798,742,493, +3,812,798,742,493]`).

| C Type | `sizeof` (trytes) | Align (trytes) | Width (bits) | Register Representation | Memory Representation |
| :--- | ---: | ---: | ---: | :--- | :--- |
| `_Bool` | 1 | 1 | 1 (stored in 8) | `0` or `1` in 1 GPR | 1 tryte (`0` or `1`) |
| `char` / `signed char` | 1 | 1 | 8 | Canonical `[-128, 127]` in 1 GPR | 1 tryte (`[0, 255]` unsigned byte) |
| `unsigned char` | 1 | 1 | 8 | Canonical `[0, 255]` in 1 GPR | 1 tryte (`[0, 255]` unsigned byte) |
| `short` | 2 | 2 | 16 | Canonical `[-32768, 32767]` in 1 GPR | 2 trytes, little-endian bytes `b0, b1` |
| `unsigned short` | 2 | 2 | 16 | Canonical `[0, 65535]` in 1 GPR | 2 trytes, little-endian bytes `b0, b1` |
| `int` / `long` | 4 | 4 | 32 | Canonical `[-2^31, 2^31-1]` in 1 GPR | 4 trytes, little-endian bytes `b0..b3` |
| `unsigned int` / `unsigned long` | 4 | 4 | 32 | Canonical `[0, 2^32-1]` in 1 GPR | 4 trytes, little-endian bytes `b0..b3` |
| `long long` | 8 | 4 | 64 | Pair `(lo, hi)`: `lo ∈ [0, 2^32)`, `hi ∈ [0, 2^32)` | 8 trytes, little-endian bytes `b0..b7` |
| `unsigned long long` | 8 | 4 | 64 | Pair `(lo, hi)`: `lo ∈ [0, 2^32)`, `hi ∈ [0, 2^32)` | 8 trytes, little-endian bytes `b0..b7` |
| `void *` / `T *` / fn ptr | 4 | 4 | 32 | C-space signed `P ∈ [-2^31, 2^31-1]` in 1 GPR | 4 trytes, little-endian 2's-complement of `P` |
| `float` | 4 | 4 | 32 | IEEE 754 binary32 raw bits `[0, 2^32)` in 1 GPR | 4 trytes, little-endian IEEE 754 binary32 |
| `double` / `long double` | 8 | 4 | 64 | Pair `(lo, hi)` IEEE 754 binary64 raw bits | 8 trytes, little-endian IEEE 754 binary64 |

- **Standard typedefs:** `size_t = unsigned long`, `ptrdiff_t = long`, `intptr_t = long`, `uintptr_t = unsigned long`, `wchar_t = int`, `intmax_t = long long`, `uintmax_t = unsigned long long`.

## 3. Exact Binary Arithmetic & Unified Soft-Float
- 27 balanced trits hold every 32-bit signed and unsigned integer exactly without ternary overflow.
- **Unified Software Floating Point (Stage 4):** NetBSD's `lib/libc/softfloat/bits64/softfloat.c` is the **single authoritative IEEE 754 binary32/binary64 implementation** for NetBSD userland. `lib/libc/arch/triton5/softfloat/t5_softfp_bridge.c` forwards every `tcc5` `__t5_*` floating-point ABI call (`__t5_fadd`..`__t5_dtou64`) and `__floatdisf`/`__floatdidf`/`__fixsfdi`/`__fixdfdi` directly to NetBSD's `softfloat` primitives so compiled code, `printf`, `strtod`, and `fpgetround`/`fpsetround` share one implementation and never disagree. Canonical quiet NaN is `0x7FC00000U` (`float`) and `0x7FF8000000000000ULL` (`double`).

## 4. Register Usage, Calling Convention & System Call ABI
| Register | ABI Name | Role | Preservation |
| :--- | :--- | :--- | :--- |
| `R0` | `a0` / `v0` | Arg 0 / 32-bit return / 64-bit return `lo` / hidden `sret` ptr | Caller-saved |
| `R1` | `a1` / `v1` | Arg 1 / 64-bit return `hi` / scratch | Caller-saved |
| `R2` | `a2` | Arg 2 / scratch | Caller-saved |
| `R3` | `t0` | Scratch / indirect & far-call target / syscall error flag | Caller-saved |
| `R4..R6` | `s0..s2` | General callee-saved registers | Callee-saved |
| `R7` | `fp` | Frame pointer (C address space) | Callee-saved |
| `R8` | `csp` | C data stack pointer (C address space, grows downward) | Callee-saved |
| `SP` (hw) | `rsp` | Hardware return-address shadow stack (machine space) | Balanced per call |
| `SPR_TLS` | `tp` | Thread-Local Storage base pointer (C address space, read via `RDTLS`) | Per-LWP |

- **NetBSD Syscall ABI (`lib/libc/arch/triton5/SYS.h`):**
  - Invoked via `SYSCALL SYS_<name>` (traps to Vector 6 with `SPR_ECAUSE = SYS_<name>`).
  - Arguments 0..2 are in `R0..R2`; arguments 3+ remain on the C stack at `[R8 + 0], [R8 + 4], ...`.
  - Return: `R3 == 0` indicates success (return value in `R0`, or `(R0, R1)` for 64-bit `off_t`); `R3 != 0` indicates error (`R0 = positive errno`), and the stub jumps to `__cerror`, which stores `errno` and returns `-1`.

## 5. C Pointers on a Balanced-Ternary Machine
- **Biased C Address Space:** `P = A + 1093` (`B = (2187 - 1) / 2`). `NULL` (`P = 0`) maps to machine `A = -1093` (unmapped hardware virtual page 0).
- Every `st_value`, `sh_addr`, `p_vaddr`, and `e_entry` in Triton 5 ELF32 is in **C address space (`P`)** so `AT_ENTRY`, `AT_PHDR`, `nm`, `objdump`, and C function-pointer comparisons agree verbatim. `p_paddr` records the corresponding **machine address (`A = P - 1093`)**.

## 6. ELF32 for Triton 5 (`ET_REL`, `ET_EXEC`)

### 6.1 Header & Machine Identification
- **Class / Data / Version:** `ELFCLASS32` (`1`), `ELFDATA2LSB` (`1`, little-endian), `EV_CURRENT` (`1`), `ELFOSABI_NONE` (`0`).
- **`e_machine`:** **`EM_TRITON5 = 0x5435`** (`21557`, ASCII `'T5'`). **Unregistered** in the ELF gABI registry; defined in one header (`sys/arch/triton5/include/elf_machdep.h`) so it can be updated in a single place if assigned an official value later.

### 6.2 Section Payload Encoding: 8-Bit Data Trytes vs. 16-Bit Code Trytes
Triton 5 memory stores **9-trit signed trytes** (`[-9841, +9841]`, 19,683 states).
- **Data sections (`!(sh_flags & SHF_EXECINSTR)` / `!(p_flags & PF_X)`):** C bytes occupy `[0, 255]`, so **1 ELF file byte = 1 tryte** (`sh_size = tryte_count`, `p_filesz = tryte_count` for initialized data).
- **Executable code sections (`sh_flags & SHF_EXECINSTR` / `p_flags & PF_X`):** Instruction trytes span the full signed 9-trit range `[-9841, +9841]` (requiring 15 bits) and cannot fit in an 8-bit byte. Therefore, every executable section stores **2 file bytes per tryte as a signed little-endian `int16_t`**.
  - `sh_size = 2 * tryte_count`, `sh_entsize = 2`.
  - `p_filesz = 2 * tryte_count` (exact byte length in the ELF file), while `p_memsz = tryte_count` (exact tryte length in virtual memory). Note: this deliberately relaxes the traditional binary-ELF invariant `p_filesz <= p_memsz` for `PF_X` segments because each memory tryte unpacks from 2 file bytes.
  - Symbol `st_value`, `st_size`, and relocation `r_offset` are always in **trytes** (so `P = sh_addr + r_offset` is the exact C address of the instruction; file byte offset = `sh_offset + 2 * r_offset`).

### 6.3 Segment Alignment (`p_align = 2187` vs. ELF Power-of-Two Rule)
- **The conflict:** The ELF gABI specifies that `p_align` for `PT_LOAD` segments must be 0, 1, or a positive **power of two**, with `p_vaddr ≡ p_offset (mod p_align)`. Triton 5 hardware pages are **balanced-3⁷ = 2,187 trytes** (`DECISION-PAGE-SIZE.md`), which is a power of three, not two.
- **Decision:** Triton 5 `PT_LOAD` segments set **`p_align = 2187`**, align `p_vaddr` to a multiple of `2187` (`p_vaddr % 2187 == 0`), align `p_offset` to a multiple of `2187` (`p_offset % 2187 == 0`, preserving congruence `p_vaddr % 2187 == p_offset % 2187 == 0`), and set **`p_paddr = p_vaddr - 1093`** (the exact balanced-3⁷ machine page start `n * 2187 - 1093`).
- **Why:** Setting `p_align = 4096` would lie about hardware page boundaries (causing `W^X` segments to share a 2,187-tryte page or wasting extra padding), while setting `p_align = 1` would hide page alignment from the loader. Recording `p_align = 2187` makes the linker, independent ELF reader, and stand-in kernel agree explicitly on the true hardware page size.

### 6.4 Relocations (`SHT_RELA`, `R_TRITON5_*`)
Let `S = sym.st_value` (C space), `M = S - 1093` (machine space), `A = r_addend`, `P_mach = (sh_addr - 1093) + r_offset`, and `T = sym.st_value + A` (TLS byte/tryte offset from `SPR_TLS`). `numberToWord(x) = [w0, w1, w2]` is the 3-tryte balanced-ternary decomposition of 27-trit integer `x`.

| ID | Name | Target Field | Calculation |
| ---: | :--- | :--- | :--- |
| `0` | `R_TRITON5_NONE` | none | no-op |
| `1` | `R_TRITON5_REL9` | `instr.tryte1` (`off+1`) | `balRem((M + A) - (P_mach + 2), 19683, 9841)` (range `[-9841, +9841]`) |
| `2` | `R_TRITON5_ABS27_LO` | `instr.tryte1` (`off+1`) | `numberToWord(M + A)[0]` |
| `3` | `R_TRITON5_ABS27_MID` | `instr.tryte1` (`off+1`) | `numberToWord(M + A)[1]` |
| `4` | `R_TRITON5_ABS27_HI` | `instr.tryte1` (`off+1`) | `numberToWord(M + A)[2]` |
| `5` | `R_TRITON5_CADDR27_LO` | `instr.tryte1` (`off+1`) | `numberToWord(S + A)[0]` |
| `6` | `R_TRITON5_CADDR27_MID` | `instr.tryte1` (`off+1`) | `numberToWord(S + A)[1]` |
| `7` | `R_TRITON5_CADDR27_HI` | `instr.tryte1` (`off+1`) | `numberToWord(S + A)[2]` |
| `8` | `R_TRITON5_CADDR32` | 4 data trytes (`off..off+3`) | `(S + A) >>> 0` (little-endian 32-bit bytes) |
| `9` | `R_TRITON5_ABS32` | 4 data trytes (`off..off+3`) | `(M + A) >>> 0` (little-endian 32-bit bytes) |
| `10` | `R_TRITON5_TLS_LE_LO` | `instr.tryte1` (`off+1`) | `numberToWord(T)[0]` (Local-Exec offset from `SPR_TLS`) |
| `11` | `R_TRITON5_TLS_LE_MID` | `instr.tryte1` (`off+1`) | `numberToWord(T)[1]` |
| `12` | `R_TRITON5_TLS_LE_HI` | `instr.tryte1` (`off+1`) | `numberToWord(T)[2]` |
| `13` | `R_TRITON5_TLS_LE32` | 4 data trytes (`off..off+3`) | `T >>> 0` (little-endian 32-bit bytes) |
| `14` | `R_TRITON5_TLS_IE_LO` | `instr.tryte1` (`off+1`) | `numberToWord(T)[0]` (Initial-Exec; relaxed to LE in static link) |
| `15` | `R_TRITON5_TLS_IE_MID` | `instr.tryte1` (`off+1`) | `numberToWord(T)[1]` |
| `16` | `R_TRITON5_TLS_IE_HI` | `instr.tryte1` (`off+1`) | `numberToWord(T)[2]` |

### 6.5 Thread-Local Storage (TLS Variant I on `SPR_TLS` / `RDTLS`)
- **Model:** ELF TLS **Variant I** (`__HAVE_TLS_VARIANT_I`), supporting **Local-Exec (LE)** and **Initial-Exec (IE)** (relaxed to LE in static executables).
- **Pointer register:** `SPR_TLS` (`SPR 23`, read in user mode via `RDTLS rd`) holds the **C-space address** of the thread's `struct tls_tcb` (8 trytes: two 32-bit pointers, `tcb_dtv` and `tcb_pthread`). Thus `_lwp_getprivate()` is a single `RDTLS R0; RET`.
- **Layout:** Static TLS data (`.tdata` followed by `.tbss`) starts immediately after `struct tls_tcb` at positive offset `+8` (`TLS_TCB_SIZE = 8`, aligned to `p_align >= 4`).
- **Code sequence (`__thread` / `_Thread_local`):**
  ```asm
  RDTLS R0
  LA_TLS R3, sym      ; emits LI/LMI/LHI with R_TRITON5_TLS_LE_{LO,MID,HI}
  ADD R0, R0, R3      ; C-space address of thread-local variable
  ```
- **`PT_TLS` Program Header:** Emitted whenever `.tdata` + `.tbss` is non-empty (`p_offset` = file offset of `.tdata`, `p_vaddr` = C-space template address, `p_filesz` = `.tdata` size, `p_memsz` = `.tdata` + `.tbss` size, `p_align` = TLS alignment, `p_flags = PF_R`).
- **Legacy `.t5o`/`.t5x`:** Replaced by ELF32 (`ET_REL`/`ET_EXEC`). `linker.js` retains `linkT5X()` as a thin compatibility wrapper around `linkELF()` + `elfToFlatImage()` so Stage 3 test suites execute on ELF32 directly.
