'use strict';

/**
 * Triton 5.0 Relocatable ELF32 Assembler (`tcc5/asm.js` — triton5--netbsd-as)
 * ConsciousNode SoftWorks — MIT License
 *
 * Produces ELF32 relocatable object files (`ET_REL`, `EM_TRITON5 = 0x5435`)
 * as well as structured objects for internal callers. Supports GNU directives
 * required by NetBSD (`cdefs_elf.h`, `SYS.h`, `libc`, `csu`): `.weak`, `.set`,
 * `alias = sym`, `.pushsection`/`.popsection`/`.previous`, `.ident`, `.comm`,
 * `.hidden`/`.protected`/`.internal`, `.type`, `.size`, `.p2align`, TLS
 * relocations (`LA_TLS`, `LTI`), and numeric local labels (`1:`, `1f`, `1b`).
 */

const ISA = (typeof require !== 'undefined') ? require('./isa') : globalThis.TCC5_ISA;
const ELF = (typeof require !== 'undefined') ? require('./elf') : globalThis.TCC5_ELF;

function stripBlockComments(src) {
  let out = '';
  let i = 0;
  let inS = false, inD = false;
  while (i < src.length) {
    const c = src[i];
    if ((inS || inD) && c === '\\' && i + 1 < src.length) {
      out += c + src[i + 1];
      i += 2;
      continue;
    }
    if (c === "'" && !inD) { inS = !inS; out += c; i++; continue; }
    if (c === '"' && !inS) { inD = !inD; out += c; i++; continue; }
    if (!inS && !inD && c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i++;
      }
      if (i < src.length) i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

function stripLineComment(line) {
  let inS = false, inD = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '\\' && (inS || inD)) { i++; continue; }
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS) inD = !inD;
    else if (!inS && !inD) {
      if (c === ';' || (c === '/' && line[i + 1] === '/')) {
        return line.slice(0, i);
      }
    }
  }
  return line;
}

function splitArgs(str) {
  const out = [];
  let cur = '', inS = false, inD = false;
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (c === '\\' && (inS || inD) && i + 1 < str.length) {
      cur += c + str[++i];
      continue;
    }
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS) inD = !inD;
    else if (c === ',' && !inS && !inD) {
      out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += c;
  }
  if (cur.trim().length > 0) out.push(cur.trim());
  return out;
}

function parseIntLit(s) {
  s = s.trim();
  if (s.startsWith('#')) s = s.slice(1).trim();
  if (/^[+-]?0x[0-9a-fA-F]+$/.test(s)) return parseInt(s, 16);
  if (/^[+-]?0b[01]+$/.test(s)) {
    const neg = s[0] === '-';
    const body = s.replace(/^[+-]?0b/, '');
    return (neg ? -1 : 1) * parseInt(body, 2);
  }
  if (/^[+-]?0[0-7]+$/.test(s)) {
    const neg = s[0] === '-';
    const body = s.replace(/^[+-]?/, '');
    return (neg ? -1 : 1) * parseInt(body, 8);
  }
  if (/^[+-]?\d+$/.test(s)) return parseInt(s, 10);
  if (s.length >= 3 && s[0] === "'" && s[s.length - 1] === "'") {
    const inner = s.slice(1, -1);
    if (inner === '\\n') return 10;
    if (inner === '\\r') return 13;
    if (inner === '\\t') return 9;
    if (inner === '\\0') return 0;
    if (inner === '\\\\') return 92;
    if (inner === "\\'") return 39;
    return inner.charCodeAt(0);
  }
  // Evaluate pure integer arithmetic expressions like (1)*4 - 1093
  if (/^[0-9a-fA-FxXbB+\-*/%()\s]+$/.test(s) && /[+\-*/%()]/.test(s)) {
    try {
      const val = Function('"use strict"; return (' + s + ');')();
      if (typeof val === 'number' && Number.isFinite(val)) return Math.trunc(val);
    } catch (_) {}
  }
  return null;
}

function parseSymExpr(expr, equs) {
  let s = expr.trim();
  if (s.startsWith('#')) s = s.slice(1).trim();
  const n = parseIntLit(s);
  if (n !== null) return { sym: null, addend: n };
  // Check sym + off or sym - off
  const m = /^([A-Za-z_.$][A-Za-z0-9_.$]*)\s*([+-])\s*(.+)$/.exec(s);
  if (m) {
    const symName = m[1];
    const sign = m[2] === '-' ? -1 : 1;
    const rhs = parseIntLit(m[3]);
    if (rhs !== null) {
      if (equs.has(symName)) return { sym: null, addend: equs.get(symName) + sign * rhs };
      return { sym: symName, addend: sign * rhs };
    }
  }
  if (equs.has(s)) return { sym: null, addend: equs.get(s) };
  if (/^[A-Za-z_.$][A-Za-z0-9_.$]*$/.test(s)) {
    return { sym: s, addend: 0 };
  }
  return null;
}

