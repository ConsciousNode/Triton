# Triton 5 Stage 4 — Architectural Lifts & Balanced-3^7 Findings (`LIFTS.md`)

1. **ELF32 on Balanced-3^7 (`p_align = 2187`, `p_paddr = p_vaddr - 1093`, 16-bit LE code trytes):**
   - Documented in `delivery-4/ABI-5.md`. Executable segments encode signed 9-trit trytes (`[-9841..+9841]`) as 16-bit little-endian `int16_t` (`sh_entsize = 2`, `p_filesz = 2 * trytes`, `p_memsz = trytes`). Data segments store 1 byte per tryte (`0..255`).
   - `p_align = 2187` intentionally breaks ELF's power-of-two `p_align` rule so `PT_LOAD` segments align cleanly to balanced-3^7 hardware pages.
2. **Odd Page Size (`2187 = 3^7`) vs. C11 `max_align_t` & NetBSD `readdir.c`:**
   - Because `2187` is odd, odd-numbered pages (`N * 2187`) start at odd addresses. Unmodified NetBSD `lib/libc/gen/readdir.c` rejects any `dirp->dd_buf` where `(intptr_t)dp & 7 != 0` with `EIO`, which initially caused `ls` to print nothing.
   - Solved cleanly inside `lib/libc/stdlib/malloc.c` by aligning returned pointers up by `0..7` bytes within the 2,187-byte page while keeping `ptr / 2187` on the same page index.
3. **Balanced-3^7 Centered Page Table Entries (`base + idx * 3 - 1`):**
   - Hardware `translateAddrT5` reads centered 3-tryte PDEs/PTEs at `base + idx * 3 - 1`. Both `map_page` and `unmap_page` in `t5kern.c` must use `- 1`; omitting `- 1` in `unmap_page` clobbered the adjacent page's `PTE_V` bit during `sort`'s `extend_pgdir` `munmap`.
4. **ABI-5 Variadic Syscalls (`open`, `openat`, `fcntl`, `ioctl`, `syscall`, `__syscall`):**
   - Under ABI-5, `tcc5` passes all arguments to variadic C functions on the C stack (`[R8+0], [R8+4], ...`) rather than `R0..R2`. `t5kern.c` decodes those variadic syscalls from the user C stack.
5. **Compiler Bugs Exposed by Building & Running Real NetBSD 11 Code (9 Bugs Fixed in `tcc5`):**
   - Bugs #1–#7 (compile-time): multi-line macro calls, C11 `_Pragma`, adjacent strings in `__asm__`, forward-declared struct detachment, self-referential initializers, static `&arr[i]` + long-branch relaxation, multi-line `/* */` comment inside backslash-continued `#if`.
   - Bugs #8–#9 (runtime, exposed by booting unmodified NetBSD `echo` through `setlocale`): `.STR_N` string literals interleaved inside `const` globals in `.rodata` (`_C_cache`), and braced string literals `{ "C" }` initializing `char[N]` arrays in structs (`_lc_global_locale`).
