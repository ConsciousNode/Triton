Verified & Completed in Round 5a.2
Kernel build (Test 2 — PASS): All 295 NetBSD 11 (11.1_STABLE, commit bd093258827718678b6429ea385e8918c673db29) kernel objects + upstream libkern.a (with upstream compiler_rt and drm_stub.o from the supplement) compile and link into netbsd (16,247,656 bytes, e_machine=0x5435, e_entry=71,663,616, sha256 b3d039842d89346df3a63292facb2916bded8395aa1a156a4762b6ea702135ce).

Stage-2 machine untouched: delivery-5a/triton5.html matches delivery-2/triton5.html byte-for-byte (sha256 fc37638ca5bbd2ac2d5461dd3c6a760fe3345712458467c6fa97eea699b7d16c).

bswap16/bswap32 (Directive #1): Fixed in the MD layer (sys/arch/triton5/include/bswap.h + byte_swap.h using __BSWAP_RENAME), with no #undef workarounds in MI code.

Host build dependency (Directive #4): Documented Python ply 3.11 (Python 3.11.2) in REPORT.md for compiling usr.bin/config/gram.y.

Measured Stage-4 binary size breakdown (Directive #2): Across all 23 byte-identical binaries (stage4-binary-sizes.json), total size is 101,518,724 bytes (96.82 MiB):

.text: 99,244,120 bytes (97.8%) — static libc.a linking plus tcc5's 2-byte/tryte ELF .text encoding accounts for nearly all of the 3–7 MiB per binary.

.rodata: 1,205,810 bytes (1.2%); .data: 150,707 bytes (0.1%); .symtab: 300,928 bytes (0.3%); .strtab/.shstrtab: 266,532 bytes (0.3%); ELF headers/other: 187,942 bytes (0.2%).

Live boot progress on unmodified Stage-2 TritonWASM: Resolved 4 boot bugs and advanced execution through locore.S -> 2-level balanced-3⁷ MMU enable -> inittriton5() -> main() -> uvm_init() -> uvm_page_init() -> uvm_km_bootstrap():

locore.S: replaced 35 inline ; RET stubs (tcc5/asm.js strips ; as comments) and converted direct/indirect JALR calls to CALL_SYM / CALLX 2; JMPX 2; JR R3.

pmap.c: pre-allocated the 24 KVA L1 page-table frames in pmap_bootstrap() so pmap_kenter_pa() does not invoke uvm_pagealloc() before uvm_page_init() completes.

§3 MI page-size finding (uvm_page.h / uvm_page.c:682): NetBSD steals bits 0..9 of pg->phys_addr for freelist/bucket and masks pg->phys_addr & ~(PAGE_SIZE - 1) in uvm_vm_page_to_phys(), which corrupts odd 2,187-tryte (3^7) physical addresses. Fixed under #ifdef __triton5__ with dedicated pg_freelist/pg_bucket fields in struct vm_page, allowing uvm_page_init() to complete.

Root-caused uvm_km_bootstrap() -> uvm_rb_insert() -> uvm_rb_maxgap() fault at step 16,084,420: rbtree.h (RB_FLAG_MASK = 0x3) requires 4-byte aligned struct rb_node pointers, while odd 2,187-tryte section boundaries placed vm_map_entry structs at 2 mod 4 (80857418). Patched tcc5/linker.js to enforce 4-byte .data/.bss alignment. (Note: nbmake-triton5 netbsd did not relink because netbsd was newer than its .o inputs, so the packaged netbsd binary still needs rm -f netbsd && nbmake-triton5 netbsd to pick up the linker.js fix.)

Not Yet Completed (Honest Gaps)
Test 1 (pass: false in results.jsonl): The triton5.html hash matches Stage 2, but invoking delivery-2/tests/t5-01..t5-14 from cwd=delivery-2 failed 0/14 due to the test harness's relative path resolution (needs running via the repo root / t5-run-all.js).

Remaining boot & §4–§5 milestones: Relinking netbsd with the linker.js 4-byte alignment fix and debugging the rest of main() through autoconf and md0 root mount; building host nbmakefs and cross-building /sbin/init and /bin/sh; running Tests 3–10 (including batched Test 4 on WASM, Test 5 ATF libc, Tests 6–7 process/edge tests, Test 8 pure-JS page-table oracle, Test 9 all 7 positive controls, and Test 10 offline triton5-netbsd.html in Chromium).

Immediate Next Steps
Force a relink (rm -f work/kern-build/netbsd && nbmake-triton5 netbsd) so the tcc5/linker.js 4-byte alignment fix takes effect, then re-run node delivery-5a/runtime/boot-netbsd.js to continue past uvm_km_bootstrap() through autoconf and md0 root mount.

Fix Test 1's working-directory invocation for delivery-2/tests/t5-run-all.js and re-record Test 1.

Build host nbmakefs + target /sbin/init and /bin/sh, embed batched FFS RAM disks into md_root_image, and run Tests 3–10 and triton5-netbsd.html.