; Triton 5.0 Stand-In Kernel Entry, Trap Vectors & Supervisor Primitives
; (`kernel/t5kern_entry.S`) — ConsciousNode SoftWorks — MIT License
;
; Runs in Supervisor mode from reset, sets up VBR and kernel stacks,
; calls t5kern_main(), and handles all traps (SYSCALL, PAGE_FAULT, PRIV_VIOL, etc.).

  .text
  .globl _kstart
  .globl k_enter_user
  .globl k_fb_cmd
  .globl k_read_tryte_phys
  .globl k_write_tryte_phys
  .globl k_write_word_phys
  .globl k_set_ptbr_and_enable_paging
  .globl k_tlb_flush
  .globl k_set_tls
  .globl k_halt
  .globl k_bfill_phys
  .globl k_bcopy_phys
  .globl k_unpack_code_phys
  .globl g_tf
  .globl g_trap_vec

; Trapframe layout in g_tf (16 x 32-bit slots = 64 bytes, C-space):
;   [0..8]  R0..R8
;   [9]     SPR_EPC
;   [10]    SPR_ESP
;   [11]    SPR_ESR
;   [12]    SPR_ECAUSE
;   [13]    SPR_EADDR
;   [14]    SPR_PF_CAUSE
;   [15]    trap vector index (1..13)

  .bss
  .align 4
g_tf:
  .zero 64
g_trap_vec:
  .zero 4

  .text
_kstart:
  ; Relocate hardware SP to kernel shadow stack at machine 11,750,000 (frame ~5372)
  LC R0, 11750000
  MTSPR R0, 10
  MTSPR R0, 14     ; SPR_KSP = 11,750,000
  LMA R0, .ksp_ready
  MTSPR R0, 9
  LI R0, 0
  MTSPR R0, 11
  IRET
.ksp_ready:
  ; Set kernel C stack pointer R8 = 11,740,000 (C-space)
  LC R8, 11740000
  MOV R7, R8

  ; Zero kernel .bss using BFILL
  LMA R0, __bss_start
  LMA R2, __bss_end
  SUB R2, R2, R0
  CMPI R2, 0
  JNPX .kbss_done
  LI R1, 0
  BFILL R0, R1, R2
.kbss_done:
  ; Set SPR_VBR = 100 (inside reserved RAM 0..1093)
  LI R0, 100
  MTSPR R0, 5

  ; Install trap vector stubs at VBR + 3*vec (vectors 1..13)
  LMA R1, vec_illegal_op
  SW R1, R0, 3
  LMA R1, vec_priv_viol
  SW R1, R0, 6
  LMA R1, vec_prot_viol
  SW R1, R0, 9
  LMA R1, vec_bad_addr
  SW R1, R0, 12
  LMA R1, vec_div_zero
  SW R1, R0, 15
  LMA R1, vec_syscall
  SW R1, R0, 18
  LMA R1, vec_page_fault
  SW R1, R0, 39

  ; Call C kernel main
  CALL_SYM t5kern_main
  HALT

; Individual vector stubs record vector ID in SPR_SCRATCH (SPR 24) and jump to common handler
vec_illegal_op:
  PUSH R0
  LI R0, 1
  MTSPR R0, 24
  POP R0
  JMP_SYM trap_common

vec_priv_viol:
  PUSH R0
  LI R0, 2
  MTSPR R0, 24
  POP R0
  JMP_SYM trap_common

vec_prot_viol:
  PUSH R0
  LI R0, 3
  MTSPR R0, 24
  POP R0
  JMP_SYM trap_common

vec_bad_addr:
  PUSH R0
  LI R0, 4
  MTSPR R0, 24
  POP R0
  JMP_SYM trap_common

vec_div_zero:
  PUSH R0
  LI R0, 5
  MTSPR R0, 24
  POP R0
  JMP_SYM trap_common

vec_syscall:
  PUSH R0
  LI R0, 6
  MTSPR R0, 24
  POP R0
  JMP_SYM trap_common

vec_page_fault:
  PUSH R0
  LI R0, 13
  MTSPR R0, 24
  POP R0
  JMP_SYM trap_common

; Helper macro-style store of 32-bit reg into g_tf[slot] (R3=scratch, base in R0)
trap_common:
  ; Push all user GPRs onto kernel hardware shadow stack
  PUSH R8
  PUSH R7
  PUSH R6
  PUSH R5
  PUSH R4
  PUSH R3
  PUSH R2
  PUSH R1
  PUSH R0

  ; Save user R0..R8 into g_tf[0..8] via C helper? Better: pop into g_tf directly using R2=base
  ; Wait: we can pass a pointer to saved regs? Even cleaner: store R0..R8 in g_tf[0..8]
  ; Pop R0..R8 into g_tf using a small loop? No, just use R1 as value, R2 as &g_tf (machine addr)
  LMA R2, g_tf
  ; Save 9 registers popped in order R0..R8
  LI R4, 0
