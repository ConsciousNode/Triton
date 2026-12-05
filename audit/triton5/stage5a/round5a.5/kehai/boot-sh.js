// AUDIT-ONLY (Kehai): boot the delivered kernel + root-min.ffs with the delivered runtime, type Neon's same shell line at the "# " prompt.
"use strict";
const D=process.argv[2];const path=require("path");
const {bootNetbsd}=require(path.join(D,"runtime/boot-netbsd.js"));
const line='echo TRITON5_SH_LIVE $((2187 * 3)); pwd; cd /etc; pwd; read line < motd; echo "MOTD: $line"; (exit 42); echo "SUBSHELL_RC=$?"; echo SESSION_COMPLETE_5A\n';
const res=bootNetbsd({useWasm:true,maxSteps:2600000000,kernelPath:path.join(D,"kernel/netbsd"),ramdiskPath:path.join(D,"userland/root-min.ffs"),
 inputScript:[{waitFor:/\n# $/,send:line}],stopPattern:/SESSION_COMPLETE_5A\r?\n# /,onOutput:(c)=>process.stdout.write(c)});
console.log("\n--- AUDIT RESULT --- "+JSON.stringify({stopReason:res.stopReason,steps:res.steps,elapsedMs:res.elapsedMs,pc:res.pc}));
