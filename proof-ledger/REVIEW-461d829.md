# Proof-ledger review: 91efa2f → 461d829 (c50d45b + 5ea6e83 + 0fab556 + 1d33360 + 461d829, "p6-rew"; lean-svm 66fe2cb unchanged): RewardModule on the #247 layout
5 commits, all bodies empty, +17,463 / −0. Only `Percolator.lean` (+3 imports) is touched outside `Percolator/Reward/`. **New:** `Audit/{Reward,RewardBase,RewardInitBid}` (725 raw / 525 code), `Proofs/*` ×16 (16,172 / 15,859), `Abi/Reward` (289, 16 `#guard`), `AUDIT.md` (274). **Unchanged:** `RewardModule.lean`, every pin, all of Verify / Core / Vault / docs. No `sorry` / `axiom` / `native_decide`. Static review only (git show / archive): ask main for a strict build.
```
LEDGER 461d829: 19 same, 5 changed, 32 missing, 182 ok, 522 WEAKER  (= 91efa2f exactly: no reward row moved; the 5 / 32 are 91efa2f's)
AUDIT  insurance surface 5310 (91efa2f's −6, not this range), P1 822, 83 promises, 72 no-witness, 13 upstream Audit/ files (+3 Reward)
REWARD Impl (hand-written RewardModule.lean) 893 file / 774 closure; Audit 525; 10 promises + 10 paired NV, 0 standalone; 0 ∀-forward
       Audit/Impl 0.59x file (core-track metric), 0.65x closure (505 / 774); (Impl+Audit)/Impl 1.59x; O1 1,934 (+288 over dispatch); Core reached: none
```
**Headline. Inside #247's size targets with no Core leak, but the leak is absent because the funding path is: `runReward` fixes `defaultCpiHandler`, so Op 1 succeeds only with `availMkt = 0`, a conclusion. Fee-funded epochs (#151) are unmodelled. All 5 success promises are backward (`rewardOk = true →`). There is no ∀-forward SettleEpoch / ClaimQuote and no vault-backing ledger. Bids are irrevocable and burned at settle, so the bidder's exit (settle → claim pays) has no promise. A non-empty settle is unwitnessed, and its burn is unstated.**
## 1. Promises (Q1)
- **Real user promises?** Statements match the code read (exact pay `batchPayoutNat`, `xy = k` `quotePaid`, receipt reap `accts rec = none`, rent refund, dust → rollover, SPL v1 deltas, PDA). Gaps:
  - **Settle (P3), `totBids > 0`:** no escrow debit, mint-supply or sink effect, and **no frame**. The frame exists only for `totBids = 0`.
  - **Start (P1):** no frame, no epoch init (`endSlot = slot + epochSlots`, `epochId`, `activeEpochAcc' = ep`, `epCfg`, magic), no normal-arm pot / `virtBids` formula.
  - **Bid / Claim:** no frame on the other `ep` fields (`quotePot`, `endSlot`, `virtBids`, `quotePaid`).
  - **Effect:** P3's `activeQuote = quotePot` premise, the claim-order / last-claimer story, and "a receipt changes only if its bidder signed" (clean-room #3) cannot be chained from the Audit.
