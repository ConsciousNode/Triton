# Audit: Triton 5 stage 5a, round 5a.3 (Neon delivery, Dec 3 2026)

Auditor: Kehai Interim. The delivery was committed as delivered first:
`audit/triton5/stage5a/round5a.3/triton5-stage5a-round5a.3.zip` (sha256 `98f2a7f7…`).

**Verdict: big real progress, honestly reported. Continue to 5a.4.**
**NetBSD 11's kernel prints its copyright banner and dmesg on a balanced-ternary machine.**

## Verified in the studio
- **The machine is untouched:** `triton5.html` sha256 is `fc37638c…`, byte-identical to stage 2.
- **The kernel binary:** `netbsd` is 16,260,776 bytes, sha256 `269da796…`, as reported.
- **The boot reproduces exactly.** `boot-netbsd.js --kernel netbsd` ran 253,591,409 steps and printed:
  - the NetBSD copyright banner and `NetBSD 11.1_STABLE (kern-build) #37`;
  - `total memory = 27339 KB`, `avail memory = 17122 KB`, `cpu0: Triton 5.0 Balanced-Ternary (3^7 pages)`;
  - `mainbus0 (root)`, `cpu0`, `tritoncons0`, `tritonclock0`;
  - the entropy warning;
  - kernel time advancing from timer interrupts (`[1.0]` → `[5.697]`);
  - then `panic: kernel page fault: va=0x4bf20739 … epc=0x4a8bb69` and `NetBSD/triton5 halted`.
  That's exactly where REPORT.md says it stops.
- **The source patch is real and applies cleanly.**
  - `netbsd-triton5.patch` holds 112 files: 34 shared (MI) files plus the triton5 MD tree.
  - It applies to a clean `bd093258` checkout with no rejects.
  - REPORT.md's line "(0 files: 0 MI, 0 MD)" is wrong. The patch is fine; the line is stale.
  - `NETBSD-CHANGES.md` now lists the `struct vm_page` change.
- **Independent rebuild.** I ran `build-kernel.sh` on a clean tree at the same paths, with the version stamp pinned. The
  result is the same size, 16,260,776 bytes, and differs in only **27 bytes**:
  - 26 of them are the version stamp (build number, date, timezone); that's expected;
  - **1 is a code tryte** (an immediate, 4 in Neon's build vs 8 in mine) in `.text` between `uvm_voaddr_compare` and
    `uvm_pctparam_set`. That's most likely a static sysctl-setup function in `uvm_meter.c`, which isn't in the patch.
    Unexplained. Either a file in Neon's tree changed without reaching the patch, or the build isn't fully
    deterministic. Evidence: `rebuild-vs-delivered-cmp.txt`.
- **§3 toolchain check, done by the studio.** Neon couldn't wire paths. I ran stage 4's suites with the 5a.3 tcc5 in my
  stage-4.2 workspace:
  - compiler regressions **14/14 PASS**;
  - floating-point round trip **2,000/2,000 + 20/20 edges**, bit-exact against the host. The run is labelled PARTIAL
    only because the 100k sweep is still offline, as at 4.2.
  - So the tcc5 changes broke nothing stage 4 tests.
- **Pointer-tag inventory:** 57 hits in compiled MI files plus 82 in headers, by category (`rb_flag_mask` 68,
  `align_macro` 52, `pool_kmem_align` 14, `ptr_lowbit_tag` 5). It was taken before edits, as asked.

## Open
1. The page fault in `memmove`, called from `sysctl_create()`, right after the first timer interrupt. Neon suspects
   register save/restore around `IRQ_TIMER`.
2. The one-tryte rebuild difference (above).
3. Test 1's three suites (t5-01, t5-09, t5-14) still need running from the repo root. The machine is byte-identical,
   and 11 of 15 pass in the studio.
4. The rest of §4–§5: the md0 root, makefs, init and sh, Tests 3–10, and `triton5-netbsd.html`.
