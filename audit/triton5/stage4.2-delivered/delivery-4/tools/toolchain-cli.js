'use strict';

/**
 * Triton 5.0 NetBSD Cross-Toolchain CLI Suite (`tools/toolchain-cli.js`)
 * ConsciousNode SoftWorks — MIT License
 *
 * Implements the full `triton5--netbsd-*` command-line toolchain:
 *   gcc, cpp, as, ld, ar, ranlib, nm, objcopy, strip, size, objdump
 */

const fs = require('fs');
const path = require('path');

const TCC5_DIR = path.resolve(__dirname, '..', 'tcc5');
const RUNTIME_DIR = path.resolve(__dirname, '..', 'runtime');

const ISA = require(path.join(TCC5_DIR, 'isa'));
const ELF = require(path.join(TCC5_DIR, 'elf'));
const { preprocess } = require(path.join(TCC5_DIR, 'preproc'));
const { parseProgram } = require(path.join(TCC5_DIR, 'parser'));
const { generateAsm } = require(path.join(TCC5_DIR, 'codegen'));
const { assembleELF } = require(path.join(TCC5_DIR, 'asm'));
const { linkELF } = require(path.join(TCC5_DIR, 'linker'));

// Expand @file response files recursively
function expandResponseFiles(argv) {
  const out = [];
  for (const arg of argv) {
    if (arg.startsWith('@') && arg.length > 1) {
      const fpath = arg.slice(1);
      if (!fs.existsSync(fpath)) {
        throw new Error(`response file not found: ${fpath}`);
      }
      const txt = fs.readFileSync(fpath, 'utf8');
      const parsed = [];
      let cur = '', inQ = null;
      for (let i = 0; i < txt.length; i++) {
        const c = txt[i];
        if (inQ) {
          if (c === '\\' && inQ === '"' && i + 1 < txt.length) { cur += txt[++i]; continue; }
          if (c === inQ) { inQ = null; continue; }
          cur += c;
        } else if (c === '"' || c === "'") {
          inQ = c;
        } else if (/\s/.test(c)) {
          if (cur.length > 0) { parsed.push(cur); cur = ''; }
        } else {
          cur += c;
        }
      }
      if (cur.length > 0) parsed.push(cur);
      out.push(...expandResponseFiles(parsed));
    } else {
      out.push(arg);
    }
  }
  return out;
}

// Disassemble a Triton 5 instruction (2 trytes) to human-readable mnemonic
const OP_TO_SPEC = new Map();
for (const [mnem, spec] of Object.entries(ISA.OPCODES)) {
  OP_TO_SPEC.set(spec.op, { mnem, fmt: spec.fmt });
}

function disasmInstr(t0, t1, pcMach) {
  const d = ISA.decodeInstruction(t0, t1);
  const spec = OP_TO_SPEC.get(d.op);
  if (!spec) return `.tryte ${t0}, ${t1}`;
  const { mnem, fmt } = spec;
  switch (fmt) {
    case 'NONE':    return mnem;
    case 'RD':      return `${mnem} R${d.rd}`;
    case 'RS1':     return `${mnem} R${d.rs1}`;
    case 'RD_RS1':  return `${mnem} R${d.rd}, R${d.rs1}`;
    case 'RS1_RS2': return `${mnem} R${d.rs1}, R${d.rs2}`;
    case 'RRR':     return `${mnem} R${d.rd}, R${d.rs1}, R${d.rs2}`;
    case 'RD_IMM':  return `${mnem} R${d.rd}, ${d.imm9}`;
    case 'RS1_IMM': return `${mnem} R${d.rs1}, ${d.imm9}`;
    case 'RRI':     return `${mnem} R${d.rd}, R${d.rs1}, ${d.imm9}`;
    case 'IMM':     return `${mnem} ${d.imm9}`;
    case 'REL':     return `${mnem} ${d.imm9 >= 0 ? '+' : ''}${d.imm9} <0x${((pcMach + 2 + d.imm9 + ISA.PAGE_BIAS) >>> 0).toString(16)}>`;
    default:        return mnem;
  }
}

