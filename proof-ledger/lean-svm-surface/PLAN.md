# lean-svm audit surface: path from 18,314 to the minimum (percolator f41ccd7, lean-svm pin a35d0e9, upstream head 2111630)
LOC = statement-surface lines from `svm_surface.py`, strict graph, all-heads rule (SURFACE.md §6). Measured at f41ccd7 / a35d0e9 unless noted.

## 0. Where we are (measured 2026-12-20)
| root set | LOC | note |
|---|--:|---|
| today (chain + promise statements) | **18,314** | a81980f was 18,308 at the same pin. The +6 is new Percolator roots (genesis: `pdaDerive_eq_createProgramAddressBytes`, `nativeMintPubkey`, `bytesToPubkey_pubkeyToBytes`). 12,881 of it is compiler. |
| promises + link (restated chain) | **5,169** | +130 vs a81980f. The genesis statements (`initDex_establishes_globalInv` ×3) pull in CryptoPda's second SHA-256 model. |
| MIN: chain vocabulary (a)–(e) / MIN-A: promises over machine outcomes | 3,981 / 2,423 | unchanged |
| promises + link + `SourceCorrespondenceOn` kept as a premise | 5,589 | Stage B below |
| … + `CursorSourceObligations` + `HostRespectsPrivate` (as `cpiTcb`) | 6,363 | Stage A below. The premises also name per-program literals (`cert.lowerReplay.ctx`, `cursorBundle`, the Mono program); that is machine-generated data the LOC tool does not count. |

Upstream a35d0e9 → 2111630 (b3780e3 … 10fbf9d, 2111630): every figure is identical, since World +648, Token2022Cpi and Checker are unreached. Per-pin rows are in `svm-track.tsv`.

## 1. The blocker, re-sized: most of "step 2" exists; five residuals remain
**Already in lean-svm (proof-only, composed):**
- `fullCursorReplay_to_checkedArtifact_on` (StrictElfDischargeCursor:154) composes the lowering, optimizer and machine validators with ELF readback, giving MachineHalts, no-trap and determinism. `toRuntimeAdmissibility` (frame layout + spill certificates M10–M12) and `toCursorObligations` (`cursorConditions_of_replay`). `toCheckedCursorRuntimeObligations` produces SURFACE.md's obligations from a cert, `RuntimeInputContract` and the residuals below. `assemble_sound` (generic); `ElfReplay` (chunked, `emitElf_of_replay`); `ChainRefines.of_assembledMachine` (Svm/Chain:283, the minimal statement, with `hOk` / `hErr` premises); `witnessFullCursorCert` (closed and kernel-checked, but a 4-instruction toy); `CertificateReify` (#169 M5); `MachineReplayFast` (kernel list mirrors).
So SURFACE.md §2's "step 2 does not exist" overstates the gap. Percolator already states its chain theorems with a quantified `cert`, `hSource` and `hSrc` (`TypedCertifiedCore:106`, `PromiseCertifiedForward:189`). Upstream's `ChainRefines` measures 4,018 with the 12 entrypoints (MIN 3,981 + 37 for the rodata overlay), so it is the right target. What is missing is this list, against `hOk` / `hErr`:

| # | residual | what it is | route | estimate |
|---|---|---|---|---|
| R1 | closed cert per program | a literal `FullCursorReplayCertificate` whose validator fields close in the kernel (`native_decide` adds an axiom, so it is out) | elaborator: native compile, then `CertificateReify`, then chunked `decide +kernel` | monolithic: infeasible (OOM). Chunked lowering-node checks: ~1.2 s/node at a flat 3.4 GB; `.text` encoding: ~90 s (§1a). Open: facts equality (lean-svm change) and 4 validators unmeasured. 2–4 wk, soft |
| R2 | glue into `of_assembledMachine` | `privEq` is a ghost choice: transporting `MachineHalts` across `Input.privateRegion` is `Iff.rfl` (probed: `initState` ignores it); it remains to show `cursorSpillPriv < ACC_MEM_LO`. `ChainExecSpec` gives `CursorRuntimeInput` (spEq, rodata and roBound hold by `decide`; cpiPriv from `cpiTcb`). The `hAbi` closure. `uniqueLabels` / `insnRegsFit4` / `callOffsetsFitInt32` / `noSyscallCollision` on the cert insns. | proofs once | 300–500 L, 2–3 d |
| R3 | the cert's two ∀-Prop fields | `syscallPreservesRodata` is trivial for all 8 shipped ELFs (no .rodata). `hostSafe` = `HostSafePriv` over reachable IR syscalls. Checkers exist for log64 and clock (ReplaySyscall, 76 L); `invoke_signed_c` is partly covered by #110 SpillReachability; `sha256` and `try_find_program_address` are open (from a filename grep: soft). | static checker + soundness, once | 1–2 wk (soft) |
| R4 | `CursorSourceObligations` (track, bump, acc, extra) | Mono-IR reachability invariants: every boundary raw load and every sha256 slice lands in account memory or a declared live stack allocation, and the bump pointer stays aligned with headroom. This is source memory safety. | a Mono abstract-interpretation certificate proved once (preferred), or per-program proofs | 2–4 wk; **+749 LOC while it stays a premise** |
| R5 | `SourceCorrespondenceOn` (front end) | The Lean LCNF → Mono extraction is TCB (CertifyBase docstring: "Remaining TCB: Lean MetaM LCNF Mono extraction"). The only discharges are hand symbolic executions of toys; `extracted_dispatcher_correspondence` takes 70 L for a 3-way dispatcher. No Percolator program has one. | see §2, row 0 | the dominant risk; **+420 LOC while it stays a premise** |

