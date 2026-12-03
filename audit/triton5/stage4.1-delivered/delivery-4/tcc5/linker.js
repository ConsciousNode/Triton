'use strict';

/**
 * Triton 5.0 ELF32 Static Linker (`tcc5/linker.js` — triton5--netbsd-ld)
 * ConsciousNode SoftWorks — MIT License
 *
 * Links ELF32 relocatable objects (`.o`) and `ar` archives (`.a`) into an
 * ELF32 static executable (`ET_EXEC`, `EM_TRITON5 = 0x5435`) aligned to
 * balanced-3^7 (2,187-tryte) pages (`DECISION-PAGE-SIZE.md`, `ABI-5.md`).
 *
 * Supports GNU linker script commands: ENTRY, SECTIONS (wildcards, KEEP),
 * location counter `.`, ALIGN, PROVIDE, /DISCARD/, and symbol assignments.
 */

const ISA = (typeof require !== 'undefined') ? require('./isa') : globalThis.TCC5_ISA;
const ELF = (typeof require !== 'undefined') ? require('./elf') : globalThis.TCC5_ELF;

function alignUp(val, align) {
  if (process.env.TCC5_MUTANT_ALIGN_DOWN === '1' && align === 2187 && val > 2187) {
    return Math.floor(val / align) * align;
  }
  if (!align || align <= 1) return val;
  const r = val % align;
  return r === 0 ? val : val + (align - r);
}

// =========================================================================
// Linker Script Parser (ENTRY, SECTIONS, wildcards, KEEP, ., ALIGN, PROVIDE, /DISCARD/)
// =========================================================================
function stripLDComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/#[^\n]*/g, ' ');
}

