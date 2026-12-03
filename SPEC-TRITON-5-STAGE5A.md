# Triton 5, stage 5a: NetBSD's own kernel boots on balanced ternary

ConsciousNode SoftWorks. Xinu rules: from-scratch, zero dependencies, no network, works offline. Our code is MIT;
NetBSD's code stays under its own BSD licences. Inline everything, and label every inline (a comment naming where
it came from). Spec by Kehai Interim, for Kham; this is the copy sent.

**Builder: Gemini Neon.** You built stages 1–4, all accepted (stage 4 after rounds 4.1 and 4.2). Read
`audit/triton5/AUDIT-4.md`, `AUDIT-4.1.md` and `AUDIT-4.2.md` first.

This is one big round on purpose. Build in the order below. **If you run out of room, deliver the finished parts
working and tested, and say plainly which parts are missing.** An honest partial delivery is worth far more than a
complete-looking one with hollow parts.

## Where this is going
Stage 4 said: *"The stand-in kernel is scaffolding. The kernel round replaces it, and the same binaries must then
run unchanged."* This is that round's first half.

**5a (this round):** NetBSD's own kernel, built by our tools with NetBSD's own build system, boots on Triton 5 to
**single-user mode** with a RAM-disk root, and runs the stage-4 programs **unchanged**, byte-for-byte the same files.
**5b (later):** a real disk device and driver, more devices, multi-user.

Not this round: disks other than the RAM disk, networking, multi-user, shared libraries, the dynamic linker, SMP.
Don't start them, and don't stub them. TritOS and its desktop are untouched.

## Attached
- `triton-repo.zip`: the Triton repository at the commit named in `MANIFEST.md`, with stage 4 closed.
  - The machine stays **byte-identical**: `audit/triton5/delivery-2/triton5.html` (stage 2).
  - Stage 4's toolchain, libc, sysroot and programs: `audit/triton5/delivery-4-zips/triton5-stage4-round4.2.zip`.
    Its sysroot lacks 11 `machine/` headers that `triton5-stage4-round4.1.zip` has; the 4.2 audit
    (`audit/triton5/AUDIT-4.2.md`) backfilled them from 4.1. Do the same, and say so.
- `netbsd-src-subset-5a.zip`: NetBSD source from the netbsd-11 branch (11.1_STABLE, commit named in `MANIFEST.md`),
  self-contained:
  - all of `sys/` except `sys/external`'s sources: only its `files.*` and `conf/` files are kept, because
    `sys/conf/files` includes them. A minimal kernel shouldn't select those drivers. If yours needs one, say which;
  - `sys/arch/riscv` as the model port only (no other `sys/arch`);
  - `usr.bin/config`, `tools/config`, `usr.sbin/makefs`, `tools/makefs`, `sbin/init`, `bin/sh`;
  - again, for a self-contained tree: `lib/libc`, `lib/csu`, `lib/libutil`, `common`, `include`, `share/mk`,
    `tools/make`, `usr.bin/make`, `tools/compat`.

  Stage 4 was built against 11.1_STABLE too. If this commit differs from stage 4's in a way that matters (headers
  libc was built with, `syscalls.master`), say what and how you handled it.
  **Never change NetBSD's machine-independent code to get around a bug in our tools; fix the tools.** The only
  machine-independent changes allowed are in §3.

## 1. No new hardware
The kernel runs on the stage-2 machine as it is: paging with balanced-3⁷ pages, user and supervisor modes,
compare-and-swap, `SYSCALL`, TLS, wait-for-interrupt, and the devices it already has. Check what it has for a
  periodic timer and a console in the stage-2 machine's code and docs first; NetBSD needs both.
