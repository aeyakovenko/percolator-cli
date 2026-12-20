# OPTIMIZE-0686163: proof/witness size cuts for #247 audit port (+ #240 LOC)

Base: percolator-lean origin/main 0686163 (read-only `git show`/`grep`, no builds). Every "replace with X" is matched by
signature/statement only, so each row needs a compile check. Paths: PW/PC = Core/Proofs/{Withdraw,Core}.lean, IW/IC = Core/Impl/
{Withdraw,Core}.lean, AW/AC = Core/Audit/{Withdraw,Core}.lean, AB = Core/Abi/Core.lean, Ctx = Verify/AbstractKernelSpecsCtx.lean, PVPF = Verify/PromiseVaultPayFwd.lean, INS = Verify/PromiseInsBufWithdrawCpi.lean.
Core audit dirs today: Impl 292, Audit 236, Proofs 2,833, Abi 237 (3,598) + AuditChecker 477. No public promise is weakened by any row.

| # | Opportunity (measured) | Where | Saves | Effort | Risk |
|---|---|---|---|---|---|
| 1 | Hand-rolled SHA-256 + off-curve modPow for 2 witness PDAs; TypedChainComposition.lean:271 gets the same `pda3SeedsBytes` shape from `createProgramAddress_isValidPda _ _ _ (by decide) (by decide)` (CryptoPda.lean:1055) | PVPF:8592-9164 (573) | ~560 V | S | L (decide cost unknown) |
| 2 | Op 7 freshness loop walked by hand on the witness state. `open_checkFresh_ok` has exactly `CollatFreshFor`'s hypotheses and conclusion (PVPF:487), which `collatFresh_of_open` (PVPF:1072) proves generically; costs 17 lines at PVPF:10022. Restate CollatFreshFor over (pfl, prog, mkts) keys, not vault `wm[5/10/11+k]`. Lift `op7_flat_withdraw_exists` (CoreFlatWithdrawFwd:378) to take CollatFreshFor so `open_dispatch_ok_of` is about 20 lines | PW:1368-1916 (549) | ~490 C, +80 V | M | L-M |
| 3 | Handler specs that Audit never states: op22 clear/bind + `*_verify_prefix` unused; op14 `startWindDownHandler` only bridges (byte4/patch lemmas) to the deployed `Core.SimpleOps.windDownAction` (SimpleOps:275), already refined by `windDown_refines` (RefineWindDown:55); `withdrawCollateralHandler` only feeds P5. Delete (or make Audit state `h.model` and take frame/owner-only from DSL `nonTarget_unchanged`/`protects`) | IC:19-110, IW:14-90, PC:28-339, PW:34-184+356-435 | ~650 C | S | L (needs a decision) |
| 4 | handleWithdrawCollateral peeled 3 times: Verify `_complete` (AbstractVaultSpecsCollateral:311), `withdraw_prefix_extract` (PW:222-355), P6 re-peel (PW:1105-1237). Backward loop `checkAllLegsFreshLoop_expIm`+`findMkt..slot_idx`+`verifyLegFresh_cachedIm` (PW:674-1073) re-derives `SiblingsFresh`/`TrailLeg` (AbstractVaultSpecsFinalize:180,202), which `_complete` already returns. Add signer/link/totCap facts to `_complete` and `cachedIm = newMarginNat` to `LiveLeg` (:129, 3 uses) | PW:222-355, 674-1237 | ~450 C, +40 V | M | M |
| 5 | Nat margin model duplicated: `legEffQtyNat/legMarginNat/ceilDiv` (IW:106-141) = `effNat/newMarginNat` (AbstractKernelSpecs:473-484) + `marginAdlFloorNat` (Ctx:607-631). PW re-proves `effQtyCeil_spec`/`computeMarginWithAdlFloor_spec` (Ctx:635,726 are 3-line `margin_fin`). Move the pure defs to one whitelisted module | PW:539-673 (135), IW:106-141 | ~150 C (overlaps #4) | S | L |
| 6 | Generic witness: `Witnessed P Extra := ∃ x, Pre x ∧ Extra x ∧ Post x` + `of_promise` generalizes `mk_im_nv`/`mk_books_nv` (PW:1922,2003); plus `vaultLive_of_decide` (VaultLive proved twice: PW:1304, 2049) and `coreOk_of_run` (5 copies) | PW:1922-2076, PC:655-737; Audit NV defs AC:71-95 + AW:88-130 (68) | ~120 C + ~45 Audit | S | L |
| 7 | Op 22 forward proved by a 161-line hand peel. Write `op22_constructive` in the op14 style (RefineWindDown:65, 27 lines; `svm_fwd_step`) | PC:460-620 | ~120 C | S-M | L |
| 8 | One fixture lib `Core/Abi/Fixtures.lean`: PVPF's named-offset `mkBytes/putFieldList` (PVPF:1187-1300) + `dexImg/pflImg legs/mktImg/splTok/mint/mkChain ts`. AB:114-178 Op 7 images = PW:1240-1289 byte-for-byte (same keys; the IM NV state IS AB's "happy active 1-leg" #guard). AB:23-58 ≈ PC:626-653. Also 4 chain builders (WitnessAuto.mkChain, AB:51, PVPF:9262-9297) and 4 byte styles (INS-side InsuranceContract:563 `ofFn`). Generic lookup/Prefix lemmas replace PVPF open_A*/K*/pref ×2 (PVPF:9403-9474, 10308-10366) | as listed (~500 fixture lines) | ~170 C + ~100 V | M | L |
| 9 | Partial vs full burn (diffed: 7 pairs share ~210 lines textually: settled 42, delayed 65, def 38, validates 24, checked 23, zero_checked 21; zero_time only 7). Factor shared CPI/Core lemmas; keep receipt-close parts | PVPF:5180-5994 vs 6933-8590 | ~200 V | M-H | M |
| 10 | Vault/Ins CPI tails are structurally twins (`mid_mem_frame` INS:504/PVPF:4528, `local_burns_apply` 1766/5232, `*_cpi_validates`/`checked`) but share <5% text. Needs lean-svm `CpiUpdate2` generic lemmas | INS + PVPF | ~100 V (low conf.) | M | L-M |
| 11 | Checker: (a) NV must be `Witnessed P _`, so it is semantically paired (today: "contains ∃", AuditChecker:293); (b) dead-decl rule: every Impl/Proofs decl must be reachable from `audit_complete` (this would have caught #3); (c) report reached Core LOC from the `walkReach` set (:196,332) via decl ranges in AUDIT_SURFACE (:410); (d) every NV state must be a fixture with an Abi #guard twin | AuditChecker | 0 (+~60), less review | S | L |

Total ≈ 2,750 lines: Core ~1,950 of 3,598 (rows 2-8, #5 counted inside #4), outside the Verify cap. Verify gross -960, +120 for
the #2/#4 generalizations, so net ~-840 (59,518 → ~58,700). Order by lines×risk: 1, 3, 2, 4, 6, 7, 8, 9, 10. Do #11(b) first.
Caveats: `#guard` is compiled eval, not a kernel proof. No kernel-decided `dispatch` success exists, so NVs share the *state*
(#8) and take the run from forward theorems (#2), not from decide. If fixtures live outside Core/{Abi,Proofs}, they leave the surface count.

## Draft comment for #247 (<=25 lines)
> Optimization pass on 0686163 (read-only, no builds; replacements matched by statement, so each needs a compile check).
> Est. ~1,950 of the 3,598 Core/{Impl,Audit,Proofs,Abi} lines, with no promise weakened:
> 1. Handlers Audit never states (op22 clear/bind + verify_prefix: dead; op14 handler only bridges to the deployed
>    `Core.SimpleOps.windDownAction`, already refined by `windDown_refines`; op7 handler only feeds P5): ~650.
>    Either delete them or make Audit state `h.model` and take the frame from DSL `nonTarget_unchanged`/`protects`.
> 2. IM witness walks the freshness loop by hand (PW:1368-1916). `open_checkFresh_ok` is `CollatFreshFor`'s exact statement,
>    and `collatFresh_of_open` already proves it. Re-key CollatFreshFor (pfl/prog/mkts instead of vault wm indices) and lift
>    `op7_flat_withdraw_exists` to open legs: ~490.
> 3. handleWithdrawCollateral is peeled 3x (`_complete`, `withdraw_prefix_extract`, P6). PW:674-1073 re-derives `SiblingsFresh`.
>    Add `cachedIm = newMarginNat` to `LiveLeg` + signer/link facts to `_complete`: ~450. This also kills the duplicated
>    margin Nat model (IW:106-141 vs `effNat/newMarginNat`) and its re-proved specs (PW:539-673).
> 4. `Witnessed P Extra` + `of_promise` (generalizing mk_im_nv/mk_books_nv), `vaultLive_of_decide`, `coreOk_of_run`:
>    ~165, and Audit NVs become semantically paired with their promise.
> 5. Op22 forward: 161-line hand peel → op14-style constructive: ~120.
> 6. One `Core/Abi/Fixtures.lean`: AB:114-178 duplicates PW:1240-1289 byte-for-byte, and the IM NV state is the Abi
>    "happy active 1-leg" #guard. Use PVPF's named-offset `mkBytes` builders everywhere: ~170 (+~100 in Verify).
> Checker asks: (a) NV must be `Witnessed P _` (today only "contains ∃"); (b) a dead-decl rule, i.e. every Impl/Proofs decl
> must be reachable from `audit_complete` (this would have flagged item 1); (c) print the reached Core LOC from the
> `walkReach` set, so the ~2.7K reached Core is reported, not hand-counted.
> Details + file:line table: OPTIMIZE-0686163.md.

## Draft comment for #240 (<=10 lines)
> LOC impact of the #247 optimization pass on Verify (59,518 now): est. net ~-840.
> - PVPF:8592-9164 hand SHA-256/modPow for 2 witness PDAs (573) → `createProgramAddress_isValidPda (by decide)` as in
>   TypedChainComposition:271: ~-560.
> - Partial/full-burn WithdrawVault pairs share ~210 lines textually: ~-200. PVPF fixture/lookup boilerplate: ~-100.
>   Vault/Ins CPI-tail twins via lean-svm generics: ~-100 (low confidence).
> - Cost: +~120 to re-key CollatFreshFor and extend LiveLeg/`_complete` (this buys ~-940 in Core/Proofs, outside the cap).
