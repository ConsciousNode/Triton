# Triton 5, stage 4: NetBSD's own libc and programs, built by our tools, running on balanced ternary

ConsciousNode SoftWorks. Xinu rules: from-scratch, zero dependencies, no network, works offline. Our code is MIT;
NetBSD's code stays under its own BSD licences. Inline everything, and label every inline (a comment naming where
it came from). Spec by Kehai Interim, for Kham; this is the copy sent.

**Builder: Gemini Neon.** You built Triton 5 stages 1, 2 and 3 (tcc5), and all were accepted, stage 3 after
rounds 3.1 and 3.2. Read `audit/triton5/AUDIT-3.md`, `AUDIT-3.1.md` and `AUDIT-3.2.md` before you start: the
probe results there are your starting list for §3.

This is one big round on purpose. Build in the order below: each part stands on the ones before it. **If you run
out of room, deliver the finished parts working and tested, and say plainly which parts are missing.** An honest
partial delivery is worth far more than a complete-looking one with hollow parts.

## Where this is going
The studio is porting **NetBSD natively to Triton**: NetBSD's own kernel and userland, compiled for Triton's own
instruction set, running as the machine's operating system. Stages 1 and 2 built what the kernel needs from the
machine (paging, user and supervisor modes, compare-and-swap, `SYSCALL`, TLS). Stage 3 built our own C compiler.

This round brings the first real NetBSD code to Triton:
1. a toolchain NetBSD's own build system can drive;
2. **NetBSD's own libc**, ported (we write only the machine-dependent layer);
3. a handful of **NetBSD's own programs**, from unmodified source;
4. a small **stand-in kernel** so those programs can run before NetBSD's kernel is ported.

The stand-in kernel is scaffolding. The kernel round replaces it, and the same binaries must then run unchanged.
That's the point of making them speak NetBSD's real system call interface from day one.

Not this round: NetBSD's kernel, shared libraries and the dynamic linker, the MMU card. Don't start them, and don't
stub them. TritOS and its desktop are untouched.

## Attached
- `triton-repo.zip`: the Triton repository at the commit named in `MANIFEST.md`, with stage 3.2 accepted.
  - The machine is `audit/triton5/delivery-2/triton5.html` (stage 2). It stays **byte-identical**.
  - tcc5 is in `audit/triton5/delivery-3.2/`.
- `netbsd-src-subset.zip`: NetBSD source at the tag named in `MANIFEST.md` (the netbsd-11 release branch), only
  the directories this round needs:
  - `lib/libc`, `lib/csu`, `common/lib/libc` and `include`;
  - `sys/sys` and the other headers libc includes, and `sys/kern/syscalls.master`;
  - one existing port's machine directories, as a model only;
  - `share/mk` and `tools/make` (`nbmake`);
  - `tools/compat`;
  - the programs in §5;
  - `tests/lib/libc` and `external/bsd/atf`.

  NetBSD's licence files are included. NetBSD's code is the thing being ported: read it, build it and run it.
  **Never change NetBSD's machine-independent code to get around a bug in our tools; fix the tools.** The only
  changes allowed are those listed in §4.

## 1. ELF for Triton
NetBSD's build, loaders and tools all expect ELF, so tcc5 moves from `.t5o`/`.t5x` to ELF.
- **ELF32, little-endian, one file byte per tryte** (ABI-5 already stores one C byte per tryte, so an ELF file's
  bytes load one per tryte, values 0..255).
- **`e_machine`:** pick an unused value, mark it as unregistered in `ABI-5.md`, and put it in one header
  (`elf_machdep.h`) so it can change later.
- **Relocations:** define the `R_TRITON5_*` relocation types, carrying over the 8 that `.t5o` has and adding what
  ELF and TLS need. Use `RELA`. Document every relocation's calculation in `ABI-5.md`.