// =========================================================================
// 1. triton5--netbsd-gcc (and cpp)
// =========================================================================
function runGCC(rawArgv, isCpp = false) {
  const argv = expandResponseFiles(rawArgv);
  let mode = isCpp ? 'E' : 'link'; // 'E', 'S', 'c', 'link'
  let outFile = null;
  let langOverride = null; // 'c', 'assembler-with-cpp', 'assembler', null
  let optLevel = 0;
  let nostdinc = false;
  let nostdlib = false;
  let nostartfiles = false;
  let nodefaultlibs = false;
  let freestanding = false;
  let sysroot = process.env.TRITON5_SYSROOT || path.resolve(__dirname, '..', '..', 'work', 'sysroot');
  let stdMode = 'gnu11';

  // Dependency flags
  let depM = false, depMD = false, depMMD = false, depMP = false;
  let depMF = null;
  const depMT = [];

  const includePaths = [];
  const iquotePaths = [];
  const isystemPaths = [];
  const forceIncludes = [];
  const defines = {};
  const undefines = [];
  const libPaths = [];
  const libs = [];
  const inputs = []; // { kind: 'file'|'lib', path }
  const wlArgs = [];
  const waArgs = [];
  let entrySym = null;
  let linkerScript = null;
  let stripOut = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-c') { mode = 'c'; continue; }
    if (a === '-S') { mode = 'S'; continue; }
    if (a === '-E') { mode = 'E'; continue; }
    if (a === '-o') { outFile = argv[++i]; continue; }
    if (a.startsWith('-o') && a.length > 2) { outFile = a.slice(2); continue; }
    if (a === '-I') { includePaths.push(argv[++i]); continue; }
    if (a.startsWith('-I')) { includePaths.push(a.slice(2)); continue; }
    if (a === '-isystem') { isystemPaths.push(argv[++i]); continue; }
    if (a.startsWith('-isystem')) { isystemPaths.push(a.slice(8)); continue; }
    if (a === '-iquote') { iquotePaths.push(argv[++i]); continue; }
    if (a === '-idirafter') { isystemPaths.push(argv[++i]); continue; }
    if (a === '-include') { forceIncludes.push(argv[++i]); continue; }
    if (a === '-D') {
      const def = argv[++i];
      const eq = def.indexOf('=');
      if (eq >= 0) defines[def.slice(0, eq)] = def.slice(eq + 1);
      else defines[def] = '1';
      continue;
    }
    if (a.startsWith('-D')) {
      const def = a.slice(2);
      const eq = def.indexOf('=');
      if (eq >= 0) defines[def.slice(0, eq)] = def.slice(eq + 1);
      else defines[def] = '1';
      continue;
    }
    if (a === '-U') { const u = argv[++i]; delete defines[u]; undefines.push(u); continue; }
    if (a.startsWith('-U')) { const u = a.slice(2); delete defines[u]; undefines.push(u); continue; }
    if (a === '-nostdinc') { nostdinc = true; continue; }
    if (a === '-nostdlib') { nostdlib = true; continue; }
    if (a === '-nostartfiles') { nostartfiles = true; continue; }
    if (a === '-nodefaultlibs') { nodefaultlibs = true; continue; }
    if (a === '-ffreestanding') { freestanding = true; defines['__STDC_HOSTED__'] = '0'; continue; }
    if (a === '-fhosted') { freestanding = false; defines['__STDC_HOSTED__'] = '1'; continue; }
    if (a === '-fno-builtin' || a.startsWith('-fno-builtin-')) { continue; }
    if (a.startsWith('-std=')) {
      stdMode = a.slice(5);
      if (stdMode === 'c99' || stdMode === 'gnu99') defines['__STDC_VERSION__'] = '199901L';
      else if (stdMode === 'c11' || stdMode === 'gnu11') defines['__STDC_VERSION__'] = '201112L';
      else if (stdMode === 'c89' || stdMode === 'c90' || stdMode === 'gnu89' || stdMode === 'gnu90') delete defines['__STDC_VERSION__'];
      continue;
    }
    if (a === '-ansi') { stdMode = 'c89'; defines['__STRICT_ANSI__'] = '1'; continue; }
    if (a === '-M' || a === '-MM') { depM = true; mode = 'E'; continue; }
    if (a === '-MD') { depMD = true; continue; }
    if (a === '-MMD') { depMMD = true; continue; }
    if (a === '-MP') { depMP = true; continue; }
    if (a === '-MF') { depMF = argv[++i]; continue; }
    if (a.startsWith('-MF')) { depMF = a.slice(3); continue; }
    if (a === '-MT' || a === '-MQ') { depMT.push(argv[++i]); continue; }
    if (a.startsWith('-MT') || a.startsWith('-MQ')) { depMT.push(a.slice(3)); continue; }
    if (a === '-x') {
      const lang = argv[++i];
      langOverride = lang === 'none' ? null : lang;
      continue;
    }
    if (a.startsWith('-x')) {
      const lang = a.slice(2);
      langOverride = lang === 'none' ? null : lang;
      continue;
    }
    if (a.startsWith('-Wl,')) {
      const parts = a.slice(4).split(',');
      for (let k = 0; k < parts.length; k++) {
        const w = parts[k];
        if (w === '-T' && k + 1 < parts.length) { linkerScript = parts[++k]; }
        else if (w === '-e' && k + 1 < parts.length) { entrySym = parts[++k]; }
        else if (w === '-s' || w === '--strip-all') { stripOut = true; }
        else wlArgs.push(w);
      }
      continue;
    }
    if (a.startsWith('-Wa,')) { waArgs.push(...a.slice(4).split(',')); continue; }
    if (a.startsWith('-Wp,')) {
      const parts = a.slice(4).split(',');
      for (let k = 0; k < parts.length; k++) {
        if (parts[k] === '-MD' && k + 1 < parts.length) { depMD = true; depMF = parts[++k]; }
        else if (parts[k] === '-MMD' && k + 1 < parts.length) { depMMD = true; depMF = parts[++k]; }
      }
      continue;
    }
    if (a === '-L') { libPaths.push(argv[++i]); continue; }
    if (a.startsWith('-L')) { libPaths.push(a.slice(2)); continue; }
    if (a === '-l') { inputs.push({ kind: 'lib', name: argv[++i] }); continue; }
    if (a.startsWith('-l')) { inputs.push({ kind: 'lib', name: a.slice(2) }); continue; }
    if (a === '-T') { linkerScript = argv[++i]; continue; }
    if (a === '-e') { entrySym = argv[++i]; continue; }
    if (a === '-s') { stripOut = true; continue; }
    if (a === '--sysroot') { sysroot = argv[++i]; continue; }
    if (a.startsWith('--sysroot=')) { sysroot = a.slice(10); continue; }
    if (a === '-static' || a === '-pipe' || a === '-P' || a === '-C' || a === '-CC' || a === '-w' || a === '-pedantic' || a === '-pedantic-errors' || a === '-pthread' || a === '-traditional-cpp') {
      continue;
    }
    if (a === '--version' || a === '-dumpversion') {
      console.log(a === '-dumpversion' ? '11.4.0' : 'triton5--netbsd-gcc (tcc5 Triton 5.0) 11.4.0');
      return 0;
    }
    if (a === '-dumpmachine') { console.log('triton5--netbsd'); return 0; }
    if (a === '-v') {
      console.error('triton5--netbsd-gcc (tcc5 Triton 5.0) 11.4.0');
      if (argv.length === 1) return 0;
      continue;
    }
    if (a === '-print-libgcc-file-name') {
      console.log(path.join(RUNTIME_DIR, 'libtcc5rt.a'));
      return 0;
    }
    if (a.startsWith('-print-file-name=')) {
      console.log(a.slice('-print-file-name='.length));
      return 0;
    }
    if (/^-O([0123szg]|fast)?$/.test(a)) {
      optLevel = (a === '-O0') ? 0 : 1;
      if (optLevel > 0) defines['__OPTIMIZE__'] = '1';
      continue;
    }
    if (/^-g([0-3]|gdb|dwarf.*|stabs.*)?$/.test(a)) {
      // Debug info accepted; DWARF is not emitted on Triton 5 (see REPORT-5.md)
      continue;
    }
    if (a.startsWith('-W') || a.startsWith('-f') || a.startsWith('-m')) {
      // Accepted GCC warning, codegen/feature, and machine flags
      if (a === '-fPIC' || a === '-fpic') defines['__PIC__'] = '1';
      if (a === '-fPIE' || a === '-fpie') defines['__PIE__'] = '1';
      if (a === '-fsigned-char') defines['__CHAR_SIGNED__'] = '1';
      if (a === '-funsigned-char') defines['__CHAR_UNSIGNED__'] = '1';
      if (a === '-fstack-protector' || a === '-fstack-protector-all' || a === '-fstack-protector-strong') {
        // Accepted no-op unless explicitly enabled
      }
      continue;
    }
    if (a === '-B') { i++; continue; }
    if (a.startsWith('-B')) { continue; }
    if (a === '-isysroot') { sysroot = argv[++i]; continue; }
    if (a === '-') { inputs.push({ kind: 'file', path: '-', lang: langOverride }); continue; }
    if (a.startsWith('-')) {
      console.error(`triton5--netbsd-gcc: error: unrecognized command-line option '${a}'`);
      return 1;
    }
    inputs.push({ kind: 'file', path: a, lang: langOverride });
  }

  if (sysroot) {
    isystemPaths.push(path.join(sysroot, 'usr', 'include'));
    libPaths.push(path.join(sysroot, 'usr', 'lib'));
  }

  if (inputs.length === 0) {
    console.error('triton5--netbsd-gcc: fatal error: no input files');
    return 1;
  }

  function detectLang(inp) {
    if (inp.lang) return inp.lang;
    const ext = path.extname(inp.path);
    if (ext === '.S') return 'assembler-with-cpp';
    if (ext === '.s') return 'assembler';
    if (ext === '.o' || ext === '.a') return 'object';
    return 'c';
  }

  function writeDepFile(srcPath, targetPath, depsSet) {
    if (!depM && !depMD && !depMMD) return;
    const targets = depMT.length > 0 ? depMT.join(' ') : (targetPath || srcPath.replace(/\.[^.]+$/, '.o'));
    const allDeps = [srcPath, ...Array.from(depsSet)];
    let content = `${targets}: ${allDeps.join(' \\\n  ')}\n`;
    if (depMP) {
      for (const d of depsSet) content += `\n${d}:\n`;
    }
    if (depMF) {
      fs.mkdirSync(path.dirname(path.resolve(depMF)), { recursive: true });
      fs.writeFileSync(depMF, content);
    } else if (depM) {
      if (outFile) fs.writeFileSync(outFile, content);
      else process.stdout.write(content);
    } else {
      const autoD = (targetPath || srcPath).replace(/\.[^.]+$/, '.d');
      fs.writeFileSync(autoD, content);
    }
  }

  const objInputs = [];

  for (const inp of inputs) {
    if (inp.kind === 'lib') {
      objInputs.push(inp);
      continue;
    }
    const lang = detectLang(inp);
    if (lang === 'object') {
      objInputs.push({ kind: 'file', path: inp.path });
      continue;
    }
    const srcText = inp.path === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(inp.path, 'utf8');
    const depsSet = (depM || depMD || depMMD) ? new Set() : null;
    const ppOpts = {
      filename: inp.path,
      includePaths,
      iquotePaths,
      isystemPaths,
      nostdinc,
      forceIncludes,
      defines: lang === 'assembler-with-cpp' ? Object.assign({ '__ASSEMBLER__': '1', '_LOCORE': '1' }, defines) : defines,
      undefines,
      depsOut: depsSet,
      depsUserOnly: depMMD
    };

    if (mode === 'E') {
      const ppText = preprocess(srcText, ppOpts);
      if (depM) {
        writeDepFile(inp.path, outFile, depsSet);
      } else if (outFile && outFile !== '-') {
        fs.writeFileSync(outFile, ppText);
      } else {
        process.stdout.write(ppText);
      }
      return 0;
    }

    let asmText;
    if (lang === 'assembler') {
      asmText = srcText;
    } else if (lang === 'assembler-with-cpp') {
      asmText = preprocess(srcText, ppOpts);
    } else {
      const ppText = preprocess(srcText, ppOpts);
      const ast = parseProgram(ppText, inp.path);
      asmText = generateAsm(ast, { optLevel });
    }

    const defaultBase = inp.path === '-' ? 'a' : path.basename(inp.path).replace(/\.[^.]+$/, '');
    if (mode === 'S') {
      const target = outFile || `${defaultBase}.s`;
      fs.writeFileSync(target, asmText);
      writeDepFile(inp.path, target, depsSet || new Set());
      continue;
    }

    const elfObj = assembleELF(asmText, inp.path);
    if (mode === 'c') {
      const target = outFile || `${defaultBase}.o`;
      fs.writeFileSync(target, elfObj);
      writeDepFile(inp.path, target, depsSet || new Set());
      continue;
    }

    objInputs.push({ kind: 'mem', name: `${defaultBase}.o`, data: elfObj });
  }

  if (mode !== 'link') return 0;

  // Link phase
  const ldInputs = [];
  if (!nostdlib && !nostartfiles && sysroot) {
    for (const c of ['crt0.o', 'crti.o', 'crtbegin.o']) {
      const cp = path.join(sysroot, 'usr', 'lib', c);
      if (fs.existsSync(cp)) ldInputs.push({ name: cp, data: fs.readFileSync(cp) });
    }
  }
  for (const item of objInputs) {
    if (item.kind === 'mem') {
      ldInputs.push({ name: item.name, data: item.data });
    } else if (item.kind === 'file') {
      ldInputs.push({ name: item.path, data: fs.readFileSync(item.path) });
    } else if (item.kind === 'lib') {
      let found = null;
      for (const dir of libPaths) {
        const cand = path.join(dir, `lib${item.name}.a`);
        if (fs.existsSync(cand)) { found = cand; break; }
      }
      if (!found) {
        const rtCand = path.join(RUNTIME_DIR, `lib${item.name}.a`);
        if (fs.existsSync(rtCand)) found = rtCand;
      }
      if (!found) {
        console.error(`triton5--netbsd-ld: cannot find -l${item.name}`);
        return 1;
      }
      ldInputs.push({ name: found, data: fs.readFileSync(found) });
    }
  }
  if (!nostdlib && !nodefaultlibs) {
    // Auto-add libc.a if in libPaths and libtcc5rt.a if present
    for (const lname of ['c', 'tcc5rt']) {
      for (const dir of [...libPaths, RUNTIME_DIR]) {
        const cand = path.join(dir, `lib${lname}.a`);
        if (fs.existsSync(cand)) {
          ldInputs.push({ name: cand, data: fs.readFileSync(cand) });
          break;
        }
      }
    }
  }

  const ldOpts = {
    entry: entrySym || '_start',
    strip: stripOut
  };
  if (linkerScript) ldOpts.linkerScript = fs.readFileSync(linkerScript, 'utf8');

  const res = linkELF(ldInputs, ldOpts);
  for (const w of res.warnings) {
    console.error(`triton5--netbsd-ld: warning: ${w.symbol}: ${w.message}`);
  }
  const target = outFile || 'a.out';
  fs.writeFileSync(target, res.elf);
  fs.chmodSync(target, 0o755);
  return 0;
}

