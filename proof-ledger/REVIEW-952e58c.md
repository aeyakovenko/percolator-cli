# Review d62c15b..952e58c (lean-svm#127 matcher bytes chain: a436ef2 / 952e58c) + lean-svm 81e160f..2db81bbf
Static only (git show / grep / archive on read-bec5e1c and read-lean-svm, both fetched; nothing built). Upstream's "925 kernel theorems, Astra 0 P0 / 0 P1, 12/12 certified" is unreproduced. Range: 109 files, +37,282 / −6. That is 107 generated files under `Percolator/Matchers/Proofs/CertBytes/` (34,244 nonblank lines), `Verify/TypedCertifiedMatcherBytes.lean` (750) and the pin bump. lean-svm: 30 files, +10,824 / −387.
## 1. What is proved (Q1)
- **Top theorem:** `matcher_elf_refines (hTcb : MatcherFrontendTcb) : ChainRefines fullCert.elfBytes text rodata 0 (· = defaultCpiHandler) Percolator.Matcher.dispatch` (TypedCertifiedMatcherBytes.lean:543).
  - In plain terms: **if** two front-end premises hold, then for every top-level serialized transaction, whatever the Lean `Matcher.dispatch` returns (ok, or err code e), lean-svm's raw sBPF interpreter run on the 11,840 B `.text` halts with the same return code. Memory at or above `ACC_MEM_LO` is equal, there is no trap, and the run is deterministic.
  - It also gives `elfValid`: lean-svm's readback of the ELF header and segments.
- **Which ELF:** `Percolator.Matcher` = the PropAMM `build/matcher.so` (12,176 B, sha 70b2b05b, no rodata, 0 syscalls). It is not `oracle_amm_matcher`. **It is not deployed:** r16 (`lean-mainnet-v13.json`) runs `oracle_amm_matcher` 3LPYitUC (35,472 B, 763e3465), and mainnet has no PropAMM program. So no theorem is about any deployed bytes.
- **Byte pin (sound):** `elfBytes` is a Lean term built by lean-svm's ELF writer (header ++ text ++ section suffix, ElfReplay.lean). `hElfHex` / `hElfSize` prove its SHA-256 = 70b2b05b (a 191-block trace, `decide +kernel`) and its size = 12,176. This is the same hex as the `TypedCertifiedIndex` pin, so equality with the built `.so` rests on SHA-256 plus upstream's (unreproduced) artifact check.
- **Links, one by one:**
  - (a) bytes ↔ `Insn` (readback_universal, MachineReplay): **theorem**.
  - (b) `Insn` ↔ optimized IR ↔ lowered IR (OptReplay 144 steps; LowerReplay 1,469 nodes with 4,172 regFacts + 3,694 narrowFacts as data; Spill; CursorBundle): **theorem**. This is the facts-as-data path, with 0 `computeRegFacts`. That is real R1 progress.
  - (c) hostSafe / syscallPreservesRodata: **theorem** (`checkHostSafePure`, since the program has 0 syscalls).
  - (d) Lean `dispatch` ↔ MonoProgram IR, i.e. the whole front end (R5): **premise** `sourceCorrespondence`.
  - (e) **premise** `boundaryAddrs`: every source load, at every reachable mono state, is at an address ≥ `ACC_MEM_LO`.
- **`MatcherFrontendTcb` is never inhabited.** It has 0 instances; its only consumers are the 3 witnesses, and they take `hTcb` too. By contrast, the 616 B toy `realBytesChain_chainRefines` is closed by hand SourceSimKit proofs.
- **The witnesses never run the bytes.** Their only `decide +kernel` evaluates the Lean `entrypoint`, and the raw-bytes `RawOutcome` is derived from `hTcb`. So each witness reads "TCB → the bytes do X". It is not an execution.
- **No link to the Matchers Audit promises.** `matcher_elf_refines` has 0 consumers. `certified_matcher_{config_requires_authority,quote_bounds}` still take `art : CheckedArtifact` + `CheckedCursorRuntimeObligations` as premises. The legacy `toCheckedArtifact` now needs `hRegFacts` / `hNarrowFacts = compute…`, which #127 measured as kernel-infeasible, so `fullCert` cannot feed them.
- **No escape hatches in any link:** no `opaque`, `implemented_by` or `native_decide`. The cert data is checked by 290 `decide +kernel` calls (kernel reduction, not a trusted checker).
## 2. Trusted base (Q2)
- **Interpreter:** lean-svm's own model: `rawMachineRun` (SBPF/AssembleSound.lean:64), `execInsnChecked` (IsaSemantics.lean:237) and RawDecoder, labelled "sBPF v3". Agave conformance rests on differential tests, not proof. The matcher uses only ALU, ld/st, jmp, local call and exit (0 syscalls), so the syscall and CPI model is not exercised.
- **Memory:** a flat `UInt64 → UInt8`. Loads and stores never fault: there are no regions, no permissions and no `data_len` check. The only traps are div0, call depth, a bad jump or decode, and a syscall returning none. So the model's "never traps" is not Agave's "no AccessViolation". Safety transfers only under the unproved claim that "Agave either faults (and reverts) or agrees with the model".
- **#136 read-bounds: neither discharged nor a premise.** The file header (:24-31) admits `checkDataLenBounds` rejects the matcher. dcccrypto on #136: `ixData` is unreachable through `checkEntryAbi`, and the VC is not wired into `--certify`. `boundaryAddrs` only says `addr ≥ ACC_MEM_LO` (BytesInAccountMem, LowerReachEndToEnd.lean:105), not `≤ data_len`.
- **CU:** not modeled (unbounded fuel), so liveness under CU exhaustion is uncovered.
- **Loader:** `verifyCertifiedElfBytes` (ElfReadback.lean:32) checks headers and segments of lean-svm's own strict-profile ELF writer, with text at 0x100000000. Agave's loader is not modeled.
- **Account serialization:** `serializeTxWithCpiSp` / `RuntimeInputContract` (RuntimeContractCore.lean:46). Duplicate markers come via `findKeyIdx`; duplicates are allowed (`of_serializeTxWithRodata` needs only ≤ 255 metas + no-wrap).
  - **Top-level transactions only** (`cpiBaselineNone`). The matcher's real path, as a CPI callee of Core Op 23, is outside `ChainExecSpec`.
