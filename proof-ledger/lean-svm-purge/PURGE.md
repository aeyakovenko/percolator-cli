# lean-svm purge list (measured, read-only): lean-svm 6d698df vs percolator-lean a148dd5 (which pins lean-svm 5430cfc)
LOC counts code lines only (blank lines, `--` and nested `/- -/` comments removed). Sidecars:
- per file: `files.tsv` (exact-graph variant: `files-exact-ilean.tsv`);
- dead declarations: `dead-decls.tsv`;
- stage-soundness roots: `stage-soundness-roots.tsv`.
Tools: run `leangraph.py <percolator-lean snapshot> <dir>/out`, then `stagecheck.py` and `purge.py <proof-ledger>` until they reach a fixpoint. `EXACT=1` gives the ilean-only bound.

## Numbers
| scope | LOC |
|---|---|
| lean-svm Lean total, 428 files (Compiler 130,955 · Verify 123,155 · Examples 18,299 · core 8,758 · SBPF 6,626 · Main+scripts 411) | **288,204** |
| + `equiv-asymmetric-svm/` (separate lake package, 18 files) | 19,099 |
| **reachable from roots (a)+(b)**, declarations only, conservative graph | **185,301 (64.3%)** |
| same on the exact ilean graph (lower bound) · promise-only roots (a′) · without the 505 stage roots | 182,348 · 182,200 · 172,027 |
| not reachable: 288,204 − 185,301 (+ the 19,099 equiv package) | 102,903 (35.7%) |
| ↳ **whole-file purge now (T1 76 files + T2 1 file)** | **25,066** |
| ↳ whole-file purge if the TCB ruling holds: 4 lean-svm files + the equiv package | 1,786 + 19,099 |
| ↳ dead declarations inside 292 kept files (4,445 declarations, 50,807 LOC of them theorems; needs in-file edits) | 54,906 |
| ↳ kept as tooling: harness 19,485 (incl. 12,228 SDK automation, see F) · new 1,302 · SHA 281 · aggregators 292 · HygieneCheck 105 | 21,465 |
Roots:
- **(a)** every percolator-lean declaration (6,743 chunks), so percolator keeps building. **(a′)** is the narrow set: PromiseMasterIndex `certified_*`, `*_checked`/`*_settled`, and the names in ledger.tsv/replacements.tsv (477 chunks).
- **(b)** Main.lean's `certify` and `build --certify` paths, with the `--oracle` path and the uncertified `build` path cut out; CheckedArtifact, CertifyDriver, CertifyBase, SBPF.ELF; `certified_*sound`, `certified_elf_*`.
- **(b) stage roots: 505 theorems, 7,266 LOC.** These are unreached theorems whose name or statement is about live certify-path code (`validate*`/`check*`/`emit*`/`assemble*`/encoder/ELF), found iteratively, with test suites and `witness_*` excluded. Examples: CertifiedEndToEnd.compileEntrypointCertified_refines, Proofs.checkProgramCFG_sound, OptimizeProofs.certifyLoweredProg_sound, ReplaySpills.check_sound, AssembleBridge.assemble_eq_encodeSeg, RawDecoder.encodeInsn_decodeInsn_roundtrip.
  **Finding:** no root theorem composes these. Either they are dead, or a validator runs under `--certify` without its soundness reaching the end-to-end statement. The owner should decide which; until then they are KEEP.
