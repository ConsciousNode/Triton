'use strict';

/**
 * Triton 5.0 Host File Bridge MMIO+DMA Device (`kernel/file-bridge.js`)
 * ConsciousNode SoftWorks — MIT License
 *
 * The ONLY machine extension for Stage 4 (never modifies `triton5.html`).
 * Attaches to Supervisor-only I/O ports 100..106 on a TritonJS/TritonWASM instance.
 *
 * Strict DMA lane rule:
 *   The host touches guest RAM ONLY at the physical DMA addresses explicitly
 *   named in FB_ARG1 / FB_ARG2 during a guest-initiated FB_CMD request.
 *   The host never executes any guest program logic — it stores files only.
 */

const FB_PORT_CMD  = 100;
const FB_PORT_ARG0 = 101;
const FB_PORT_ARG1 = 102;
const FB_PORT_ARG2 = 103;
const FB_PORT_ARG3 = 104;
const FB_PORT_RET  = 105;
const FB_PORT_ERR  = 106;

// NetBSD errno constants
const ENOENT    = 2;
const EBADF     = 9;
const EACCES    = 13;
const EEXIST    = 17;
const ENOTDIR   = 20;
const EISDIR    = 21;
const EINVAL    = 22;
const ENOSPC    = 28;
const ENOTEMPTY = 66;
const ENOSYS    = 78;

// NetBSD open flags
const O_RDONLY = 0x0000;
const O_WRONLY = 0x0001;
const O_RDWR   = 0x0002;
const O_ACCMODE = 0x0003;
const O_CREAT  = 0x0200;
const O_TRUNC  = 0x0400;
const O_EXCL   = 0x0800;
const O_APPEND = 0x0008;

// File mode bits
const S_IFMT  = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;
const S_IFCHR = 0o020000;

class InMemoryFS {
  constructor() {
    this.nextIno = 2;
    this.fixedMtime = 1700000000; // Deterministic mtime for reproducible ls -l
    this.nodes = new Map();
    this.root = this._makeDir(1, 0o755);
    this.cwd = '/';
  }

  _makeDir(ino, mode) {
    const node = {
      ino: ino || this.nextIno++,
      type: 'dir',
      mode: S_IFDIR | (mode & 0o7777),
      nlink: 2,
      uid: 0, gid: 0,
      mtime: this.fixedMtime,
      entries: new Map()
    };
    this.nodes.set(node.ino, node);
    return node;
  }

