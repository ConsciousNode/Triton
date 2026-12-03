'use strict';

/**
 * Triton 5.0 NetBSD libc & crt0 Build Driver (`tools/nbbuild-libc.js`)
 * ConsciousNode SoftWorks — MIT License
 *
 * Drives `triton5--netbsd-gcc`, `triton5--netbsd-ar`, and `triton5--netbsd-ranlib`
 * to build NetBSD's `crt0.o`, `libtcc5rt.a` (int64/bitops only; softfloat comes
 * exclusively from NetBSD's own `lib/libc/softfloat/`), and `libc.a` (static, MKPIC=no).
 *
 * Note: `netbsd-src-subset.zip` includes `tools/make` and `share/mk` but omits
 * `usr.bin/make/*.c`, so host `nbmake` cannot be compiled from `tools/make` in
 * this offline environment (documented in REPORT-5.md). This driver reads NetBSD's
 * own source directories and `sys/Makefile.inc` syscall lists directly.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const NETBSD = path.join(ROOT, 'work', 'netbsd');
const SYSROOT = path.join(ROOT, 'work', 'sysroot');
const OBJDIR = path.join(ROOT, 'work', 'obj-libc');
const BINDIR = path.join(ROOT, 'delivery-4', 'tools', 'bin');
const RUNTIME = path.join(ROOT, 'delivery-4', 'runtime');

const GCC = path.join(BINDIR, 'triton5--netbsd-gcc');
const AR = path.join(BINDIR, 'triton5--netbsd-ar');
const RANLIB = path.join(BINDIR, 'triton5--netbsd-ranlib');

fs.mkdirSync(OBJDIR, { recursive: true });
fs.mkdirSync(path.join(SYSROOT, 'usr', 'lib'), { recursive: true });

const logLines = [];
function log(msg) {
  logLines.push(msg);
  console.log(msg);
}

const LIBC_INCLUDES = [
  `--sysroot=${SYSROOT}`,
  `-I${NETBSD}/lib/libc/include`,
  `-I${NETBSD}/lib/libc/arch/triton5`,
  `-I${NETBSD}/lib/libc/arch/triton5/gdtoa`,
  `-I${NETBSD}/lib/libc/gdtoa`,
  `-I${NETBSD}/lib/libc/arch/triton5/softfloat`,
  `-I${NETBSD}/lib/libc/softfloat`,
  `-I${NETBSD}/lib/libc/softfloat/bits64`,
  `-I${NETBSD}/lib/libc/locale`,
  `-I${NETBSD}/lib/libc/citrus`,
  `-I${NETBSD}/lib/libc/gen`,
  `-I${NETBSD}/lib/libc`,
  `-I${NETBSD}/lib/libc/stdio`,
  `-I${NETBSD}/lib/libc/stdlib`,
  `-I${NETBSD}/common/lib/libc/stdlib`,
  `-I${NETBSD}/lib/csu/common`,
  `-I${NETBSD}/lib/libc/time`,
  `-I${NETBSD}/lib/libc/regex`,
  `-I${NETBSD}/common/lib/libc/quad`,
  `-I${NETBSD}/common/lib/libc/string`,
  `-I${NETBSD}/common/lib/libc/arch/triton5/atomic`,
  `-I${NETBSD}/common/include`,
  `-I${NETBSD}/sys`
];

const LIBC_DEFS = [
  '-D_LIBC',
  '-DLIBC_SCCS',
  '-DSYSLIBC_SCCS',
  '-D_REENTRANT',
  '-D_DIAGNOSTIC',
  '-DMLIBDIR=""',
  '-DNLS',
  '-DWITH_RUNE',
  '-D__DBINTERFACE_PRIVATE',
  '-DNO_FENV_H',
  '-DIEEE_8087',
  '-DIEEE_LITTLE_ENDIAN',
  // keep hex fp enabled so strtod declares decpt
  '-DINFNAN_CHECK',
  '-DHonor_FLT_ROUNDS',
  '-DTrust_FLT_ROUNDS',
  '-DSOFTFLOAT_FOR_GCC',
  '-DSOFTFLOATM68K_FOR_GCC=0',
  '-D_I18N_DYNAMIC=0',
  '-U_FORTIFY_SOURCE',
  '-O1'
];

function compileOne(src, outObj, extraFlags = []) {
  if (fs.existsSync(outObj)) {
    const stS = fs.statSync(src);
    const stO = fs.statSync(outObj);
    if (stO.mtimeMs >= stS.mtimeMs && stO.size > 52) return { ok: true, cached: true };
  }
  try {
    execFileSync(GCC, ['-c', ...LIBC_INCLUDES, ...LIBC_DEFS, ...extraFlags, src, '-o', outObj], {
      stdio: 'pipe',
      timeout: 30000
    });
    return { ok: true, cached: false };
  } catch (e) {
    const err = (e.stderr ? e.stderr.toString() : e.message).trim().split('\n')[0];
    return { ok: false, error: err };
  }
}

// Step 1: Build libtcc5rt.a (int64 + bitops ONLY — softfloat comes from NetBSD libc!)
log('=== Step 1: Building libtcc5rt.a (int64 + bitops) ===');
const rtBitopsSrc = path.join(OBJDIR, 'rt_bitops.c');
fs.writeFileSync(rtBitopsSrc, `/* Triton 5.0 Compiler Runtime Bit Operations (MIT) */
#include <stdint.h>
uint32_t __t5_bswap32(uint32_t x) {
  return ((x & 0xFFU) << 24) | ((x & 0xFF00U) << 8) | ((x >> 8) & 0xFF00U) | ((x >> 24) & 0xFFU);
}
uint64_t __t5_bswap64(uint64_t x) {
  uint32_t lo = (uint32_t)x, hi = (uint32_t)(x >> 32);
  return ((uint64_t)__t5_bswap32(lo) << 32) | (uint64_t)__t5_bswap32(hi);
}
int __t5_clz32(uint32_t x) {
  if (!x) return 32;
  int n = 0;
  if (!(x & 0xFFFF0000U)) { n += 16; x <<= 16; }
  if (!(x & 0xFF000000U)) { n += 8; x <<= 8; }
  if (!(x & 0xF0000000U)) { n += 4; x <<= 4; }
  if (!(x & 0xC0000000U)) { n += 2; x <<= 2; }
  if (!(x & 0x80000000U)) { n += 1; }
  return n;
}
int __t5_clz64(uint64_t x) {
  uint32_t hi = (uint32_t)(x >> 32);
  return hi ? __t5_clz32(hi) : 32 + __t5_clz32((uint32_t)x);
}
int __t5_ctz32(uint32_t x) {
  if (!x) return 32;
  int n = 0;
  if (!(x & 0x0000FFFFU)) { n += 16; x >>= 16; }
  if (!(x & 0x000000FFU)) { n += 8; x >>= 8; }
  if (!(x & 0x0000000FU)) { n += 4; x >>= 4; }
  if (!(x & 0x00000003U)) { n += 2; x >>= 2; }
  if (!(x & 0x00000001U)) { n += 1; }
  return n;
}
int __t5_ctz64(uint64_t x) {
  uint32_t lo = (uint32_t)x;
  return lo ? __t5_ctz32(lo) : 32 + __t5_ctz32((uint32_t)(x >> 32));
}
int __t5_popcount32(uint32_t x) {
  int c = 0;
  while (x) { x &= x - 1; c++; }
  return c;
}
int __t5_popcount64(uint64_t x) {
  return __t5_popcount32((uint32_t)x) + __t5_popcount32((uint32_t)(x >> 32));
}
int __t5_ffs32(int x) { return x ? __t5_ctz32((uint32_t)x) + 1 : 0; }
int __t5_ffs64(long long x) { return x ? __t5_ctz64((uint64_t)x) + 1 : 0; }
uint32_t __t5_atomic_cmpxchg32(volatile uint32_t *p, uint32_t exp, uint32_t des) {
  extern uint32_t _atomic_cas_32(volatile uint32_t *, uint32_t, uint32_t);
  return _atomic_cas_32(p, exp, des);
}
uint32_t __t5_atomic_xchg32(volatile uint32_t *p, uint32_t val) {
  uint32_t old;
  do { old = *p; } while (__t5_atomic_cmpxchg32(p, old, val) != old);
  return old;
}
`);

const rtObjs = [];
for (const [src, name] of [
  [path.join(RUNTIME, 'rt_int64.c'), 'rt_int64.o'],
  [rtBitopsSrc, 'rt_bitops.o']
]) {
  const out = path.join(OBJDIR, name);
  const r = compileOne(src, out, ['-ffreestanding']);
  if (!r.ok) { log(`FAIL ${name}: ${r.error}`); process.exit(1); }
  rtObjs.push(out);
}
const libtcc5rt = path.join(SYSROOT, 'usr', 'lib', 'libtcc5rt.a');
execFileSync(AR, ['rcs', libtcc5rt, ...rtObjs]);
execFileSync(RANLIB, [libtcc5rt]);
log(`Built ${libtcc5rt} (${fs.statSync(libtcc5rt).size} bytes)`);

// Step 2: Build crt0.o (from lib/csu/arch/triton5/crt0.S + lib/csu/common/crt0-common.c)
log('=== Step 2: Building NetBSD crt0.o ===');
const crt0S = path.join(OBJDIR, 'crt0_s.o');
const crt0C = path.join(OBJDIR, 'crt0_c.o');
let r = compileOne(path.join(NETBSD, 'lib/csu/arch/triton5/crt0.S'), crt0S, [`-I${NETBSD}/lib/csu/common`, `-I${NETBSD}/lib/csu/arch/triton5`]);
if (!r.ok) { log(`FAIL crt0.S: ${r.error}`); process.exit(1); }
r = compileOne(path.join(NETBSD, 'lib/csu/common/crt0-common.c'), crt0C, [`-I${NETBSD}/lib/csu/common`, `-I${NETBSD}/lib/csu/arch/triton5`]);
if (!r.ok) { log(`FAIL crt0-common.c: ${r.error}`); process.exit(1); }
// Package crt0_s.o and crt0_c.o into sysroot/usr/lib/crt0.o (archive or both)
fs.copyFileSync(crt0S, path.join(SYSROOT, 'usr', 'lib', 'crt0_entry.o'));
fs.copyFileSync(crt0C, path.join(SYSROOT, 'usr', 'lib', 'crt0_common.o'));
log('Built NetBSD crt0_entry.o and crt0_common.o OK');

// Step 3: Generate NetBSD syscall stubs from sys/Makefile.inc & syscalls.master
log('=== Step 3: Generating NetBSD syscall stubs ===');
const sysStubDir = path.join(OBJDIR, 'sys_stubs');
fs.mkdirSync(sysStubDir, { recursive: true });

const normalSyscalls = [
  'read', 'write', 'open', 'close', 'link', 'unlink', 'chdir', 'fchdir',
  'chmod', 'chown', 'access', 'dup', 'ioctl', 'symlink', 'readlink',
  'execve', 'umask', 'munmap', 'mprotect', 'madvise', 'dup2', 'getrandom',
  'fcntl', 'fsync', 'readv', 'writev', 'fchown', 'fchmod', 'rename',
  'mkdir', 'rmdir', 'pread', 'pwrite', 'pathconf', 'fpathconf',
  'getrlimit', 'setrlimit', 'mmap', 'lseek', 'truncate', 'ftruncate',
  '__sysctl', '__getcwd', 'setcontext', '_lwp_setprivate',
  '__sigaction_sigtramp', '__sigprocmask14', '__sigpending14', '__sigsuspend14',
  '__getdents30', '__stat50', '__fstat50', '__lstat50',
  '__clock_gettime50', '__gettimeofday50', '__utimes50', '__lutimes50',
  '__futimes50', '__nanosleep50', '__wait450', 'pipe2',
  'openat', 'fstatat', 'unlinkat', 'mkdirat', 'renameat', 'fchmodat',
  'fchownat', 'readlinkat', 'symlinkat', 'utimensat', 'futimens',
  'faccessat', 'dup3', 'sysarch', 'kill', 'getgroups', 'setgroups',
  'setuid', 'setgid', 'geteuid', 'getegid', 'getppid', 'setsid', 'getpgrp',
  'setpgid', 'lchown', 'mknod', 'mkfifo', 'flock', 'sync', 'utimes', 'utrace', '__msync13', 'chflags', 'fchflags', 'lchflags', 'statvfs1', 'fstatvfs1', '__getfh30', 'kevent', 'kqueue', 'kqueue1', 'poll', 'select', 'pselect', 'nanosleep', 'sigaltstack', '__sigaltstack14', 'setitimer', 'getitimer', 'flock', 'fpathconf', 'pathconf', 'mincore', 'mlock', 'munlock', 'issetugid', 'undelete', '__mknod50', '__kevent100'
];
const noerrSyscalls = [
  'getpid', 'getuid', 'getgid', 'issetugid', '_lwp_self'
];
const pseudoSyscalls = [
  ['_exit', 'exit'],
  ['_sys_read', 'read'],
  ['_sys_write', 'write'],
  ['_sys_open', 'open'],
  ['_sys_close', 'close'],
  ['_sys_fcntl', 'fcntl'],
  ['_sys_fsync', 'fsync'],
  ['_sys_msync', '__msync13'],
  ['_sys_nanosleep', '__nanosleep50'],
  ['_sys_pread', 'pread'],
  ['_sys_pwrite', 'pwrite'],
  ['_sys_readv', 'readv'],
  ['_sys_writev', 'writev'],
  ['_sys_wait4', '__wait450'],
  ['_sys_sigsuspend', '__sigsuspend14'],
  ['_sys_openat', 'openat'],
  ['_sys_fstatat', 'fstatat'],
  ['__mmap', 'mmap'],
  ['__lseek', 'lseek'],
  ['__ftruncate', 'ftruncate'],
  ['__truncate', 'truncate'],
  ['__pread', 'pread'],
  ['__pwrite', 'pwrite'],
  ['_open', 'open'],
  ['_read', 'read'],
  ['_write', 'write'],
  ['_close', 'close'],
  ['_fcntl', 'fcntl'],
  ['_fsync', 'fsync'],
  ['_ioctl', 'ioctl'],
  ['_lseek', 'lseek'],
  ['_mmap', 'mmap'],
  ['_munmap', 'munmap'],
  ['_mprotect', 'mprotect'],
  ['_fstat', '__fstat50'],
  ['_stat', '__stat50'],
  ['_lstat', '__lstat50'],
  ['_getdents', '__getdents30'],
  ['_clock_gettime', '__clock_gettime50'],
  ['_gettimeofday', '__gettimeofday50'],
  ['_sigprocmask', '__sigprocmask14'],
  ['_sigaction', '__sigaction_sigtramp'],
  ['_wait4', '__wait450'],
  ['_nanosleep', '__nanosleep50'],
  ['_sysctl', '__sysctl'],
  ['_getcwd', '__getcwd'],
  ['_dup', 'dup'],
  ['_dup2', 'dup2'],
  ['_unlink', 'unlink'],
  ['_rename', 'rename'],
  ['_mkdir', 'mkdir'],
  ['_rmdir', 'rmdir'],
  ['_chmod', 'chmod'],
  ['_fchmod', 'fchmod'],
  ['_chown', 'chown'],
  ['_fchown', 'fchown'],
  ['_lchown', 'lchown'],
  ['_link', 'link'],
  ['_symlink', 'symlink'],
  ['_readlink', 'readlink'],
  ['_chdir', 'chdir'],
  ['_fchdir', 'fchdir'],
  ['_access', 'access'],
  ['_umask', 'umask'],
  ['_kill', 'kill'],
  ['_getpid', 'getpid'],
  ['_getuid', 'getuid'],
  ['_geteuid', 'geteuid'],
  ['_getgid', 'getgid'],
  ['_getegid', 'getegid'],
  ['_getppid', 'getppid'],
  ['_getrlimit', 'getrlimit'],
  ['_setrlimit', 'setrlimit'],
  ['_pathconf', 'pathconf'],
  ['_fpathconf', 'fpathconf'],
  ['_execve', 'execve']
];

const libcObjs = [];
let compiledCount = 0, failedCount = 0;
const failures = [];

// Compile all syscall stubs
for (const sc of normalSyscalls) {
  const sfile = path.join(sysStubDir, `${sc}.S`);
  fs.writeFileSync(sfile, `#include "SYS.h"\nRSYSCALL(${sc})\n`);
  const ofile = path.join(OBJDIR, `sys_${sc}.o`);
  const res = compileOne(sfile, ofile);
  if (res.ok) { libcObjs.push(ofile); compiledCount++; }
  else { failedCount++; failures.push([`sys/${sc}.S`, res.error]); }
}
for (const sc of noerrSyscalls) {
  const sfile = path.join(sysStubDir, `${sc}.S`);
  fs.writeFileSync(sfile, `#include "SYS.h"\nRSYSCALL_NOERROR(${sc})\n`);
  const ofile = path.join(OBJDIR, `sys_${sc}.o`);
  const res = compileOne(sfile, ofile);
  if (res.ok) { libcObjs.push(ofile); compiledCount++; }
  else { failedCount++; failures.push([`sys/${sc}.S`, res.error]); }
}
for (const [alias, target] of pseudoSyscalls) {
  const sfile = path.join(sysStubDir, `p_${alias}.S`);
  fs.writeFileSync(sfile, `#include "SYS.h"\nPSEUDO(${alias},${target})\n`);
  const ofile = path.join(OBJDIR, `sys_p_${alias}.o`);
  const res = compileOne(sfile, ofile);
  if (res.ok) { libcObjs.push(ofile); compiledCount++; }
  else { failedCount++; failures.push([`sys/p_${alias}.S`, res.error]); }
}

