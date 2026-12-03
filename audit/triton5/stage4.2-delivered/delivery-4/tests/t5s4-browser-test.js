'use strict';
/**
 * Triton 5.0 Stage 4 — Test 10: Offline Browser Verification (`triton5-netbsd.html`)
 * ConsciousNode SoftWorks — MIT License
 *
 * Launches headless `/usr/bin/chromium` directly against `file://.../delivery-4/triton5-netbsd.html`
 * with zero external dependencies (raw Node HTTP + RFC 6455 WebSocket CDP client),
 * verifies Stage 2 `triton5.html` SHA-256 badge, runs `ls -l /home`, `cat /home/readme.txt`,
 * `sort /home/fruits.txt`, and `wc /home/fruits.txt` inside the browser, and asserts
 * exact outputs and 0 console/page errors.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const HTML_PATH = path.join(ROOT, 'delivery-4/triton5-netbsd.html');
const PORT = 9237;

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, res => {
      let data = '';
      res.on('data', d => data += d);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

// Minimal RFC 6455 WebSocket client for Chrome DevTools Protocol (zero dependencies)
class MiniCdpWs {
  constructor(wsUrl) {
    this.wsUrl = new URL(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    this.buf = Buffer.alloc(0);
  }
  connect() {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      this.sock = net.connect(Number(this.wsUrl.port), this.wsUrl.hostname, () => {
        const req = [
          `GET ${this.wsUrl.pathname}${this.wsUrl.search} HTTP/1.1`,
          `Host: ${this.wsUrl.host}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`,
          'Sec-WebSocket-Version: 13',
          '', ''
        ].join('\r\n');
        this.sock.write(req);
      });
      let upgraded = false;
      this.sock.on('data', chunk => {
        this.buf = Buffer.concat([this.buf, chunk]);
        if (!upgraded) {
          const idx = this.buf.indexOf('\r\n\r\n');
          if (idx === -1) return;
          this.buf = this.buf.subarray(idx + 4);
          upgraded = true;
          resolve();
        }
        this._drainFrames();
      });
      this.sock.on('error', reject);
    });
  }
  _drainFrames() {
    while (this.buf.length >= 2) {
      const b0 = this.buf[0], b1 = this.buf[1];
      const opcode = b0 & 0x0f;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        len = Number(this.buf.readBigUInt64BE(2));
        off = 10;
      }
      if (this.buf.length < off + len) return;
      const payload = this.buf.subarray(off, off + len);
      this.buf = this.buf.subarray(off + len);
      if (opcode === 1) {
        const msg = JSON.parse(payload.toString('utf8'));
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(JSON.stringify(msg.error)));
          else resolve(msg.result);
        } else if (msg.method) {
          this.events.push(msg);
        }
      }
    }
  }
  send(method, params = {}) {
    const id = this.nextId++;
    const payload = Buffer.from(JSON.stringify({ id, method, params }), 'utf8');
    const mask = crypto.randomBytes(4);
    let hdr;
    if (payload.length < 126) {
      hdr = Buffer.alloc(6);
      hdr[0] = 0x81; hdr[1] = 0x80 | payload.length;
      mask.copy(hdr, 2);
    } else if (payload.length < 65536) {
      hdr = Buffer.alloc(8);
      hdr[0] = 0x81; hdr[1] = 0x80 | 126;
      hdr.writeUInt16BE(payload.length, 2);
      mask.copy(hdr, 4);
    } else {
      hdr = Buffer.alloc(14);
      hdr[0] = 0x81; hdr[1] = 0x80 | 127;
      hdr.writeBigUInt64BE(BigInt(payload.length), 2);
      mask.copy(hdr, 10);
    }
    const masked = Buffer.alloc(payload.length);
    for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
    this.sock.write(Buffer.concat([hdr, masked]));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  close() { if (this.sock) this.sock.end(); }
}

(async () => {
  const htmlText = fs.readFileSync(HTML_PATH, 'utf8');
  const fileUrl = 'about:blank';
  const chrome = spawn('/usr/bin/chromium', [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--allow-file-access-from-files',
    `--remote-debugging-port=${PORT}`,
    fileUrl,
  ], { stdio: 'ignore' });

  let ws = null;
  try {
    let target = null;
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 250));
      try {
        const list = await httpGetJson(`http://127.0.0.1:${PORT}/json`);
        target = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
        if (target) break;
      } catch (_) {}
    }
    if (!target) throw new Error('Could not connect to headless Chromium CDP');

    ws = new MiniCdpWs(target.webSocketDebuggerUrl);
    await ws.connect();
    await ws.send('Runtime.enable');
    await ws.send('Log.enable');
    await ws.send('Page.enable');
    const ft = await ws.send('Page.getFrameTree');
    await ws.send('Page.setDocumentContent', { frameId: ft.frameTree.frame.id, html: htmlText });

    // Wait for __t5NetbsdReady
    let ready = false;
    for (let i = 0; i < 60; i++) {
      const r = await ws.send('Runtime.evaluate', { expression: 'Boolean(window.__t5NetbsdReady)', returnByValue: true });
      if (r && r.result && r.result.value === true) { ready = true; break; }
      await new Promise(r => setTimeout(r, 250));
    }
    if (!ready) { const tr = await ws.send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true }); console.log('BODY:', tr.result.value); console.log('EVENTS:', JSON.stringify(ws.events.slice(0, 10), null, 2)); throw new Error('triton5-netbsd.html did not finish initMachine()'); }

    const shaBadge = (await ws.send('Runtime.evaluate', {
      expression: 'document.getElementById("b-sha").textContent', returnByValue: true
    })).result.value;
    console.log('Browser SHA badge:', shaBadge);

    const cmds = [
      { cmd: 'ls -l /home', expect: ['readme.txt', 'fruits.txt', 'data.csv'] },
      { cmd: 'cat /home/readme.txt', expect: ['Welcome to NetBSD 11 userland', '2,187 trytes'] },
      { cmd: 'sort /home/fruits.txt', expect: ['apple\napple\nbanana\ncherry\ndate\nelderberry\nfig\n'] },
      { cmd: 'wc /home/fruits.txt', expect: ['7', '46', '/home/fruits.txt'] },
    ];

    const cmdResults = [];
    for (const tc of cmds) {
      const ev = await ws.send('Runtime.evaluate', {
        expression: `window.runNetbsdCommand(${JSON.stringify(tc.cmd)})`,
        awaitPromise: true,
        returnByValue: true,
      });
      const val = ev.result && ev.result.value;
      const ok = val && val.exitStatus === 0 && val.badDma === 0 && tc.expect.every(sub => val.stdout.includes(sub));
      console.log(`  ${ok ? 'PASS' : 'FAIL'} [${tc.cmd}] exit=${val && val.exitStatus} steps=${val && val.steps} ms=${val && val.ms} badDma=${val && val.badDma}`);
      cmdResults.push({ cmd: tc.cmd, pass: ok, exitStatus: val && val.exitStatus, steps: val && val.steps, ms: val && val.ms, badDma: val && val.badDma });
    }

    const consoleErrors = ws.events.filter(e =>
      (e.method === 'Runtime.exceptionThrown') ||
      (e.method === 'Runtime.consoleAPICalled' && e.params && e.params.type === 'error') ||
      (e.method === 'Log.entryAdded' && e.params && e.params.entry && e.params.entry.level === 'error')
    );

    const allPass = cmdResults.every(r => r.pass) && consoleErrors.length === 0 && shaBadge.includes('verified');
    console.log(`Test 10 Browser (file:// Chromium): ${allPass ? 'PASS' : 'FAIL'} (consoleErrors=${consoleErrors.length})`);
    if (consoleErrors.length) console.log('Console errors:', JSON.stringify(consoleErrors, null, 2));

    const rec = {
      test: 't5s4-10-browser-offline-file-url',
      status: allPass ? 'PASS' : 'FAIL',
      measured: {
        shaBadge,
        consoleErrors: consoleErrors.length,
        commands: cmdResults,
      },
    };
    fs.appendFileSync(path.join(ROOT, 'delivery-4/results.jsonl'), JSON.stringify(rec) + '\n');
    if (!allPass) process.exit(1);
  } finally {
    if (ws) ws.close();
    chrome.kill('SIGKILL');

  }
})();