**Staged plan (each stage is a strict improvement; premises only shrink):**
- **A.** R1 + R2 + R3, with R4 and R5 left as explicit premises of `ChainRefines` → **6,363** (−65%).
- **B.** R4 → 5,589. **C.** R5 → 5,169.
- **§3 quick wins** on top → **4,461** (MIN 2,952, MIN-A 1,394).

### 1a. Is in-kernel validation feasible? Measured on the real ELFs (`svm-min-proto`, Lean 4.36.0, `decide +kernel`, single thread)
| probe (real lean-svm a35d0e9 code unless noted; Percolator data reified by `toExpr` as in CheckedCounter) | result |
|---|---|
| `verifyCertifiedElfBytes`, ByteArray literal, 1,360-byte ELF from the insurance .text / the real 28 KB ELF hex-decoded | **OOM 29.7 GB at 138 s** / killed at 41 GB |
| toy linear opcode + jump scan over the insurance .text: as `List UInt8` / as `List Nat` 64-bit words (kernel GMP) | killed at 44 GB / **14.5 s, 1.5 GB** (percolator.so, 14,166 words: 38 s, 3.5 GB) |
| `validateLowerProgramABI`, checkedCounter (13 nodes, 3 blocks) | **1.1 s** |
| `validateLowerProgramABICursorScratch`, InsuranceModule (3,966 nodes, 31 helpers; lowering 67 s, reify 162 s; accepts natively), monolithic | **OOM 50.8 GB at 316 s** |
| its parts, under a 16 GB cgroup cap: `checkMonoProgram` · `checkProgramCFG` (and the `…Fast` mirror) · `computeRegFacts` in the kernel | 8 s · 41 s, 7.5 GB (40 s) · **OOM at the cap** |
| facts computed natively and supplied as data (718 blocks, 12,688 reg facts): `checkRegFacts` · `checkNarrowFacts` | **149 s** · OOM at the cap |
| per-node `checkCursorScratchNodeCertWithTbl` (tables built in the kernel): 1 / 8 / 64 nodes in one theorem | 1.7 s / **64 s, 12.5 GB** / OOM at the cap |
| **same check, one theorem per node, with facts and ABI tables computed natively and supplied as data, `Elab.async false`**: 16 consecutive nodes / 64 nodes sampled every 62nd | 0.15–1.3 s each, flat 3.1 GB / **mean 1.2 s, max 4.5 s, flat 3.4 GB** (list `drop` overhead ≤ 0.12 s) |
| tie the data to the code: `helperOutSummaries insP insNF = outs` · `(buildABITables ctx).modes / .scalarOk / .suspended = …` · `.badBodyNodes.length` | 15 s · 17 / 18 / 45 s (≤ 11.4 GB) · 20 s |
| `.text` link: `encodeSegment labels 0 0 0 (insns.take n)` succeeds, real insurance insns (3,873 insns, 382 String labels) | n = 64: ~1.5 s · n = 512: 12 s, 4.8 GB, so ~90 s for the whole program in 512-insn chunks |