- **Program headers and pages:** pages are balanced-3⁷ (2,187 trytes, `DECISION-PAGE-SIZE.md`). But the ELF spec
  says `p_align` is a power of two. This is a real conflict, and the first of many the port will meet (the studio
  counts about 391 power-of-two assumptions in NetBSD's machine-independent code). Decide how Triton ELF records
  segment alignment, write down why, and make the loader and linker agree. Don't hide it.
- **Thread-local storage:** NetBSD's libc uses `__thread`. Define a TLS model on Triton 5's TLS register
  (`SPR_TLS`, read by `RDTLS`): local-exec and initial-exec at least, with `PT_TLS`.
- `.t5o` and `.t5x` can stay readable for old tests, or go. Say which.

## 2. The tools, under the names NetBSD's build calls them
NetBSD names cross tools by target, like `riscv64--netbsd-gcc`. Use the target **`triton5--netbsd`**. All of these
are Node CLIs written in JavaScript; nothing is borrowed:
- **`triton5--netbsd-gcc`**: the tcc5 driver, taking the GCC-style flags NetBSD's makefiles really pass:
  - `-c -S -E -o -I -isystem -iquote -D -U -include -nostdinc -nostdlib -ffreestanding -fno-builtin -std=…`;
  - `-M -MD -MMD -MF -MT -MP` dependency files;
  - `-x c` and `-x assembler-with-cpp`, `-Wl,…`, `-Wa,…` and `@file` response files.

  Optimisation, debug and warning flags (`-O*`, `-g`, `-W*`, `-f*`) are accepted. Say what each does here, even if
  it's nothing; DWARF isn't required. An unknown flag is an error, not silently dropped.
- **`-as`, `-ld`, `-ar`, `-ranlib`, `-nm`, `-objcopy`, `-strip`, `-size`, `-objdump`** (with `-d` disassembly).
  - `ld` reads the linker-script commands NetBSD uses: `ENTRY`, `SECTIONS` with wildcards and `KEEP`, `.` and
    `ALIGN`, `PROVIDE`, `/DISCARD/`, symbol assignments.
  - `ar` makes archives with a symbol index.
  - `objcopy` does `-O binary`, `-j` and `-R`.
- **The GNU-isms NetBSD's headers and libc lean on:**
  - asm symbol renaming (`int stat(...) __asm("__stat50")`, which `__RENAME` uses for versioned system calls);
  - `.weak`, `.set` and `.symver`-free aliases (for `__weak_alias` and `__strong_alias`);
  - `.ident` (`__RCSID`), `.gnu.warning` sections (`__warn_references`);
  - `__attribute__((visibility))`, `__builtin_va_*`, `__thread`;
  - every `__builtin_*` libc calls.

  Find them by building libc. List each one and its test.

## 3. Pay the compiler's debts
From the stage 3.x audits:
- **K&R-style function definitions** (old BSD code still has some).
- **Builtins and library calls tcc5 leaves undefined** (78 link errors in the audit's probe). Each becomes either a
  real builtin or a documented library call that the runtime or libc provides.
- **Unknown attributes that change a type or layout are errors** (for example `vector_size`). Ones that don't may be
  warnings.
- Everything libc's build exposes. A compiler bug found while building NetBSD is fixed in tcc5, with a minimal test
  added to the suite.

## 4. NetBSD's libc on Triton
Add a machine called **`triton5`** to NetBSD the way a new port does. **These are the only changes allowed to
NetBSD's tree**, each listed in `NETBSD-CHANGES.md` with one line on why:
- **New machine-dependent files:**
  - `sys/arch/triton5/include/` (`types.h`, `int_types.h`, `ansi.h`, `limits.h`, `float.h`, `param.h` with
    `PAGE_SIZE` 2187, `setjmp.h`, `signal.h`, `mcontext.h`, `elf_machdep.h`, `cdefs.h` and whatever else libc
    includes);
  - `lib/libc/arch/triton5/` (`SYS.h`, the system call stubs and error path, `setjmp`/`longjmp`/`sigsetjmp`,
    `_lwp_getprivate` with `RDTLS`, the `gen/` and `sys/` machine bits);
  - `lib/csu/arch/triton5/` (program start-up);
  - the atomic operations on Triton's compare-and-swap.
- **Floating point:** ABI-5 is soft-float. Build libc with NetBSD's own `softfloat`, and say how it joins tcc5's
  runtime (one implementation in the end, not two that might disagree).
- **The build glue:** add `triton5` to `share/mk` (machine lists, `MACHINE_ARCH`, toolchain names), the smallest
  change that works.
- **Machine-independent code:** a change is allowed only where it hard-codes an assumption Triton can't meet,
  such as a power-of-two page. Each one is listed with the line it changes and why.

**Build libc with NetBSD's own build system:**
- build `nbmake` on the host from `tools/make`;
- run it with `MACHINE=triton5`, NetBSD's `share/mk` and our tools;
- produce `libc.a`, static only (`MKPIC=no`). Shared libraries come with the dynamic linker in a later round.

## 5. NetBSD's programs, and a stand-in kernel to run them
**The programs,** from NetBSD's source, unmodified, each built with nbmake and linked statically against our libc:
- `bin/`: `echo`, `cat`, `ls`, `pwd`, `mkdir`, `rmdir`, `rm`, `cp`, `mv`, `test`, `expr`;
- `usr.bin/`: `wc`, `head`, `tail`, `sort`, `tr`, `cut`, `uniq`, `printf`, `cksum`, `basename`, `dirname`, `env`.

**Stretch:** `bin/sh`. It needs a new process for each command. If the stand-in kernel gets `vfork` plus `execve`,
`sh` runs scripts. If not, say so.

**The stand-in kernel** (name it). It is a small kernel written in C and Triton assembly, built by our tools,
running on the machine in supervisor mode. It must:
- take the machine from reset;
- load one statically linked NetBSD ELF program;
- set up its user-mode address space with paging on (balanced-3⁷ pages);
- build the initial stack the way NetBSD's ELF ABI does: `argc`, `argv`, `envp` and the auxiliary vector
  (`AT_PAGESZ` = 2187, `AT_PHDR`, `AT_ENTRY`, and so on), plus `ps_strings`;
- drop to user mode.

When the program executes `SYSCALL`, the stand-in kernel handles **NetBSD's real system calls, by NetBSD's real
numbers and struct layouts** (`sys/kern/syscalls.master`). That means the versioned ones (`__stat50`,
`__getdents30`, `__clock_gettime50`, …), `mmap`, `munmap` and `mprotect` for `malloc`, `__sysctl` for what libc
asks at start-up, `_lwp_self`, `_lwp_getprivate`/`_lwp_setprivate`, `ioctl` for `isatty`, signals as far as the
programs need, `exit`, and the file calls. Implement what the programs and the tests need, and list every system
call with its number and test. Anything else returns `ENOSYS`.
- **A bad pointer from the program gets `EFAULT`, never a host crash.** A user program touching supervisor memory
  faults, and the stand-in kernel kills it with the right signal and status.

**Files come from the host through one new device.** The stand-in kernel needs storage, and the machine has none
that holds a NetBSD file tree. So add **one documented device**, the host file bridge:
- MMIO registers, and requests by DMA to addresses the stand-in kernel gives it: open, read, write, stat, readdir,
  and so on, on an in-page file tree;
- the host side may touch guest memory **only** at the DMA addresses the kernel names in a request.

This device is the only machine change allowed. It lives in a new page that embeds the stage-2 machine
byte-for-byte (verified by hash at load) plus the device, and it's listed in REPORT and LIFTS:
- **`triton5-netbsd.html`**: one file, works offline from `file://`. It holds a file tree with the programs and
  some text files. You can type a command line, it runs, and you see the output.
- a Node runner for the tests.

The host must never run a program's logic itself (no `ls` in JavaScript). It stores files, nothing else.

## 6. Tests (numbered; each writes a line to `results.jsonl` with code and input hashes)
1. **ELF, against an independent reader:** an ELF reader written separately under `tests/`, from the ELF
   specification and `ABI-5.md`. Independence is checked mechanically: shared identifiers and syntax-tree shape.
   - It reads every object, archive and executable the build makes. It recomputes every relocation and checks the
     linked result.
   - On any mismatch, the test fails.
2. **The toolchain drives NetBSD's build:** nbmake builds `libc.a`, `crt0` and every program in §5 with no manual
   steps. The log is kept.
3. **NetBSD's own libc tests:** build ATF and the tests in `tests/lib/libc` with our tools, and run them on Triton
   under the stand-in kernel.
   - Run each test program's cases directly, the way ATF allows (`-l` to list, then one case at a time). The
     runners `kyua` and `atf-run` are C++ and out of scope.
   - Report every test case as passed, failed or skipped, with the reason. Change no test.
   - A test that needs something out of scope (threads, networking, shared libraries) is listed as such, not
     hidden.
4. **Differential, the programs against the host:** build the same NetBSD program sources natively with the
   host's C compiler (using `tools/compat` where needed). Run both on seeded inputs and file trees. Outputs and exit
   statuses must match byte for byte. Fix file times and sizes in the tree so `ls -l` can be compared.
   - If a program won't build natively even with `tools/compat`, say which and why. Check it instead against
     expected outputs written by hand from its manual page, never by running our build.
5. **Floating point through libc:** `printf` and `strtod` on edge cases and 100,000 seeded doubles each match the
   host bit for bit, both ways.
6. **The stand-in kernel:**
   - bad pointers get `EFAULT`;
   - user access to supervisor memory faults;
   - `mmap`'d memory starts zeroed;
   - the auxiliary vector reads back what the spec says;
   - every system call in the list has a test.
7. **The file bridge stays in its lane:** a guard pattern across guest memory proves the host wrote nowhere except
   the DMA buffers named in requests.
8. **Positive controls (each must be caught):**
   - `__RENAME` ignored, so `stat` calls the old system call number;
   - a TLS offset off by one word;
   - `setjmp` that doesn't save one callee-saved register;
   - a relocation addend applied with the wrong sign;
   - a linker `ALIGN` that rounds down;
   - a stand-in kernel that copies one byte too many on `read`;
   - `AT_PAGESZ` passed as 4096.
9. **Nothing old breaks:**
   - every `t5-*` suite, the tcc5 suites and the stage-3 differential and floating-point tests still pass (on ELF
     now);
   - `triton5.html` is byte-identical to stage 2;
   - TritOS Desktop still boots.
10. **Real browser:** `triton5-netbsd.html`, opened from disk, runs `ls -l`, `cat file`, `sort file` and `wc file`
    (and `sh` scripts, if you got there) with 0 console errors. Say how you tested.

The studio will also rerun independent probes of its own after delivery, as in stage 3.

## Forbidden
- **Third-party toolchain code:** GCC, binutils, LLVM, TCC and every other compiler, assembler or linker are off
  limits as sources. NetBSD's own toolchain sources (in `external/`, `gnu/`, `tools/`) are off limits too, except
  `tools/make` and `tools/compat`, which are built only on the host as NetBSD intends.
- **Editing NetBSD's code beyond §4,** or changing its tests.
- **Precomputed outputs.** No test-shaped special cases, and no branching on test names, file names or inputs.
- **A host that runs program logic,** or touches guest memory except at the DMA addresses the stand-in kernel names.
- **Any change to the machine** except the file bridge device, in the new page only.
- **Changing existing tests, harnesses, accessors or console paths** to make a check pass.

## Report
- State what was built and how each claim was verified. Don't describe anything as working unless a test exercises
  it. Mark every number as measured.
- List, per part (§1–§5), what's done, what's partial and what's missing.
- Give the libc test table in full, and every change to NetBSD's tree.

If a requirement can't be met, or conflicts with another, say so in REPORT-5.md and leave it failing. Never change
emulator or VM accessors, I/O, consoles, test harnesses, or the auditor's scripts to make a check pass. An emulator
must never read or write a guest's private memory.
