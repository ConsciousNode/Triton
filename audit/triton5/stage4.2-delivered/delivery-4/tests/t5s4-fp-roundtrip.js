'use strict';
/**
 * Triton 5.0 Stage 4 — Test 5: Floating-Point Round-Trip Through NetBSD libc
 * (`printf` / `snprintf` and `strtod`) on Stage-2/3 TritonWASM core
 * ConsciousNode SoftWorks — MIT License
 *
 * Tests 20 IEEE 754 edge cases (+0, -0, +Inf, -Inf, qNaN, smallest/largest
 * subnormal, DBL_MIN, DBL_MAX, powers of 2/10, rounding ties) PLUS N seeded
 * random IEEE 754 binary64 doubles through NetBSD's own libc snprintf("%.17g")
 * and strtod(), comparing every formatted string and parsed 64-bit bit-pattern
 * bit-for-bit against the host GCC reference.
 *
 * Supports seeded parallel batches (--count=2000 --batches=2) and combines
 * per-batch FNV-1a hashes into a deterministic SHA-256 digest.
 * Per Rule 8: status is PASS only when bitExactMatch && count >= 100000;
 * smaller sweeps record status PARTIAL honestly with measured ms/double.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawn } = require('child_process');
const { runNetbsdProgram } = require('../kernel/run-netbsd');

const ROOT = path.resolve(__dirname, '../..');
const GCC = path.join(ROOT, 'delivery-4/tools/bin/triton5--netbsd-gcc');
const TMP = path.join(ROOT, 'work/tmp-tests/fp-test');
fs.mkdirSync(TMP, { recursive: true });

let COUNT = 2000;
let START = 0;
let BATCHES = 1;
let WORKER = false;
for (const a of process.argv.slice(2)) {
  if (a.startsWith('--count=')) COUNT = parseInt(a.slice(8), 10) || 2000;
  if (a.startsWith('--start=')) START = parseInt(a.slice(8), 10) || 0;
  if (a.startsWith('--batches=')) BATCHES = Math.max(1, parseInt(a.slice(10), 10) || 1);
  if (a === '--worker') WORKER = true;
}

const cSrc = `
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <math.h>

static uint64_t xorshift64(uint64_t *s) {
  uint64_t x = *s;
  x ^= x << 13;
  x ^= x >> 7;
  x ^= x << 17;
  *s = x;
  return x;
}

static uint64_t d2u(double d) {
  uint64_t u;
  memcpy(&u, &d, 8);
  return u;
}

static double u2d(uint64_t u) {
  double d;
  memcpy(&d, &u, 8);
  return d;
}

static uint64_t fnv1a_update(uint64_t h, const void *data, size_t n) {
  const unsigned char *p = (const unsigned char *)data;
  for (size_t i = 0; i < n; i++) {
    h ^= (uint64_t)p[i];
    h *= 1099511628211ULL;
  }
  return h;
}

static const uint64_t EDGES[] = {
  0x0000000000000000ULL, /* +0.0 */
  0x8000000000000000ULL, /* -0.0 */
  0x0000000000000001ULL, /* smallest +subnormal */
  0x8000000000000001ULL, /* smallest -subnormal */
  0x000FFFFFFFFFFFFFULL, /* largest +subnormal (2.2250738585072009e-308) */
  0x0010000000000000ULL, /* DBL_MIN */
  0x7FEFFFFFFFFFFFFFULL, /* DBL_MAX */
  0xFFEFFFFFFFFFFFFFULL, /* -DBL_MAX */
  0x7FF0000000000000ULL, /* +Inf */
  0xFFF0000000000000ULL, /* -Inf */
  0x7FF8000000000000ULL, /* qNaN */
  0x3FF0000000000000ULL, /* 1.0 */
  0xBFF0000000000000ULL, /* -1.0 */
  0x3FD5555555555555ULL, /* 1/3 */
  0x400921FB54442D18ULL, /* pi */
  0x4024000000000000ULL, /* 10.0 */
  0x4059000000000000ULL, /* 100.0 */
  0x3F847AE147AE147BULL, /* 0.01 */
  0x4330000000000000ULL, /* 2^52 */
  0x4330000000000001ULL, /* 2^52 + 1 */
};

