# Smallest lean-svm audit surface (percolator-lean 3253253, lean-svm pin be6aa01)
The audit surface is defs, structures, instances and theorem statements reached from the roots. Proof bodies are not counted. LOC means non-blank lines with comments stripped, the same as `../audit-surface`. The headline uses the strict graph with the all-heads instance rule; [brackets] give audit_surface's any-head rule, which is an upper bound (the extra lines are compiler `Decidable` instances and SolanaM WP instances, see §6). lean-svm has 71,148 non-theorem LOC in total.
Reproduce: `nice python3 svm_surface.py --perc <percolator-lean> --perc-rev 3253253 --svm <lean-svm> --svm-rev be6aa01 --ledger ../ledger.tsv --replacements ../replacements.tsv --roots-min roots-minimal.tsv --out out [--inst-any] [--why ROOTSET NAME] [--probe NAMES] [--block NAMES] [--cut SRC=DST]`.

## 1. Today: 18,107 [18,179] LOC, 2,360 declarations, 70% compiler
Roots (187): the chain statements (61 `certified_*`/`*_checked`, plus the `checked_dispatch` macro statements `CursorReplayChainCommit`/`RejectsFrom`/`Dispatches`) and the promise statements (7 `*_settled`, 161 ledger/replacement names that resolve at 3253253, and `master_promise_layers_inhabited`).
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

## 2. Minimal statement: (a) yes, (b) text bytes at entry only, (c) yes, (d) yes, (e) yes (every promise is stated on handlers), (f) nothing
```lean
-- ELF TEXT RODATA : ByteArray literals. Deployed .so = ELF is checked off-chain (sha256sum); no SHA in Lean.
theorem deployed : verifyCertifiedElfBytes ELF TEXT RODATA = .ok () ∧            -- (b) closed, `by decide`
  ∀ c progId metas signers ix (cpi : VerifyCpiHandler) x post,
   let s := serializeTxWithCpiSp c metas signers ix progId cpi sbpfInitStackSp
   RuntimeInputContract x s → x.initStackSp = sbpfInitStackSp → x.rodataBase = 8 →
   RodataMirror x.initMem 8 RODATA → CpiTcb cpi →                               -- TCB: loader, serializer, callee
   P.dispatch ACC_MEM_LO s = .ok () post →                                      -- (e) program model (+ the .err arm)
   ∃ z, RawMachineHalts TEXT RODATA x z ∧ z.retCode = 0 ∧ AccMemEq (machineSvmState z) post ∧   -- (a)(c)(d)
     (∀ n, (rawMachineRun TEXT RODATA n (initState x)).status ≠ .trapped) ∧ (∀ z', RawMachineHalts TEXT RODATA x z' → z' = z)
```
This is today's `CheckedElfExec`/`CursorChainCommit` shape: no-trap and determinism are kept, so the statement is not vacuous on opcodes `decodeInsnAt` does not know (it decodes `SBPF.Insn`, not the V3 extensions). The MIN-A variant replaces the `P.dispatch` premise with `Promise c (commitTx … (machineSvmState z))`, which requires rewriting the promises over machine outcomes.

**Why CheckedArtifact pulls the compiler in:** `art`/`cert` is a quantified hypothesis whose fields are `validate* = true`. No closed term exists in Lean; it is trusted from native `--certify`, and the bytes appear only as (size, sha hex). The conclusions are about symbolic `art.result.insns` (string labels) plus `ArtifactBinding`, which puts the ELF writer in the statement. The per-input premises (§1) are IR relations.
**Restatement that makes all of it proof-only:** (1) a closed `def cert : FullCursorReplayCertificate` with `elfBytes := ELF` and its validator fields proved by kernel `decide`, which replaces the native run and drops the SHA fields; (2) a proof-only discharge lemma `RuntimeInputContract x s → TCB → CheckedCursorRuntimeObligations cert.toCheckedArtifact dispatch priv x s`; (3) transport through the existing `assemble_sound` (MachineHalts on insns ↔ RawMachineHalts on text bytes) and the readback.
**Blocking residual: step 2 does not exist.** `SourceCorrespondence(On)` 2,068, `CursorSourceObligations` 2,816, `CursorRuntimeInput.privEq`/`spillRegion`, `RuntimeAdmissibility` 2,498, `RefinementConditions` 4,943 and `HostRespectsPrivate` have no machine-level form. They are premises today and must become theorems over the closed cert. Only `HostRespectsPrivate` should survive, as a small machine-level `CpiTcb` (the callee writes only account windows).

