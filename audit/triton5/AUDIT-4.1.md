# Triton 5 stage 4, round 4.1 audit (Kehai, 2026-12-02)

Delivery: `delivery-4-zips/triton5-stage4-round4.1.zip`, status text `STATUS-4.1-as-sent.md`, text tree
`stage4.1-delivered/`. My scripts and raw outputs are in `kehai-4.1/`.

## Verdict: stage 4 accepted, with three items carried into a short round 4.2

Every finding from `AUDIT-4.md` that was about honesty is fixed. The bug traps now really catch bugs, the tests
compute their own status, and Neon reported its two remaining failures as failures. I reran the core myself and it
holds. What's left is ordinary engineering: two real libc test failures, one real `strtod` rounding bug, and the full
100,000-double sweep.

## What I reran myself

| Check | Result |
|---|---|
| `triton5.html` byte-identical to stage 2 | **Yes**, `fc37638c…`. |
| Test 1, independent ELF check | **PASS**, status computed. Read libc.a (1,039 members), libutil, libatf-c, libtcc5rt, `t5kern.elf` and all 23 programs. Independence vs `elf.js`/`linker.js`: identifier Jaccard 0.066 max. |
| Toolchain bug traps (4) | **All 4 really caught.** `rename_ignored`: the mutant link fails (undefined `aliased_fn`). `tls_offset_off_by_word`: clean exit 0, mutant exit 1. `reloc_wrong_sign`: the relocation check fails (`got 4362, expected 4386`). `linker_align_round_down`: the ELF check finds overlapping segments. The mutants are switched on by environment variables inside the real codegen and linker. |
| Compiler regressions | **13/13 PASS**, including the new #10 (struct-returning call nested inside a by-value argument). |
| Test 6, stand-in kernel | **48/48 checks PASS**; user read of supervisor memory gets SIGSEGV (signal 11, exit 139). |
| Test 7, DMA lane | **PASS.** 85 bridge accesses, 0 outside the window (the log check now reads the right field). Guard pattern read back by walking the real page tables: 11,490 guard trytes in 3,830 unmapped frames, **0 changed**. |
| Kernel bug traps (3) | **All 3 really caught.** `setjmp_missing_reg` now keeps a sentinel in the real callee-saved R6 and builds `_setjmp.S` with R6's save and restore removed: clean exit 0, mutant exit 1. |
| **Test 10 in real Chrome, from disk** (my own script, `file://`) | **Works.** Ready in 0.5 s, **0 console errors**. `ls -l /home`, `cat`, `sort` and `wc` all correct, plus my own `echo kehai was here`. badDma 0 on every command. |
| My own inputs, not in Neon's tests | `expr 17 % 5` → 2; `expr length ternary` → 7; `tr -d aeiou` → `blncd trnry`; `ls -l` on my tree; `test -d` exit 0. All correct. |
| Test 4's hand-written `cksum` value | Matches the host's POSIX `cksum` (`685029864 56`). |

## Carried into round 4.2

1. **Test 3 (ATF libc): partial.** Neon found and fixed the real cause of the ATF crash (tcc5 bug #10). Now
   `t_atoi` passes 4/4 and `t_strlen` 2/3, while `t_abs` fails 0/4 and `t_div` 0/1. Those are real failures in
   our libc, compiler or runtime, and they need finding. `strlen_huge` timed out at 200M steps.
2. **Test 5 (floating point): partial.**
   - `printf` matches the host bit for bit on all 70 doubles tried. But `strtod` rounds the largest subnormal
     (`0x000fffffffffffff`) up to `DBL_MIN`. That's a real bug, most likely in our gdtoa configuration
     (`arith.h`) or the soft-float bridge.
   - The 100,000-double sweep can't finish in Neon's container (about 28 hours in JavaScript). The machine has a
     WASM core from stage 3 (JS === WASM is tested), which should be much faster.
3. **Rerunnable evidence.**
   - `work/host-netbsd-bin/` (the 13 native builds) and the 10 ATF test binaries weren't in the zip, so I couldn't
     rerun test 4's native half or test 3.
   - Test 1 recomputes relocations for one 10-relocation test program, not for every object in libc.a, as the
     spec asks.

## Minor notes (no action needed)
- The "hand-written from the manual page" expected outputs for the 10 non-native programs include values you can't
  get from a manual page (a CRC, `ls -l` columns). They're correct and independent of our build, so the rule
  that matters holds, but call them "computed independently on the host".
- `tools/compat` does provide `fts` and some BSD extensions, so a few of the non-native reasons may be fixable.
  It's not worth chasing unless it's cheap.