function tokenizeLD(src) {
  const s = stripLDComments(src);
  const toks = [];
  let i = 0;
  while (i < s.length) {
    if (/\s/.test(s[i])) { i++; continue; }
    if (s[i] === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"') j++;
      toks.push(s.slice(i + 1, j));
      i = j + 1;
      continue;
    }
    const two = s.slice(i, i + 2);
    if (two === '+=' || two === '-=' || two === '==' || two === '!=' || two === '<=' || two === '>=') {
      toks.push(two); i += 2; continue;
    }
    if ('{}();:,=+-*/&|~<>?'.includes(s[i])) {
      // Handle /DISCARD/ as a single token
      if (s.slice(i, i + 9) === '/DISCARD/') {
        toks.push('/DISCARD/'); i += 9; continue;
      }
      toks.push(s[i]); i++; continue;
    }
    let j = i;
    while (j < s.length && !/[\s{}();:,=+\-*/&|~<>?"]/.test(s[j])) {
      // Allow '*' inside glob patterns like .text.*
      j++;
    }
    // Check if followed by '*' as part of glob like .text* or *
    if (j < s.length && s[j] === '*') {
      while (j < s.length && !/[\s{}();:,=+\-/&|~<>?"]/.test(s[j])) j++;
    }
    toks.push(s.slice(i, j));
    i = j;
  }
  return toks;
}

function parseLinkerScript(src) {
  const toks = tokenizeLD(src);
  let pos = 0;
  const peek = (k = 0) => toks[pos + k];
  const next = () => toks[pos++];
  const expect = (t) => {
    const got = next();
    if (got !== t) throw new Error(`Linker script: expected '${t}', got '${got}'`);
  };

  const script = { entry: null, items: [] };

  function readExprTokens(stopSet) {
    const out = [];
    let depth = 0;
    while (pos < toks.length) {
      const t = peek();
      if (depth === 0 && stopSet.has(t)) break;
      if (t === '(') depth++;
      else if (t === ')') depth--;
      out.push(next());
    }
    return out;
  }

  function parseInputPattern() {
    let keep = false;
    if (peek() === 'KEEP') {
      next();
      expect('(');
      keep = true;
    }
    // Pattern: fileGlob ( secGlob1 secGlob2 ... )
    const fileGlob = next();
    const secGlobs = [];
    if (peek() === '(') {
      next();
      while (pos < toks.length && peek() !== ')') {
        secGlobs.push(next());
      }
      expect(')');
    }
    if (keep) expect(')');
    return { kind: 'input', fileGlob, secGlobs, keep };
  }

  while (pos < toks.length) {
    const t = peek();
    if (t === 'ENTRY') {
      next(); expect('(');
      script.entry = next();
      expect(')');
      if (peek() === ';') next();
    } else if (t === 'OUTPUT_FORMAT' || t === 'OUTPUT_ARCH' || t === 'SEARCH_DIR' || t === 'GROUP' || t === 'INPUT') {
      next();
      if (peek() === '(') {
        let d = 0;
        do {
          const x = next();
          if (x === '(') d++;
          else if (x === ')') d--;
        } while (pos < toks.length && d > 0);
      }
      if (peek() === ';') next();
    } else if (t === 'SECTIONS') {
      next(); expect('{');
      while (pos < toks.length && peek() !== '}') {
        if (peek() === ';') { next(); continue; }
        if (peek() === 'PROVIDE' || peek() === 'PROVIDE_HIDDEN') {
          const isHidden = next() === 'PROVIDE_HIDDEN';
          expect('(');
          const sym = next();
          expect('=');
          const expr = readExprTokens(new Set([')']));
          expect(')');
          if (peek() === ';') next();
          script.items.push({ kind: 'provide', sym, expr, hidden: isHidden });
        } else if (peek(1) === '=' || peek(1) === '+=' || peek(1) === '-=') {
          const lhs = next();
          const op = next();
          const expr = readExprTokens(new Set([';', '}']));
          if (peek() === ';') next();
          script.items.push({ kind: 'assign', lhs, op, expr });
        } else {
          // Output section: name [vaddr] : { ... }
          const outName = next();
          let vaddrExpr = null;
          if (peek() !== ':') {
            vaddrExpr = readExprTokens(new Set([':']));
          }
          expect(':');
          expect('{');
          const cmds = [];
          while (pos < toks.length && peek() !== '}') {
            if (peek() === ';') { next(); continue; }
            if (peek() === 'PROVIDE' || peek() === 'PROVIDE_HIDDEN') {
              const isHidden = next() === 'PROVIDE_HIDDEN';
              expect('(');
              const sym = next();
              expect('=');
              const expr = readExprTokens(new Set([')']));
              expect(')');
              if (peek() === ';') next();
              cmds.push({ kind: 'provide', sym, expr, hidden: isHidden });
            } else if (peek(1) === '=' || peek(1) === '+=' || peek(1) === '-=') {
              const lhs = next();
              const op = next();
              const expr = readExprTokens(new Set([';', '}']));
              if (peek() === ';') next();
              cmds.push({ kind: 'assign', lhs, op, expr });
            } else {
              cmds.push(parseInputPattern());
              if (peek() === ';') next();
            }
          }
          expect('}');
          // Optional phdr/fill suffix
          while (pos < toks.length && (peek() === ':' || peek().startsWith(':'))) next();
          if (peek() === ';') next();
          script.items.push({ kind: 'section', name: outName, vaddrExpr, cmds });
        }
      }
      expect('}');
    } else {
      next();
    }
  }
  return script;
}

function evalLDExpr(tokens, env) {
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  function parseOr() {
    let v = parseAnd();
    while (peek() === '|') { next(); v = (v | parseAnd()) >>> 0; }
    return v;
  }
  function parseAnd() {
    let v = parseAdd();
    while (peek() === '&') { next(); v = (v & parseAdd()) >>> 0; }
    return v;
  }
  function parseAdd() {
    let v = parseMul();
    while (peek() === '+' || peek() === '-') {
      const op = next();
      const r = parseMul();
      v = op === '+' ? (v + r) : (v - r);
    }
    return v;
  }
  function parseMul() {
    let v = parseUnary();
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const op = next();
      const r = parseUnary();
      if (op === '*') v = v * r;
      else if (op === '/') v = Math.trunc(v / r);
      else v = v % r;
    }
    return v;
  }
  function parseUnary() {
    if (peek() === '-') { next(); return -parseUnary(); }
    if (peek() === '+') { next(); return parseUnary(); }
    if (peek() === '~') { next(); return (~parseUnary()) >>> 0; }
    return parsePrimary();
  }
  function parsePrimary() {
    const t = next();
    if (t === '(') {
      const v = parseOr();
      if (peek() === ')') next();
      return v;
    }
    if (t === '.') return env.dot;
    if (t === 'ALIGN') {
      if (peek() === '(') next();
      const a = parseOr();
      let base = env.dot;
      if (peek() === ',') { next(); base = a; const al = parseOr(); if (peek() === ')') next(); return env.alignFn(base, al); }
      if (peek() === ')') next();
      return env.alignFn(base, a);
    }
    if (t === 'SIZEOF' || t === 'ADDR') {
      if (peek() === '(') next();
      const sname = next();
      if (peek() === ')') next();
      const lay = env.secLayout[sname];
      if (!lay) return 0;
      return t === 'SIZEOF' ? lay.size : lay.cAddr;
    }
    if (t === 'DEFINED') {
      if (peek() === '(') next();
      const sym = next();
      if (peek() === ')') next();
      return env.globalSyms.has(sym) ? 1 : 0;
    }
    if (/^0x[0-9a-fA-F]+$/i.test(t)) return parseInt(t, 16);
    if (/^\d+[KkMm]?$/.test(t)) {
      if (t.endsWith('K') || t.endsWith('k')) return parseInt(t, 10) * 1024;
      if (t.endsWith('M') || t.endsWith('m')) return parseInt(t, 10) * 1024 * 1024;
      return parseInt(t, 10);
    }
    const sym = env.globalSyms.get(t);
    if (sym) return sym.cAddr;
    if (env.extraSyms && env.extraSyms.has(t)) return env.extraSyms.get(t);
    return 0;
  }
  return parseOr();
}

function globMatch(pattern, str) {
  if (pattern === '*') return true;
  let re = '^';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') re += '.*';
    else if (c === '?') re += '.';
    else if ('.+^${}()|[]\\'.includes(c)) re += '\\' + c;
    else re += c;
  }
  re += '$';
  return new RegExp(re).test(str);
}

// Convert parsed ELF32 ET_REL object to internal linker object form
function elfToLinkerObj(elf) {
  const sections = {};
  for (const s of elf.sections) {
    if (s.type === ELF.SHT_NULL || s.type === ELF.SHT_SYMTAB || s.type === ELF.SHT_STRTAB || s.type === ELF.SHT_RELA) {
      continue;
    }
    const isExec = (s.flags & ELF.SHF_EXECINSTR) !== 0;
    const isBss = s.type === ELF.SHT_NOBITS;
    const trytes = isBss ? null : Array.from(ELF.sectionBytesToTrytes(s.data, isExec));
    sections[s.name] = {
      name: s.name,
      type: s.type,
      flags: s.flags,
      align: s.align || 1,
      entsize: s.entsize || 0,
      trytes,
      size: isBss ? s.size : trytes.length,
      isBss
    };
  }
  const symbols = [];
  for (const s of elf.symbols) {
    if (s.index === 0) continue;
    symbols.push({
      name: s.name,
      section: s.section,
      offset: s.value,
      size: s.size,
      bind: s.bind,
      type: s.type,
      visibility: s.visibility
    });
  }
  return {
    filename: elf.filename,
    sections,
    symbols,
    relocs: elf.relocs
  };
}

/**
 * Link inputs (array of ELF32 Uint8Array/Buffer, AR archive Uint8Array/Buffer,
 * or structured T5O objects) into an ELF32 static executable.
 *
 * Returns { elf: Uint8Array, entryC, entryMach, sections, symbols, phdrs, tls, warnings }
 */
function linkELF(inputs, options = {}) {
  const pageSize = options.pageSize || ISA.PAGE_SIZE; // 2187
  const bias = options.bias !== undefined ? options.bias : ISA.PAGE_BIAS; // 1093
  const script = options.linkerScript ? parseLinkerScript(options.linkerScript) : null;
  const entrySymbol = options.entry || (script && script.entry) || '_start';
  const relocOffsetDelta = options.debugRelocDelta || 0;
  const alignFn = options.alignFn || alignUp;
  const warnings = [];

  // Step 1: Separate direct objects and archives, then perform iterative archive extraction
  const directObjs = [];
  const archives = [];

  function normalizeInput(inp, idx) {
    if (inp && inp.kind === 'group') {
      for (const g of inp.items) normalizeInput(g, idx);
      return;
    }
    if (inp instanceof Uint8Array || Buffer.isBuffer(inp)) {
      const buf = inp instanceof Uint8Array ? inp : new Uint8Array(inp);
      if (ELF.isAR(buf)) {
        archives.push(ELF.readAR(buf, `archive_${idx}.a`));
      } else if (ELF.isELF(buf)) {
        directObjs.push(elfToLinkerObj(ELF.readELF32(buf, `obj_${idx}.o`)));
      } else {
        throw new Error(`Linker: input ${idx} is neither ELF32 nor ar archive`);
      }
    } else if (inp && inp.data && (inp.data instanceof Uint8Array || Buffer.isBuffer(inp.data))) {
      const buf = inp.data instanceof Uint8Array ? inp.data : new Uint8Array(inp.data);
      if (ELF.isAR(buf)) {
        archives.push(ELF.readAR(buf, inp.name || `archive_${idx}.a`));
      } else if (ELF.isELF(buf)) {
        directObjs.push(elfToLinkerObj(ELF.readELF32(buf, inp.name || `obj_${idx}.o`)));
      } else {
        throw new Error(`Linker: input '${inp.name}' is neither ELF32 nor ar archive`);
      }
    } else if (inp && inp.sections && inp.symbols) {
      // Structured T5O object
      const secs = {};
      for (const [sn, sv] of Object.entries(inp.sections)) {
        const isBss = sv.trytes === null || sv.type === ELF.SHT_NOBITS;
        secs[sn] = {
          name: sn,
          type: sv.type !== undefined ? sv.type : (isBss ? ELF.SHT_NOBITS : ELF.SHT_PROGBITS),
          flags: typeof sv.flags === 'number' ? sv.flags : ELF.parseSecFlags(sn, sv.flags || (sn === '.text' ? 'AX' : (sn === '.data' || sn === '.bss' ? 'AW' : 'A'))),
          align: sv.align || 1,
          entsize: sv.entsize || 0,
          trytes: sv.trytes ? Array.from(sv.trytes) : null,
          size: sv.trytes ? sv.trytes.length : (sv.size || 0),
          isBss
        };
      }
      directObjs.push({
        filename: inp.filename || `t5o_${idx}.o`,
        sections: secs,
        symbols: inp.symbols,
        relocs: inp.relocs || []
      });
    } else {
      throw new Error(`Linker: unsupported input at index ${idx}`);
    }
  }

  for (let i = 0; i < inputs.length; i++) normalizeInput(inputs[i], i);

  // Iterative archive resolution (extract members defining needed undefined symbols)
  const objects = [...directObjs];
  const defined = new Set();
  const needed = new Set([entrySymbol]);

  function trackObj(obj) {
    for (const s of obj.symbols) {
      if (!s.name) continue;
      if (s.section && s.section !== '*COM*' && s.bind !== 'LOCAL') {
        defined.add(s.name);
        needed.delete(s.name);
      }
    }
    for (const r of obj.relocs) {
      if (r.symbol && !defined.has(r.symbol)) {
        // Ignore if defined as LOCAL in same obj
        const isLocalDef = obj.symbols.some(s => s.name === r.symbol && s.section && s.bind === 'LOCAL');
        if (!isLocalDef) needed.add(r.symbol);
      }
    }
    for (const s of obj.symbols) {
      if (s.name && !s.section && s.bind === 'GLOBAL' && !defined.has(s.name)) {
        needed.add(s.name);
      }
    }
  }

  for (const o of objects) trackObj(o);

  if (archives.length > 0) {
    const extracted = archives.map(() => new Set());
    let changed = true;
    while (changed) {
      changed = false;
      for (let ai = 0; ai < archives.length; ai++) {
        const ar = archives[ai];
        for (const sym of Array.from(needed)) {
          if (defined.has(sym)) { needed.delete(sym); continue; }
          let memberIndices = ar.symIndex.get(sym);
          if (!memberIndices && ar.symIndex.size === 0) {
            // Archive without symbol index: scan members
            memberIndices = [];
            for (let mi = 0; mi < ar.members.length; mi++) {
              if (extracted[ai].has(mi)) continue;
              const m = ar.members[mi];
              if (!ELF.isELF(m.data)) continue;
              const e = ELF.readELF32(m.data, `${ar.filename}(${m.name})`);
              if (e.symbols.some(s => s.name === sym && s.section && s.bind !== 'LOCAL')) {
                memberIndices.push(mi);
                break;
              }
            }
          }
          if (!memberIndices) continue;
          for (const mi of memberIndices) {
            if (extracted[ai].has(mi)) continue;
            extracted[ai].add(mi);
            const m = ar.members[mi];
            const parsed = elfToLinkerObj(ELF.readELF32(m.data, `${ar.filename}(${m.name})`));
            objects.push(parsed);
            trackObj(parsed);
            changed = true;
            break;
          }
        }
      }
    }
  }

  // Step 2: Determine output section mapping (either via linker script or default)
  // Collect all input sections: { objIdx, inName, sec }
  const discarded = new Set(); // `${objIdx}:${inName}`
  const outSecOrder = [];
  const outSections = new Map(); // outName -> { name, type, flags, align, entsize, isBss, trytes, size, parts: [] }

  function ensureOutSec(name, sampleSec) {
    if (!outSections.has(name)) {
      const isBss = sampleSec ? sampleSec.isBss : (name === '.bss' || name === '.tbss');
      const flags = sampleSec ? sampleSec.flags
        : (name === '.text' ? (ELF.SHF_ALLOC | ELF.SHF_EXECINSTR)
        : (name === '.rodata' ? ELF.SHF_ALLOC
        : (name === '.tdata' || name === '.tbss' ? (ELF.SHF_ALLOC | ELF.SHF_WRITE | ELF.SHF_TLS)
        : (ELF.SHF_ALLOC | ELF.SHF_WRITE))));
      const type = sampleSec ? sampleSec.type : (isBss ? ELF.SHT_NOBITS : ELF.SHT_PROGBITS);
      const entry = {
        name, type, flags,
        align: sampleSec ? sampleSec.align : (name === '.text' ? 2 : 4),
        entsize: sampleSec ? sampleSec.entsize : ((flags & ELF.SHF_EXECINSTR) ? 2 : 0),
        isBss,
        trytes: isBss ? null : [],
        size: 0,
        vaddrExpr: null,
        parts: []
      };
      outSections.set(name, entry);
      outSecOrder.push(name);
    }
    return outSections.get(name);
  }

  const assignedInSec = new Map(); // `${objIdx}:${inName}` -> { outName, offset }

  if (script) {
    for (const item of script.items) {
      if (item.kind !== 'section') continue;
      const outName = item.name;
      if (outName === '/DISCARD/') {
        for (const cmd of item.cmds) {
          if (cmd.kind !== 'input') continue;
          for (let oi = 0; oi < objects.length; oi++) {
            const obj = objects[oi];
            if (!globMatch(cmd.fileGlob, obj.filename)) continue;
            for (const inName of Object.keys(obj.sections)) {
              const key = `${oi}:${inName}`;
              if (assignedInSec.has(key) || discarded.has(key)) continue;
              if (cmd.secGlobs.some(g => globMatch(g, inName))) {
                discarded.add(key);
              }
            }
          }
        }
        continue;
      }
      for (const cmd of item.cmds) {
        if (cmd.kind !== 'input') continue;
        for (let oi = 0; oi < objects.length; oi++) {
          const obj = objects[oi];
          if (!globMatch(cmd.fileGlob, obj.filename)) continue;
          for (const [inName, sec] of Object.entries(obj.sections)) {
            const key = `${oi}:${inName}`;
            if (assignedInSec.has(key) || discarded.has(key)) continue;
            if (cmd.secGlobs.some(g => globMatch(g, inName))) {
              const out = ensureOutSec(outName, sec);
              if (item.vaddrExpr && !out.vaddrExpr) out.vaddrExpr = item.vaddrExpr;
              const al = Math.max(sec.align || 1, (out.flags & ELF.SHF_EXECINSTR) ? 2 : 1);
              if (al > out.align) out.align = al;
              const aligned = alignFn(out.size, al);
              const pad = aligned - out.size;
              if (!out.isBss && out.trytes) {
                for (let p = 0; p < pad; p++) out.trytes.push(0);
                if (sec.trytes) {
                  for (let k = 0; k < sec.trytes.length; k++) out.trytes.push(sec.trytes[k]);
                } else {
                  for (let k = 0; k < sec.size; k++) out.trytes.push(0);
                }
                out.size = out.trytes.length;
              } else {
                out.size = aligned + sec.size;
              }
              assignedInSec.set(key, { outName, offset: aligned });
            }
          }
        }
      }
    }
  }

  // Default canonical placement for any unassigned input sections
  const canonicalOrder = ['.text', '.rodata', '.init_array', '.fini_array', '.tdata', '.tbss', '.data', '.bss'];
  for (const cname of canonicalOrder) {
    if (!outSections.has(cname)) ensureOutSec(cname, null);
  }

  function defaultOutName(inName) {
    if (inName === '.text' || inName.startsWith('.text.')) return '.text';
    if (inName === '.rodata' || inName.startsWith('.rodata.')) return '.rodata';
    if (inName === '.data' || inName.startsWith('.data.')) return '.data';
    if (inName === '.bss' || inName.startsWith('.bss.')) return '.bss';
    if (inName === '.tdata' || inName.startsWith('.tdata.')) return '.tdata';
    if (inName === '.tbss' || inName.startsWith('.tbss.')) return '.tbss';
    if (inName === '.init_array' || inName.startsWith('.init_array.')) return '.init_array';
    if (inName === '.fini_array' || inName.startsWith('.fini_array.')) return '.fini_array';
    return inName;
  }

  for (let oi = 0; oi < objects.length; oi++) {
    const obj = objects[oi];
    for (const [inName, sec] of Object.entries(obj.sections)) {
      const key = `${oi}:${inName}`;
      if (assignedInSec.has(key) || discarded.has(key)) continue;
      if (inName.startsWith('.gnu.warning.')) {
        const warnSym = inName.slice('.gnu.warning.'.length);
        const msg = sec.trytes ? String.fromCharCode(...sec.trytes.filter(b => b > 0)) : '';
        warnings.push({ symbol: warnSym, message: msg, from: obj.filename });
        discarded.add(key);
        continue;
      }
      const outName = defaultOutName(inName);
      const out = ensureOutSec(outName, sec);
      const al = Math.max(sec.align || 1, (out.flags & ELF.SHF_EXECINSTR) ? 2 : 1);
      if (al > out.align) out.align = al;
      const aligned = alignFn(out.size, al);
      const pad = aligned - out.size;
      if (!out.isBss && out.trytes) {
        for (let p = 0; p < pad; p++) out.trytes.push(0);
        if (sec.trytes) {
          for (let k = 0; k < sec.trytes.length; k++) out.trytes.push(sec.trytes[k]);
        } else {
          for (let k = 0; k < sec.size; k++) out.trytes.push(0);
        }
        out.size = out.trytes.length;
      } else {
        out.size = aligned + sec.size;
      }
      assignedInSec.set(key, { outName, offset: aligned });
    }
  }

  // Step 3: Allocate SHN_COMMON symbols into .bss if not strongly defined elsewhere
  const strongDefined = new Set();
  for (const obj of objects) {
    for (const s of obj.symbols) {
      if (s.section && s.section !== '*COM*' && s.bind !== 'LOCAL') strongDefined.add(s.name);
    }
  }
  const commonSyms = new Map(); // name -> { size, align }
  for (const obj of objects) {
    for (const s of obj.symbols) {
      if (s.section === '*COM*' && !strongDefined.has(s.name)) {
        const prev = commonSyms.get(s.name);
        if (!prev) commonSyms.set(s.name, { size: s.size, align: Math.max(1, s.offset || 4) });
        else {
          prev.size = Math.max(prev.size, s.size);
          prev.align = Math.max(prev.align, s.offset || 4);
        }
      }
    }
  }
  const commonOffsets = new Map();
  const bssOut = ensureOutSec('.bss', null);
  for (const [name, info] of commonSyms.entries()) {
    const off = alignFn(bssOut.size, info.align);
    commonOffsets.set(name, off);
    bssOut.size = off + info.size;
  }

  // Step 4: Assign C addresses (and machine addresses A = P - bias) to output sections
  // .text starts at C page 1 = pageSize (2187) => machine address 1094 (frame 1).
  let curCAddr = options.textStart || pageSize;
  const secLayout = {};
  const extraScriptSyms = new Map();
  const providedSyms = []; // { sym, expr, hidden }

  // Group ALLOC sections in canonical order first, then any custom ALLOC sections
  const orderedAlloc = [];
  for (const n of outSecOrder) {
    const o = outSections.get(n);
    if ((o.flags & ELF.SHF_ALLOC) !== 0) orderedAlloc.push(n);
  }
  const nonAlloc = [];
  for (const n of outSecOrder) {
    const o = outSections.get(n);
    if ((o.flags & ELF.SHF_ALLOC) === 0) nonAlloc.push(n);
  }

  // TLS layout: Variant I — TCB (8 trytes) at SPR_TLS, followed by .tdata then .tbss
  let tlsOffset = ELF.TLS_TCB_SIZE;
  let tlsTdataSize = 0;
  let tlsTotalSize = 0;
  let tlsAlign = 4;
  let tlsVaddr = 0;

  // Apply script assignments/section layout if script provided
  const scriptAssignBySec = new Map();
  if (script) {
    const env = { dot: curCAddr, secLayout, globalSyms: new Map(), extraSyms: extraScriptSyms, alignFn };
    for (const item of script.items) {
      if (item.kind === 'assign') {
        if (item.lhs === '.') {
          const v = evalLDExpr(item.expr, env);
          env.dot = item.op === '+=' ? env.dot + v : (item.op === '-=' ? env.dot - v : v);
          curCAddr = env.dot;
        } else {
          const v = evalLDExpr(item.expr, env);
          extraScriptSyms.set(item.lhs, v);
        }
      } else if (item.kind === 'provide') {
        providedSyms.push(item);
      } else if (item.kind === 'section' && item.name !== '/DISCARD/') {
        if (item.vaddrExpr) {
          env.dot = evalLDExpr(item.vaddrExpr, env);
        }
        scriptAssignBySec.set(item.name, item);
      }
    }
  }

  for (const sname of orderedAlloc) {
    const o = outSections.get(sname);
    const isTls = (o.flags & ELF.SHF_TLS) !== 0;
    if (isTls) {
      if (o.size > 0) {
        tlsAlign = Math.max(tlsAlign, o.align || 4);
        tlsOffset = alignFn(tlsOffset, o.align || 4);
      }
      if (!o.isBss) {
        curCAddr = alignFn(curCAddr, pageSize);
        if (tlsVaddr === 0) tlsVaddr = curCAddr;
        secLayout[sname] = {
          name: sname, cAddr: curCAddr, machAddr: curCAddr - bias,
          size: o.size, pageCount: o.size === 0 ? 0 : Math.ceil(o.size / pageSize),
          isBss: false, isTls: true, tlsOff: tlsOffset
        };
        tlsTdataSize = o.size;
        tlsOffset += o.size;
        if (o.size > 0) curCAddr = alignFn(curCAddr + o.size, pageSize);
      } else {
        secLayout[sname] = {
          name: sname, cAddr: tlsVaddr + tlsTdataSize, machAddr: (tlsVaddr + tlsTdataSize) - bias,
          size: o.size, pageCount: 0,
          isBss: true, isTls: true, tlsOff: tlsOffset
        };
        tlsOffset += o.size;
      }
      tlsTotalSize = tlsOffset - ELF.TLS_TCB_SIZE;
      continue;
    }

    if (o.size === 0 && !canonicalOrder.includes(sname)) continue;
    curCAddr = alignFn(curCAddr, pageSize);
    const machAddr = curCAddr - bias;
    const pageCount = o.size === 0 ? 0 : Math.ceil(o.size / pageSize);
    secLayout[sname] = {
      name: sname, cAddr: curCAddr, machAddr, size: o.size, pageCount, isBss: o.isBss, isTls: false
    };
    if (o.size > 0) {
      curCAddr = alignFn(curCAddr + o.size, pageSize);
    }
  }

  // Step 5: Build global and per-object local symbol tables
  const globalSyms = new Map();
  const localSyms = objects.map(() => new Map());

  for (let oi = 0; oi < objects.length; oi++) {
    const obj = objects[oi];
    for (const sym of obj.symbols) {
      if (!sym.name || !sym.section) continue;
      if (sym.section === '*ABS*') {
        const entry = {
          name: sym.name, machAddr: sym.offset - bias, cAddr: sym.offset,
          bind: sym.bind, type: sym.type, size: sym.size || 0,
          visibility: sym.visibility || 'DEFAULT', section: '*ABS*', objIdx: oi, isTls: false
        };
        if (sym.bind === 'LOCAL') localSyms[oi].set(sym.name, entry);
        else if (!globalSyms.has(sym.name) || (globalSyms.get(sym.name).bind === 'WEAK' && sym.bind === 'GLOBAL')) {
          globalSyms.set(sym.name, entry);
        }
        continue;
      }
      if (sym.section === '*COM*') {
        if (!commonOffsets.has(sym.name)) continue;
        const lay = secLayout['.bss'];
        const off = commonOffsets.get(sym.name);
        const entry = {
          name: sym.name, machAddr: lay.machAddr + off, cAddr: lay.cAddr + off,
          bind: 'GLOBAL', type: 'OBJECT', size: commonSyms.get(sym.name).size,
          visibility: sym.visibility || 'DEFAULT', section: '.bss', objIdx: oi, isTls: false
        };
        if (!globalSyms.has(sym.name)) globalSyms.set(sym.name, entry);
        continue;
      }
      const key = `${oi}:${sym.section}`;
      if (discarded.has(key)) continue;
      const mapped = assignedInSec.get(key);
      if (!mapped) continue;
      const lay = secLayout[mapped.outName];
      if (!lay) continue; // non-alloc section
      const offInOut = mapped.offset + sym.offset;
      const isTls = lay.isTls || sym.type === 'TLS';
      const entry = {
        name: sym.name,
        machAddr: isTls ? (lay.tlsOff + offInOut) : (lay.machAddr + offInOut),
        cAddr: isTls ? (lay.tlsOff + offInOut) : (lay.cAddr + offInOut),
        tlsOff: isTls ? (lay.tlsOff + offInOut) : 0,
        bind: sym.bind,
        type: sym.type,
        size: sym.size || 0,
        visibility: sym.visibility || 'DEFAULT',
        section: mapped.outName,
        objIdx: oi,
        isTls
      };
      if (sym.bind === 'LOCAL') {
        localSyms[oi].set(sym.name, entry);
      } else {
        const prev = globalSyms.get(sym.name);
        if (prev) {
          if (prev.bind === 'GLOBAL' && sym.bind === 'GLOBAL') {
            throw new Error(`Linker: duplicate global symbol '${sym.name}' (${objects[prev.objIdx].filename} and ${obj.filename})`);
          }
          if (prev.bind === 'WEAK' && sym.bind === 'GLOBAL') {
            globalSyms.set(sym.name, entry);
          }
        } else {
          globalSyms.set(sym.name, entry);
        }
      }
    }
  }

  // Built-in linker-defined symbols + __start_<sec> / __stop_<sec> for C-identifier sections
  const bssLay = secLayout['.bss'];
  const initLay = secLayout['.init_array'];
  const finiLay = secLayout['.fini_array'];
  const stackTopC = (options.ramSize || 4782969) - pageSize;

  const builtinSyms = {
    '__bss_start':        { cAddr: bssLay.cAddr, machAddr: bssLay.machAddr },
    '__bss_end':          { cAddr: bssLay.cAddr + bssLay.size, machAddr: bssLay.machAddr + bssLay.size },
    '__preinit_array_start': { cAddr: initLay.cAddr, machAddr: initLay.machAddr },
    '__preinit_array_end':   { cAddr: initLay.cAddr, machAddr: initLay.machAddr },
    '__init_array_start': { cAddr: initLay.cAddr, machAddr: initLay.machAddr },
    '__init_array_end':   { cAddr: initLay.cAddr + initLay.size, machAddr: initLay.machAddr + initLay.size },
    '__fini_array_start': { cAddr: finiLay.cAddr, machAddr: finiLay.machAddr },
    '__fini_array_end':   { cAddr: finiLay.cAddr + finiLay.size, machAddr: finiLay.machAddr + finiLay.size },
    '_edata':             { cAddr: bssLay.cAddr, machAddr: bssLay.machAddr },
    '__edata':            { cAddr: bssLay.cAddr, machAddr: bssLay.machAddr },
    '_end':               { cAddr: curCAddr, machAddr: curCAddr - bias },
    'end':                { cAddr: curCAddr, machAddr: curCAddr - bias },
    '__end':              { cAddr: curCAddr, machAddr: curCAddr - bias },
    '__stack_top':        { cAddr: stackTopC, machAddr: stackTopC - bias }
  };

  for (const [sname, lay] of Object.entries(secLayout)) {
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(sname)) {
      builtinSyms[`__start_${sname}`] = { cAddr: lay.cAddr, machAddr: lay.machAddr };
      builtinSyms[`__stop_${sname}`] = { cAddr: lay.cAddr + lay.size, machAddr: lay.machAddr + lay.size };
    }
  }

  for (const [name, info] of Object.entries(builtinSyms)) {
    if (!globalSyms.has(name)) {
      globalSyms.set(name, {
        name, machAddr: info.machAddr, cAddr: info.cAddr,
        bind: 'GLOBAL', type: 'NOTYPE', size: 0, visibility: 'DEFAULT',
        section: '*ABS*', objIdx: -1, isTls: false
      });
    }
  }

  // Apply script extra symbols & PROVIDE symbols
  for (const [name, val] of extraScriptSyms.entries()) {
    globalSyms.set(name, {
      name, machAddr: val - bias, cAddr: val,
      bind: 'GLOBAL', type: 'NOTYPE', size: 0, visibility: 'DEFAULT',
      section: '*ABS*', objIdx: -1, isTls: false
    });
  }
  if (providedSyms.length > 0) {
    const env = { dot: curCAddr, secLayout, globalSyms, extraSyms: extraScriptSyms, alignFn };
    for (const p of providedSyms) {
      if (!globalSyms.has(p.sym)) {
        const val = evalLDExpr(p.expr, env);
        globalSyms.set(p.sym, {
          name: p.sym, machAddr: val - bias, cAddr: val,
          bind: 'GLOBAL', type: 'NOTYPE', size: 0, visibility: p.hidden ? 'HIDDEN' : 'DEFAULT',
          section: '*ABS*', objIdx: -1, isTls: false
        });
      }
    }
  }

  // Step 6: Apply all relocations
  // Track weak undefined symbols (allowed to resolve to 0)
  const weakUndef = new Set();
  for (const obj of objects) {
    for (const s of obj.symbols) {
      if (!s.section && s.bind === 'WEAK') weakUndef.add(s.name);
    }
  }

  for (let oi = 0; oi < objects.length; oi++) {
    const obj = objects[oi];
    for (const r of obj.relocs) {
      const key = `${oi}:${r.section}`;
      if (discarded.has(key)) continue;
      const mapped = assignedInSec.get(key);
      if (!mapped) continue;
      const out = outSections.get(mapped.outName);
      const lay = secLayout[mapped.outName];
      if (!out || !out.trytes || !lay) continue;

      let target = localSyms[oi].get(r.symbol) || globalSyms.get(r.symbol);
      if (!target) {
        if (weakUndef.has(r.symbol)) {
          target = { name: r.symbol, machAddr: -bias, cAddr: 0, tlsOff: 0, isTls: false };
        } else {
          throw new Error(`Linker: undefined symbol '${r.symbol}' referenced in ${obj.filename}:${r.section}`);
        }
      }

      const pOff = mapped.offset + r.offset;
      const pMach = lay.machAddr + pOff;
      const addendVal = (process.env.TCC5_MUTANT_RELOC_SIGN === '1') ? -(r.addend || 0) : (r.addend || 0);
      const sMach = target.machAddr + addendVal + relocOffsetDelta;
      const sC = target.cAddr + addendVal + relocOffsetDelta;
      const sTls = (target.tlsOff || target.cAddr) + addendVal + relocOffsetDelta + (process.env.TCC5_MUTANT_TLS_OFF_BY_4 === '1' ? 4 : 0);
      const rType = typeof r.type === 'number' ? ELF.RELOC_ID_TO_NAME[r.type] : r.type;

      switch (rType) {
        case 'R_TRITON5_NONE':
          break;
        case 'R_TRITON5_REL9':
        case 'R_T5_REL9': {
          const rel = sMach - (pMach + 2);
          if (rel < -ISA.TRYTE_HALF || rel > ISA.TRYTE_HALF) {
            throw new Error(`Linker: R_TRITON5_REL9 to '${r.symbol}' out of range (${rel})`);
          }
          out.trytes[pOff + 1] = ISA.balRem(rel, ISA.TRYTE_MOD, ISA.TRYTE_HALF);
          break;
        }
        case 'R_TRITON5_ABS27_LO':
        case 'R_T5_ABS27_LO':
          out.trytes[pOff + 1] = ISA.numberToWord(sMach)[0];
          break;
        case 'R_TRITON5_ABS27_MID':
        case 'R_T5_ABS27_MID':
          out.trytes[pOff + 1] = ISA.numberToWord(sMach)[1];
          break;
        case 'R_TRITON5_ABS27_HI':
        case 'R_T5_ABS27_HI':
          out.trytes[pOff + 1] = ISA.numberToWord(sMach)[2];
          break;
        case 'R_TRITON5_CADDR27_LO':
        case 'R_T5_CADDR27_LO':
          out.trytes[pOff + 1] = ISA.numberToWord(sC)[0];
          break;
        case 'R_TRITON5_CADDR27_MID':
        case 'R_T5_CADDR27_MID':
          out.trytes[pOff + 1] = ISA.numberToWord(sC)[1];
          break;
        case 'R_TRITON5_CADDR27_HI':
        case 'R_T5_CADDR27_HI':
          out.trytes[pOff + 1] = ISA.numberToWord(sC)[2];
          break;
        case 'R_TRITON5_CADDR32':
        case 'R_T5_CADDR32': {
          const u = sC >>> 0;
          out.trytes[pOff + 0] = u & 0xFF;
          out.trytes[pOff + 1] = (u >>> 8) & 0xFF;
          out.trytes[pOff + 2] = (u >>> 16) & 0xFF;
          out.trytes[pOff + 3] = (u >>> 24) & 0xFF;
          break;
        }
        case 'R_TRITON5_ABS32': {
          const u = sMach >>> 0;
          out.trytes[pOff + 0] = u & 0xFF;
          out.trytes[pOff + 1] = (u >>> 8) & 0xFF;
          out.trytes[pOff + 2] = (u >>> 16) & 0xFF;
          out.trytes[pOff + 3] = (u >>> 24) & 0xFF;
          break;
        }
        case 'R_TRITON5_TLS_LE_LO':
        case 'R_TRITON5_TLS_IE_LO':
          out.trytes[pOff + 1] = ISA.numberToWord(sTls)[0];
          break;
        case 'R_TRITON5_TLS_LE_MID':
        case 'R_TRITON5_TLS_IE_MID':
          out.trytes[pOff + 1] = ISA.numberToWord(sTls)[1];
          break;
        case 'R_TRITON5_TLS_LE_HI':
        case 'R_TRITON5_TLS_IE_HI':
          out.trytes[pOff + 1] = ISA.numberToWord(sTls)[2];
          break;
        case 'R_TRITON5_TLS_LE32': {
          const u = sTls >>> 0;
          out.trytes[pOff + 0] = u & 0xFF;
          out.trytes[pOff + 1] = (u >>> 8) & 0xFF;
          out.trytes[pOff + 2] = (u >>> 16) & 0xFF;
          out.trytes[pOff + 3] = (u >>> 24) & 0xFF;
          break;
        }
        default:
          throw new Error(`Linker: unknown relocation type '${rType}'`);
      }
    }
  }

  const entry = globalSyms.get(entrySymbol);
  if (!entry) throw new Error(`Linker: entry symbol '${entrySymbol}' not defined`);

  // Step 7: Build ELF32 ET_EXEC sections and program headers
  // Pre-compute file offsets for PT_LOAD segments (aligned to pageSize = 2187)
  const loadSecs = orderedAlloc.filter(sn => {
    const o = outSections.get(sn);
    const lay = secLayout[sn];
    return lay && (o.size > 0 || (sn === '.bss' && o.size > 0)) && !(lay.isTls && lay.isBss);
  });

  const hasTls = tlsTotalSize > 0;
  const numPhdrs = loadSecs.length + (hasTls ? 1 : 0);
  let fileOff = alignUp(52 + numPhdrs * 32, pageSize);

  const phdrs = [];
  const elfSections = [];

  for (const sname of orderedAlloc) {
    const o = outSections.get(sname);
    const lay = secLayout[sname];
    if (!lay) continue;
    if (o.size === 0 && !canonicalOrder.includes(sname)) continue;

    const isExec = (o.flags & ELF.SHF_EXECINSTR) !== 0;
    const data = o.isBss ? new Uint8Array(0) : ELF.trytesToSectionBytes(o.trytes, isExec);
    let secFileOff = fileOff;

    if (loadSecs.includes(sname)) {
      if (!o.isBss) {
        fileOff = alignUp(fileOff, pageSize);
        secFileOff = fileOff;
        fileOff += data.length;
      }
      let pFlags = ELF.PF_R;
      if (o.flags & ELF.SHF_WRITE) pFlags |= ELF.PF_W;
      if (o.flags & ELF.SHF_EXECINSTR) pFlags |= ELF.PF_X;
      phdrs.push({
        type: ELF.PT_LOAD,
        offset: o.isBss ? 0 : secFileOff,
        vaddr: lay.cAddr,
        paddr: lay.machAddr,
        filesz: o.isBss ? 0 : data.length,
        memsz: o.size,
        flags: pFlags,
        align: pageSize
      });
    }

    elfSections.push({
      name: sname,
      type: o.type,
      flags: o.flags,
      addr: lay.cAddr,
      fixedOffset: loadSecs.includes(sname) && !o.isBss ? secFileOff : undefined,
      align: o.align,
      entsize: o.entsize || (isExec ? 2 : 0),
      data,
      size: o.isBss ? o.size : data.length
    });
  }

  if (hasTls) {
    const tdataSec = elfSections.find(s => s.name === '.tdata');
    phdrs.push({
      type: ELF.PT_TLS,
      offset: tdataSec && tdataSec.fixedOffset !== undefined ? tdataSec.fixedOffset : 0,
      vaddr: tlsVaddr,
      paddr: tlsVaddr - bias,
      filesz: tlsTdataSize,
      memsz: tlsTotalSize,
      flags: ELF.PF_R,
      align: tlsAlign
    });
  }

  // Include non-ALLOC sections (e.g., .comment, .ident)
  for (const sname of nonAlloc) {
    const o = outSections.get(sname);
    if (!o || o.size === 0) continue;
    const data = ELF.trytesToSectionBytes(o.trytes, false);
    elfSections.push({
      name: sname,
      type: o.type,
      flags: o.flags,
      addr: 0,
      align: o.align,
      entsize: o.entsize,
      data,
      size: data.length
    });
  }

  // Output symbol table
  const elfSymbols = [];
  for (const sym of globalSyms.values()) {
    elfSymbols.push({
      name: sym.name,
      section: sym.section,
      value: sym.isTls ? sym.tlsOff : sym.cAddr,
      size: sym.size || 0,
      bind: sym.bind,
      type: sym.type,
      visibility: sym.visibility || 'DEFAULT'
    });
  }

  const elfBytes = ELF.writeELF32({
    type: ELF.ET_EXEC,
    entry: entry.cAddr,
    sections: elfSections,
    symbols: elfSymbols,
    phdrs,
    stripSymbols: !!options.strip
  });

  const symOut = {};
  for (const [k, v] of globalSyms.entries()) {
    symOut[k] = { machAddr: v.machAddr, cAddr: v.cAddr, section: v.section, bind: v.bind };
  }

  return {
    elf: elfBytes,
    pageSize,
    bias,
    entrySymbol,
    entryMach: entry.machAddr,
    entryC: entry.cAddr,
    sections: secLayout,
    symbols: symOut,
    phdrs,
    tls: hasTls ? { tcbSize: ELF.TLS_TCB_SIZE, filesz: tlsTdataSize, memsz: tlsTotalSize, align: tlsAlign, vaddr: tlsVaddr } : null,
    warnings
  };
}

