# Issue drafts: filing order (percolator-lean a3360a7, lean-svm pin 8e28b46)

Nothing has been filed. File top to bottom: the lean-svm primitives first (their numbers go into the
"Depends on" lines of the percolator-lean drafts), then the pin bump, then the per-program not-on-dsl drafts,
then the dup drafts. Draft bodies: DSL-PRIMITIVES.md (L-*), NOT-ON-DSL.md (N-*), DUPS.md (DUP-*).
After filing, replace each `L-…` / `P-…` / `N-PIN` reference in the later bodies with the issue number, and
close percolator-lean#264 as superseded by the DUP drafts (mapping table in DUPS.md).

| # | id | repo | title | labels |
|---|---|---|---|---|
| 1 | L-PDA | aeyakovenko/lean-svm | `[dsl-primitive] Multi-seed PdaSpec with a Query form (requirePda / findPda / signerGroup) — #128 #19 gap` | `dsl-primitive` |
| 2 | L-BOUNDCPI | aeyakovenko/lean-svm | `[dsl-primitive] BoundCpiSpec with a stored-key target, unsigned variant and declarative ix data — #128 #26 gap` | `dsl-primitive` |
| 3 | L-LEGLOOP | aeyakovenko/lean-svm | `[dsl-primitive] Query.forLegs: leg loop with a per-leg trailing account and read-after-write — #128 #1 / #11 / #15` | `dsl-primitive` |
| 4 | L-CREATE | aeyakovenko/lean-svm | `[dsl-primitive] systemCreatePda as a declared createCpi for VerifiedCreateHandler — #128 #7 gap` | `dsl-primitive` |
| 5 | L-CLOSE | aeyakovenko/lean-svm | `[dsl-primitive] Close with a dest that aliases the owner, and close as a step (Writes.closeTo) — #128 #35 / #10 gap` | `dsl-primitive` |
| 6 | L-FEEDS | aeyakovenko/lean-svm | `[dsl-primitive] DslFeeds readFeed: optional fid pin, E6 scaling, slot max-age, conf bps — #128 #25 gap` | `dsl-primitive` |
| 7 | L-MINTBURN | aeyakovenko/lean-svm | `[dsl-primitive] SplMintBurnCall: PDA-signed MintTo / Burn as declared CPI effects` | `dsl-primitive` |
| 8 | L-TOKACCT | aeyakovenko/lean-svm | `[dsl-primitive] AccountSpec.splToken / splMint (token-account and mint validation as specs)` | `dsl-primitive` |
| 9 | L-IDTABLE | aeyakovenko/lean-svm | `[dsl-primitive] IdTable: copy / contains / subset / no-dup over a u64 id-list field` | `dsl-primitive` |
| 10 | L-U128 | aeyakovenko/lean-svm | `[dsl-primitive] DslArith u128: mulHi, divU128 (floor / ceil), scaleE6` | `dsl-primitive` |
| 11 | L-BALDELTA | aeyakovenko/lean-svm | `[dsl-primitive] CpiUpdate2.withDelta: balance read before and after the CPI — #128 #12 refinement` | `dsl-primitive` |
| 12 | L-ONCE | aeyakovenko/lean-svm | `[dsl-primitive] Compile declared Scalar / Query computes as is (no SolanaM twin, no Query.specialize) — #128 #16` | `dsl-primitive` |
| 13 | L-RUNKIT | aeyakovenko/lean-svm | `[dsl-primitive] DslStageRunKit: AccountSpec.check / findMapList / Query.check run lemmas — #128 #38 gap` | `dsl-primitive` |
| 14 | L-FRAME | aeyakovenko/lean-svm | `[dsl-primitive] Generic commit / CPI frame by footprint — #128 #6 gap` | `dsl-primitive` |
| 15 | L-BYTES | aeyakovenko/lean-svm | `[dsl-primitive] MemBytes: byte-congruence and read-after-write memory lemma kit` | `dsl-primitive` |
| 16 | N-PIN | aeyakovenko/percolator-lean | `[not-on-dsl] Bump lean-svm 8e28b46 → main (73db0c3, #32–#38) and adopt the 13 pinned-but-unused #128 constructs` | `not-on-dsl`, `depends: lean-svm` |
| 17 | N-CORE | aeyakovenko/percolator-lean | `[not-on-dsl] Core: 9/21 ops hand-written in part (Ops 0 / 7 / 13 / 17 split, Ops 10 / 11 / 12 / 23 header-only, Op 2 near)` | `not-on-dsl`, `depends: lean-svm` |
| 18 | N-VAULT | aeyakovenko/percolator-lean | `[not-on-dsl] Vault: 9/10 ops hand-written in whole or part (Ops 0 / 1 / 2 / 4 / 9 hand, Ops 3 / 5 / 7 / 8 split)` | `not-on-dsl`, `depends: lean-svm` |
| 19 | N-INS | aeyakovenko/percolator-lean | `[not-on-dsl] Insurance: 4/6 ops hand-written in whole or part (Ops 0 / 1 hand, Op 2 split, Op 4 near)` | `not-on-dsl`, `depends: lean-svm` |
| 20 | N-REWARD | aeyakovenko/percolator-lean | `[not-on-dsl] Reward: 5/5 ops hand-written (Init, StartEpoch, SubmitBid, SettleEpoch, ClaimQuote)` | `not-on-dsl`, `depends: lean-svm` |
| 21 | N-GOV | aeyakovenko/percolator-lean | `[not-on-dsl] Governance: 9/11 ops hand-written (Ops 0-4, 6-9)` | `not-on-dsl`, `depends: lean-svm` |
| 22 | N-INC | aeyakovenko/percolator-lean | `[not-on-dsl] Incentives: 9/9 ops hand-written` | `not-on-dsl`, `depends: lean-svm` |
| 23 | N-ORACLES | aeyakovenko/percolator-lean | `[not-on-dsl] Oracles: 5/5 ops hand-written (Adapter Init / Crank, EWMA Init / Crank / TriggerSettle)` | `not-on-dsl`, `depends: lean-svm` |
| 24 | N-MATCHERS | aeyakovenko/percolator-lean | `[not-on-dsl] Matchers: 13/13 ops hand-written (base 3, Limit 6, OracleAmm 4)` | `not-on-dsl`, `depends: lean-svm` |
| 25 | DUP-01 | aeyakovenko/percolator-lean | `[dup] Core: old hand-written Op 10 / 11 / 23 handlers kept as proof bridge targets (dead in the ELF)` | `dup` |
| 26 | DUP-02 | aeyakovenko/percolator-lean | `[dup] Core: resolved-market dust / orphan sweep exists in 4 copies` | `dup` |
| 27 | DUP-03 | aeyakovenko/percolator-lean | `[dup] Core: per-market leg lookup written 5 times; Ops 13 / 17 search the legs twice` | `dup`, `depends: lean-svm` |
| 28 | DUP-04 | aeyakovenko/percolator-lean | `[dup] Withdraw / request compute written twice (Scalar spec + SolanaM run + rfl bridge) in Core, Vault and Insurance` | `dup`, `depends: lean-svm` |
| 29 | DUP-05 | aeyakovenko/percolator-lean | `[dup] Core: single-side leg close math in 3 places (Op 12 kernel, Op 13 DSL compute, dead Op 12 plan)` | `dup` |
| 30 | DUP-06 | aeyakovenko/percolator-lean | `[dup] Companion programs re-implement 6 lean-svm helpers in 4-5 copies each (clock, non-dup, saturating add, zero-fill, burn, token-program check)` | `dup`, `depends: lean-svm` |
| 31 | DUP-07 | aeyakovenko/percolator-lean | `[dup] PDA seed writers ×7 and PDA re-derivation checks ×3 across 5 programs` | `dup`, `depends: lean-svm` |
| 32 | DUP-08 | aeyakovenko/percolator-lean | `[dup] Small numeric / key helpers duplicated between Core, Vault, Matcher and OracleAmm` | `dup`, `depends: lean-svm` |
| 33 | DUP-09 | aeyakovenko/percolator-lean | `[dup] Allowed-market list loops: copy / membership written twice (Matcher, Vault) plus a subset check` | `dup`, `depends: lean-svm` |
| 34 | DUP-10 | aeyakovenko/percolator-lean | `[dup] Governance ↔ Incentives: drain-close and dest-resolution helpers copied (Incentives imports Governance)` | `dup`, `depends: lean-svm` |
| 35 | DUP-11 | aeyakovenko/percolator-lean | `[dup] Insurance: two hand CPI builders and two System CPI builders with the same skeleton` | `dup`, `depends: lean-svm` |
| 36 | DUP-12 | aeyakovenko/percolator-lean | `[dup] Typed account declarations and runners duplicated in Core` | `dup` |
| 37 | DUP-13 | aeyakovenko/percolator-lean | `[dup] Program bodies restated as proof-side mirrors (Oracles crank ×2, OracleAmm init)` | `dup` |
| 38 | DUP-14 | aeyakovenko/percolator-lean | `[dup] Core small dups: duplicate specs, a re-implemented Scalar.add, dead restatements, runtime-dead checks` | `dup` |
| 39 | DUP-15 | aeyakovenko/percolator-lean | `[dup] Core proofs: the dispatch → route lemma proved twice and re-exported by 4 wrappers` | `dup` |
| 40 | DUP-16 | aeyakovenko/percolator-lean | `[dup] Abi fixture builders: mkSplTokAcct ×5, Core / Vault fixture accounts ×2, private runEntry ×4` | `dup` |
| 41 | DUP-20 | aeyakovenko/percolator-lean | `[dup] Vault exit proofs: Witness248 / WitnessOpen / ExitFwdNV re-prove VaultExitFwd and PromiseVaultPayFwd` | `dup` |
| 42 | DUP-21 | aeyakovenko/percolator-lean | `[dup] Core vault-bucket proofs: insurance / buffer / reward / collateral arms proved one by one` | `dup` |
| 43 | DUP-22 | aeyakovenko/percolator-lean | `[dup] Core DSL-spec Verify bridges re-prove SDK-level lemmas per op (b524fb4 wave)` | `dup`, `depends: lean-svm` |
| 44 | DUP-23 | aeyakovenko/percolator-lean | `[dup] Liquidation proofs: mode 0 / mode 1 forward chains and their Aux twins` | `dup` |
| 45 | DUP-24 | aeyakovenko/percolator-lean | `[dup] Core misc proof twins (Proofs ↔ Verify)` | `dup` |
| 46 | DUP-25 | aeyakovenko/percolator-lean | `[dup] SIMD-0460 safety wrappers (b909050): one-line instances and three copies of one skeleton` | `dup`, `depends: lean-svm` |
| 47 | DUP-26 | aeyakovenko/percolator-lean | `[dup] Oracles: Adapter and EWMA proofs are renamed copies of each other` | `dup`, `depends: lean-svm` |
| 48 | DUP-27 | aeyakovenko/percolator-lean | `[dup] Insurance proofs: per-op copies of chain, slot-read, frame and System-CPI lemmas` | `dup`, `depends: lean-svm` |
| 49 | DUP-28 | aeyakovenko/percolator-lean | `[dup] Incentives proofs: list / parse helpers in 3 files and per-op step twins` | `dup` |
| 50 | DUP-29 | aeyakovenko/percolator-lean | `[dup] Governance proofs: lock / unlock and init / create step-fact twins` | `dup` |
| 51 | DUP-30 | aeyakovenko/percolator-lean | `[dup] Matchers proofs: FootKit tactics copied into Verify, and op twins` | `dup` |
| 52 | DUP-31 | aeyakovenko/percolator-lean | `[dup] Six-program companion steps: the same CoreRely / footprint lemma per op` | `dup` |
| 53 | DUP-32 | aeyakovenko/percolator-lean | `[dup] Pyth / feed vocabulary in 4 places (Oracles Audit, Vault CrossAudit, Verify, Matchers Impl) next to lean-svm DslFeeds` | `dup`, `depends: lean-svm` |
| 54 | DUP-33 | aeyakovenko/percolator-lean | `[dup] AuditChecker copies lean-svm Svm/Checker helpers` | `dup` |
| 55 | DUP-34 | aeyakovenko/percolator-lean | `[dup] Reward / Cash SPL proofs re-prove lean-svm SPL lemmas` | `dup` |
| 56 | DUP-40 | aeyakovenko/percolator-lean | `[dup] Core: 25 small duplicate clusters (exact / alpha, < 20 lines and < 3 copies, or not otherwise filed)` | `dup` |
| 57 | DUP-41 | aeyakovenko/percolator-lean | `[dup] Vault: 13 small duplicate clusters (exact / alpha, < 20 lines and < 3 copies, or not otherwise filed)` | `dup` |
| 58 | DUP-42 | aeyakovenko/percolator-lean | `[dup] Insurance: 8 small duplicate clusters (exact / alpha, < 20 lines and < 3 copies, or not otherwise filed)` | `dup` |
| 59 | DUP-43 | aeyakovenko/percolator-lean | `[dup] Reward: 3 small duplicate clusters (exact / alpha, < 20 lines and < 3 copies, or not otherwise filed)` | `dup` |
| 60 | DUP-44 | aeyakovenko/percolator-lean | `[dup] Governance: 4 small duplicate clusters (exact / alpha, < 20 lines and < 3 copies, or not otherwise filed)` | `dup` |
| 61 | DUP-45 | aeyakovenko/percolator-lean | `[dup] Incentives: 4 small duplicate clusters (exact / alpha, < 20 lines and < 3 copies, or not otherwise filed)` | `dup` |
| 62 | DUP-46 | aeyakovenko/percolator-lean | `[dup] Oracles: 23 small duplicate clusters (exact / alpha, < 20 lines and < 3 copies, or not otherwise filed)` | `dup` |
| 63 | DUP-47 | aeyakovenko/percolator-lean | `[dup] Matchers: 18 small duplicate clusters (exact / alpha, < 20 lines and < 3 copies, or not otherwise filed)` | `dup` |
| 64 | DUP-48 | aeyakovenko/percolator-lean | `[dup] Verify (cross-program): 33 small duplicate clusters (exact / alpha, < 20 lines and < 3 copies, or not otherwise filed)` | `dup` |
| 65 | DUP-49 | aeyakovenko/percolator-lean | `[dup] cross-program: 13 small duplicate clusters (exact / alpha, < 20 lines and < 3 copies, or not otherwise filed)` | `dup` |

Counts: 15 lean-svm `dsl-primitive`, 9 percolator-lean `not-on-dsl` (8 programs + the pin bump), 41 percolator-lean `dup` (31 families + 10 per-program small-dup drafts); 65 drafts.
