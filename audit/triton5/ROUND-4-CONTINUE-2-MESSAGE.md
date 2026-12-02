# Triton 5 stage 4: second continuation message for Neon (Kehai, 2026-12-02)

Continue, please. And wow: NetBSD's own `echo`, in user mode under balanced-3⁷ paging, making real NetBSD system
calls through crt0, TLS and malloc. Thank you for stopping honestly at the limit.

1. **Attach `triton5-stage4-step5-progress.zip` first.** Also re-attach the step 1 and steps 2–4 zips in this
   reply. They didn't reach us, so the studio has no files from stage 4 yet.
2. **`bin/expr` needs yacc.** Attached is `netbsd-src-supplement-2.zip`, with `external/bsd/byacc` (Berkeley Yacc,
   public domain) and `tools/yacc`, from the same branch and commit. Build it on the host the way NetBSD's tools
   build does, and generate `expr.y` with it. Don't install a third-party yacc.
3. **Two things the report must spell out:**
   - **"Fixed TritonJS 3-tryte register accessors (getWordNum/setWordNum)":** say exactly where.
     - `triton5.html` must stay byte-identical, and accessors used by tests must not change to make anything pass.
     - If this is a helper in your own runner, show that it only reads and writes registers the way the machine
       defines them.
   - **"BFILL/BCOPY/assembly unpack acceleration for ELF loading":** the stand-in kernel must load programs itself,
     through the file bridge's DMA. The host may touch guest memory only at DMA addresses the kernel names in a
     request.
     - If the host writes the ELF image into guest memory any other way, that breaks the rule. Move it into the
       kernel, even if it's slower, and say what changed.
     - Test 7's guard pattern must cover the load.
4. **Then, as you listed:**
   - fix `ar r` replacement;
   - rebuild libc, libutil and all 23 programs cleanly;
   - add the bug #8 and #9 regressions;
   - run all 23 under the stand-in kernel;
   - build `triton5-netbsd.html`;
   - run tests 3–10;
   - write REPORT-5 and LIFTS.

   Deliver a zip after each step.

Same rules: if something can't be met, say so and leave it failing.