// =========================================================================
// 2. triton5--netbsd-as
// =========================================================================
function runAS(rawArgv) {
  const argv = expandResponseFiles(rawArgv);
  let outFile = 'a.out';
  const inputs = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-o') { outFile = argv[++i]; continue; }
    if (a.startsWith('-o') && a.length > 2) { outFile = a.slice(2); continue; }
    if (a === '-I') { i++; continue; }
    if (a.startsWith('-I') || a === '-g' || a.startsWith('--') || a === '-W' || a === '-Qy' || a === '-Qn') continue;
    if (a.startsWith('-')) {
      console.error(`triton5--netbsd-as: unrecognized option '${a}'`);
      return 1;
    }
    inputs.push(a);
  }
  const src = inputs.length === 0 ? fs.readFileSync(0, 'utf8') : inputs.map(f => fs.readFileSync(f, 'utf8')).join('\n');
  const elfObj = assembleELF(src, inputs[0] || '<stdin>');
  fs.writeFileSync(outFile, elfObj);
  return 0;
}

// =========================================================================
// 3. triton5--netbsd-ld
// =========================================================================
function runLD(rawArgv) {
  const argv = expandResponseFiles(rawArgv);
  let outFile = 'a.out';
  let entrySym = null;
  let linkerScript = null;
  let stripOut = false;
  const libPaths = [];
  const items = [];

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-o') { outFile = argv[++i]; continue; }
    if (a.startsWith('-o') && a.length > 2) { outFile = a.slice(2); continue; }
    if (a === '-e' || a === '--entry') { entrySym = argv[++i]; continue; }
    if (a.startsWith('--entry=')) { entrySym = a.slice(8); continue; }
    if (a === '-T' || a === '--script') { linkerScript = argv[++i]; continue; }
    if (a.startsWith('--script=')) { linkerScript = a.slice(9); continue; }
    if (a === '-L') { libPaths.push(argv[++i]); continue; }
    if (a.startsWith('-L')) { libPaths.push(a.slice(2)); continue; }
    if (a === '-l') { items.push({ kind: 'lib', name: argv[++i] }); continue; }
    if (a.startsWith('-l')) { items.push({ kind: 'lib', name: a.slice(2) }); continue; }
    if (a === '-s' || a === '--strip-all' || a === '-S') { stripOut = true; continue; }
    if (a === '-static' || a === '-Bstatic' || a === '-dn' || a === '-non_shared' ||
        a === '--start-group' || a === '--end-group' || a === '-(' || a === '-)' ||
        a === '--gc-sections' || a === '--no-gc-sections' || a === '--warn-common' ||
        a === '--fatal-warnings' || a === '--no-fatal-warnings' || a === '-X' || a === '-x' ||
        a === '--build-id=none' || a === '-nostdlib' || a === '-n' || a === '-N') {
      continue;
    }
    if (a === '-m' || a === '-Map' || a === '-z' || a === '--sysroot') { i++; continue; }
    if (a.startsWith('-Map=') || a.startsWith('--sysroot=') || a.startsWith('-z')) continue;
    if (a.startsWith('-')) {
      console.error(`triton5--netbsd-ld: unrecognized option '${a}'`);
      return 1;
    }
    items.push({ kind: 'file', path: a });
  }

  const ldInputs = [];
  for (const it of items) {
    if (it.kind === 'file') {
      ldInputs.push({ name: it.path, data: fs.readFileSync(it.path) });
    } else {
      let found = null;
      for (const dir of [...libPaths, RUNTIME_DIR]) {
        const cand = path.join(dir, `lib${it.name}.a`);
        if (fs.existsSync(cand)) { found = cand; break; }
      }
      if (!found) {
        console.error(`triton5--netbsd-ld: cannot find -l${it.name}`);
        return 1;
      }
      ldInputs.push({ name: found, data: fs.readFileSync(found) });
    }
  }

  const ldOpts = { entry: entrySym || undefined, strip: stripOut };
  if (linkerScript) ldOpts.linkerScript = fs.readFileSync(linkerScript, 'utf8');
  const res = linkELF(ldInputs, ldOpts);
  for (const w of res.warnings) {
    console.error(`triton5--netbsd-ld: warning: ${w.symbol}: ${w.message}`);
  }
  fs.writeFileSync(outFile, res.elf);
  fs.chmodSync(outFile, 0o755);
  return 0;
}

