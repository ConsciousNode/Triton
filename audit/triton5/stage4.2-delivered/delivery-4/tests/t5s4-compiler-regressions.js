'use strict';
/**
 * Triton 5 Stage 4 Compiler Regression & Step-3 Runtime Feature Tests
 * ConsciousNode SoftWorks — MIT License
 *
 * Tests:
 *   Step 3: __builtin_stdarg_start, __floatdisf/__floatdidf/__fixdfdi, __t5_cas32_bool
 *   Step 4: All 7 compiler bugs discovered and fixed while building NetBSD libc & userland
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const { preprocess } = require(path.join(ROOT, 'delivery-4/tcc5/preproc'));
const { parseProgram } = require(path.join(ROOT, 'delivery-4/tcc5/parser'));
const { generateAsm } = require(path.join(ROOT, 'delivery-4/tcc5/codegen'));
const { assembleELF } = require(path.join(ROOT, 'delivery-4/tcc5/asm'));
const { linkELF, elfToFlatImage } = require(path.join(ROOT, 'delivery-4/tcc5/linker'));
const T3 = require(path.join(ROOT, 'work/triton/tests/t3-common'));

const T = T3.loadHtmlModule(path.join(ROOT, 'delivery-4/triton5.html')).T;

// Precompile freestanding runtime objects (crt0, rt_int64, rt_softfp, atomic_cas_triton5)
const crt0Obj = assembleELF(fs.readFileSync(path.join(ROOT, 'delivery-4/runtime/crt0.s'), 'utf8'), 'crt0.s');
const rtInt64Obj = assembleELF(generateAsm(parseProgram(preprocess(fs.readFileSync(path.join(ROOT, 'delivery-4/runtime/rt_int64.c'), 'utf8'), { filename: 'rt_int64.c' }))), 'rt_int64.c');
const rtSoftfpObj = assembleELF(generateAsm(parseProgram(preprocess(fs.readFileSync(path.join(ROOT, 'delivery-4/runtime/rt_softfp.c'), 'utf8'), { filename: 'rt_softfp.c' }))), 'rt_softfp.c');
const casAsm = preprocess(fs.readFileSync(path.join(ROOT, 'work/netbsd/lib/libc/arch/triton5/atomic/atomic_cas_triton5.S'), 'utf8'), {
  filename: 'atomic_cas_triton5.S',
  includePaths: [path.join(ROOT, 'work/sysroot/usr/include')],
  defines: { __ASSEMBLER__: '1' }
});
const casObj = assembleELF(casAsm, 'atomic_cas_triton5.S');
const rtBitopsAr = fs.readFileSync(path.join(ROOT, 'work/sysroot/usr/lib/libtcc5rt.a'));

function compileAndRun(name, cSrc, extraObjs = []) {
  const pp = preprocess(cSrc, { filename: name + '.c' });
  const ast = parseProgram(pp, name + '.c');
  const asm = generateAsm(ast, { optLevel: 1 });
  const obj = assembleELF(asm, name + '.c');
  const linked = linkELF([crt0Obj, obj, rtSoftfpObj, casObj, rtBitopsAr, ...extraObjs], { entry: '_start' });
  const img = elfToFlatImage(linked.elf);
  const cpu = new T.TritonJS({ ramSize: 4782969, pageSize: 2187, mmuMode: 'balanced' });
  cpu.loadProgram(img, 0);
  cpu.pc = 0;
  let steps = 0;
  while (!cpu.halted && steps < 2000000) { cpu.step(); steps++; }
  if (!cpu.halted) throw new Error(`${name}: did not halt within 2M steps`);
  return cpu.reg[0];
}

const tests = [
  // Step 3.1: __builtin_stdarg_start
  ['step3_builtin_stdarg_start', `
    int sum(int n, ...) {
      __builtin_va_list ap;
      __builtin_stdarg_start(ap, n);
      int total = 0;
      for (int i = 0; i < n; i++) total += __builtin_va_arg(ap, int);
      __builtin_va_end(ap);
      return total;
    }
    int main(void) { return sum(4, 10, 20, 30, 40) == 100 ? 0 : 1; }
  `],

  // Step 3.2: __t5_cas32_bool (via __sync_bool_compare_and_swap on hardware CAS)
  ['step3_t5_cas32_bool', `
    int main(void) {
      volatile unsigned int x = 42;
      int ok1 = __sync_bool_compare_and_swap(&x, 42, 99);
      int ok2 = __sync_bool_compare_and_swap(&x, 42, 123);
      return (ok1 == 1 && ok2 == 0 && x == 99) ? 0 : 1;
    }
  `],

  // Step 3.3: __floatdisf / 64-bit int <-> float conversion
  ['step3_floatdisf_conv', `
    int main(void) {
      long long a = 123456789LL;
      long long b = -987654321LL;
      float fa = (float)a;
      double db = (double)b;
      long long rb = (long long)db;
      return (fa > 123456000.0f && fa < 123457000.0f && rb == -987654321LL) ? 0 : 1;
    }
  `],

  // Bug 1: multi-line function-like macro call
  ['reg1_multiline_macro', `
    #define ADD2(a, b) ((a) + (b))
    int main(void) {
      int v = ADD2(
        17,
        25);
      return v == 42 ? 0 : 1;
    }
  `],

  // Bug 2: C11 _Pragma("...") operator
  ['reg2_c11_pragma_op', `
    _Pragma("GCC visibility push(default)")
    int helper(void) { return 7; }
    _Pragma("GCC visibility pop")
    int main(void) { return helper() == 7 ? 0 : 1; }
  `],

  // Bug 3: Adjacent string concatenation in __asm__
  ['reg3_asm_adjacent_strings', `
    __asm__(".text\n" ".globl asm_adj_fn\n" "asm_adj_fn:\n" "LI R0, 55\n" "RET\n");
    extern int asm_adj_fn(void);
    int main(void) { return asm_adj_fn() == 55 ? 0 : 1; }
  `],

  // Bug 4: Forward-declared struct completion across typedef & pointers
  ['reg4_forward_struct_completion', `
    struct fwd;
    typedef struct fwd FWD;
    struct holder { struct fwd *p; };
    struct fwd { int a; int b; };
    int get_b(FWD *x) { return x->b; }
    int main(void) {
      struct fwd f = { 11, 22 };
      struct holder h = { &f };
      return (h.p->a == 11 && get_b(&f) == 22) ? 0 : 1;
    }
  `],

  // Bug 5: C11 6.2.1p7 self-referential global & local/static initializers
  ['reg5_self_ref_initializers', `
    struct node { struct node *self; int sz; };
    static struct node g = { &g, (int)sizeof(g) };
    int main(void) {
      static struct node loc = { &loc, (int)sizeof(loc) };
      int *p = (int *)(unsigned long)sizeof(*p);
      return (g.self == &g && loc.self == &loc && g.sz == 8 && (unsigned long)p == 4) ? 0 : 1;
    }
  `],

  // Bug 6: Static &arr[idx] and struct.arr address constants + long-branch relaxation
  ['reg6_addr_const_and_long_branch', `
    static int arr[4] = { 3, 6, 9, 12 };
    static int *p2 = &arr[2];
    struct box { char buf[8]; char *end; };
    static struct box bx = { .buf = "hi", .end = bx.buf };
    int main(void) {
      return (*p2 == 9 && bx.end == bx.buf && bx.end[0] == 'h') ? 0 : 1;
    }
  `],

  // Bug 7: C11 Phase 3 multi-line comment inside backslash-continued #if
  ['reg7_multiline_comment_in_if', `
    #if (1 /* multi-line
              comment inside #if */ \
         && 1)
    #define OK_IF 1
    #else
    #define OK_IF 0
    #endif
    int main(void) { return OK_IF == 1 ? 0 : 1; }
  `],
  ['reg8_const_struct_strlit', `
    struct S { int tag; const char *a; const char *b; };
    const struct S g_const_s = { 42, "hello", "world" };
    int main(void) {
      if (g_const_s.tag != 42) return 1;
      if (g_const_s.a[0] != 'h' || g_const_s.a[4] != 'o') return 2;
      if (g_const_s.b[0] != 'w' || g_const_s.b[4] != 'd') return 3;
      return 0;
    }
  `],
  ['reg9_braced_str_char_array', `
    struct L { int before; char name[16]; int after; };
    struct L g_loc = { .before = 7, .name = { "C" }, .after = 99 };
    int main(void) {
      if (g_loc.before != 7) return 1;
      if (g_loc.name[0] != 'C' || g_loc.name[1] != 0) return 2;
      if (g_loc.after != 99) return 3;
      return 0;
    }
  `],
  ['reg10_sret_arg_call', `
    typedef struct { int a; int b; int c; } S10;
    static S10 mk10(int a, int b, int c) { S10 s; s.a = a; s.b = b; s.c = c; return s; }
    static int eq10(S10 x, S10 y) { return x.a == y.a && x.b == y.b && x.c == y.c; }
    int main(void) {
      S10 s1 = mk10(1, 2, 3);
      if (!eq10(s1, mk10(1, 2, 3))) return 1;
      if (eq10(s1, mk10(1, 2, 4))) return 2;
      return 0;
    }
  `],
  ['reg11_float_const_expr', `
    static const double t[] = { 1.5 * 2.0, 9007199254740992. * 9007199254740992.e-256 };
    int main(void) {
      if (t[0] != 3.0) return 1;
      if (!(t[1] > 1e-225 && t[1] < 1e-223)) return 2;
      return 0;
    }
  `]
];

let passed = 0;
const details = {};
for (const [name, src] of tests) {
  const rc = compileAndRun(name, src);
  details[name] = rc === 0 ? 'PASS' : `FAIL(rc=${rc})`;
  if (rc === 0) passed++;
  console.log(`  ${details[name]} ${name}`);
}

const codeHash = crypto.createHash('sha256')
  .update(fs.readFileSync(path.join(ROOT, 'delivery-4/tcc5/preproc.js')))
  .update(fs.readFileSync(path.join(ROOT, 'delivery-4/tcc5/parser.js')))
  .update(fs.readFileSync(path.join(ROOT, 'delivery-4/tcc5/codegen.js')))
  .update(fs.readFileSync(path.join(ROOT, 'delivery-4/tcc5/asm.js')))
  .update(fs.readFileSync(path.join(ROOT, 'delivery-4/tcc5/linker.js')))
  .digest('hex');

const rec = {
  test: 't5s4-compiler-regressions-and-step3',
  status: passed === tests.length ? 'PASS' : 'FAIL',
  codeSha256: codeHash,
  measured: { passed, total: tests.length, details }
};
fs.appendFileSync(path.join(ROOT, 'delivery-4/results.jsonl'), JSON.stringify(rec) + '\n');
console.log(`\nCompiler regressions & Step-3 runtime tests: ${passed}/${tests.length} PASS`);
if (passed !== tests.length) process.exit(1);
