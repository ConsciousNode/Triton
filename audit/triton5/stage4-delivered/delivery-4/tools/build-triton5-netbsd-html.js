'use strict';
/**
 * Builds the single-file offline `delivery-4/triton5-netbsd.html` runner.
 * ConsciousNode SoftWorks — MIT License
 *
 * Embeds:
 *   1. Stage 2 `delivery-4/triton5.html` byte-identically (gzipped + base64),
 *      verified at load time against its exact SHA-256 before extracting TritonJS.
 *   2. `delivery-4/tcc5/elf.js` (inlined, labeled).
 *   3. `delivery-4/kernel/file-bridge.js` (inlined, labeled).
 *   4. `delivery-4/kernel/t5kern.elf` (gzipped + base64).
 *   5. All 22 statically linked unmodified NetBSD 11 ELF32 binaries (gzipped + base64)
 *      plus sample files in `/home/`.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '../..');
const tritonHtmlPath = path.join(ROOT, 'delivery-4/triton5.html');
const elfJsPath = path.join(ROOT, 'delivery-4/tcc5/elf.js');
const fbJsPath = path.join(ROOT, 'delivery-4/kernel/file-bridge.js');
const kernElfPath = path.join(ROOT, 'delivery-4/kernel/t5kern.elf');
const binDir = path.join(ROOT, 'delivery-4/netbsd-bin');
const outHtmlPath = path.join(ROOT, 'delivery-4/triton5-netbsd.html');

const tritonHtmlBytes = fs.readFileSync(tritonHtmlPath);
const tritonHtmlSha256 = crypto.createHash('sha256').update(tritonHtmlBytes).digest('hex');
const tritonHtmlGzB64 = zlib.gzipSync(tritonHtmlBytes, { level: 9 }).toString('base64');

const kernElfGzB64 = zlib.gzipSync(fs.readFileSync(kernElfPath), { level: 9 }).toString('base64');

const binNames = fs.readdirSync(binDir).sort();
const binMap = {};
for (const name of binNames) {
  const buf = fs.readFileSync(path.join(binDir, name));
  binMap[name] = zlib.gzipSync(buf, { level: 9 }).toString('base64');
}

const elfJsSrc = fs.readFileSync(elfJsPath, 'utf8').replace(/<\/script>/gi, '<\\/script>');
const fbJsSrc = fs.readFileSync(fbJsPath, 'utf8').replace(/<\/script>/gi, '<\\/script>');

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Triton 5 — NetBSD 11 Userland on Balanced Ternary (Stage 4)</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: #0d1117; color: #e6edf3; display: flex; flex-direction: column; height: 100vh; }
  header { padding: 12px 18px; background: #161b22; border-bottom: 1px solid #30363d; display: flex; flex-wrap: wrap; align-items: center; gap: 12px; justify-content: space-between; }
  header h1 { margin: 0; font-size: 16px; color: #58a6ff; }
  .badges { display: flex; flex-wrap: wrap; gap: 8px; font-size: 12px; }
  .badge { padding: 3px 8px; border-radius: 4px; background: #21262d; border: 1px solid #30363d; }
  .badge.ok { border-color: #238636; color: #3fb950; }
  .badge.warn { border-color: #9e6a03; color: #d29922; }
  .toolbar { padding: 8px 18px; background: #161b22; border-bottom: 1px solid #30363d; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  button { background: #21262d; color: #e6edf3; border: 1px solid #30363d; border-radius: 4px; padding: 5px 10px; font: inherit; font-size: 12px; cursor: pointer; }
  button:hover { background: #30363d; border-color: #58a6ff; }
  button:disabled { opacity: 0.5; cursor: wait; }
  #term { flex: 1; overflow-y: auto; padding: 14px 18px; white-space: pre-wrap; font-size: 13px; line-height: 1.45; }
  .cmd-line { color: #58a6ff; font-weight: bold; }
  .err-line { color: #f85149; }
  .meta-line { color: #8b949e; font-size: 12px; }
  .input-bar { display: flex; gap: 8px; padding: 10px 18px; background: #161b22; border-top: 1px solid #30363d; align-items: center; }
  .prompt { color: #3fb950; font-weight: bold; }
  #cmdline { flex: 1; background: #0d1117; color: #e6edf3; border: 1px solid #30363d; border-radius: 4px; padding: 7px 10px; font: inherit; font-size: 13px; }
  #cmdline:focus { outline: none; border-color: #58a6ff; }
</style>
</head>
<body>
<header>
  <h1>Triton 5 Stage 4 — NetBSD 11 Userland (Balanced-3^7, 2,187-tryte pages)</h1>
  <div class="badges">
    <span id="b-sha" class="badge warn">Verifying Stage 2 triton5.html...</span>
    <span id="b-bins" class="badge">22 NetBSD binaries</span>
    <span id="b-dma" class="badge">DMA guard: idle</span>
  </div>
</header>
<div class="toolbar">
  <button data-cmd="ls -l /home">ls -l /home</button>
  <button data-cmd="cat /home/readme.txt">cat /home/readme.txt</button>
  <button data-cmd="sort /home/fruits.txt">sort /home/fruits.txt</button>
  <button data-cmd="wc /home/fruits.txt">wc /home/fruits.txt</button>
  <button data-cmd="cksum /home/readme.txt">cksum /home/readme.txt</button>
  <button data-cmd="printf %s=%d:%.2f\\\\n Triton5 2187 3.14159">printf ...</button>
  <button data-cmd="echo Hello from NetBSD 11 on Triton 5!">echo ...</button>
  <button id="btn-clear">Clear</button>
</div>
<div id="term"></div>
<div class="input-bar">
  <span class="prompt">triton5-netbsd$</span>
  <input id="cmdline" type="text" placeholder="Enter command (e.g. ls -l /home, cat /home/readme.txt, sort /home/fruits.txt, wc /home/fruits.txt)" autocomplete="off" />
  <button id="btn-run">Run</button>
</div>

<script>
// === Pure-JS SHA-256 (works offline under file:// without crypto.subtle restrictions) ===
// Inline source: ConsciousNode SoftWorks MIT utility
function sha256Hex(bytes) {
  const K = new Uint32Array([
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
  ]);
  const H = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
  const len = bytes.length;
  const bitLen = len * 8;
  const padLen = ((len + 9 + 63) & ~63);
  const buf = new Uint8Array(padLen);
  buf.set(bytes, 0);
  buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(padLen - 4, bitLen >>> 0, false);
  const W = new Uint32Array(64);
  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = ((W[i-15]>>>7)|(W[i-15]<<25)) ^ ((W[i-15]>>>18)|(W[i-15]<<14)) ^ (W[i-15]>>>3);
      const s1 = ((W[i-2]>>>17)|(W[i-2]<<15)) ^ ((W[i-2]>>>19)|(W[i-2]<<13)) ^ (W[i-2]>>>10);
      W[i] = (W[i-16] + s0 + W[i-7] + s1) >>> 0;
    }
    let a=H[0],b=H[1],c=H[2],d=H[3],e=H[4],f=H[5],g=H[6],h=H[7];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e>>>6)|(e<<26)) ^ ((e>>>11)|(e<<21)) ^ ((e>>>25)|(e<<7));
      const ch = (e & f) ^ ((~e) & g);
      const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = ((a>>>2)|(a<<30)) ^ ((a>>>13)|(a<<19)) ^ ((a>>>22)|(a<<10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h=g; g=f; f=e; e=(d+t1)>>>0; d=c; c=b; b=a; a=(t1+t2)>>>0;
    }
    H[0]=(H[0]+a)>>>0; H[1]=(H[1]+b)>>>0; H[2]=(H[2]+c)>>>0; H[3]=(H[3]+d)>>>0;
    H[4]=(H[4]+e)>>>0; H[5]=(H[5]+f)>>>0; H[6]=(H[6]+g)>>>0; H[7]=(H[7]+h)>>>0;
  }
  return Array.from(H).map(x => x.toString(16).padStart(8, '0')).join('');
}

async function gunzipB64(b64) {
  const binStr = atob(b64);
  const raw = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) raw[i] = binStr.charCodeAt(i);
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  writer.write(raw);
  writer.close();
  const ab = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(ab);
}
</script>

<script>
// === Inline from delivery-4/tcc5/elf.js (ConsciousNode SoftWorks, MIT) ===
const ELF = (function() {
  const module = { exports: {} };
  const exports = module.exports;
${elfJsSrc}
  return module.exports;
})();
</script>

<script>
// === Inline from delivery-4/kernel/file-bridge.js (ConsciousNode SoftWorks, MIT) ===
const FileBridgeMod = (function() {
  const module = { exports: {} };
  const exports = module.exports;
${fbJsSrc}
  return module.exports;
})();
</script>

<script>
// === Embedded Stage 2 triton5.html (byte-identical, gzipped+base64), t5kern.elf, and 22 NetBSD 11 binaries ===
// Inline origin: delivery-4/triton5.html (SHA-256 verified at load time)
const EXPECTED_TRITON5_SHA256 = ${JSON.stringify(tritonHtmlSha256)};
const STAGE2_TRITON5_HTML_GZ_B64 = ${JSON.stringify(tritonHtmlGzB64)};
// Inline origin: delivery-4/kernel/t5kern.elf
const T5KERN_ELF_GZ_B64 = ${JSON.stringify(kernElfGzB64)};
// Inline origin: delivery-4/netbsd-bin/* (22 NetBSD 11 ELF32 binaries built via nbmake)
const NETBSD_BINS_GZ_B64 = ${JSON.stringify(binMap)};

let TritonJSClass = null;
let kernElfBytes = null;
let sharedFS = null;
const decodedBins = new Map();

function appendTerm(text, cls) {
  const term = document.getElementById('term');
  const div = document.createElement('div');
  if (cls) div.className = cls;
  div.textContent = text;
  term.appendChild(div);
  term.scrollTop = term.scrollHeight;
}

async function initMachine() {
  // 1. Decompress & verify Stage 2 triton5.html byte-for-byte
  const htmlBytes = await gunzipB64(STAGE2_TRITON5_HTML_GZ_B64);
  const actualSha = sha256Hex(htmlBytes);
  const bSha = document.getElementById('b-sha');
  if (actualSha !== EXPECTED_TRITON5_SHA256) {
    bSha.textContent = 'SHA-256 MISMATCH!';
    throw new Error('Stage 2 triton5.html SHA-256 mismatch: ' + actualSha);
  }
  bSha.textContent = 'Stage 2 triton5.html verified (' + actualSha.slice(0, 12) + '...)';
  bSha.className = 'badge ok';

  // 2. Load verbatim triton5.html inside a hidden same-origin iframe to expose TritonJS unmodified
  const htmlText = new TextDecoder().decode(htmlBytes);
  const iframe = document.createElement('iframe');
  iframe.style.display = 'none';
  document.body.appendChild(iframe);
  const idoc = iframe.contentDocument;
  idoc.open();
  idoc.write(htmlText);
  idoc.close();
  // Wait a tick for inline script execution
  await new Promise(r => setTimeout(r, 30));
  TritonJSClass = iframe.contentWindow.TritonJS || (iframe.contentWindow.T && iframe.contentWindow.T.TritonJS);
  if (!TritonJSClass) {
    // Extract script block directly if triton5.html keeps TritonJS in module scope
    const scripts = htmlText.match(/<script[^>]*>([\s\S]*?)<\/script>/gi) || [];
    const mainScript = scripts.reduce((a, b) => b.length > a.length ? b : a, '')
      .replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, '');
    const fn = new Function(mainScript + '; return { TritonJS };');
    TritonJSClass = fn().TritonJS;
  }

  // 3. Decompress stand-in kernel t5kern.elf
  kernElfBytes = await gunzipB64(T5KERN_ELF_GZ_B64);

  // 4. Create persistent InMemoryFS with /bin, /usr/bin, /tmp, and sample /home files
  sharedFS = new FileBridgeMod.InMemoryFS();
  sharedFS.mkdirp('/bin');
  sharedFS.mkdirp('/usr/bin');
  sharedFS.mkdirp('/tmp');
  sharedFS.mkdirp('/home');
  sharedFS.addFile('/home/readme.txt',
    'Welcome to NetBSD 11 userland running natively on balanced-ternary Triton 5!\\n' +
    'Page size: 2,187 trytes (balanced 3^7).\\n' +
    'Toolchain: from-scratch tcc5 + ELF32 + NetBSD nbmake.\\n'
  );
  sharedFS.addFile('/home/fruits.txt', 'cherry\\napple\\napple\\nbanana\\ndate\\nfig\\nelderberry\\n');
  sharedFS.addFile('/home/data.csv', 'alpha:10:red\\nbeta:20:green\\ngamma:30:blue\\n');

  appendTerm('Triton 5 Stage 4 ready. Stage 2 triton5.html SHA-256=' + actualSha, 'meta-line');
  appendTerm('Available NetBSD programs: ' + Object.keys(NETBSD_BINS_GZ_B64).join(', '), 'meta-line');
  window.__t5NetbsdReady = true;
}

function loadKernel(cpu, buf) {
  const e = ELF.readELF32(buf);
  for (const ph of e.phdrs) {
    if (ph.type !== ELF.PT_LOAD) continue;
    const base = ph.paddr;
    if (ph.flags & ELF.PF_X) {
      const nTrytes = ph.filesz >> 1;
      for (let i = 0; i < nTrytes; i++) {
        let v = buf[ph.offset + i * 2] | (buf[ph.offset + i * 2 + 1] << 8);
        if (v >= 32768) v -= 65536;
        cpu.mem[base + i] = v;
      }
      for (let i = nTrytes; i < ph.memsz; i++) cpu.mem[base + i] = 0;
    } else {
      for (let i = 0; i < ph.filesz; i++) cpu.mem[base + i] = buf[ph.offset + i];
      for (let i = ph.filesz; i < ph.memsz; i++) cpu.mem[base + i] = 0;
    }
  }
  cpu.pc = e.entry - 1093;
}

function parseCmdline(line) {
  const args = [];
  let cur = '', quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\\s/.test(ch)) {
      if (cur.length) { args.push(cur); cur = ''; }
    } else {
      cur += ch;
    }
  }
  if (cur.length) args.push(cur);
  return args;
}

let running = false;
async function runNetbsdCommand(cmdline, stdinStr = '') {
  if (!window.__t5NetbsdReady) await initMachine();
  const argv = parseCmdline(cmdline.trim());
  if (argv.length === 0) return { exitStatus: 0, stdout: '', stderr: '' };
  const progName = argv[0].replace(/^\\/(usr\\/)?bin\\//, '');
  if (!NETBSD_BINS_GZ_B64[progName]) {
    const msg = progName + ': command not found (available: ' + Object.keys(NETBSD_BINS_GZ_B64).join(', ') + ')';
    appendTerm('$ ' + cmdline, 'cmd-line');
    appendTerm(msg, 'err-line');
    return { exitStatus: 127, stdout: '', stderr: msg };
  }

  appendTerm('$ ' + cmdline, 'cmd-line');
  running = true;
  document.querySelectorAll('button').forEach(b => b.disabled = true);

  try {
    const execPath = '/bin/' + progName;
    if (!decodedBins.has(progName)) {
      const rawElf = await gunzipB64(NETBSD_BINS_GZ_B64[progName]);
      decodedBins.set(progName, rawElf);
      sharedFS.addFile(execPath, rawElf, 0o755);
    }

    const cpu = new TritonJSClass({ ramSize: 12500000, pageSize: 2187, mmuMode: 'balanced' });
    loadKernel(cpu, kernElfBytes);
    const bridge = new FileBridgeMod.HostFileBridge(sharedFS, {
      execPath,
      argv: [execPath, ...argv.slice(1)],
      envp: ['PATH=/bin:/usr/bin', 'HOME=/home', 'LC_ALL=C', 'TZ=UTC0'],
      stdin: new TextEncoder().encode(stdinStr),
      recordDma: true,
    });
    bridge.attach(cpu);

    const DMA_BASE = 5300 * 2187 - 1093;
    const DMA_END = DMA_BASE + 24 * 2187;
    let steps = 0;
    const maxSteps = 300000000;
    const t0 = performance.now();

    while (!cpu.halted && steps < maxSteps) {
      const chunk = Math.min(250000, maxSteps - steps);
      for (let i = 0; i < chunk; i++) {
        if (cpu.halted) break;
        cpu.step();
        steps++;
      }
      await new Promise(r => setTimeout(r, 0));
    }

    const ms = Math.round(performance.now() - t0);
    const out = bridge.getStdoutString();
    const err = bridge.getStderrString();
    const badDma = bridge.dmaLog.filter(d => d.physAddr < DMA_BASE || d.physAddr + d.len > DMA_END).length;

    const bDma = document.getElementById('b-dma');
    bDma.textContent = 'DMA guard: ' + bridge.dmaLog.length + ' ops, ' + badDma + ' out-of-bounds';
    bDma.className = badDma === 0 ? 'badge ok' : 'badge warn';

    if (out) appendTerm(out.replace(/\\n$/, ''));
    if (err) appendTerm(err.replace(/\\n$/, ''), 'err-line');
    appendTerm('[exit=' + bridge.exitStatus + (bridge.exitSignal ? ' sig=' + bridge.exitSignal : '') + ', ' + steps.toLocaleString() + ' steps, ' + ms + ' ms]', 'meta-line');
    return { exitStatus: bridge.exitStatus, exitSignal: bridge.exitSignal, stdout: out, stderr: err, steps, ms, badDma };
  } finally {
    running = false;
    document.querySelectorAll('button').forEach(b => b.disabled = false);
  }
}
window.runNetbsdCommand = runNetbsdCommand;

document.getElementById('btn-run').addEventListener('click', () => {
  if (running) return;
  const el = document.getElementById('cmdline');
  if (el.value.trim()) runNetbsdCommand(el.value);
});
document.getElementById('cmdline').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !running) {
    const el = document.getElementById('cmdline');
    if (el.value.trim()) runNetbsdCommand(el.value);
  }
});
document.getElementById('btn-clear').addEventListener('click', () => {
  document.getElementById('term').innerHTML = '';
});
document.querySelectorAll('button[data-cmd]').forEach(btn => {
  btn.addEventListener('click', () => {
    if (running) return;
    document.getElementById('cmdline').value = btn.getAttribute('data-cmd');
    runNetbsdCommand(btn.getAttribute('data-cmd'));
  });
});

initMachine().catch(err => {
  console.error(err);
  appendTerm('Init error: ' + err.message, 'err-line');
});
</script>
</body>
</html>
`;

fs.writeFileSync(outHtmlPath, html, 'utf8');
console.log(`Built ${outHtmlPath}: ${(fs.statSync(outHtmlPath).size / 1024 / 1024).toFixed(2)} MB (${binNames.length} NetBSD binaries embedded, Stage 2 triton5.html SHA-256=${tritonHtmlSha256})`);
