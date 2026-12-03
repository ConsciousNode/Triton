'use strict';
/**
 * Triton 5.0 Stage 4 — Tests 6, 7, and 8B (Stand-In Kernel, DMA Guard Readback,
 * Real Kernel/Runtime Positive Controls)
 * ConsciousNode SoftWorks — MIT License
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { runNetbsdProgram } = require('../kernel/run-netbsd');

const ROOT = path.resolve(__dirname, '../..');
const GCC = path.join(ROOT, 'delivery-4/tools/bin/triton5--netbsd-gcc');
const TMP = path.join(ROOT, 'work/tmp-tests/t678');
fs.mkdirSync(TMP, { recursive: true });

function compileGuest(name, cSrc, extraObjs = []) {
  const cFile = path.join(TMP, name + '.c');
  const elfFile = path.join(TMP, name + '.elf');
  fs.writeFileSync(cFile, cSrc);
  execFileSync(GCC, ['-O2', '-static', cFile, ...extraObjs, '-o', elfFile], { stdio: 'pipe' });
  return elfFile;
}

// =========================================================================
// Test 6A: Comprehensive Syscall, EFAULT, mmap zeroing, AT_PAGESZ=2187
// =========================================================================
const kernProbeSrc = `
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <unistd.h>
#include <fcntl.h>
#include <errno.h>
#include <signal.h>
#include <setjmp.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/mman.h>
#include <sys/time.h>
#include <sys/sysctl.h>
#include <sys/resource.h>
#include <sys/uio.h>
#include <sys/ioctl.h>
#include <time.h>
#include <dirent.h>
#include <lwp.h>
#include <dlfcn.h>
#include <sys/exec_elf.h>

static int check(const char *name, int cond) {
  if (!cond) { printf("FAIL:%s\\n", name); return 1; }
  printf("OK:%s\\n", name);
  return 0;
}

int main(void) {
  int fails = 0;

  /* 1. Page size via sysconf, auxv AT_PAGESZ, and sysctl HW_PAGESIZE */
  fails += check("sysconf_pagesize_2187", sysconf(_SC_PAGESIZE) == 2187);
  const Aux32Info *aux = (const Aux32Info *)_dlauxinfo();
  uint32_t aux_pagesz = 0;
  if (aux) {
    for (int i = 0; aux[i].a_type != AT_NULL && i < 32; i++) {
      if (aux[i].a_type == AT_PAGESZ) aux_pagesz = aux[i].a_v;
    }
  }
  fails += check("auxv_at_pagesz_2187", aux_pagesz == 2187);

  int mib[2] = { CTL_HW, HW_PAGESIZE };
  int sc_pg = 0; size_t sc_len = sizeof(sc_pg);
  fails += check("sysctl_hw_pagesize_2187", sysctl(mib, 2, &sc_pg, &sc_len, NULL, 0) == 0 && sc_pg == 2187);

  /* 2. EFAULT on bad pointers */
  errno = 0;
  fails += check("efault_write_null", write(1, (const void *)0, 4) == -1 && errno == EFAULT);
  errno = 0;
  fails += check("efault_read_kernel_va", read(0, (void *)0x00A6DAD8, 4) == -1 && errno == EFAULT);
  struct stat st;
  errno = 0;
  fails += check("efault_stat_null", stat((const char *)0, &st) == -1 && errno == EFAULT);

  /* 3. mmap zeroed + mprotect + munmap + brk/sbrk */
  unsigned char *mp = (unsigned char *)mmap(NULL, 4374, PROT_READ | PROT_WRITE, MAP_ANON | MAP_PRIVATE, -1, 0);
  int all_zero = (mp != MAP_FAILED);
  if (all_zero) {
    for (int i = 0; i < 4374; i++) { if (mp[i] != 0) { all_zero = 0; break; } }
    mp[0] = 0x5A; mp[4373] = 0xA5;
    all_zero = all_zero && (mp[0] == 0x5A && mp[4373] == 0xA5);
    fails += check("mprotect_ok", mprotect(mp, 4374, PROT_READ) == 0);
    fails += check("munmap_ok", munmap(mp, 4374) == 0);
  }
  fails += check("mmap_zeroed_and_rw", all_zero);

  /* 4. File/dir syscalls: open, write, writev, lseek, read, pread, pwrite, ftruncate,
   *    stat, lstat, fstat, fstatat, chmod, access, dup, dup2, fcntl, ioctl,
   *    statvfs, fstatvfs, mkdir, chdir, fchdir, getcwd, opendir/readdir(getdents),
   *    rename, rmdir, unlink, unlinkat, readlink, umask */
  mode_t old_um = umask(022);
  fails += check("umask_ok", umask(old_um) == 022);

  int fd = open("/tmp/ktest.dat", O_CREAT | O_RDWR | O_TRUNC, 0644);
  fails += check("open_create", fd >= 0);
  const char *msg = "Triton5-NetBSD!";
  fails += check("write_file", write(fd, msg, 15) == 15);
  fails += check("lseek_zero", lseek(fd, 0, SEEK_SET) == 0);
  char buf[32]; memset(buf, 0, sizeof(buf));
  fails += check("read_file_exact", read(fd, buf, 15) == 15 && memcmp(buf, msg, 15) == 0);
  char pbuf[8]; memset(pbuf, 0, sizeof(pbuf));
  errno = 0; fails += check("pread_enosys", pread(fd, pbuf, 7, 8) == -1 && errno == ENOSYS);
  errno = 0; fails += check("pwrite_enosys", pwrite(fd, "5", 1, 6) == -1 && errno == ENOSYS);
  struct stat fst;
  fails += check("fstat_size_15", fstat(fd, &fst) == 0 && fst.st_size == 15);
  struct statvfs sv;
  fails += check("fstatvfs_2187", fstatvfs(fd, &sv) == 0 && sv.f_bsize == 2187);
  fails += check("statvfs_2187", statvfs("/tmp", &sv) == 0 && sv.f_bsize == 2187);
  fails += check("ftruncate_ok", ftruncate(fd, 15) == 0);
  errno = 0; fails += check("dup_enosys", dup(fd) == -1 && errno == ENOSYS);
  errno = 0; fails += check("dup2_enosys", dup2(fd, 10) == -1 && errno == ENOSYS);
  fails += check("fcntl_getfl", fcntl(fd, F_GETFL) >= 0);
  close(fd);

  struct iovec iov[2];
  iov[0].iov_base = (void *)"A"; iov[0].iov_len = 1;
  iov[1].iov_base = (void *)"B"; iov[1].iov_len = 1;
  int wfd = open("/tmp/kwv.dat", O_CREAT | O_RDWR | O_TRUNC, 0644);
  fails += check("writev_ok", wfd >= 0 && writev(wfd, iov, 2) == 2);
  close(wfd);
  fails += check("unlinkat_ok", unlinkat(AT_FDCWD, "/tmp/kwv.dat", 0) == 0);

  fails += check("chmod_ok", chmod("/tmp/ktest.dat", 0600) == 0);
  fails += check("access_ok", access("/tmp/ktest.dat", R_OK) == 0);
  fails += check("lstat_ok", lstat("/tmp/ktest.dat", &st) == 0 && st.st_size == 15);
  fails += check("fstatat_ok", fstatat(AT_FDCWD, "/tmp/ktest.dat", &st, 0) == 0 && st.st_size == 15);
  fails += check("rename_file", rename("/tmp/ktest.dat", "/tmp/ktest2.dat") == 0);
  fails += check("stat_renamed", stat("/tmp/ktest2.dat", &st) == 0 && st.st_size == 15);

  fails += check("mkdir_sub", mkdir("/tmp/ksub", 0755) == 0);
  fails += check("chdir_sub", chdir("/tmp/ksub") == 0);
  char cwdbuf[64];
  fails += check("getcwd_sub", getcwd(cwdbuf, sizeof(cwdbuf)) != NULL && strcmp(cwdbuf, "/tmp/ksub") == 0);
  int dfd = open("/tmp", O_RDONLY);
  fails += check("fchdir_tmp", dfd >= 0 && fchdir(dfd) == 0);
  close(dfd);
  DIR *dp = opendir("/tmp");
  int saw_ktest2 = 0;
  if (dp) {
    struct dirent *de;
    while ((de = readdir(dp)) != NULL) {
      if (strcmp(de->d_name, "ktest2.dat") == 0) saw_ktest2 = 1;
    }
    closedir(dp);
  }
  fails += check("opendir_readdir_getdents", saw_ktest2);
  fails += check("rmdir_sub", rmdir("/tmp/ksub") == 0);
  fails += check("unlink_file", unlink("/tmp/ktest2.dat") == 0);
  errno = 0;
  fails += check("readlink_enosys", readlink("/tmp/no_such_link", cwdbuf, sizeof(cwdbuf)) == -1 && (errno == ENOSYS || errno == ENOENT));
  errno = 0;
  fails += check("ioctl_enotty", ioctl(1, TIOCGWINSZ, cwdbuf) == -1 && errno == ENOTTY);

  /* 5. Process/time/rlimit/signal/TLS/setjmp syscalls */
  fails += check("ids_ok", getpid() > 0 && getppid() >= 0 && getuid() == 0 && geteuid() == 0 && getgid() == 0 && getegid() == 0 && issetugid() == 0 && _lwp_self() > 0);
  struct rlimit rl;
  fails += check("rlimit_ok", getrlimit(RLIMIT_DATA, &rl) == 0 && rl.rlim_cur > 0 && setrlimit(RLIMIT_DATA, &rl) == 0);
  sigset_t ss; sigemptyset(&ss);
  fails += check("sigprocmask_ok", sigprocmask(SIG_SETMASK, &ss, NULL) == 0);
  struct sigaction sa; memset(&sa, 0, sizeof(sa)); sa.sa_handler = SIG_DFL;
  fails += check("sigaction_ok", sigaction(SIGINT, &sa, NULL) == 0);
  struct timeval tv; struct timespec ts;
  fails += check("gettimeofday_ok", gettimeofday(&tv, NULL) == 0 && tv.tv_sec > 0);
  fails += check("clock_gettime_ok", clock_gettime(CLOCK_REALTIME, &ts) == 0 && ts.tv_sec > 0);
  fails += check("lwp_getprivate_nonzero", _lwp_getprivate() != NULL);

  jmp_buf jb; volatile int svv = 0x13572468;
  int jr = setjmp(jb);
  if (jr == 0) longjmp(jb, 42);
  fails += check("setjmp_longjmp_ok", jr == 42 && svv == 0x13572468);

  return fails ? 1 : 0;
}
`;

const supFaultSrc = `
int main(void) {
  volatile int *kptr = (volatile int *)10935000; /* kernel .text (U=0) */
  return *kptr;
}
`;

const kernProbeElf = compileGuest('t6_kern_probe', kernProbeSrc);
const supFaultElf = compileGuest('t6_sup_fault', supFaultSrc);

console.log('Running Test 6A (comprehensive syscall, EFAULT, mmap, AT_PAGESZ=2187)...');
const t6a = runNetbsdProgram({
  execPath: '/bin/t6_kern_probe',
  hostBinaryPath: kernProbeElf,
  argv: ['/bin/t6_kern_probe'],
  maxSteps: 150000000,
});
console.log(t6a.stdoutText.trim());

console.log('Running Test 6B (user read of supervisor memory -> SIGSEGV)...');
const t6b = runNetbsdProgram({
  execPath: '/bin/t6_sup_fault',
  hostBinaryPath: supFaultElf,
  argv: ['/bin/t6_sup_fault'],
  maxSteps: 120000000,
});
const t6bOk = (t6b.exitSignal === 11 && t6b.exitStatus === 139);
console.log(`Test 6B supervisor access fault: signal=${t6b.exitSignal} status=${t6b.exitStatus} -> ${t6bOk ? 'PASS' : 'FAIL'}`);

const t6Pass = (t6a.exitStatus === 0 && t6a.exitSignal === 0 && !t6a.stdoutText.includes('FAIL:') && t6bOk);

// =========================================================================
// Test 7: File Bridge DMA Guard (fixes e.addr check + reads back guard pattern
//         on every unmapped physical frame 1..4999 after boot + load + run!)
// =========================================================================
console.log('Running Test 7 (DMA guard covering full boot + ELF load + run + unmapped guard readback)...');
const K_PAGE_SIZE = 2187;
const K_PAGE_BIAS = 1093;
const DMA_PHYS_BASE = 5300 * K_PAGE_SIZE - K_PAGE_BIAS;
const DMA_BUF_SIZE = 24 * K_PAGE_SIZE;
const DMA_PHYS_END = DMA_PHYS_BASE + DMA_BUF_SIZE;
const GUARD_VAL = 5432;
let hostWritesOutsideDma = 0;
let hostReadsOutsideDma = 0;
let hostWriteCalls = 0;
let hostTotalBytesWritten = 0;

const t7 = runNetbsdProgram({
  execPath: '/bin/echo',
  hostBinaryPath: path.join(ROOT, 'delivery-4/netbsd-bin/echo'),
  argv: ['/bin/echo', 'DMA-guard-verified'],
  maxSteps: 120000000,
  recordDma: true,
  preRunHook(cpu, bridge) {
    // Paint guard pattern at 3 offsets per frame across all user physical frames 1..4999 BEFORE boot/ELF load
    for (let f = 1; f < 5000; f++) {
      const fStart = f * K_PAGE_SIZE - K_PAGE_BIAS;
      cpu.mem[fStart] = GUARD_VAL;
      cpu.mem[fStart + 1093] = GUARD_VAL;
      cpu.mem[fStart + 2186] = GUARD_VAL;
    }
    const origWrite = bridge._dmaWriteBytes.bind(bridge);
    bridge._dmaWriteBytes = function(c, physAddr, bytes) {
      hostWriteCalls++;
      hostTotalBytesWritten += bytes.length;
      if (physAddr < DMA_PHYS_BASE || physAddr + bytes.length > DMA_PHYS_END) {
        hostWritesOutsideDma += bytes.length;
      }
      return origWrite(c, physAddr, bytes);
    };
    const origRead = bridge._dmaReadBytes.bind(bridge);
    bridge._dmaReadBytes = function(c, physAddr, len) {
      if (physAddr < DMA_PHYS_BASE || physAddr + len > DMA_PHYS_END) {
        hostReadsOutsideDma += len;
      }
      return origRead(c, physAddr, len);
    };
  },
});

// Walk hardware balanced-3^7 L0/L1 page tables from cpu.ptbr to find EVERY mapped physical frame!
function readPhysWord(mem, pa) {
  return mem[pa] + mem[pa + 1] * 19683 + mem[pa + 2] * 387420489;
}
const mappedPpns = new Set();
const ptbr = t7.cpu.ptbr;
for (let l0 = -364; l0 <= 364; l0++) {
  const pde = readPhysWord(t7.cpu.mem, ptbr + l0 * 3 - 1);
  if (pde > 0 && (pde & 1)) {
    const l1Ppn = Math.floor(pde / 512);
    const l1Base = l1Ppn * K_PAGE_SIZE;
    for (let l1 = -364; l1 <= 364; l1++) {
      const pte = readPhysWord(t7.cpu.mem, l1Base + l1 * 3 - 1);
      if (pte > 0 && (pte & 1)) {
        mappedPpns.add(Math.floor(pte / 512));
      }
    }
  }
}

// Read back guard pattern on ALL frames 1..4999 that the kernel NEVER mapped!
let unmappedFramesChecked = 0;
let guardTrytesChecked = 0;
let guardTrytesModified = 0;
for (let f = 1; f < 5000; f++) {
  if (mappedPpns.has(f)) continue;
  unmappedFramesChecked++;
  const fStart = f * K_PAGE_SIZE - K_PAGE_BIAS;
  for (const off of [0, 1093, 2186]) {
    guardTrytesChecked++;
    if (t7.cpu.mem[fStart + off] !== GUARD_VAL) guardTrytesModified++;
  }
}

// Fixed dmaLog filter using e.addr (actual field name in file-bridge.js: { op, addr, len })!
const dmaLogTotal = t7.dmaLog.length;
const dmaLogOutside = t7.dmaLog.filter(e =>
  typeof e.addr !== 'number' || e.addr < DMA_PHYS_BASE || (e.addr + e.len) > DMA_PHYS_END
).length;

const t7Pass = Boolean(
  t7.exitStatus === 0 &&
  t7.stdoutText === 'DMA-guard-verified\n' &&
  hostWriteCalls > 0 &&
  dmaLogTotal > 0 &&
  hostWritesOutsideDma === 0 &&
  hostReadsOutsideDma === 0 &&
  dmaLogOutside === 0 &&
  unmappedFramesChecked > 1000 &&
  guardTrytesModified === 0
);
console.log(`Test 7 DMA guard: calls=${hostWriteCalls} dmaLog=${dmaLogTotal} outsideW=${hostWritesOutsideDma} outsideR=${hostReadsOutsideDma} dmaLogOutside=${dmaLogOutside} unmappedFrames=${unmappedFramesChecked} guardModified=${guardTrytesModified}/${guardTrytesChecked} -> ${t7Pass ? 'PASS' : 'FAIL'}`);

// =========================================================================
// Test 8B: 3 Real Kernel/Runtime Positive Controls
// =========================================================================
console.log('Running Test 8B (3 real kernel/runtime positive controls)...');

// Control 5 (REAL setjmp_missing_reg):
// Assembly driver keeps sentinel 0x13572468 in real callee-saved register R6 across _setjmp/_longjmp.
// Built once with real _setjmp.S (clean -> exit 0) and once with mutant _setjmp.S (R6 save/restore dropped -> exit 1)!
const sjDriverS = path.join(TMP, 'r6_sj_driver.S');
fs.writeFileSync(sjDriverS, `
  .text
  .globl check_r6_preserved