function parseStringLit(raw, lineNo) {
  const s = raw.trim();
  if (s.length < 2 || s[0] !== '"' || s[s.length - 1] !== '"') {
    throw new Error(`Line ${lineNo}: invalid string literal ${raw}`);
  }
  const bytes = [];
  for (let i = 1; i < s.length - 1; i++) {
    if (s[i] === '\\' && i + 1 < s.length - 1) {
      const n = s[++i];
      if (n === 'n') bytes.push(10);
      else if (n === 'r') bytes.push(13);
      else if (n === 't') bytes.push(9);
      else if (n === 'b') bytes.push(8);
      else if (n === 'f') bytes.push(12);
      else if (n === '\\') bytes.push(92);
      else if (n === '"') bytes.push(34);
      else if (n === 'x') {
        const hex = s.slice(i + 1, i + 3);
        bytes.push(parseInt(hex, 16) & 0xFF);
        i += 2;
      } else if (n >= '0' && n <= '7') {
        let oct = n;
        while (oct.length < 3 && i + 1 < s.length - 1 && s[i + 1] >= '0' && s[i + 1] <= '7') {
          oct += s[++i];
        }
        bytes.push(parseInt(oct, 8) & 0xFF);
      } else {
        bytes.push(n.charCodeAt(0) & 0xFF);
      }
    } else {
      bytes.push(s.charCodeAt(i) & 0xFF);
    }
  }
  return bytes;
}

function defaultSecProps(name) {
  if (name === '.text' || name.startsWith('.text.')) {
    return { type: ELF.SHT_PROGBITS, flags: ELF.SHF_ALLOC | ELF.SHF_EXECINSTR, align: 2, isBss: false };
  }
  if (name === '.rodata' || name.startsWith('.rodata.')) {
    return { type: ELF.SHT_PROGBITS, flags: ELF.SHF_ALLOC, align: 4, isBss: false };
  }
  if (name === '.data' || name.startsWith('.data.')) {
    return { type: ELF.SHT_PROGBITS, flags: ELF.SHF_ALLOC | ELF.SHF_WRITE, align: 4, isBss: false };
  }
  if (name === '.bss' || name.startsWith('.bss.')) {
    return { type: ELF.SHT_NOBITS, flags: ELF.SHF_ALLOC | ELF.SHF_WRITE, align: 4, isBss: true };
  }
  if (name === '.tdata' || name.startsWith('.tdata.')) {
    return { type: ELF.SHT_PROGBITS, flags: ELF.SHF_ALLOC | ELF.SHF_WRITE | ELF.SHF_TLS, align: 4, isBss: false };
  }
  if (name === '.tbss' || name.startsWith('.tbss.')) {
    return { type: ELF.SHT_NOBITS, flags: ELF.SHF_ALLOC | ELF.SHF_WRITE | ELF.SHF_TLS, align: 4, isBss: true };
  }
  if (name === '.init_array' || name.startsWith('.init_array.')) {
    return { type: ELF.SHT_INIT_ARRAY, flags: ELF.SHF_ALLOC | ELF.SHF_WRITE, align: 4, isBss: false };
  }
  if (name === '.fini_array' || name.startsWith('.fini_array.')) {
    return { type: ELF.SHT_FINI_ARRAY, flags: ELF.SHF_ALLOC | ELF.SHF_WRITE, align: 4, isBss: false };
  }
  if (name === '.comment' || name === '.ident' || name === '.copyright') {
    return { type: ELF.SHT_PROGBITS, flags: ELF.SHF_MERGE | ELF.SHF_STRINGS, align: 1, entsize: 1, isBss: false };
  }
  if (name.startsWith('.note')) {
    return { type: ELF.SHT_NOTE, flags: ELF.SHF_ALLOC, align: 4, isBss: false };
  }
  if (name.startsWith('.gnu.warning.')) {
    return { type: ELF.SHT_PROGBITS, flags: 0, align: 1, isBss: false };
  }
  if (name.startsWith('link_set_')) {
    return { type: ELF.SHT_PROGBITS, flags: ELF.SHF_ALLOC, align: 4, isBss: false };
  }
  return { type: ELF.SHT_PROGBITS, flags: ELF.SHF_ALLOC, align: 4, isBss: false };
}

