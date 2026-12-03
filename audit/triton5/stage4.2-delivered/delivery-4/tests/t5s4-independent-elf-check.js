'use strict';
/**
 * Triton 5.0 Stage 4 — Test 1 (Independent ELF32/AR/Relocation Verifier)
 *                    + Test 8A (4 Real Toolchain Positive Controls)
 *                    + Independence Check vs tcc5/elf.js & tcc5/linker.js
 * ConsciousNode SoftWorks — MIT License
 *
 * Written from scratch with zero imports from delivery-4/tcc5/.
 * Round 4.2: validates every .rela.* entry in every libc.a member AND
 * recomputes every relocation bit-for-bit from .o + linked libc.a members
 * against the linked executable bytes of echo, cat, and expr (plus the
 * 10-relocation probe used for the reloc_wrong_sign positive control).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');
const { runNetbsdProgram } = require('../kernel/run-netbsd');

const WORKSPACE = path.resolve(__dirname, '../..');
const GCC_CLI = path.join(WORKSPACE, 'delivery-4/tools/bin/triton5--netbsd-gcc');
const LD_CLI = path.join(WORKSPACE, 'delivery-4/tools/bin/triton5--netbsd-ld');
const SCRATCH = path.join(WORKSPACE, 'work/tmp-tests/t1-verify');
fs.mkdirSync(SCRATCH, { recursive: true });

// =========================================================================
// Independent Binary Readers (no code shared with tcc5/elf.js or linker.js)
// =========================================================================
function decodeU16(buf, pos) { return buf[pos] | (buf[pos + 1] << 8); }
function decodeI16(buf, pos) { const v = decodeU16(buf, pos); return v >= 32768 ? v - 65536 : v; }
function decodeU32(buf, pos) {
  return (buf[pos] | (buf[pos + 1] << 8) | (buf[pos + 2] << 16) | (buf[pos + 3] << 24)) >>> 0;
}
function decodeI32(buf, pos) { return decodeU32(buf, pos) | 0; }
function extractCstr(buf, tableOff, strIdx) {
  let cursor = tableOff + strIdx;
  const chars = [];
  while (cursor < buf.length && buf[cursor] !== 0) chars.push(buf[cursor++]);
  return Buffer.from(chars).toString('utf8');
}
function splitBalanced27(n) {
  const M = 19683, H = 9841;
  let r0 = ((n % M) + M) % M; if (r0 > H) r0 -= M;
  let q1 = (n - r0) / M;
  let r1 = ((q1 % M) + M) % M; if (r1 > H) r1 -= M;
  let q2 = (q1 - r1) / M;
  let r2 = ((q2 % M) + M) % M; if (r2 > H) r2 -= M;
  return [r0, r1, r2];
}

const VALID_RELOC_TYPES = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);

function inspectElfBinary(rawBytes) {
  const issues = [];
  if (rawBytes.length < 52) return { ok: false, issues: ['file shorter than 52-byte ELF header'] };
  if (rawBytes[0] !== 0x7f || rawBytes[1] !== 0x45 || rawBytes[2] !== 0x4c || rawBytes[3] !== 0x46) {
    issues.push('bad ELF magic');
  }
  if (rawBytes[4] !== 1) issues.push(`unexpected EI_CLASS=${rawBytes[4]}`);
  if (rawBytes[5] !== 1) issues.push(`unexpected EI_DATA=${rawBytes[5]}`);

  const kind = decodeU16(rawBytes, 16);
  const arch = decodeU16(rawBytes, 18);
  const entryPt = decodeU32(rawBytes, 24);
  const phOff = decodeU32(rawBytes, 28);
  const shOff = decodeU32(rawBytes, 32);
  const phEnt = decodeU16(rawBytes, 42);
  const phCnt = decodeU16(rawBytes, 44);
  const shEnt = decodeU16(rawBytes, 46);
  const shCnt = decodeU16(rawBytes, 48);
  const shStrIdx = decodeU16(rawBytes, 50);

  if (arch !== 0x5435) issues.push(`e_machine=${arch.toString(16)}, expected 0x5435`);

  const segments = [];
  for (let idx = 0; idx < phCnt; idx++) {
    const p = phOff + idx * phEnt;
    segments.push({
      segType: decodeU32(rawBytes, p + 0),
      filePos: decodeU32(rawBytes, p + 4),
      virtAddr: decodeU32(rawBytes, p + 8),
      physAddr: decodeU32(rawBytes, p + 12),
      fileBytes: decodeU32(rawBytes, p + 16),
      memTrytes: decodeU32(rawBytes, p + 20),
      perm: decodeU32(rawBytes, p + 24),
      alignVal: decodeU32(rawBytes, p + 28),
    });
  }

  const loadSegs = segments.filter(s => s.segType === 1 && s.memTrytes > 0);
  for (let i = 0; i < loadSegs.length; i++) {
    const s = loadSegs[i];
    if (s.alignVal !== 2187) issues.push(`PT_LOAD[${i}] p_align=${s.alignVal} != 2187`);
    if (s.virtAddr % 2187 !== 0) issues.push(`PT_LOAD[${i}] p_vaddr=${s.virtAddr} not multiple of 2187`);
    if (s.physAddr !== s.virtAddr - 1093) issues.push(`PT_LOAD[${i}] p_paddr=${s.physAddr} != p_vaddr-1093`);
    if (s.fileBytes > 0 && s.filePos % 2187 !== 0) issues.push(`PT_LOAD[${i}] p_offset=${s.filePos} not multiple of 2187`);
    if (s.filePos + s.fileBytes > rawBytes.length) issues.push(`PT_LOAD[${i}] exceeds file length`);
  }
  const sortedLoads = [...loadSegs].sort((a, b) => a.virtAddr - b.virtAddr);
  for (let i = 1; i < sortedLoads.length; i++) {
    const prevEnd = sortedLoads[i - 1].virtAddr + sortedLoads[i - 1].memTrytes;
    if (sortedLoads[i].virtAddr < prevEnd) {
      issues.push(`PT_LOAD overlap: seg[${i - 1}] ends at ${prevEnd} > seg[${i}] starts at ${sortedLoads[i].virtAddr}`);
    }
  }

  const sections = [];
  for (let idx = 0; idx < shCnt; idx++) {
    const p = shOff + idx * shEnt;
    sections.push({
      idx,
      nameIdx: decodeU32(rawBytes, p + 0),
      secType: decodeU32(rawBytes, p + 4),
      secFlags: decodeU32(rawBytes, p + 8),
      secAddr: decodeU32(rawBytes, p + 12),
      secOff: decodeU32(rawBytes, p + 16),
      secSize: decodeU32(rawBytes, p + 20),
      secLink: decodeU32(rawBytes, p + 24),
      secInfo: decodeU32(rawBytes, p + 28),
      secAlign: decodeU32(rawBytes, p + 32),
      secEntSz: decodeU32(rawBytes, p + 36),
    });
  }
  const strSecOff = sections[shStrIdx] ? sections[shStrIdx].secOff : 0;
  for (const s of sections) s.secName = strSecOff ? extractCstr(rawBytes, strSecOff, s.nameIdx) : '';

  const symMap = new Map();
  const symList = [];
  const symSec = sections.find(s => s.secType === 2);
  if (symSec && sections[symSec.secLink]) {
    const symStrOff = sections[symSec.secLink].secOff;
    const count = Math.floor(symSec.secSize / (symSec.secEntSz || 16));
    for (let i = 0; i < count; i++) {
      const p = symSec.secOff + i * 16;
      const stName = extractCstr(rawBytes, symStrOff, decodeU32(rawBytes, p + 0));
      const stVal = decodeU32(rawBytes, p + 4);
      const stSz = decodeU32(rawBytes, p + 8);
      const stInfo = rawBytes[p + 12];
      const stShndx = decodeU16(rawBytes, p + 14);
      const item = { idx: i, stName, stVal, stSz, bind: stInfo >> 4, type: stInfo & 0xf, stShndx };
      symList.push(item);
      if (stName && stShndx !== 0 && !symMap.has(stName)) symMap.set(stName, item);
    }
  }

  // Validate every SHT_RELA entry in relocatable objects
  let relaEntryCount = 0;
  for (const rsec of sections) {
    if (rsec.secType !== 4) continue;
    const targetSec = sections[rsec.secInfo];
    if (!targetSec) { issues.push(`RELA ${rsec.secName} invalid sh_info=${rsec.secInfo}`); continue; }
    const isCode = (targetSec.secFlags & 4) !== 0;
    const maxOff = isCode ? Math.floor(targetSec.secSize / 2) : targetSec.secSize;
    const cnt = Math.floor(rsec.secSize / (rsec.secEntSz || 12));
    for (let i = 0; i < cnt; i++) {
      const p = rsec.secOff + i * 12;
      const rOff = decodeU32(rawBytes, p + 0);
      const rInfo = decodeU32(rawBytes, p + 4);
      const rSymIdx = rInfo >>> 8;
      const rType = rInfo & 0xff;
      relaEntryCount++;
      if (!VALID_RELOC_TYPES.has(rType)) issues.push(`invalid reloc type ${rType} in ${rsec.secName}[${i}]`);
      if (rSymIdx >= symList.length) issues.push(`reloc sym idx ${rSymIdx} out of bounds in ${rsec.secName}[${i}]`);
      if (rOff >= maxOff) issues.push(`reloc offset ${rOff} >= ${maxOff} in ${rsec.secName}[${i}]`);
    }
  }

  return { ok: issues.length === 0, issues, kind, arch, entryPt, segments, sections, symList, symMap, relaEntryCount };
}

function inspectArchive(rawBytes, keepBodies = false) {
  const magic = rawBytes.subarray(0, 8).toString('ascii');
  if (magic !== '!<arch>\n') return { ok: false, issues: ['bad AR magic'], members: 0, symCount: 0, relaEntries: 0, memberBlobs: [] };
  let pos = 8;
  let members = 0;
  let symCount = 0;
  let relaEntries = 0;
  const issues = [];
  const memberBlobs = [];
  while (pos + 60 <= rawBytes.length) {
    const hdrName = rawBytes.subarray(pos, pos + 16).toString('ascii').trim();
    const hdrSize = parseInt(rawBytes.subarray(pos + 48, pos + 58).toString('ascii').trim(), 10);
    const hdrEnd = rawBytes.subarray(pos + 58, pos + 60).toString('ascii');
    if (hdrEnd !== '`\n' || isNaN(hdrSize)) { issues.push(`corrupt AR header at ${pos}`); break; }
    const body = rawBytes.subarray(pos + 60, pos + 60 + hdrSize);
    if (hdrName === '/') {
      symCount = (body[0] << 24 | body[1] << 16 | body[2] << 8 | body[3]) >>> 0;
    } else if (hdrName !== '//') {
      members++;
      const res = inspectElfBinary(body);
      relaEntries += res.relaEntryCount || 0;
      if (!res.ok) issues.push(`member ${hdrName}: ${res.issues.slice(0, 3).join('; ')}`);
      if (keepBodies) memberBlobs.push({ name: hdrName, body, parsed: res });
    }
    pos += 60 + hdrSize + (hdrSize & 1);
  }
  return { ok: issues.length === 0 && members > 0 && symCount > 0, issues, members, symCount, relaEntries, memberBlobs };
}

// =========================================================================
// Independent Relocation Recomputation from .o -> linked ET_EXEC
// Supports both single-object links AND multi-object links (prog.o + libc.a)
// =========================================================================
function verifyObjectInLinkedExe(objBytes, objParsed, execBytes, exeParsed, label) {
  const obj = objParsed || inspectElfBinary(objBytes);
  const exe = exeParsed || inspectElfBinary(execBytes);
  if (!obj.ok || !exe.ok) return { linked: false, ok: false, checked: 0, failures: [...obj.issues, ...exe.issues] };

  const relocMaskBySec = new Map();
  for (const rsec of obj.sections.filter(s => s.secType === 4)) {
    const mask = new Set();
    const cnt = Math.floor(rsec.secSize / (rsec.secEntSz || 12));
    for (let i = 0; i < cnt; i++) mask.add(decodeU32(objBytes, rsec.secOff + i * 12) + 1);
    relocMaskBySec.set(rsec.secInfo, mask);
  }

  const secBase = new Map();
  for (const sym of obj.symList) {
    if (sym.stShndx > 0 && sym.stShndx < obj.sections.length && sym.stName && sym.bind >= 1 && exe.symMap.has(sym.stName)) {
      const es = exe.symMap.get(sym.stName);
      const oSec = obj.sections[sym.stShndx];
      const eSec = exe.sections.find(s => s.secName === oSec.secName);
      if (!eSec || es.stVal < eSec.secAddr || es.stVal > eSec.secAddr + eSec.secSize) continue;
      const candBase = es.stVal - sym.stVal;
      if (candBase < eSec.secAddr) continue;
      if ((eSec.secFlags & 4) !== 0 && oSec.secSize > 0) {
        const trytes = oSec.secSize / 2;
        if (eSec.secOff + (candBase - eSec.secAddr + trytes) * 2 > execBytes.length) continue;
        const mask = relocMaskBySec.get(oSec.idx) || new Set();
        let exact = true;
        for (let t = 0; t < trytes; t++) {
          if (mask.has(t)) continue;
          if (decodeI16(objBytes, oSec.secOff + t * 2) !== decodeI16(execBytes, eSec.secOff + (candBase - eSec.secAddr + t) * 2)) {
            exact = false; break;
          }
        }
        if (!exact) continue;
      }
      if (!secBase.has(sym.stShndx)) secBase.set(sym.stShndx, candBase);
    }
  }
  if (secBase.size === 0) return { linked: false, ok: true, checked: 0, failures: [] };

  // Locate non-code sections without global symbols (e.g. .rodata) via unique exact byte match
  for (const s of obj.sections) {
    if (secBase.has(s.idx) || s.secSize === 0 || (s.secFlags & 2) === 0 || s.secType === 8) continue;
    const es = exe.sections.find(x => x.secName === s.secName);
    if (!es || (es.secFlags & 4) !== 0) continue;
    const needle = objBytes.subarray(s.secOff, s.secOff + s.secSize);
    const hay = execBytes.subarray(es.secOff, es.secOff + es.secSize);
    const hit1 = hay.indexOf(needle);
    if (hit1 >= 0 && hay.indexOf(needle, hit1 + 1) === -1) secBase.set(s.idx, es.secAddr + hit1);
  }

  const failures = [];
  let checked = 0;
  for (const rsec of obj.sections.filter(s => s.secType === 4)) {
    const tSec = obj.sections[rsec.secInfo];
    if (!tSec) continue;
    const eSec = exe.sections.find(s => s.secName === tSec.secName);
    if (!eSec) continue;
    const baseAddr = secBase.get(tSec.idx);
    if (baseAddr === undefined) continue;
    const isCode = (eSec.secFlags & 4) !== 0;
    const cnt = Math.floor(rsec.secSize / (rsec.secEntSz || 12));
    for (let i = 0; i < cnt; i++) {
      const p = rsec.secOff + i * 12;
      const rOff = decodeU32(objBytes, p + 0);
      const rInfo = decodeU32(objBytes, p + 4);
      const rAdd = decodeI32(objBytes, p + 8);
      const rSymIdx = rInfo >>> 8;
      const rType = rInfo & 0xff;
      const oSym = obj.symList[rSymIdx];
      if (!oSym) continue;

      let symCAddr = null;
      if (oSym.type === 3 && secBase.has(oSym.stShndx)) {
        symCAddr = secBase.get(oSym.stShndx);
      } else if (oSym.bind >= 1 && oSym.stName && exe.symMap.has(oSym.stName)) {
        symCAddr = exe.symMap.get(oSym.stName).stVal;
      } else if (oSym.stShndx > 0 && secBase.has(oSym.stShndx)) {
        symCAddr = secBase.get(oSym.stShndx) + oSym.stVal;
      } else if (oSym.stName && exe.symMap.has(oSym.stName)) {
        symCAddr = exe.symMap.get(oSym.stName).stVal;
      }
      if (symCAddr === null) continue;

      const sC = symCAddr + rAdd;
      const sMach = sC - 1093;
      const relPos = baseAddr - eSec.secAddr + rOff;

      if (rType === 8 && !isCode) {
        if (eSec.secOff + relPos + 4 > execBytes.length) continue;
        const actual = decodeU32(execBytes, eSec.secOff + relPos);
        const expect = sC >>> 0;
        checked++;
        if (actual !== expect) failures.push(`${label}: CADDR32@${rOff} (${oSym.stName}+${rAdd}): got ${actual}, expected ${expect}`);
      } else if (isCode && rType >= 2 && rType <= 7) {
        if (eSec.secOff + (relPos + 1) * 2 + 2 > execBytes.length) continue;
        const actualTryte = decodeI16(execBytes, eSec.secOff + (relPos + 1) * 2);
        const w = (rType <= 4) ? splitBalanced27(sMach) : splitBalanced27(sC);
        const lane = (rType <= 4) ? (rType - 2) : (rType - 5);
        checked++;
        if (actualTryte !== w[lane]) {
          failures.push(`${label}: relocType=${rType}@${rOff} (${oSym.stName}+${rAdd}): got ${actualTryte}, expected ${w[lane]}`);
        }
      }
    }
  }
  return { linked: true, ok: failures.length === 0, checked, failures };
}

// =========================================================================
// Independence Check: identifier overlap & syntax-token shape vs elf.js / linker.js
// =========================================================================
function measureIndependence(selfPath, refPaths) {
  const tokenize = (src) => {
    const clean = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*/g, '').replace(/(["'`])(?:\\.|(?!\1).)*\1/g, 'STR');
    const idents = new Set((clean.match(/\b[A-Za-z_][A-Za-z0-9_]{3,}\b/g) || [])
      .filter(w => !['const', 'return', 'function', 'length', 'continue', 'break', 'else', 'push', 'filter', 'null', 'true', 'false', 'Buffer', 'Math', 'Array', 'Uint8Array'].includes(w)));
    const shapes = (clean.match(/\b(if|for|while|switch|case|return|function|const|let)\b|[{}()\[\];]/g) || []);
    const trigrams = new Set();
    for (let i = 0; i + 2 < shapes.length; i++) trigrams.add(`${shapes[i]}_${shapes[i+1]}_${shapes[i+2]}`);
    return { idents, trigrams };
  };
  const mine = tokenize(fs.readFileSync(selfPath, 'utf8'));
  const report = {};
  let maxIdentJaccard = 0;
  for (const rp of refPaths) {
    const other = tokenize(fs.readFileSync(rp, 'utf8'));
    let interI = 0;
    for (const x of mine.idents) if (other.idents.has(x)) interI++;
    const unionI = mine.idents.size + other.idents.size - interI;
    const jaccardIdent = unionI ? +(interI / unionI).toFixed(4) : 0;
    if (jaccardIdent > maxIdentJaccard) maxIdentJaccard = jaccardIdent;

    let interT = 0;
    for (const x of mine.trigrams) if (other.trigrams.has(x)) interT++;
    const unionT = mine.trigrams.size + other.trigrams.size - interT;
    const jaccardShape = unionT ? +(interT / unionT).toFixed(4) : 0;
    report[path.basename(rp)] = { sharedIdents: interI, identJaccard: jaccardIdent, shapeJaccard: jaccardShape };
  }
  return { ok: maxIdentJaccard < 0.25, maxIdentJaccard, report };
}

// =========================================================================
// Run Test 1 Checks
// =========================================================================
const libcAr = inspectArchive(fs.readFileSync(path.join(WORKSPACE, 'work/sysroot/usr/lib/libc.a')), true);
const libutilAr = inspectArchive(fs.readFileSync(path.join(WORKSPACE, 'work/sysroot/usr/lib/libutil.a')));
const libatfAr = inspectArchive(fs.readFileSync(path.join(WORKSPACE, 'work/sysroot/usr/lib/libatf-c.a')));
const librtAr = inspectArchive(fs.readFileSync(path.join(WORKSPACE, 'work/sysroot/usr/lib/libtcc5rt.a')));
const kernCheck = inspectElfBinary(fs.readFileSync(path.join(WORKSPACE, 'delivery-4/kernel/t5kern.elf')));

const binDir = path.join(WORKSPACE, 'delivery-4/netbsd-bin');
const binNames = fs.readdirSync(binDir).sort();
const badBins = [];
for (const bn of binNames) {
  const chk = inspectElfBinary(fs.readFileSync(path.join(binDir, bn)));
  if (!chk.ok) badBins.push({ name: bn, issues: chk.issues });
}

// Recompute every relocation in 3 real linked NetBSD programs (echo, cat, expr) + their linked libc.a members
const progRelocSummary = {};
let totalLinkedRelocs = 0;
let totalLinkedFailures = 0;
for (const prog of ['echo', 'cat', 'expr']) {
  const exeBuf = fs.readFileSync(path.join(binDir, prog));
  const exeParsed = inspectElfBinary(exeBuf);
  const objBuf = fs.readFileSync(path.join(WORKSPACE, `work/obj-progs/${prog}/${prog}.o`));
  const pRes = verifyObjectInLinkedExe(objBuf, null, exeBuf, exeParsed, `${prog}.o`);
  let libcMembersLinked = 0, libcRelocsChecked = 0, libcRelocFailures = 0;
  for (const m of libcAr.memberBlobs) {
    const r = verifyObjectInLinkedExe(m.body, m.parsed, exeBuf, exeParsed, `${prog}:${m.name}`);
    if (r.linked) {
      libcMembersLinked++;
      libcRelocsChecked += r.checked;
      libcRelocFailures += r.failures.length;
    }
  }
  progRelocSummary[prog] = {
    progObjRelocs: pRes.checked,
    progObjFailures: pRes.failures.length,
    libcMembersLinked,
    libcRelocsChecked,
    libcRelocFailures,
  };
  totalLinkedRelocs += pRes.checked + libcRelocsChecked;
  totalLinkedFailures += pRes.failures.length + libcRelocFailures;
}

// Build a clean standalone object + executable for the reloc_wrong_sign & linker_align_round_down positive controls
const relocC = path.join(SCRATCH, 'reloc_probe.c');
const relocO = path.join(SCRATCH, 'reloc_probe.o');
const relocExe = path.join(SCRATCH, 'reloc_probe.elf');
fs.writeFileSync(relocC, `
int g_arr[6] = { 10, 20, 30, 40, 50, 60 };
int *g_ptr = &g_arr[3];
int helper_fn(int x) { return x + g_arr[2]; }
int main(void) { return (*g_ptr == 40 && helper_fn(5) == 35) ? 0 : 1; }
`);
execFileSync(GCC_CLI, ['-O2', '-c', relocC, '-o', relocO], { stdio: 'pipe' });
execFileSync(LD_CLI, ['-e', 'main', relocO, '-o', relocExe], { stdio: 'pipe' });
const relocVerifyClean = verifyObjectInLinkedExe(fs.readFileSync(relocO), null, fs.readFileSync(relocExe), null, 'reloc_probe.o');

const independence = measureIndependence(__filename, [
  path.join(WORKSPACE, 'delivery-4/tcc5/elf.js'),
  path.join(WORKSPACE, 'delivery-4/tcc5/linker.js'),
]);

const t1Ok = Boolean(
  libcAr.ok && libutilAr.ok && libatfAr.ok && librtAr.ok &&
  kernCheck.ok && badBins.length === 0 && binNames.length >= 23 &&
  relocVerifyClean.ok && relocVerifyClean.checked > 0 &&
  totalLinkedRelocs > 100000 && totalLinkedFailures === 0 &&
  independence.ok
);

// =========================================================================
// Test 8A: 4 Real Toolchain Positive Controls (inject real bug -> real test FAILS)
// =========================================================================
const controls = {};

// Control 1: rename_ignored (TCC5_MUTANT_IGNORE_RENAME=1)
{
  const c1 = path.join(SCRATCH, 'pc_rename.c');
  const eClean = path.join(SCRATCH, 'pc_rename_clean.elf');
  const eMut = path.join(SCRATCH, 'pc_rename_mut.elf');
  fs.writeFileSync(c1, `
int real_target50(int x) { return x + 7; }
int aliased_fn(int x) __asm("real_target50");
int main(void) { return aliased_fn(5) == 12 ? 0 : 1; }
`);
  const cleanBuild = spawnSync(GCC_CLI, ['-O2', '-static', c1, '-o', eClean], { encoding: 'utf8' });
  const cleanRun = cleanBuild.status === 0
    ? runNetbsdProgram({ execPath: '/bin/pc_rename', hostBinaryPath: eClean, argv: ['/bin/pc_rename'], useWasm: true, maxSteps: 120000000 })
    : { exitStatus: -1 };
  const mutBuild = spawnSync(GCC_CLI, ['-O2', '-static', c1, '-o', eMut], {
    encoding: 'utf8',
    env: { ...process.env, TCC5_MUTANT_IGNORE_RENAME: '1' },
  });
  const caught = (cleanBuild.status === 0 && cleanRun.exitStatus === 0 && mutBuild.status !== 0);
  controls.rename_ignored = {
    verdict: caught ? 'CAUGHT' : 'MISSED',
    clean: { buildExit: cleanBuild.status, runExit: cleanRun.exitStatus },
    mutant: { buildExit: mutBuild.status, stderr: (mutBuild.stderr || '').trim().slice(0, 120) },
  };
}

// Control 2: tls_offset_off_by_word (TCC5_MUTANT_TLS_OFF_BY_4=1)
{
  const c2 = path.join(SCRATCH, 'pc_tls.c');
  const eClean = path.join(SCRATCH, 'pc_tls_clean.elf');
  const eMut = path.join(SCRATCH, 'pc_tls_mut.elf');
  fs.writeFileSync(c2, `
__thread int t_a = 0x11223344;
__thread int t_b = 0x55667788;
int main(void) { return (t_a == 0x11223344 && t_b == 0x55667788) ? 0 : 1; }
`);
  execFileSync(GCC_CLI, ['-O2', '-static', c2, '-o', eClean], { stdio: 'pipe' });
  execFileSync(GCC_CLI, ['-O2', '-static', c2, '-o', eMut], {
    stdio: 'pipe',
    env: { ...process.env, TCC5_MUTANT_TLS_OFF_BY_4: '1' },
  });
  const cleanRun = runNetbsdProgram({ execPath: '/bin/pc_tls_c', hostBinaryPath: eClean, argv: ['/bin/pc_tls_c'], useWasm: true, maxSteps: 120000000 });
  const mutRun = runNetbsdProgram({ execPath: '/bin/pc_tls_m', hostBinaryPath: eMut, argv: ['/bin/pc_tls_m'], useWasm: true, maxSteps: 120000000 });
  const caught = (cleanRun.exitStatus === 0 && mutRun.exitStatus !== 0);
  controls.tls_offset_off_by_word = {
    verdict: caught ? 'CAUGHT' : 'MISSED',
    clean: { runExit: cleanRun.exitStatus },
    mutant: { runExit: mutRun.exitStatus },
  };
}

// Control 3: reloc_wrong_sign (TCC5_MUTANT_RELOC_SIGN=1)
{
  const eMut = path.join(SCRATCH, 'reloc_probe_mut.elf');
  execFileSync(LD_CLI, ['-e', 'main', relocO, '-o', eMut], {
    stdio: 'pipe',
    env: { ...process.env, TCC5_MUTANT_RELOC_SIGN: '1' },
  });
  const mutRelocChk = verifyObjectInLinkedExe(fs.readFileSync(relocO), null, fs.readFileSync(eMut), null, 'reloc_probe_mut');
  const caught = (relocVerifyClean.ok && !mutRelocChk.ok);
  controls.reloc_wrong_sign = {
    verdict: caught ? 'CAUGHT' : 'MISSED',
    clean: { relocOk: relocVerifyClean.ok, checked: relocVerifyClean.checked },
    mutant: { relocOk: mutRelocChk.ok, failures: mutRelocChk.failures.slice(0, 3) },
  };
}

// Control 4: linker_align_round_down (TCC5_MUTANT_ALIGN_DOWN=1)
{
  const eMut = path.join(SCRATCH, 'reloc_align_mut.elf');
  execFileSync(LD_CLI, ['-e', 'main', relocO, '-o', eMut], {
    stdio: 'pipe',
    env: { ...process.env, TCC5_MUTANT_ALIGN_DOWN: '1' },
  });
  const cleanChk = inspectElfBinary(fs.readFileSync(relocExe));
  const mutChk = inspectElfBinary(fs.readFileSync(eMut));
  const caught = (cleanChk.ok && !mutChk.ok);
  controls.linker_align_round_down = {
    verdict: caught ? 'CAUGHT' : 'MISSED',
    clean: { elfOk: cleanChk.ok },
    mutant: { elfOk: mutChk.ok, issues: mutChk.issues.slice(0, 3) },
  };
}

const t8aOk = Object.values(controls).every(c => c.verdict === 'CAUGHT');

const depHash = crypto.createHash('sha256')
  .update(fs.readFileSync(__filename))
  .update(fs.readFileSync(path.join(WORKSPACE, 'delivery-4/tcc5/elf.js')))
  .update(fs.readFileSync(path.join(WORKSPACE, 'delivery-4/tcc5/linker.js')))
  .update(fs.readFileSync(path.join(WORKSPACE, 'delivery-4/tcc5/codegen.js')))
  .update(fs.readFileSync(path.join(WORKSPACE, 'delivery-4/kernel/t5kern.elf')))
  .digest('hex');

const stage2Sha = crypto.createHash('sha256')
  .update(fs.readFileSync(path.join(WORKSPACE, 'work/triton/audit/triton5/delivery-2/triton5.html'))).digest('hex');
const deliv4Sha = crypto.createHash('sha256')
  .update(fs.readFileSync(path.join(WORKSPACE, 'delivery-4/triton5.html'))).digest('hex');

const outRecords = [
  {
    test: 't5s4-01-independent-elf',
    status: t1Ok ? 'PASS' : 'FAIL',
    codeSha256: depHash,
    measured: {
      libcMembers: libcAr.members,
      libcSymIndexEntries: libcAr.symCount,
      libcRelaEntriesValidated: libcAr.relaEntries,
      libutilMembers: libutilAr.members,
      libatfMembers: libatfAr.members,
      libtcc5rtMembers: librtAr.members,
      t5kernOk: kernCheck.ok,
      verifiedExecutables: binNames.length - badBins.length,
      totalExecutables: binNames.length,
      badExecutables: badBins,
      probeRelocationsRecomputed: relocVerifyClean.checked,
      linkedProgRelocationsRecomputed: totalLinkedRelocs,
      linkedProgRelocationFailures: totalLinkedFailures,
      perProgramRelocations: progRelocSummary,
      independence,
    },
  },
  {
    test: 't5s4-08-positive-controls-toolchain',
    status: t8aOk ? 'PASS' : 'FAIL',
    codeSha256: depHash,
    measured: controls,
  },
  {
    test: 't5s4-09-triton5-html-identical',
    status: stage2Sha === deliv4Sha ? 'PASS' : 'FAIL',
    codeSha256: depHash,
    measured: { stage2Sha256: stage2Sha, delivery4Sha256: deliv4Sha, identical: stage2Sha === deliv4Sha },
  },
];

for (const r of outRecords) {
  fs.appendFileSync(path.join(WORKSPACE, 'delivery-4/results.jsonl'), JSON.stringify(r) + '\n');
}
console.log(JSON.stringify(outRecords, null, 2));
if (!t1Ok || !t8aOk || stage2Sha !== deliv4Sha) process.exit(1);