int main(int argc, char **argv) {
  int count = (argc > 1) ? atoi(argv[1]) : 2000;
  int start = (argc > 2) ? atoi(argv[2]) : 0;
  uint64_t seed = 0x545249544F4E35ULL;
  uint64_t str_hash = 14695981039346656037ULL;
  uint64_t bit_hash = 14695981039346656037ULL;
  int exact_rt = 0;
  int edge_ok = 0;
  int n_edges = (start == 0) ? (int)(sizeof(EDGES) / sizeof(EDGES[0])) : 0;
  char buf[64];

  for (int i = 0; i < n_edges; i++) {
    uint64_t u = EDGES[i];
    double d = u2d(u);
    int is_nan = (d != d);
    int len = snprintf(buf, sizeof(buf), "%.17g", d);
    double d2 = strtod(buf, NULL);
    uint64_t u2 = d2u(d2);
    if (is_nan) {
      if (d2 != d2) edge_ok++;
    } else if (u2 == u) {
      edge_ok++;
    }
    str_hash = fnv1a_update(str_hash, buf, (size_t)len);
    uint64_t norm = (d2 != d2) ? 0x7FF8000000000000ULL : u2;
    bit_hash = fnv1a_update(bit_hash, &norm, 8);
  }

  /* Advance PRNG deterministically to batch start index */
  for (int i = 0; i < start; i++) (void)xorshift64(&seed);

  for (int i = 0; i < count; i++) {
    uint64_t u = xorshift64(&seed);
    if (((u >> 52) & 0x7FFULL) == 0x7FFULL && (u & 0x000FFFFFFFFFFFFFULL) != 0) {
      u = 0x7FF8000000000000ULL;
    }
    double d = u2d(u);
    int len = snprintf(buf, sizeof(buf), "%.17g", d);
    double d2 = strtod(buf, NULL);
    uint64_t u2 = d2u(d2);
    if ((d != d && d2 != d2) || u2 == u) exact_rt++;
    str_hash = fnv1a_update(str_hash, buf, (size_t)len);
    uint64_t norm = (d2 != d2) ? 0x7FF8000000000000ULL : u2;
    bit_hash = fnv1a_update(bit_hash, &norm, 8);
  }

  printf("start=%d edges=%d/%d rt=%d/%d str_hash=%08x%08x bit_hash=%08x%08x\\n",
         start, edge_ok, n_edges, exact_rt, count,
         (unsigned)(str_hash >> 32), (unsigned)(str_hash & 0xFFFFFFFFU),
         (unsigned)(bit_hash >> 32), (unsigned)(bit_hash & 0xFFFFFFFFU));
  return (edge_ok == n_edges && exact_rt == count) ? 0 : 1;
}
`;

const cFile = path.join(TMP, 'fp_rt.c');
const hostBin = path.join(TMP, 'fp_rt_host');
const t5Bin = path.join(TMP, 'fp_rt_t5.elf');

if (!WORKER) {
  fs.writeFileSync(cFile, cSrc);
  execFileSync('gcc', ['-O2', cFile, '-o', hostBin, '-lm'], { stdio: 'pipe' });
  execFileSync(GCC, ['-O2', '-static', cFile, '-o', t5Bin], { stdio: 'pipe' });
}

if (WORKER || BATCHES === 1) {
  const hostOut = execFileSync(hostBin, [String(COUNT), String(START)], { encoding: 'utf8' }).trim();
  const t0 = Date.now();
  const t5Res = runNetbsdProgram({
    execPath: '/bin/fp_rt',
    hostBinaryPath: t5Bin,
    argv: ['/bin/fp_rt', String(COUNT), String(START)],
    useWasm: true,
    maxSteps: 50000000000,
  });
  const elapsedMs = Date.now() - t0;
  const t5Out = t5Res.stdoutText.trim();
  const bitExact = (t5Res.exitStatus === 0 && t5Out === hostOut);
  const resObj = { start: START, count: COUNT, bitExact, hostOut, t5Out, steps: t5Res.steps, elapsedMs };
  if (WORKER) {
    console.log(JSON.stringify(resObj));
    process.exit(bitExact ? 0 : 1);
  }
  const msPerDouble = +(elapsedMs / (COUNT + (START === 0 ? 20 : 0))).toFixed(2);
  const status = !bitExact ? 'FAIL' : (COUNT >= 100000 ? 'PASS' : 'PARTIAL');
  console.log(`Host:    ${hostOut}`);
  console.log(`Triton5: ${t5Out} (${t5Res.steps} steps, ${elapsedMs} ms, ${msPerDouble} ms/double on WASM)`);
  console.log(`Test 5 FP round-trip (${COUNT} seeded doubles + 20 edges): ${status}`);
  const rec = {
    test: 't5s4-05-fp-printf-strtod-roundtrip',
    status,
    measured: {
      core: 'TritonWASM',
      seededDoubles: COUNT,
      targetDoubles: 100000,
      edgeCases: 20,
      hostOut,
      triton5Out: t5Out,
      bitExactMatch: bitExact,
      steps: t5Res.steps,
      elapsedMs,
      msPerDouble,
    },
  };
  fs.appendFileSync(path.join(ROOT, 'delivery-4/results.jsonl'), JSON.stringify(rec) + '\n');
  if (!bitExact) process.exit(1);
} else {
  // Spawn BATCHES parallel workers on TritonWASM and combine their hashes
  const perBatch = Math.floor(COUNT / BATCHES);
  const jobs = [];
  const wallT0 = Date.now();
  for (let b = 0; b < BATCHES; b++) {
    const start = START + b * perBatch;
    const cnt = (b === BATCHES - 1) ? (COUNT - b * perBatch) : perBatch;
    jobs.push(new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [__filename, '--worker', `--start=${start}`, `--count=${cnt}`], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '', err = '';
      child.stdout.on('data', d => out += d);
      child.stderr.on('data', d => err += d);
      child.on('close', code => {
        try {
          resolve({ code, data: JSON.parse(out.trim()) });
        } catch (e) {
          reject(new Error(`worker ${b} failed (code=${code}): ${err || out}`));
        }
      });
    }));
  }
  Promise.all(jobs).then(results => {
    const wallMs = Date.now() - wallT0;
    const allExact = results.every(r => r.code === 0 && r.data.bitExact);
    const totalSteps = results.reduce((a, r) => a + r.data.steps, 0);
    const sumCpuMs = results.reduce((a, r) => a + r.data.elapsedMs, 0);
    const hostCombinedHash = crypto.createHash('sha256').update(results.map(r => r.data.hostOut).join('\n')).digest('hex');
    const t5CombinedHash = crypto.createHash('sha256').update(results.map(r => r.data.t5Out).join('\n')).digest('hex');
    const msPerDoubleCpu = +(sumCpuMs / (COUNT + 20)).toFixed(2);
    const msPerDoubleWall = +(wallMs / (COUNT + 20)).toFixed(2);
    const status = !(allExact && hostCombinedHash === t5CombinedHash) ? 'FAIL' : (COUNT >= 100000 ? 'PASS' : 'PARTIAL');

    for (const r of results) {
      console.log(`Batch start=${r.data.start} count=${r.data.count}: exact=${r.data.bitExact} steps=${r.data.steps} ms=${r.data.elapsedMs}`);
      console.log(`  Host:    ${r.data.hostOut}`);
      console.log(`  Triton5: ${r.data.t5Out}`);
    }
    console.log(`Combined SHA-256 Host:    ${hostCombinedHash}`);
    console.log(`Combined SHA-256 Triton5: ${t5CombinedHash}`);
    console.log(`Total: ${COUNT} seeded doubles + 20 edges | ${totalSteps} steps | wall=${wallMs} ms (${msPerDoubleWall} ms/double wall, ${msPerDoubleCpu} ms/double core) | status=${status}`);

    const rec = {
      test: 't5s4-05-fp-printf-strtod-roundtrip',
      status,
      measured: {
        core: 'TritonWASM',
        batches: BATCHES,
        seededDoubles: COUNT,
        targetDoubles: 100000,
        edgeCases: 20,
        bitExactMatch: allExact && hostCombinedHash === t5CombinedHash,
        hostCombinedSha256: hostCombinedHash,
        triton5CombinedSha256: t5CombinedHash,
        totalSteps,
        wallMs,
        sumCpuMs,
        msPerDoubleCore: msPerDoubleCpu,
        msPerDoubleWall,
        batchDetails: results.map(r => r.data),
      },
    };
    fs.appendFileSync(path.join(ROOT, 'delivery-4/results.jsonl'), JSON.stringify(rec) + '\n');
    if (!allExact || hostCombinedHash !== t5CombinedHash) process.exit(1);
  }).catch(err => {
    console.error(err);
    process.exit(1);
  });
}
