# Smallest lean-svm audit surface (percolator-lean 3253253, lean-svm pin be6aa01)
The audit surface is defs, structures, instances and theorem statements reached from the roots. Proof bodies are not counted. LOC means non-blank lines with comments stripped, the same as `../audit-surface`. Figures are strict, with the conservative instance rule in [brackets]. lean-svm has 71,148 non-theorem LOC in total.
Reproduce: `nice python3 svm_surface.py --perc <percolator-lean> --perc-rev 3253253 --svm <lean-svm> --svm-rev be6aa01 --ledger ../ledger.tsv --replacements ../replacements.tsv --roots-min roots-minimal.tsv --out out [--inst-any] [--why today|min|minA NAME] [--probe NAMES] [--block NAMES]`.

## 1. Today: 18,107 [18,179] LOC, 2,360 declarations, 70% compiler
Roots (187): 68 `certified_*`/`*_checked`/`*_settled`, 140 ledger/replacement names that resolve at 3253253, `master_promise_layers_inhabited`, and the statements of the `checked_dispatch` macro (`CursorReplayChainCommit`, `RejectsFrom`, `Dispatches`).
| theme | LOC | main files |
|---|--:|---|
| compiler IR, validators, CheckedArtifact | **12,680** | SpillTransfer 840, LowerRegFacts 639, LowerNarrowMask 557, LowerHelperABI 547, OptimizeEndToEnd 545 |
| CPI | 1,323 | Runtime 693 (`defaultCpiHandler` 281), CPI 244, CalleeLink* 234 |
| Query / typed DSL | 1,075 | `elabSvmStruct` 298, `elabSvmAccounts` 146, Query 165 (no VerifiedHandler: Percolator declares 0 handlers) |
| syscalls | 756 | Blake3 218, Keccak256 215, Runtime 138, `solanaSyscallSem` 73 |
| account / Agave model | 606 | World 198, CryptoPda 133, Token2022 127 |
| sBPF ISA | 453 | ISA 163, Compiler/Proofs 149 (the interpreter lives here), ProgramMachine 133 |
| SolanaM / serialization ABI / ELF / misc | 416 / 337 / 233 / 228 | Runtime 279 · Input 240 · SBPF.ELF 114, CertifyBase 53, SHA 27 · Math 79 |

Reference paths (own lean-svm closure / its compiler part; they overlap):
- `CheckedCursorRuntimeObligations`, 12,547 / 10,341. This is the `obs` variable of every `certified_*` theorem: SourceCorrespondence over Mono IR, `ReachableScratchAt`, `MonoStepStar`, `RuntimeAdmissibility`/`Reach` over FuncCerts.
- `CheckedArtifact`, 10,767 / 9,507, through its fields: `lowerAccepted` → `validateLowerProgramABICursorScratch` 8,089; `machineAccepted` → `validateMachineProgram` 1,403; `optAccepted` → `validateOptProgram` 1,269; `sha256_eq` → `CertificateSHA256.sha256` 790; `imageAccepted` → `checkCertifiedImage` 745; `insnsEq` → `certifiedInsns` 639.
- `FullCursorReplayCertificate` / `CursorRuntimeInput`, 13,131 / 10,837. These come from the replay-commit statements via a re-`export` in CheckedDispatch. Also `LowerEvidence.RefinementConditions` 4,943 / 3,229, `RuntimeAdmissibility` 2,498 / 799, and `ArtifactBinding` 1,247 (through the writer `assemble`/`emitElf`).
- Cutting these 12 wrappers leaves 7,414 LOC. Of that, 2,111 is still compiler, reached via MachineReplay/ElfReplay/CodeGen mentions in other statements.

## 2. Minimal statement: (a) yes, (b) text bytes at entry only, (c) yes, (d) yes, (e) only if promises stay on handlers, (f) nothing
```lean
-- ELF TEXT RODATA : ByteArray literals. Deployed .so = ELF is checked off-chain (sha256sum); no SHA in Lean.
theorem deployed (c progId metas signers ix) (cpi : VerifyCpiHandler) (x : Input) :
  verifyCertifiedElfBytes ELF TEXT RODATA = .ok () ∧                       -- (b) closed, `by decide`
  (let s := serializeTxWithCpiSp c metas signers ix progId cpi sbpfInitStackSp
   RuntimeInputContract x s → x.initStackSp = sbpfInitStackSp → x.rodataBase = 8 →
   RodataMirror x.initMem 8 RODATA → CpiTcb cpi →                         -- TCB: loader, serializer, callee
   ∀ z, RawMachineHalts TEXT RODATA x z → z.retCode = 0 →                  -- (a) bytes interpreter, syscalls (d)
     Promise c (commitTx c metas signers (machineSvmState z)))              -- (c); (e)-form: `= executeChainTxnWithCpiSp c progId P.dispatch …`
```
The (e)-form also carries `P.dispatch ACC_MEM_LO s = .ok () post → ∃ z, RawMachineHalts … ∧ z.retCode = 0 ∧ AccMemEq (machineSvmState z) post`, the shape of today's `CursorChainCommit`.

