'use strict';
/**
 * Triton 5.0 Stage 4 — NetBSD Stand-In Kernel Runner (`kernel/run-netbsd.js`)
 * ConsciousNode SoftWorks — MIT License
 *
 * Boots `t5kern.elf` on the unmodified Stage 2 `triton5.html` machine with
 * balanced-3^7 paging (2,187 trytes/page) and the Host File Bridge MMIO+DMA
 * device attached, then executes a statically linked NetBSD ELF32 binary.
 */

const fs = require('fs');
const path = require('path');
const elf = require('../tcc5/elf');
const { InMemoryFS, HostFileBridge } = require('./file-bridge');

let _cachedT = null;
function loadTriton5(htmlPath) {
  if (_cachedT) return _cachedT;
  const t3CommonPath = path.resolve(__dirname, '../../work/triton/tests/t3-common.js');
  const { loadHtmlModule } = require(t3CommonPath);
  const absHtml = htmlPath || path.resolve(__dirname, '../triton5.html');
  _cachedT = loadHtmlModule(absHtml).T;
  return _cachedT;
}

function loadKernelIntoCpu(cpu, kernElfBuf) {
  const e = elf.readELF32(kernElfBuf);
  if (e.machine !== elf.EM_TRITON5) {
    throw new Error('t5kern.elf has wrong e_machine: ' + e.machine);
  }
  for (const ph of e.phdrs) {
    if (ph.type !== elf.PT_LOAD) continue;
    const base = ph.paddr;
    if (ph.flags & elf.PF_X) {
      const nTrytes = ph.filesz >> 1;
      for (let i = 0; i < nTrytes; i++) {
        let v = kernElfBuf[ph.offset + i * 2] | (kernElfBuf[ph.offset + i * 2 + 1] << 8);
        if (v >= 32768) v -= 65536;
        cpu.mem[base + i] = v;
      }
      for (let i = nTrytes; i < ph.memsz; i++) cpu.mem[base + i] = 0;
    } else {
      for (let i = 0; i < ph.filesz; i++) {
        cpu.mem[base + i] = kernElfBuf[ph.offset + i];
      }
      for (let i = ph.filesz; i < ph.memsz; i++) cpu.mem[base + i] = 0;
    }
  }
  cpu.pc = e.entry - 1093;
  return e;
}

/**
 * Execute a NetBSD binary on Triton 5 via t5kern.
 * @param {Object} opts
 * @param {string} opts.execPath      Path inside InMemoryFS (e.g. '/bin/echo')
 * @param {string[]} [opts.argv]      Full argv (default: [execPath])
 * @param {string[]} [opts.envp]      Environment strings (default: ['PATH=/bin:/usr/bin', 'HOME=/tmp', 'TZ=UTC0'])
 * @param {Buffer|string} [opts.stdin]
 * @param {InMemoryFS} [opts.fs]      Pre-populated filesystem (if omitted, created & populated with binary)
 * @param {string} [opts.hostBinaryPath] Host path to ELF binary to install at opts.execPath if not already in fs
 * @param {number} [opts.maxSteps]    Max CPU instructions (default: 50_000_000)
 * @param {string} [opts.kernelPath]  Path to t5kern.elf
 * @param {boolean} [opts.recordDma]  Record all DMA ranges in bridge.dmaLog
 * @param {Function} [opts.preRunHook] Optional hook(cpu, bridge) called after kernel load, before cpu.run
 */
function runNetbsdProgram(opts) {
  const T = loadTriton5(opts.htmlPath);
  const kernPath = opts.kernelPath || path.resolve(__dirname, 't5kern.elf');
  const kernBuf = fs.readFileSync(kernPath);

  const memfs = opts.fs || new InMemoryFS();
  const execPath = opts.execPath || '/bin/prog';
  if (opts.hostBinaryPath && !(memfs.resolve(execPath) && memfs.resolve(execPath).node)) {
    memfs.addFile(execPath, fs.readFileSync(opts.hostBinaryPath), 0o755);
  }
  if (!(memfs.resolve('/tmp') && memfs.resolve('/tmp').node)) memfs.mkdirp('/tmp');

  const argv = opts.argv || [execPath];
  const envp = opts.envp || ['PATH=/bin:/usr/bin', 'HOME=/tmp', 'LC_ALL=C', 'TZ=UTC0'];
  const stdinBuf = opts.stdin !== undefined
    ? (Buffer.isBuffer(opts.stdin) ? opts.stdin : Buffer.from(String(opts.stdin), 'utf8'))
    : Buffer.alloc(0);

  const cpu = opts.useWasm
    ? T.TritonWASM.createSync({ ramSize: 12500000, pageSize: 2187, mmuMode: 'balanced' })
    : new T.TritonJS({ ramSize: 12500000, pageSize: 2187, mmuMode: 'balanced' });

  loadKernelIntoCpu(cpu, kernBuf);

  const bridge = new HostFileBridge(memfs, {
    execPath,
    argv,
    envp,
    stdin: stdinBuf,
    recordDma: !!opts.recordDma,
  });
  bridge.attach(cpu);

  if (opts.preRunHook) opts.preRunHook(cpu, bridge);

  const maxSteps = opts.maxSteps || 150000000;
  let steps = 0;
  if (opts.useWasm) {
    const BATCH = 1000000;
    while (!cpu.halted && steps < maxSteps) {
      const chunk = Math.min(BATCH, maxSteps - steps);
      const ran = cpu.run(chunk);
      steps += ran;
      if (ran === 0) break;
    }
  } else {
    const BATCH = 100000;
    while (!cpu.halted && steps < maxSteps) {
      const chunk = Math.min(BATCH, maxSteps - steps);
      for (let i = 0; i < chunk; i++) {
        if (cpu.halted) break;
        cpu.step();
        steps++;
      }
    }
  }

  return {
    halted: cpu.halted,
    timedOut: !cpu.halted && steps >= maxSteps,
    steps,
    exitStatus: bridge.exitStatus,
    exitSignal: bridge.exitSignal,
    stdout: Buffer.from(bridge.stdout || []),
    stderr: Buffer.from(bridge.stderr || []),
    stdoutText: bridge.getStdoutString(),
    stderrText: bridge.getStderrString(),
    dmaLog: bridge.dmaLog,
    fs: memfs,
    cpu,
    bridge,
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 1) {
    console.error('Usage: node run-netbsd.js <host-elf-path> [arg1 arg2 ...]');
    process.exit(1);
  }
  const hostBin = path.resolve(args[0]);
  const binName = path.basename(hostBin);
  const execPath = '/bin/' + binName;
  const res = runNetbsdProgram({
    execPath,
    hostBinaryPath: hostBin,
    argv: [execPath, ...args.slice(1)],
    maxSteps: 300000000,
  });
  if (res.stdout.length) process.stdout.write(res.stdout);
  if (res.stderr.length) process.stderr.write(res.stderr);
  if (res.timedOut) {
    console.error(`[run-netbsd] TIMED OUT after ${res.steps} steps (pc=${res.cpu.pc}, priv=${res.cpu.priv}, pgEn=${res.cpu.pgEn})`);
    process.exit(124);
  }
  if (res.exitSignal) {
    console.error(`[run-netbsd] terminated by signal ${res.exitSignal} after ${res.steps} steps`);
    process.exit(128 + res.exitSignal);
  }
  process.exit(res.exitStatus === null ? 1 : res.exitStatus);
}

module.exports = { loadTriton5, loadKernelIntoCpu, runNetbsdProgram };