- **(c)** the harness: Examples used by CI, scripts/*.lean, and DiffOracle*.

## Whole-file purge candidates (`*` = not imported by any lib root, so `lake build` never builds it)
- **A. Regression and test suites inside the library, 22 files, 8,630 LOC:** Compiler.LowerTraceRegression 3,047; LowerTrace{CursorABI 1,318*, JoinPruning 603*, MultiAlloc 334*, LimitIns 266*, Narrow 246*, OracleAmm 234*, ScalarJoin 232*, InsVault 230*, Matcher 210*, Core 178*, PairJoin 171*, GovRewAdp 151*, Gov 87*, StackAllocProg 65*}Regression; Verify.CpiResolveRuntimeTest 316; ExecutionContractRegression 293; LowerABISelfTest 258; LowerFactsChunksExample 209; CostedSyscallRegression 85; CpiCallerTransportTest 49; Compiler.CertifiedElf 48.
  CertifiedElf is non-vacuity and mutation witnesses for the ELF image validator, not a correctness proof; keep it if wanted.
- **B. Examples that are never compiled to ELF and named by no script, 37 files, 10,747 LOC** (`lake build` still kernel-checks them):
  - Issue regressions: 48 (2,084), 67 (612), 59 (521), 58 (489), 86 (266), 68 (190), 62 (184), 64 (178), 55 (170), 46, 54 and 66 (153 each), 85 (140), 63 (71);
  - StrictFallibleRuntime 1,466, and StrictFallibleReplay with its 11 submodules 443;
  - HelperWalkSpillCert 855, TypedPerpPool 689, TypedVault 583, TypedTransferHook 174;
  - CertificateRegression 287, StrictDiagnostics 261, ClusterCRegression 260, Phase2ReplayFixtures 182*, CertifyRegression 118, InlineLiveRegFixture 65*.
- **C. Superseded optimizer proofs, 7 files, 2,453 LOC:** SBPF.Peephole{Shrink 417, Pair 416, BranchInv 403, Control 398, PairPass 355, Sound 346, Bisim 118}. `--certify` emits the ELF before the peephole pass. The peephole optimizer itself stays.
- **D. Mainnet, compute-unit and host models, 4 files, 1,134 LOC:** Verify.AgaveRefinementPilot 490, Verify.CostedLiveness 328, SBPF.V3MachineCu 237, Compiler.HostCompatibility 79.
- **E. Experiments and alternative frameworks, 6 files, 2,099 LOC:** RuntimeChecks 694, Verify.DepthRgCpiLayout 394, DepthRgCpiWitness 322, Token2022Tlv 300, ReadBytesInverse 170, and SepHeapIris 219*. SepHeapIris holds the only `import Iris`, so the `iris` lake require can be dropped with it.
- **T2:** Compiler.CertifiedEmission, 3 LOC, which is a hygiene `#eval` stub (imported by CertifiedImage and ProgramEndToEnd).
- **F. SDK automation used only by Examples' proofs, 28 modules, 12,228 LOC** (counted under the harness). These go only if the Examples are cut down to their programs:
  - tactics: SeparationFrameTactic 1,463, CpiDecodeTactic 737, MonoTransportTactic 549, ByteArrayReadbackTactic 531, SharePoolTactic 502, OracleBoundsTactic 498, WitnessExecTactic 380;
  - automation: TokenTransferAuto 709, TokenCpiBridge 707, QueueDrainAuto 665, QueryCpiUpdateWitness 557, AutoCong(+Rules) 480, CryptoReduction 407, StepWp(+Rules) 663;
  - models and dataflow: CpiAgaveParity 553 (a mainnet-parity model), DepthRgCpi 373, SepHeap 351, LVarDataflow/Worklist 600, Shake256 353;
  - compiler side: CertificateReify 398, CertificateExport 331, CertificateSHA256Replay 169, and smaller modules.

## Purge if the TCB ruling holds (loader, mainnet and SHA are trusted, not modelled)
- **equiv-asymmetric-svm, 19,099 LOC.** It proves equivalence with asymmetric-research/lean-svm (`Svm.Elf.load` loader, Agave/Firedancer decoder, conformance). What only it uses goes with it:
  - Examples.CertifiedCounter 310 and Issue47Regression 904;
  - 3,293 dead-declaration LOC inside kept files, mostly CompileProofs. CompileProofs is a second front end: a deep-embedded `SolanaProg` AST plus `compileSolanaProg` and its soundness, which is not the production Lean-IR pipeline. It has 2,685 LOC used only by equiv.
  - README claims that cite the package (RegAlloc/CodeGen "removed from TCB", production-ELF end-to-end) would change.
- **Loader models: 572 LOC in 2 files, plus 76 LOC elsewhere.** Verify.ProgramDataExec 491 and Verify.UpgradeAuth 81; ProgramTrace.ProgramLoaderLinked{Step,Trace} 73; CertifiedAdmissibility.LoaderAgreement 3. Only 186 chain LOC go through them.
  - **Blocker:** percolator calls `executeChainTxnWithCpi_slot`, which lives in ProgramDataExec, 6 times in Promise6ProgCompiledRefinement. Move it to a chain module first.
  - Percolator's IsProgramData, loaderAuthorized, DeployStep and FrozenAt are its own (PromiseCoreMultiDex), so they are out of scope here.
- **SHA binding: KEEP, 281 LOC.** Compiler.CertificateSHA256 (44) and CertificateSHA256Chunks (237) are reachable only through CheckedArtifact's `(size, sha256Hex)` key and the StrictElfDischarge replay. This is the "tie the produced bytes" link; it is purgeable only if CheckedArtifact is re-keyed on the bytes themselves.

## Top 20 whole-file candidates (LOC; E = equiv package, T = TCB, * = unbuilt)
FullProgramEquiv 3,536 E · LowerTraceRegression 3,047 · StaticProgramEquiv 2,772 E · Issue48Regression 2,084 · StaticBytecodeEquiv 1,868 E · ProductionFaultFreedom 1,828 E · PercolatorEndToEnd 1,739 E · StrictFallibleRuntime 1,466 · ConcreteMultiTx 1,407 E · ProductionEndToEnd 1,335 E · LowerTraceCursorABIRegression 1,318* · Issue47Regression 904 T · HelperWalkSpillCert 855 · CompilerSemEquiv 818 E · LowerAndCfgEquiv 740 E · RuntimeChecks 694 · TypedPerpPool 689 · FaultFreedom 687 E · Issue67Regression 612 · LowerTraceJoinPruningRegression 603*.
Largest dead-declaration pockets in kept files:

| file | dead LOC |
|---|---|
| CompileProofs | 2,980 (2,685 used only by equiv) |
| CpiInvokeAuto | 2,207 |
| CalleeLink | 2,125 |
| TypedArrayAuto | 2,068 |
| SplTokenSpecs | 1,884 |
| SharePoolMath | 1,671 |
| LowerProofs | 1,518 |
| Compiler.Proofs | 1,109 |
| Runtime | 1,023 |
| TypedProgram | 1,016 |

## Harness (kept as tooling) and other keeps
- **CI programs:** Examples.{Lending, Amm, BondingCurve, DutchAuction, CompilerRegression, PdaReturnData, Vault, Counter, HashCheck, Noop}. Noop is also certified by percolator's CI.
- **Driven by tools:** Issue60Regression (svm-runner compiler_audit.rs); HelperWalkReplay and ClockReplay (check-replay.sh); Blake3Secp256k1 and CpiKeyResolution* (svm-runner tests).
- **Scripts and oracle:** scripts/{perf89_scaling, gen_keccak_vectors}; Main `--oracle` (DiffOracle 364, DiffOracleVectors 417).
- **Not purge:** VerifiedHandler 1,022 and VerifiedHandlerTest 280 were added after percolator's pin and are not consumed yet; HygieneCheck 105* is the README's audit entry point; the aggregators LeanSVM, LeanSVM.Verify and Examples need their import lines edited.

## Method and approximations (all lean toward KEEP)
- **Units.** The static graph covers 37,604 command chunks, following each chunk's statement and its proof body. A chunk is a column-0 or indented command, up to the next command. Fields, constructors, `where` helpers and mutual members are aliases of their chunk.
- **Name resolution.**
  - A token `a.b.c` resolves to every declaration whose name ends with any contiguous sub-sequence of it. This covers open namespaces, dot-notation on locals, and generated `.eq_1`/`.mk`/`.rec` names.
  - Matches are restricted to the referencing file's import closure.
  - Backtick name literals count as references.
- **Implicit uses.** These are roots whenever their module is in the roots' import closure: instances, every non-codegen attribute (`simp`, `csimp`, `spec`, `svm_*`, `auto_cong_*`, `grind`, …), `attribute […]`, and macro/syntax/notation/elab/initialize/deriving. A kept file keeps its variable/open/#eval/example chunks.
- **Validation.** The read-only `.ilean` tables of a lean-svm 6d698df build give 166,295 exact edges. They are exact for 426 modules; VerifiedHandler was locally modified in that tree. The static graph misses 647 of them (0.39%, mostly one-line `inductive` constructors and local instances), and the analysis uses the union of both graphs.
- **Blind spots.** The graph cannot see tactic-chosen lemmas outside simp sets, or `env.find?` lookups by a computed name. Percolator → lean-svm edges are static only.
- **Import closure.** Percolator imports 85 LeanSVM modules; 277 lean-svm modules are in its import closure, and 157 are in Main's.

## Risks (tools / CI)
- **CI.** There is no `.github` directory; CI is `scripts/build-and-test.sh`. It runs lake build (LeanSVM, Examples, exe), 11 Example ELF builds, `check-replay.sh`, and svm-runner, including the 3 Rust tests above.
- **Percolator CI** builds `lean-svm:lean-svm`, so Main and its imports must keep building, and it certifies Examples.Noop.
- **Lost coverage.** Removing A and B gives up build-time regression coverage for past compiler issues (Issue4x–8x, LowerTrace). Keep any you still want as svm-runner differential cases.
- **Docs that name candidates:**
  - `.agents/skills/lean-svm-verification/*`: 6 tactics, TypedPerpPool/Vault/TransferHook, HygieneCheck;
  - README: CertifiedCounter, LowerFactsChunks*, equiv;
  - percolator PROOFS.md: HostCompatibility.
- **Housekeeping.** There is a stray empty file `=` at the repo root. 21 files are never built by any lib root.

## Draft
**Title:** Purge 25.1K LOC of unused files now (+20.9K under the TCB ruling); measured map of the remaining 54.9K dead declarations

**Body:** Measured at 6d698df against percolator-lean a148dd5, read-only. The chain is source → compiler validators → sBPF → ELF writer, per program; loader and mainnet behaviour are TCB and are covered by differential testing. Of 288,204 Lean LOC, 185,301 (64.3%) are reachable by declaration from:
- every percolator-lean declaration;
- Main's certify path (CheckedArtifact, CertifyDriver, SBPF.ELF, `certified_*sound`);
- 505 stage-soundness theorems about live certify code.

The exact `.ilean` graph gives 182,348.
1. Delete 76 files, 25,063 LOC:
   - in-library LowerTrace/regression suites, 8,630 (4,430 of it never built);
   - Examples never compiled to ELF, 10,747;
   - SBPF.Peephole{Sound,Bisim,BranchInv,Control,Pair,PairPass,Shrink}, 2,453 (`--certify` is pre-peephole);
   - Agave/CU/host models, 1,134;
   - experiments, 2,099, including SepHeapIris; also drop the `iris` require.

   Also drop the CertifiedEmission stub.
2. TCB ruling:
   - remove `equiv-asymmetric-svm/` (19,099), Examples.CertifiedCounter and Issue47Regression, and the CompileProofs `SolanaProg` front end it alone uses;
   - remove ProgramDataExec, UpgradeAuth and the ProgramLoaderLinked* declarations, after moving `executeChainTxnWithCpi_slot`, which percolator uses.
3. Decide on the 505 stage-soundness theorems that no end-to-end theorem composes (list attached): compose them or delete them.
4. Follow-up:
   - 4,445 unreachable declarations (54,906 LOC) inside kept files (dead-decls.tsv);
   - 28 SDK automation modules (12,228 LOC) used only by Example proofs.

Keep the harness (CI Examples, DiffOracle, scripts) and CheckedArtifact's SHA256 binding.

Method: a static declaration and proof-body reference graph, unioned with the ilean graph; anything uncertain is kept. The per-file table is attached.

**Done when:**
- the listed modules and their aggregator import lines are removed;
- `scripts/build-and-test.sh` is green (lake build, Example ELFs, check-replay, svm-runner and its 3 Rust tests);
- percolator-lean, re-pinned to the purge commit, passes `lake build` and `scripts/build-and-test.sh` with byte-identical certified ELFs;
- README and `.agents` docs are updated.