## 3. Measured minimal surface (today's lean-svm, static graph; unchanged at origin head 42771ee)
- **Headline, promises + link: 5,039 [6,707] LOC, 851 declarations.** Roots: the 122 non-chain promise statements (none reaches the compiler) plus `roots-minimal.tsv`. CPI 1,248, Query 1,063, syscalls 753, account 485, ISA 431, SolanaM 400, ABI 332, misc 228, ELF 64, leak 35. This is the like-for-like comparison with today's 18,107.
- **Chain-statement vocabulary only, MIN = (a)–(e) plus 12 entrypoints: 3,981 [5,612] LOC, 581 declarations.** CPI 851, Query 824, syscalls 752, ISA 431, SolanaM 349, account 314, ABI 291, misc 79, ELF 64, compiler leak 26. The entrypoints alone reach 2,541.
- **MIN-A, promises restated over the machine outcome (SolanaM and programs proof-only): 2,423 [4,058] LOC, 337 declarations.** Syscalls 748, CPI 607, ISA 431, SolanaM 250, account 164, ABI 70, ELF 64, Query 63 (Layout), leak 26.
- Leak (26, all real dependencies): `IRSyscallSem` (the type of `solanaSyscallSem`), `Proofs.writeByte`/`zeroExt32`, and `RawDecoder.encodeDelta16/32`/`encNibs`, because the decoder turns jump offsets into label strings.
- Top 20 in MIN: `elabSvmStruct` 298, `defaultCpiHandler` 281, `elabSvmAccounts` 146, `solanaSyscallSem` 73, `keccakRound` 61, `verifyCertifiedElfBytes` 50, `sysInvokeSignedC` 46, `murmur3_32` 37, `decodeCpiInvocation` 30, `Blake3.compress8` 27, `Keccak256.State` 27, `cpiExecTransferChecked` 25, `scanExtensions` 25, `SvmState` 24, `parseStrict7Trail` 24, `SvmMeta` 23, `tokenTransferCheckedSigned` 22, `serializeTx` 22, `cpiWriteWindowOf` 22, `decodeCpiCallerSlotsLoop` 22.
- Interpreter choice: RawMachineHalts closure 2,033. The alternatives, never summed: `V3Machine.v3MachineRun` 2,213 (region faults + CU meter) and `ProgramMachine.MachineHalts` 1,931 (symbolic labels; proof-only).

## 4. Aspirational, from `--cut` edge measurements (each cut is a refactor, not a deletion)
| refactor (edges cut) | promises + link | MIN | MIN-A |
|---|--:|--:|--:|
| `defaultCpiHandler` out of the `SvmState`/`SvmMeta` field defaults and `serializeTx` (cpi is quantified) | 0 | −412 | −412 |
| `solanaSyscallSem` limited to the used set (drop blake3, keccak and secp256k1 arms; no entrypoint uses them) | −467 | −467 | −467 |
| raw-offset jumps instead of string labels (`decodeOneWord`/`rawJump`/`rawStepAt` → `*Delta*`) | −18 | −18 | −18 |
| **all three** | **4,554** | **3,084** | **1,526** |
| also audit the generated `svm_struct`/`svm_accounts` defs instead of the elaborators | **4,110** | **2,640** | 1,526 |
The CPI default stays in "promises + link": Percolator's `CpiPolicyAgave` statements (e.g. `AbstractVaultSpecs.handleWithdrawInsurance_gen`) name `defaultCpiHandler` directly.
Further, unmeasured: dedupe `execInsn`/`execInsnChecked` and `evalAlu*`/`*Checked` (~40), and key syscalls by hash so `murmur3_32` (37) moves to proofs. Sanity check: MIN-A 1,526 ≈ AnTT's bytes chain 1,548. ISA + ELF = 484, against AnTT's ELF-encoding closure of 552. The clean-room Svm of 110 has no bytes chain; it compares with account + ABI = 234 here.