// =========================================================================
// 4. triton5--netbsd-ar
// =========================================================================
function runAR(rawArgv) {
  const argv = expandResponseFiles(rawArgv);
  if (argv.length < 2) {
    console.error('usage: triton5--netbsd-ar <ops> <archive> [files...]');
    return 1;
  }
  const ops = argv[0].replace(/^-/, '');
  const arPath = argv[1];
  const files = argv.slice(2);
  const verbose = ops.includes('v');

  if (ops.includes('t')) {
    const ar = ELF.readAR(fs.readFileSync(arPath), arPath);
    for (const m of ar.members) console.log(m.name);
    return 0;
  }
  if (ops.includes('x')) {
    const ar = ELF.readAR(fs.readFileSync(arPath), arPath);
    for (const m of ar.members) {
      if (files.length === 0 || files.includes(m.name)) {
        fs.writeFileSync(m.name, m.data);
        if (verbose) console.log(`x - ${m.name}`);
      }
    }
    return 0;
  }

  let members = [];
  if (fs.existsSync(arPath) && !ops.includes('q')) {
    const existing = ELF.readAR(fs.readFileSync(arPath), arPath);
    members = existing.members.map(m => ({ name: m.name, data: m.data }));
  }

  if (ops.includes('d')) {
    const delSet = new Set(files.map(f => path.basename(f)));
    members = members.filter(m => !delSet.has(m.name));
  } else if (ops.includes('r') || ops.includes('q')) {
    for (const f of files) {
      const name = path.basename(f);
      const data = new Uint8Array(fs.readFileSync(f));
      const idx = members.findIndex(m => m.name === name);
      if (idx >= 0 && ops.includes('r')) {
        members[idx].data = data;
        if (verbose) console.log(`r - ${name}`);
      } else {
        members.push({ name, data });
        if (verbose) console.log(`a - ${name}`);
      }
    }
  }

  const out = ELF.writeAR(members, !ops.includes('S'));
  fs.writeFileSync(arPath, out);
  return 0;
}

