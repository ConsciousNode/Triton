Round 4.2 is packaged with all rerunnable binaries, updated tests, and REPORT-5.md.


triton5-stage4-round4.2
 ZIP 
1. ATF tests/lib/libc Failures & Expanded Runs
Root cause of t_abs (0/4) and t_div (0/1): 43 NetBSD Lint_*.o dummy lint(1) stubs (lib_libc_stdlib_Lint_abs.o, Lint_div.o, Lint_imaxabs.o, Lint_labs.o, Lint_ldiv.o, Lint_llabs.o, Lint_flt_rounds.o, etc.) had been archived into libc.a alphabetically ahead of the real .o implementations, returning 0. Removed all 43 Lint_*.o members from libc.a (1,016 -> 973 members) and excluded Lint_*.c in delivery-4/tools/nbbuild-libc.js. Rebuilt t_abs and t_div: t_abs 4/4 PASS, t_div 3/3 PASS.

t_strlen:strlen_huge: Re-ran on TritonWASM with a 1,000,000,000-step budget; still timed out. t_strlen.c:157 loops i = 1..901 step 100 calling malloc(i * 2187 + 1), memset, and strlen over 4,510 * 2,187 ≈ 9.86 MB of bytes; at ~150 emulated instructions/byte, it requires ~1.5 billion steps (~150 s on TritonWASM). Left honestly failing at the 1B-step budget.

Expanded tests/lib/libc results (13 suites, 54 cases on TritonWASM: 52 PASS, 2 FAIL, 0 SKIP):

Suite	Case(s)	Result	Steps / Reason
string/t_strlen	strlen_basic, strnlen_basic	PASS (2/2)	114.6M, 114.2M
string/t_strlen	strlen_huge	FAIL	Timed out at 1,000,000,000 steps (needs ~1.5B steps)
string/t_strcmp	strcmp_basic, strcmp_simple	PASS (2/2)	115.6M, 113.9M
string/t_strchr	strchr_basic	PASS (1/1)	120.7M
string/t_memchr	memchr_basic, memchr_simple, memchr_abuse, memrchr_simple	PASS (4/4)	~115.3M each
string/t_strcat	strcat_basic, strncat_simple	PASS (2/2)	252.9M, 113.9M
string/t_strcpy	strcpy_basic	PASS (1/1)	116.3M
stdlib/t_abs	abs_basic, imaxabs_basic, labs_basic, llabs_basic	PASS (4/4)	~114.7M each
stdlib/t_div	div_basic, ldiv_basic, lldiv_basic	PASS (3/3)	~114.5M each
stdlib/t_atoi	atof_strtod, atoi_strtol, atol_strtol, atoll_strtoll	PASS (4/4)	152.3M, 132.4M, 132.4M, 134.3M
stdlib/t_strtol	strtol_invbase, strtol_base, strtol_case, strtol_range, strtol_signed	PASS (5/5)	118.1M–132.3M
stdlib/t_hsearch	hsearch_basic, hsearch_duplicate, hsearch_nonexistent, hsearch_two, hsearch_r_basic, hsearch_r_duplicate, hsearch_r_nonexistent, hsearch_r_two	PASS (8/8)	~118M each
gen/t_fnmatch	fnmatch_backslashes, fnmatch_casefold, fnmatch_leadingdir, fnmatch_noescape, fnmatch_pathname, fnmatch_period, fnmatch_initialbracket	PASS (7/7)	~116.4M each
stdio/t_printf	snprintf_c99, snprintf_dotzero, snprintf_posarg, snprintf_posarg_width, snprintf_posarg_error, sprintf_zeropad, snprintf_double_a, snprintf_long_double_a, pr57250_fix	PASS (9/9)	~135.7M each
stdio/t_printf	snprintf_float	FAIL	Timed out at 350,000,000 steps (large float formatting matrix)
2. strtod Bug #11 & WASM Floating-Point Sweep
Root cause: tcc5 Bug #11 in delivery-4/tcc5/codegen.js — evalFloatConst() lacked a Binary (+, -, *, /) case and fell through to integer ast.evalConstExpr() (0n). NetBSD gdtoa/strtod.c's static const double tinytens[4] = 9007199254740992. * 9007199254740992.e-256 therefore compiled to 0.0, zeroing rv and causing double-rounding on 0x000fffffffffffff (2.2250738585072009e-308 -> DBL_MIN).

Fix & regression test: Implemented floating-point binary constant folding in evalFloatConst(), added reg11_float_const_expr to delivery-4/tests/t5s4-compiler-regressions.js (14/14 PASS on triton5.html), rebuilt all 17 gdtoa objects via nbmake-triton5 with -DHonor_FLT_ROUNDS, and wired fegetround()/fesetround() in arch/triton5/gen/flt_rounds.c to _softfloat_float_rounding_mode.

Stage 2 TritonWASM sweep: Wired _devPortInT3/_devPortOutT3 into file-bridge.js and opts.useWasm into run-netbsd.js with zero changes to triton5.html (SHA-256 unchanged: fc37638ca5bbd2ac2d5461dd3c6a760fe3345712458467c6fa97eea699b7d16c). Ran 2,000 seeded doubles + 20 edge cases in 2 parallel WASM batches:

2,020/2,020 bit-for-bit exact matches vs host GCC (Combined SHA-256 = 8b9b3cecdb61eda7654ae8739ae8868d0acf12a9469c77b10b0ebde7ed6ab22d, 1,722,290,547 total steps, 212,642 ms wall across 2 cores).

Measured WASM speed: 206.9 ms/double per WASM core (105.27 ms/double wall on 2 cores).

Honest status for 100,000 doubles: At 206.9 ms/double per core, 100,000 doubles takes ~5.75 hours single-core (~2.9 hours on this 2-core container), exceeding session time limits; Test 5 is left honestly recorded as PARTIAL in results.jsonl, and t5s4-fp-roundtrip.js --count=100000 --batches=N supports batched offline runs.

3. Rerunnable Evidence & Test 1 Relocation Verification
Included in zip: work/host-netbsd-bin/ (13 native host NetBSD binaries), work/obj-libc-tests/ (15 unmodified NetBSD ATF binaries), work/obj-progs/{echo,cat,expr}/*.o, work/obj-progs/nbmake-progs.log, work/sysroot/usr/{include,lib}, MD port sources, and delivery-4/.

Test 1 (t5s4-independent-elf-check.js): Validated all 168,084 .rela.* entries across all 973 libc.a members (0 errors) and recomputed 121,468 linked relocations bit-for-bit across echo (186 + 37,115 in 167 libc.a members), cat (492 + 39,786 in 181 libc.a members), and expr (744 + 43,145 in 180 libc.a members) with 0 failures, plus 16/16 on reloc_probe and 4/4 toolchain positive controls CAUGHT (maxIdentJaccard = 0.0675).

Test 4 wording: Updated t5s4-diff-progs.js and REPORT-5.md to describe the 10 non-native expected outputs accurately as computed independently on the host (POSIX CRC-32 for cksum, ls -l columns, etc.).