function assembleT5O(source, filename = '<asm>') {
  const cleaned = stripBlockComments(source);
  const lines = cleaned.replace(/;;/g, '\n').split(/\r?\n/);

  const sections = {};
  function ensureSection(name, explicitFlags, explicitType, explicitEntsize) {
    if (!sections[name]) {
      const def = defaultSecProps(name);
      const isBss = explicitType === ELF.SHT_NOBITS || (explicitType === undefined && def.isBss);
      const flags = explicitFlags !== undefined ? explicitFlags : def.flags;
      const type = explicitType !== undefined ? explicitType : def.type;
      sections[name] = {
        trytes: isBss ? null : [],
        size: 0,
        align: def.align,
        flags,
        type,
        entsize: explicitEntsize !== undefined ? explicitEntsize : (def.entsize || ((flags & ELF.SHF_EXECINSTR) ? 2 : 0))
      };
    } else if (explicitFlags !== undefined) {
      sections[name].flags |= explicitFlags;
    }
    return sections[name];
  }

  ensureSection('.text');
  ensureSection('.rodata');
  ensureSection('.data');
  ensureSection('.bss');
  ensureSection('.init_array');

  let curSecName = '.text';
  let prevSecName = '.text';
  const secStack = [];

  const symMap = new Map(); // name -> { name, section, offset, bind, type, size, visibility, align }
  const aliases = [];       // { alias, target, lineNo }
  const equs = new Map();
  const relocs = [];
  // Numeric local labels: Map<digitStr, [{ symName, lineIdx }]>
  const numLabels = new Map();
  let numLabelSeq = 0;

  function curSec() { return sections[curSecName]; }
  function curOff() {
    const s = curSec();
    return s.trytes ? s.trytes.length : s.size;
  }

  function emitTryte(v) {
    const s = curSec();
    if (!s.trytes) throw new Error(`${filename}: Cannot emit initialized data in ${curSecName}`);
    s.trytes.push(ISA.balRem(v, ISA.TRYTE_MOD, ISA.TRYTE_HALF));
    s.size = s.trytes.length;
  }

  function emitInstr(op, rd, rs1, t1) {
    const [t0, t1e] = ISA.encodeInstruction(op, rd, rs1, t1);
    emitTryte(t0);
    emitTryte(t1e);
  }

  function getOrCreateSym(name) {
    let s = symMap.get(name);
    if (!s) {
      s = { name, section: null, offset: 0, bind: 'LOCAL', type: 'NOTYPE', size: 0, visibility: 'DEFAULT' };
      symMap.set(name, s);
    }
    return s;
  }

  function switchSection(name, flags, type, entsize) {
    prevSecName = curSecName;
    ensureSection(name, flags, type, entsize);
    curSecName = name;
  }

  function parseSectionArgs(rest) {
    const parts = splitArgs(rest);
    const secName = parts[0].replace(/^"|"$/g, '');
    let flags;
    let type;
    let entsize;
    if (parts.length >= 2) {
      const fstr = parts[1].replace(/^"|"$/g, '');
      flags = ELF.parseSecFlags(secName, fstr);
    }
    if (parts.length >= 3) {
      const tstr = parts[2].replace(/^[@%]/, '').toLowerCase();
      if (tstr === 'nobits') type = ELF.SHT_NOBITS;
      else if (tstr === 'progbits') type = ELF.SHT_PROGBITS;
      else if (tstr === 'note') type = ELF.SHT_NOTE;
      else if (tstr === 'init_array') type = ELF.SHT_INIT_ARRAY;
      else if (tstr === 'fini_array') type = ELF.SHT_FINI_ARRAY;
    }
    if (parts.length >= 4) {
      const es = parseIntLit(parts[3]);
      if (es !== null) entsize = es;
    }
    return { secName, flags, type, entsize };
  }

  // Track forward numeric label references to resolve after pass 1
  const pendingNumRefs = []; // { reloc, digit, dir: 'f'|'b', lineIdx }

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    let rawLine = lines[i].trim();
    // Ignore C preprocessor line markers (`# 1 "foo.S"`)
    if (rawLine.startsWith('#')) continue;
    let line = stripLineComment(rawLine).trim();
    if (!line) continue;

    // Handle one or more labels on the same line (including numeric labels `1:`)
    while (true) {
      const nm = /^(\d+):(.*)$/.exec(line);
      if (nm) {
        const digit = nm[1];
        const synthName = `.Lnum_${digit}_${numLabelSeq++}`;
        const sym = getOrCreateSym(synthName);
        sym.section = curSecName;
        sym.offset = curOff();
        if (!numLabels.has(digit)) numLabels.set(digit, []);
        numLabels.get(digit).push({ symName: synthName, lineIdx: i });
        line = nm[2].trim();
        continue;
      }
      const lm = /^([A-Za-z_.$][A-Za-z0-9_.$]*):(.*)$/.exec(line);
      if (!lm) break;
      const lbl = lm[1];
      const sym = getOrCreateSym(lbl);
      sym.section = curSecName;
      sym.offset = curOff();
      if ((curSec().flags & ELF.SHF_EXECINSTR) && sym.type === 'NOTYPE') sym.type = 'FUNC';
      if ((curSec().flags & ELF.SHF_TLS) && sym.type === 'NOTYPE') sym.type = 'TLS';
      line = lm[2].trim();
    }
    if (!line) continue;

    // Handle `alias = target` assignment (used by NetBSD __strong_alias / __weak_alias)
    const assignM = /^([A-Za-z_.$][A-Za-z0-9_.$]*)\s*=\s*(.+)$/.exec(line);
    if (assignM) {
      const lhs = assignM[1];
      const rhs = assignM[2].trim();
      const iv = parseIntLit(rhs);
      if (iv !== null) {
        equs.set(lhs, iv);
      } else {
        aliases.push({ alias: lhs, target: rhs, lineNo });
      }
      continue;
    }

    // Split mnemonic / directive and operands
    const sp = /^(\S+)(?:\s+(.*))?$/.exec(line);
    if (!sp) continue;
    const head = sp[1];
    const rest = (sp[2] || '').trim();

    if (head.startsWith('.')) {
      const dir = head.toLowerCase();
      if (dir === '.text') { switchSection('.text'); continue; }
      if (dir === '.rodata') { switchSection('.rodata'); continue; }
      if (dir === '.data') { switchSection('.data'); continue; }
      if (dir === '.bss') { switchSection('.bss'); continue; }
      if (dir === '.tdata') { switchSection('.tdata'); continue; }
      if (dir === '.tbss') { switchSection('.tbss'); continue; }
      if (dir === '.init_array') { switchSection('.init_array'); continue; }
      if (dir === '.fini_array') { switchSection('.fini_array'); continue; }
      if (dir === '.section') {
        const { secName, flags, type, entsize } = parseSectionArgs(rest);
        switchSection(secName, flags, type, entsize);
        continue;
      }
      if (dir === '.pushsection') {
        secStack.push({ cur: curSecName, prev: prevSecName });
        const { secName, flags, type, entsize } = parseSectionArgs(rest);
        switchSection(secName, flags, type, entsize);
        continue;
      }
      if (dir === '.popsection') {
        if (secStack.length > 0) {
          const top = secStack.pop();
          prevSecName = top.prev;
          curSecName = top.cur;
        }
        continue;
      }
      if (dir === '.previous') {
        const tmp = curSecName;
        curSecName = prevSecName;
        prevSecName = tmp;
        continue;
      }
      if (dir === '.globl' || dir === '.global') {
        for (const a of splitArgs(rest)) getOrCreateSym(a).bind = 'GLOBAL';
        continue;
      }
      if (dir === '.weak') {
        for (const a of splitArgs(rest)) getOrCreateSym(a).bind = 'WEAK';
        continue;
      }
      if (dir === '.local') {
        for (const a of splitArgs(rest)) getOrCreateSym(a).bind = 'LOCAL';
        continue;
      }
      if (dir === '.hidden') {
        for (const a of splitArgs(rest)) getOrCreateSym(a).visibility = 'HIDDEN';
        continue;
      }
      if (dir === '.protected') {
        for (const a of splitArgs(rest)) getOrCreateSym(a).visibility = 'PROTECTED';
        continue;
      }
      if (dir === '.internal') {
        for (const a of splitArgs(rest)) getOrCreateSym(a).visibility = 'INTERNAL';
        continue;
      }
      if (dir === '.equ' || dir === '.set' || dir === '.equiv') {
        const parts = splitArgs(rest);
        const val = parseIntLit(parts[1]);
        if (val !== null) {
          equs.set(parts[0], val);
        } else {
          aliases.push({ alias: parts[0], target: parts[1], lineNo });
        }
        continue;
      }
      if (dir === '.comm' || dir === '.lcomm') {
        const parts = splitArgs(rest);
        const name = parts[0];
        const sz = parseIntLit(parts[1]);
        const al = parts.length >= 3 ? parseIntLit(parts[2]) : 4;
        if (sz === null || sz < 0) throw new Error(`${filename}:${lineNo}: invalid ${dir} size '${parts[1]}'`);
        const sym = getOrCreateSym(name);
        if (dir === '.lcomm') {
          const bss = ensureSection('.bss');
          const aligned = ELF.alignUp(bss.size, Math.max(1, al || 4));
          sym.section = '.bss';
          sym.offset = aligned;
          sym.size = sz;
          sym.type = 'OBJECT';
          sym.bind = 'LOCAL';
          bss.size = aligned + sz;
        } else {
          sym.section = '*COM*';
          sym.offset = Math.max(1, al || 4); // ELF32: st_value of SHN_COMMON holds alignment
          sym.size = sz;
          sym.type = 'OBJECT';
          if (sym.bind === 'LOCAL') sym.bind = 'GLOBAL';
        }
        continue;
      }
      if (dir === '.ident') {
        const savedCur = curSecName, savedPrev = prevSecName;
        ensureSection('.comment');
        curSecName = '.comment';
        const bytes = parseStringLit(rest, lineNo);
        for (const b of bytes) emitTryte(b);
        emitTryte(0);
        curSecName = savedCur;
        prevSecName = savedPrev;
        continue;
      }
      if (dir === '.align' || dir === '.balign' || dir === '.p2align') {
        const parts = splitArgs(rest);
        let n = parseIntLit(parts[0]);
        if (n === null || n < 0) throw new Error(`${filename}:${lineNo}: invalid ${dir} '${rest}'`);
        if (dir === '.p2align') n = 1 << n;
        if (n < 1) n = 1;
        const s = curSec();
        if (n > s.align) s.align = n;
        const off = curOff();
        const rem = off % n;
        if (rem !== 0) {
          const pad = n - rem;
          if (s.trytes) {
            for (let p = 0; p < pad; p++) emitTryte(0);
          } else {
            s.size += pad;
          }
        }
        continue;
      }
      if (dir === '.zero' || dir === '.space' || dir === '.skip') {
        const parts = splitArgs(rest);
        const n = parseIntLit(parts[0]);
        const fill = parts.length >= 2 ? (parseIntLit(parts[1]) || 0) : 0;
        if (n === null || n < 0) throw new Error(`${filename}:${lineNo}: invalid ${dir} '${rest}'`);
        const s = curSec();
        if (s.trytes) {
          for (let k = 0; k < n; k++) emitTryte(fill & 0xFF);
        } else {
          s.size += n;
        }
        continue;
      }
      if (dir === '.byte' || dir === '.tryte') {
        for (const a of splitArgs(rest)) {
          const v = parseIntLit(a);
          if (v === null) throw new Error(`${filename}:${lineNo}: invalid ${dir} '${a}'`);
          emitTryte(dir === '.byte' ? (v & 0xFF) : v);
        }
        continue;
      }
      if (dir === '.short' || dir === '.half' || dir === '.hword' || dir === '.2byte') {
        for (const a of splitArgs(rest)) {
          const v = parseIntLit(a);
          if (v === null) throw new Error(`${filename}:${lineNo}: invalid ${dir} '${a}'`);
          emitTryte(v & 0xFF);
          emitTryte((v >>> 8) & 0xFF);
        }
        continue;
      }
      if (dir === '.long' || dir === '.word' || dir === '.4byte' || dir === '.caddr32' || dir === '.abs32' || dir === '.tls_le32') {
        const relocKind = dir === '.abs32' ? 'R_TRITON5_ABS32'
          : (dir === '.tls_le32' ? 'R_TRITON5_TLS_LE32' : 'R_TRITON5_CADDR32');
        for (const a of splitArgs(rest)) {
          const expr = parseSymExpr(a, equs);
          if (!expr) throw new Error(`${filename}:${lineNo}: invalid ${dir} '${a}'`);
          if (expr.sym) {
            relocs.push({
              section: curSecName,
              offset: curOff(),
              type: relocKind,
              symbol: expr.sym,
              addend: expr.addend
            });
            emitTryte(0); emitTryte(0); emitTryte(0); emitTryte(0);
          } else {
            const u = expr.addend >>> 0;
            emitTryte(u & 0xFF);
            emitTryte((u >>> 8) & 0xFF);
            emitTryte((u >>> 16) & 0xFF);
            emitTryte((u >>> 24) & 0xFF);
          }
        }
        continue;
      }
      if (dir === '.quad' || dir === '.8byte') {
        for (const a of splitArgs(rest)) {
          let v;
          const clean = a.trim().replace(/^#/, '');
          try { v = BigInt(clean); } catch (_) { throw new Error(`${filename}:${lineNo}: invalid ${dir} '${a}'`); }
          const u = BigInt.asUintN(64, v);
          for (let k = 0; k < 8; k++) emitTryte(Number((u >> BigInt(k * 8)) & 0xFFn));
        }
        continue;
      }
      if (dir === '.tword') {
        for (const a of splitArgs(rest)) {
          const v = parseIntLit(a);
          if (v === null) throw new Error(`${filename}:${lineNo}: invalid .tword '${a}'`);
          const [w0, w1, w2] = ISA.numberToWord(v);
          emitTryte(w0); emitTryte(w1); emitTryte(w2);
        }
        continue;
      }
      if (dir === '.ascii' || dir === '.asciz' || dir === '.string') {
        const bytes = parseStringLit(rest, lineNo);
        for (const b of bytes) emitTryte(b);
        if (dir !== '.ascii') emitTryte(0);
        continue;
      }
      if (dir === '.type') {
        const parts = splitArgs(rest);
        if (parts.length >= 2) {
          const sym = getOrCreateSym(parts[0]);
          const t = parts[1].replace(/^[@%]/, '').toLowerCase();
          if (t === 'function') sym.type = 'FUNC';
          else if (t === 'object') sym.type = 'OBJECT';
          else if (t === 'tls_object') sym.type = 'TLS';
          else if (t === 'notype') sym.type = 'NOTYPE';
        }
        continue;
      }
      if (dir === '.size') {
        const parts = splitArgs(rest);
        if (parts.length >= 2) {
          const sym = getOrCreateSym(parts[0]);
          const expr = parts[1].trim();
          const iv = parseIntLit(expr);
          if (iv !== null) {
            sym.size = iv;
          } else if (expr === `.-${parts[0]}` || expr === `. - ${parts[0]}`) {
            if (sym.section === curSecName) sym.size = Math.max(0, curOff() - sym.offset);
          }
        }
        continue;
      }
      if (dir === '.file' || dir === '.loc' || dir === '.option' || dir.startsWith('.cfi_')) {
        continue;
      }
      throw new Error(`${filename}:${lineNo}: unknown directive '${head}'`);
    }

    // Pseudo-instructions and real instructions
    const mnem = head.toUpperCase();
    const args = rest ? splitArgs(rest) : [];

    // Pseudo: LC rd, imm27
    if (mnem === 'LC') {
      const rd = ISA.parseReg(args[0], lineNo);
      const val = parseIntLit(args[1]);
      if (val === null) throw new Error(`${filename}:${lineNo}: LC expects integer literal, got '${args[1]}'`);
      const [w0, w1, w2] = ISA.numberToWord(val);
      emitInstr(1, rd, 0, w0);
      if (w1 !== 0) emitInstr(33, rd, 0, w1);
      if (w2 !== 0) emitInstr(34, rd, 0, w2);
      continue;
    }

    // Pseudo: LA / LMA / LA_TLS / LTI rd, sym[+off]
    if (mnem === 'LA' || mnem === 'LMA' || mnem === 'LA_TLS' || mnem === 'LTI') {
      const rd = ISA.parseReg(args[0], lineNo);
      const expr = parseSymExpr(args[1], equs);
      if (!expr) throw new Error(`${filename}:${lineNo}: ${mnem} invalid expr '${args[1]}'`);
      if (!expr.sym) {
        const [w0, w1, w2] = ISA.numberToWord(expr.addend);
        emitInstr(1, rd, 0, w0);
        if (w1 !== 0) emitInstr(33, rd, 0, w1);
        if (w2 !== 0) emitInstr(34, rd, 0, w2);
      } else {
        const pfx = mnem === 'LA' ? 'R_TRITON5_CADDR27'
          : (mnem === 'LMA' ? 'R_TRITON5_ABS27'
          : (mnem === 'LA_TLS' ? 'R_TRITON5_TLS_LE' : 'R_TRITON5_TLS_IE'));
        relocs.push({ section: curSecName, offset: curOff(), type: `${pfx}_LO`, symbol: expr.sym, addend: expr.addend });
        emitInstr(1, rd, 0, 0); // LI
        relocs.push({ section: curSecName, offset: curOff(), type: `${pfx}_MID`, symbol: expr.sym, addend: expr.addend });
        emitInstr(33, rd, 0, 0); // LMI
        relocs.push({ section: curSecName, offset: curOff(), type: `${pfx}_HI`, symbol: expr.sym, addend: expr.addend });
        emitInstr(34, rd, 0, 0); // LHI
      }
      continue;
    }

    // Pseudo: CALL_SYM sym
    if (mnem === 'CALL_SYM') {
      const expr = parseSymExpr(args[0], equs);
      if (!expr || !expr.sym) throw new Error(`${filename}:${lineNo}: CALL_SYM expects symbol`);
      relocs.push({ section: curSecName, offset: curOff(), type: 'R_TRITON5_ABS27_LO', symbol: expr.sym, addend: expr.addend });
      emitInstr(1, 3, 0, 0);
      relocs.push({ section: curSecName, offset: curOff(), type: 'R_TRITON5_ABS27_MID', symbol: expr.sym, addend: expr.addend });
      emitInstr(33, 3, 0, 0);
      relocs.push({ section: curSecName, offset: curOff(), type: 'R_TRITON5_ABS27_HI', symbol: expr.sym, addend: expr.addend });
      emitInstr(34, 3, 0, 0);
      emitInstr(48, 0, 0, 2); // CALLX +2
      emitInstr(41, 0, 0, 2); // JMPX +2
      emitInstr(28, 0, 3, 0); // JR R3
      continue;
    }

    // Pseudo: JMP_SYM sym
    if (mnem === 'JMP_SYM') {
      const expr = parseSymExpr(args[0], equs);
      if (!expr || !expr.sym) throw new Error(`${filename}:${lineNo}: JMP_SYM expects symbol`);
      relocs.push({ section: curSecName, offset: curOff(), type: 'R_TRITON5_ABS27_LO', symbol: expr.sym, addend: expr.addend });
      emitInstr(1, 3, 0, 0);
      relocs.push({ section: curSecName, offset: curOff(), type: 'R_TRITON5_ABS27_MID', symbol: expr.sym, addend: expr.addend });
      emitInstr(33, 3, 0, 0);
      relocs.push({ section: curSecName, offset: curOff(), type: 'R_TRITON5_ABS27_HI', symbol: expr.sym, addend: expr.addend });
      emitInstr(34, 3, 0, 0);
      emitInstr(28, 0, 3, 0); // JR R3
      continue;
    }

    // Standard Triton 5 instruction
    const spec = ISA.OPCODES[mnem];
    if (!spec) throw new Error(`${filename}:${lineNo}: unknown instruction '${head}'`);

    const op = spec.op;
    switch (spec.fmt) {
      case 'NONE':
        emitInstr(op, 0, 0, 0);
        break;
      case 'RD':
        emitInstr(op, ISA.parseReg(args[0], lineNo), 0, 0);
        break;
      case 'RS1':
        emitInstr(op, 0, ISA.parseReg(args[0], lineNo), 0);
        break;
      case 'RD_RS1':
        emitInstr(op, ISA.parseReg(args[0], lineNo), ISA.parseReg(args[1], lineNo), 0);
        break;
      case 'RS1_RS2':
        emitInstr(op, 0, ISA.parseReg(args[0], lineNo), ISA.balRem(ISA.parseReg(args[1], lineNo), 9, 4));
        break;
      case 'RRR':
        emitInstr(
          op,
          ISA.parseReg(args[0], lineNo),
          ISA.parseReg(args[1], lineNo),
          ISA.balRem(ISA.parseReg(args[2], lineNo), 9, 4)
        );
        break;
      case 'RD_IMM': {
        const rd = ISA.parseReg(args[0], lineNo);
        const expr = parseSymExpr(args[1], equs);
        if (!expr) throw new Error(`${filename}:${lineNo}: bad imm '${args[1]}'`);
        if (expr.sym) {
          relocs.push({ section: curSecName, offset: curOff(), type: 'R_TRITON5_ABS27_LO', symbol: expr.sym, addend: expr.addend });
          emitInstr(op, rd, 0, 0);
        } else {
          emitInstr(op, rd, 0, expr.addend);
        }
        break;
      }
      case 'RS1_IMM': {
        const rs1 = ISA.parseReg(args[0], lineNo);
        const expr = parseSymExpr(args[1], equs);
        if (!expr || expr.sym) throw new Error(`${filename}:${lineNo}: bad imm '${args[1]}'`);
        emitInstr(op, 0, rs1, expr.addend);
        break;
      }
      case 'RRI': {
        const rd = ISA.parseReg(args[0], lineNo);
        const rs1 = ISA.parseReg(args[1], lineNo);
        const expr = parseSymExpr(args[2], equs);
        if (!expr || expr.sym) throw new Error(`${filename}:${lineNo}: bad imm '${args[2]}'`);
        if (expr.addend < -ISA.TRYTE_HALF || expr.addend > ISA.TRYTE_HALF) {
          throw new Error(`${filename}:${lineNo}: imm9 out of range (${expr.addend})`);
        }
        emitInstr(op, rd, rs1, expr.addend);
        break;
      }
      case 'IMM': {
        const expr = parseSymExpr(args[0], equs);
        if (!expr) throw new Error(`${filename}:${lineNo}: bad imm '${args[0]}'`);
        if (expr.sym) {
          relocs.push({ section: curSecName, offset: curOff(), type: 'R_TRITON5_ABS27_LO', symbol: expr.sym, addend: expr.addend });
          emitInstr(op, 0, 0, 0);
        } else {
          emitInstr(op, 0, 0, expr.addend);
        }
        break;
      }
      case 'REL': {
        const numRefM = /^(\d+)([fb])$/.exec(args[0].trim());
        if (numRefM) {
          const r = { section: curSecName, offset: curOff(), type: 'R_TRITON5_REL9', symbol: '', addend: 0 };
          relocs.push(r);
          pendingNumRefs.push({ reloc: r, digit: numRefM[1], dir: numRefM[2], lineIdx: i, lineNo });
          emitInstr(op, 0, 0, 0);
          break;
        }
        const expr = parseSymExpr(args[0], equs);
        if (!expr) throw new Error(`${filename}:${lineNo}: bad branch target '${args[0]}'`);
        if (expr.sym) {
          relocs.push({ section: curSecName, offset: curOff(), type: 'R_TRITON5_REL9', symbol: expr.sym, addend: expr.addend });
          emitInstr(op, 0, 0, 0);
        } else {
          emitInstr(op, 0, 0, expr.addend);
        }
        break;
      }
      default:
        throw new Error(`${filename}:${lineNo}: unhandled fmt ${spec.fmt}`);
    }
  }

  // Resolve numeric local label references (1f / 1b)
  for (const pref of pendingNumRefs) {
    const list = numLabels.get(pref.digit) || [];
    let match = null;
    if (pref.dir === 'b') {
      for (const item of list) {
        if (item.lineIdx <= pref.lineIdx) match = item;
      }
    } else {
      for (const item of list) {
        if (item.lineIdx > pref.lineIdx) { match = item; break; }
      }
    }
    if (!match) {
      throw new Error(`${filename}:${pref.lineNo}: unresolved numeric label '${pref.digit}${pref.dir}'`);
    }
    pref.reloc.symbol = match.symName;
  }

  // Resolve symbol aliases (`.set a, b` and `a = b`), supporting chained aliases
  for (let pass = 0; pass < 4; pass++) {
    for (const al of aliases) {
      const expr = parseSymExpr(al.target, equs);
      if (!expr) continue;
      if (!expr.sym) {
        const s = getOrCreateSym(al.alias);
        s.section = '*ABS*';
        s.offset = expr.addend;
      } else {
        const tgt = symMap.get(expr.sym);
        if (tgt && tgt.section) {
          const s = getOrCreateSym(al.alias);
          s.section = tgt.section;
          s.offset = tgt.offset + expr.addend;
          if (s.type === 'NOTYPE') s.type = tgt.type;
          if (s.size === 0) s.size = tgt.size;
        }
      }
    }
  }

  // Resolve intra-section REL9 relocations immediately when target is local and in same section
  const keptRelocs = [];
  for (const r of relocs) {
    const sym = symMap.get(r.symbol);
    if (r.type === 'R_TRITON5_REL9' && sym && sym.section === r.section && sym.bind === 'LOCAL') {
      const rel = (sym.offset + r.addend) - (r.offset + 2);
      if (rel < -ISA.TRYTE_HALF || rel > ISA.TRYTE_HALF) {
        throw new Error(`${filename}: local branch to '${r.symbol}' out of rel9 range (${rel})`);
      }
      sections[r.section].trytes[r.offset + 1] = ISA.balRem(rel, ISA.TRYTE_MOD, ISA.TRYTE_HALF);
    } else {
      keptRelocs.push(r);
    }
  }

  return {
    magic: 'T5O1',
    version: 1,
    filename,
    pageSize: ISA.PAGE_SIZE,
    bias: ISA.PAGE_BIAS,
    sections,
    symbols: Array.from(symMap.values()),
    relocs: keptRelocs
  };
}

