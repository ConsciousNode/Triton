# Audit: Triton 5 stage 5a, round 5a.4 (Neon delivery, Dec 4 2026)

Auditor: Kehai Interim. The delivery was committed as delivered first:
`audit/triton5/stage5a/round5a.4/triton5-stage5a-round5a.4.zip` (sha256 `3c2e50c7…53f8`, matches the status).

**Verdict: real progress, and the kernel is now byte-for-byte reproducible. The new IRQ test can't run, and the
build is tied to one directory. Continue to 5a.5.**
**NetBSD 11 now gets past the timer-interrupt fault and mounts its root filesystem from a RAM disk, on a
balanced-ternary machine.**

## Verified in the studio
- **The machine is untouched.** The `triton5.html` sha256 is `fc37638c…`, byte-identical to stage 2.
- **The kernel binary.** `kernel/netbsd` is 14,176,740 bytes with sha256 `1417670a…545d`, as reported.
- **The boot reproduces exactly.** I ran `boot-netbsd.js --kernel kernel/netbsd --ramdisk userland/root-min.ffs
  --max-steps 600000000`. In 179 s it printed:
  - the banner, `NetBSD 11.1_STABLE (kern-build)`, memory sizes, cpu0, mainbus0, tritoncons0 and tritonclock0;
  - no panic. Last round's `memmove` fault after the first timer interrupt is gone;
  - `root on md0a dumps on md0b`;
  - `kern.module.path=…`;
  - `WARNING: no TOD clock present` / `using filesystem time` / `CHECK AND RESET THE DATE!`. That last line means
    the kernel read the time stored in the FFS superblock, so it really mounted the filesystem.

  It stopped at max steps with `pc = 75460269`, which `nm` places at `pool_get+3435`, exactly as reported
  (`boot-rerun.txt`).

  Not independently confirmed: that it then opened `/sbin/init` and entered `vmcmd_triton5_text()`. The console
  shows nothing after the TOD warnings, so that part rests on Neon's trace.
- **The ESR fix is right.** The machine encodes `ESR = SF + 3·CF + 9·OF + 27·PRIV + 81·IE` (`triton5.html:2301`),
  with SF, CF and OF balanced. Over all 108 states:
  - the old check `(ESR/27)%3 != 0` misclassifies 39;
  - the new check `((ESR+121)/27)%3 != 1` misclassifies none (`esr-decode-check.txt`).

  That fully explains supervisor code being treated as user code after an interrupt.
- **The one tryte is accounted for, and the kernel is reproducible.**
  - I rebuilt from a clean `bd093258` tree with the delivered patch (151 files: 40 MI, 73 MD, 38 lib/share,
    matching the report; it applies with no rejects) and `MKREPRO=yes`, at the **same paths Neon used**.
  - The result is **byte-identical: sha256 `1417670a…`, version stamp included** (`rebuild-samepath-tail.txt`).
  - Two independent builds agree exactly. Last round's 27-byte difference is gone. The stale `uvm_meter.o`
    explanation fits.
- **The userland is real NetBSD.**
  - `init` (3,754,572 bytes) and `sh` (7,811,624 bytes) are ELF32 with machine `0x5435`. They're full of
    NetBSD libc source paths.
  - Both are inside `root-min.ffs`.
- **The RAM disk is placed by the boot loader** (`boot-netbsd.js`). It's written to RAM before the first
  instruction and handed over in R2/R3, like the kernel image itself. That's a boot-time handoff, not the host
  touching a running guest. Fine.

## Problems found
1. **The kernel build only reproduces in one directory.**
   - Built at a different path, with everything else the same, the kernel is the same size but 51,969 bytes differ
     (`rebuild-otherpath.txt`).
   - The cause: `__FILE__` strings embed the absolute source path (`/working_dir/c_12ff…/work/netbsd/sys/…`).
     tcc5 accepts `-fmacro-prefix-map` but ignores it. The string lengths change, and every address after them
     shifts.
   - `MKREPRO` already passes the right flags. tcc5 needs to honour them.
2. **`build-kernel.sh` fails on a clean machine.** Its new `depend` step needs `mkdep`, which isn't shipped in
   `tools/bin` (`mkdep: not found`). Without the `depend` line it builds fine (audit-only copy, 3–4 min).
3. **The IRQ/memmove test can't run, and it doesn't test what was asked.**
   - It needs more than the `addEventListener` stub the status mentions. In audit-only copies I hit, in order:
     1. the `window` stub;
     2. no include path for `bcopy.c` (`sys/cdefs.h`, then `machine/cdefs.h`);
     3. inline asm in syntax the assembler rejects (`MOVI`, and `OUT port, reg` where the ISA has `LI` and
        `OUT reg, port`);
     4. a link failure, because the harness doesn't provide locore's symbols (`inittriton5`, and possibly more).

     I stopped there; repairing the test is the builder's job.
   - Even when it runs, it only checks the copied buffer and the IRQ count. The round asked for **every register**
     to be checked after the interrupt. Its own header comment says it does that.
   - The positive control counts any non-PASS as caught, so a crash would also "catch" it.
4. **The userland can't be rebuilt from the delivery.** There's no script for `nbmakefs`, `init`, `sh` or
   `root-min.ffs`, and they were built in a different session tree (`/working_dir/c_765fee…`).
5. **Stale files in the zip:**
   - the top-level `netbsd` is last round's kernel (`269da796…`);
   - `boot-trace-latest.log` is a 25M-step run with no output;
   - `boot-netbsd.js`'s `DEFAULT_RAM_SIZE` comment still says "3^15".
6. **Test 1 (from the repo root) and Tests 3–10 weren't run.** That's disclosed.

## Open
- `/sbin/init` loading speed (the per-tryte unpack loop), first entry into userland, and the `#` prompt.
- Then Test 1, Tests 3–10, and `triton5-netbsd.html`.

Evidence in this folder: `boot-rerun.txt`, `rebuild-samepath-tail.txt`, `rebuild-otherpath.txt`,
`esr-decode-check.txt`. Audit-only scripts are named `AUDIT-ONLY-*`; nothing in the delivery was changed.
