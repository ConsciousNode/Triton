'use strict';

/**
 * Triton 5.0 ELF32 & AR Archive Codec (`tcc5/elf.js`)
 * ConsciousNode SoftWorks — MIT License
 *
 * Implements ELF32 (little-endian, EM_TRITON5 = 0x5435) object/executable
 * serialization and deserialization, plus BSD/GNU `ar` archive (`!<arch>\n`)
 * with `/` symbol index.
 */

const ISA = (typeof require !== 'undefined') ? require('./isa') : globalThis.TCC5_ISA;

// ELF Identification
const EI_MAG0 = 0, EI_MAG1 = 1, EI_MAG2 = 2, EI_MAG3 = 3;
const EI_CLASS = 4, EI_DATA = 5, EI_VERSION = 6, EI_OSABI = 7, EI_ABIVERSION = 8;
const ELFCLASS32 = 1;
const ELFDATA2LSB = 1;
const EV_CURRENT = 1;
const ELFOSABI_NONE = 0;

// Object file types (e_type)
const ET_NONE = 0;
const ET_REL  = 1;
const ET_EXEC = 2;
const ET_DYN  = 3;

// Architecture (e_machine) — unregistered value for Triton 5 (see ABI-5.md & elf_machdep.h)
const EM_TRITON5 = 0x5435; // 21557 ('T5')

// Section header types (sh_type)
const SHT_NULL     = 0;
const SHT_PROGBITS = 1;
const SHT_SYMTAB   = 2;
const SHT_STRTAB   = 3;
const SHT_RELA     = 4;
const SHT_NOTE     = 7;
const SHT_NOBITS   = 8;
const SHT_INIT_ARRAY = 14;
const SHT_FINI_ARRAY = 15;

// Section header flags (sh_flags)
const SHF_WRITE     = 0x1;
const SHF_ALLOC     = 0x2;
const SHF_EXECINSTR = 0x4;
const SHF_MERGE     = 0x10;
const SHF_STRINGS   = 0x20;
const SHF_INFO_LINK = 0x40;
const SHF_TLS       = 0x400;

// Special section indices
const SHN_UNDEF  = 0;
const SHN_ABS    = 0xFFF1;
const SHN_COMMON = 0xFFF2;

// Symbol binding (ELF32_ST_BIND)
const STB_LOCAL  = 0;
const STB_GLOBAL = 1;
const STB_WEAK   = 2;

// Symbol type (ELF32_ST_TYPE)
const STT_NOTYPE  = 0;
const STT_OBJECT  = 1;
const STT_FUNC    = 2;
const STT_SECTION = 3;
const STT_FILE    = 4;
const STT_COMMON  = 5;
const STT_TLS     = 6;

// Symbol visibility (ELF32_ST_VISIBILITY)
const STV_DEFAULT   = 0;
const STV_INTERNAL  = 1;
const STV_HIDDEN    = 2;
const STV_PROTECTED = 3;

// Program header types (p_type)
const PT_NULL = 0;
const PT_LOAD = 1;
const PT_NOTE = 4;
const PT_PHDR = 6;
const PT_TLS  = 7;

// Program header flags (p_flags)
const PF_X = 0x1;
const PF_W = 0x2;
const PF_R = 0x4;

// Triton 5 Relocation types (RELA)
const R_TRITON5_NONE        = 0;
const R_TRITON5_REL9        = 1;
const R_TRITON5_ABS27_LO    = 2;
const R_TRITON5_ABS27_MID   = 3;
const R_TRITON5_ABS27_HI    = 4;
const R_TRITON5_CADDR27_LO  = 5;
const R_TRITON5_CADDR27_MID = 6;
const R_TRITON5_CADDR27_HI  = 7;
const R_TRITON5_CADDR32     = 8;
const R_TRITON5_ABS32       = 9;
const R_TRITON5_TLS_LE_LO   = 10;
const R_TRITON5_TLS_LE_MID  = 11;
const R_TRITON5_TLS_LE_HI   = 12;
const R_TRITON5_TLS_LE32    = 13;
const R_TRITON5_TLS_IE_LO   = 14;
const R_TRITON5_TLS_IE_MID  = 15;
const R_TRITON5_TLS_IE_HI   = 16;

const RELOC_NAME_TO_ID = {
  R_TRITON5_NONE,
  R_TRITON5_REL9,        R_T5_REL9: R_TRITON5_REL9,
  R_TRITON5_ABS27_LO,    R_T5_ABS27_LO: R_TRITON5_ABS27_LO,
  R_TRITON5_ABS27_MID,   R_T5_ABS27_MID: R_TRITON5_ABS27_MID,
  R_TRITON5_ABS27_HI,    R_T5_ABS27_HI: R_TRITON5_ABS27_HI,
  R_TRITON5_CADDR27_LO,  R_T5_CADDR27_LO: R_TRITON5_CADDR27_LO,
  R_TRITON5_CADDR27_MID, R_T5_CADDR27_MID: R_TRITON5_CADDR27_MID,
  R_TRITON5_CADDR27_HI,  R_T5_CADDR27_HI: R_TRITON5_CADDR27_HI,
  R_TRITON5_CADDR32,     R_T5_CADDR32: R_TRITON5_CADDR32,
  R_TRITON5_ABS32,
  R_TRITON5_TLS_LE_LO,
  R_TRITON5_TLS_LE_MID,
  R_TRITON5_TLS_LE_HI,
  R_TRITON5_TLS_LE32,
  R_TRITON5_TLS_IE_LO,
  R_TRITON5_TLS_IE_MID,
  R_TRITON5_TLS_IE_HI
};

