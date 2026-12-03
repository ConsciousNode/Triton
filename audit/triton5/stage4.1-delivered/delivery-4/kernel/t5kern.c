/*
 * Triton 5.0 Stand-In Kernel (`t5kern` — `kernel/t5kern.c`)
 * ConsciousNode SoftWorks — MIT License
 *
 * Scaffolding kernel for Stage 4 before NetBSD's own kernel is ported:
 *   - Runs in Supervisor mode from reset, configures balanced-3^7 (2,187-tryte)
 *     2-level centred hardware page tables (SPR_PTBR, SPR_PG_EN = 1).
 *   - Loads a statically linked NetBSD ELF32 (EM_TRITON5) executable via the
 *     Host File Bridge MMIO+DMA device.
 *   - Sets up user VA space (PT_LOAD, PT_TLS + SPR_TLS, zeroed mmap heap,
 *     user C stack + hw shadow stack) and builds NetBSD's ELF initial stack
 *     (argc, argv, envp, Aux32Info with AT_PAGESZ=2187, and struct ps_strings).
 *   - Drops to User mode and dispatches NetBSD's real syscalls by real
 *     syscalls.master numbers and NetBSD 11 struct layouts, validating all
 *     user pointers (EFAULT on bad pointers; SIGSEGV/SIGILL/SIGFPE on faults).
 */

#include <stdint.h>
#include <stddef.h>
#include <sys/syscall.h>
#include <sys/errno.h>
#include <sys/stat.h>
#include <sys/exec_elf.h>
#include <sys/exec.h>
#include <sys/sysctl.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/time.h>
#include <sys/uio.h>
#include <sys/fcntl.h>
#include <sys/termios.h>
#include <sys/statvfs.h>

/* Assembly primitives in t5kern_entry.S */
extern void k_enter_user(int entry_mach, int user_csp, int user_hwsp, int ps_strings);
extern int  k_fb_cmd(int cmd, int a0, int a1, int a2, int a3, int *err_out);
extern int  k_read_tryte_phys(int phys_addr);
extern void k_write_tryte_phys(int phys_addr, int val);
extern void k_write_word_phys(int phys_addr, int word_val);
extern void k_set_ptbr_and_enable_paging(int ptbr_phys);
extern void k_tlb_flush(void);
extern void k_set_tls(int tls_caddr);
extern void k_halt(void);
extern void k_bfill_phys(int phys_addr, int val, int count);
extern void k_bcopy_phys(int dst_phys, int src_phys, int count);
extern void k_unpack_code_phys(int dst_phys, int src_phys, int n_trytes);

/* Balanced-3^7 hardware geometry */
#define K_PAGE_SIZE   2187
#define K_PAGE_BIAS   1093
#define K_L1_WIDTH    729
#define K_L1_HALF     364

/* PTE flags (ISA-5.md §1.2) */
#define PTE_V   1
#define PTE_R   2
#define PTE_W   4
#define PTE_X   8
#define PTE_U   16
#define PTE_A   32
#define PTE_D   64

/* Physical frame layout (RAM = 12,500,000 trytes = 5,715 frames) */
#define KERN_FIRST_FRAME  5000
#define KERN_LAST_FRAME   5700
#define PT_L0_FRAME       5200
#define PT_L1_FIRST_FRAME 5201
#define PT_L1_MAX_FRAMES  64
#define DMA_FIRST_FRAME   5300   /* 64 KB DMA scratch window = 30 frames */
#define DMA_PHYS_BASE     (DMA_FIRST_FRAME * K_PAGE_SIZE - K_PAGE_BIAS)
#define DMA_C_BASE        (DMA_FIRST_FRAME * K_PAGE_SIZE)
#define DMA_BUF_SIZE      (24 * K_PAGE_SIZE) /* 52,488 bytes */

/* User VA layout */
#define USER_MAX_VPN      4950
#define USER_STACK_TOP    (4800 * K_PAGE_SIZE) /* 10,497,600 C-space */
#define USER_STACK_PAGES  256
#define USER_HWSP_FRAME   4850 /* 4850..4880 for hw shadow stack */

/* Host File Bridge commands */
#define FB_OPEN         1
#define FB_CLOSE        2
#define FB_READ         3
#define FB_WRITE        4
#define FB_LSEEK        5
#define FB_STAT         6
#define FB_FSTAT        7
#define FB_GETDENTS     8
#define FB_MKDIR        9
#define FB_RMDIR        10
#define FB_UNLINK       11
#define FB_RENAME       12
#define FB_CHDIR        13
#define FB_GETCWD       14
#define FB_CHMOD        15
#define FB_FTRUNCATE    16
#define FB_FCHDIR       17
#define FB_LOAD_CMDLINE 20
#define FB_EXIT_REPORT  21

/* Trapframe matching t5kern_entry.S */
typedef struct {
  int32_t r[9];
  int32_t epc;
  int32_t esp;
  int32_t esr;
  int32_t ecause;
  int32_t eaddr;
  int32_t pf_cause;
  int32_t vec;
} trapframe_t;

/* Kernel page-table bookkeeping */
static uint8_t  g_frame_used[USER_MAX_VPN + 1];
static uint32_t g_pte_mirror[USER_MAX_VPN + 1]; /* tracks mapped user VPN -> ppn*512+flags */
static int      g_l1_alloc_next = 0;
static int      g_paging_on = 0;
static int      g_l0_l1ppn[16]; /* L0 indices 0..15 cover VPN 0..5831 */
static uint32_t g_brk_cur = 0;
static uint32_t g_brk_min = 0;
static uint32_t g_mmap_next = 0;
static uint32_t g_umask = 022;
static uint32_t g_tls_base = 0;
static uint32_t g_sigmask[4];

static void k_memset(void *dst, int v, size_t n) {
  unsigned char *p = (unsigned char *)dst;
  for (size_t i = 0; i < n; i++) p[i] = (unsigned char)v;
}
static void k_memcpy(void *dst, const void *src, size_t n) {
  unsigned char *d = (unsigned char *)dst;
  const unsigned char *s = (const unsigned char *)src;
  for (size_t i = 0; i < n; i++) d[i] = s[i];
}
static size_t k_strlen(const char *s) {
  size_t n = 0;
  while (s[n]) n++;
  return n;
}

static int alloc_user_frame(void) {
  for (int f = 1; f < USER_MAX_VPN; f++) {
    if (!g_frame_used[f]) {
      g_frame_used[f] = 1;
      if (!g_paging_on) {
        int base = f * K_PAGE_SIZE - K_PAGE_BIAS;
        k_bfill_phys(base, 0, K_PAGE_SIZE);
      }
      return f;
    }
  }
  return -1;
}

