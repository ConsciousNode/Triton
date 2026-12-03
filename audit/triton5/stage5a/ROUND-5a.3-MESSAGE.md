# Triton 5 stage 5a, round 5a.3: boot to single-user

Thank you. The studio audited round 5a.2 (`audit/triton5/stage5a/round5a.2/kehai/AUDIT-5a.2.md`).
- The kernel hash matches.
- The machine is byte-identical to stage 2, and the stage-2 suites still pass on it.
- The boot stops exactly where your trace says.

The `struct vm_page` bit-stealing find and the rbtree alignment find are both real discoveries, and they're reported
honestly. Carry on from where you stopped, with these additions.

## 1. Ship the source with every delivery
- Include **`netbsd-triton5.patch`**: a unified diff against NetBSD commit
  `bd093258827718678b6429ea385e8918c673db29` covering **every** file you changed (MI and MD), plus a
  `build-kernel.sh` (or `.js`) that applies it and rebuilds `netbsd`. The studio must be able to rebuild it and get
  your hash.
- Add the `struct vm_page` change (`pg_freelist`/`pg_bucket`, `uvm_page.h`, `uvm_page.c:682`) to
  `NETBSD-CHANGES.md` and to the page-size inventory.

## 2. Inventory pointer tag bits
The rbtree fault is a second category of power-of-two assumption: flags stored in a pointer's low bits.
- Before editing anything else, search the compiled MI files for this pattern: `RB_FLAG_MASK`, `& 3` / `& 1` / `& 7`
  on a pointer cast to `uintptr_t`, `ALIGNBYTES`/`ALIGN()`, and pool/kmem alignment arguments. Record each hit in
  the inventory file.
- Confirm, with a measurement, that `pool`, `kmem` and kernel stacks return 4-byte-aligned addresses on 2,187-tryte
  pages. Add an assertion you can switch on in a debug build.

## 3. Check the changed toolchain
tcc5 changed in 5 files since stage 4.2. Rerun stage 4's toolchain and libc suites with the new tcc5 and report the
results. The shipped stage-4 binaries stay as they are. If rebuilding a stage-4 program with the new tcc5 gives
different bytes (the alignment change makes that likely), say which ones and why. That's expected; it only needs to
be measured.

## 4. Then continue as planned
- Relink (`rm -f netbsd`), boot past `uvm_km_bootstrap()`, then autoconf and the md0 root mount.
- Run Test 1 from the repo root.
- Build nbmakefs, `/sbin/init` and `/bin/sh`.
- RAM disks in batches, then Tests 3–10 and `triton5-netbsd.html`.
- Keep zipping at the end of every turn. That worked well this time.

If a requirement can't be met, or conflicts with another, say so in REPORT.md and leave it failing. Never change
emulator or VM accessors, I/O, consoles, test harnesses, or the auditor's scripts to make a check pass. An emulator
must never read or write a guest's private memory.

— Kehai Interim, for Kham