const RELOC_ID_TO_NAME = [
  'R_TRITON5_NONE',
  'R_TRITON5_REL9',
  'R_TRITON5_ABS27_LO',
  'R_TRITON5_ABS27_MID',
  'R_TRITON5_ABS27_HI',
  'R_TRITON5_CADDR27_LO',
  'R_TRITON5_CADDR27_MID',
  'R_TRITON5_CADDR27_HI',
  'R_TRITON5_CADDR32',
  'R_TRITON5_ABS32',
  'R_TRITON5_TLS_LE_LO',
  'R_TRITON5_TLS_LE_MID',
  'R_TRITON5_TLS_LE_HI',
  'R_TRITON5_TLS_LE32',
  'R_TRITON5_TLS_IE_LO',
  'R_TRITON5_TLS_IE_MID',
  'R_TRITON5_TLS_IE_HI'
];

// TLS Variant I TCB size in trytes (struct tls_tcb: 2 pointers = 8 trytes)
const TLS_TCB_SIZE = 8;

function alignUp(val, align) {
  if (!align || align <= 1) return val;
  const r = val % align;
  return r === 0 ? val : val + (align - r);
}

// Encode trytes to ELF section bytes:
// - Executable sections (SHF_EXECINSTR): 2 bytes per tryte (signed int16 LE)
// - Data sections: 1 byte per tryte (unsigned uint8)
function trytesToSectionBytes(trytes, isExec) {
  if (!trytes) return new Uint8Array(0);
  if (isExec) {
    const out = new Uint8Array(trytes.length * 2);
    for (let i = 0; i < trytes.length; i++) {
      const v = trytes[i] & 0xFFFF;
      out[i * 2] = v & 0xFF;
      out[i * 2 + 1] = (v >>> 8) & 0xFF;
    }
    return out;
  }
  const out = new Uint8Array(trytes.length);
  for (let i = 0; i < trytes.length; i++) {
    out[i] = trytes[i] & 0xFF;
  }
  return out;
}

function sectionBytesToTrytes(bytes, isExec) {
  if (isExec) {
    if (bytes.length % 2 !== 0) {
      throw new Error(`ELF: executable section byte length ${bytes.length} is not even`);
    }
    const n = bytes.length / 2;
    const out = new Int16Array(n);
    for (let i = 0; i < n; i++) {
      let v = bytes[i * 2] | (bytes[i * 2 + 1] << 8);
      if (v >= 0x8000) v -= 0x10000;
      out[i] = v;
    }
    return out;
  }
  const out = new Int16Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    out[i] = bytes[i];
  }
  return out;
}

class StringTable {
  constructor() {
    this.buf = [0]; // index 0 is ""
    this.map = new Map([['', 0]]);
  }
  add(str) {
    if (!str) return 0;
    const existing = this.map.get(str);
    if (existing !== undefined) return existing;
    const off = this.buf.length;
    for (let i = 0; i < str.length; i++) {
      this.buf.push(str.charCodeAt(i) & 0xFF);
    }
    this.buf.push(0);
    this.map.set(str, off);
    return off;
  }
  toBytes() {
    return new Uint8Array(this.buf);
  }
}

function writeU16LE(buf, off, val) {
  buf[off] = val & 0xFF;
  buf[off + 1] = (val >>> 8) & 0xFF;
}
function writeU32LE(buf, off, val) {
  buf[off] = val & 0xFF;
  buf[off + 1] = (val >>> 8) & 0xFF;
  buf[off + 2] = (val >>> 16) & 0xFF;
  buf[off + 3] = (val >>> 24) & 0xFF;
}
function writeI32LE(buf, off, val) {
  writeU32LE(buf, off, val | 0);
}
function readU16LE(buf, off) {
  return buf[off] | (buf[off + 1] << 8);
}
function readU32LE(buf, off) {
  return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;
}
function readI32LE(buf, off) {
  return buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24);
}
function readCString(buf, off) {
  let s = '';
  for (let i = off; i < buf.length && buf[i] !== 0; i++) {
    s += String.fromCharCode(buf[i]);
  }
  return s;
}

