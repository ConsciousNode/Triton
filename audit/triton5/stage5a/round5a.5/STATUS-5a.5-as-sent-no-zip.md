Round 5a.5 completed §1, §2, §3, §4, Test 1 (15/15), and achieved first real userland entry into /sbin/init (init: exec entry=0x88b sp=0x88ab54 psstr=0x88aff0), hitting the turn limit before the final zip could be written (a transient uVM reset during the boot run cleared /tmp/netbsd-orig, causing the final diff -ruN + build-kernel.sh + zip step on the last turn to exit early). All modified sources, tools, scripts, and tests remain intact in the workspace and are ready to be diffed and zipped immediately in the next turn.

Completed & Verified in Round 5a.5
§1. Reproducible kernel from any directory:

Added -fmacro-prefix-map=OLD=NEW, -ffile-prefix-map=OLD=NEW, and -Wp,-iremap,OLD:NEW handling in tools/toolchain-cli.js and tcc5/preproc.js for __FILE__ and __BASE_FILE__.

Updated build-kernel.sh to drop the unnecessary depend (mkdep) step and build with MKREPRO=yes.

Verified across two different directory paths:

/tmp/repro-alpha/TRITON5/netbsd: b257479261669b199ddeadf8b604bcf096f15fbdab7e422bd42824942820baf1

/tmp/repro-beta-longer-path/TRITON5/netbsd: b257479261669b199ddeadf8b604bcf096f15fbdab7e422bd42824942820baf1

Result: Byte-identical (EXACT_MATCH, zero differing bytes).

§2. Real IRQ / memmove all-register preservation test + positive control:

Rewrote delivery-5a/tests/t5s5a-irq-memmove.js using real Triton 5 ISA (LI, OUT R0, 0, OUT R0, 9, MTSPR), NetBSD's real locore.S and common/lib/libc/string/bcopy.c (memmove), and -nostdinc headers from NETBSD_SRC (no external sysroot required).

Verifies all 9 architectural GPRs (R0..R8) held constant across repeated periodic timer IRQs (period = 5000), then runs overlapping forward & backward NetBSD memmove() calls while checking callee-saved registers (R4..R7), R8 (CSP), buffer contents, and IRQ count.

Measured output:

Normal build: {"out":"ALLREGS:PASS irqs=38\nMEMMOVE:PASS irqs=842","steps":9447901,"halted":1,"ecause":7}
Positive control (TRITON5_BUG_IRQ_SKIP_R3): {"out":"FAIL:ALLREGS:REG=R3 irqs=19","steps":271750,"halted":1,"ecause":7}
IRQ-memmove test: normal=PASS, positive_control_caught_R3=PASS
Positive control fails cleanly on the register check naming R3 (halted: 1, no crash or hang).

§3. Reproducible userland build (build-userland.sh):

Added delivery-5a/build-userland.sh and delivery-5a/userland-support/ to build host nbmakefs (from upstream tools/compat, usr.sbin/makefs, sys/ufs/ffs), /sbin/init, /bin/sh, and root-min.ffs (-T 1700000000) from the clean NetBSD tree + patch + Stage-4 sysroot.

Verified across two different directory paths (ul-alpha vs ul-beta-longer-path, 4/4 EXACT MATCH):

nbmakefs: 96f66853d7166620821ec4888919d0a8b80305206de25c995a8d0bac64cdd72e

init: 2d908e4882aaeab466c6ab53922f0372310a596badc73809829e276e9c76cf4f

sh: 1d8a2041b7f4fd3e76f1ef13fe4681a2c3aee34f90088e41e6b22c8dee2c7f5e

root-min.ffs: d17f5109a5da1e823a6e9da6765e48423dca358c3fd0e2b0ca38654322b2df58

§4. Tidy-ups & Test 1 (15/15 PASS):

Removed stale top-level delivery-5a/netbsd and delivery-5a/boot-trace-latest.log; fixed the DEFAULT_RAM_SIZE comment in runtime/boot-netbsd.js.

Added init: loading .text, init: loaded .text, and init: exec entry=... sp=... psstr=... console output in MD machdep.c.

Test 1 (all 15 Stage-1/2 suites against byte-identical Stage-2 triton5.html, SHA-256 fc37638c...): 15/15 PASS, including full t5-01-compat (12/12 T3 suites, 4/4 T4 suites, 50 diff programs, TritOS Desktop 2.0.1 hash 0x575c333, 7/7 d20 suites).

§5. Boot Progress: Real Userland Entry into /sbin/init:

Fixed 5 real non-power-of-two / MD bugs:

tritonclock.c: raised timer period to 500,000 steps and masked 27-trit counter to 0x0fffffffU (tc_frequency = 50000000U), eliminating timecounter-backwards warnings and cutting boot time ~2x.

sys/lib/libkern/arch/triton5/{memcpy.S,memset.S} + locore.S triton5_unpack_trytes: fast MD unrolled string/unpack routines.

sys/miscfs/genfs/genfs_io.c: fixed startoffset = trunc_page(trunc_blk(origoffset)), fixed round_page(memeof - origoffset) / PAGE_SIZE & holepages, and added sub-sector bounce I/O for gcd(PAGE_SIZE=2187, DEV_BSIZE=512) == 1.

sys/uvm/uvm_readahead.c + sys/uvm/uvm_pager.c: fixed infinite readahead loop at 64 KiB (bytelen = 65536 - 29*2187 = 2113 < PAGE_SIZE => npages=0) and added a +4 page margin to uvm_aio_aiodone pgs[].

sys/arch/triton5/include/vmparam.h: aligned MAXTSIZ, MAXDSIZ, MAXSSIZ, DFLDSIZ, DFLSSIZ to exact multiples of 2,187 and defined USRSTACK32/MAXSSIZ32, eliminating the exec_setup_stack 1-page overlap ENOMEM.

Measured boot milestone: NetBSD 11 boots cleanly through autoconf, mounts root on md0a dumps on md0b, loads all 1,836,552 trytes of /sbin/init, calls setregs() (init: exec entry=0x88b sp=0x88ab54 psstr=0x88aff0), and executes real userland /sbin/init (crt0.S → _libc_init) up to __sysctl+4 (0x88ae5, machine PC 558752), where it hits ILLEGAL_OP (op=-14) before the first syscall dispatches.

Remaining Work for Next Round
Package & verify the Round 5a.5 zip: Re-extract /tmp/netbsd-orig from the attached netbsd-src-subset-5a.zip + netbsd-src-supplement-5a.zip, regenerate netbsd-triton5.patch, re-verify cross-directory kernel reproducibility on the updated patch, zip delivery-5a/ with preserved +x permissions, and verify t5s5a-irq-memmove.js from a clean unzip.

Debug /sbin/init → /bin/sh #  prompt: Root-cause why /sbin/init at 0x88ae1..0x88ae5 (__sysctl) decoded op=-14 instead of SYSCALL 202 / JNZX +2 (inspecting the loaded trytes at 0x88ae1 vs genfs_io.c sub-sector bounce / vmcmd_triton5_text), then finish syscalls and console I/O to reach the #  prompt.

Run Tests 4–10: Batched byte-identical Stage-4 programs, ATF libc suite under real NetBSD 11, sh pipelines/fork/exec/signals, kernel edge cases, pure-JS page-table oracle, 7 positive controls, and offline triton5-netbsd.html.