Reading:
- Run naively, today's validator code fails: about 8 s and 1.5 GB per node in one theorem, as the kernel caches every result, and 64 async theorems in one file also blew the cap (they run in parallel). **Supplying the per-program facts and tables as data, with one sequential theorem per node, makes the same unmodified code feasible: about 1.2 s per node at a flat 3.4 GB.**
- Insurance lowering, extrapolated: about 80 CPU-min (3,966 nodes; the sample rises with node index, so treat this as a floor; Core is not sampled: reifying it through the interpreter hit the 16 GB cap after 605 s, so it needs the native `lean-svm` exe to dump the cert), plus checkRegFacts 149 s, CFG 41 s, Mono WF 8 s, table ties ~3 min and encodeSegment ~90 s.
- **Facts equality is the catch.** The cert needs `hRegFacts : … = computeRegFacts target`, and computing that in the kernel OOMs. But `cursor_sound_checked` already accepts any `CheckedRegFacts` / `CheckedNarrowFacts`, which are per-function chunked (`CheckedRegFacts.ofParts`). So the change for lean-svm is to drop the two `= compute…` fields and give the capstone the checked-facts path.
- **Verdict: the lowering node check and the `.text` encoding are feasible.** R1 is still open on that facts change, on checkNarrowFacts (OOMs whole; needs splitting per function), and on the opt / machine-replay / spill / bundle validators, which are not yet measured.
- `ByteArray` / `String` code fails even at 1 KB. Nat-word, list-based code is linear and cheap. R1 therefore needs (i) facts and tables **supplied as data and only checked**; computing them in the kernel is what OOMs. Nat-keyed **mirrors** (no ByteArray / String keys / `Std.HashMap`) are an optimization on top, not a precondition. (ii) The checks must be **chunked into many small theorems**, so the per-theorem cache resets. MachineReplayFast and the per-field `LowerProgramReplay` are the precedent.
- (iii) The ELF link must be **proved once**. Either a generic lemma `verifyCertifiedElfBytes (elfHeaderPrefix ro n ++ t ++ elfSectionSuffix ro n) t ro = .ok ()` (AnTT's `ElfRt`: 300 L), or define `ELF := elfHeaderPrefix ∅ TEXT.size ++ TEXT ++ …` and check sha256sum off-chain. Mirror size: the four validators' code closures are lowering 8,089, opt 1,269, machine 1,403, spill 1,954 and cursor bundle 2,482 (11,038 union). Only the data-structure layer needs mirroring, plus `mirror = original` proofs. MachineReplayFast is 1,463 L for the CFG/edge part. Estimate 3–5K L, 3–6 wk, only if the chunked check is too slow for CI. All of it is proof-side; it never enters the statement.

## 2. Verified compiler, zero audit LOC (owner Q1b)
Goal: the auditor reads source semantics, sBPF + ELF semantics, the runtime TCB and one theorem. Each pass is either (a) proved once or (b) checked by a once-proved validator that runs in the kernel. Neither the pass definitions nor the validators are ever in the statement (the de Bruijn criterion).

| pass | today | existing proofs | cheapest zero-LOC route | estimate |
|---|---|---|---|---|
| 0. Lean LCNF → Mono (extraction) | **TCB**, per-program `SourceCorrespondence` premise | toy symbolic executions only | **(a′) deep source:** write handlers in a declared DSL whose denotation *is* the SolanaM program (AnTT `Decl` / `dB-ok`, proved once in ~2 h there) and compile from the declaration, not from LCNF. Alternatively (b) a per-program Mono symbolic-execution tactic. | (a′) 3–6 wk plus porting the Impls; (b) open-ended |
| 1. lowering Mono → IR | (b) `validateLowerProgramABICursorScratch`, composed, native | `cursor_sound_checked` + `cursorConditions_of_replay`; plus *uncomposed* generic emitter lemmas (`emitStmt_cmp_sound`, `lowerDivModScalar_32_sound`, …: PURGE.md's 505 stage theorems, per PURGE.md at 6d698df and not re-measured; the TSV lists 942 candidates, 377 of them in regression or self-test files) | (b) with kernel mirrors (R1). (a) would mean finishing the emitter lemmas into one `lower_sound`. | (b) 2–3 wk; (a) 6+ wk |
| 2. SSA optimizer | (b) `validateOptProgram`, composed | `validateOptProgram_solana_sound` | (b) with kernel mirror: the trace is 138–312 steps per program | 1 wk |
| 3. regalloc / codegen / spills | (b) `validateMachineProgram` + M10–M12 certs, composed | sound; `MachineReplayFast` mirrors exist | (b) with kernel mirror. Swap `Std.HashMap` for an assoc list or tree. | 1–2 wk |
| 4. assemble | (a) **done**: `assemble_sound` | — | keep | 0 |
| 5. ELF write | (b) readback per program, infeasible in the kernel (§1a) | `emitElf_of_replay` | **(a)**: one generic readback lemma over `elfHeaderPrefix ++ t ++ elfSectionSuffix` (AnTT `ElfRt`: 300 L, mostly generated) | 3–5 d |
| 6. peephole | **off**: certify ships the pre-peephole ELF | `verifiedPeepholeOptimize_sound` (`MachineHalts` ↔, for all programs) existed at be6aa01: shrink, fallthrough, branch inversion, straight-pair; 7 files, 2,453 L, purged in 7ca3081 | **(a)**: restore it and compose. **The 7 purged files compile unchanged at a35d0e9** (69 jobs, 0 warnings, axioms clean, probed). Halting ↔ plus `rawMachineHalts_no_trap` gives no-trap. Production `peepholePass` has more rewrites, and `bbValueTrackPass` is unverified: prove the missing rules, or ship only the verified subset. | restore 0 d + compose ~1 d; `bbValueTrack` 1–2 wk |

Ranked: (1) ELF readback lemma; (2) kernel mirrors for 2 and 3 (the precedent exists); (3) peephole restore; (4) lowering mirrors; (5) front end via a deep-source DSL, the only route that removes the last per-program premise. AnTT transferred the layering (one semantics, a definitional declaration layer, theorems proved once, `compileT-ok`, the ELF round trip); its optimizer proofs were deleted, not carried over.

## 3. Quick wins, measured with `--cut` (Δ LOC: today / promises+link / MIN / MIN-A)
| refactor | Δ | risk |
|---|---|---|
| `solanaSyscallSem` limited to the **5 syscalls the shipped ELFs call** (clock, invoke_signed_c, log_64, sha256, try_find_pda; read from the call hashes of the 8 round-16 `.so` files, which match the programs' closure) | **−536 / −531 / −551 / −551** | medium: lean-svm's own Examples (Blake3Secp256k1, CompilerRegression) use the dropped arms, so the table must become a per-program parameter rather than shrink globally. Only this row moves *today*. |
| `defaultCpiHandler` out of the `SvmState` / `SvmMeta` defaults and `serializeTx` | 0 / 0 / −412 / −412 | low; `cpi` is already quantified |
| CryptoPda's `Verify.sha256` replaced by `LeanSVM.Sha256.hash` (a proved-equal copy, CryptoPda:660) | 0 / **−118** / 0 / 0 | trivial |
| syscalls keyed by hash, so `murmur3_32` / `knownSyscalls` move to proofs | 0 / −41 / −41 / −41 | low |
| raw jump offsets instead of `"off:…"` label strings | 0 / −18 / −18 / −18 | medium (decoder change) |
| all of the above (SURFACE §4's blake3/keccak/secp-only cut: −467; SHA fields out of `CheckedArtifact`: −21 on today) | today 17,778 · **promises+link 4,461 · MIN 2,952 · MIN-A 1,394** | |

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
## 5. What an auditor reads at the end state (Stage C + §3), for Rust engineers
One Lean theorem per program, `ChainRefines ELF TEXT RODATA … dispatch`. For every transaction that the loader would hand the program (`RuntimeInputContract`: Agave's serialized input layout, stack pointer, no rodata clobber), and every CPI callee satisfying `cpiTcb`: if the Lean handler returns `ok` / `err e`, the deployed sBPF bytes halt with return code 0 / `e`, the account bytes come out identical, and execution never traps and is deterministic.
The auditor reads:
1. **The program.** `Percolator/<Prog>.lean` handlers (Rust-like `do` code over account bytes) plus the promises in `Audit/`.
2. **The machine and the program vocabulary**, 4,461 LOC of Lean definitions, no proofs (the §4 files):
   - the sBPF interpreter (`Spec/Isa` 379: decode, ALU, load/store, jumps; think `solana-sbpf`'s `interpreter.rs`);
   - the 5 syscalls the ELFs call (`Spec/Syscalls` 269);
   - the input/output ABI (`Spec/Abi` 332, = `entrypoint::deserialize` plus write-back);
   - accounts and the transaction commit (`Spec/Account` 493);
   - the CPI model the promises name (`Spec/Cpi` 1,248);
   - the language the handlers are written in: `SolanaM`, memory primitives (`Spec/SolanaM` 357), typed accounts / layouts (`Spec/Query` 1,063, 444 fewer if generated defs are audited instead of the elaborators), and Math / views (256).
   - The machine alone (Isa + Syscalls + Abi + Account) is ~1.5K; MIN-A with the §3 cuts is 1,394.
3. **The trust list:** the Lean kernel; the Solana loader and runtime (differential tests only, no model); `sha256sum` of the shipped `.so` against the Lean bytes; the CPI callee contract `cpiTcb`.

Not read: the compiler, optimizer, register allocator, peephole, validators, certificates, or any proof. Before Stage B / C, the premises stay readable and are flagged as such: `CursorSourceObligations` (+749), `SourceCorrespondenceOn` (+420, Mono IR semantics), and `HostRespectsPrivate` (+25).

## 6. Draft comment for lean-svm#124
> Surface update (percolator-cli `proof-ledger/lean-svm-surface/PLAN.md`, percolator f41ccd7, pin a35d0e9; 10fbf9d measures the same): **today 18,314**, promises + link 5,169, minimal chain vocabulary 3,981.
> Most of "RuntimeInputContract ⇒ cursor obligations" already exists: `fullCursorReplay_to_checkedArtifact_on` and `toCheckedCursorRuntimeObligations` discharge everything except five residuals.
> (R1) a closed cert per program; (R2) glue into `ChainRefines.of_assembledMachine` (`privEq` is a ghost choice); (R3) the cert's `hostSafe` (`HostSafePriv` for invoke_signed_c / sha256 / try_find_pda); (R4) `CursorSourceObligations` (source memory safety); (R5) `SourceCorrespondenceOn`, i.e. the LCNF → Mono front end.
> Ask: instantiate `of_assembledMachine` with R4 and R5 as explicit premises. That alone takes the surface from 18,314 to **6,363**; discharging R4 gives 5,589, R5 gives 5,169.
> Kernel feasibility, measured on the real artefacts (lowering and assembly only so far): the real `validateLowerProgramABICursorScratch` on the reified InsuranceModule cert (3,966 nodes) **OOMs at 50.8 GB**; on the 13-node counter it takes 1.1 s. With the facts and tables supplied as data and one theorem per node, the unmodified code takes ~1.2 s per node at a flat 3.4 GB: ~80 CPU-min for the insurance lowering cert (a floor; Core not yet sampled). Computing facts or tables in the kernel is what OOMs. `verifyCertifiedElfBytes` OOMs (29.7 GB) on a 1.3 KB ELF. A linear check over `.text` as `List Nat` words takes 14.5 s (insurance) / 38 s (percolator.so). So: (i) prove the ELF readback once, for `elfHeaderPrefix ++ t ++ elfSectionSuffix`; (ii) give the validators kernel mirrors without ByteArray / String / HashMap, chunked into per-node / per-block theorems.
> Peephole: `verifiedPeepholeOptimize_sound` (be6aa01, purged in 7ca3081) is a proved-once `MachineHalts ↔`, and its 7 files compile unchanged at a35d0e9. Restore it and compose it through `of_assembledMachine`, instead of shipping peephole-off. `bbValueTrackPass` needs proofs or must be dropped.
> Quick wins, measured: limit `solanaSyscallSem` to the 5 syscalls the shipped ELFs call (−536 today); take `defaultCpiHandler` out of the `SvmMeta` defaults (−412 MIN); CryptoPda `sha256` := `Sha256.hash` (−118); key syscalls by hash (−41); raw jump offsets (−18). Together: promises + link 4,461, MIN 2,952, MIN-A 1,394.
> `Svm/Spec` should be the file split in PLAN.md §4 (4,461 LOC, 8 files), not the clean-room DSL.
## 7. Method
- `plan-tools/meas.sh TAG [--cut …]` prints today / plink / MIN / MIN-A / prog; `plan-tools/cuts.sh` holds the edge sets (DC, SY, SY5, RJ, MH, PDA). Front-end premise roots = `roots-minimal.tsv` + `ExecutionContract.SourceCorrespondenceOn` (+ `StrictElfDischargeCursor.CursorSourceObligations`). Used syscalls: `plan-tools/syscalls.py <dir of .so>` (murmur3 of `call imm`, src=0). Kernel probes: `plan-tools/mkelf.py` + `/home/ubuntu/build-tree/svm-min-proto/Proto/*` (local, not pushed).