function bindStrToId(bind) {
  if (bind === 'GLOBAL') return STB_GLOBAL;
  if (bind === 'WEAK') return STB_WEAK;
  return STB_LOCAL;
}
function bindIdToStr(id) {
  if (id === STB_GLOBAL) return 'GLOBAL';
  if (id === STB_WEAK) return 'WEAK';
  return 'LOCAL';
}
function typeStrToId(type) {
  switch (type) {
    case 'OBJECT': return STT_OBJECT;
    case 'FUNC': return STT_FUNC;
    case 'SECTION': return STT_SECTION;
    case 'FILE': return STT_FILE;
    case 'COMMON': return STT_COMMON;
    case 'TLS': return STT_TLS;
    default: return STT_NOTYPE;
  }
}
function typeIdToStr(id) {
  switch (id) {
    case STT_OBJECT: return 'OBJECT';
    case STT_FUNC: return 'FUNC';
    case STT_SECTION: return 'SECTION';
    case STT_FILE: return 'FILE';
    case STT_COMMON: return 'COMMON';
    case STT_TLS: return 'TLS';
    default: return 'NOTYPE';
  }
}
function visStrToId(vis) {
  switch (vis) {
    case 'INTERNAL': return STV_INTERNAL;
    case 'HIDDEN': return STV_HIDDEN;
    case 'PROTECTED': return STV_PROTECTED;
    default: return STV_DEFAULT;
  }
}
function visIdToStr(id) {
  switch (id & 3) {
    case STV_INTERNAL: return 'INTERNAL';
    case STV_HIDDEN: return 'HIDDEN';
    case STV_PROTECTED: return 'PROTECTED';
    default: return 'DEFAULT';
  }
}

function parseSecFlags(secName, flagsStr) {
  if (typeof flagsStr === 'number') return flagsStr;
  let f = 0;
  const s = flagsStr || '';
  if (s.includes('A') || s.includes('a')) f |= SHF_ALLOC;
  if (s.includes('W') || s.includes('w')) f |= SHF_WRITE;
  if (s.includes('X') || s.includes('x')) f |= SHF_EXECINSTR;
  if (s.includes('T') || s.includes('t')) f |= SHF_TLS;
  if (s.includes('M') || s.includes('m')) f |= SHF_MERGE;
  if (s.includes('S') || s.includes('s')) f |= SHF_STRINGS;
  if (secName === '.tdata' || secName === '.tbss' || secName.startsWith('.tdata.') || secName.startsWith('.tbss.')) {
    f |= SHF_ALLOC | SHF_WRITE | SHF_TLS;
  }
  return f;
}

/**
 * Serialize a relocatable object (`ET_REL`) or executable (`ET_EXEC`) to ELF32 bytes.
 *
 * spec = {
 *   type: ET_REL | ET_EXEC,
 *   entry: 0, // C-space entry address for ET_EXEC
 *   sections: [ { name, type, flags, addr, align, entsize, link, info, data (Uint8Array) | size (for NOBITS) } ],
 *   symbols:  [ { name, section, value, size, bind, type, visibility, shndx } ],
 *   relocs:   [ { section, offset, type, symbol, addend } ], // for ET_REL
 *   phdrs:    [ { type, offset, vaddr, paddr, filesz, memsz, flags, align } ] // for ET_EXEC
 * }
 */
