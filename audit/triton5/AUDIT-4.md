# Triton 5 stage 4 audit (Kehai, 2026-12-02)

Delivery: four zips from Neon, committed as delivered in `delivery-4-zips/` (text tree in `stage4-delivered/`).
Audited against `SPEC-TRITON-5-STAGE4.md`. My scripts and raw outputs are in `kehai-4/`.

## Verdict: not accepted yet. The core is real; several tests are hollow. Continue with round 4.1.

**The headline result is genuine.** Unmodified NetBSD 11 programs, built by NetBSD's own `nbmake` with our
`triton5--netbsd-*` tools against NetBSD's own libc, run on the stage-2 Triton 5 machine under balanced-3^7 paging,
on a stand-in kernel that loads them itself through a DMA-only file bridge. I reproduced that independently.

**But several of the delivered tests don't test what they say.** Four of the seven positive controls, and
test 1, pass by construction. Two parts of test 7 check nothing (the result still holds, by my own check). The
report marks tests 1, 8 and 9 PASS on that basis. Nothing here touches the machine, and no output is faked.
These are hollow checks, not a faked emulator, but a hollow check that reports PASS is the thing rule 8 exists
to stop.

## What I verified myself

| Check | Result |
|---|---|
| `triton5.html` byte-identical to stage 2 | **Yes**, sha256 `fc37638c…` on both. |
| Test 4: rerun of Neon's differential script | **22/22 pass**, with step counts identical to the delivered `results.jsonl` (`kehai-4/diff-progs-rerun.txt`). Deterministic. |
| My own inputs (not in Neon's test) | `echo hello trit`, `cat`, `ls`, `sort` on files I made: all correct, exit 0 (`kehai-4/dma-check-out.txt`). |
| **DMA lane, reads and writes, my own check** | For `echo`, `cat`, `ls` and `sort`: 85–162 bridge accesses each, **0 outside the kernel's DMA window**, reads included (`kehai-4/dma-check.js`). The ELF really is loaded by the kernel, not the host. |
| `file-bridge.js` accessors | It reads and writes registers through `cpu.getWordNum` / `cpu.setWordNum`, as REPORT §1 says. Port I/O is wrapped, and every other port falls through to the original handler. That's a device attach, which the spec allows. |
| NetBSD machine-independent changes | Diffed against upstream `bd09325`: `malloc.c`, `bsd.own.mk` and `bsd.endian.mk` change exactly as `NETBSD-CHANGES.md` says. They are page-size arithmetic and 8-byte alignment inside 2,187-tryte pages. Allowed by §4. |
| tcc5 changes vs stage 3 | Stage-3.2 suites run on the **delivered** tcc5: t5c-01 32/32; t5c-02 2,000/2,000 (I ran 2,000, not 10,000); t5c-03 Part A 0 fails, Part B match; t5c-04 match; t5c-05, 06 (5.5 kloc self-host, GCC === tcc5), 07 pass; t5c-08 8/8 caught. Same hashes as 3.2 where the output is the same. **No regressions.** |
| Test 10: `triton5-netbsd.html` in real Chrome (from disk) | **Doesn't start.** `pageerror: Invalid regular expression: missing /`. Cause: the inline script contains a literal `</script>` (in the regex that extracts triton5.html's script, around line 1693), which ends the `<script>` element early. That regex also says `[sS]` where it means `[\s\S]`. |

## Findings, worst first

1. **Toolchain positive controls are tautologies** (`t5s4-independent-elf-check.js`, "PC 1–4").
   - `rename_ignored` edits the assembly string itself and then checks that the edit happened.
   - `tls_offset_off_by_word` injects nothing. It checks `(offB + 4) !== 12` with `offB = 12`, which is always
     true.
   - `reloc_wrong_sign` and `linker_align_round_down` only show that a mutant build gives different bytes or
     addresses. No test is shown failing on them.
   - A control has to show that **a real test** catches the bug: for example, a program that returns the wrong
     value, or the independent ELF check rejecting the link.
2. **`setjmp_missing_reg` is a tautology too** (`t5s4-kernel-and-bridge.js`). With the bug flag on, the program
   corrupts `jb[5]` itself and then returns 1 because it sees its own corruption. `setjmp` is never tested. Only
   `kernel_read_off_by_one` and `auxv_pagesz_4096` are real controls: a probe detects each one. That makes it
   **2 of 7, not 7 of 7.**
3. **Test 1 isn't the test the spec asks for.**
   - Its status is the literal `'PASS'`.
   - It checks headers and bounds, and only *counts* relocations. It never recomputes them or checks the linked
     result.
   - There is no mechanical independence check (shared identifiers, syntax-tree shape).
   - It also overwrites `results.jsonl` with `writeFileSync`, erasing earlier results.
4. **Test 7's own extra checks are vacuous.** The DMA-log filter reads `e.physAddr`, but log entries are
   `{op, addr, len}`, so it always counts 0. The guard pattern is painted but never read back. The write
   interceptor is real, though, and my own check confirms the claim. The claim stands; the test needs fixing.
5. **Test 9 is reported as PASS, but most of it wasn't run.**
   - Only three stage-2 suites and the hash were run.
   - The tcc5 suites and the stage-3 differential and FP tests weren't run. I ran them: they pass.
   - TritOS Desktop booting wasn't checked.
6. **Test 4's method differs from the spec, and the report doesn't say so.**
   - The spec asks for the **same NetBSD sources built natively** on the host (with `tools/compat`), plus `ls -l`
     on a tree with fixed times and sizes.
   - The delivered test compares against the host's GNU tools and has no `ls -l`. `pwd` is compared to a
     hard-coded `/`.
   - The 22 matches are real, but they're matches with GNU, on simple inputs.
7. **Test 6 covers 25 checks; the kernel implements ~67 system call numbers.** The spec asks for a test for
   every system call and a table of numbers and tests. There's no table.
8. **Tests that could only be partly checked:**
   - The sysroot headers (`work/sysroot/usr/include`, `machine/asm.h`, and so on) weren't delivered, and neither
     was the final `libc.a`: the zip has a 1,035-member snapshot, while the report says 1,036. So I couldn't
     rerun the compiler-regression, kernel, ATF or FP tests, which compile guests.
   - In `results.jsonl`, test 6 has a FAIL (12/25) and a PASS (25/25) under the **same** code hash. The hash
     doesn't cover the probe source or `t5kern.elf`.
9. **Still failing, and said so honestly in REPORT-5:**
   - test 3 (0 ATF cases run);
   - test 5 (19/20 edges, bit hash differs, 50 doubles instead of 100,000);
   - test 10 (now diagnosed above).
   - `expr` is blocked on byacc. **That one is ours:** `netbsd-src-supplement-2.zip` didn't make it into the
     upload.
10. **Minor, needs a sentence in the report:** the host loads `t5kern.elf` into guest RAM before boot
    (`run-netbsd.js`, `loadKernel`). That's a boot loader, and fine, but the "host touches only DMA" rule needs
    that exception written down.

## What's accepted from this round
- §1 ELF32 + ABI-5 decisions (16-bit LE code trytes, `p_align = 2187`, `p_paddr = p_vaddr − 1093`, TLS variant I).
- §2 tools, and §5's 22 programs built unmodified with `nbmake`.
- The stand-in kernel and the DMA-only file bridge, by my own check.
- The NetBSD MI changes, as disclosed.
- The tcc5 fixes, with no stage-3 regression.