static void zero_mapped_vpn(int vpn) {
  k_tlb_flush();
  k_bfill_phys(vpn * K_PAGE_SIZE - K_PAGE_BIAS, 0, K_PAGE_SIZE);
}

/* Map a balanced-3^7 page: vpn >= 1 -> ppn >= 1 with flags (V|R|W|X|U) */
static void map_page(int vpn, int ppn, int flags) {
  /* Split vpn into L0 and L1 balanced-6-trit indices (vpn >= 0 here) */
  int l1_rem = vpn % K_L1_WIDTH;
  if (l1_rem > K_L1_HALF) l1_rem -= K_L1_WIDTH;
  int l0_idx = (vpn - l1_rem) / K_L1_WIDTH;
  int l1_idx = l1_rem;

  int l0_base = PT_L0_FRAME * K_PAGE_SIZE; /* middle entry of L0 frame */
  int l1_ppn = g_l0_l1ppn[l0_idx];
  if (l1_ppn == 0) {
    l1_ppn = PT_L1_FIRST_FRAME + g_l1_alloc_next++;
    int fbase = l1_ppn * K_PAGE_SIZE - K_PAGE_BIAS;
    k_bfill_phys(fbase, 0, K_PAGE_SIZE);
    g_l0_l1ppn[l0_idx] = l1_ppn;
    /* Write PDE at l0_base + l0_idx * 3 */
    k_write_word_phys(l0_base + l0_idx * 3 - 1, l1_ppn * 512 + PTE_V);
  }
  int l1_base = l1_ppn * K_PAGE_SIZE;
  uint32_t pte = (uint32_t)(ppn * 512 + flags);
  k_write_word_phys(l1_base + l1_idx * 3 - 1, (int)pte);
  if (vpn >= 1 && vpn <= USER_MAX_VPN) {
    g_pte_mirror[vpn] = pte;
  }
}

static void unmap_page(int vpn) {
  if (vpn < 1 || vpn > USER_MAX_VPN) return;
  if (g_pte_mirror[vpn] == 0) return;
  int l1_rem = vpn % K_L1_WIDTH;
  if (l1_rem > K_L1_HALF) l1_rem -= K_L1_WIDTH;
  int l0_idx = (vpn - l1_rem) / K_L1_WIDTH;
  int l1_idx = l1_rem;
  int l1_ppn = g_l0_l1ppn[l0_idx];
  if (l1_ppn) {
    k_write_word_phys(l1_ppn * K_PAGE_SIZE + l1_idx * 3 - 1, 0);
  }
  int ppn = (int)(g_pte_mirror[vpn] >> 9);
  if (ppn >= 1 && ppn <= USER_MAX_VPN) g_frame_used[ppn] = 0;
  g_pte_mirror[vpn] = 0;
}

/* Validate that user C-space range [caddr, caddr+len) is mapped with U=1 (and W=1 if need_write) */
static int user_range_ok(uint32_t caddr, uint32_t len, int need_write) {
  if (len == 0) return 1;
  if (caddr < K_PAGE_SIZE) return 0; /* NULL / page 0 is always invalid */
  if (caddr + len < caddr) return 0; /* overflow */
  uint32_t end = caddr + len - 1;
  uint32_t vpn_start = caddr / K_PAGE_SIZE;
  uint32_t vpn_end = end / K_PAGE_SIZE;
  if (vpn_end > USER_MAX_VPN) return 0; /* kernel / out-of-range */
  for (uint32_t v = vpn_start; v <= vpn_end; v++) {
    uint32_t pte = g_pte_mirror[v];
    if (!(pte & PTE_V) || !(pte & PTE_U)) return 0;
    if (need_write && !(pte & PTE_W)) return 0;
  }
  return 1;
}

static int copyin(void *kdst, uint32_t uaddr, size_t len) {
  if (!user_range_ok(uaddr, (uint32_t)len, 0)) return EFAULT;
  k_memcpy(kdst, (const void *)(uintptr_t)uaddr, len);
  return 0;
}

static int copyout(const void *ksrc, uint32_t uaddr, size_t len) {
  if (!user_range_ok(uaddr, (uint32_t)len, 1)) return EFAULT;
  k_memcpy((void *)(uintptr_t)uaddr, ksrc, len);
  return 0;
}

static int copyinstr(char *kdst, uint32_t uaddr, size_t maxlen) {
  if (uaddr < K_PAGE_SIZE) return EFAULT;
  for (size_t i = 0; i < maxlen; i++) {
    if (!user_range_ok(uaddr + (uint32_t)i, 1, 0)) return EFAULT;
    char c = *(const char *)(uintptr_t)(uaddr + i);
    kdst[i] = c;
    if (c == '\0') return 0;
  }
  kdst[maxlen - 1] = '\0';
  return ENAMETOOLONG;
}

