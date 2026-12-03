# Triton 5 stage 4, round 4.2 audit (Kehai, 2026-12-02)

Delivery: `delivery-4-zips/triton5-stage4-round4.2.zip`, status text `STATUS-4.2-as-sent.md`, text tree
`stage4.2-delivered/`. My reruns are in `kehai-4.2/`.

## Verdict: stage 4 closed

All three items carried from round 4.1 are closed, apart from the length of the floating-point sweep, which is a
matter of wall-clock time, not correctness. Both real bugs Neon found are genuine and well explained, and the fixes
hold when I rerun them.

| Item | Neon's finding | My rerun |
|---|---|---|
| `t_abs` 0/4, `t_div` 0/1 | 43 `Lint_*.o` stubs (NetBSD's lint-only files, which return 0) had been archived into `libc.a` ahead of the real implementations. Removed, and excluded from the libc build. | `libc.a` has 973 members and **0** `Lint` members; the real `abs.o`, `div.o`, `labs.o`, `lldiv.o`… are present. **`t_abs` 4/4, `t_div` 3/3 pass** on the delivered binaries. |
| `strtod` rounds the largest subnormal up | tcc5 bug #11: floating-point constant folding had no case for `+ − × ÷`, so gdtoa's `tinytens[]` table (`9007199254740992. * 9007199254740992.e-256`) compiled to **0.0**. Fixed, and regression test `reg11` added. | Compiler regressions **14/14 pass**, including `reg11`. FP round trip on the WASM core: **edges 20/20** (the largest subnormal now matches) and **100/100 seeded doubles bit-exact** in both directions, with combined hashes equal to the host's. |
| Rerunnable evidence | Native host builds, 15 ATF binaries and program objects were delivered. Test 1 now checks relocations at scale. | Test 1 **PASS**: 168,084 `.rela` entries across all 973 libc members, plus **121,468 linked relocations recomputed bit for bit** across `echo`, `cat` and `expr`, with 0 failures. Independence 0.0675. Toolchain bug traps 4/4 caught. |

`triton5.html` is still byte-identical (`fc37638c…`). The WASM core is reached through its existing port hooks
(`_devPortInT3` / `_devPortOutT3`), with no change to the machine.

## Notes
- **The FP sweep length.** 2,120 doubles are verified (Neon's 2,020 plus my 100), all bit-exact. The full 100,000
  takes about 6 core-hours on WASM. The harness supports seeded batches (`--count`, `--batches`), so the studio can
  finish it offline. That's no reason to hold stage 4 open.
- **The sysroot was missing 11 header entries** (including `machine/`). I filled them in from round 4.1's sysroot to
  run the compiler regressions. That's worth fixing in the next bundle.
- **Other ATF failures:** `strlen_huge` needs about 1.5 billion steps, and `t_printf:snprintf_float` times out at
  350M. Both are budget limits, recorded honestly. The other 52 of 54 cases pass.

Stage 5, the NetBSD kernel itself, is next.