function assembleELF(source, filename = '<asm>') {
  const obj = assembleT5O(source, filename);
  const elfSections = [];
  for (const [name, sec] of Object.entries(obj.sections)) {
    const sz = sec.trytes ? sec.trytes.length : sec.size;
    // Keep canonical sections if non-empty or referenced by a symbol/reloc
    const referenced = obj.symbols.some(s => s.section === name) || obj.relocs.some(r => r.section === name);
    if (sz === 0 && !referenced) continue;
    const isExec = (sec.flags & ELF.SHF_EXECINSTR) !== 0;
    const data = sec.type === ELF.SHT_NOBITS ? new Uint8Array(0) : ELF.trytesToSectionBytes(sec.trytes, isExec);
    elfSections.push({
      name,
      type: sec.type,
      flags: sec.flags,
      addr: 0,
      align: sec.align,
      entsize: sec.entsize || (isExec ? 2 : 0),
      data,
      size: sec.type === ELF.SHT_NOBITS ? sec.size : data.length
    });
  }
  const elfSymbols = obj.symbols.map(s => ({
    name: s.name,
    section: s.section,
    value: s.offset,
    size: s.size || 0,
    bind: s.bind,
    type: s.type,
    visibility: s.visibility || 'DEFAULT'
  }));
  return ELF.writeELF32({
    type: ELF.ET_REL,
    entry: 0,
    sections: elfSections,
    symbols: elfSymbols,
    relocs: obj.relocs
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { assembleT5O, assembleELF };
}
