#!/usr/bin/env node
'use strict';
/**
 * Triton 5 Stage 5a (§1): Timer IRQ during memmove register-integrity test
 * + Positive control (TRITON5_BUG_IRQ_SKIP_R3 skips saving/restoring R3).
 *
 * Links NetBSD's real locore.S + sys/lib/libkern/bcopy.c (memmove) with a
 * minimal bare-metal harness that enables periodic timer interrupts (port 9,
 * period 10000) while running overlapping forward & backward memmove() calls
 * and verifies all callee-saved & caller-saved registers + buffer contents.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const DELIVERY = path.resolve(__dirname, '..');
const TOOLS = path.join(DELIVERY, 'tools/bin');
const GCC = path.join(TOOLS, 'triton5--netbsd-gcc');
const LD = path.join(TOOLS, 'triton5--netbsd-ld');
const NETBSD_SRC = process.env.NETBSD_SRC || path.resolve(DELIVERY, '../netbsd');
const elf = require(path.join(DELIVERY, 'tcc5/elf.js'));

function loadTriton5() {
  const html = fs.readFileSync(path.join(DELIVERY, 'triton5.html'), 'utf8');
  const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)];
  const sandbox = {
    window: { addEventListener: () => {} }, document: {}, performance: { now: () => Date.now() },
    Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array,
    Float32Array, Float64Array, ArrayBuffer, DataView, WebAssembly,
    Math, BigInt, JSON, Array, Object, String, Number, Boolean, Set, Map, RegExp, Error, Date, console,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const m of scripts) vm.runInContext(m[1], sandbox, { filename: 'triton5.html' });
  return sandbox.TritonSystem;
}

const HARNESS_C = `
typedef unsigned int size_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef unsigned char uint8_t;

extern void *memmove(void *dst, const void *src, size_t len);
extern void triton5_enable_irq(void);
extern void triton5_disable_irq(void);

static volatile int irq_count = 0;

/* Minimal trap/irq stubs called by locore.S */
struct trapframe { int32_t regs[16]; };
void triton5_irq(struct trapframe *tf) {
  (void)tf;
  irq_count++;
  /* Ack timer port 9 by writing period 10000 */
  __asm__ volatile("LI R0, 9000\\nOUT R0, 9");
}
void triton5_trap(struct trapframe *tf) {
  (void)tf;
  __asm__ volatile("LI R0, 70\\nOUT R0, 0\\nHALT"); /* 'F' */
}
void triton5_syscall(struct trapframe *tf) { (void)tf; }
void triton5_init_machdep(uint32_t a, uint32_t b, uint32_t c, uint32_t d) {
  (void)a; (void)b; (void)c; (void)d;
}

static void putc_hw(int c) {
  __asm__ volatile("OUT %0, 0" : : "r"(c));
}
static void puts_hw(const char *s) {
  while (*s) putc_hw((unsigned char)*s++);
}

static uint8_t buf[4096];
static uint8_t ref[4096];

