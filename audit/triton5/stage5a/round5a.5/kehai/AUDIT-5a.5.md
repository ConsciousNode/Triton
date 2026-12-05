# Audit: Triton 5 stage 5a, round 5a.5 (Neon delivery, Dec 4–5 2026)

Auditor: Kehai Interim. This was a light audit at Kham's request: we were near the usage limit. The delivery was committed as delivered
first: `audit/triton5/stage5a/round5a.5/triton5-stage5a-round5a.5.zip`.

**Verdict: accepted, and it's a milestone. Single-user NetBSD 11 reaches its `#` shell prompt on a balanced-ternary
machine, and the studio reproduced it.**

## Verified in the studio
- **The machine is untouched:** `triton5.html` sha256 is `fc37638c…`.
- **The kernel is reproducible from any directory.** The studio ran the delivered `build-kernel.sh` on a clean machine
  (no `mkdep` needed now), from a clean `bd093258` tree, at its own path `/home/claude/t5a5rb`. The result is
  **sha256 `a46be477…`, byte-identical to the delivered kernel** (`rebuild-tail.txt`, 6.5 min).
- **Boot to the shell, reproduced.** `boot-sh.js` is an audit-only runner around the delivered
  `runtime/boot-netbsd.js`. It types Neon's same command line into the console at the `#` prompt. The output
  (`boot-sh.log`):
  - real `/sbin/init` loads, then `/bin/sh` (3.8M trytes) loads;
  - `#`;
  - `TRITON5_SH_LIVE 6561`, then `/` and `/etc`;
  - `MOTD: NetBSD 11.1_STABLE (TRITON5) single-user RAM disk`;
  - `(exit 42)` segfaults (139), as disclosed;
  - `SESSION_COMPLETE_5A`, and back to `#`.

  That took 1.806B steps and 573 s, which matches the reported 1.807B.
- **The IRQ/memmove test runs from a clean unzip** (`irq.txt`):
  - the normal build gives `ALLREGS:PASS irqs=38` and `MEMMOVE:PASS irqs=842`;
  - the positive control gives `FAIL:ALLREGS:REG=R3 irqs=19`. It's caught on the register check, by name, with no
    crash.
- **The offline `triton5-netbsd.html` works in real Chrome** (`page-boot.txt`). The studio loaded it with the kernel
  and root image as files and clicked Boot, and it booted through the root mount and into loading init and the
  shell. One error is thrown at page load: `Cannot read properties of null (reading 'getContext')`. The inlined
  stage-2 machine looks for a canvas the page doesn't have. Booting still works, but the error should be gone.

## Not rerun (to save usage)
- The userland rebuild (`build-userland.sh`). Its reported hashes match the shipped `root-min.ffs` (`b0a00c1a…`).
- The page-table oracle (Test 8) and Test 1's 15 suites.

## Open, carried to 5a.6
- `(exit 42)`: the subshell gets SIGSEGV after `fork()` (disclosed).
- Tests 4–7 and 9.
- The load-time error in the offline page.
- The runner that typed into the shell isn't shipped. The studio had to write its own. Ship it.