/**
 * Convert an ELF32 ET_EXEC binary into a flat bootable Int16Array tryte image
 * (with 8-tryte boot trampoline at physical 0) for direct execution on triton5.html.
 */
function elfToFlatImage(elfInput, options = {}) {
  const elf = (elfInput instanceof Uint8Array || Buffer.isBuffer(elfInput))
    ? ELF.readELF32(elfInput) : elfInput;
  const bias = options.bias !== undefined ? options.bias : ISA.PAGE_BIAS;
  let maxMachEnd = 8;
  for (const p of elf.phdrs) {
    if (p.type !== ELF.PT_LOAD) continue;
    if (p.filesz > 0) {
      const machStart = p.vaddr - bias;
      const isExec = (p.flags & ELF.PF_X) !== 0;
      const tryteLen = isExec ? (p.filesz / 2) : p.filesz;
      maxMachEnd = Math.max(maxMachEnd, machStart + tryteLen);
    }
  }
  const image = new Int16Array(maxMachEnd);
  const entryMach = elf.entry - bias;
  const [e0, e1, e2] = ISA.numberToWord(entryMach);
  const boot = [
    ...ISA.encodeInstruction(1, 0, 0, e0),
    ...ISA.encodeInstruction(33, 0, 0, e1),
    ...ISA.encodeInstruction(34, 0, 0, e2),
    ...ISA.encodeInstruction(28, 0, 0, 0)
  ];
  for (let i = 0; i < boot.length; i++) image[i] = boot[i];

  for (const p of elf.phdrs) {
    if (p.type !== ELF.PT_LOAD || p.filesz === 0) continue;
    const machStart = p.vaddr - bias;
    const isExec = (p.flags & ELF.PF_X) !== 0;
    const slice = elf.raw.subarray(p.offset, p.offset + p.filesz);
    const trytes = ELF.sectionBytesToTrytes(slice, isExec);
    for (let i = 0; i < trytes.length; i++) {
      image[machStart + i] = trytes[i];
    }
  }
  return image;
}

// Backward-compatible wrapper used by stage-3 tests (now links via ELF32!)
function linkT5X(objects, options = {}) {
  const res = linkELF(objects, options);
  const image = elfToFlatImage(res.elf, options);
  return {
    magic: 'ELF32',
    version: 1,
    elf: res.elf,
    pageSize: res.pageSize,
    bias: res.bias,
    entrySymbol: res.entrySymbol,
    entryMach: res.entryMach,
    entryC: res.entryC,
    sections: res.sections,
    symbols: res.symbols,
    image
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { linkELF, linkT5X, elfToFlatImage, parseLinkerScript, alignUp };
}