- **Forward (∀ from pre-state):** **none.** Claim / Bid / Settle / Start / Init are all `rewardOk = true → …`. `fwd_handleClaimQuote_step` (RewardClaimFwd:631) is **concrete** (quotePot 100 / virt 10 / bids 30 / pay 75, intermediate states and the CPI result `hTcs` assumed); only `claim_eff_transfer_inputs` (:128, 503 lines, transfer-input preservation) is general. No general Bid forward lemma. Verify's `paying_claim` is SvmState-level and conditional on a mid-CPI `SplReady v`.
- **Owner-only:** bidder signer + `bidBidder` match (Claim), `rewSplV1AuthOk` (Bid). **No double claim:** reap + `MAGIC_BID` reject. Fresh epochs need `magic = 0`, so it holds by composition but is never stated. **Bid escrow refund:** none by design (IRREVOCABLE), so claim liveness is the whole bidder story.
- **Conservation:** per-step bucket equations only (Start 2-bucket, Settle 3-bucket conditional, Claim `pend'+roll'+pay`). The buckets are never tied to `SPL(quoteVault)`: no `Genesis` / `Ledger`, and no Σ receipts = `totalBids` (#106(b)). Settle's Σ-payout bound is pure `Nat` over a list.
- **Token-2022:** excluded (#250). `tTok = splTokenProgId` (P9) is a `defaultCpiHandler` artifact stated as a conclusion, and the T22 measured-delta credit is unaudited. **Premises:** `LocalTxSetup` (Nodup over all metas incl. `rest`; `requireNonDup` covers only the named accounts, so it also excludes duplicate trailing accounts), `RewardLive` / `RewardSplLive`, `pid ≠ T22`: pre-state, satisfiable (the NVs). No unsatisfiable premise found. Hidden behaviour: `availMkt = 0` / `tTok = SPL` (disclosed in docstrings + AUDIT.md "not audited").
- **NVs:** all hand-built `mkChain` fixtures, not from genesis.
  - **Hard arms:** Claim (PDA TransferChecked, pay 75, final claim, dust 0); Bid (SPL CPI, existing receipt).
  - **EASY arms:** Settle (`totBids = 0`, no burn CPI; the Abi has the same); Start (mismatched-market terminal-dust drain, not the live ≥ minBatch arm).
  - **Unwitnessed:** fresh receipt, burnMode 1 (Init and Settle). `defaultCpiHandler` does implement SPL Burn (op 8) and native TransferChecked (op 12), and their bodies are satisfiable by inspection for the settle state (PDA-owned non-native escrow ≥ totBids, initialized mint, supply ≥ amt; op 12 moves native lamports), so a `totBids > 0` settle in both modes is reachable but never run. #147: we deploy the wSOL sink.
  - **Core:** no CPI to Core anywhere, so no Core link and **no Core leak**.
## 2–4. Structure, LOC, AUDIT.md (Q2–Q4)
- **Structure:** no `Reward/Impl/` (0 / 5 ops DSL). Promises sit over the unchanged hand-written `RewardModule.dispatch`. **No checker:** `#core_audit_check` is Core-only; Reward has only `Hygiene.auditNamespace`. `Proofs/RewardStart` imports `Verify.TypedRewardModuleSpecs`. **Bytes:** ELF pin `TypedCertifiedRewardModule` unchanged (38,720 B `db6e906d…`; README's 38,672 is stale), cited nowhere in Audit / AUDIT.md. **No smoke needed.**
- **LOC:** Audit 525 vs Impl 893 = **0.59×** (file), 0.65× (closure). Reach: perc 1,279 = RewardModule 696 + Layout 84 + Audit 499; O1 1,934. Within ≤ 1× / ≤ 2×. A linked Core handler would add ~2.2K (Vault W1–W3) unless Op 1 is stated against Core Audit's `ClaimRewardBooksAndAuth` (BufferAndIns:85) as a named callee contract.
- **AUDIT.md (grade C+ vs the clean-room A−):**
  - **Good:** Rust primer, per-promise prose, honest "not audited" (Core CPI, T22, codegen).
  - **Missing:** an Impl checklist (893 lines, nothing named to check); the trusted base (`executeChainTxn` / `serializeTx` / `LocalTxSetup` / `defaultCpiHandler` / SHA PDA); `#print axioms` + the ELF pin; known gaps (no forward, no ledger, no frame on Settle / Start, easy-arm NVs, fixtures not reachable).
  - **Overclaims:** "universal batch solvency" (pure arithmetic), and "REAL" / "!" tone.
## 5. Ledger (Q5; reward rows only, no re-pin; story S14 unchanged)
- **PARTIAL restore candidates** (33d2566 precedent: `LocalTxSetup` added): `handleClaimQuote_{unsettled,closed}_no_post` → P10 conjunct 1 (chain-level, stronger frame); `compiled_bid_measured_credit` → P9 (SPL v1 only, so the any-handler measured delta is lost). **Not restored:** `reward_resolved_submin_zero_virt_clears` (pure Nat; P1 implies its content only on the dust arm).
- **Stay WEAKER:** `handleSettleEpoch_exists`, `reward_settleEpoch_dispatch_exists`, `handleClaimQuote_exists`, `claimTail_zero_succeeds`, `*_claimQuote_liveness` ×3, `*_settleEpoch_liveness_*` ×3, `reward_{claims_solvent,epoch_conserved}`, `openRewardDbTrace_full_lifecycle_witness` (#151), `reward_*_ownerPin` ×8.
## 6. DSL blockers (Q6)
- **New #19 candidate: in-program PDA verification** (recompute the SHA-256 PDA from seeds + pid and compare to a passed account; #3 covers PDA-*signed* calls only): `verifyRewAuthPda_spec` is ~396 lines (RewardInitCore:208–603). Otherwise Reward hits #3 (the runner hard-codes the handler; a callee contract is needed for ClaimReward), #4 (fresh vs existing receipt, burn vs sink), #5 (mulDiv), #6 (ledger), #7 (receipt close + reap), #8 / #250, #12 (measured balance delta across a CPI), #17 (bid → settle → claim), #11. **Refinements:** #11 should cover an optional account gated by a stored flag (burnMode ⇒ 7th account). #12 should name the pre / post balance-delta read.
## 7. Optimizations (Q7; measured at 461d829)
| item | measured | est. |
|---|---|---|
| ∀-forward Claim / Bid promises (needed for §1 anyway); the NVs become instantiations (Vault W1 pattern) | concrete runs `claim160_ok` 819 + `bid60_ok_good` 535 + `transferInputs_of_getSlot` 189 + concrete step 235 | NV side shrinks; net not estimated (the general forward proof is new work) |
| cpiTrace kit / `poly_*` wrappers (Vault ~503 / 98) | 0 `cpiTrace` uses (rejects are chain-level `accts = c.accts`), no wrappers | none needed |
| One TransferChecked-under-`defaultCpiHandler` kit (plain / PDA-signed), shared with Core `Cash` | Reward 260 + 219 + 190 (`tcs_stack_prefix`) + 235; `defaultCpi_spl_auth` ×2 (Reward 89 = Core Cash 87); Cash 218 + 70 | ~−600 |
| getSlot lemmas ×5, `list_ge{6,9,10,12}` | 176 + 53 | ~−180 |
| Layout-driven fixture builder shared with Vault (`mkSplTokAcct` defined in both Abis; `*_props/_setup/_live/_lookups` prologues) | Reward 473 + Vault 4,169 | ~−30% |
| Audit: `Rejects := rewardOk = false ∧ accts = c.accts` ×8; metas destructuring repeated in promise + NV | ~40 | Audit ~−25 |
## 8. Suggested comments
> **#247, 91efa2f..461d829 (p6-rew), statement-level.** The Reward port adds 10 promises + 10 NVs over the unchanged `RewardModule.dispatch` (ELF pin `db6e906d` unchanged; 0 / 5 DSL; no `Reward/Impl`; no checker). Audit 525 vs Impl 893 = 0.59× (closure 0.65×) with no Core leak. (1) **All 5 success promises are backward.** There is no ∀-forward SettleEpoch / ClaimQuote, (the claim forward step lemma is concrete-only; `claim_eff_transfer_inputs` is the reusable general piece). (2) **No ledger:** nothing ties `active + rollover + pending` to `SPL(quoteVault)` or Σ receipts to `totalBids`. (3) **Settle (`totBids > 0`) and Start have no frame,** and Settle states no burn / sink effect. Bid / Claim leave the other epoch fields unframed, so the promises don't chain. (4) **Easy-arm NVs:** Settle is an empty epoch and Start is the mismatched-market dust drain. No `totBids > 0` settle (burnMode 0 or 1) is witnessed anywhere. (5) **Op 1 `availMkt = 0`** is a `defaultCpiHandler` artifact. Fee-funded epochs (#151) need a linked handler stated against Core Audit's `ClaimRewardBooksAndAuth` (no leak). AUDIT.md lacks an Impl checklist, the trusted base, `#print axioms` / the pin, and the gaps above. Opts: a shared TransferChecked kit with Core Cash ~−600, getSlot / list_ge dups ~−180, a fixture builder shared with Vault. New #128 candidate #19: in-program PDA verification (`verifyRewAuthPda_spec` ~396 lines). Ledger: no reward row moved (2–3 PARTIAL candidates).

**Issue draft:**
> **[proof gap] RewardModule Audit (461d829): a bidder's exit has no promise: irrevocable bid → non-empty SettleEpoch → ClaimQuote pays.** A bid is irrevocable, and its target tokens are burned (or sunk) at settle, so the claim is the bidder's only value. Today:
> - `SettleEpochClearingAndConservation` / `ClaimQuotePayoutAndReceiptClose` are backward only (`rewardOk = true →`); P3 states no frame or burn effect when `totBids > 0`; the only settle NV / `#guard` is an empty epoch.
> - Nothing ties `pendingClaims` to `SPL(quoteVault)`, so the claim's `checkedSub` / `newClaimed ≤ quotePaid` / transfer could revert.
> - The Verify replacements were removed at ca1d7ab (ledger S14 WEAKER; #83 / #106 / #130 / #147 / #151 closed on them).
>
> **Close by:**
> - (a) a ∀ promise: at `slot ≥ endSlot`, from pre-state facts, SettleEpoch succeeds for burnMode 0 **and** 1, with `quotePaid`, the escrow / supply / sink deltas and a frame; (b) a ∀ promise: a settled epoch + a matching receipt + the ledger ⇒ ClaimQuote succeeds paying exactly `batchPayoutNat`;
> - (c) a reachable-state ledger (`Genesis` from InitReward): `SPL(quoteVault) ≥ active + rollover + pending`, Σ live receipts = `totalBids − claimedBids`, `claimedQuote ≤ quotePaid`;
> - (d) a `totBids > 0` settle NV in each burnMode, plus a fee-funded Start via Core's Audit contract.

Files: this review; `audit-surface/reward-track.tsv` (new); `audit-surface/track.tsv` +1. `replacements.tsv` / `core-track.tsv` / `dsl-port.tsv` untouched (91efa2f's reviewer owns them).