.save_loop:
  POP R1
  WRAPU R3, R1, 8
  ST R3, R2, 0
  LI R3, 8
  BSHR R3, R1, R3
  WRAPU R3, R3, 8
  ST R3, R2, 1
  LI R3, 16
  BSHR R3, R1, R3
  WRAPU R3, R3, 8
  ST R3, R2, 2
  LI R3, 24
  BSHR R3, R1, R3
  WRAPU R3, R3, 8
  ST R3, R2, 3
  ADDI R2, R2, 4
  ADDI R4, R4, 1
  CMPI R4, 9
  JNX .save_loop

  ; Save SPR_EPC(9), SPR_ESP(10), SPR_ESR(11), SPR_ECAUSE(12), SPR_EADDR(13), SPR_PF_CAUSE(19), vec(SPR_SCRATCH=24)
  MFSPR R1, 9
  CALL_SYM .store_u32_r2
  MFSPR R1, 10
  CALL_SYM .store_u32_r2
  MFSPR R1, 11
  CALL_SYM .store_u32_r2
  MFSPR R1, 12
  CALL_SYM .store_u32_r2
  MFSPR R1, 13
  CALL_SYM .store_u32_r2
  MFSPR R1, 19
  CALL_SYM .store_u32_r2
  MFSPR R1, 24
  CALL_SYM .store_u32_r2

  ; Set up kernel C stack
  LC R8, 11740000
  MOV R7, R8
  LA R0, g_tf
  CALL_SYM t5kern_trap_c

  ; Restore SPR_EPC(9), SPR_ESP(10), SPR_ESR(11) from g_tf[9..11]
  LMA R2, g_tf
  ADDI R2, R2, 36
  CALL_SYM .load_i32_r2
  MTSPR R1, 9
  CALL_SYM .load_i32_r2
  MTSPR R1, 10
  CALL_SYM .load_i32_r2
  MTSPR R1, 11

  ; Reload user R0..R8 from g_tf[0..8] by pushing R8..R0 onto hw stack then popping
  LMA R2, g_tf
  ADDI R2, R2, 32
  LI R4, 9
.rest_loop:
  LT R1, R2, 3
  MULI R1, R1, 256
  LT R3, R2, 2
  ADD R1, R1, R3
  MULI R1, R1, 256
  LT R3, R2, 1
  ADD R1, R1, R3
  MULI R1, R1, 256
  LT R3, R2, 0
  ADD R1, R1, R3
  WRAPS R1, R1, 32
  PUSH R1
  SUBI R2, R2, 4
  SUBI R4, R4, 1
  CMPI R4, 0
  JPX .rest_loop

  POP R0
  POP R1
  POP R2
  POP R3
  POP R4
  POP R5
  POP R6
  POP R7
  POP R8
  IRET

.store_u32_r2:
  WRAPU R3, R1, 8
  ST R3, R2, 0
  LI R3, 8
  BSHR R3, R1, R3
  WRAPU R3, R3, 8
  ST R3, R2, 1
  LI R3, 16
  BSHR R3, R1, R3
  WRAPU R3, R3, 8
  ST R3, R2, 2
  LI R3, 24
  BSHR R3, R1, R3
  WRAPU R3, R3, 8
  ST R3, R2, 3
  ADDI R2, R2, 4
  RET

.load_i32_r2:
  LT R1, R2, 3
  MULI R1, R1, 256
  LT R3, R2, 2
  ADD R1, R1, R3
  MULI R1, R1, 256
  LT R3, R2, 1
  ADD R1, R1, R3
  MULI R1, R1, 256
  LT R3, R2, 0
  ADD R1, R1, R3
  WRAPS R1, R1, 32
  ADDI R2, R2, 4
  RET

; void k_enter_user(int entry_mach, int user_csp, int user_hwsp, int ps_strings)
; Args: R0=entry_mach, R1=user_csp, R2=user_hwsp, [R8+0]=ps_strings
k_enter_user:
  ; Load ps_strings from [R8 - 1093 .. -1090] into R4
  LT R4, R8, -1090
  MULI R4, R4, 256
  LT R3, R8, -1091
  ADD R4, R4, R3
  MULI R4, R4, 256
  LT R3, R8, -1092
  ADD R4, R4, R3
  MULI R4, R4, 256
  LT R3, R8, -1093
  ADD R4, R4, R3
  WRAPS R4, R4, 32

  MTSPR R0, 9     ; SPR_EPC = entry_mach
  MTSPR R2, 10    ; SPR_ESP = user_hwsp
  LI R3, 27       ; SPR_ESR = 27*PRIV(1) -> User mode, IE=0
  MTSPR R3, 11
  MOV R8, R1      ; user C stack pointer
  MOV R7, R1      ; user FP
  MOV R0, R4      ; R0 = ps_strings
  LI R1, 0
  LI R2, 0
  LI R3, 0
  LI R4, 0
  LI R5, 0
  LI R6, 0
  IRET