static uint32_t rd_u32_le(const uint8_t *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static void wr_u32_user(uint32_t uaddr, uint32_t val) {
  uint8_t *p = (uint8_t *)(uintptr_t)uaddr;
  p[0] = (uint8_t)(val & 0xFF);
  p[1] = (uint8_t)((val >> 8) & 0xFF);
  p[2] = (uint8_t)((val >> 16) & 0xFF);
  p[3] = (uint8_t)((val >> 24) & 0xFF);
}

/* Convert 64-byte Host File Bridge stat record into authentic NetBSD 11 struct stat */
static void unpack_netbsd_stat(const uint8_t *b, struct stat *st) {
  k_memset(st, 0, sizeof(*st));
  st->st_dev = (dev_t)rd_u32_le(b + 0);
  st->st_mode = (mode_t)rd_u32_le(b + 4);
  st->st_ino = (ino_t)rd_u32_le(b + 8);
  st->st_nlink = (nlink_t)rd_u32_le(b + 16);
  st->st_uid = (uid_t)rd_u32_le(b + 20);
  st->st_gid = (gid_t)rd_u32_le(b + 24);
  st->st_size = (off_t)rd_u32_le(b + 28);
  uint32_t mt = rd_u32_le(b + 36);
  st->st_atim.tv_sec = (time_t)mt;
  st->st_mtim.tv_sec = (time_t)mt;
  st->st_ctim.tv_sec = (time_t)mt;
  st->st_birthtim.tv_sec = (time_t)mt;
  st->st_blksize = (blksize_t)rd_u32_le(b + 44);
  st->st_blocks = (blkcnt_t)rd_u32_le(b + 48);
}

static void kill_user(int status, int sig) {
  int err = 0;
  k_fb_cmd(FB_EXIT_REPORT, status, sig, 0, 0, &err);
  k_halt();
}

/* Read Nth stack argument (idx=0 is arg3 at [user_csp + 0]) */
static int read_stack_arg(trapframe_t *tf, int idx, uint32_t *out) {
  uint32_t addr = (uint32_t)tf->r[8] + (uint32_t)(idx * 4);
  return copyin(out, addr, 4);
}

/* =========================================================================
 * NetBSD 11 System Call Dispatcher (real numbers from sys/kern/syscalls.master)
 * ========================================================================= */
void t5kern_trap_c(trapframe_t *tf) {
  if (tf->vec != 6) {
    /* Hardware fault from User mode: map to POSIX signal */
    int sig = 11; /* SIGSEGV */
    if (tf->vec == 1 || tf->vec == 2) sig = 4; /* SIGILL */
    else if (tf->vec == 5) sig = 8;            /* SIGFPE */
    kill_user(128 + sig, sig);
    return;
  }

  int sysno = tf->eaddr;
  uint32_t a0 = (uint32_t)tf->r[0];
  uint32_t a1 = (uint32_t)tf->r[1];
  uint32_t a2 = (uint32_t)tf->r[2];
  uint32_t a3 = 0, a4 = 0, a5 = 0;
  int stack_shift = 0;

  /* ABI-5 variadic calling convention: ALL arguments to variadic C functions
   * (open, openat, fcntl, ioctl, syscall, __syscall) are passed on the C stack
   * at [R8+0], [R8+4], [R8+8], ... rather than in R0..R2. */
  if (sysno == SYS_syscall) {
    uint32_t snum = 0;
    read_stack_arg(tf, 0, &snum);
    sysno = (int)snum;
    read_stack_arg(tf, 1, &a0);
    read_stack_arg(tf, 2, &a1);
    read_stack_arg(tf, 3, &a2);
    stack_shift = 4;
  } else if (sysno == SYS___syscall) {
    uint32_t snum = 0;
    read_stack_arg(tf, 0, &snum); /* low 32 bits of quad_t at [R8+0..7] */
    sysno = (int)snum;
    read_stack_arg(tf, 2, &a0);
    read_stack_arg(tf, 3, &a1);
    read_stack_arg(tf, 4, &a2);
    stack_shift = 5;
  } else if (sysno == SYS_open || sysno == SYS_fcntl || sysno == SYS_ioctl || sysno == SYS_openat) {
    read_stack_arg(tf, 0, &a0);
    read_stack_arg(tf, 1, &a1);
    read_stack_arg(tf, 2, &a2);
    read_stack_arg(tf, 3, &a3);
    stack_shift = 3;
  }

  int err = 0;
  int64_t ret64 = 0;
  uint8_t *dma_c = (uint8_t *)(uintptr_t)DMA_C_BASE;
  int dma_p = DMA_PHYS_BASE;

  switch (sysno) {
    case SYS_exit: /* 1 */
      kill_user((int)(a0 & 0xFF), 0);
      return;

    case SYS_read: { /* 3: read(fd, buf, nbyte) */
      uint32_t fd = a0, ubuf = a1, n = a2;
      if (n > 0 && !user_range_ok(ubuf, n, 1)) { err = EFAULT; break; }
      uint32_t done = 0;
      while (done < n) {
        uint32_t chunk = n - done;
        if (chunk > 16384) chunk = 16384;
        int r = k_fb_cmd(FB_READ, (int)fd, dma_p, (int)chunk, 0, &err);
        if (err) break;
        if (r <= 0) break;
        copyout(dma_c, ubuf + done, (size_t)r);
        done += (uint32_t)r;
        if ((uint32_t)r < chunk) break;
      }
      ret64 = (int64_t)done;
      break;
    }

    case SYS_write: { /* 4: write(fd, buf, nbyte) */
      uint32_t fd = a0, ubuf = a1, n = a2;
      if (n > 0 && !user_range_ok(ubuf, n, 0)) { err = EFAULT; break; }
      uint32_t done = 0;
      while (done < n) {
        uint32_t chunk = n - done;
        if (chunk > 16384) chunk = 16384;
        copyin(dma_c, ubuf + done, chunk);
        int r = k_fb_cmd(FB_WRITE, (int)fd, dma_p, (int)chunk, 0, &err);
        if (err) break;
        done += (uint32_t)r;
        if ((uint32_t)r < chunk) break;
      }
      ret64 = (int64_t)done;
      break;
    }

    case SYS_open: { /* 5: open(path, flags, mode) */
      char *kpath = (char *)dma_c;
      err = copyinstr(kpath, a0, 1024);
      if (err) break;
      ret64 = k_fb_cmd(FB_OPEN, (int)a1, dma_p, (int)a2, 0, &err);
      break;
    }

    case SYS_openat: { /* 468: openat(fd, path, flags, mode) */
      read_stack_arg(tf, stack_shift + 0, &a3);
      char *kpath = (char *)dma_c;
      err = copyinstr(kpath, a1, 1024);
      if (err) break;
      ret64 = k_fb_cmd(FB_OPEN, (int)a2, dma_p, (int)a3, 0, &err);
      break;
    }

    case SYS_close: /* 6 */
      ret64 = k_fb_cmd(FB_CLOSE, (int)a0, 0, 0, 0, &err);
      break;

    case SYS_unlink: { /* 10 */
      err = copyinstr((char *)dma_c, a0, 1024);
      if (!err) ret64 = k_fb_cmd(FB_UNLINK, 0, dma_p, 0, 0, &err);
      break;
    }

    case SYS_unlinkat: { /* 471 */
      err = copyinstr((char *)dma_c, a1, 1024);
      if (!err) ret64 = k_fb_cmd((a2 & 0x200) ? FB_RMDIR : FB_UNLINK, 0, dma_p, 0, 0, &err);
      break;
    }

    case SYS_fchdir: { /* 13 */
      ret64 = k_fb_cmd(FB_FCHDIR, (int)a0, 0, 0, 0, &err);
      break;
    }

    case SYS_chdir: { /* 12 */
      err = copyinstr((char *)dma_c, a0, 1024);
      if (!err) ret64 = k_fb_cmd(FB_CHDIR, 0, dma_p, 0, 0, &err);
      break;
    }

    case SYS_chmod: { /* 15 */
      err = copyinstr((char *)dma_c, a0, 1024);
      if (!err) ret64 = k_fb_cmd(FB_CHMOD, (int)a1, dma_p, 0, 0, &err);
      break;
    }

    case SYS_break: { /* 17: obreak(nsize) */
      uint32_t target = a0;
      if (target < g_brk_min) target = g_brk_min;
      uint32_t cur_end = ((g_brk_cur + K_PAGE_SIZE - 1) / K_PAGE_SIZE) * K_PAGE_SIZE;
      uint32_t new_end = ((target + K_PAGE_SIZE - 1) / K_PAGE_SIZE) * K_PAGE_SIZE;
      if (new_end / K_PAGE_SIZE >= USER_MAX_VPN - 200) { err = ENOMEM; break; }
      for (uint32_t va = cur_end; va < new_end; va += K_PAGE_SIZE) {
        int vpn = (int)(va / K_PAGE_SIZE);
        if (g_pte_mirror[vpn] == 0) {
          int ppn = alloc_user_frame();
          if (ppn < 0) { err = ENOMEM; break; }
          map_page(vpn, ppn, PTE_V | PTE_R | PTE_W | PTE_U);
        }
      }
      if (!err) { g_brk_cur = target; k_tlb_flush(); ret64 = 0; }
      break;
    }

    case SYS_getpid:   ret64 = 100; break;
    case SYS_getppid:  ret64 = 1;   break;
    case SYS_getuid:
    case SYS_geteuid:
    case SYS_getgid:
    case SYS_getegid:
    case SYS_issetugid: ret64 = 0; break;
    case SYS__lwp_self: ret64 = 1; break;

    case SYS__lwp_getprivate: /* 316 */
      ret64 = (int64_t)(int32_t)g_tls_base;
      break;

    case SYS__lwp_setprivate: /* 317 */
      g_tls_base = a0;
      k_set_tls((int)a0);
      ret64 = 0;
      break;

    case SYS_access: { /* 33 */
      err = copyinstr((char *)dma_c, a0, 1024);
      if (!err) k_fb_cmd(FB_STAT, 1, dma_p, dma_p + 2048, 0, &err);
      ret64 = err ? -1 : 0;
      break;
    }

    case SYS_ioctl: { /* 54: TIOCGETA / TIOCGWINSZ -> ENOTTY for non-tty pipes/buffers */
      err = ENOTTY;
      break;
    }

    case SYS_umask: { /* 60 */
      ret64 = (int64_t)g_umask;
      g_umask = a0 & 0777;
      break;
    }

    case SYS_mmap: { /* 197: mmap(addr, len, prot, flags, fd, pad, pos_lo, pos_hi) */
      uint32_t uaddr = a0, len = a1, prot = a2;
      read_stack_arg(tf, stack_shift + 0, &a3); /* flags */
      uint32_t fd = 0;
      read_stack_arg(tf, stack_shift + 1, &fd);
      if (len == 0) { err = EINVAL; break; }
      uint32_t npages = (len + K_PAGE_SIZE - 1) / K_PAGE_SIZE;
      uint32_t base_vpn = g_mmap_next / K_PAGE_SIZE;
      if (base_vpn + npages >= 4500) { err = ENOMEM; break; }
      int pflags = PTE_V | PTE_U;
      if (prot & PROT_READ)  pflags |= PTE_R;
      if (prot & PROT_WRITE) pflags |= PTE_W;
      if (prot & PROT_EXEC)  pflags |= PTE_X;
      for (uint32_t i = 0; i < npages; i++) {
        int ppn = alloc_user_frame();
        if (ppn < 0) { err = ENOMEM; break; }
        map_page((int)(base_vpn + i), ppn, pflags | PTE_W);
        zero_mapped_vpn((int)(base_vpn + i));
      }
      if (!err) {
        uint32_t ret_va = base_vpn * K_PAGE_SIZE;
        g_mmap_next = (base_vpn + npages) * K_PAGE_SIZE;
        if (!(a3 & MAP_ANON) && (int32_t)fd >= 0) {
          uint32_t off_lo = 0;
          read_stack_arg(tf, stack_shift + 3, &off_lo);
          k_fb_cmd(FB_LSEEK, (int)fd, (int)off_lo, 0, 0, &err);
          uint32_t dst_va = ret_va;
          uint32_t rem = len;
          while (rem > 0) {
            uint32_t chunk = rem > 16384 ? 16384 : rem;
            int rd = k_fb_cmd(FB_READ, (int)fd, dma_p, (int)chunk, 0, &err);
            if (err || rd <= 0) break;
            k_memcpy((void *)(uintptr_t)dst_va, dma_c, (size_t)rd);
            dst_va += (uint32_t)rd;
            rem -= (uint32_t)rd;
          }
          err = 0;
        }
        if (!(pflags & PTE_W)) {
          for (uint32_t i = 0; i < npages; i++) {
            int ppn = (int)(g_pte_mirror[base_vpn + i] >> 9);
            map_page((int)(base_vpn + i), ppn, pflags);
          }
        }
        k_tlb_flush();
        ret64 = (int64_t)(int32_t)ret_va;
      }
      break;
    }

    case SYS_munmap: { /* 73 */
      uint32_t uaddr = a0, len = a1;
      if (uaddr < K_PAGE_SIZE || len == 0) { err = EINVAL; break; }
      uint32_t v0 = uaddr / K_PAGE_SIZE;
      uint32_t v1 = (uaddr + len - 1) / K_PAGE_SIZE;
      for (uint32_t v = v0; v <= v1; v++) unmap_page((int)v);
      k_tlb_flush();
      ret64 = 0;
      break;
    }

    case SYS_mprotect: { /* 74 */
      uint32_t uaddr = a0, len = a1, prot = a2;
      if (uaddr < K_PAGE_SIZE) { err = EINVAL; break; }
      uint32_t v0 = uaddr / K_PAGE_SIZE;
      uint32_t v1 = (uaddr + len - 1) / K_PAGE_SIZE;
      int pflags = PTE_V | PTE_U;
      if (prot & PROT_READ)  pflags |= PTE_R;
      if (prot & PROT_WRITE) pflags |= PTE_W;
      if (prot & PROT_EXEC)  pflags |= PTE_X;
      for (uint32_t v = v0; v <= v1 && v <= USER_MAX_VPN; v++) {
        if (g_pte_mirror[v] & PTE_V) {
          int ppn = (int)(g_pte_mirror[v] >> 9);
          map_page((int)v, ppn, pflags);
        }
      }
      k_tlb_flush();
      ret64 = 0;
      break;
    }

    case SYS_madvise: /* 75 */
    case SYS_fsync:   /* 95 */
    case SYS_utrace:  /* 306 */
      ret64 = 0;
      break;

    case SYS_getrandom: { /* 91 */
      uint32_t ubuf = a0, len = a1;
      if (!user_range_ok(ubuf, len, 1)) { err = EFAULT; break; }
      static uint32_t rng = 0x54351234U;
      for (uint32_t i = 0; i < len; i++) {
        rng = rng * 1664525U + 1013904223U;
        dma_c[i % 1024] = (uint8_t)(rng >> 24);
        if ((i % 1024) == 1023 || i + 1 == len) {
          uint32_t chunk = (i % 1024) + 1;
          copyout(dma_c, ubuf + i + 1 - chunk, chunk);
        }
      }
      ret64 = (int64_t)len;
      break;
    }

    case SYS_fcntl: { /* 92 */
      ret64 = 0;
      break;
    }

    case SYS_writev: { /* 121: writev(fd, iov, iovcnt) */
      uint32_t fd = a0, uiov = a1, cnt = a2;
      if (cnt > 64) { err = EINVAL; break; }
      struct iovec iovs[16];
      if (cnt > 16) cnt = 16;
      err = copyin(iovs, uiov, cnt * sizeof(struct iovec));
      if (err) break;
      uint32_t total = 0;
      for (uint32_t i = 0; i < cnt; i++) {
        uint32_t len = (uint32_t)iovs[i].iov_len;
        uint32_t base = (uint32_t)(uintptr_t)iovs[i].iov_base;
        if (len == 0) continue;
        if (!user_range_ok(base, len, 0)) { err = EFAULT; break; }
        uint32_t done = 0;
        while (done < len) {
          uint32_t ch = len - done;
          if (ch > 16384) ch = 16384;
          copyin(dma_c, base + done, ch);
          int r = k_fb_cmd(FB_WRITE, (int)fd, dma_p, (int)ch, 0, &err);
          if (err) break;
          done += (uint32_t)r;
        }
        if (err) break;
        total += done;
      }
      ret64 = (int64_t)total;
      break;
    }

    case SYS_rename: { /* 128 */
      err = copyinstr((char *)dma_c, a0, 1024);
      if (err) break;
      err = copyinstr((char *)(dma_c + 2048), a1, 1024);
      if (err) break;
      ret64 = k_fb_cmd(FB_RENAME, 0, dma_p, dma_p + 2048, 0, &err);
      break;
    }

    case SYS_mkdir: { /* 136 */
      err = copyinstr((char *)dma_c, a0, 1024);
      if (!err) ret64 = k_fb_cmd(FB_MKDIR, (int)a1, dma_p, 0, 0, &err);
      break;
    }

    case SYS_rmdir: { /* 137 */
      err = copyinstr((char *)dma_c, a0, 1024);
      if (!err) ret64 = k_fb_cmd(FB_RMDIR, 0, dma_p, 0, 0, &err);
      break;
    }

    case SYS_sysarch: { /* 165: op=1 GET_HWSP, op=2 SET_HWSP */
      if (a0 == 1) {
        ret64 = (int64_t)tf->esp;
      } else if (a0 == 2) {
        tf->esp = (int32_t)a1;
        ret64 = 0;
      } else {
        err = EINVAL;
      }
      break;
    }

    case SYS_getrlimit: { /* 194 */
      struct rlimit rl;
      if (a0 == RLIMIT_NOFILE) {
        rl.rlim_cur = 64; rl.rlim_max = 64;
      } else {
        rl.rlim_cur = 512 * 1024; rl.rlim_max = 1024 * 1024;
      }
      err = copyout(&rl, a1, sizeof(rl));
      ret64 = 0;
      break;
    }
    case SYS_setrlimit: /* 195 */
      ret64 = 0;
      break;

    case SYS_lseek: { /* 199: lseek(fd, off_lo, off_hi, whence) */
      uint32_t off_lo = a1, whence = 0;
      read_stack_arg(tf, stack_shift + 0, &whence);
      if (whence > 2) { off_lo = a2; read_stack_arg(tf, stack_shift + 1, &whence); }
      ret64 = k_fb_cmd(FB_LSEEK, (int)a0, (int)off_lo, (int)whence, 0, &err);
      break;
    }

    case SYS___statvfs190: /* 483 */
    case SYS___fstatvfs190: { /* 485: __fstatvfs190(fd, buf, flags) */
      if (!user_range_ok(a1, (uint32_t)sizeof(struct statvfs), 1)) { err = EFAULT; break; }
      struct statvfs *sv = (struct statvfs *)(uintptr_t)a1;
      k_memset(sv, 0, sizeof(*sv));
      sv->f_bsize = K_PAGE_SIZE;
      sv->f_frsize = K_PAGE_SIZE;
      sv->f_iosize = K_PAGE_SIZE;
      sv->f_blocks = 4096;
      sv->f_bfree = 2048;
      sv->f_bavail = 2048;
      sv->f_files = 4096;
      sv->f_ffree = 2048;
      sv->f_favail = 2048;
      sv->f_namemax = 255;
      k_memcpy(sv->f_fstypename, "t5fs", 5);
      k_memcpy(sv->f_mntonname, "/", 2);
      ret64 = 0;
      break;
    }

    case SYS_ftruncate: { /* 201 */
      ret64 = k_fb_cmd(FB_FTRUNCATE, (int)a0, (int)a1, 0, 0, &err);
      break;
    }

    case SYS___sysctl: { /* 202: __sysctl(name, namelen, oldp, oldlenp, newp, newlen) */
      int mib[8];
      uint32_t namelen = a1;
      if (namelen > 8) { err = EINVAL; break; }
      err = copyin(mib, a0, namelen * sizeof(int));
      if (err) break;
      uint32_t oldp = a2, oldlenp = 0;
      read_stack_arg(tf, stack_shift + 0, &oldlenp);
      uint32_t oldlen = 0;
      if (oldlenp) { err = copyin(&oldlen, oldlenp, 4); if (err) break; }

      if (namelen >= 2 && mib[0] == CTL_HW && mib[1] == HW_PAGESIZE) {
        int val = K_PAGE_SIZE;
        if (oldp && oldlen >= 4) err = copyout(&val, oldp, 4);
        uint32_t outsz = 4;
        if (!err && oldlenp) err = copyout(&outsz, oldlenp, 4);
      } else if (namelen >= 2 && mib[0] == CTL_HW && mib[1] == HW_NCPU) {
        int val = 1;
        if (oldp && oldlen >= 4) err = copyout(&val, oldp, 4);
        uint32_t outsz = 4;
        if (!err && oldlenp) err = copyout(&outsz, oldlenp, 4);
      } else if (namelen >= 2 && mib[0] == CTL_KERN && mib[1] == KERN_ARND) {
        uint32_t n = oldlen > 64 ? 64 : oldlen;
        static uint32_t arnd = 0xCAFE5435U;
        for (uint32_t i = 0; i < n; i++) { arnd = arnd * 1103515245U + 12345U; dma_c[i] = (uint8_t)(arnd >> 16); }
        if (oldp && n > 0) err = copyout(dma_c, oldp, n);
        if (!err && oldlenp) err = copyout(&n, oldlenp, 4);
      } else if (namelen >= 2 && mib[0] == CTL_KERN && (mib[1] == KERN_OSTYPE || mib[1] == KERN_OSRELEASE || mib[1] == KERN_HOSTNAME)) {
        const char *s = (mib[1] == KERN_OSTYPE) ? "NetBSD" : (mib[1] == KERN_OSRELEASE ? "11.0" : "triton5");
        uint32_t slen = (uint32_t)k_strlen(s) + 1;
        if (oldp && oldlen >= slen) err = copyout(s, oldp, slen);
        if (!err && oldlenp) err = copyout(&slen, oldlenp, 4);
      } else if (namelen >= 2 && mib[0] == CTL_HW && (mib[1] == HW_MACHINE || mib[1] == HW_MACHINE_ARCH)) {
        const char *s = "triton5";
        uint32_t slen = 8;
        if (oldp && oldlen >= slen) err = copyout(s, oldp, slen);
        if (!err && oldlenp) err = copyout(&slen, oldlenp, 4);
      } else {
        err = ENOENT;
      }
      ret64 = 0;
      break;
    }

    case SYS___sigprocmask14: { /* 293 */
      if (a2) { err = copyout(g_sigmask, a2, 16); if (err) break; }
      if (a1) {
        uint32_t set[4];
        err = copyin(set, a1, 16);
        if (err) break;
        if (a0 == 1) for (int i = 0; i < 4; i++) g_sigmask[i] |= set[i];
        else if (a0 == 2) for (int i = 0; i < 4; i++) g_sigmask[i] &= ~set[i];
        else if (a0 == 3) for (int i = 0; i < 4; i++) g_sigmask[i] = set[i];
      }
      ret64 = 0;
      break;
    }

    case SYS___sigaction_sigtramp: /* 340 */
      ret64 = 0;
      break;

    case SYS___getcwd: { /* 296 */
      uint32_t ubuf = a0, len = a1;
      if (!user_range_ok(ubuf, len, 1)) { err = EFAULT; break; }
      int r = k_fb_cmd(FB_GETCWD, 0, dma_p, (int)(len > 1024 ? 1024 : len), 0, &err);
      if (!err && r > 0) err = copyout(dma_c, ubuf, (size_t)r);
      ret64 = r;
      break;
    }

    case SYS___getdents30: { /* 390 */
      uint32_t fd = a0, ubuf = a1, len = a2;
      if (!user_range_ok(ubuf, len, 1)) { err = EFAULT; break; }
      uint32_t ch = len > 8192 ? 8192 : len;
      int r = k_fb_cmd(FB_GETDENTS, (int)fd, dma_p, (int)ch, 0, &err);
      if (!err && r > 0) err = copyout(dma_c, ubuf, (size_t)r);
      ret64 = r;
      break;
    }

    case SYS___gettimeofday50: { /* 418 */
      struct timeval tv;
      tv.tv_sec = 1700000000;
      tv.tv_usec = 0;
      if (a0) err = copyout(&tv, a0, sizeof(tv));
      ret64 = 0;
      break;
    }

    case SYS___clock_gettime50: { /* 427 */
      struct timespec ts;
      ts.tv_sec = 1700000000;
      ts.tv_nsec = 0;
      if (a1) err = copyout(&ts, a1, sizeof(ts));
      ret64 = 0;
      break;
    }

    case SYS___stat50:  /* 439 */
    case SYS___lstat50: { /* 441 */
      int follow = (sysno == SYS___stat50) ? 1 : 0;
      err = copyinstr((char *)dma_c, a0, 1024);
      if (err) break;
      k_fb_cmd(FB_STAT, follow, dma_p, dma_p + 2048, 0, &err);
      if (err) break;
      struct stat st;
      unpack_netbsd_stat(dma_c + 2048, &st);
      err = copyout(&st, a1, sizeof(st));
      ret64 = 0;
      break;
    }

    case SYS___fstat50: { /* 440 */
      k_fb_cmd(FB_FSTAT, (int)a0, dma_p + 2048, 0, 0, &err);
      if (err) break;
      struct stat st;
      unpack_netbsd_stat(dma_c + 2048, &st);
      err = copyout(&st, a1, sizeof(st));
      ret64 = 0;
      break;
    }

    case SYS_fstatat: { /* 466 */
      read_stack_arg(tf, stack_shift + 0, &a3);
      int follow = (a3 & 0x200) ? 0 : 1;
      err = copyinstr((char *)dma_c, a1, 1024);
      if (err) break;
      k_fb_cmd(FB_STAT, follow, dma_p, dma_p + 2048, 0, &err);
      if (err) break;
      struct stat st;
      unpack_netbsd_stat(dma_c + 2048, &st);
      err = copyout(&st, a2, sizeof(st));
      ret64 = 0;
      break;
    }

    case SYS_pathconf: /* 191 */
    case SYS_lpathconf: /* 499 */
      ret64 = 0;
      break;

    case 491: /* __acl_get_file */
    case 492: /* __acl_get_link */
    case 493: /* __acl_get_fd */
    case 494: /* __acl_set_file */
    case 495: /* __acl_set_link */
    case 496: /* __acl_set_fd */
    case 497: /* __acl_delete_file */
    case 498: /* __acl_delete_link */
    case 500: /* __acl_aclcheck_file */
    case 501: /* __acl_aclcheck_link */
    case 502: /* __acl_aclcheck_fd */
      err = EOPNOTSUPP;
      break;

    default:
      err = ENOSYS;
      break;
  }

  if (err) {
    tf->r[0] = err;
    tf->r[3] = 1;
  } else {
    tf->r[0] = (int32_t)(uint32_t)(ret64 & 0xFFFFFFFFULL);
    tf->r[1] = (int32_t)(uint32_t)((uint64_t)ret64 >> 32);
    tf->r[3] = 0;
  }
}

/* =========================================================================
 * Boot: identity-map kernel (U=0), load ELF32 program via Host File Bridge,
 * set up user VA + TLS + NetBSD initial stack/auxv/ps_strings, drop to User!
 * ========================================================================= */
void t5kern_main(void) {
  int err = 0;

  /* 1. Clear L0 page table frame */
  int l0_base_phys = PT_L0_FRAME * K_PAGE_SIZE - K_PAGE_BIAS;
  for (int i = 0; i < K_PAGE_SIZE; i++) k_write_tryte_phys(l0_base_phys + i, 0);

  /* 2. Identity-map kernel frames 5000..5700 as Supervisor-only (U=0) */
  for (int f = KERN_FIRST_FRAME; f <= KERN_LAST_FRAME; f++) {
    map_page(f, f, PTE_V | PTE_R | PTE_W | PTE_X);
  }

  /* 3. Fetch command line (argc, envc, argv strings, envp strings) into DMA buffer */
  int dma_p = DMA_PHYS_BASE;
  uint8_t *dma_c = (uint8_t *)(uintptr_t)DMA_C_BASE;
  int cmdlen = k_fb_cmd(FB_LOAD_CMDLINE, 0, dma_p, 8192, 0, &err);
  if (err || cmdlen < 8) kill_user(126, 0);

  /* Copy cmdline into a local kernel buffer so DMA buffer is free for ELF loading */
  static uint8_t cmd_copy[4096];
  if (cmdlen > 4096) cmdlen = 4096;
  k_memcpy(cmd_copy, dma_c, (size_t)cmdlen);

  uint32_t argc = rd_u32_le(cmd_copy + 0);
  uint32_t envc = rd_u32_le(cmd_copy + 4);
  const char *prog_path = (const char *)(cmd_copy + 8);

  /* 4. Open ELF executable via Host File Bridge */
  k_memcpy(dma_c, prog_path, k_strlen(prog_path) + 1);
  int fd = k_fb_cmd(FB_OPEN, O_RDONLY, dma_p, 0, 0, &err);
  if (err || fd < 0) kill_user(127, 0);

  /* 5. Read ELF32 header */
  Elf32_Ehdr ehdr;
  int n = k_fb_cmd(FB_READ, fd, dma_p, (int)sizeof(ehdr), 0, &err);
  if (err || n < (int)sizeof(ehdr)) kill_user(126, 0);
  k_memcpy(&ehdr, dma_c, sizeof(ehdr));
  if (ehdr.e_ident[0] != 0x7F || ehdr.e_ident[1] != 'E' ||
      ehdr.e_ident[2] != 'L'  || ehdr.e_ident[3] != 'F' ||
      ehdr.e_machine != 0x5435) {
    kill_user(126, 0);
  }

  /* 6. Read Program Headers */
  static Elf32_Phdr phdrs[16];
  int phnum = ehdr.e_phnum;
  if (phnum > 16) phnum = 16;
  k_fb_cmd(FB_LSEEK, fd, (int)ehdr.e_phoff, 0, 0, &err);
  k_fb_cmd(FB_READ, fd, dma_p, phnum * (int)sizeof(Elf32_Phdr), 0, &err);
  k_memcpy(phdrs, dma_c, (size_t)phnum * sizeof(Elf32_Phdr));

  /* 7. Map and load every PT_LOAD segment (and record PT_TLS) */
  uint32_t max_user_end = K_PAGE_SIZE;
  Elf32_Phdr *tls_phdr = NULL;

  for (int i = 0; i < phnum; i++) {
    Elf32_Phdr *p = &phdrs[i];
    if (p->p_type == PT_TLS) {
      tls_phdr = p;
      continue;
    }
    if (p->p_type != PT_LOAD || p->p_memsz == 0) continue;

    uint32_t seg_start = (p->p_vaddr / K_PAGE_SIZE) * K_PAGE_SIZE;
    uint32_t seg_end = ((p->p_vaddr + p->p_memsz + K_PAGE_SIZE - 1) / K_PAGE_SIZE) * K_PAGE_SIZE;
    if (seg_end > max_user_end) max_user_end = seg_end;

    int pflags = PTE_V | PTE_U;
    if (p->p_flags & PF_R) pflags |= PTE_R;
    if (p->p_flags & PF_W) pflags |= PTE_W;
    if (p->p_flags & PF_X) pflags |= PTE_X;

    for (uint32_t va = seg_start; va < seg_end; va += K_PAGE_SIZE) {
      int vpn = (int)(va / K_PAGE_SIZE);
      if (g_pte_mirror[vpn] == 0) {
        int ppn = alloc_user_frame();
        if (ppn < 0) kill_user(125, 0);
        map_page(vpn, ppn, pflags);
      } else {
        int ppn = (int)(g_pte_mirror[vpn] >> 9);
        map_page(vpn, ppn, (int)(g_pte_mirror[vpn] & 0xFF) | pflags);
      }
    }

    /* Stream segment payload from Host File Bridge into mapped physical frames */
    if (p->p_filesz > 0) {
      k_fb_cmd(FB_LSEEK, fd, (int)p->p_offset, 0, 0, &err);
      int is_exec = (p->p_flags & PF_X) != 0;
      uint32_t rem = p->p_filesz;
      uint32_t dst_va = p->p_vaddr;
      while (rem > 0) {
        uint32_t chunk = rem > 49152 ? 49152 : rem;
        if (is_exec && (chunk & 1)) chunk--;
        int rd = k_fb_cmd(FB_READ, fd, dma_p, (int)chunk, 0, &err);
        if (err || rd <= 0) break;
        if (is_exec) {
          /* Unpack 2-byte LE int16 -> 1 signed tryte per instruction word, page by page */
          int k = 0;
          while (k + 1 < rd) {
            int vpn = (int)(dst_va / K_PAGE_SIZE);
            int pg_off = (int)(dst_va % K_PAGE_SIZE);
            int avail_pg = K_PAGE_SIZE - pg_off;
            int avail_rd = (rd - k) >> 1;
            int run = avail_pg < avail_rd ? avail_pg : avail_rd;
            int ppn = (int)(g_pte_mirror[vpn] >> 9);
            k_unpack_code_phys(ppn * K_PAGE_SIZE + pg_off - K_PAGE_BIAS, dma_p + k, run);
            dst_va += (uint32_t)run;
            k += run * 2;
          }
        } else {
          /* 1 byte per tryte (0..255), page by page via BCOPY */
          int k = 0;
          while (k < rd) {
            int vpn = (int)(dst_va / K_PAGE_SIZE);
            int pg_off = (int)(dst_va % K_PAGE_SIZE);
            int avail_pg = K_PAGE_SIZE - pg_off;
            int avail_rd = rd - k;
            int run = avail_pg < avail_rd ? avail_pg : avail_rd;
            int ppn = (int)(g_pte_mirror[vpn] >> 9);
            k_bcopy_phys(ppn * K_PAGE_SIZE + pg_off - K_PAGE_BIAS, dma_p + k, run);
            dst_va += (uint32_t)run;
            k += run;
          }
        }
        rem -= (uint32_t)rd;
      }
    }
  }
  k_fb_cmd(FB_CLOSE, fd, 0, 0, 0, &err);

  /* 8. Set up brk & mmap regions */
  g_brk_min = max_user_end;
  g_brk_cur = max_user_end;
  g_mmap_next = (max_user_end < 2800U * K_PAGE_SIZE) ? (2800U * K_PAGE_SIZE) : (max_user_end + 64U * K_PAGE_SIZE);

  /* 9. Allocate user TLS block (Variant I: 8-tryte TCB + .tdata + .tbss) */
  uint32_t tls_pages = 1;
  if (tls_phdr && tls_phdr->p_memsz + 8 > K_PAGE_SIZE) {
    tls_pages = (tls_phdr->p_memsz + 8 + K_PAGE_SIZE - 1) / K_PAGE_SIZE;
  }
  uint32_t tls_vpn = g_mmap_next / K_PAGE_SIZE;
  for (uint32_t i = 0; i < tls_pages; i++) {
    int ppn = alloc_user_frame();
    map_page((int)(tls_vpn + i), ppn, PTE_V | PTE_R | PTE_W | PTE_U);
  }
  g_tls_base = tls_vpn * K_PAGE_SIZE;
  g_mmap_next = (tls_vpn + tls_pages) * K_PAGE_SIZE;
  k_set_tls((int)g_tls_base);

  /* 10. Map user C stack (USER_STACK_PAGES below USER_STACK_TOP) and hw shadow stack */
  uint32_t stack_top_vpn = USER_STACK_TOP / K_PAGE_SIZE;
  for (uint32_t i = 1; i <= USER_STACK_PAGES; i++) {
    int ppn = alloc_user_frame();
    map_page((int)(stack_top_vpn - i), ppn, PTE_V | PTE_R | PTE_W | PTE_U);
  }
  for (int f = 0; f < 32; f++) {
    int ppn = alloc_user_frame();
    map_page(USER_HWSP_FRAME + f, ppn, PTE_V | PTE_R | PTE_W | PTE_U);
  }

  /* 11. Enable balanced-3^7 hardware paging! */
  g_paging_on = 1;
  k_set_ptbr_and_enable_paging(PT_L0_FRAME * K_PAGE_SIZE);

  /* Copy .tdata template into TLS block + 8 now that paging is active */
  if (tls_phdr && tls_phdr->p_filesz > 0) {
    k_memcpy((void *)(uintptr_t)(g_tls_base + 8),
             (const void *)(uintptr_t)tls_phdr->p_vaddr,
             tls_phdr->p_filesz);
  }

  /* 12. Build NetBSD ELF initial stack at USER_STACK_TOP:
   *   - copy phdrs into user stack for AT_PHDR
   *   - copy argv/envp strings
   *   - build struct ps_strings
   *   - push argc, argv[], NULL, envp[], NULL, Aux32Info[] (AT_PAGESZ=2187!)
   */
  uint32_t sp = USER_STACK_TOP - 16;

  /* Place copy of program headers on stack so AT_PHDR is a valid user pointer */
  uint32_t phdr_bytes = (uint32_t)(phnum * (int)sizeof(Elf32_Phdr));
  sp = (sp - phdr_bytes) & ~3U;
  uint32_t user_phdr_va = sp;
  k_memcpy((void *)(uintptr_t)user_phdr_va, phdrs, phdr_bytes);

  /* Copy argv and envp strings onto user stack */
  uint32_t argv_ptrs[64];
  uint32_t envp_ptrs[64];
  const char *cur = (const char *)(cmd_copy + 8);
  for (uint32_t i = 0; i < argc && i < 64; i++) {
    size_t l = k_strlen(cur) + 1;
    sp -= (uint32_t)l;
    k_memcpy((void *)(uintptr_t)sp, cur, l);
    argv_ptrs[i] = sp;
    cur += l;
  }
  for (uint32_t i = 0; i < envc && i < 64; i++) {
    size_t l = k_strlen(cur) + 1;
    sp -= (uint32_t)l;
    k_memcpy((void *)(uintptr_t)sp, cur, l);
    envp_ptrs[i] = sp;
    cur += l;
  }
  sp &= ~3U;

  /* Allocate struct ps_strings on stack */
  sp -= (uint32_t)sizeof(struct ps_strings);
  uint32_t ps_strings_va = sp;

  /* Build Aux32Info vector (each entry: uint32_t a_type, uint32_t a_v) */
  uint32_t auxv[16];
  int ai = 0;
  auxv[ai++] = AT_PHDR;   auxv[ai++] = user_phdr_va;
  auxv[ai++] = AT_PHENT;  auxv[ai++] = sizeof(Elf32_Phdr);
  auxv[ai++] = AT_PHNUM;  auxv[ai++] = (uint32_t)phnum;
  auxv[ai++] = AT_PAGESZ; auxv[ai++] = K_PAGE_SIZE; /* 2187! */
  auxv[ai++] = AT_ENTRY;  auxv[ai++] = ehdr.e_entry;
  auxv[ai++] = AT_BASE;   auxv[ai++] = 0;
  auxv[ai++] = AT_FLAGS;  auxv[ai++] = 0;
  auxv[ai++] = AT_NULL;   auxv[ai++] = 0;

  /* Push auxv, envp NULL, envp[], argv NULL, argv[], argc */
  uint32_t words_needed = 1 + argc + 1 + envc + 1 + (uint32_t)ai;
  sp = (sp - words_needed * 4) & ~3U;
  uint32_t w = sp;
  wr_u32_user(w, argc); w += 4;
  uint32_t argv_va = w;
  for (uint32_t i = 0; i < argc; i++) { wr_u32_user(w, argv_ptrs[i]); w += 4; }
  wr_u32_user(w, 0); w += 4;
  uint32_t envp_va = w;
  for (uint32_t i = 0; i < envc; i++) { wr_u32_user(w, envp_ptrs[i]); w += 4; }
  wr_u32_user(w, 0); w += 4;
  for (int i = 0; i < ai; i++) { wr_u32_user(w, auxv[i]); w += 4; }

  /* Fill struct ps_strings */
  struct ps_strings *ps = (struct ps_strings *)(uintptr_t)ps_strings_va;
  ps->ps_argvstr = (char **)(uintptr_t)argv_va;
  ps->ps_nargvstr = (int)argc;
  ps->ps_envstr = (char **)(uintptr_t)envp_va;
  ps->ps_nenvstr = (int)envc;

  /* 13. Drop to User mode! */
  int entry_mach = (int)ehdr.e_entry - K_PAGE_BIAS;
  int user_hwsp = (USER_HWSP_FRAME + 31) * K_PAGE_SIZE;
  k_enter_user(entry_mach, (int)sp, user_hwsp, (int)ps_strings_va);
}

#undef bswap16
#undef bswap32
uint16_t bswap16(uint16_t x) { return (uint16_t)((x >> 8) | (x << 8)); }
uint32_t bswap32(uint32_t x) { return ((x >> 24) & 0xffU) | ((x >> 8) & 0xff00U) | ((x << 8) & 0xff0000U) | ((x << 24) & 0xff000000U); }

void *memcpy(void *dst, const void *src, size_t n) {
    unsigned char *d = (unsigned char *)dst;
    const unsigned char *s2 = (const unsigned char *)src;
    while (n--) *d++ = *s2++;
    return dst;
}
void *memset(void *dst, int c, size_t n) {
    unsigned char *d = (unsigned char *)dst;
    while (n--) *d++ = (unsigned char)c;
    return dst;
}

#undef bswap64
uint64_t bswap64(uint64_t x) {
    uint32_t lo = (uint32_t)x;
    uint32_t hi = (uint32_t)(x >> 32);
    return ((uint64_t)bswap32(lo) << 32) | (uint64_t)bswap32(hi);
}
