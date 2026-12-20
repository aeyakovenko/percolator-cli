# lean-svm audit surface: path from 18,314 to the minimum (percolator f41ccd7, lean-svm pin a35d0e9, upstream 10fbf9d)
LOC = statement-surface lines from `svm_surface.py`, strict graph, all-heads rule (SURFACE.md §6). Measured at f41ccd7 / a35d0e9 unless noted.

## 0. Where we are (measured 2026-12-20)
| root set | LOC | note |
|---|--:|---|
| today (chain + promise statements) | **18,314** | a81980f was 18,308. The +6 is spill validators. 12,881 of it is compiler. |
| promises + link (restated chain) | **5,169** | +130 vs a81980f. The genesis statements (`initDex_establishes_globalInv` ×3) pull in CryptoPda's second SHA-256 model. |
| MIN: chain vocabulary (a)–(e) | 3,981 | unchanged |
| MIN-A: promises over machine outcomes | 2,423 | unchanged |
| promises + link + `SourceCorrespondenceOn` kept as a premise | 5,589 | Stage B below |
| … + `CursorSourceObligations` also kept | 6,338 | Stage A below |
lean-svm a35d0e9 → 10fbf9d (b3780e3, a65563e, 25d5553, 706e602, 10fbf9d): every figure above is identical. No upstream commit moves the statement surface.