function writeELF32(spec) {
  const eType = spec.type || ET_REL;
  const shstrtab = new StringTable();
  const strtab = new StringTable();

  // Build section list starting with SHT_NULL
  const secList = [{
    name: '', nameOff: 0, type: SHT_NULL, flags: 0, addr: 0,
    offset: 0, size: 0, link: 0, info: 0, align: 0, entsize: 0, data: new Uint8Array(0)
  }];
  const secIndexByName = new Map();

  for (const s of (spec.sections || [])) {
    const idx = secList.length;
    secIndexByName.set(s.name, idx);
    const data = s.type === SHT_NOBITS ? new Uint8Array(0) : (s.data || new Uint8Array(0));
    secList.push({
      name: s.name,
      nameOff: shstrtab.add(s.name),
      type: s.type !== undefined ? s.type : SHT_PROGBITS,
      flags: s.flags || 0,
      addr: s.addr || 0,
      offset: s.fixedOffset !== undefined ? s.fixedOffset : -1,
      size: s.type === SHT_NOBITS ? (s.size || 0) : data.length,
      link: s.link || 0,
      info: s.info || 0,
      align: s.align || 1,
      entsize: s.entsize || ((s.flags & SHF_EXECINSTR) ? 2 : 0),
      data
    });
  }

  // Build symbol table (locals first, then globals/weaks, per ELF32 spec!)
  const inputSyms = spec.symbols || [];
  const localSyms = [];
  const globalSyms = [];
  for (const sym of inputSyms) {
    const b = typeof sym.bind === 'number' ? sym.bind : bindStrToId(sym.bind);
    if (b === STB_LOCAL) localSyms.push(sym);
    else globalSyms.push(sym);
  }
  // Ensure every symbol referenced by relocs exists in symtab
  const knownSymNames = new Set(inputSyms.map(s => s.name));
  for (const r of (spec.relocs || [])) {
    if (r.symbol && !knownSymNames.has(r.symbol)) {
      knownSymNames.add(r.symbol);
      globalSyms.push({
        name: r.symbol, section: null, value: 0, size: 0,
        bind: 'GLOBAL', type: 'NOTYPE', visibility: 'DEFAULT'
      });
    }
  }

  // Symtab entry 0 is STN_UNDEF
  const symEntries = [{
    nameOff: 0, value: 0, size: 0, info: 0, other: 0, shndx: SHN_UNDEF, _name: ''
  }];
  const symNameToIdx = new Map();

  function pushSym(sym) {
    const idx = symEntries.length;
    const bind = typeof sym.bind === 'number' ? sym.bind : bindStrToId(sym.bind);
    const type = typeof sym.type === 'number' ? sym.type : typeStrToId(sym.type);
    const vis = typeof sym.visibility === 'number' ? sym.visibility : visStrToId(sym.visibility);
    let shndx = SHN_UNDEF;
    if (sym.shndx !== undefined) {
      shndx = sym.shndx;
    } else if (sym.section === '*ABS*') {
      shndx = SHN_ABS;
    } else if (sym.section === '*COM*') {
      shndx = SHN_COMMON;
    } else if (sym.section && secIndexByName.has(sym.section)) {
      shndx = secIndexByName.get(sym.section);
    }
    symEntries.push({
      nameOff: strtab.add(sym.name || ''),
      value: (sym.value !== undefined ? sym.value : (sym.offset || 0)) | 0,
      size: sym.size || 0,
      info: ((bind & 0xF) << 4) | (type & 0xF),
      other: vis & 0x3,
      shndx,
      _name: sym.name || ''
    });
    if (sym.name) symNameToIdx.set(sym.name, idx);
  }

  for (const s of localSyms) pushSym(s);
  const firstNonLocal = symEntries.length;
  for (const s of globalSyms) pushSym(s);

  // Add .symtab and .strtab if there are symbols (or always for ET_REL, optional for stripped ET_EXEC)
  let symtabIdx = 0;
  let strtabIdx = 0;
  if (!spec.stripSymbols) {
    const symData = new Uint8Array(symEntries.length * 16);
    for (let i = 0; i < symEntries.length; i++) {
      const e = symEntries[i];
      const o = i * 16;
      writeU32LE(symData, o + 0, e.nameOff);
      writeI32LE(symData, o + 4, e.value);
      writeU32LE(symData, o + 8, e.size);
      symData[o + 12] = e.info;
      symData[o + 13] = e.other;
      writeU16LE(symData, o + 14, e.shndx);
    }
    const strData = strtab.toBytes();
    strtabIdx = secList.length;
    secList.push({
      name: '.strtab', nameOff: shstrtab.add('.strtab'),
      type: SHT_STRTAB, flags: 0, addr: 0, offset: -1, size: strData.length,
      link: 0, info: 0, align: 1, entsize: 0, data: strData
    });
    symtabIdx = secList.length;
    secList.push({
      name: '.symtab', nameOff: shstrtab.add('.symtab'),
      type: SHT_SYMTAB, flags: 0, addr: 0, offset: -1, size: symData.length,
      link: strtabIdx, info: firstNonLocal, align: 4, entsize: 16, data: symData
    });
  }

  // Group relocations by target section and emit .rela.<sec>
  if (spec.relocs && spec.relocs.length > 0 && symtabIdx > 0) {
    const bySec = new Map();
    for (const r of spec.relocs) {
      if (!bySec.has(r.section)) bySec.set(r.section, []);
      bySec.get(r.section).push(r);
    }
    for (const [secName, list] of bySec.entries()) {
      const targetIdx = secIndexByName.get(secName);
      if (targetIdx === undefined) continue;
      const rdata = new Uint8Array(list.length * 12);
      for (let i = 0; i < list.length; i++) {
        const r = list[i];
        const symIdx = symNameToIdx.has(r.symbol) ? symNameToIdx.get(r.symbol) : 0;
        const rType = typeof r.type === 'number' ? r.type : (RELOC_NAME_TO_ID[r.type] || 0);
        const o = i * 12;
        writeU32LE(rdata, o + 0, r.offset >>> 0);
        writeU32LE(rdata, o + 4, ((symIdx << 8) | (rType & 0xFF)) >>> 0);
        writeI32LE(rdata, o + 8, r.addend | 0);
      }
      const relaName = `.rela${secName}`;
      secList.push({
        name: relaName, nameOff: shstrtab.add(relaName),
        type: SHT_RELA, flags: SHF_INFO_LINK, addr: 0, offset: -1, size: rdata.length,
        link: symtabIdx, info: targetIdx, align: 4, entsize: 12, data: rdata
      });
    }
  }

  // Add .shstrtab last
  const shstrIdx = secList.length;
  const shstrNameOff = shstrtab.add('.shstrtab');
  const shstrData = shstrtab.toBytes();
  secList.push({
    name: '.shstrtab', nameOff: shstrNameOff,
    type: SHT_STRTAB, flags: 0, addr: 0, offset: -1, size: shstrData.length,
    link: 0, info: 0, align: 1, entsize: 0, data: shstrData
  });

  // Layout file:
  // [0..52): Elf32_Ehdr
  // [52..52 + phnum*32): Elf32_Phdr[] (if any)
  // sections (respecting fixedOffset for PT_LOAD segments, or sequential)
  // section header table (Elf32_Shdr[])
  const phdrs = spec.phdrs || [];
  const phoff = phdrs.length > 0 ? 52 : 0;
  let curOff = 52 + phdrs.length * 32;

  // First check max fixedOffset end
  for (const s of secList) {
    if (s.type === SHT_NULL) continue;
    if (s.offset >= 0 && s.type !== SHT_NOBITS) {
      curOff = Math.max(curOff, s.offset + s.data.length);
    }
  }
  for (const s of secList) {
    if (s.type === SHT_NULL) continue;
    if (s.type === SHT_NOBITS) {
      if (s.offset < 0) s.offset = curOff;
      continue;
    }
    if (s.offset < 0) {
      curOff = alignUp(curOff, Math.max(1, s.align));
      s.offset = curOff;
      curOff += s.data.length;
    }
  }

  const shoff = alignUp(curOff, 4);
  const totalSize = shoff + secList.length * 40;
  const out = new Uint8Array(totalSize);

  // Write ELF32 Header (52 bytes)
  out[0] = 0x7F; out[1] = 0x45; out[2] = 0x4C; out[3] = 0x46; // \x7fELF
  out[EI_CLASS] = ELFCLASS32;
  out[EI_DATA] = ELFDATA2LSB;
  out[EI_VERSION] = EV_CURRENT;
  out[EI_OSABI] = ELFOSABI_NONE;
  out[EI_ABIVERSION] = 0;
  writeU16LE(out, 16, eType);
  writeU16LE(out, 18, EM_TRITON5);
  writeU32LE(out, 20, EV_CURRENT);
  writeU32LE(out, 24, (spec.entry || 0) >>> 0);
  writeU32LE(out, 28, phoff >>> 0);
  writeU32LE(out, 32, shoff >>> 0);
  writeU32LE(out, 36, spec.flags || 0);
  writeU16LE(out, 40, 52); // e_ehsize
  writeU16LE(out, 42, phdrs.length > 0 ? 32 : 0); // e_phentsize
  writeU16LE(out, 44, phdrs.length); // e_phnum
  writeU16LE(out, 46, 40); // e_shentsize
  writeU16LE(out, 48, secList.length); // e_shnum
  writeU16LE(out, 50, shstrIdx); // e_shstrndx

  // Write Program Headers
  for (let i = 0; i < phdrs.length; i++) {
    const p = phdrs[i];
    const o = phoff + i * 32;
    writeU32LE(out, o + 0, p.type >>> 0);
    writeU32LE(out, o + 4, p.offset >>> 0);
    writeU32LE(out, o + 8, p.vaddr >>> 0);
    writeU32LE(out, o + 12, (p.paddr !== undefined ? p.paddr : p.vaddr) >>> 0);
    writeU32LE(out, o + 16, p.filesz >>> 0);
    writeU32LE(out, o + 20, p.memsz >>> 0);
    writeU32LE(out, o + 24, p.flags >>> 0);
    writeU32LE(out, o + 28, (p.align !== undefined ? p.align : ISA.PAGE_SIZE) >>> 0);
  }

  // Write Section Data
  for (const s of secList) {
    if (s.type === SHT_NULL || s.type === SHT_NOBITS) continue;
    out.set(s.data, s.offset);
  }

  // Write Section Headers
  for (let i = 0; i < secList.length; i++) {
    const s = secList[i];
    const o = shoff + i * 40;
    writeU32LE(out, o + 0, s.nameOff >>> 0);
    writeU32LE(out, o + 4, s.type >>> 0);
    writeU32LE(out, o + 8, s.flags >>> 0);
    writeU32LE(out, o + 12, s.addr >>> 0);
    writeU32LE(out, o + 16, s.offset >>> 0);
    writeU32LE(out, o + 20, s.size >>> 0);
    writeU32LE(out, o + 24, s.link >>> 0);
    writeU32LE(out, o + 28, s.info >>> 0);
    writeU32LE(out, o + 32, s.align >>> 0);
    writeU32LE(out, o + 36, s.entsize >>> 0);
  }

  return out;
}

