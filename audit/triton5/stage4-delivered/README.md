# Triton 5 stage 4: Neon's delivery, as delivered (2026-12-02)

Four zips arrived together (Kham, 16:39 ET). They are kept byte-for-byte in `../delivery-4-zips/`:

| Zip | sha256 (first 12) | What it is |
|---|---|---|
| `triton5-stage4-step1-snapshot.zip` | `16aad5c9884d` | step 1: ELF, toolchain CLIs, libc.a snapshot |
| `triton5-stage4-step2-4-nbmake-elf.zip` | `8fe0911c1e2e` | steps 2–4: nbmake, libutil, compiler regressions |
| `triton5-stage4-step5-progress.zip` | `2b4d9137cb98` | step 5 in progress: stand-in kernel, file bridge |
| `triton5-stage4-step5-complete.zip` | `b986db92c900` | the final delivery, with REPORT-5, NETBSD-CHANGES, LIFTS, tests, 22 NetBSD binaries and `triton5-netbsd.html` |

This folder is the text part of the **final** zip only (docs, sources, tests, build glue, logs), extracted unchanged
for reading on GitHub. Binaries (`.a`, `.o`, `.elf`, the 22 programs, the two HTML machines) stay inside the zip.