  _makeFile(data, mode = 0o644) {
    const bytes = data instanceof Uint8Array ? new Uint8Array(data)
      : (typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data || 0));
    const node = {
      ino: this.nextIno++,
      type: 'file',
      mode: S_IFREG | (mode & 0o7777),
      nlink: 1,
      uid: 0, gid: 0,
      mtime: this.fixedMtime,
      data: bytes
    };
    this.nodes.set(node.ino, node);
    return node;
  }

  _makeSymlink(target) {
    const node = {
      ino: this.nextIno++,
      type: 'symlink',
      mode: S_IFLNK | 0o777,
      nlink: 1,
      uid: 0, gid: 0,
      mtime: this.fixedMtime,
      target: String(target)
    };
    this.nodes.set(node.ino, node);
    return node;
  }

  normalize(p) {
    if (!p) return this.cwd;
    const raw = p.startsWith('/') ? p : (this.cwd === '/' ? '/' + p : this.cwd + '/' + p);
    const parts = raw.split('/').filter(Boolean);
    const stack = [];
    for (const part of parts) {
      if (part === '.') continue;
      if (part === '..') { if (stack.length > 0) stack.pop(); }
      else stack.push(part);
    }
    return '/' + stack.join('/');
  }

  resolve(p, followLast = true, depth = 0) {
    if (depth > 16) return null;
    const norm = this.normalize(p);
    if (norm === '/') return { node: this.root, parent: this.root, name: '', path: '/' };
    const parts = norm.slice(1).split('/');
    let cur = this.root;
    for (let i = 0; i < parts.length; i++) {
      if (cur.type !== 'dir') return null;
      const name = parts[i];
      const child = cur.entries.get(name);
      if (!child) {
        if (i === parts.length - 1) return { node: null, parent: cur, name, path: norm };
        return null;
      }
      if (child.type === 'symlink' && (i < parts.length - 1 || followLast)) {
        const rest = parts.slice(i + 1).join('/');
        const base = '/' + parts.slice(0, i).join('/');
        const nextPath = child.target.startsWith('/') ? child.target : (base === '/' ? '/' + child.target : base + '/' + child.target);
        return this.resolve(rest ? nextPath + '/' + rest : nextPath, followLast, depth + 1);
      }
      if (i === parts.length - 1) return { node: child, parent: cur, name, path: norm };
      cur = child;
    }
    return null;
  }

  mkdirp(dirPath, mode = 0o755) {
    const norm = this.normalize(dirPath);
    const parts = norm.slice(1).split('/').filter(Boolean);
    let cur = this.root;
    for (const part of parts) {
      let next = cur.entries.get(part);
      if (!next) {
        next = this._makeDir(null, mode);
        cur.entries.set(part, next);
        cur.nlink++;
      }
      cur = next;
    }
    return cur;
  }

  addFile(filePath, content, mode = 0o644) {
    const norm = this.normalize(filePath);
    const idx = norm.lastIndexOf('/');
    const dir = idx <= 0 ? '/' : norm.slice(0, idx);
    const base = norm.slice(idx + 1);
    const parent = this.mkdirp(dir);
    const node = this._makeFile(content, mode);
    parent.entries.set(base, node);
    return node;
  }
}

class HostFileBridge {
  constructor(fsTree, options = {}) {
    this.fs = fsTree || new InMemoryFS();
    this.stdout = [];
    this.stderr = [];
    this.stdin = options.stdin ? (options.stdin instanceof Uint8Array ? options.stdin : new TextEncoder().encode(options.stdin)) : new Uint8Array(0);
    this.stdinPos = 0;
    this.argv = options.argv || ['/bin/echo'];
    this.envp = options.envp || ['PATH=/bin:/usr/bin', 'HOME=/', 'LC_ALL=C'];
    this.exitStatus = null;
    this.exitSignal = 0;

    // Open file descriptors (0=stdin, 1=stdout, 2=stderr, 3+=files/dirs)
    this.fds = new Map();
    this.fds.set(0, { kind: 'stdin', flags: O_RDONLY, pos: 0 });
    this.fds.set(1, { kind: 'stdout', flags: O_WRONLY, pos: 0 });
    this.fds.set(2, { kind: 'stderr', flags: O_WRONLY, pos: 0 });
    this.nextFd = 3;

    // MMIO registers
    this.arg0 = 0;
    this.arg1 = 0;
    this.arg2 = 0;
    this.arg3 = 0;
    this.ret = 0;
    this.err = 0;

    // Audit log of every DMA read/write window touched in guest RAM
    this.dmaLog = [];
  }

  getStdoutString() {
    return new TextDecoder().decode(new Uint8Array(this.stdout));
  }
  getStderrString() {
    return new TextDecoder().decode(new Uint8Array(this.stderr));
  }

