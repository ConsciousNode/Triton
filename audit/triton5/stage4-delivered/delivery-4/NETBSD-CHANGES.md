# NetBSD Source Changes for Triton 5 (`triton5` Port)

Every change made to the NetBSD 11 (`netbsd-11`) source tree is listed below with a one-line rationale.
Zero machine-independent NetBSD files were edited to work around toolchain bugs.

## 1. New Machine-Dependent Files (`triton5` Port)
- `sys/arch/triton5/include/*.h` (35 headers, including `param.h` with `PAGE_SIZE = 2187` and `elf_machdep.h` with `EM_TRITON5 = 0x5435`): Machine-dependent headers for `triton5`.
- `lib/csu/arch/triton5/{crt0.S,crti.S,crtn.S,crtbegin.c,crtend.c,Makefile.inc}`: Program startup (`_start` -> `___start(NULL, ps_strings)`) and `.init_array`/`.fini_array` framing.
- `lib/libc/arch/triton5/SYS.h` and `sys/*.S`: System call stubs using `SYSCALL <num>` and `__cerror`.
- `lib/libc/arch/triton5/gen/*`: `setjmp`/`longjmp`, `_lwp_getprivate` via `RDTLS`, `CASW` atomics (`_atomic_cas_32`, `__t5_cas32_bool`, `membar_*`), and soft-float control stubs.
- `lib/libc/arch/triton5/softfloat/t5_softfp_bridge.c` and `gdtoa/arith.h`: Unified NetBSD `softfloat` compiler-RT bridge (`__t5_*`, `__floatdisf`, `__floatdidf`, `__fixsfdi`, `__fixdfdi`) and little-endian IEEE 754 `gdtoa` config.
- `lib/libc/compat/arch/triton5/Makefile.inc`: Compat syscall glue for `triton5`.

## 2. Build System Glue (`share/mk` & `common/lib/libutil`)
- `share/mk/bsd.endian.mk`: Added `triton5` to little-endian `TARGET_ENDIANNESS`.
- `share/mk/bsd.own.mk`: Added `triton5` (`MACHINE_ARCH=triton5`, `MKSOFTFLOAT=yes`, `MKPIC=no`, `HAVE_JEMALLOC=0`, toolchain `triton5--netbsd-*`).
- `common/lib/libutil/Makefile.inc`: Empty stub absent from `netbsd-src-supplement-1.zip` so `lib/libutil/Makefile` includes cleanly under `nbmake`.

## 3. Machine-Independent Changes (Power-of-Two Page Assumption Only)
- **Allocator choice (`HAVE_JEMALLOC=0` -> `lib/libc/stdlib/malloc.c`):** Switched from `jemalloc` (whose radix tree, slab bitmasks, and chunk headers hard-code power-of-two pages) to NetBSD's classic `lib/libc/stdlib/malloc.c`.
- `lib/libc/stdlib/malloc.c`:
  - Replaced page-rounding bitmasks (`& (malloc_pagesize - 1)`, `>> malloc_pageshift`) with integer division/modulo (`% malloc_pagesize`, `/ malloc_pagesize`) for `PAGE_SIZE = 2187`.
  - Aligned chunk bases (`bp->page`) and large page allocations (`imalloc`) up by `0..7` trytes to an 8-byte boundary within the 2,187-tryte page (snapping back to `page_base` in `free_pages`), preserving C11 `max_align_t` and NetBSD `readdir.c`'s `_DIRENT_ALIGN(dp)` (`(intptr_t)dp & 7 == 0`) on odd `2,187`-tryte pages.