- **Assumptions, sized:**
  - `MatcherFrontendTcb`: 2 fields (10 lines). They name `SourceCorrespondenceOn` + MonoHalts / OutputRep + the mono semantics (LowerSemantics.lean, 862 raw) + the generated MonoProg IR (761 nonblank). Tight estimate ≈ 1.7K. audit_surface over-approximates 12,803 svm + 33,410 perc, because `boundaryAddrs` quantifies over `ctx.cert.nodes`.
  - Also `cpiTcb := (cpi = defaultCpiHandler)` and initSp = `sbpfInitStackSp`.
  - Statement closures: the spec `ChainRefines` is 2,413 svm LOC; `Matcher.dispatch` is 241 perc + 898 svm.
## 3. Axioms (Q3)
- **Grep:** comment- and string-stripped grep over the 207-file statement closure and over all 594 files (LeanSVM/**, Matchers/**, Matcher.lean, the Verify file). Patterns: `axiom` `sorry` `admit` `native_decide` `implemented_by` `extern` `unsafe` `ofReduceBool` `trustCompiler` `skipKernelTC` `addDeclWithoutChecking` `unsafeCast` `opaque` `partial`. **0 hits in proof code.**
- **The only hits are meta code:** `partial` elaborator helpers in Lower.lean, and `unsafe` / `implemented_by` in Hygiene.lean's environment cache. The `auditNamespace` gate is itself native meta code, so it is a check, not the guarantee.
- **What a strict sorryAx build cannot see:**
  - named premises (the TCB);
  - `@[csimp]` `rawMachineRun_eq_TR` (affects compiled code only);
  - model infidelity (flat memory, no CU);
  - generated data whose meaning only the premise ties to `dispatch` (MonoProg).
## 4. Generality (Q4)
- **The pipeline is generic:** `lean-svm --dump-cert` (CertDump.lean) + `toChainRefines_defaultCpi` / `toChainRefines_of_tcb`.
- **Per program, it still needs:**
  - the generated CertBytes (34K nonblank lines for a 12 KB ELF);
  - a hand ~420-line `errNonZero` proof (:86-506);
  - the front-end premise.
- **Not clean even for the matcher:** SpillCert3.lean:561 is hand-weakened (`.ixBound 36 1 0 56` → `.range 0 56`), because CertDump fails at 2db81bbf. The fix, 5734faf, is outside the pin.
- **Core blockers:**
  - Size: 128,688 B is ≈ 10.6× the matcher, so ≈ 360K generated lines, and reification already hit the cap (#127).
  - CPI: needs Tier-3 `checkHostSafe` + `hCpiPriv : HostRespectsPrivate` for an SPL / matcher callee `cpiTcb`.
  - Clock: no automatic `monoTrackable` / `srcBumpReady`.
  - `SourceCorrespondenceOn` for 21 ops.
  - #136 for instruction-data reads.
## 5. lean-svm pin 81e160f → 2db81bbf (Q5)
- **No semantic change:** `Spec`, `SBPF` and `Svm/Chain.lean` are untouched. New: DataLenBounds* (8 files, unused by percolator), HostSafeCert / HostSafePrimitives, SourceSimKit, CertDump, the toy RealBytesChain*.
- **Public changes used by percolator (flag under "don't break downstream"; percolator adapted in 952e58c):**
  - `FullCursorReplayCertificate` drops the `hRegFacts` / `hNarrowFacts` fields.
  - `toCheckedArtifact`, `checkedCursor_halts_of_spec`, `StrictCursorDischargeSpec`, `fullCursorReplay_to_checkedArtifact` and `toCheckedCursorRuntimeObligations` take them as arguments instead.
  - So `certified_core_full_cursor_replay_chain_step` and `certified_handler_forward_replay_commit` now carry 2 explicit `= compute…` premises. They were fields before, so this is EQUIVALENT, and they are still undischargeable for real ELFs.
- **Normal-form change:** the `CursorReplayChainCommit` body (CheckedDispatch.lean:394) goes from `CheckedElfExec cert.toCheckedArtifact` to explicit `a.elfBytes = cert.elfBytes ∧ ArtifactBinding ∧ MachineHalts …`. This reaches every `checked_dispatch … cursor_replay` theorem; ≈ equivalent.
- **Kept or moved, nothing deleted:** `check*` → `check*With rf`, with the old names kept as wrappers. 12 ReplayCertDischarge declarations moved to HostSafe*. `CheckedArtifact` / `CheckedCursorRuntimeObligations` / `CheckedElfWitness` are unchanged, so the 9 `certified_*` ledger rows keep their meaning.
- **ELF pins: no change** (`TypedCertifiedIndex` untouched; matcher 12176 70b2b05b).
## 6. Ledger (Q6)
- **Checker:** before 18 / 0 / 0 / 212 / 530 (d62c15b pins at 952e58c). Re-pinned at 952e58c: **18 / 0 / 0 / 212 / 530**. Only the header and `reviewed_at` changed; the rest is line-identical.
  - The checker hashes percolator-lean only. The lean-svm changes in §5 were checked by hand: none alters a ledger statement's meaning.
- **Strict scan:** 81 new or changed public theorems vs 530 WEAKER baselines, 0 hits; control 18 / 18.
- **Cert-ELF exceptions (B6, #335): 0 / 5 restorable.** The rows are Vault `request` / `withdraw_delayed_exists`, Governance `unlock_liveness`, Incentives `reachable_claim_liveness` and Reward `claim_payment_exists`. No Matcher row is among them, and the chain is conditional, so it would not restore one even for the matcher.
- **Tracks:** `track.tsv` +952e58c: 5932 / 809. This is identical at d62c15b, so the 5833 → 5932 drift predates this range. Also `matchers-track.tsv` +952e58c and `core-track.tsv` +952e58c (Core Audit 1965 / Impl 1731, unchanged).
## 7. Verdict on #127: PARTIAL (backend closed for one non-deployed ELF; front end, #136 and promises open). Upstream closed it.
- **Done:** facts-as-data (R1); a closed backend cert for a real 12 KB ELF; R3 Tier 1; the sha pin checked in Lean; no `native_decide`.
- **Not done:**
  - R5 is a premise. The ask allowed naming it as TCB, but the owner's goal ("Audit promises hold of the deployed bytes") is not met.
  - #136 is absent.
  - The ELF is not deployed.
  - CPI-callee entry is excluded.
  - 0 promises are lifted.
  - The legacy `CheckedArtifact` leaves are untouched (the −600 lines did not happen).
- **User-agent (VERDICT-7209c37) gains:**
  - **Blocker 1, partial:** a kernel-closed `FullCursorReplayCertificate` (no `native_decide`) exists, and hostSafe / syscallPreservesRodata / CursorSourceObligations are derived from decidable checks. Still missing: the generic `SourceCorrespondenceOn`, any deployed ELF, and Core `--check-spill`.
  - **Blocker 10:** the runtime-model trust item is now measurable (`ChainRefines` closure 2,413 LOC), but it is unproved vs Agave (flat memory, no CU).
  - **Verdict unchanged: DO NOT DEPOSIT.**
- **Suggested lean-svm#127 comment:** "Reviewed 952e58c / 2db81bbf (static; percolator-cli proof-ledger/REVIEW-952e58c.md). Backend facts-as-data cert for matcher.so (70b2b05b): good. Not closed by the issue's own done-when:
  1. `matcher_elf_refines` takes `MatcherFrontendTcb`, which nothing inhabits. Please discharge `sourceCorrespondence` + `boundaryAddrs` for the matcher (SourceSimKit, as for the 616 B toy). Until then the 3 RawOutcome witnesses are conditional: run `rawMachineRun` on the bytes in the kernel instead.
  2. #136 is absent: `checkDataLenBounds` rejects the matcher, and ix reads are untypeable (see the #136 comment). Please reopen #136, wire it into `--dump-cert`, and add it as a `ChainRefines` conjunct.
  3. `ChainExecSpec` is top-level only (`cpiBaselineNone`). Add CPI-callee entry: the matcher runs as Core Op 23's callee.
  4. Lift `certified_matcher_*` through `matcher_elf_refines`, and drop the `CheckedArtifact` / `= compute…` path.
  5. Do the next ELF from the deployed set (`oracle_amm_matcher`), and fix the SpillCert3:561 hand edit by bumping to 5734faf."