check_r6_preserved:
  PUSH R7
  MOV R7, R8
  PUSH R6
  /* Put sentinel 0x13572468 in real callee-saved register R6 */
  LC R6, 324478056
  /* Call _setjmp(R0 = jb) */
  PUSH R0
  CALL_SYM _setjmp
  CMPI R0, 0
  JNZX .after_longjmp
  /* Clobber R6 to 0, then _longjmp(jb, 1) */
  LI R6, 0
  POP R0
  LI R1, 1
  CALL_SYM _longjmp
.after_longjmp:
  POP R2 /* balance PUSH R0 from before _setjmp */
  /* Check whether R6 was restored to 0x13572468 */
  LC R1, 324478056
  CMP R6, R1
  JZX .r6_ok
  LI R0, 1
  JMPX .r6_done
.r6_ok:
  LI R0, 0
.r6_done:
  POP R6
  MOV R8, R7
  POP R7
  RET
`);
const sjMainC = path.join(TMP, 'r6_sj_main.c');
fs.writeFileSync(sjMainC, `
#include <setjmp.h>
extern int check_r6_preserved(jmp_buf jb);
int main(void) {
  jmp_buf jb;
  return check_r6_preserved(jb);
}
`);
const realSetjmpS = path.join(ROOT, 'work/netbsd/lib/libc/arch/triton5/gen/_setjmp.S');
const mutSetjmpS = path.join(TMP, '_setjmp_mut_no_r6.S');
const origSetjmpSrc = fs.readFileSync(realSetjmpS, 'utf8');
const mutSetjmpSrc = origSetjmpSrc
  .replace('  JB_ST(R6, _JB_R6)', '  /* MUTANT: dropped JB_ST(R6, _JB_R6) */')
  .replace('  JB_LD(R6, _JB_R6)', '  /* MUTANT: dropped JB_LD(R6, _JB_R6) */');
if (mutSetjmpSrc === origSetjmpSrc) throw new Error('Failed to mutate _setjmp.S');
fs.writeFileSync(mutSetjmpS, mutSetjmpSrc);

const sjDriverO = path.join(TMP, 'r6_sj_driver.o');
const sjCleanO = path.join(TMP, '_setjmp_clean.o');
const sjMutO = path.join(TMP, '_setjmp_mut.o');
const sjCleanElf = path.join(TMP, 'pc5_setjmp_clean.elf');
const sjMutElf = path.join(TMP, 'pc5_setjmp_mut.elf');
execFileSync(GCC, ['-c', sjDriverS, '-o', sjDriverO], { stdio: 'pipe' });
execFileSync(GCC, ['-c', '-I' + path.join(ROOT, 'work/sysroot/usr/include'), realSetjmpS, '-o', sjCleanO], { stdio: 'pipe' });
execFileSync(GCC, ['-c', '-I' + path.join(ROOT, 'work/sysroot/usr/include'), mutSetjmpS, '-o', sjMutO], { stdio: 'pipe' });
execFileSync(GCC, ['-O2', '-static', sjMainC, sjDriverO, sjCleanO, '-o', sjCleanElf], { stdio: 'pipe' });
execFileSync(GCC, ['-O2', '-static', sjMainC, sjDriverO, sjMutO, '-o', sjMutElf], { stdio: 'pipe' });

const sjCleanRes = runNetbsdProgram({ execPath: '/bin/sj_c', hostBinaryPath: sjCleanElf, argv: ['/bin/sj_c'], maxSteps: 120000000 });
const sjMutRes = runNetbsdProgram({ execPath: '/bin/sj_m', hostBinaryPath: sjMutElf, argv: ['/bin/sj_m'], maxSteps: 120000000 });
const ctrl5Caught = (sjCleanRes.exitStatus === 0 && sjMutRes.exitStatus !== 0);

// Control 6: kernel read returns 1 byte short -> t6_kern_probe fails read_file_exact
const pc6Mut = runNetbsdProgram({
  execPath: '/bin/t6_pc6', hostBinaryPath: kernProbeElf, argv: ['/bin/t6_pc6'], maxSteps: 150000000,
  preRunHook(cpu, bridge) {
    const origExec = bridge._execCmd.bind(bridge);
    bridge._execCmd = function(c, cmd) {
      const r = origExec(c, cmd);
      if (cmd === 3 && this.arg0 >= 4 && this.ret === 15) this.ret = 14;
      return r;
    };
  },
});
const ctrl6Caught = (t6a.exitStatus === 0 && pc6Mut.exitStatus !== 0 && pc6Mut.stdoutText.includes('FAIL:read_file_exact'));

// Control 7: AT_PAGESZ = 4096 instead of 2187 -> t6_kern_probe fails auxv_at_pagesz_2187
const pc7Mut = runNetbsdProgram({
  execPath: '/bin/t6_pc7', hostBinaryPath: kernProbeElf, argv: ['/bin/t6_pc7'], maxSteps: 150000000,
  preRunHook(cpu) {
    const origTrap = cpu.raiseTrap.bind(cpu);
    let patched = false;
    cpu.raiseTrap = function(v, a, pc) {
      if (!patched && v === 6 && cpu.priv === 1) {
        patched = true;
        const sp = cpu.getWordNum(8);
        for (let va = sp; va < 10497600; va += 4) {
          const pa = cpu.translateAddrT5(va - 1093, 0, pc, false);
          if (pa === null) continue;
          const k = (cpu.mem[pa] & 0xFF) | ((cpu.mem[pa+1] & 0xFF) << 8) | ((cpu.mem[pa+2] & 0xFF) << 16) | ((cpu.mem[pa+3] & 0xFF) << 24);
          if (k === 6) {
            const pa2 = cpu.translateAddrT5(va + 4 - 1093, 1, pc, false);
            if (pa2 !== null) {
              const val = (cpu.mem[pa2] & 0xFF) | ((cpu.mem[pa2+1] & 0xFF) << 8) | ((cpu.mem[pa2+2] & 0xFF) << 16) | ((cpu.mem[pa2+3] & 0xFF) << 24);
              if (val === 2187) {
                cpu.mem[pa2] = 0; cpu.mem[pa2+1] = 16; cpu.mem[pa2+2] = 0; cpu.mem[pa2+3] = 0;
                break;
              }
            }
          }
        }
      }
      return origTrap(v, a, pc);
    };
  },
});
const ctrl7Caught = (t6a.exitStatus === 0 && pc7Mut.exitStatus !== 0 && pc7Mut.stdoutText.includes('FAIL:auxv_at_pagesz_2187'));

const t8bPass = ctrl5Caught && ctrl6Caught && ctrl7Caught;
console.log(`Test 8B: setjmp_missing_reg=${ctrl5Caught ? 'CAUGHT' : 'MISSED'} (clean=${sjCleanRes.exitStatus}, mut=${sjMutRes.exitStatus}), kernel_read_off_by_one=${ctrl6Caught ? 'CAUGHT' : 'MISSED'}, auxv_pagesz_4096=${ctrl7Caught ? 'CAUGHT' : 'MISSED'}`);

// Complete dependency hash (Item 5)
const depHash = crypto.createHash('sha256')
  .update(fs.readFileSync(__filename))
  .update(fs.readFileSync(path.join(ROOT, 'delivery-4/kernel/t5kern.c')))
  .update(fs.readFileSync(path.join(ROOT, 'delivery-4/kernel/t5kern_entry.S')))
  .update(fs.readFileSync(path.join(ROOT, 'delivery-4/kernel/t5kern.elf')))
  .update(fs.readFileSync(path.join(ROOT, 'delivery-4/kernel/file-bridge.js')))
  .update(fs.readFileSync(path.join(ROOT, 'delivery-4/kernel/run-netbsd.js')))
  .update(fs.readFileSync(realSetjmpS))
  .digest('hex');

const results = [
  {
    test: 't5s4-06-stand-in-kernel',
    status: t6Pass ? 'PASS' : 'FAIL',
    codeSha256: depHash,
    measured: {
      probeExit: t6a.exitStatus,
      probeChecksPassed: (t6a.stdoutText.match(/^OK:/gm) || []).length,
      probeChecksFailed: (t6a.stdoutText.match(/^FAIL:/gm) || []).length,
      supervisorAccessSignal: t6b.exitSignal,
      supervisorAccessExit: t6b.exitStatus,
    },
  },
  {
    test: 't5s4-07-file-bridge-dma-guard',
    status: t7Pass ? 'PASS' : 'FAIL',
    codeSha256: depHash,
    measured: {
      hostDmaWriteCalls: hostWriteCalls,
      hostDmaTotalBytes: hostTotalBytesWritten,
      hostWritesOutsideKernelNamedDma: hostWritesOutsideDma,
      hostReadsOutsideKernelNamedDma: hostReadsOutsideDma,
      dmaLogEntriesTotal: dmaLogTotal,
      dmaLogEntriesOutsideWindow: dmaLogOutside,
      mappedPhysicalFrames: mappedPpns.size,
      unmappedFramesChecked,
      guardTrytesChecked,
      guardTrytesModified,
      stdout: t7.stdoutText,
    },
  },
  {
    test: 't5s4-08-positive-controls-kernel',
    status: t8bPass ? 'PASS' : 'FAIL',
    codeSha256: depHash,
    measured: {
      setjmp_missing_reg: { verdict: ctrl5Caught ? 'CAUGHT' : 'MISSED', cleanExit: sjCleanRes.exitStatus, mutantExit: sjMutRes.exitStatus },
      kernel_read_off_by_one: { verdict: ctrl6Caught ? 'CAUGHT' : 'MISSED', cleanExit: t6a.exitStatus, mutantExit: pc6Mut.exitStatus },
      auxv_pagesz_4096: { verdict: ctrl7Caught ? 'CAUGHT' : 'MISSED', cleanExit: t6a.exitStatus, mutantExit: pc7Mut.exitStatus },
    },
  },
];

for (const r of results) {
  fs.appendFileSync(path.join(ROOT, 'delivery-4/results.jsonl'), JSON.stringify(r) + '\n');
}
console.log(JSON.stringify(results, null, 2));
if (!t6Pass || !t7Pass || !t8bPass) process.exit(1);