// Step 4: Compile arch/triton5 MD files
log('=== Step 4: Compiling lib/libc/arch/triton5 ===');
const mdFiles = [
  'lib/libc/arch/triton5/sys/cerror.S',
  'lib/libc/arch/triton5/sys/syscall.S',
  'lib/libc/arch/triton5/sys/__syscall.S',
  'lib/libc/arch/triton5/sys/fork.S',
  'lib/libc/arch/triton5/sys/__vfork14.S',
  'lib/libc/arch/triton5/sys/pipe.S',
  'lib/libc/arch/triton5/sys/getcontext.S',
  'lib/libc/arch/triton5/sys/__sigtramp2.S',
  'lib/libc/arch/triton5/sys/brk.S',
  'lib/libc/arch/triton5/sys/sbrk.S',
  'lib/libc/arch/triton5/gen/_setjmp.S',
  'lib/libc/arch/triton5/gen/__setjmp14.S',
  'lib/libc/arch/triton5/gen/__sigsetjmp14.S',
  'lib/libc/arch/triton5/gen/_lwp.c',
  'lib/libc/arch/triton5/gen/flt_rounds.c',
  'lib/libc/arch/triton5/gen/nanf.c',
  'lib/libc/arch/triton5/atomic/atomic_cas_triton5.S',
  'lib/libc/arch/triton5/softfloat/t5_softfp_bridge.c'
];
for (const rel of mdFiles) {
  const src = path.join(NETBSD, rel);
  const out = path.join(OBJDIR, 'md_' + rel.replace(/[\/.]/g, '_') + '.o');
  const res = compileOne(src, out);
  if (res.ok) { libcObjs.push(out); compiledCount++; }
  else { failedCount++; failures.push([rel, res.error]); log(`FAIL ${rel}: ${res.error}`); }
}

