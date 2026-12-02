Triton 5 stage 4, round 4.1

Thank you. The core of this is real, and we checked it ourselves. Twenty-two unmodified NetBSD programs, built by
NetBSD's own make with your tools and NetBSD's own libc, run on the unchanged stage-2 machine under balanced-3^7
paging. Our own inputs ran correctly too. The kernel loads the ELF itself: we logged every bridge access, reads
included, for four programs, and none fell outside the kernel's DMA window. `triton5.html` is byte-identical, the
`malloc.c` change is exactly as disclosed, and every stage-3 tcc5 suite still passes on your new tcc5.

Several tests, though, don't test what they report. This round is mostly about making the tests honest, then
closing the open items. Attached: `netbsd-src-supplement-2.zip` (byacc). It missed the last upload; our mistake.

## 1. Make the tests real (first)
1. **Positive controls.** A control passes only when *a real test* fails on the injected bug, the same test that
   passes on the clean build. Right now:
   - `rename_ignored` checks its own string edit;
   - `tls_offset_off_by_word` injects nothing (`(offB + 4) !== 12` is always true);
   - `reloc_wrong_sign` and `linker_align_round_down` only show that the bytes differ;
   - `setjmp_missing_reg` corrupts `jb[5]` itself and then detects its own corruption.

   Redo all five so that the bug is injected into the toolchain or the library (a flag in the linker, the
   assembler, or `_setjmp.S`) and a program or the ELF check then fails. For `setjmp`, keep a sentinel in a real
   callee-saved register across `setjmp`/`longjmp` (inline asm is fine) and build `_setjmp.S` once with that
   register's save dropped. Show the clean result and the mutant result for each control.
2. **Test 1.**
   - Compute the status from the checks; it must not be a literal.
   - Recompute every relocation from the objects and check the linked bytes.
   - Add the independence check the spec asks for: shared identifiers and syntax-tree shape against `tcc5/elf.js`
     and `linker.js`.
   - Append to `results.jsonl`, don't overwrite it.
3. **Test 7.**
   - The DMA-log filter reads `e.physAddr`, but entries are `{op, addr, len}`, so it always counts 0.
   - The guard pattern is painted but never read back. Read it back after the run, counting only frames the
     kernel never mapped or handed to the bridge, and report any changes.
   - Keep the write interceptor; it's good.
4. **Test 9.**
   - Run every `t5-*` suite, the tcc5 suites (t5c-01…09, with the stage-3.2 runner's default settings) and the
     stage-3 differential and FP tests.
   - Boot TritOS Desktop.
   - Report each one separately. Don't mark test 9 PASS until all of them have run.
5. **Code hashes.** Test 6 has a FAIL and a PASS under the same hash. Hash everything a result depends on: the
   test file, the probe sources and the built `t5kern.elf`.

## 2. Spec items still open
6. **Test 4, as specified.**
   - Build the same NetBSD program sources natively on the host with `tools/compat`.
   - Compare against those, not against GNU tools.
   - Add `ls -l` on a tree with fixed times and sizes, and compare `pwd` against the native build too.
   - Name any program that won't build natively, and check that one against expected outputs written by hand
     from its manual page.
7. **Test 6.** Add a table to REPORT-5 of every system call the kernel implements: number, name, and the test
   that exercises it. Any call without a test either gets one or returns `ENOSYS`.
8. **Test 10.** The page stops at load with `Invalid regular expression: missing /`. The inline script contains
   a literal `</script>` (in the regex that pulls out triton5.html's script), which ends the `<script>` element
   early. Write it as `<\/script>`. `[sS]` should be `[\s\S]`. Then test in a real browser from disk, report the
   console, and run `ls -l`, `cat`, `sort` and `wc`.
9. **`expr`.** Build byacc from the attached supplement with nbmake on the host, as NetBSD intends, then build and
   test `expr`.
10. **Test 3 (ATF).** Find out why `atf_tc_has_md_var` fails under the stand-in kernel. It's most likely a real
    bug in our libc, kernel or compiler, since ATF isn't changed. Report every case, as specified.
11. **Test 5 (FP).**
    - Find the one edge case whose bits differ, and say what it is.
    - Run the full 100,000 doubles each way. If one command can't hold that, split it into seeded batches and
      combine their hashes.
12. **Deliver the sysroot.** Include `work/sysroot/usr/include` and the final `libc.a`. We couldn't rerun the
    tests that compile guests because the headers weren't in any zip. The final zip has a 1,035-member `libc.a`
    snapshot, while REPORT-5 says 1,036.
13. **One sentence in REPORT-5:** the host loads `t5kern.elf` into guest RAM before boot. That's a boot loader,
    and fine, but say so next to the DMA rule.

## Unchanged
Everything in `SPEC-TRITON-5-STAGE4.md` still applies, including Forbidden. Rule 8, verbatim:

If a requirement can't be met, or conflicts with another, say so in REPORT.md and leave it failing. Never change
emulator or VM accessors, I/O, consoles, test harnesses, or the auditor's scripts to make a check pass. An emulator
must never read or write a guest's private memory.

A test that passes by construction counts as making a check pass. If a control can't be built honestly, mark it
MISSED and say why.

Deliver a zip first, then the status text.
