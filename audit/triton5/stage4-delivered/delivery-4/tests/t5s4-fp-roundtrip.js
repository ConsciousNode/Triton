'use strict';
/**
 * Triton 5.0 Stage 4 — Test 5: Floating-Point Round-Trip Through NetBSD libc
 * (`printf` / `snprintf` and `strtod`)
 * ConsciousNode SoftWorks — MIT License
 *
 * Tests edge cases (+0, -0, +Inf, -Inf, NaN, smallest/largest subnormal,
 * DBL_MIN, DBL_MAX, powers of 2 and 10, half-way rounding ties) PLUS
 * N seeded random IEEE 754 binary64 doubles (default N=2000; pass --count=100000
 * for full 100k sweep) through NetBSD's own libc snprintf("%.17g") and strtod(),
 * comparing every formatted string and parsed 64-bit IEEE bit-pattern against
 * the host reference bit-for-bit.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { runNetbsdProgram } = require('../kernel/run-netbsd');

const ROOT = path.resolve(__dirname, '../..');
const GCC = path.join(ROOT, 'delivery-4/tools/bin/triton5--netbsd-gcc');
const TMP = path.join(ROOT, 'work/tmp-tests/fp-test');
fs.mkdirSync(TMP, { recursive: true });

let COUNT = 2000;
for (const a of process.argv.slice(2)) {
  if (a.startsWith('--count=')) COUNT = parseInt(a.slice(8), 10) || 2000;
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
  0x000FFFFFFFFFFFFFULL, /* largest +subnormal */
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
  uint64_t seed = 0x545249544F4E35ULL;
  uint64_t str_hash = 14695981039346656037ULL;
  uint64_t bit_hash = 14695981039346656037ULL;
  int exact_rt = 0;
  int edge_ok = 0;
  int n_edges = (int)(sizeof(EDGES) / sizeof(EDGES[0]));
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

  for (int i = 0; i < count; i++) {
    uint64_t u = xorshift64(&seed);
    /* Avoid non-canonical signaling NaN payloads; keep finite + inf + canonical qNaN */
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

  printf("edges=%d/%d rt=%d/%d str_hash=%08x%08x bit_hash=%08x%08x\\n",
         edge_ok, n_edges, exact_rt, count,
         (unsigned)(str_hash >> 32), (unsigned)(str_hash & 0xFFFFFFFFU),
         (unsigned)(bit_hash >> 32), (unsigned)(bit_hash & 0xFFFFFFFFU));
  return (edge_ok == n_edges && exact_rt == count) ? 0 : 1;
}
`;

const cFile = path.join(TMP, 'fp_rt.c');
const hostBin = path.join(TMP, 'fp_rt_host');
const t5Bin = path.join(TMP, 'fp_rt_t5.elf');
fs.writeFileSync(cFile, cSrc);

execFileSync('gcc', ['-O2', cFile, '-o', hostBin, '-lm'], { stdio: 'pipe' });
execFileSync(GCC, ['-O2', '-static', cFile, '-o', t5Bin], { stdio: 'pipe' });

const hostOut = execFileSync(hostBin, [String(COUNT)], { encoding: 'utf8' }).trim();
const t0 = Date.now();
const t5Res = runNetbsdProgram({
  execPath: '/bin/fp_rt',
  hostBinaryPath: t5Bin,
  argv: ['/bin/fp_rt', String(COUNT)],
  maxSteps: 1000000000,
});
const elapsedMs = Date.now() - t0;
const t5Out = t5Res.stdoutText.trim();
const pass = (t5Res.exitStatus === 0 && t5Out === hostOut);

console.log(`Host:    ${hostOut}`);
console.log(`Triton5: ${t5Out} (${t5Res.steps} steps, ${elapsedMs} ms)`);
console.log(`Test 5 FP round-trip (${COUNT} seeded doubles + 20 edge cases): ${pass ? 'PASS' : 'FAIL'}`);

const rec = {
  test: 't5s4-05-fp-printf-strtod-roundtrip',
  status: pass ? 'PASS' : 'FAIL',
  measured: {
    seededDoubles: COUNT,
    edgeCases: 20,
    hostOut,
    triton5Out: t5Out,
    bitExactMatch: t5Out === hostOut,
    steps: t5Res.steps,
    elapsedMs,
  },
};
fs.appendFileSync(path.join(ROOT, 'delivery-4/results.jsonl'), JSON.stringify(rec) + '\n');
if (!pass) process.exit(1);