// =========================================================================
// 5. triton5--netbsd-ranlib
// =========================================================================
function runRANLIB(rawArgv) {
  const argv = expandResponseFiles(rawArgv).filter(a => !a.startsWith('-'));
  for (const arPath of argv) {
    const ar = ELF.readAR(fs.readFileSync(arPath), arPath);
    const out = ELF.writeAR(ar.members.map(m => ({ name: m.name, data: m.data })), true);
    fs.writeFileSync(arPath, out);
  }
  return 0;
}

// =========================================================================
// 6. triton5--netbsd-nm
// =========================================================================
function runNM(rawArgv) {
  const argv = expandResponseFiles(rawArgv);
  let externOnly = false, undefOnly = false, defOnly = false, noSort = false, printName = false;
  const files = [];
  for (const a of argv) {
    if (a === '-g' || a === '--extern-only') externOnly = true;
    else if (a === '-u' || a === '--undefined-only') undefOnly = true;
    else if (a === '--defined-only') defOnly = true;
    else if (a === '-p' || a === '--no-sort') noSort = true;
    else if (a === '-A' || a === '-o' || a === '--print-file-name') printName = true;
    else if (a === '-n' || a === '-v' || a === '-S' || a === '-P' || a === '-B') {}
    else if (a.startsWith('-')) { console.error(`triton5--netbsd-nm: unknown option '${a}'`); return 1; }
    else files.push(a);
  }
  function symChar(s, elf) {
    const isLocal = s.bindId === ELF.STB_LOCAL;
    if (s.shndx === ELF.SHN_UNDEF) return s.bindId === ELF.STB_WEAK ? 'w' : 'U';
    if (s.shndx === ELF.SHN_COMMON) return 'C';
    if (s.shndx === ELF.SHN_ABS) return isLocal ? 'a' : 'A';
    if (s.bindId === ELF.STB_WEAK) return s.typeId === ELF.STT_OBJECT ? 'V' : 'W';
    const sec = elf.sections[s.shndx];
    let ch = '?';
    if (sec) {
      if (sec.flags & ELF.SHF_EXECINSTR) ch = 'T';
      else if (sec.type === ELF.SHT_NOBITS) ch = 'B';
      else if (sec.flags & ELF.SHF_WRITE) ch = 'D';
      else ch = 'R';
    }
    return isLocal ? ch.toLowerCase() : ch;
  }
  function dumpElf(elf, label) {
    let syms = elf.symbols.filter(s => s.index > 0 && s.name);
    if (externOnly) syms = syms.filter(s => s.bindId !== ELF.STB_LOCAL);
    if (undefOnly) syms = syms.filter(s => s.shndx === ELF.SHN_UNDEF);
    if (defOnly) syms = syms.filter(s => s.shndx !== ELF.SHN_UNDEF);
    if (!noSort) syms.sort((a, b) => a.name.localeCompare(b.name));
    for (const s of syms) {
      const ch = symChar(s, elf);
      const val = s.shndx === ELF.SHN_UNDEF ? '        ' : (s.value >>> 0).toString(16).padStart(8, '0');
      const pfx = printName ? `${label}:` : '';
      console.log(`${pfx}${val} ${ch} ${s.name}`);
    }
  }
  for (const f of files) {
    const buf = new Uint8Array(fs.readFileSync(f));
    if (ELF.isAR(buf)) {
      const ar = ELF.readAR(buf, f);
      for (const m of ar.members) {
        if (!ELF.isELF(m.data)) continue;
        if (!printName) console.log(`\n${m.name}:`);
        dumpElf(ELF.readELF32(m.data, m.name), `${f}:${m.name}`);
      }
    } else {
      if (files.length > 1 && !printName) console.log(`\n${f}:`);
      dumpElf(ELF.readELF32(buf, f), f);
    }
  }
  return 0;
}