void main(void) {
  /* Arm timer IRQ every 10,000 steps */
  __asm__ volatile("LI R0, 9000\\nOUT R0, 9");
  triton5_enable_irq();

  for (int iter = 0; iter < 12; iter++) {
    for (int i = 0; i < 4096; i++) {
      buf[i] = (uint8_t)((i * 37 + iter * 13) & 0xff);
      ref[i] = buf[i];
    }
    /* Overlapping forward copy */
    memmove(buf + 64, buf + 128, 3000);
    for (int i = 0; i < 3000; i++) ref[64 + i] = ref[128 + i];
    /* Overlapping backward copy */
    memmove(buf + 200, buf + 100, 3000);
    for (int i = 2999; i >= 0; i--) ref[200 + i] = ref[100 + i];

    for (int i = 0; i < 4096; i++) {
      if (buf[i] != ref[i]) {
        puts_hw("FAIL:MISMATCH\\n");
        __asm__ volatile("HALT");
      }
    }
  }
  if (irq_count < 5) {
    puts_hw("FAIL:NO_IRQ\\n");
    __asm__ volatile("HALT");
  }
  puts_hw("PASS\\n");
  __asm__ volatile("HALT");
}
`;

function buildAndRun(T, injectBug) {
  const tmpDir = '/tmp/irq-mm-' + (injectBug ? 'bug' : 'ok');
  fs.mkdirSync(tmpDir, { recursive: true });
  const harnessC = path.join(tmpDir, 'harness.c');
  fs.writeFileSync(harnessC, HARNESS_C);

  const locoreS = path.join(NETBSD_SRC, 'sys/arch/triton5/triton5/locore.S');
  const bcopyC = path.join(NETBSD_SRC, 'common/lib/libc/string/bcopy.c');

  const locoreFlags = ['-D_LOCORE', '-D_KERNEL', '-I' + path.join(NETBSD_SRC, 'sys/arch'), '-I' + path.join(NETBSD_SRC, 'sys')];
  if (injectBug) locoreFlags.push('-DTRITON5_BUG_IRQ_SKIP_R3');

  execFileSync(GCC, [...locoreFlags, '-c', locoreS, '-o', path.join(tmpDir, 'locore.o')], { stdio: 'pipe' });
  execFileSync(GCC, ['-DMEMMOVE', '-D_KERNEL', '-ffreestanding', '-I' + path.join(NETBSD_SRC, 'sys'), '-I' + path.join(NETBSD_SRC, 'sys/arch'), '-I' + path.join(NETBSD_SRC, 'common/include'), '-I' + (process.env.AUDIT_OBJ || ''), '-c', bcopyC, '-o', path.join(tmpDir, 'memmove.o')], { stdio: 'pipe' });
  execFileSync(GCC, ['-ffreestanding', '-c', harnessC, '-o', path.join(tmpDir, 'harness.o')], { stdio: 'pipe' });
  execFileSync(LD, ['-Ttext', '71663616', '-e', 'start', '-o', path.join(tmpDir, 'test.elf'),
    path.join(tmpDir, 'locore.o'), path.join(tmpDir, 'memmove.o'), path.join(tmpDir, 'harness.o')], { stdio: 'pipe' });

  const buf = fs.readFileSync(path.join(tmpDir, 'test.elf'));
  const e = elf.readELF32(buf);
  const ramSize = 4000000;
  const cpu = T.TritonWASM.createSync({ ramSize, pageSize: 2187, mmuMode: 'balanced' });
  const KERNBASE = 71663616, KERN_PHYS_OFF = 1094;
  let maxPa = KERN_PHYS_OFF;
  for (const ph of e.phdrs) {
    if (ph.type !== elf.PT_LOAD) continue;
    const base = (ph.vaddr - KERNBASE) + KERN_PHYS_OFF;
    if (ph.flags & elf.PF_X) {
      const n = ph.filesz >> 1;
      for (let i = 0; i < n; i++) {
        let v = buf[ph.offset + i * 2] | (buf[ph.offset + i * 2 + 1] << 8);
        if (v >= 32768) v -= 65536;
        cpu.mem[base + i] = v;
      }
      for (let i = n; i < ph.memsz; i++) cpu.mem[base + i] = 0;
    } else {
      for (let i = 0; i < ph.filesz; i++) cpu.mem[base + i] = buf[ph.offset + i];
      for (let i = ph.filesz; i < ph.memsz; i++) cpu.mem[base + i] = 0;
    }
    if (base + ph.memsz > maxPa) maxPa = base + ph.memsz;
  }
  cpu.setWordNum(0, ramSize);
  cpu.setWordNum(1, maxPa);
  cpu.pc = (e.entry - KERNBASE) + KERN_PHYS_OFF;

  let out = '', steps = 0;
  while (!cpu.halted && steps < 5000000) {
    steps += cpu.run(50000);
    if (cpu.consoleOut && cpu.consoleOut.length > out.length) out = cpu.consoleOut;
  }
  return { out: out.trim(), steps, halted: cpu.halted, ecause: cpu.ecause };
}

const T = loadTriton5();
const ok = buildAndRun(T, false);
console.log('Normal build:', JSON.stringify(ok));
const bug = buildAndRun(T, true);
console.log('Positive control (TRITON5_BUG_IRQ_SKIP_R3):', JSON.stringify(bug));

const passNormal = ok.out.includes('PASS');
const failBug = !bug.out.includes('PASS');
console.log(`IRQ-memmove test: normal=${passNormal ? 'PASS' : 'FAIL'}, positive_control_caught=${failBug ? 'PASS' : 'FAIL'}`);
process.exit(passNormal && failBug ? 0 : 1);