// Step 5: Compile NetBSD MI libc directories (softfloat, gdtoa, string, stdlib, stdio, gen, time, locale, regex, hash, md, termios, thread-stub, tls, misc, common/lib/libc)
log('=== Step 5: Compiling NetBSD MI libc sources ===');
const dirsToBuild = [
  { dir: 'lib/libc/softfloat/bits64', filter: f => f === 'softfloat.c' },
  { dir: 'lib/libc/softfloat', filter: f => f.endsWith('.c') && !f.startsWith('Lint_') && !f.startsWith('timesoftfloat') && !f.includes('tf2') && !f.includes('xf2') },
  { dir: 'lib/libc/gdtoa', filter: f => f.endsWith('.c') && !f.includes('ldtoa') && !f.includes('strtold') && !f.includes('strtopx') && !f.includes('strtopQ') && !f.includes('strtord') && !f.includes('strtorx') && !f.includes('strtorQ') && !f.includes('qnan') && !f.includes('test') },
  { dir: 'common/lib/libc/string', filter: f => f.endsWith('.c') },
  { dir: 'common/lib/libc/stdlib', filter: f => f.endsWith('.c') && !f.startsWith('_strto') },
  { dir: 'common/lib/libc/gen', filter: f => f.endsWith('.c') },
  { dir: 'common/lib/libc/atomic', filter: f => f.endsWith('_cas.c') || f === 'atomic_cas_by_cas32.c' },
  { dir: 'common/lib/libc/hash/sha1', filter: f => f.endsWith('.c') },
  { dir: 'common/lib/libc/hash/sha2', filter: f => f.endsWith('.c') },
  { dir: 'common/lib/libc/hash/rmd160', filter: f => f.endsWith('.c') },
  { dir: 'common/lib/libc/md', filter: f => f.endsWith('.c') },
  { dir: 'lib/libc/string', filter: f => f.endsWith('.c') },
  { dir: 'lib/libc/stdlib', filter: f => f.endsWith('.c') && f !== 'jemalloc.c' && f !== 'aligned_alloc.c' },
  { dir: 'lib/libc/stdio', filter: f => f.endsWith('.c') && !f.startsWith('vfw') && !f.startsWith('fwprintf') && !f.startsWith('fwscanf') && !f.startsWith('getwc') && !f.startsWith('putwc') && !f.startsWith('ungetwc') && !f.startsWith('swprintf') && !f.startsWith('vsw') && !f.startsWith('wprintf') && !f.startsWith('wscanf') && !f.startsWith('fgetws') && !f.startsWith('fputws') && !f.startsWith('fgetwc') && !f.startsWith('fputwc') },
  { dir: 'lib/libc/gen', filter: f => f.endsWith('.c') },
  { dir: 'lib/libc/time', filter: f => f.endsWith('.c') },
  { dir: 'lib/libc/locale', filter: f => f.endsWith('.c') },
  { dir: 'lib/libc/citrus', filter: f => f.endsWith('.c') && !f.includes('module') && !f.includes('mapper') && !f.includes('iconv') && !f.includes('csmapper') && !f.includes('esdb') && !f.includes('db') && !f.includes('lookup') && !f.includes('memstream') && !f.includes('mmap') && !f.includes('pivot') && !f.includes('stdenc') },
  { dir: 'lib/libc/regex', filter: f => f.endsWith('.c') },
  { dir: 'lib/libc/termios', filter: f => f.endsWith('.c') },
  { dir: 'lib/libc/thread-stub', filter: f => f.endsWith('.c') },
  { dir: 'lib/libc/tls', filter: f => f.endsWith('.c') },
  { dir: 'lib/libc/dlfcn', filter: f => f.endsWith('.c') },
  { dir: 'lib/libc/misc', filter: f => f.endsWith('.c') },
  { dir: 'lib/libc/hash/md2', filter: f => f.endsWith('.c') },
  { dir: 'lib/libc/md', filter: f => f.endsWith('.c') },
  { dir: 'lib/libc/sys', filter: f => ['lseek.c', 'mmap.c', 'ftruncate.c', 'truncate.c', 'pread.c', 'pwrite.c', 'sigaction.c', '__sigaction_siginfo.c', '__sigaction14_sigtramp.c', 'statvfs.c', 'clock_getcpuclockid.c', 'sched.c', 'ppoll.c'].includes(f) },
];

