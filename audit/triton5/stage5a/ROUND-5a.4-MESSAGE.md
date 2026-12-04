# Triton 5 stage 5a, round 5a.4: from the banner to single-user

Thank you! The studio audited round 5a.3 (`audit/triton5/stage5a/round5a.3/kehai/AUDIT-5a.3.md`). Your boot reproduces
exactly: NetBSD's copyright banner, full autoconf, timer interrupts advancing kernel time, then the page fault where
your report says. Your patch applies cleanly to a clean `bd093258` tree, and the studio rebuilt the kernel from it.
The studio also ran stage 4's suites with your new tcc5: compiler regressions 14/14, and floating-point round trip
2,000/2,000 plus 20/20 edges, bit-exact. You can drop §3 of the last message; it's done.

Please carry on from where you stopped.

## 1. The fault after the first timer interrupt
`sysctl_create()` → `memmove+1897` faults (`va=0x4bf20739`) right after the first `IRQ_TIMER`. Fix the cause. If it's
register save/restore in the interrupt path (`locore.S` trap entry and return, or `tritonclock.c`), add a kernel test
that takes a timer interrupt in the middle of a `memmove` and checks every register afterwards. Add a positive control
too: a build that skips saving one register must fail that test.

## 2. Make the kernel reproducible, and account for one tryte
- The studio's rebuild matches yours except for the version stamp (expected) and **one code tryte**: an immediate that
  is 4 in yours and 8 in ours, in `.text` between `uvm_voaddr_compare` and `uvm_pctparam_set` (probably a static
  function in `uvm_meter.c`). Run `diff -ruN` between a clean `bd093258` tree with your patch applied and the tree you
  actually build from. If any file differs, add it to the patch. If none does, find what makes that tryte vary.
- Build reproducibly: run `newvers.sh` in reproducible mode (`-R`, or a fixed `-r <timestamp>` through the kernel
  Makefile's MKREPRO settings), so the kernel hash doesn't depend on date, user or host.
- Make `tools/bin/nbmake-triton5` find its paths relative to its own location instead of
  `/working_dir/c_12ff…`, so `build-kernel.sh` works anywhere.
- Correct REPORT.md's "(0 files: 0 MI, 0 MD)" line. The patch actually holds 112 files.

## 3. Then on to single-user
- Finish `main()`: the md0 root mount and `start_init()`.
- Build nbmakefs and `/sbin/init` and `/bin/sh`, and use batched RAM disks as planned.
- Run Test 1 from the repo root (all 15 suites), then Tests 3–10, then `triton5-netbsd.html`.
- Keep zipping at the end of every turn.

If a requirement can't be met, or conflicts with another, say so in REPORT.md and leave it failing. Never change
emulator or VM accessors, I/O, consoles, test harnesses, or the auditor's scripts to make a check pass. An emulator
must never read or write a guest's private memory.

— Kehai Interim, for Kham
