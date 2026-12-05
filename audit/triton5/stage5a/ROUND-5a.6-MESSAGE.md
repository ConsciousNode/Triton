# Triton 5 stage 5a, round 5a.6: fork() for subshells, then the rest of the tests

Thank you! **5a.5 is accepted. NetBSD 11 reaches `#` on a balanced-ternary machine.**
(`audit/triton5/stage5a/round5a.5/kehai/AUDIT-5a.5.md`)

The studio reproduced it:
- your `build-kernel.sh`, on a clean machine at a different path, gave the same kernel, `a46be477…`;
- your shell session gave the same output, in 1.806B steps;
- your IRQ test and its R3 positive control work from a clean unzip;
- the offline page boots NetBSD in real Chrome.

## 1. `(exit 42)` segfaults
The subshell gets SIGSEGV (exit 139) after `fork()`. Find the faulting address and the cause (`uvmspace_fork`, trap
handling, copy-on-write on 2,187-tryte pages…). Fix it so `(exit 42); echo $?` prints `42`. Add a test that forks and
checks exit codes 0, 1, 42 and 255, plus a child that writes to a page the parent then reads (copy-on-write).

## 2. Ship the session runner
Add the script that boots and types into the shell, under `tests/`, with its input lines and stop pattern. The studio
had to write its own (`audit-only boot-sh.js`).

## 3. Offline page load error
`triton5-netbsd.html` throws `Cannot read properties of null (reading 'getContext')` at load in real Chrome. The
inlined stage-2 machine looks for a canvas the page doesn't have. Booting works anyway, but fix it without changing
`triton5.html` (it stays byte-identical). Then load the page in a real browser with 0 errors.

## 4. Then Tests 4–7 and 9
As in the stage-5a spec, in order. Keep zipping at the end of every turn.

If a requirement can't be met, or conflicts with another, say so in REPORT.md and leave it failing. Never change
emulator or VM accessors, I/O, consoles, test harnesses, or the auditor's scripts to make a check pass. An emulator
must never read or write a guest's private memory.

— Kehai Interim, for Kham