**Why CheckedArtifact pulls the compiler in:** `art`/`cert` is a quantified hypothesis whose fields are `validate* = true`. No closed term exists in Lean; it is trusted from native `--certify`, and the bytes appear only as (size, sha hex). The conclusions are about symbolic `art.result.insns` (string labels) plus `ArtifactBinding`, which puts the ELF writer in the statement. The per-input premises (§1) are IR relations.
**Restatement that makes all of it proof-only:** (1) a closed `def cert : FullCursorReplayCertificate` with `elfBytes := ELF` and its validator fields proved by kernel `decide`, which replaces the native run and drops the SHA fields; (2) a proof-only discharge lemma `RuntimeInputContract x s → TCB → CheckedCursorRuntimeObligations cert.toCheckedArtifact dispatch priv x s`; (3) transport through the existing `assemble_sound` (MachineHalts on insns ↔ RawMachineHalts on text bytes) and the readback.
**Blocking residual: step 2 does not exist.** `SourceCorrespondence(On)` 2,068, `CursorSourceObligations` 2,816, `CursorRuntimeInput.privEq`/`spillRegion`, `RuntimeAdmissibility` 2,498, `RefinementConditions` 4,943 and `HostRespectsPrivate` have no machine-level form. They are premises today and must become theorems over the closed cert. Only `HostRespectsPrivate` should survive, as a small machine-level `CpiTcb` (the callee writes only account windows).

## 3. Measured minimal surface (`roots-minimal.tsv`, today's lean-svm, static graph)
- **MIN, (a)–(e) plus 12 entrypoints: 3,981 [5,612] LOC, 581 declarations.** CPI 851, Query 824, syscalls 752, ISA 431, SolanaM 349, account 314, ABI 291, misc 79, ELF 64, compiler leak 26.
- **MIN-A, promises restated over the machine outcome with SolanaM/program proof-only: 2,423 [4,058] LOC, 337 declarations.** Syscalls 748, CPI 607, ISA 431, SolanaM 250, account 164, ABI 70, ELF 64, Query 63 (Layout), leak 26.
- Leak (26, all real dependencies): `IRSyscallSem` (the type of `solanaSyscallSem`), `Proofs.writeByte`/`zeroExt32`, and `RawDecoder.encodeDelta16/32`/`encNibs`, because the decoder turns jump offsets into label strings.
- Top 20 in MIN: `elabSvmStruct` 298, `defaultCpiHandler` 281, `elabSvmAccounts` 146, `solanaSyscallSem` 73, `keccakRound` 61, `verifyCertifiedElfBytes` 50, `sysInvokeSignedC` 46, `murmur3_32` 37, `decodeCpiInvocation` 30, `Blake3.compress8` 27, `Keccak256.State` 27, `cpiExecTransferChecked` 25, `scanExtensions` 25, `SvmState` 24, `parseStrict7Trail` 24, `SvmMeta` 23, `tokenTransferCheckedSigned` 22, `serializeTx` 22, `cpiWriteWindowOf` 22, `decodeCpiCallerSlotsLoop` 22.
- Interpreter choice: RawMachineHalts closure 2,033. The alternatives, never summed: `V3Machine.v3MachineRun` 2,213 (region faults + CU meter) and `ProgramMachine.MachineHalts` 1,931 (symbolic labels; proof-only).

## 4. Aspirational, from `--block` measurements
| cut | MIN | MIN-A |
|---|--:|--:|
| `defaultCpiHandler` out of the `SvmMeta` default (cpi is quantified) | −412 | −412 |
| syscall table limited to the used set (drop blake3, keccak, secp256k1 arms) | −467 | −467 |
| raw-offset jumps instead of string labels | −18 | −18 |
| **all three** | **3,084** | **1,526** |
| also audit the generated `svm_struct`/`svm_accounts` defs instead of the elaborators | **2,640** | 1,526 |
Blocked names: `LeanSVM.defaultCpiHandler`; `LeanSVM.sys{Blake3,Keccak256,Secp256k1Recover}`; `SBPF.RawDecoder.{encode,decode}Delta{16,32}`, `encNibs`; `Verify.elabSvm{Struct,Accounts}`.
Further, unmeasured: dedupe `execInsn`/`execInsnChecked` and `evalAlu*`/`*Checked` (~40), and key syscalls by hash so `murmur3_32` (37) moves to proofs.
Sanity check: MIN-A 1,526 ≈ AnTT's bytes chain 1,548. ISA + ELF = 484, against AnTT's ELF-encoding closure of 552. The clean-room Svm of 110 has no bytes chain; it compares with account + ABI = 234 here.