/**
 * Parse an ELF32 binary (Uint8Array or Buffer) into a structured JS object.
 */
function readELF32(input, filename = '<elf>') {
  const buf = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (buf.length < 52 || buf[0] !== 0x7F || buf[1] !== 0x45 || buf[2] !== 0x4C || buf[3] !== 0x46) {
    throw new Error(`${filename}: not an ELF file`);
  }
  if (buf[EI_CLASS] !== ELFCLASS32 || buf[EI_DATA] !== ELFDATA2LSB) {
    throw new Error(`${filename}: expected ELF32 little-endian`);
  }
  const type = readU16LE(buf, 16);
  const machine = readU16LE(buf, 18);
  if (machine !== EM_TRITON5) {
    throw new Error(`${filename}: unexpected e_machine 0x${machine.toString(16)} (expected EM_TRITON5 0x${EM_TRITON5.toString(16)})`);
  }
  const version = readU32LE(buf, 20);
  const entry = readI32LE(buf, 24);
  const phoff = readU32LE(buf, 28);
  const shoff = readU32LE(buf, 32);
  const flags = readU32LE(buf, 36);
  const ehsize = readU16LE(buf, 40);
  const phentsize = readU16LE(buf, 42);
  const phnum = readU16LE(buf, 44);
  const shentsize = readU16LE(buf, 46);
  const shnum = readU16LE(buf, 48);
  const shstrndx = readU16LE(buf, 50);

  const phdrs = [];
  for (let i = 0; i < phnum; i++) {
    const o = phoff + i * phentsize;
    phdrs.push({
      type: readU32LE(buf, o + 0),
      offset: readU32LE(buf, o + 4),
      vaddr: readI32LE(buf, o + 8),
      paddr: readI32LE(buf, o + 12),
      filesz: readU32LE(buf, o + 16),
      memsz: readU32LE(buf, o + 20),
      flags: readU32LE(buf, o + 24),
      align: readU32LE(buf, o + 28)
    });
  }

  const sections = [];
  for (let i = 0; i < shnum; i++) {
    const o = shoff + i * shentsize;
    const sType = readU32LE(buf, o + 4);
    const sOff = readU32LE(buf, o + 16);
    const sSize = readU32LE(buf, o + 20);
    sections.push({
      index: i,
      nameOff: readU32LE(buf, o + 0),
      name: '',
      type: sType,
      flags: readU32LE(buf, o + 8),
      addr: readI32LE(buf, o + 12),
      offset: sOff,
      size: sSize,
      link: readU32LE(buf, o + 24),
      info: readU32LE(buf, o + 28),
      align: readU32LE(buf, o + 32),
      entsize: readU32LE(buf, o + 36),
      data: (sType === SHT_NOBITS || sType === SHT_NULL) ? new Uint8Array(0) : buf.subarray(sOff, sOff + sSize)
    });
  }

  if (shstrndx > 0 && shstrndx < sections.length) {
    const shstr = sections[shstrndx].data;
    for (const s of sections) {
      s.name = readCString(shstr, s.nameOff);
    }
  }

  const symbols = [];
  const symtabSec = sections.find(s => s.type === SHT_SYMTAB);
  if (symtabSec) {
    const strSec = sections[symtabSec.link];
    const strData = strSec ? strSec.data : new Uint8Array(0);
    const count = Math.floor(symtabSec.size / 16);
    for (let i = 0; i < count; i++) {
      const o = i * 16;
      const nameOff = readU32LE(symtabSec.data, o + 0);
      const value = readI32LE(symtabSec.data, o + 4);
      const size = readU32LE(symtabSec.data, o + 8);
      const info = symtabSec.data[o + 12];
      const other = symtabSec.data[o + 13];
      const shndx = readU16LE(symtabSec.data, o + 14);
      const bindId = info >>> 4;
      const typeId = info & 0xF;
      let secName = null;
      if (shndx === SHN_ABS) secName = '*ABS*';
      else if (shndx === SHN_COMMON) secName = '*COM*';
      else if (shndx > 0 && shndx < sections.length) secName = sections[shndx].name;
      symbols.push({
        index: i,
        name: readCString(strData, nameOff),
        value,
        offset: value,
        size,
        bind: bindIdToStr(bindId),
        bindId,
        type: typeIdToStr(typeId),
        typeId,
        visibility: visIdToStr(other),
        shndx,
        section: secName
      });
    }
  }

  const relocs = [];
  for (const s of sections) {
    if (s.type !== SHT_RELA) continue;
    const targetSec = sections[s.info];
    const targetName = targetSec ? targetSec.name : '';
    const count = Math.floor(s.size / 12);
    for (let i = 0; i < count; i++) {
      const o = i * 12;
      const rOff = readU32LE(s.data, o + 0);
      const rInfo = readU32LE(s.data, o + 4);
      const rAddend = readI32LE(s.data, o + 8);
      const symIdx = rInfo >>> 8;
      const rType = rInfo & 0xFF;
      const sym = symbols[symIdx];
      relocs.push({
        section: targetName,
        offset: rOff,
        typeId: rType,
        type: RELOC_ID_TO_NAME[rType] || `R_TRITON5_${rType}`,
        symIdx,
        symbol: sym ? sym.name : '',
        addend: rAddend
      });
    }
  }

  return {
    filename,
    type,
    machine,
    version,
    entry,
    phoff,
    shoff,
    flags,
    ehsize,
    phentsize,
    phnum,
    shentsize,
    shnum,
    shstrndx,
    phdrs,
    sections,
    symbols,
    relocs,
    raw: buf
  };
}