// =========================================================================
// 7. triton5--netbsd-objcopy
// =========================================================================
function runOBJCOPY(rawArgv) {
  const argv = expandResponseFiles(rawArgv);
  let outFmt = 'elf';
  const onlySecs = new Set();
  const removeSecs = new Set();
  let stripAll = false;
  const posArgs = [];

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-O' || a === '--output-target') { outFmt = argv[++i]; continue; }
    if (a.startsWith('-O')) { outFmt = a.slice(2); continue; }
    if (a === '-j' || a === '--only-section') { onlySecs.add(argv[++i]); continue; }
    if (a.startsWith('-j')) { onlySecs.add(a.slice(2)); continue; }
    if (a === '-R' || a === '--remove-section') { removeSecs.add(argv[++i]); continue; }
    if (a.startsWith('-R')) { removeSecs.add(a.slice(2)); continue; }
    if (a === '-S' || a === '--strip-all' || a === '-g' || a === '--strip-debug') { stripAll = true; continue; }
    if (a === '-x' || a === '-X' || a === '-p') continue;
    if (a.startsWith('-')) { console.error(`triton5--netbsd-objcopy: unrecognized option '${a}'`); return 1; }
    posArgs.push(a);
  }
  if (posArgs.length < 1) { console.error('usage: triton5--netbsd-objcopy [opts] infile [outfile]'); return 1; }
  const inFile = posArgs[0];
  const outFile = posArgs[1] || inFile;
  const elf = ELF.readELF32(fs.readFileSync(inFile), inFile);

  const keptSecs = elf.sections.filter(s => {
    if (s.type === ELF.SHT_NULL || s.type === ELF.SHT_SYMTAB || s.type === ELF.SHT_STRTAB || s.type === ELF.SHT_RELA) return false;
    if (onlySecs.size > 0 && !onlySecs.has(s.name)) return false;
    if (removeSecs.has(s.name)) return false;
    return true;
  });

  if (outFmt === 'binary') {
    const chunks = [];
    let total = 0;
    for (const s of keptSecs) {
      if (s.type === ELF.SHT_NOBITS || s.data.length === 0) continue;
      chunks.push(s.data);
      total += s.data.length;
    }
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.length; }
    fs.writeFileSync(outFile, out);
    return 0;
  }

  const outBytes = ELF.writeELF32({
    type: elf.type,
    entry: elf.entry,
    sections: keptSecs.map(s => ({
      name: s.name, type: s.type, flags: s.flags, addr: s.addr,
      align: s.align, entsize: s.entsize, data: s.data, size: s.size
    })),
    symbols: stripAll ? [] : elf.symbols.filter(s => s.index > 0).map(s => ({
      name: s.name, section: s.section, value: s.value, size: s.size,
      bind: s.bind, type: s.type, visibility: s.visibility
    })),
    relocs: elf.relocs.filter(r => keptSecs.some(s => s.name === r.section)),
    phdrs: elf.phdrs,
    stripSymbols: stripAll
  });
  fs.writeFileSync(outFile, outBytes);
  return 0;
}

