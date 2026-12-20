# OPTIMIZE-0686163: proof/witness size cuts for #247 audit port (+ #240 LOC)

Base: percolator-lean origin/main 0686163 (read-only `git show`/`grep`, no builds). Every "replace with X" is matched by
signature/statement only, so each row needs a compile check. Paths: PW/PC = Core/Proofs/{Withdraw,Core}.lean, IW/IC = Core/Impl/
{Withdraw,Core}.lean, AW/AC = Core/Audit/{Withdraw,Core}.lean, AB = Core/Abi/Core.lean, Ctx = Verify/AbstractKernelSpecsCtx.lean, PVPF = Verify/PromiseVaultPayFwd.lean, INS = Verify/PromiseInsBufWithdrawCpi.lean.
Core dirs, raw `wc -l`: Impl 292, Audit 236, Proofs 2,833, Abi 237 (3,598); the checker counts code lines (207/171/2,674/180 = 3,232). No row weakens a public promise.

| # | Opportunity (measured) | Where | Saves | Effort | Risk |
|---|---|---|---|---|---|
| 1 | Hand-rolled SHA-256 + off-curve modPow for 2 witness PDAs. TypedChainComposition.lean:271 gets the same `pda3SeedsBytes` shape from `createProgramAddress_isValidPda _ _ _ (by decide) (by decide)` (CryptoPda.lean:1055: obligations are `createProgramAddress .. = pk` and `ed25519IsOffCurve pk = true`) | PVPF:8592-9164 (573) | ~560 V | S | L (decide cost unknown) |
| 2 | Op 7 freshness loop walked by hand on the witness state. Firm: `open_checkFresh_ok` (PW:1385-1720, 336) is exactly `CollatFreshFor`'s hypotheses and conclusion (PVPF:487). `collatFresh_of_open` (PVPF:1072) proves it; instantiating costs 17 lines (PVPF:10022). Re-key CollatFreshFor by (pfl, prog, mkts), not vault `wm[5/10/11+k]`. Conditional: `open_dispatch_ok_of` (PW:1721-1916) drops to ~20 only if `withdraw_runs`/`FlatReady` (CoreFlatWithdrawFwd:41,207) is lifted from flat-only to a CollatFreshFor premise | PW:1368-1916 | ~300 C firm + ~190 C cond., +80 V | M | L-M |
| 3 | Handler specs that Audit never states: op22 clear/bind + all `*_verify_prefix` are dead. op14 `startWindDownHandler` only bridges (byte4/patch lemmas) to the deployed `Core.SimpleOps.windDownAction` (SimpleOps:275), which `windDown_refines` (RefineWindDown:55) already refines. `withdrawCollateralHandler` only feeds P5. Delete them, or have Audit state `h.model` and take the frame from DSL `nonTarget_unchanged`/`protects` (Core/Proofs uses 0 of protects/nonTarget_unchanged/backward_ok; 2 generic lemmas at PC:377,400). Op 7 part needs #4's pre-lemma | IC:19-110, IW:14-90, PC:28-339, PW:34-184+356-435 | ~650 C | S | L (needs a decision) |
| 4 | handleWithdrawCollateral peeled 3 times: Verify `_complete` (AbstractVaultSpecsCollateral:311), `withdraw_prefix_extract` (PW:222-355), P6 re-peel (PW:1105-1237). Factor a premise-free pre-CPI lemma out of `_complete` and use it everywhere (P7 must not gain `hNe22`/TransferFunds). `checkAllLegsFreshLoop_expIm` (PW:858-1073) plus `verifyLegFresh_cachedIm` and its margin helpers (PW:539-733, used nowhere else) duplicate Verify's `all_fresh`/`live_leg`. Add `cachedIm = newMarginNat` to `LiveLeg` (AbstractVaultSpecsFinalize:129, 3 uses) and reuse `SiblingsFresh`. Keep the pointer→chain-account lift `findMkt..slot_idx` (PW:734-857). Free extra: `hRes` (PW:382) already has VaultPost `debit/credit/untouched`, but only `dexCommit/stateCommit` are used (:419-420), so P5 can gain SPL legs + frame for ~10 lines | PW:222-355, 539-733, 858-1237 | ~500 C (subsumes #5), +40 V | M | M |
| 5 | Standalone version of #4's margin part: `legEffQtyNat/legMarginNat/ceilDiv` (IW:106-141) = `effNat/newMarginNat` (AbstractKernelSpecs:473-484) + `marginAdlFloorNat` (Ctx:607-631). PW:539-673 re-proves `effQtyCeil_spec`/`computeMarginWithAdlFloor_spec` (Ctx:635,726, 3-line `margin_fin`). Move the pure defs to one whitelisted module | PW:539-673, IW:106-141 | ~120 C if #4 is skipped | S | L |
| 6 | Generic witness: `Witnessed P Extra := ∃ x, Pre x ∧ Extra x ∧ Post x` + `of_promise` generalizes `mk_im_nv`/`mk_books_nv` (PW:1922,2003). Add `vaultLive_of_decide` (VaultLive proved twice, PW:1304 and 2049) and `coreOk_of_run` (5 copies) | PW:1922-2076, PC:655-737; Audit NV defs AC:71-95 + AW:88-130 (68) | ~120 C + ~45 Audit | S | L |
| 7 | Op 22 forward is a 161-line hand peel. Op 14 needs only 27 (RefineWindDown:65) because `windDownAction` is a Query action, while op 22's handler is hand-written, so write a `svm_fwd_step` constructive | PC:460-620 | ~120 C | S-M | M |
| 8 | One fixture lib `Core/Abi/Fixtures.lean`, built on PVPF's named-offset `mkBytes/putFieldList` (PVPF:1187-1300) + `dexImg/pflImg legs/mktImg/splTok/mint/mkChain ts`. AB:114-178 Op 7 images = PW:1240-1289 byte-for-byte (same keys; the IM NV state IS AB's "happy active 1-leg" #guard). AB:23-58 ≈ PC:626-653. There are 4 chain builders (WitnessAuto.mkChain, AB:51, PVPF:9262) and 4 byte styles. Generic lookup/Prefix lemmas would replace PVPF open_A*/K*/pref ×2 (PVPF:9403-9474, 10308-10366) | ~500 fixture lines | ~170 C + ~100 V | M | L |
| 9 | Partial vs full burn: diffed pairs share ~210 lines textually (settled 42, delayed 65, Settled def 38, validates 24, checked 23, zero_checked 21; zero_time 7). Factor shared CPI/Core lemmas, keep receipt-close parts. ≤200 is a ceiling; 38 of it is statement defs | PVPF:5180-5994 vs 6933-8590 | ≤200 V | M-H | M |
| 10 | Vault/Ins CPI tails are structural twins (`mid_mem_frame` INS:504/PVPF:4528, `local_burns_apply` 1766/5232, `*_cpi_validates`/`checked`) but share <5% text. Needs lean-svm `CpiUpdate2` generics | INS + PVPF | ~100 V (low conf.) | M | L-M |
| 11 | Checker: (a) NV must be `Witnessed P _`, i.e. semantically paired (today only "contains ∃", AuditChecker:293). (b) Dead-decl rules: every Impl decl reachable from Audit statement types (flags all handlers + specs, #3), every Proofs decl from `audit_complete` (flags clear/bind + verify_prefix). (c) Print reached-Core LOC from the `walkReach` set (:196,332) in AUDIT_SURFACE (:410). (d) Every NV state is a named fixture with an Abi #guard twin | AuditChecker | 0 (+~60), less review | S | L |

Total ≈ 2,850: Core ~2,000 of 3,598 raw (rows 2-4, 6-8; #5 is inside #4; ~190 conditional), outside the Verify cap. Verify gross ~-960, +120 for
the #2/#4 generalizations, net ~-840 (59,518 → ~58,700). Order by lines×risk: 1, 3+4, 2, 6, 8, 7, 9, 10. Land #11(b) first.
Caveats: `#guard` is compiled eval, not a kernel proof, and no kernel-decided `dispatch` success was found (grep), so NVs share the
*state* (#8) and take the run from forward theorems (#2). Fixtures placed outside Core/{Abi,Proofs} would leave the surface count. Task
items with nothing to report at 0686163: instant vs delayed (only INS:2035 `instant_withdraw_cpi_settled`, 47 lines, mostly
statement); insurance NV files (none; InsuranceContract:563 is a counterexample fixture, not an NV).

## Draft comment for #247 (<=25 lines)
> Optimization pass on 0686163 (read-only, no builds; replacements matched by statement, so each needs a compile check).
> Est. ~2,000 of the 3,598 raw Core/{Impl,Audit,Proofs,Abi} lines (~190 conditional), with no promise weakened:
> 1. Handlers Audit never states (op22 clear/bind + verify_prefix: dead; op14 handler only bridges to the deployed
>    `Core.SimpleOps.windDownAction`, which `windDown_refines` already refines; op7 handler only feeds P5): ~650. Delete them, or
>    make Audit state `h.model` and take the frame from DSL `nonTarget_unchanged`/`protects` (0 uses in Core/Proofs today).
> 2. The IM witness walks the freshness loop by hand. `open_checkFresh_ok` is `CollatFreshFor`'s exact statement, and
>    `collatFresh_of_open` already proves it. Re-key CollatFreshFor by pfl/prog/mkts: ~300. Lifting `op7_flat_withdraw_exists`
>    off flat-only would also collapse `open_dispatch_ok_of`: ~190.
> 3. handleWithdrawCollateral is peeled 3x (`_complete`, `withdraw_prefix_extract`, P6). Factor one premise-free pre-CPI lemma
>    (so P7 gains no premise), add `cachedIm = newMarginNat` to `LiveLeg` and reuse `SiblingsFresh`: ~500. This also removes
>    the second margin Nat model (IW:106-141 vs `effNat/newMarginNat`) and its re-proved specs. Bonus: `hRes` already carries
>    VaultPost `debit/credit/untouched`, so P5 can gain SPL legs + a frame for ~10 lines.
> 4. `Witnessed P Extra` + `of_promise` (generalizing mk_im_nv/mk_books_nv), `vaultLive_of_decide`, `coreOk_of_run`: ~165,
>    and Audit NVs become semantically paired with their promise.
> 5. Op22 forward: replace the 161-line hand peel with a `svm_fwd_step` constructive: ~120.
> 6. One `Core/Abi/Fixtures.lean`: AB:114-178 duplicates PW:1240-1289 byte-for-byte, and the IM NV state is the Abi
>    "happy active 1-leg" #guard. Use PVPF's named-offset `mkBytes` builders everywhere: ~170 (+~100 in Verify).
> Checker asks: (a) NV must be `Witnessed P _` (today only "contains ∃"); (b) dead-decl rules, i.e. every Impl decl reachable
> from Audit statement types and every Proofs decl from `audit_complete` (this would flag item 1); (c) print the reached Core
> LOC from the `walkReach` set, so the ~2.7K reached Core is reported, not hand-counted. Table: OPTIMIZE-0686163.md.

## Draft comment for #240 (<=10 lines)
> LOC impact of the #247 optimization pass on Verify (59,518 now): est. net ~-840.
> - PVPF:8592-9164 hand SHA-256/modPow for 2 witness PDAs (573) → `createProgramAddress_isValidPda (by decide)` as in
>   TypedChainComposition:271: ~-560.
> - Partial/full-burn WithdrawVault pairs share ~210 lines textually: ≤-200. PVPF fixture/lookup boilerplate: ~-100.
>   Vault/Ins CPI-tail twins via lean-svm generics: ~-100 (low confidence).
> - Cost: +~120 to re-key CollatFreshFor and extend LiveLeg/`_complete` (this buys ~-1,000 in Core/Proofs, outside the cap).
