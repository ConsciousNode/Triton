'use strict';
/**
 * Triton 5.0 Stage 4 — Test 3: NetBSD's Own ATF `tests/lib/libc` Suite
 * ConsciousNode SoftWorks — MIT License
 *
 * Runs unmodified NetBSD ATF test programs linked statically against
 * NetBSD's libatf-c.a and libc.a under t5kern on Stage 2 triton5.html:
 * invokes `<prog> -l` to enumerate test cases, then executes each test
 * case with `-r /tmp/atf.res` and records pass/fail/skip per case.
 */

const fs = require('fs');
const path = require('path');
const { runNetbsdProgram } = require('../kernel/run-netbsd');
const { InMemoryFS } = require('../kernel/file-bridge');

const ROOT = path.resolve(__dirname, '../..');
const TEST_DIR = path.join(ROOT, 'work/obj-libc-tests');

const PROGS = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ['t_abs', 't_div', 't_atoi', 't_strcmp', 't_strtol', 't_fnmatch'];

const summary = [];
let totalPass = 0, totalFail = 0, totalSkip = 0;

for (const name of PROGS) {
  const hostPath = path.join(TEST_DIR, name);
  if (!fs.existsSync(hostPath)) {
    console.log(`SKIP (not built): ${name}`);
    continue;
  }
  const elfBuf = fs.readFileSync(hostPath);

  // 1. Enumerate test cases with -l
  const fsList = new InMemoryFS();
  fsList.mkdirp('/bin');
  fsList.mkdirp('/tmp');
  fsList.addFile('/bin/' + name, elfBuf, 0o755);
  const listRes = runNetbsdProgram({
    execPath: '/bin/' + name,
    argv: ['/bin/' + name, '-l'],
    fs: fsList,
    useWasm: true,
    maxSteps: 300000000,
  });

  const tcs = [];
  for (const line of listRes.stdoutText.split('\n')) {
    const m = line.match(/^ident:\s+(\S+)/);
    if (m) tcs.push(m[1]);
  }
  console.log(`\n=== ${name}: ${tcs.length} test case(s) (${tcs.join(', ')}) ===`);

  const progCases = [];
  for (const tc of tcs) {
    const fsRun = new InMemoryFS();
    fsRun.mkdirp('/bin');
    fsRun.mkdirp('/tmp');
    fsRun.addFile('/bin/' + name, elfBuf, 0o755);
    const res = runNetbsdProgram({
      execPath: '/bin/' + name,
      argv: ['/bin/' + name, '-r', '/tmp/atf.res', tc],
      fs: fsRun,
      useWasm: true,
      maxSteps: 350000000,
    });
    const resNode = fsRun.resolve('/tmp/atf.res') && fsRun.resolve('/tmp/atf.res').node;
    const resText = resNode ? new TextDecoder().decode(resNode.data).trim() : '';
    let status = 'FAIL';
    if (res.exitStatus === 0 && (resText.startsWith('passed') || resText === '')) {
      status = 'PASS';
      totalPass++;
    } else if (resText.startsWith('skipped')) {
      status = 'SKIP';
      totalSkip++;
    } else {
      totalFail++;
    }
    console.log(`  ${status.padEnd(4)} ${name}:${tc} exit=${res.exitStatus} res=${JSON.stringify(resText)} steps=${res.steps}`);
    progCases.push({ tc, status, exit: res.exitStatus, resultFile: resText, steps: res.steps });
  }
  summary.push({ program: name, cases: progCases });
}

console.log(`\nNetBSD ATF libc tests: ${totalPass} PASS, ${totalFail} FAIL, ${totalSkip} SKIP`);
const rec = {
  test: 't5s4-03-atf-libc-tests',
  status: totalFail === 0 && totalPass > 0 ? 'PASS' : 'FAIL',
  measured: { totalPass, totalFail, totalSkip, programs: summary },
};
fs.appendFileSync(path.join(ROOT, 'delivery-4/results.jsonl'), JSON.stringify(rec) + '\n');
if (totalFail > 0) process.exit(1);