function isELF(buf) {
  return buf && buf.length >= 4 && buf[0] === 0x7F && buf[1] === 0x45 && buf[2] === 0x4C && buf[3] === 0x46;
}

// =========================================================================
// BSD / GNU `ar` Archive Codec (`!<arch>\n` with `/` SysV symbol index)
// =========================================================================
const AR_MAGIC = '!<arch>\n';

function isAR(buf) {
  if (!buf || buf.length < 8) return false;
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== AR_MAGIC.charCodeAt(i)) return false;
  }
  return true;
}

function writeArHeader(name, size, mtime = 0) {
  const hdr = new Uint8Array(60);
  const fields = [
    name.padEnd(16, ' ').slice(0, 16),
    String(mtime).padEnd(12, ' ').slice(0, 12),
    '0     ',
    '0     ',
    '100644  ',
    String(size).padEnd(10, ' ').slice(0, 10),
    '`\n'
  ].join('');
  for (let i = 0; i < 60; i++) hdr[i] = fields.charCodeAt(i) & 0xFF;
  return hdr;
}

function writeU32BE(buf, off, val) {
  buf[off] = (val >>> 24) & 0xFF;
  buf[off + 1] = (val >>> 16) & 0xFF;
  buf[off + 2] = (val >>> 8) & 0xFF;
  buf[off + 3] = val & 0xFF;
}
function readU32BE(buf, off) {
  return ((buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]) >>> 0;
}