// =========================================================================
// 8. triton5--netbsd-strip
// =========================================================================
function runSTRIP(rawArgv) {
  const argv = expandResponseFiles(rawArgv);
  let outFile = null;
  const files = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-o') { outFile = argv[++i]; continue; }
    if (a === '-s' || a === '-g' || a === '-S' || a === '-d' || a === '-x' || a === '-X' || a === '-p' || a === '--strip-all' || a === '--strip-debug' || a === '--strip-unneeded') continue;
    if (a === '-R') { i++; continue; }
    if (a.startsWith('-')) { console.error(`triton5--netbsd-strip: unrecognized option '${a}'`); return 1; }
    files.push(a);
  }
  for (const f of files) {
    const target = (files.length === 1 && outFile) ? outFile : f;
    const rc = runOBJCOPY(['-S', f, target]);
    if (rc !== 0) return rc;
  }
  return 0;
}

// =========================================================================
// 9. triton5--netbsd-size
// =========================================================================
function runSIZE(rawArgv) {
  const argv = expandResponseFiles(rawArgv);
  let sysv = false;
  const files = [];
  for (const a of argv) {
    if (a === '-A' || a === '--format=sysv') sysv = true;
    else if (a === '-B' || a === '--format=berkeley' || a === '-d' || a === '-x') {}
    else if (a.startsWith('-')) { console.error(`triton5--netbsd-size: unrecognized option '${a}'`); return 1; }
    else files.push(a);
  }
  if (!sysv) console.log('   text\t   data\t    bss\t    dec\t    hex\tfilename');
  for (const f of files) {
    const elf = ELF.readELF32(fs.readFileSync(f), f);
    let text = 0, data = 0, bss = 0;
    for (const s of elf.sections) {
      if (!(s.flags & ELF.SHF_ALLOC)) continue;
      const sz = (s.flags & ELF.SHF_EXECINSTR) ? (s.size / 2) : s.size;
      if (s.type === ELF.SHT_NOBITS) bss += sz;
      else if (s.flags & ELF.SHF_EXECINSTR) text += sz;
      else if (!(s.flags & ELF.SHF_WRITE)) text += sz;
      else data += sz;
    }
    const dec = text + data + bss;
    if (sysv) {
      console.log(`${f}  :`);
      console.log('section            size      addr');
      for (const s of elf.sections) {
        if (!(s.flags & ELF.SHF_ALLOC)) continue;
        console.log(`${s.name.padEnd(18)} ${String(s.size).padStart(6)} ${String(s.addr).padStart(9)}`);
      }
      console.log(`Total              ${String(dec).padStart(6)}\n`);
    } else {
      console.log(`${String(text).padStart(7)}\t${String(data).padStart(7)}\t${String(bss).padStart(7)}\t${String(dec).padStart(7)}\t${dec.toString(16).padStart(7)}\t${f}`);
    }
  }
  return 0;
}