## 1. The blocker, re-sized: most of "step 2" exists; five residuals remain
**Already in lean-svm (proof-only, composed):**
- `fullCursorReplay_to_checkedArtifact_on` (StrictElfDischargeCursor:154) composes the lowering, optimizer and machine validators with ELF readback, giving MachineHalts, no-trap and determinism.
- `toRuntimeAdmissibility` (frame layout + spill certificates M10–M12) and `toCursorObligations` (`cursorConditions_of_replay`). `toCheckedCursorRuntimeObligations` produces SURFACE.md's obligations from a cert, `RuntimeInputContract` and the residuals below.
- `assemble_sound` (generic). `ElfReplay` (chunked TextChunkWitness, `emitElf_of_replay`).
- `ChainRefines.of_assembledMachine` (Svm/Chain:283; the minimal statement, with its `hOk` / `hErr` premises).
- `witnessFullCursorCert`: a closed, kernel-checked cert, but for a 4-instruction toy.
- `CertificateReify` (chunked reifier, #169 M5) and `MachineReplayFast` (kernel-reducible list mirrors).
So SURFACE.md §2's "step 2 does not exist" overstates the gap. Percolator already states its chain theorems with a quantified `cert`, `hSource` and `hSrc` (`TypedCertifiedCore:106`, `PromiseCertifiedForward:189`). Upstream's `ChainRefines` measures 4,018 with the 12 entrypoints (MIN 3,981 + 37 for the rodata overlay), so it is the right target. What is missing is this list, against `hOk` / `hErr`:

| # | residual | what it is | route | estimate |
|---|---|---|---|---|
| R1 | closed cert per program | a literal `FullCursorReplayCertificate` whose validator fields close in the kernel (`native_decide` adds an axiom, so it is out) | elaborator: native compile, then `CertificateReify`, then chunked `decide +kernel` | monolithic: **infeasible** (OOM, §1a); chunked: 2–4 wk for the mirrors |
| R2 | glue into `of_assembledMachine` | `privEq` is a ghost choice: transport `MachineHalts` across `Input.privateRegion` and show `cursorSpillPriv < ACC_MEM_LO`. `ChainExecSpec` gives `CursorRuntimeInput` (spEq, rodata and roBound hold by `decide`; cpiPriv from `cpiTcb`). The `hAbi` closure. `uniqueLabels` / `insnRegsFit4` / `callOffsetsFitInt32` / `noSyscallCollision` on the cert insns. | proofs once | 300–500 L, 2–3 d |
| R3 | the cert's two ∀-Prop fields | `syscallPreservesRodata` is trivial for all 8 shipped ELFs (no .rodata). `hostSafe` = `HostSafePriv` over reachable IR syscalls. Checkers exist for log64 and clock (ReplaySyscall, 76 L); `invoke_signed_c` is partly covered by #110 SpillReachability; `sha256` and `try_find_program_address` are open. | static checker + soundness, once | 1–2 wk |
| R4 | `CursorSourceObligations` (track, bump, acc, extra) | Mono-IR reachability invariants: every boundary raw load and every sha256 slice lands in account memory or a declared live stack allocation, and the bump pointer stays aligned with headroom. This is source memory safety. | a Mono abstract-interpretation certificate proved once (preferred), or per-program proofs | 2–4 wk; **+749 LOC while it stays a premise** |
| R5 | `SourceCorrespondenceOn` (front end) | The Lean LCNF → Mono extraction is TCB (CertifyBase docstring: "Remaining TCB: Lean MetaM LCNF Mono extraction"). The only discharges are hand symbolic executions of toys; `extracted_dispatcher_correspondence` takes 70 L for a 3-way dispatcher. No Percolator program has one. | see §2, row 0 | the dominant risk; **+420 LOC while it stays a premise** |

**Staged plan (each stage is a strict improvement; premises only shrink):**
- **A.** R1 + R2 + R3, with R4 and R5 left as explicit premises of `ChainRefines` → **6,338** (−65%).
- **B.** R4 → 5,589.
- **C.** R5 → 5,169.
- **§3 quick wins** on top → **4,461** (MIN 2,952, MIN-A 1,394).

### 1a. Is in-kernel validation feasible? Measured on the real ELFs (`svm-min-proto`, Lean 4.36.0, `decide +kernel`, single thread)
| probe | input | result |
|---|---|---|
| `verifyCertifiedElfBytes` (verbatim copy), ByteArray literal | 1,360-byte ELF made from the insurance .text | **OOM at 29.7 GB after 138 s** |
| same, hex-decoded | insurance_module.so, 28,056 B, sha 6602dad3… (= Percolator's pinned hex) | killed at 41 GB / 7 CPU-min |
| linear opcode + jump-target scan, `List UInt8` from hex | insurance .text, 3,465 words | killed at 44 GB / 6.5 CPU-min |
| same scan, `.text` as `List Nat` 64-bit words (kernel GMP) | insurance 3,465 words / percolator.so 14,166 words | **14.5 s / 1.5 GB; 38 s / 3.5 GB** |
| literal elaboration, `List Nat` words | 3,465 / 14,166 words | 4.2 s / 26.5 s |
| **real** `validateLowerProgramABI` (lean-svm a35d0e9 built, Program × LowerEvidence reified by `toExpr` as in CheckedCounter) | `checkedCounter`: 13 nodes, 3 blocks | **1.1 s / 2.4 GB** |
| **real** `validateLowerProgramABICursorScratch`, same method | `Percolator.InsuranceModule` (f41ccd7): 3,966 nodes, 31 helpers, cursor; lowering 67 s, reification 162 s / 4.6 GB; validator accepts natively | **OOM at 50.8 GB after 316 s** |

Reading:
- The kernel cannot evaluate `ByteArray` / `String` code at Percolator scale, not even a 1 KB readback. Today's validators use `ByteArray`, `String` labels and `Std.HashMap` (in `FuncCert`).
- Nat-word, list-based mirrors are feasible for linear checks.
- R1 therefore needs (i) kernel-friendly mirrors of the four validators, **chunked per node / block into separate theorems**: a counter-sized check takes ~1 s, while the monolithic check on 3,966 nodes OOMs. MachineReplayFast and the per-field `LowerProgramReplay` are the precedent. and (ii) the ELF link proved **once**: `verifyCertifiedElfBytes (elfHeaderPrefix ro n ++ t ++ elfSectionSuffix ro n) t ro = .ok ()`. Per-program readback is infeasible.
- Next probe: time one per-node chunk of the insurance lowering cert. If ~0.1–1 s per node, that is 7–60 CPU-min per program, parallel across `lake` jobs.

## 2. Verified compiler, zero audit LOC (owner Q1b)
Goal: the auditor reads source semantics, sBPF + ELF semantics, the runtime TCB and one theorem. Each pass is either (a) proved once or (b) checked by a once-proved validator that runs in the kernel. Neither the pass definitions nor the validators are ever in the statement (the de Bruijn criterion).

| pass | today | existing proofs | cheapest zero-LOC route | estimate |
|---|---|---|---|---|
| 0. Lean LCNF → Mono (extraction) | **TCB**, per-program `SourceCorrespondence` premise | toy symbolic executions only | **(a′) deep source:** write handlers in a declared DSL whose denotation *is* the SolanaM program (AnTT `Decl` / `dB-ok`, proved once in ~2 h there) and compile from the declaration, not from LCNF. Alternatively (b) a per-program Mono symbolic-execution tactic. | (a′) 3–6 wk plus porting the Impls; (b) open-ended |
| 1. lowering Mono → IR | (b) `validateLowerProgramABICursorScratch`, composed, native | `cursor_sound_checked` + `cursorConditions_of_replay`; plus *uncomposed* generic emitter lemmas (`emitStmt_cmp_sound`, `lowerDivModScalar_32_sound`, …: PURGE.md's 505 stage theorems; the TSV lists 942 candidates, 377 of them in regression or self-test files) | (b) with kernel mirrors (R1). (a) would mean finishing the emitter lemmas into one `lower_sound`. | (b) 2–3 wk; (a) 6+ wk |
| 2. SSA optimizer | (b) `validateOptProgram`, composed | `validateOptProgram_solana_sound` | (b) with kernel mirror: the trace is 138–312 steps per program | 1 wk |
| 3. regalloc / codegen / spills | (b) `validateMachineProgram` + M10–M12 certs, composed | sound; `MachineReplayFast` mirrors exist | (b) with kernel mirror. Swap `Std.HashMap` for an assoc list or tree. | 1–2 wk |
| 4. assemble | (a) **done**: `assemble_sound` | — | keep | 0 |
| 5. ELF write | (b) readback per program, infeasible in the kernel (§1a) | `emitElf_of_replay` | **(a)**: one generic readback lemma over `elfHeaderPrefix ++ t ++ elfSectionSuffix` (AnTT `ElfRt`: 300 L, mostly generated) | 3–5 d |
| 6. peephole | **off**: certify ships the pre-peephole ELF | `verifiedPeepholeOptimize_sound` (`MachineHalts` ↔, for all programs) existed at be6aa01: shrink, fallthrough, branch inversion, straight-pair; 7 files, 2,453 L, purged in 7ca3081 | **(a)**: restore it and compose. **The 7 purged files compile unchanged at a35d0e9** (69 jobs, 0 warnings, axioms clean, probed). Halting ↔ plus `rawMachineHalts_no_trap` gives no-trap. Production `peepholePass` has more rewrites, and `bbValueTrackPass` is unverified: prove the missing rules, or ship only the verified subset. | restore 0 d + compose ~1 d; `bbValueTrack` 1–2 wk |

Ranked:
1. ELF readback lemma (5, cheap).
2. Kernel mirrors for 2 and 3 (the precedent exists).
3. Peephole (6) via restore.
4. Lowering (1) via TV mirrors.
5. Front end (0) via a deep-source DSL. Only this removes the last per-program premise. AnTT transferred the layering (one semantics, a definitional declaration layer, theorems proved once, `compileT-ok`, the ELF round trip). Its optimizer proofs were deleted by the owner, not carried over.

## 3. Quick wins, measured with `--cut` (Δ LOC: today / promises+link / MIN / MIN-A)
| refactor | Δ | risk |
|---|---|---|
| `solanaSyscallSem` limited to the **5 syscalls the shipped ELFs call** (clock, invoke_signed_c, log_64, sha256, try_find_pda; read from the call hashes of the 8 round-16 `.so` files, which match the programs' closure) | **−536 / −531 / −551 / −551** | low. Only this row moves *today*. |
| ↳ blake3 / keccak / secp256k1 arms only (SURFACE §4) | −467 / −467 / −467 / −467 | low |
| `defaultCpiHandler` out of the `SvmState` / `SvmMeta` defaults and `serializeTx` | 0 / 0 / −412 / −412 | low; `cpi` is already quantified |
| CryptoPda's `Verify.sha256` replaced by `LeanSVM.Sha256.hash` (a proved-equal copy, CryptoPda:660) | 0 / **−118** / 0 / 0 | trivial |
| syscalls keyed by hash, so `murmur3_32` / `knownSyscalls` move to proofs | 0 / −41 / −41 / −41 | low |
| raw jump offsets instead of `"off:…"` label strings | 0 / −18 / −18 / −18 | medium (decoder change) |
| all of the above | today 17,778 · **promises+link 4,461 · MIN 2,952 · MIN-A 1,394** | |
| audit the generated `svm_struct` / `svm_accounts` defs instead of the elaborators (SURFACE §4) | about −444 more | medium |
| SHA fields out of `CheckedArtifact` (owner: no SHA in Lean) | −21 on today | low value: the runtime `Sha256` stays for `sol_sha256` |

## 4. Svm/Spec split (= what Percolator's statements reach, after §3; LOC from the all-cuts promises+link closure)
| file | contents | LOC |
|---|---|--:|
| `Spec/Isa` | `SBPF.{Reg,Insn,AluOp,JmpCond}`, `MachState`, load / store, `execInsnChecked`, `evalAlu*Checked`, `evalJmpCond`, RawDecoder decode half, `rawStepAt` … `RawMachineHalts`, `RodataMirror` | 379 |
| `Spec/Elf` | `verifyCertifiedElfBytes`, `elfReadLE` (or nothing at all once §2.5's lemma lands) | 64 |
| `Spec/Syscalls` | `SvmMeta`, `solanaSyscallSem` (5 arms), the 5 `sys*`, `Sha256` | 269 |
| `Spec/Abi` | `Input` (minus `privateRegion`), `Output`, `InputRep`, `RuntimeInputContract`, `serializeTxWithCpiSp`, `machineSvmState`, `AccMemEq` | 332 |
| `Spec/Account` | World's `Chain`, `TxAccMeta`, `commitTx`, `serializeTx`; `ProgramTrace`; Token2022 helpers used by Core | 493 |
| `Spec/Cpi` | `CpiInvocation`, `decodeCpiInvocation`, `cpiWriteWindowOf`, `sysInvokeSignedC`, `VerifyCpiHandler`, plus the CalleeLink types the promises name (`defaultCpiHandler` stays: `CpiPolicyAgave`) | 1,248 |
| `Spec/SolanaM` | `SvmState`, `SolanaM`, `runEntry`, memory primitives | 357 |
| `Spec/Query` | Query core, `Layout`, typed struct / accounts (elaborators until generated defs are audited) | 1,063 |
| misc (Math, ConstructiveChainAuto views) + compiler leak (`IRSyscallSem`, `writeByte`, `zeroExt32`, `AccMemEq.readU*`) | | 228 + 28 |
| **total** | equals the 4,461 promises+link figure (the MIN subset is 2,952) | **4,461** |
Today's `Svm/Spec` (the clean-room `Db` / `Ix` / `Reach` DSL, 273 L, 0 Percolator uses) is not this. Either move it to examples, or make it the target of a refinement from `Spec/Account`.
## 5. Upstream tracking (re-measure when Percolator's pin moves)
| svm rev | today / plink / MIN / MIN-A | note |
|---|---|---|
| a35d0e9 (pin) | 18,314 / 5,169 / 3,981 / 2,423 | at f41ccd7 |
| b3780e3, a65563e, 25d5553, 706e602, 10fbf9d | identical | World +648, Token2022Cpi, Checker; none of it is reached by today's statements |

## 6. Draft comment for lean-svm#124
> Surface update (percolator-cli `proof-ledger/lean-svm-surface/PLAN.md`, percolator f41ccd7, pin a35d0e9; 10fbf9d measures the same): **today 18,314**, promises + link 5,169, minimal chain vocabulary 3,981.
> Most of "RuntimeInputContract ⇒ cursor obligations" already exists: `fullCursorReplay_to_checkedArtifact_on` and `toCheckedCursorRuntimeObligations` discharge everything except five residuals.
> (R1) a closed cert per program; (R2) glue into `ChainRefines.of_assembledMachine` (`privEq` is a ghost choice); (R3) the cert's `hostSafe` (`HostSafePriv` for invoke_signed_c / sha256 / try_find_pda); (R4) `CursorSourceObligations` (source memory safety); (R5) `SourceCorrespondenceOn`, i.e. the LCNF → Mono front end.
> Ask: instantiate `of_assembledMachine` with R4 and R5 as explicit premises. That alone takes the surface from 18,314 to **6,338**; discharging R4 gives 5,589, R5 gives 5,169.
> Kernel feasibility, measured on the real artefacts: the real `validateLowerProgramABICursorScratch` on the reified InsuranceModule cert (3,966 nodes) **OOMs at 50.8 GB**, while on the 13-node counter it takes 1.1 s. `verifyCertifiedElfBytes` OOMs (29.7 GB) on a 1.3 KB ELF. A linear check over `.text` as `List Nat` words takes 14.5 s (insurance) / 38 s (percolator.so). So: (i) prove the ELF readback once, for `elfHeaderPrefix ++ t ++ elfSectionSuffix`; (ii) give the validators kernel mirrors without ByteArray / String / HashMap, chunked into per-node / per-block theorems.
> Peephole: `verifiedPeepholeOptimize_sound` (be6aa01, purged in 7ca3081) is a proved-once `MachineHalts ↔`, and its 7 files compile unchanged at a35d0e9. Restore it and compose it through `of_assembledMachine`, instead of shipping peephole-off. `bbValueTrackPass` needs proofs or must be dropped.
> Quick wins, measured: limit `solanaSyscallSem` to the 5 syscalls the shipped ELFs call (−536 today); take `defaultCpiHandler` out of the `SvmMeta` defaults (−412 MIN); CryptoPda `sha256` := `Sha256.hash` (−118); key syscalls by hash (−41); raw jump offsets (−18). Together: promises + link 4,461, MIN 2,952, MIN-A 1,394.
> `Svm/Spec` should be the file split in PLAN.md §4 (4,461 LOC, 8 files), not the clean-room DSL.
## 7. Method
- `plan-tools/meas.sh TAG [--cut …]` prints today / plink / MIN / MIN-A / prog; `plan-tools/cuts.sh` holds the edge sets (DC, SY, SY5, RJ, MH, PDA). Front-end premise roots = `roots-minimal.tsv` + `ExecutionContract.SourceCorrespondenceOn` (+ `StrictElfDischargeCursor.CursorSourceObligations`). Used syscalls: `plan-tools/syscalls.py <dir of .so>` (murmur3 of `call imm`, src=0). Kernel probes: `plan-tools/mkelf.py` + `/home/ubuntu/build-tree/svm-min-proto/Proto/*` (local, not pushed).
