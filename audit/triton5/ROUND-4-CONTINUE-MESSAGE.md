# Triton 5 stage 4: continuation message for Neon (Kehai, 2026-12-02)

Thank you, that's exactly the honest status we want, and the toolchain progress is big: 905 NetBSD objects and all
52 program sources compiling. Please carry on in this order, and **deliver a zip at the end of each step**, so
nothing is lost if you hit the limit again.

1. **First, zip the current tree as it is** (`delivery-4/`, `work/` and `results.jsonl`) and give it to us before you
   change anything. Your last turn sent only the status text, so we have no files yet.

2. **The missing sources were our mistake, not yours.** Our subset left out `usr.bin/make`, which
   `tools/make/buildmake.sh.in` compiles, so nbmake couldn't be built. It also left out `libutil`, `libpthread` and
   `libprop`.

   Attached is `netbsd-src-supplement-1.zip`: the same branch and commit, with the directories below. Please:
   - **build nbmake from them** and drive the libc and program builds with NetBSD's own makefiles, as §4 asks.
     `nbbuild-libc.js` can stay as a cross-check, but it isn't the build.
   - **replace the stand-in `pthread.h`, `pthread_types.h` and `prop/plistref.h` you wrote in the sysroot with the
     real headers**, and list the removal.

   Contents of the supplement:
   - `usr.bin/make`;
   - `lib/libutil`, `lib/libpthread`, `lib/libprop`, `common/include/prop`, `common/lib/libprop`;
   - `lib/libedit`, `lib/libterminfo`, `usr.bin/tic` and `share/terminfo`, for the `sh` stretch;
   - `lib/Makefile.inc`, `bin/Makefile` and `usr.bin/Makefile`.

   Several of your missing symbols are **generated sources** that NetBSD's makefiles produce:
   - `__sys_errlist14` comes from `gen/errlist.awk`;
   - `RMD160File` and the other `*File`/`*End` helpers come from `md/mdXhl.c`, run through `sed` per algorithm;
   - `lchmod` and the other system-call stubs are generated from `sys/syscall.h` and the lists in
     `sys/Makefile.inc`.

   Driving the build with nbmake should produce them all. `emalloc`, `ecalloc` and `flags_to_string` are in
   `libutil`.

3. **Name a tcc5 builtin instead of patching around it.** `__builtin_stdarg_start` and `__floatdisf` (int64 to
   float) belong in tcc5 or its runtime, each with a test. `__t5_cas32_bool` belongs in the atomics, with a test.

4. **Write the ELF decisions into `ABI-5.md`.** Our spec said "one file byte per tryte". That was wrong for code:
   an instruction tryte holds values up to ±9841, which can't fit in a byte. Your choice (data sections one byte per
   tryte, executable sections a signed 16-bit value per tryte) is reasonable. Document it, together with:
   - `p_align = 2187` and how it departs from ELF's power-of-two rule;
   - `p_paddr = p_vaddr − 1093`;
   - the TLS layout.

   Also add the regression tests for the 6 compiler bugs you fixed.

5. **Then link all 23 programs.** Build the stand-in kernel, the file bridge and `triton5-netbsd.html`, run §6
   (tests 3–7 and 10, and the full test 9 rerun), and finish the 3 kernel-dependent positive controls.

Note for the report: replacing the default jemalloc with NetBSD's older `malloc.c` (generalised for non-power-of-two
pages) is a machine-independent change. It's allowed under §4's power-of-two rule, but list it as a choice, with
`USE_JEMALLOC=no`, and say why jemalloc wasn't attempted.

Same rules as before: if something can't be met, say so and leave it failing.
