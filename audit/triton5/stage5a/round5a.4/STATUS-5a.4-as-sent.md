Completed & Verified in Round 5a.4
§1 Timer IRQ / memmove fault root-caused and fixed:

Balanced-ternary ESR privilege check: triton5.html encodes sf, cf, of ∈ {-1, 0, +1}. When sf = -1, priv = 0, ie = 1, ESR = 80, causing (ESR / 27) % 3 = 2 != 0 to misclassify supervisor mode as user mode. Fixed in locore.S (vec_syscall, trap_common), trap.c, and cpu.h (CLKF_USERMODE) using (((esr + 121) / 27) % 3) != 1.

CALL_SYM clobbering R3: locore.S used CALL_SYM .L_st32_c / .L_ld32_c inside trap_common/trap_return, which expands to LA R3, sym and clobbered R3 on every interrupt. Replaced all 42 st32_c and 28 ld32_c calls with PC-relative CALLX. Added #ifdef TRITON5_BUG_IRQ_SKIP_R3 as the positive-control build hook.

IRQ IPL masking & boot stack: triton5_irq now raises ci_cpl = IPL_HIGH across the handler and restores ci_cpl with IE = 0 before trap_return; _start switches SP from reset 200,000 (inside kernel .text) to physical boot_rstack_top before any PUSH.

Test harness: delivery-5a/tests/t5s5a-irq-memmove.js is included (linking real locore.S + NetBSD bcopy.c memmove with periodic IRQ_TIMER and -DTRITON5_BUG_IRQ_SKIP_R3 positive control). Note: the standalone /tmp/irq_mm_test.elf passed earlier in the session, while the freshly written t5s5a-irq-memmove.js wrapper still needs addEventListener: () => {} added to its window VM stub (it threw TypeError: window.addEventListener is not a function on the final turn before the turn limit).

§2 Reproducible build & 1-tryte discrepancy accounted for:

One-tryte discrepancy: uvm_meter.c:270 (CTL_VM, VM_USPACE) had a stale uvm_meter.o built with UPAGES=4 before param.h was raised to UPAGES=8; a clean rebuild eliminates the difference.

Reproducible kernel build: delivery-5a/tools/bin/nbmake-triton5 is now path-relative (no hardcoded /working_dir/... paths) and passes MKREPRO=yes (newvers.sh -R). Two consecutive relinks (rm -f vers.c vers.o netbsd) produced the exact same SHA-256:

kernel/netbsd (7,145,104 bytes; text=6,990,280 data=68,116 bss=86,708): 1417670a4c3b2b71dc0d90cb37bb516405fecb5ee625ab045e7ecce500a0545d

Patch & rebuild script: delivery-5a/netbsd-triton5.patch generated via diff -ruN against clean bd093258 (151 files: 40 MI, 73 MD, 38 userland/tools), paired with delivery-5a/build-kernel.sh. REPORT.md has been updated with the real counts.

Stage-2 machine untouched: delivery-5a/triton5.html SHA-256 remains fc37638ca5bbd2ac2d5461dd3c6a760fe3345712458467c6fa97eea699b7d16c.

Full boot through md0a FFSv1 root mount & start_init():

Fixed tcc5/codegen.js bare-array CompoundLit pointer initialization (all aes_ccm_selftest() vectors pass) and empty struct cpu_disklabel in disklabel.h.

Built host delivery-5a/tools/bin/nbmakefs from upstream usr.sbin/makefs + sys/ufs/ffs + libnbcompat.a.

Cross-built real NetBSD /sbin/init (3.6 MiB, delivery-5a/userland/init) and /bin/sh (7.5 MiB, delivery-5a/userland/sh) and packaged them with /dev/{console,tty,null,zero} and /etc/motd into a 12.5 MiB FFSv1 image (delivery-5a/userland/root-min.ffs).

Enabled MEMORY_DISK_DYNAMIC (md_root_setconf) so boot-netbsd.js loads --ramdisk at physical frame 7022 (raw RAM 15,356,021, above the Stage-2 MMIO framebuffer) within TritonWASM's 64 MiB cap (DEFAULT_RAM_SIZE = 29,500,000).

Added vmcmd_triton5_text() in machdep.c (with pmap_extract/uvm_fault hoisted to once per 2,187-tryte page) and fixed the missing break; in ELF32_MACHDEP_ID_CASES.

Measured boot result: NetBSD 11 boots with zero panics through autoconf, mounts root on md0a dumps on md0b, opens /sbin/init, accepts its EM_TRITON5 ELF32 header, and enters vmcmd_triton5_text() to load /sbin/init. It hit maxSteps = 600,000,000 (239.7s wall time in WASM) at pc = pool_get+3435 (75460269) while allocating/loading /sbin/init's pages.

Remaining Work for Next Round
Finish /sbin/init → /bin/sh single-user entry: Move the per-tryte unpack loop in vmcmd_triton5_text() into a small triton5_unpack_trytes helper in locore.S (or raise maxSteps) so loading the 1.83M-tryte /sbin/init completes well within the step budget, then debug first userland entry and syscall/console I/O to reach the #  prompt.

Fix & run t5s5a-irq-memmove.js (add addEventListener: () => {} to its window stub) and run Test 1 from triton/ repo root (the final-turn loop ran from work/ instead of the triton/ root, so all 19 scripts exited non-zero looking for relative paths).

Run Tests 4–10 (batched byte-identical Stage-4 programs, ATF libc suite under real NetBSD 11, sh pipelines/fork/exec/signals, kernel edge cases, pure-JS page-table oracle, 7 positive controls, and offline triton5-netbsd.html).

Zip SHA-256: 3c2e50c79e4d0c855750ee06b6dfe6c61a132864d8ab7932ca2b9ef988b453f8 (triton5-stage5a-round5a.4.zip, 213 files, 4.09 MiB).