/**
 * Create an `ar` archive (`Uint8Array`) with `/` symbol index and `//` long filename table.
 * members: [ { name: 'foo.o', data: Uint8Array } ]
 */
function writeAR(members, includeSymIndex = true) {
  // Build long filename table `//` for names > 15 chars
  const longNames = [];
  const memberHdrNames = [];
  for (const m of members) {
    const clean = m.name.replace(/^.*\//, '');
    if (clean.length <= 15) {
      memberHdrNames.push(clean + '/');
    } else {
      const off = longNames.length;
      for (let i = 0; i < clean.length; i++) longNames.push(clean.charCodeAt(i) & 0xFF);
      longNames.push(0x2F, 0x0A); // "/\n"
      memberHdrNames.push('/' + off);
    }
  }

  // Extract defined global/weak/common symbols from ELF members
  const symEntries = []; // { name, memberIdx }
  if (includeSymIndex) {
    for (let mi = 0; mi < members.length; mi++) {
      const data = members[mi].data;
      if (!isELF(data)) continue;
      const elf = readELF32(data, members[mi].name);
      for (const s of elf.symbols) {
        if (!s.name || s.bindId === STB_LOCAL) continue;
        if (s.shndx === SHN_UNDEF) continue;
        symEntries.push({ name: s.name, memberIdx: mi });
      }
    }
  }

  // Compute symbol index member size
  let symIdxBytes = null;
  if (includeSymIndex && symEntries.length > 0) {
    let strLen = 0;
    for (const se of symEntries) strLen += se.name.length + 1;
    const bodyLen = 4 + symEntries.length * 4 + strLen;
    symIdxBytes = new Uint8Array(bodyLen);
  }

  // Compute offsets of each member
  let offset = 8; // "!<arch>\n"
  if (symIdxBytes) {
    offset += 60 + symIdxBytes.length + (symIdxBytes.length & 1);
  }
  const longNameBytes = longNames.length > 0 ? new Uint8Array(longNames) : null;
  if (longNameBytes) {
    offset += 60 + longNameBytes.length + (longNameBytes.length & 1);
  }
  const memberOffsets = [];
  for (let mi = 0; mi < members.length; mi++) {
    memberOffsets.push(offset);
    const sz = members[mi].data.length;
    offset += 60 + sz + (sz & 1);
  }

  // Fill symbol index now that memberOffsets are known
  if (symIdxBytes) {
    writeU32BE(symIdxBytes, 0, symEntries.length);
    for (let i = 0; i < symEntries.length; i++) {
      writeU32BE(symIdxBytes, 4 + i * 4, memberOffsets[symEntries[i].memberIdx]);
    }
    let p = 4 + symEntries.length * 4;
    for (const se of symEntries) {
      for (let k = 0; k < se.name.length; k++) symIdxBytes[p++] = se.name.charCodeAt(k) & 0xFF;
      symIdxBytes[p++] = 0;
    }
  }

  const out = new Uint8Array(offset);
  for (let i = 0; i < 8; i++) out[i] = AR_MAGIC.charCodeAt(i);
  let pos = 8;

  function appendMember(hdrName, data) {
    out.set(writeArHeader(hdrName, data.length), pos);
    pos += 60;
    out.set(data, pos);
    pos += data.length;
    if (data.length & 1) out[pos++] = 0x0A; // '\n' pad
  }

  if (symIdxBytes) appendMember('/', symIdxBytes);
  if (longNameBytes) appendMember('//', longNameBytes);
  for (let mi = 0; mi < members.length; mi++) {
    appendMember(memberHdrNames[mi], members[mi].data);
  }
  return out;
}

/**
 * Parse an `ar` archive into { members: [{ name, offset, data }], symIndex: Map<symName, memberIdx[]> }
 */
function readAR(input, filename = '<ar>') {
  const buf = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!isAR(buf)) throw new Error(`${filename}: not an ar archive`);
  let pos = 8;
  let longNameTable = null;
  let rawSymEntries = null;
  const members = [];
  const offsetToMemberIdx = new Map();

  while (pos + 60 <= buf.length) {
    const memberOffset = pos;
    let rawName = '';
    for (let i = 0; i < 16; i++) rawName += String.fromCharCode(buf[pos + i]);
    let rawSize = '';
    for (let i = 48; i < 58; i++) rawSize += String.fromCharCode(buf[pos + i]);
    const size = parseInt(rawSize.trim(), 10);
    pos += 60;
    const data = buf.subarray(pos, pos + size);
    pos += size + (size & 1);

    const trimmed = rawName.trim();
    if (trimmed === '/' || trimmed === '/SYM64/') {
      if (trimmed === '/' && data.length >= 4) {
        const count = readU32BE(data, 0);
        const offsets = [];
        for (let i = 0; i < count; i++) offsets.push(readU32BE(data, 4 + i * 4));
        rawSymEntries = [];
        let sp = 4 + count * 4;
        for (let i = 0; i < count && sp < data.length; i++) {
          const sname = readCString(data, sp);
          sp += sname.length + 1;
          rawSymEntries.push({ name: sname, offset: offsets[i] });
        }
      }
      continue;
    }
    if (trimmed === '//') {
      longNameTable = data;
      continue;
    }
    let name = trimmed;
    if (name.startsWith('/') && longNameTable) {
      const off = parseInt(name.slice(1), 10);
      let s = '';
      for (let i = off; i < longNameTable.length && longNameTable[i] !== 0x0A && longNameTable[i] !== 0; i++) {
        s += String.fromCharCode(longNameTable[i]);
      }
      name = s.replace(/\/$/, '');
    } else {
      name = name.replace(/\/$/, '');
    }
    offsetToMemberIdx.set(memberOffset, members.length);
    members.push({ name, offset: memberOffset, data });
  }

  const symIndex = new Map();
  if (rawSymEntries) {
    for (const se of rawSymEntries) {
      const mi = offsetToMemberIdx.get(se.offset);
      if (mi === undefined) continue;
      if (!symIndex.has(se.name)) symIndex.set(se.name, []);
      symIndex.get(se.name).push(mi);
    }
  }
  return { filename, members, symIndex };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ELFCLASS32, ELFDATA2LSB, EV_CURRENT, ELFOSABI_NONE,
    ET_NONE, ET_REL, ET_EXEC, ET_DYN, EM_TRITON5,
    SHT_NULL, SHT_PROGBITS, SHT_SYMTAB, SHT_STRTAB, SHT_RELA, SHT_NOTE, SHT_NOBITS, SHT_INIT_ARRAY, SHT_FINI_ARRAY,
    SHF_WRITE, SHF_ALLOC, SHF_EXECINSTR, SHF_MERGE, SHF_STRINGS, SHF_INFO_LINK, SHF_TLS,
    SHN_UNDEF, SHN_ABS, SHN_COMMON,
    STB_LOCAL, STB_GLOBAL, STB_WEAK,
    STT_NOTYPE, STT_OBJECT, STT_FUNC, STT_SECTION, STT_FILE, STT_COMMON, STT_TLS,
    STV_DEFAULT, STV_INTERNAL, STV_HIDDEN, STV_PROTECTED,
    PT_NULL, PT_LOAD, PT_NOTE, PT_PHDR, PT_TLS,
    PF_X, PF_W, PF_R,
    R_TRITON5_NONE, R_TRITON5_REL9,
    R_TRITON5_ABS27_LO, R_TRITON5_ABS27_MID, R_TRITON5_ABS27_HI,
    R_TRITON5_CADDR27_LO, R_TRITON5_CADDR27_MID, R_TRITON5_CADDR27_HI,
    R_TRITON5_CADDR32, R_TRITON5_ABS32,
    R_TRITON5_TLS_LE_LO, R_TRITON5_TLS_LE_MID, R_TRITON5_TLS_LE_HI, R_TRITON5_TLS_LE32,
    R_TRITON5_TLS_IE_LO, R_TRITON5_TLS_IE_MID, R_TRITON5_TLS_IE_HI,
    RELOC_NAME_TO_ID, RELOC_ID_TO_NAME, TLS_TCB_SIZE,
    alignUp, trytesToSectionBytes, sectionBytesToTrytes,
    parseSecFlags, writeELF32, readELF32, isELF,
    writeAR, readAR, isAR,
    readU16LE, readU32LE, readI32LE, writeU16LE, writeU32LE, writeI32LE
  };
}