const seenBasenames = new Set();
for (const entry of dirsToBuild) {
  const fullDir = path.join(NETBSD, entry.dir);
  if (!fs.existsSync(fullDir)) continue;
  const files = fs.readdirSync(fullDir).filter(entry.filter).sort();
  let dirOk = 0, dirFail = 0;
  for (const f of files) {
    // Avoid duplicate symbol definitions when common/ and lib/libc/ share a basename
    const key = `${entry.dir.split('/').pop()}/${f}`;
    if (seenBasenames.has(key)) continue;
    seenBasenames.add(key);
    const src = path.join(fullDir, f);
    const out = path.join(OBJDIR, entry.dir.replace(/\//g, '_') + '_' + f.replace(/\.c$/, '.o'));
    const res = compileOne(src, out);
    if (res.ok) {
      libcObjs.push(out);
      compiledCount++;
      dirOk++;
    } else {
      failedCount++;
      dirFail++;
      failures.push([`${entry.dir}/${f}`, res.error]);
    }
  }
  log(`  ${entry.dir}: ${dirOk} OK, ${dirFail} failed`);
}

log(`\nTotal compiled: ${compiledCount} OK, ${failedCount} failed`);
if (failures.length > 0) {
  log('First 30 failures:');
  for (const [f, err] of failures.slice(0, 30)) {
    log(`  FAIL ${f}: ${err}`);
  }
}

// Step 6: Archive libc.a
log('=== Step 6: Archiving libc.a ===');
const libca = path.join(SYSROOT, 'usr', 'lib', 'libc.a');
if (fs.existsSync(libca)) fs.unlinkSync(libca);
// Batch ar in chunks of 100 objects to keep command line short
for (let i = 0; i < libcObjs.length; i += 100) {
  const chunk = libcObjs.slice(i, i + 100);
  execFileSync(AR, ['rcS', libca, ...chunk]);
}
execFileSync(RANLIB, [libca]);
log(`Built ${libca} (${fs.statSync(libca).size} bytes, ${libcObjs.length} objects)`);

fs.writeFileSync(path.join(OBJDIR, 'build-libc.log'), logLines.join('\n') + '\n');
