/* Triton 5 _lwp_getprivate / _lwp_makecontext (MIT) */
#include <sys/cdefs.h>
#include <lwp.h>
#include <ucontext.h>

void *
_lwp_getprivate(void)
{
  void *tp;
  __asm__ __volatile__("RDTLS %0" : "=r"(tp));
  return tp;
}

void
_lwp_makecontext(ucontext_t *u, void (*start)(void *), void *arg,
    void *private, void *stack_base, size_t stack_size)
{
  u->uc_mcontext.__gregs[_REG_PC] = (__greg_t)(uintptr_t)start - 1093;
  u->uc_mcontext.__gregs[_REG_R0] = (__greg_t)(uintptr_t)arg;
  u->uc_mcontext.__gregs[_REG_R8] = (__greg_t)((uintptr_t)stack_base + stack_size) & ~3UL;
  u->uc_mcontext.__gregs[_REG_TLS] = (__greg_t)(uintptr_t)private;
}

/* Static-only stub for dl_iterate_phdr (dynamic linker out of scope in stage 4) */
#undef dl_iterate_phdr
/* Real __dl_iterate_phdr defined below */

void __dl_cxa_refcount(void *addr, ssize_t delta) { (void)addr; (void)delta; }
void __flockfile_internal(void *fp, int internal) { (void)fp; (void)internal; }
void __funlockfile_internal(void *fp, int internal) { (void)fp; (void)internal; }

/* Static-only dlfcn stubs (dynamic linker out of scope in stage 4) */
void *__dlopen(const char *n, int m) { (void)n; (void)m; return (void *)0; }
int __dlclose(void *h) { (void)h; return -1; }
void *__dlsym(void *h, const char *s) { (void)h; (void)s; return (void *)0; }
char *__dlerror(void) { return "Service unavailable (static binary)"; }
int __dladdr(const void *a, void *i) { (void)a; (void)i; return 0; }
__weak_alias(dlopen, __dlopen)
__weak_alias(dlclose, __dlclose)
__weak_alias(dlsym, __dlsym)
__weak_alias(dlerror, __dlerror)
__weak_alias(dladdr, __dladdr)

/* Fallback for nsparser.y/nslexer.l when host lacks yacc/lex (defaults to 'files') */
void *_nsyyin;
int _nsyylineno;
int _nsyyparse(void) { return 1; }
int _nsyylex(void) { return 0; }
void _nsyyerror(const char *s) { (void)s; }

#include <link_elf.h>
#include <sys/exec_elf.h>
extern void *_dlauxinfo(void);
#undef dl_iterate_phdr
int
__dl_iterate_phdr(int (*callback)(struct dl_phdr_info *, size_t, void *), void *data)
{
  const Aux32Info *aux = (const Aux32Info *)_dlauxinfo();
  struct dl_phdr_info info;
  info.dlpi_addr = 0;
  info.dlpi_name = "";
  info.dlpi_phdr = NULL;
  info.dlpi_phnum = 0;
  if (aux) {
    for (int i = 0; aux[i].a_type != AT_NULL && i < 64; i++) {
      if (aux[i].a_type == AT_PHDR) info.dlpi_phdr = (const Elf_Phdr *)(uintptr_t)aux[i].a_v;
      else if (aux[i].a_type == AT_PHNUM) info.dlpi_phnum = (Elf_Half)aux[i].a_v;
    }
  }
  if (info.dlpi_phdr && info.dlpi_phnum > 0) {
    return callback(&info, sizeof(info), data);
  }
  return 0;
}
__weak_alias(dl_iterate_phdr, __dl_iterate_phdr)
