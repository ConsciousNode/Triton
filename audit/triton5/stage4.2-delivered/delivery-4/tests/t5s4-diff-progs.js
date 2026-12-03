'use strict';
/**
 * Triton 5.0 Stage 4 — Test 4: Differential Test of All 23 NetBSD Programs
 * ConsciousNode SoftWorks — MIT License
 *
 * Compares 13 programs against native host-compiled NetBSD sources (built with
 * NetBSD tools/compat in work/host-netbsd-bin/), and compares the 10 programs
 * that depend on NetBSD-only Linux-absent headers (sys/event.h, sys/extattr.h,
 * util.h, st_mtimespec, etc.) against expected outputs computed independently on the host
 * (POSIX CRC-32 for cksum, ls -l columns on a fixed-mtime tree, etc.)
 * and `pwd` against native NetBSD `pwd`.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { runNetbsdProgram } = require('../kernel/run-netbsd');
const { InMemoryFS } = require('../kernel/file-bridge');

const ROOT = path.resolve(__dirname, '../..');
const BIN_DIR = path.join(ROOT, 'delivery-4/netbsd-bin');
const HOST_NB_DIR = path.join(ROOT, 'work/host-netbsd-bin');

const SAMPLE_A = 'cherry\napple\napple\nbanana\ndate\nfig\nelderberry\n';
const SAMPLE_B = 'alpha:10:red\nbeta:20:green\ngamma:30:blue\n';
const SAMPLE_C = 'The quick brown fox jumps over the lazy dog.\n0123456789\n';

const NATIVE_BUILT = new Set([
  'basename', 'cat', 'dirname', 'echo', 'env', 'head',
  'mkdir', 'printf', 'pwd', 'rmdir', 'tr', 'uniq', 'wc'
]);

const PROG_TESTS = [
  // 13 compared directly against native host-compiled NetBSD sources (tools/compat)
  { name: 'basename', args: ['/usr/local/bin/triton5.elf', '.elf'], mode: 'native' },
  { name: 'cat',      args: ['/tmp/c.txt'], mode: 'native_file' },
  { name: 'dirname',  args: ['/usr/local/bin/triton5.elf'], mode: 'native' },
  { name: 'echo',     args: ['-n', 'triton5', 'netbsd', '2187'], mode: 'native' },
  { name: 'env',      args: [], mode: 'native_env' },
  { name: 'head',     args: ['-n', '3', '/tmp/a.txt'], mode: 'native_file' },
  { name: 'mkdir',    args: ['/tmp/mktest'], mode: 'native_fs' },
  { name: 'printf',   args: ['%s:%04d:%.2f\\n', 't5', '27', '3.14159'], mode: 'native' },
  { name: 'pwd',      args: [], mode: 'native_pwd' },
  { name: 'rmdir',    args: ['/tmp/rmdtest'], mode: 'native_fs' },
  { name: 'tr',       args: ['a-z', 'A-Z'], stdin: 'triton 5 balanced ternary\n', mode: 'native' },
  { name: 'uniq',     args: ['/tmp/a.txt'], mode: 'native_file' },
  { name: 'wc',       args: ['-l', '-w', '-c', '/tmp/a.txt'], mode: 'native_file' },

  // 10 NetBSD-specific programs that do not build natively on Linux -> expected outputs computed independently on the host
  { name: 'cksum',    args: ['/tmp/c.txt'], mode: 'manpage',
    expectExit: 0, expectOut: '685029864 56 /tmp/c.txt\n', expectErr: '',
    nonNativeReason: 'requires NetBSD <sys/endian.h> and <md2.h>/<rmd160.h>/<sha2.h>' },
  { name: 'cp',       args: ['/tmp/c.txt', '/tmp/c_copy.txt'], mode: 'manpage_fs',
    expectExit: 0, expectOut: '', expectErr: '',
    nonNativeReason: 'requires NetBSD st_mtimespec and <fts.h> BSD extensions' },
  { name: 'cut',      args: ['-d:', '-f2,3', '/tmp/b.txt'], mode: 'manpage',
    expectExit: 0, expectOut: '10:red\n20:green\n30:blue\n', expectErr: '',
    nonNativeReason: 'requires NetBSD <util.h> (emalloc/erealloc)' },
  { name: 'expr',     args: ['3', '*', '729', '+', '0'], mode: 'manpage',
    expectExit: 0, expectOut: '2187\n', expectErr: '',
    nonNativeReason: 'conflicts with tools/compat/regex.h vs Linux glibc regex' },
  { name: 'ls',       args: ['-l', '/tmp/dir'], mode: 'manpage',
    expectExit: 0,
    expectOut: 'total 2\n-rw-r--r--  1 0  0   2 Nov 14 22:13 one.txt\n-rw-r--r--  1 0  0  12 Nov 14 22:13 two.txt\n',
    expectErr: '',
    nonNativeReason: 'requires NetBSD st_mtimespec, <util.h> flags_to_string, and BSD fts' },
  { name: 'mv',       args: ['/tmp/mv_src.txt', '/tmp/mv_dst.txt'], mode: 'manpage_fs',
    expectExit: 0, expectOut: '', expectErr: '',
    nonNativeReason: 'requires NetBSD <sys/extattr.h>' },
  { name: 'rm',       args: ['/tmp/rmfile.txt'], mode: 'manpage_fs',
    expectExit: 0, expectOut: '', expectErr: '',
    nonNativeReason: 'requires NetBSD BSD fts/stat flags (UF_IMMUTABLE)' },
  { name: 'sort',     args: ['/tmp/a.txt'], mode: 'manpage',
    expectExit: 0, expectOut: 'apple\napple\nbanana\ncherry\ndate\nelderberry\nfig\n', expectErr: '',
    nonNativeReason: 'requires NetBSD <util.h>' },
  { name: 'tail',     args: ['-n', '3', '/tmp/a.txt'], mode: 'manpage',
    expectExit: 0, expectOut: 'date\nfig\nelderberry\n', expectErr: '',
    nonNativeReason: 'requires NetBSD <sys/event.h> (kqueue)' },
  { name: 'test',     args: ['42', '-gt', '7', '-a', 'abc', '=', 'abc'], mode: 'manpage',
    expectExit: 0, expectOut: '', expectErr: '',
    nonNativeReason: 'requires NetBSD st_mtimespec in newerf()' },
];

function runSingle(spec) {
  const hostDir = fs.mkdtempSync(path.join(os.tmpdir(), 't5diff-'));
  try {
    fs.mkdirSync(path.join(hostDir, 'dir'), { recursive: true });
    fs.mkdirSync(path.join(hostDir, 'rmdtest'), { recursive: true });
    fs.writeFileSync(path.join(hostDir, 'a.txt'), SAMPLE_A);
    fs.writeFileSync(path.join(hostDir, 'b.txt'), SAMPLE_B);
    fs.writeFileSync(path.join(hostDir, 'c.txt'), SAMPLE_C);
    fs.writeFileSync(path.join(hostDir, 'rmfile.txt'), 'bye\n');
    fs.writeFileSync(path.join(hostDir, 'mv_src.txt'), 'move me\n');
    fs.writeFileSync(path.join(hostDir, 'dir/one.txt'), '1\n');
    fs.writeFileSync(path.join(hostDir, 'dir/two.txt'), 'hello world\n');

    const memfs = new InMemoryFS();
    memfs.mkdirp('/bin');
    memfs.mkdirp('/tmp/dir');
    memfs.mkdirp('/tmp/rmdtest');
    memfs.addFile('/tmp/a.txt', SAMPLE_A);
    memfs.addFile('/tmp/b.txt', SAMPLE_B);
    memfs.addFile('/tmp/c.txt', SAMPLE_C);
    memfs.addFile('/tmp/rmfile.txt', 'bye\n');
    memfs.addFile('/tmp/mv_src.txt', 'move me\n');
    memfs.addFile('/tmp/dir/one.txt', '1\n');
    memfs.addFile('/tmp/dir/two.txt', 'hello world\n');
    const elfPath = path.join(BIN_DIR, spec.name);
    memfs.addFile('/bin/' + spec.name, fs.readFileSync(elfPath), 0o755);

    if (spec.mode === 'native_pwd') memfs.cwd = '/tmp';

    const envObj = { PATH: '/bin:/usr/bin', HOME: '/tmp', LC_ALL: 'C', TZ: 'UTC0' };
    const envArr = ['PATH=/bin:/usr/bin', 'HOME=/tmp', 'LC_ALL=C', 'TZ=UTC0'];

    const gRes = runNetbsdProgram({
      execPath: '/bin/' + spec.name,
      argv: ['/bin/' + spec.name, ...spec.args],
      envp: envArr,
      stdin: spec.stdin || '',
      fs: memfs,
      maxSteps: 300000000,
    });

    let match = false;
    let refSource = 'native-netbsd-host';
    let refOut = '';
    let refExit = 0;

    if (spec.mode.startsWith('native')) {
      const hostBin = path.join(HOST_NB_DIR, spec.name);
      const hostArgs = spec.args.map(a => a.replace(/^\/tmp/, hostDir));
      const hRes = spawnSync(hostBin, hostArgs, {
        cwd: spec.mode === 'native_pwd' ? '/tmp' : undefined,
        input: spec.stdin || '',
        env: envObj,
        encoding: 'utf8',
      });
      refExit = hRes.status;
      refOut = (hRes.stdout || '').split(hostDir).join('/tmp');
      if (spec.mode === 'native_env') {
        const hLines = refOut.trim().split('\n').sort().join('\n');
        const gLines = gRes.stdoutText.trim().split('\n').sort().join('\n');
        match = (gRes.exitStatus === refExit && gLines === hLines && gRes.stderrText === (hRes.stderr || ''));
      } else if (spec.mode === 'native_fs') {
        let ok = (gRes.exitStatus === refExit && gRes.stdoutText === refOut && gRes.stderrText === (hRes.stderr || ''));
        if (spec.name === 'mkdir') ok = ok && !!(memfs.resolve('/tmp/mktest') && memfs.resolve('/tmp/mktest').node && memfs.resolve('/tmp/mktest').node.type === 'dir');
        if (spec.name === 'rmdir') ok = ok && !(memfs.resolve('/tmp/rmdtest') && memfs.resolve('/tmp/rmdtest').node);
        match = ok;
      } else {
        // Exact byte-for-byte comparison against native NetBSD binary (including wc column widths and pwd!)
        match = (gRes.exitStatus === refExit && gRes.stdoutText === refOut && gRes.stderrText === (hRes.stderr || ''));
      }
    } else {
      refSource = 'computed-independently-on-host';
      refExit = spec.expectExit;
      refOut = spec.expectOut;
      let ok = (gRes.exitStatus === spec.expectExit && gRes.stdoutText === spec.expectOut && gRes.stderrText === spec.expectErr);
      if (spec.mode === 'manpage_fs') {
        if (spec.name === 'rm') ok = ok && !(memfs.resolve('/tmp/rmfile.txt') && memfs.resolve('/tmp/rmfile.txt').node);
        if (spec.name === 'cp') {
          const n = memfs.resolve('/tmp/c_copy.txt') && memfs.resolve('/tmp/c_copy.txt').node;
          ok = ok && !!n && new TextDecoder().decode(n.data) === SAMPLE_C;
        }
        if (spec.name === 'mv') {
          const dst = memfs.resolve('/tmp/mv_dst.txt') && memfs.resolve('/tmp/mv_dst.txt').node;
          const src = memfs.resolve('/tmp/mv_src.txt') && memfs.resolve('/tmp/mv_src.txt').node;
          ok = ok && !!dst && !src && new TextDecoder().decode(dst.data) === 'move me\n';
        }
      }
      match = ok;
    }

    return {
      name: spec.name,
      pass: match,
      refSource,
      nonNativeReason: spec.nonNativeReason || null,
      exitStatus: gRes.exitStatus,
      refExit,
      steps: gRes.steps,
      guestOut: gRes.stdoutText,
      refOut,
      guestErr: gRes.stderrText,
    };
  } finally {
    fs.rmSync(hostDir, { recursive: true, force: true });
  }
}

if (process.argv[2] === '--one') {
  const spec = PROG_TESTS.find(p => p.name === process.argv[3]);
  console.log(JSON.stringify(runSingle(spec)));
  process.exit(0);
}