## 5. Svm/Spec list for lean-svm#124 (keep = audited once; everything else moves to Svm/Proofs or Svm/Chain proofs)
**KEEP Spec:**
- ISA: `SBPF.{Reg,Insn,AluOp,JmpCond,MemSize}`; the ISA block of `Compiler/Proofs` (`MachState`, `MachTrap`, load/store/writeByte, `signExt32`/`zeroExt32`, `evalAlu*Checked`, `evalJmpCond`, `execInsnChecked`); ProgramMachine's state, frames, `initState`, `MachineInputRel`/`MachineOutputRel`; the RawDecoder decode half (`decodeWordAt`, `decodeOneWord`, `decodeInsnAt`, `syscallOfHash`); AssembleSound §1 (`rawStepAt` … `RawMachineHalts`); `RodataMirror`.
- ELF: `verifyCertifiedElfBytes`, `elfReadLE`.
- Syscalls: `SvmMeta`, `solanaSyscallSem`, `IRSyscallSem`, the used `sys*` and `Sha256`. CPI: `CpiInvocation`, `decodeCpiInvocation`, `cpiWriteWindowOf`, `sysInvokeSignedC`, `VerifyCpiHandler`.
- ABI / account: `Input` (minus `privateRegion`), `Output`, `observeHost`, `InputRep`, `RuntimeInputContract`, `ValidSerializedInput`, `sbpfInitStackSp`, `serializeTxWithCpiSp`, `machineSvmState`, `AccMemEq`, `CommitSlotsInAccMem`, World's `Chain`/`TxAccMeta`/`commitTx`/`serializeTx`, `SvmState`, `ACC_MEM_LO`.
- (e) only: `SolanaM`/`runEntry`, Query core, `Layout`.
**MOVE to proofs:** `CheckedArtifact` and every `*RuntimeObligations`/`*Outcome`, `FullCursorReplayCertificate`, `CursorRuntimeInput`/`CursorSourceObligations`, `SourceCorrespondence*`, `RuntimeAdmissibility`, `RefinementConditions`, `ArtifactBinding`/`CertifiedImage`/`LoadedArtifact`, `SBPF.assemble`/`emitElf`/`encodeInsn`, `CertificateSHA256*`, `ProgramMachine.machineRun`/`MachineHalts`, V3Machine/V3Decode/RequisiteVerifier (differential), `execInsn` (total), `defaultCpiHandler`, the unused syscall arms, and `HostRespectsPrivate` once `CpiTcb` replaces it.

## 6. Method and approximations
- Graph and LOC come from `../audit-surface/audit_surface.py`, imported unmodified. `svm_surface.py` adds `export` aliases (70; the old tool missed CheckedDispatch's re-exports, so today's figure rises by 420), seeds for the macro-generated statements, and per-declaration themes (`THEME_RULES`), so the interpreter in `Compiler/` counts as ISA, not compiler.
- Instance rule: by default an instance enters only if every project head in its header is reached. `--inst-any` (the old rule, in brackets) adds 1,631 LOC to MIN: 1,596 of compiler code, entering through `Decidable (EmittedChecksAt … Insn …)`-style instances once `SBPF.Insn` is reached, and 35 outside it (`findLabelIdx` and `JmpCond.invert`, reached only through those instances, plus the SolanaM `WP` instances, which are proof tooling). None of it is semantics the statement needs.
- Meta elaborators are leaves counted at their own LOC. `--loose` suffix matching blows up to 30K on short-name collisions and is not used.
- Unresolved names: every `replacements.tsv` new_name resolves (129). The 728 unresolved are `ledger.tsv` baseline names deleted or renamed since 0babd6a.
- At lean-svm origin head 42771ee (`--svm-rev 42771ee`) the min, MIN-A, promises + link and entrypoint figures are identical; today's figure is 18,190.

## 7. Draft comment for lean-svm#124
> Measured the minimal Svm/Spec (percolator-cli `proof-ledger/lean-svm-surface`, pin be6aa01, static statement-only graph). **Today the Percolator promises reach 18,107 lean-svm LOC, 12,680 of them compiler**, mostly (~10.5K) through `CheckedArtifact` (validators) and the per-input `CheckedCursorRuntimeObligations` premises (Mono IR, Reach/FuncCert, spill regions). The bytes appear only as (size, sha), and no cert is constructed in Lean.
> Proposed restatement of the one Chain statement: `verifyCertifiedElfBytes ELF TEXT RODATA = .ok () ∧ (RuntimeInputContract … → P.dispatch … = .ok () post → ∃ z, RawMachineHalts TEXT RODATA x z ∧ retCode 0 ∧ AccMemEq (machineSvmState z) post ∧ no-trap ∧ deterministic)`, with the bytes as a literal. Under it, promises + link measure **5,039 LOC** (same roots minus the chain statements), and the chain vocabulary alone is 3,981 (2,423 if the promises are restated over machine outcomes).
> Three refactors take this to 4,554 / 3,084 / **1,526**, the last in line with AnTT's 1,548: take `defaultCpiHandler` out of the `SvmMeta`/`serializeTx` defaults, limit `solanaSyscallSem` to the syscalls actually used, and use raw jump offsets instead of string labels.
> That needs (1) a closed `FullCursorReplayCertificate` with the ELF literal and kernel-checked validators, which replaces native `--certify` and the SHA in Lean, and (2) a proof that `RuntimeInputContract` implies the cursor obligations. (2) is the blocker. Keep/move lists are in SURFACE.md §5.
