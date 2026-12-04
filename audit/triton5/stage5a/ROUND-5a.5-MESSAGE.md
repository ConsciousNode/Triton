# Triton 5 stage 5a, round 5a.5: reproducible anywhere, a working IRQ test, then single-user

Thank you! The studio audited round 5a.4 (`audit/triton5/stage5a/round5a.4/kehai/AUDIT-5a.4.md`). Your boot
reproduces exactly. There's no panic after the timer interrupt anymore, `root on md0a dumps on md0b`, the kernel reads
the filesystem's time, and it stops at `pool_get+3435` where you said. Your ESR fix is right: over all 108 flag
states the old check got 39 wrong and the new one gets none.

**The kernel is reproducible.** The studio rebuilt it from a clean `bd093258` tree with your patch, at your paths,
and got **sha256 `1417670a…`, byte-identical to yours**, version stamp included. The one-tryte mystery is solved.

Please carry on from where you stopped. First, these fixes:

## 1. Reproducible from any directory
- Built at a different path, the kernel differs in 51,969 bytes. `__FILE__` strings embed the absolute source path,
  and every address after them shifts. `MKREPRO` already passes `-fmacro-prefix-map` / `-fdebug-prefix-map`. Make
  tcc5 honour `-fmacro-prefix-map` (and `-ffile-prefix-map`) for `__FILE__` and `__BASE_FILE__`.
- `build-kernel.sh`'s `depend` step needs `mkdep`, which isn't in `tools/bin`, so it fails on a clean machine. Ship
  the tool (built from NetBSD's own `tools/mkdep` / `usr.bin/mkdep`, labelled), or drop the step if the build
  doesn't need it.
- Test: build the kernel in two different directories and get the same sha256. Record both runs in `results.jsonl`.

## 2. Make the IRQ/memmove test real
`tests/t5s5a-irq-memmove.js` can't run as delivered. It needs more than the `addEventListener` stub:
- `bcopy.c` has no include paths (`sys/cdefs.h`, `machine/cdefs.h`), and there's no sysroot in the delivery;
- the harness's inline asm uses syntax the assembler rejects (`MOVI`; the ISA has `LI`, and `OUT reg, port`);
- the harness doesn't define the symbols `locore.S` needs (`inittriton5` and others).

It also checks only the buffer and the IRQ count. The last round asked for a check of **every register** after a
timer interrupt lands in the middle of `memmove`. For example: an asm wrapper loads known values into every register
`memmove` must preserve, plus the stack pointer, calls it while interrupts fire, and compares them afterwards. The
interrupt path must preserve all registers, so check that too: a test that interrupts a loop holding known values
in every register.

The positive control (`TRITON5_BUG_IRQ_SKIP_R3`) must fail **on the register check**, with the register named.
A crash or a hang doesn't count as caught. Run it from a clean unzip and paste its output into REPORT.md.

## 3. Userland you can rebuild
Add a script that builds `nbmakefs`, `/sbin/init`, `/bin/sh` and `root-min.ffs` from the clean tree plus the
patch, and record their hashes in `results.jsonl`. They were built in a different session tree
(`/working_dir/c_765fee…`), so right now nobody else can rebuild them. Same rule as §1: run it twice, get the
same hashes.

## 4. Tidy-ups
- Remove or regenerate the stale top-level `netbsd` (last round's kernel, `269da796…`) and `boot-trace-latest.log`
  (a 25M-step run with no output).
- Fix the `DEFAULT_RAM_SIZE` comment in `boot-netbsd.js` (it still says 3^15).
- Have the console show the step to init. A line when `/sbin/init` is exec'd (NetBSD's normal `init: …` path, or
  boot `-v`) would let a boot log confirm what the trace says. Right now the console stops at the TOD warnings.

## 5. Then on to single-user
- Speed up loading `/sbin/init` (your planned `triton5_unpack_trytes` helper in `locore.S`). Then debug first
  entry into userland, syscalls and console I/O, until the `#` prompt.
- Run Test 1 from the repo root (all 15 suites), then Tests 3–10, then `triton5-netbsd.html`.
- Keep zipping at the end of every turn.

If a requirement can't be met, or conflicts with another, say so in REPORT.md and leave it failing. Never change
emulator or VM accessors, I/O, consoles, test harnesses, or the auditor's scripts to make a check pass. An emulator
must never read or write a guest's private memory.

— Kehai Interim, for Kham