; int k_fb_cmd(int cmd, int a0, int a1, int a2, int a3, int *err_out)
; Args: R0=cmd, R1=a0, R2=a1, [R8+0]=a2, [R8+4]=a3, [R8+8]=err_out
k_fb_cmd:
  PUSH R4
  PUSH R5
  OUT R1, 101     ; FB_ARG0
  OUT R2, 102     ; FB_ARG1
  ; Load a2 from [R8 + 0]
  LT R4, R8, -1090
  MULI R4, R4, 256
  LT R3, R8, -1091
  ADD R4, R4, R3
  MULI R4, R4, 256
  LT R3, R8, -1092
  ADD R4, R4, R3
  MULI R4, R4, 256
  LT R3, R8, -1093
  ADD R4, R4, R3
  WRAPS R4, R4, 32
  OUT R4, 103     ; FB_ARG2
  ; Load a3 from [R8 + 4]
  LT R4, R8, -1086
  MULI R4, R4, 256
  LT R3, R8, -1087
  ADD R4, R4, R3
  MULI R4, R4, 256
  LT R3, R8, -1088
  ADD R4, R4, R3
  MULI R4, R4, 256
  LT R3, R8, -1089
  ADD R4, R4, R3
  WRAPS R4, R4, 32
  OUT R4, 104     ; FB_ARG3
  ; Trigger command
  OUT R0, 100     ; FB_CMD
  IN R0, 105      ; FB_RET
  IN R4, 106      ; FB_ERR
  ; Load err_out pointer from [R8 + 8]
  LT R5, R8, -1082
  MULI R5, R5, 256
  LT R3, R8, -1083
  ADD R5, R5, R3
  MULI R5, R5, 256
  LT R3, R8, -1084
  ADD R5, R5, R3
  MULI R5, R5, 256
  LT R3, R8, -1085
  ADD R5, R5, R3
  WRAPS R5, R5, 32
  CMPI R5, 0
  JZX .fb_no_err
  WRAPU R3, R4, 8
  ST R3, R5, -1093
  LI R3, 8
  BSHR R3, R4, R3
  WRAPU R3, R3, 8
  ST R3, R5, -1092
  LI R3, 16
  BSHR R3, R4, R3
  WRAPU R3, R3, 8
  ST R3, R5, -1091
  LI R3, 24
  BSHR R3, R4, R3
  WRAPU R3, R3, 8
  ST R3, R5, -1090
.fb_no_err:
  POP R5
  POP R4
  RET

; int k_read_tryte_phys(int phys_addr)
k_read_tryte_phys:
  LT R0, R0, 0
  RET

; void k_write_tryte_phys(int phys_addr, int val)
k_write_tryte_phys:
  ST R1, R0, 0
  RET

; void k_write_word_phys(int phys_addr, int word_val)
k_write_word_phys:
  SW R1, R0, 0
  RET

; void k_set_ptbr_and_enable_paging(int ptbr_phys)
k_set_ptbr_and_enable_paging:
  MTSPR R0, 17    ; SPR_PTBR
  TLBFLUSH
  LI R1, 1
  MTSPR R1, 16    ; SPR_PG_EN = 1
  RET

; void k_tlb_flush(void)
k_tlb_flush:
  TLBFLUSH
  RET

; void k_set_tls(int tls_caddr)
k_set_tls:
  MTSPR R0, 23    ; SPR_TLS
  RET

; void k_halt(void)
k_halt:
  HALT

; void k_bfill_phys(int phys_addr, int val, int count)
k_bfill_phys:
  BFILL R0, R1, R2
  RET

; void k_bcopy_phys(int dst_phys, int src_phys, int count)
k_bcopy_phys:
  BCOPY R0, R1, R2
  RET

; void k_unpack_code_phys(int dst_phys, int src_phys, int n_trytes)
; Reads 2 bytes LE per tryte from src_phys, sign-extends 16-bit -> tryte, stores at dst_phys
k_unpack_code_phys:
  CMPI R2, 0
  JNPX .unpack_done
.unpack_loop:
  LT R3, R1, 0
  LT R4, R1, 1
  MULI R4, R4, 256
  ADD R3, R3, R4
  WRAPS R3, R3, 16
  ST R3, R0, 0
  ADDI R0, R0, 1
  ADDI R1, R1, 2
  SUBI R2, R2, 1
  CMPI R2, 0
  JPX .unpack_loop
.unpack_done:
  RET