  _dmaReadBytes(cpu, physAddr, len) {
    if (physAddr < 0 || physAddr + len > cpu.mem.length) return null;
    this.dmaLog.push({ op: 'R', addr: physAddr, len });
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) out[i] = cpu.mem[physAddr + i] & 0xFF;
    return out;
  }

  _dmaReadCString(cpu, physAddr, maxLen = 1024) {
    if (physAddr < 0 || physAddr >= cpu.mem.length) return null;
    const bytes = [];
    for (let i = 0; i < maxLen && physAddr + i < cpu.mem.length; i++) {
      const b = cpu.mem[physAddr + i] & 0xFF;
      if (b === 0) {
        this.dmaLog.push({ op: 'R', addr: physAddr, len: i + 1 });
        return new TextDecoder().decode(new Uint8Array(bytes));
      }
      bytes.push(b);
    }
    this.dmaLog.push({ op: 'R', addr: physAddr, len: bytes.length });
    return new TextDecoder().decode(new Uint8Array(bytes));
  }

  _dmaWriteBytes(cpu, physAddr, bytes) {
    if (physAddr < 0 || physAddr + bytes.length > cpu.mem.length) return false;
    this.dmaLog.push({ op: 'W', addr: physAddr, len: bytes.length });
    for (let i = 0; i < bytes.length; i++) {
      cpu.mem[physAddr + i] = bytes[i] & 0xFF;
    }
    return true;
  }

  // Pack 64-byte bridge stat record (LE uint32/uint64 fields for kernel to fill NetBSD struct stat)
  _packStat(node) {
    const b = new Uint8Array(64);
    const dv = new DataView(b.buffer);
    dv.setUint32(0, 1, true); // st_dev
    dv.setUint32(4, node.mode >>> 0, true); // st_mode
    dv.setUint32(8, node.ino >>> 0, true); // st_ino (lo)
    dv.setUint32(12, 0, true); // st_ino (hi)
    dv.setUint32(16, node.nlink >>> 0, true); // st_nlink
    dv.setUint32(20, node.uid >>> 0, true); // st_uid
    dv.setUint32(24, node.gid >>> 0, true); // st_gid
    const sz = node.type === 'file' ? node.data.length : (node.type === 'symlink' ? node.target.length : 512);
    dv.setUint32(28, sz >>> 0, true); // st_size (lo)
    dv.setUint32(32, 0, true); // st_size (hi)
    dv.setUint32(36, node.mtime >>> 0, true); // st_mtime (lo)
    dv.setUint32(40, 0, true); // st_mtime (hi)
    dv.setUint32(44, 2187, true); // st_blksize (Triton 5 page size!)
    dv.setUint32(48, Math.ceil(sz / 512) >>> 0, true); // st_blocks
    return b;
  }

  _fail(errno) {
    this.ret = -1;
    this.err = errno;
  }
  _ok(val) {
    this.ret = val;
    this.err = 0;
  }

  _execCmd(cpu, cmd) {
    this.err = 0;
    this.ret = 0;
    switch (cmd) {
      case 1: { // OPEN(arg0=flags, arg1=path_dma, arg2=mode)
        const flags = this.arg0;
        const p = this._dmaReadCString(cpu, this.arg1);
        const mode = this.arg2 || 0o644;
        if (p === null) return this._fail(EINVAL);
        const r = this.fs.resolve(p, true);
        if (!r) return this._fail(ENOENT);
        let node = r.node;
        if (!node) {
          if (!(flags & O_CREAT)) return this._fail(ENOENT);
          node = this.fs._makeFile(new Uint8Array(0), mode);
          r.parent.entries.set(r.name, node);
        } else {
          if ((flags & O_CREAT) && (flags & O_EXCL)) return this._fail(EEXIST);
          if ((flags & O_TRUNC) && node.type === 'file') {
            node.data = new Uint8Array(0);
          }
        }
        const fd = this.nextFd++;
        const pos = (flags & O_APPEND) && node.type === 'file' ? node.data.length : 0;
        this.fds.set(fd, { kind: 'node', node, path: r.path, flags, pos, dirIdx: 0 });
        return this._ok(fd);
      }
      case 2: { // CLOSE(arg0=fd)
        const fd = this.arg0;
        if (!this.fds.has(fd)) return this._fail(EBADF);
        if (fd >= 3) this.fds.delete(fd);
        return this._ok(0);
      }
      case 3: { // READ(arg0=fd, arg1=buf_dma, arg2=len)
        const fd = this.arg0, dma = this.arg1, len = this.arg2;
        const entry = this.fds.get(fd);
        if (!entry) return this._fail(EBADF);
        if (entry.kind === 'stdin') {
          const avail = Math.max(0, this.stdin.length - this.stdinPos);
          const n = Math.min(len, avail);
          if (n > 0) {
            this._dmaWriteBytes(cpu, dma, this.stdin.subarray(this.stdinPos, this.stdinPos + n));
            this.stdinPos += n;
          }
          return this._ok(n);
        }
        if (entry.kind !== 'node') return this._fail(EBADF);
        if (entry.node.type === 'dir') return this._fail(EISDIR);
        const avail = Math.max(0, entry.node.data.length - entry.pos);
        const n = Math.min(len, avail);
        if (n > 0) {
          this._dmaWriteBytes(cpu, dma, entry.node.data.subarray(entry.pos, entry.pos + n));
          entry.pos += n;
        }
        return this._ok(n);
      }
      case 4: { // WRITE(arg0=fd, arg1=buf_dma, arg2=len)
        const fd = this.arg0, dma = this.arg1, len = this.arg2;
        const entry = this.fds.get(fd);
        if (!entry) return this._fail(EBADF);
        const bytes = this._dmaReadBytes(cpu, dma, len);
        if (!bytes) return this._fail(EINVAL);
        if (entry.kind === 'stdout') {
          for (let i = 0; i < bytes.length; i++) this.stdout.push(bytes[i]);
          return this._ok(bytes.length);
        }
        if (entry.kind === 'stderr') {
          for (let i = 0; i < bytes.length; i++) this.stderr.push(bytes[i]);
          return this._ok(bytes.length);
        }
        if (entry.kind !== 'node' || entry.node.type !== 'file') return this._fail(EBADF);
        const end = entry.pos + bytes.length;
        if (end > entry.node.data.length) {
          const grown = new Uint8Array(end);
          grown.set(entry.node.data, 0);
          entry.node.data = grown;
        }
        entry.node.data.set(bytes, entry.pos);
        entry.pos = end;
        return this._ok(bytes.length);
      }
      case 5: { // LSEEK(arg0=fd, arg1=offset, arg2=whence)
        const entry = this.fds.get(this.arg0);
        if (!entry || entry.kind !== 'node') return this._fail(EBADF);
        const off = this.arg1;
        const whence = this.arg2;
        const size = entry.node.type === 'file' ? entry.node.data.length : 0;
        let next = entry.pos;
        if (whence === 0) next = off;
        else if (whence === 1) next = entry.pos + off;
        else if (whence === 2) next = size + off;
        else return this._fail(EINVAL);
        if (next < 0) return this._fail(EINVAL);
        entry.pos = next;
        return this._ok(next);
      }
      case 6: { // STAT(arg0=follow, arg1=path_dma, arg2=stat_dma)
        const p = this._dmaReadCString(cpu, this.arg1);
        if (p === null) return this._fail(EINVAL);
        const r = this.fs.resolve(p, !!this.arg0);
        if (!r || !r.node) return this._fail(ENOENT);
        this._dmaWriteBytes(cpu, this.arg2, this._packStat(r.node));
        return this._ok(0);
      }
      case 7: { // FSTAT(arg0=fd, arg1=stat_dma)
        const entry = this.fds.get(this.arg0);
        if (!entry) return this._fail(EBADF);
        if (entry.kind === 'stdin' || entry.kind === 'stdout' || entry.kind === 'stderr') {
          const fake = { ino: this.arg0 + 1, type: 'chr', mode: S_IFCHR | 0o666, nlink: 1, uid: 0, gid: 0, mtime: this.fs.fixedMtime, data: new Uint8Array(0) };
          this._dmaWriteBytes(cpu, this.arg1, this._packStat(fake));
          return this._ok(0);
        }
        this._dmaWriteBytes(cpu, this.arg1, this._packStat(entry.node));
        return this._ok(0);
      }
      case 8: { // GETDENTS(arg0=fd, arg1=buf_dma, arg2=len)
        const entry = this.fds.get(this.arg0);
        if (!entry || entry.kind !== 'node' || entry.node.type !== 'dir') return this._fail(ENOTDIR);
        const names = ['.', '..', ...Array.from(entry.node.entries.keys()).sort()];
        const out = [];
        while (entry.dirIdx < names.length) {
          const nm = names[entry.dirIdx];
          const target = nm === '.' ? entry.node : (nm === '..' ? entry.node : entry.node.entries.get(nm));
          const nbytes = new TextEncoder().encode(nm);
          // NetBSD struct dirent (32-bit): uint64 d_fileno (8), uint16 d_reclen (2), uint16 d_namlen (2), uint8 d_type (1), char d_name[...] aligned to 8
          const reclen = ((13 + nbytes.length + 1 + 7) & ~7);
          if (out.length + reclen > this.arg2) break;
          const rec = new Uint8Array(reclen);
          const dv = new DataView(rec.buffer);
          dv.setUint32(0, target.ino >>> 0, true);
          dv.setUint32(4, 0, true);
          dv.setUint16(8, reclen, true);
          dv.setUint16(10, nbytes.length, true);
          rec[12] = target.type === 'dir' ? 4 : (target.type === 'symlink' ? 10 : 8);
          rec.set(nbytes, 13);
          for (let k = 0; k < reclen; k++) out.push(rec[k]);
          entry.dirIdx++;
        }
        if (out.length > 0) this._dmaWriteBytes(cpu, this.arg1, new Uint8Array(out));
        return this._ok(out.length);
      }
      case 9: { // MKDIR(arg0=mode, arg1=path_dma)
        const p = this._dmaReadCString(cpu, this.arg1);
        const r = this.fs.resolve(p, false);
        if (!r) return this._fail(ENOENT);
        if (r.node) return this._fail(EEXIST);
        const d = this.fs._makeDir(null, this.arg0 || 0o755);
        r.parent.entries.set(r.name, d);
        r.parent.nlink++;
        return this._ok(0);
      }
      case 10: { // RMDIR(arg1=path_dma)
        const p = this._dmaReadCString(cpu, this.arg1);
        const r = this.fs.resolve(p, false);
        if (!r || !r.node) return this._fail(ENOENT);
        if (r.node.type !== 'dir') return this._fail(ENOTDIR);
        if (r.node.entries.size > 0) return this._fail(ENOTEMPTY);
        r.parent.entries.delete(r.name);
        return this._ok(0);
      }
      case 11: { // UNLINK(arg1=path_dma)
        const p = this._dmaReadCString(cpu, this.arg1);
        const r = this.fs.resolve(p, false);
        if (!r || !r.node) return this._fail(ENOENT);
        if (r.node.type === 'dir') return this._fail(EISDIR);
        r.parent.entries.delete(r.name);
        return this._ok(0);
      }
      case 12: { // RENAME(arg1=from_dma, arg2=to_dma)
        const p1 = this._dmaReadCString(cpu, this.arg1);
        const p2 = this._dmaReadCString(cpu, this.arg2);
        const r1 = this.fs.resolve(p1, false);
        const r2 = this.fs.resolve(p2, false);
        if (!r1 || !r1.node || !r2) return this._fail(ENOENT);
        r2.parent.entries.set(r2.name, r1.node);
        r1.parent.entries.delete(r1.name);
        return this._ok(0);
      }
      case 13: { // CHDIR(arg1=path_dma)
        const p = this._dmaReadCString(cpu, this.arg1);
        const r = this.fs.resolve(p, true);
        if (!r || !r.node) return this._fail(ENOENT);
        if (r.node.type !== 'dir') return this._fail(ENOTDIR);
        this.fs.cwd = r.path;
        return this._ok(0);
      }
      case 14: { // GETCWD(arg1=buf_dma, arg2=len)
        const bytes = new TextEncoder().encode(this.fs.cwd + '\0');
        if (bytes.length > this.arg2) return this._fail(EINVAL);
        this._dmaWriteBytes(cpu, this.arg1, bytes);
        return this._ok(bytes.length);
      }
      case 15: { // CHMOD(arg0=mode, arg1=path_dma)
        const p = this._dmaReadCString(cpu, this.arg1);
        const r = this.fs.resolve(p, true);
        if (!r || !r.node) return this._fail(ENOENT);
        r.node.mode = (r.node.mode & S_IFMT) | (this.arg0 & 0o7777);
        return this._ok(0);
      }
      case 16: { // FTRUNCATE(arg0=fd, arg1=len)
        const entry = this.fds.get(this.arg0);
        if (!entry || entry.kind !== 'node' || entry.node.type !== 'file') return this._fail(EBADF);
        const nlen = Math.max(0, this.arg1);
        const next = new Uint8Array(nlen);
        next.set(entry.node.data.subarray(0, Math.min(nlen, entry.node.data.length)), 0);
        entry.node.data = next;
        return this._ok(0);
      }
      case 17: { // FCHDIR(arg0=fd)
        const ent = this.fds.get(this.arg0);
        if (!ent || !ent.node || ent.node.type !== 'dir') return this._fail(EBADF);
        this.fs.cwd = ent.path || '/';
        return this._ok(0);
      }
      case 20: { // LOAD_CMDLINE(arg1=buf_dma, arg2=len) -> packed [argc(4), envc(4), argv0\0..., envp0\0...]
        const parts = [];
        const hdr = new Uint8Array(8);
        const dv = new DataView(hdr.buffer);
        dv.setUint32(0, this.argv.length, true);
        dv.setUint32(4, this.envp.length, true);
        parts.push(hdr);
        const enc = new TextEncoder();
        for (const s of this.argv) parts.push(enc.encode(s + '\0'));
        for (const s of this.envp) parts.push(enc.encode(s + '\0'));
        const total = parts.reduce((a, b) => a + b.length, 0);
        if (total > this.arg2) return this._fail(EINVAL);
        const blob = new Uint8Array(total);
        let off = 0;
        for (const p of parts) { blob.set(p, off); off += p.length; }
        this._dmaWriteBytes(cpu, this.arg1, blob);
        return this._ok(total);
      }
      case 21: { // EXIT_REPORT(arg0=status, arg1=signal)
        this.exitStatus = this.arg0;
        this.exitSignal = this.arg1;
        return this._ok(0);
      }
      default:
        return this._fail(ENOSYS);
    }
  }

  attach(cpu) {
    const self = this;
    const isWasm = typeof cpu.handlePortIn !== 'function' && typeof cpu._devPortInT3 === 'function';
    const inName = isWasm ? '_devPortInT3' : 'handlePortIn';
    const outName = isWasm ? '_devPortOutT3' : 'handlePortOut';
    const origIn = cpu[inName].bind(cpu);
    const origOut = cpu[outName].bind(cpu);
    cpu[inName] = function(rd, port) {
      if (port === FB_PORT_RET) {
        cpu.setWordNum(rd, self.ret);
        cpu.sf = self.ret > 0 ? 1 : (self.ret < 0 ? -1 : 0); cpu.cf = 0; cpu.of = 0;
        return;
      }
      if (port === FB_PORT_ERR) {
        cpu.setWordNum(rd, self.err);
        cpu.sf = self.err > 0 ? 1 : (self.err < 0 ? -1 : 0); cpu.cf = 0; cpu.of = 0;
        return;
      }
      return origIn(rd, port);
    };
    cpu[outName] = function(rd, port) {
      const val = cpu.getWordNum(rd);
      if (port === FB_PORT_ARG0) { self.arg0 = val; return; }
      if (port === FB_PORT_ARG1) { self.arg1 = val; return; }
      if (port === FB_PORT_ARG2) { self.arg2 = val; return; }
      if (port === FB_PORT_ARG3) { self.arg3 = val; return; }
      if (port === FB_PORT_CMD)  { self._execCmd(cpu, val); return; }
      return origOut(rd, port);
    };
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    InMemoryFS, HostFileBridge,
    FB_PORT_CMD, FB_PORT_ARG0, FB_PORT_ARG1, FB_PORT_ARG2, FB_PORT_ARG3, FB_PORT_RET, FB_PORT_ERR
  };
}
