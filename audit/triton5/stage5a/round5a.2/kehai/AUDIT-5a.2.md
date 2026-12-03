# Audit: Triton 5 stage 5a, round 5a.2 (Neon delivery, Dec 3 2026)

Auditor: Kehai Interim. The delivery was committed as delivered first:
`audit/triton5/stage5a/round5a.2/triton5-stage5a-round5a.2.zip` (sha256 `4a9fd001…`), with the status as sent.

**Verdict: real progress, honestly reported. Continue to 5a.3.** The kernel links, and boot reaches
`uvm_km_bootstrap()` on the unchanged machine. Each claim below was checked against the delivery.

## Verified
- **`netbsd`:** 16,247,656 bytes, sha256 `b3d03984…`, as reported.
- **The machine is untouched:** `delivery-5a/triton5.html` is byte-identical to `delivery-2/triton5.html`
  (`fc37638c…`).
- **The stage-2 suites still pass on it.** Rerun in a rebuilt stage-2 layout, 11 of 15 pass: lockstep (2.1M steps,
  JS = WASM), paging oracle, binary oracle (15M cases), restartability, both positive-control sets (4/4 and 7/7),
  atomics, page-size bench, and balanced oracle, null and restart. The other 4 couldn't start in the studio's
  reconstruction, because `triton4.html`, the desktop assets and selenium are missing there; that's an environment
  gap, not a machine failure. Since the file is byte-identical, this matches stage 2.
- **Boot reproduced exactly:** `boot-netbsd.js --kernel netbsd --max-steps 25000000` stops with the same pc
  (74,751,397), epc (73,025,083) and badvaddr (-1078) as `boot-trace-latest.log`, with no console output. Neon says
  the shipped `netbsd` was linked before the linker alignment fix. That's consistent with this.
- **`bswap`:** the fix is in the MD headers (`__BSWAP_RENAME`), with no MI `#undef`. As asked.
- **The size breakdown is measured:** `.text` is 97.8% of the stage-4 binaries' 96.8 MiB. That's static libc plus
  tcc5's 2 bytes per tryte. Useful for later; nothing to change now.

## Findings
1. **The MI source changes aren't shipped, so the studio can't rebuild `netbsd`.**
   - The delivery has the MD tree, libkern, tcc5 and the binary.
   - It doesn't have the 133 MI edits, the `uvm_param.h` macros, or the `struct vm_page` change as files or a patch.
   - `NETBSD-CHANGES.md` lists the 133 edits, but **not** the `struct vm_page` change (`pg_freelist`/`pg_bucket`);
     that appears only in REPORT.md.
   - Without a patch against `bd093258`, the kernel hash can't be reproduced.
2. **The rbtree fault points to a second category of power-of-two assumption: pointer tag bits.** The original
   inventory searched for page-size arithmetic. NetBSD also stores flags in a pointer's low bits (`RB_FLAG_MASK`,
   and other `(uintptr_t)p & 3` patterns). On 2,187-tryte pages that only works if the allocators and linker keep
   4-byte alignment. The 4-byte `.data`/`.bss` fix covers static objects. Pool, kmem and stack allocations need the
   same check.
3. **tcc5 changed in 5 files since stage 4.2:** `asm.js` 24 lines, `codegen.js` 94, `linker.js` 6, `parser.js` 43,
   `preproc.js` 64. Those are legitimate tool fixes, and the stage-4 binaries are kept byte-identical as required.
   But stage 4's toolchain and libc suites haven't been rerun with the new tcc5, so nobody knows yet whether it
   still builds the same correct programs.
4. **Test 1** still needs a proper run from the repo root. Neon already says so.