- The root filesystem is **NetBSD's own memory disk**: `md(4)` with the root image in the kernel
  (`MEMORY_DISK_HOOKS`, `MEMORY_DISK_IS_ROOT`, the way NetBSD's install kernels do it), made by `makefs` on the host.
  So **5a needs no new device.** If you find the machine truly lacks something the kernel needs, stop, say exactly
  what and why in REPORT.md, and don't add it.
- Loading the kernel reuses stage 4's boot-loader path (the host writes the kernel image into guest RAM before
  reset, `run-netbsd.js` `loadKernel`; stage 4's audit accepted it as a boot loader). Say so in the report, lift it
  and label it. After reset, the host touches nothing.
- The stage-4 host file bridge is **not** used by the kernel. The page keeps it only for loading test trees into
  the host side of tests, never as the kernel's root.

## 2. The machine-dependent layer: `sys/arch/triton5`
Write it the way a new NetBSD port does, with a `GENERIC`-style kernel config built by `config(1)` and `nbmake`:
- **Start-up (`locore`):** from reset to `main()`, with the initial page tables and the kernel mapped.
- **`pmap`:** NetBSD's MMU layer over Triton's page tables. Kernel and user maps, `pmap_enter`/`remove`/`protect`,
  copy-on-write, referenced/modified bits from the hardware's accessed/dirty bits, TLB shootdown (one CPU).
- **Traps, interrupts and system calls:** page faults into UVM, the timer as `hardclock`, `SYSCALL` into NetBSD's
  syscall dispatch with NetBSD's numbers and error convention (the stage-4 libc stubs already speak it).
- **`copyin`/`copyout`/`copystr`/`fubyte` and friends with fault recovery,** so a bad user pointer is `EFAULT`.
- **Context switching** (`cpu_switchto`, `cpu_lwp_fork`), signals (`sendsig`, `sigreturn` with the stage-4
  `mcontext`), and `setregs` for `execve`.
- **Console** on the existing console port, as a NetBSD `cn` device and a tty, so `sh` gets a terminal.
- **`autoconf`, `cpu_startup`, `consinit`, clock setup,** and whatever else the MD layer needs. List each file in
  `NETBSD-CHANGES.md`.

## 3. The page-size question, in the kernel
Stage 4 met NetBSD's power-of-two page assumptions in libc. The kernel meets them all: the studio's rough count is
about 391 in machine-independent code. This is the round's real research question, so treat it as one.
- **Inventory first:** before changing anything, a script under `tests/` lists every power-of-two page assumption
  in the machine-independent sources this kernel compiles (`PAGE_SHIFT`, `PAGE_MASK`, `trunc_page`, `round_page`,
  `atop`/`ptoa`, shifts and masks on page-sized values, bitmaps indexed by page). Commit the list with its count
  before fixing. **Measured:** how many are actually compiled into this kernel.
- **Choose an approach and say why:** for example, defining the page macros by division in the MD `param.h` so most
  machine-independent code is untouched, and changing only what can't be reached that way. Every machine-independent
  change is listed in `NETBSD-CHANGES.md` with the file, the line, and why.
- **Never** fake a power-of-two page (no 2,048-tryte pages inside a 2,187 page). If a part of the kernel can't work
  with 3⁷ pages without large changes, say so and leave it out of the config if NetBSD allows, with the reason.

## 4. Boot to single-user
- The kernel prints NetBSD's normal boot messages on the console, mounts the RAM-disk root, and starts `init`,
  which drops to a single-user `sh`.
- The RAM disk holds `/sbin/init`, `/bin/sh` and **the stage-4 program files, byte-identical** (same hashes as
  `stage4.2-delivered/`), plus some text files.
- In `triton5-netbsd.html` (still one file, offline from `file://`), you type at `sh` and see output, with the
  boot log above it.

## 5. Tests (numbered; each writes a line to `results.jsonl` with code and input hashes)
1. **The machine is untouched:** the stage-2 machine inside the page matches its hash at load, and the stage-1/2
   suites still pass.
2. **The build:** `config` and `nbmake` build the kernel from NetBSD's tree with our tools and no manual steps; the log
   is kept. The kernel ELF passes stage 4's independent ELF reader (relocations recomputed).
3. **Boot:** to the `sh` prompt, with the boot log saved. Count the steps and the page faults.
4. **Same binaries, same answers:** every stage-4 program, byte-identical files, run under the real kernel on the
   stage-4 differential inputs. Outputs and exit statuses must match the stage-4 host-native results byte for byte.
5. **NetBSD's libc tests again:** every ATF case from stage 4, now under the real kernel. Report each case and
   compare with the stage-4 results. Any case that changes, either way, is listed with the reason.
6. **Processes:** `sh` runs pipelines and scripts (`fork`, `execve`, `wait`, pipes, redirection); signals kill and
   stop; `exit` statuses come back right.
7. **The kernel's edges:** bad pointers get `EFAULT` through every copy routine; user access to kernel memory kills the
   program with the right signal; `mmap` and `sbrk` at odd lengths and offsets across 2,187-tryte pages; new memory
   is zeroed; copy-on-write after `fork` really copies (write in the child, read in the parent).
8. **An independent page-table oracle:** a pure JS model under `tests/` of Triton's page-table format and NetBSD's
   expected mappings, written separately from `pmap`. After seeded sequences of `mmap`, `mprotect`, `munmap`,
   `fork` and `exit`, the test harness snapshots machine memory (the page itself never reads guest memory) and the
   oracle checks every mapping, permission and dirty/accessed bit. Independence checked mechanically, as in stage 4.
9. **Positive controls (each must be caught):**
   - `trunc_page` written as a mask with 2186 (power-of-two style);
   - `pmap_enter` mapping one page short;
   - `copyout` without fault recovery;
   - `cpu_switchto` that doesn't save one callee-saved register;
   - copy-on-write that shares the page after `fork`;
   - a lost timer interrupt (the clock must notice);
   - `AT_PAGESZ` passed as 4096.

   Each one is a switch in the real code path, and the report shows each failing its named test.
10. **Real browser:** the page loads from `file://` with 0 console errors, boots, and you can run commands at `sh`.
    Say how you tested.

## Measurements (instruments, not verdicts)
Boot time in steps, page faults by kind, TLB hit rate, table walks, and the count of page-size changes by subsystem.
Don't summarize them into a judgment; the studio reads them.

## Forbidden
- Any change to the stage-2 machine, or a new device (see §1).
- Faking a power-of-two page, or translating 3⁷ pages to another size.
- Changing NetBSD's machine-independent code except as §3 allows, each change listed.
- Running program or kernel logic on the host. The host stores files and shows the console, nothing else.
- Precomputed boot logs, outputs or memory images; branching on test names, file hashes or inputs.
- Changing harnesses, accessors or console paths to make a check pass.

## Report
- What was built and how each claim was verified. Don't describe anything as working unless a test exercises it.
  Mark every number as measured.
- Per section (§1–§5), what's done, partial and missing.

If a requirement can't be met, or conflicts with another, say so in REPORT.md and leave it failing. Never change
emulator or VM accessors, I/O, consoles, test harnesses, or the auditor's scripts to make a check pass. An emulator
must never read or write a guest's private memory.