## 5. Svm/Spec list for lean-svm#124 (keep = audited once; everything else moves to Svm/Proofs or Svm/Chain proofs)
**KEEP Spec:**
- ISA: `SBPF.{Reg,Insn,AluOp,JmpCond,MemSize}`; the ISA block of `Compiler/Proofs` (`MachState`, `MachTrap`, load/store/writeByte, `signExt32`/`zeroExt32`, `evalAlu*Checked`, `evalJmpCond`, `execInsnChecked`); ProgramMachine's state, frames, `initState`, `MachineInputRel`/`MachineOutputRel`; the RawDecoder decode half (`decodeWordAt`, `decodeOneWord`, `decodeInsnAt`, `syscallOfHash`); AssembleSound §1 (`rawStepAt` … `RawMachineHalts`); `RodataMirror`.
- ELF: `verifyCertifiedElfBytes`, `elfReadLE`.
- Syscalls: `SvmMeta`, `solanaSyscallSem`, `IRSyscallSem`, the used `sys*` and `Sha256`.
- CPI: `CpiInvocation`, `decodeCpiInvocation`, `cpiWriteWindowOf`, `sysInvokeSignedC`, `VerifyCpiHandler`.
- ABI / account: `Input` (minus `privateRegion`), `Output`, `observeHost`, `InputRep`, `RuntimeInputContract`, `ValidSerializedInput`, `sbpfInitStackSp`, `serializeTxWithCpiSp`, `machineSvmState`, `AccMemEq`, `CommitSlotsInAccMem`, World's `Chain`/`TxAccMeta`/`commitTx`/`serializeTx`, `SvmState`, `ACC_MEM_LO`.
- (e) only: `SolanaM`/`runEntry`, Query core, `Layout`.
**MOVE to proofs:** `CheckedArtifact` and every `*RuntimeObligations`/`*Outcome`, `FullCursorReplayCertificate`, `CursorRuntimeInput`/`CursorSourceObligations`, `SourceCorrespondence*`, `RuntimeAdmissibility`, `RefinementConditions`, `ArtifactBinding`/`CertifiedImage`/`LoadedArtifact`, `SBPF.assemble`/`emitElf`/`encodeInsn`, `CertificateSHA256*`, `ProgramMachine.machineRun`/`MachineHalts`, V3Machine/V3Decode/RequisiteVerifier (differential), `execInsn` (total), `defaultCpiHandler`, the unused syscall arms, and `HostRespectsPrivate` once `CpiTcb` replaces it.

## 6. Method and approximations
- Graph and LOC come from `../audit-surface/audit_surface.py`, imported unmodified. `svm_surface.py` adds `export` aliases (70; the old tool missed CheckedDispatch's re-exports, so today's figure rises by 420), seeds for the macro-generated statements, and per-declaration themes (`THEME_RULES`), so the interpreter in `Compiler/` counts as ISA, not compiler.
- Instance rule: by default an instance enters only if every project head in its header is reached. `--inst-any` (the old rule, in brackets) also pulls `Decidable (EmittedChecksAt … Insn …)`-style compiler instances as soon as `SBPF.Insn` is reached: +1,631 in MIN, a false positive.
- Meta elaborators are leaves counted at their own LOC. `--loose` suffix matching blows up to 30K on short-name collisions and is not used.
- 728 ledger names no longer exist at 3253253 (replaced or dropped) and are ignored. lean-svm origin/main 42771ee is not measured because Percolator pins be6aa01.

## 7. Draft comment for lean-svm#124
> Measured the minimal Svm/Spec (percolator-cli `proof-ledger/lean-svm-surface`, pin be6aa01, static statement-only graph). **Today the Percolator promises reach 18,107 lean-svm LOC, 12,680 of them compiler**, mostly (~10.5K) through `CheckedArtifact` (validators) and the per-input `CheckedCursorRuntimeObligations` premises (Mono IR, Reach/FuncCert, spill regions). The bytes appear only as (size, sha), and no cert is constructed in Lean.
> If the one Chain statement is restated as `verifyCertifiedElfBytes ELF TEXT RODATA = .ok () ∧ (RuntimeInputContract … → RawMachineHalts TEXT RODATA x z → retCode 0 → Promise (commitTx … (machineSvmState z))))`, the Spec closure measures **2,423 LOC** (3,981 with SolanaM and the 12 entrypoints). Removing `defaultCpiHandler` from the `SvmMeta` default, the unused syscall arms and the string-label jumps brings it to **1,526**, in line with AnTT's 1,548.
> That needs (1) a closed `FullCursorReplayCertificate` with the ELF literal and kernel-checked validators, which replaces native `--certify` and the SHA in Lean, and (2) a proof that `RuntimeInputContract` implies the cursor obligations. (2) is the blocker. Keep/move lists are in SURFACE.md §5.
