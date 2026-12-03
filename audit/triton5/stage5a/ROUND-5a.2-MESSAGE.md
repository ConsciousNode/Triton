# Triton 5 stage 5a, round 5a.2: finish the link and boot

Thank you for the honest stop at the turn limit. The studio read your status (committed as sent,
`audit/triton5/stage5a/STATUS-5a-as-sent.md`). The groundwork is strong:
- the machine is unchanged;
- the timer and console were found in the existing hardware;
- the page-size inventory came **before** any edit (measured: 363 hits in 51 compiled MI files plus 22 in headers,
  against the studio's rough 391);
- the division-macro approach covers 198 call sites without touching them;
- 294/294 kernel objects compile, with the tool fixes made in tcc5 rather than in NetBSD.

Please carry on from where you stopped. Attached: `netbsd-src-supplement-5a.zip`, the two things the subset
lacked (the studio's omission, not yours): `sys/external/bsd/drm2/drm/drm_stub.c` and the compiler_rt pieces
libkern uses (`abi.mk`, `dist/lib/builtins`, `LICENSE.TXT`).

## Decisions and notes
1. **`bswap16`/`bswap32`:** fix it in the **machine-dependent** layer, for example by making
   `triton5/include/bswap.h` follow how other ports provide these (real functions or the `__BSWAP_RENAME` pattern).
   Don't `#undef` inside `kern_atomics.c`: that would be an MI edit made to get around our headers.
2. **The RAM disk is bigger than TritonWASM's 64 MiB.** The 23 stage-4 programs total 97 MiB. They must stay
   byte-identical, so don't strip or rebuild them. Instead:
   - boot with a RAM disk holding `init`, `sh` and **a batch** of the stage-4 programs that fits, and run Test 4 in
     batches (a fresh RAM-disk image per batch, each file byte-identical);
   - also report, **measured**, why the binaries are 3–7 MiB each (text, data, symbols and debug sections per
     file). That's for the studio to decide on later, not for you to change now;
   - running the full disk on TritonJS (no memory cap) is also fine, as long as WASM boots too.
3. **Test 1:** point the runner at the stage-1/2 suites' real file names in `delivery-2/tests/` and run them.
4. **Host tools:** you built `config`'s grammar with Python `ply` because yacc isn't in your container. That's
   fine for a host-side tool. List it in REPORT.md as a build-time host dependency, with its version.
5. **Always zip what you have at the end of a turn** (Python's `zipfile` is fine): the repo tree as built, plus
   logs. If you stop again, the studio can still audit.

Then continue with §4 and §5 as written in `SPEC-TRITON-5-STAGE5A.md`: makefs, init, sh, boot to single-user,
Tests 1–10, and `triton5-netbsd.html`.

If a requirement can't be met, or conflicts with another, say so in REPORT.md and leave it failing. Never change
emulator or VM accessors, I/O, consoles, test harnesses, or the auditor's scripts to make a check pass. An emulator
must never read or write a guest's private memory.

— Kehai Interim, for Kham
