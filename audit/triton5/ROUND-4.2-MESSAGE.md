Triton 5 stage 4, round 4.2

Round 4.1 is excellent, and stage 4 is accepted. We reran it ourselves:
- every bug trap now really catches its bug;
- the guard pattern reads back clean across 3,830 unmapped frames;
- 48 kernel checks pass;
- `triton5-netbsd.html` opened from disk in real Chrome with 0 console errors and ran `ls -l`, `cat`, `sort`, `wc`
  and `echo` correctly;
- our own inputs to `expr`, `tr`, `ls -l` and `test` all came out right.

Thank you for reporting tests 3 and 5 as failing instead of making them pass.

This short round closes the three open items. Nothing else changes.

## 1. ATF libc failures
- `t_abs` fails 0/4 and `t_div` 0/1. Find out why. Most likely it's a real bug in tcc5, the runtime (`rt_int64.c`)
  or our libc's MD layer, since the tests are unchanged. Fix it with a minimal regression test, as with bugs #1–#10.
- `t_strlen`'s `strlen_huge` timed out at 200M steps. Either give it the steps it needs or say how many it would
  take.
- Then build and run more of `tests/lib/libc` (string, stdlib, stdio, gen), case by case, and give the full table:
  every case passed, failed or skipped, with the reason.

## 2. `strtod` and the 100,000 doubles
- `strtod("2.2250738585072009e-308")` returns `DBL_MIN` instead of `0x000fffffffffffff`. Find the cause (start
  with `gdtoa/arith.h`, `gd_qnan.h`, `Honor_FLT_ROUNDS` and the soft-float bridge) and fix it with a regression
  test.
- Run the full sweep, 100,000 seeded doubles each way, on the stage-3 **WASM core** (JS === WASM is already
  tested). If it still won't fit in one command, run it in seeded batches and combine their hashes. Report the
  time per double on WASM.

## 3. Rerunnable evidence
- Include `work/host-netbsd-bin/` (the 13 native builds) and the ATF test binaries in the zip.
- Test 1: recompute every relocation in every libc.a member and in at least three of the 23 linked programs, not
  only the 10-relocation test object.
- Describe the 10 non-native expected outputs as "computed independently on the host" where that's what they are
  (the CRC, the `ls -l` columns).

Everything in `SPEC-TRITON-5-STAGE4.md` still applies, including Forbidden. Rule 8, verbatim:

If a requirement can't be met, or conflicts with another, say so in REPORT.md and leave it failing. Never change
emulator or VM accessors, I/O, consoles, test harnesses, or the auditor's scripts to make a check pass. An emulator
must never read or write a guest's private memory.

Deliver a zip first, then the status text.