// =========================================================================
// 10. triton5--netbsd-objdump
// =========================================================================
function runOBJDUMP(rawArgv) {
  const argv = expandResponseFiles(rawArgv);
  let doDisasm = false, doHeaders = false, doPhdrs = false, doSyms = false, doRelocs = false;
  const files = [];
  for (const a of argv) {
    if (a === '-d' || a === '-D' || a === '--disassemble') doDisasm = true;
    else if (a === '-h' || a === '--section-headers' || a === '--headers') doHeaders = true;
    else if (a === '-p' || a === '--private-headers') doPhdrs = true;
    else if (a === '-t' || a === '--syms') doSyms = true;
    else if (a === '-r' || a === '--reloc') doRelocs = true;
    else if (a === '-x' || a === '--all-headers') { doHeaders = doPhdrs = doSyms = doRelocs = true; }
    else if (a === '-f') { doPhdrs = true; }
    else if (a.startsWith('-')) { console.error(`triton5--netbsd-objdump: unrecognized option '${a}'`); return 1; }
    else files.push(a);
  }
  for (const f of files) {
    const elf = ELF.readELF32(fs.readFileSync(f), f);
    console.log(`\n${f}:     file format elf32-triton5 (EM_TRITON5=0x${elf.machine.toString(16)})\n`);
    if (doPhdrs && elf.phdrs.length > 0) {
      console.log('Program Header:');
      for (const p of elf.phdrs) {
        const pt = p.type === ELF.PT_LOAD ? 'LOAD' : (p.type === ELF.PT_TLS ? 'TLS ' : `0x${p.type.toString(16)}`);
        const fl = `${(p.flags & ELF.PF_R) ? 'r' : '-'}${(p.flags & ELF.PF_W) ? 'w' : '-'}${(p.flags & ELF.PF_X) ? 'x' : '-'}`;
        console.log(`  ${pt} off 0x${p.offset.toString(16)} vaddr 0x${(p.vaddr >>> 0).toString(16)} paddr 0x${(p.paddr >>> 0).toString(16)} filesz 0x${p.filesz.toString(16)} memsz 0x${p.memsz.toString(16)} flags ${fl} align ${p.align}`);
      }
      console.log('');
    }
    if (doHeaders) {
      console.log('Sections:\nIdx Name               Size      VMA       File off  Algn');
      for (const s of elf.sections) {
        if (s.index === 0) continue;
        console.log(`${String(s.index).padStart(3)} ${s.name.padEnd(18)} ${s.size.toString(16).padStart(8, '0')}  ${(s.addr >>> 0).toString(16).padStart(8, '0')}  ${s.offset.toString(16).padStart(8, '0')}  ${s.align}`);
      }
      console.log('');
    }
    if (doSyms) {
      console.log('SYMBOL TABLE:');
      for (const s of elf.symbols) {
        if (s.index === 0) continue;
        console.log(`${(s.value >>> 0).toString(16).padStart(8, '0')} ${s.bind[0]} ${s.type.padEnd(7)} ${(s.section || '*UND*').padEnd(12)} ${s.size.toString(16).padStart(8, '0')} ${s.name}`);
      }
      console.log('');
    }
    if (doRelocs && elf.relocs.length > 0) {
      console.log('RELOCATION RECORDS:');
      for (const r of elf.relocs) {
        console.log(`  ${r.section.padEnd(10)} ${r.offset.toString(16).padStart(8, '0')} ${r.type.padEnd(22)} ${r.symbol}${r.addend >= 0 ? '+' : ''}${r.addend}`);
      }
      console.log('');
    }
    if (doDisasm) {
      for (const s of elf.sections) {
        if (!(s.flags & ELF.SHF_EXECINSTR) || s.data.length === 0) continue;
        console.log(`Disassembly of section ${s.name}:\n`);
        const trytes = ELF.sectionBytesToTrytes(s.data, true);
        const symByOff = new Map();
        for (const sym of elf.symbols) {
          if (sym.section === s.name && sym.name) {
            const relOff = elf.type === ELF.ET_EXEC ? (sym.value - s.addr) : sym.value;
            symByOff.set(relOff, sym.name);
          }
        }
        for (let i = 0; i + 1 < trytes.length; i += 2) {
          if (symByOff.has(i)) {
            console.log(`${((s.addr + i) >>> 0).toString(16).padStart(8, '0')} <${symByOff.get(i)}>:`);
          }
          const t0 = trytes[i], t1 = trytes[i + 1];
          const pcMach = (s.addr - ISA.PAGE_BIAS) + i;
          const ins = disasmInstr(t0, t1, pcMach);
          console.log(`  ${((s.addr + i) >>> 0).toString(16).padStart(6, ' ')}:\t${String(t0).padStart(6)} ${String(t1).padStart(6)}\t${ins}`);
        }
      }
    }
  }
  return 0;
}

module.exports = {
  runGCC, runAS, runLD, runAR, runRANLIB, runNM, runOBJCOPY, runSTRIP, runSIZE, runOBJDUMP
};
