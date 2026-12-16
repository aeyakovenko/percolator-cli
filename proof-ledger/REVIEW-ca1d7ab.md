# Proof-ledger review @ca1d7ab: strangler-fig reduction (417K → 24.3K LOC)

`LEDGER ca1d7ab: 30 same, 0 changed, 0 missing-unreviewed, 160 replaced-ok, 570 replaced-WEAKER`

This compares the old stack (last reviewed head 3cd058e) with the new one at ca1d7ab. Program source is unchanged;
only `Percolator/Verify` was rewritten.

**Method.** The 557 missing rows and the 4 previously-LOST governance rows were grouped by user story.
- In 5 rows a surviving theorem states the same thing; they were mapped EQUIVALENT or SUBSUMED:
  - the 2 `InsSlippageAndNoSat` re-exports;
  - `handleLiquidate_rejects_healthy_victim` → `healthy_position_immune_to_liquidation`;
  - `computeMarginReq_exact` → `computeMarginReq_spec` (via `marginReqNat`);
  - `entry_ok_iff` → the per-leaf `entry_ok_iff`.
- 14 rows with no pinned theorem were recorded OK earlier, but the theorems they depended on are now deleted:
  - 2 theorems declared by macro: `op13_clearDeadLeg_losing_constructive` and `dispatch_oracleAmm_close_long_mode1_settled_exists`;
  - 12 helpers of deleted theorems.

  These 14 are now marked WEAKER.
- Every other row is WEAKER. Its new coverage is either "none", a Model theorem, a Conditional bridge with an
  undischarged hypothesis, or a weaker backward spec.

The tags were checked against the actual statements at ca1d7ab. They agree with the repository's own `PROOFS.md` §8,
which concedes the losses: G1 `WaveHandlers` undischarged, G2 `RefinesStep` undischarged, G3 no compiled forward
existence, G4/G5 vault and insurance refinement hypotheses, G6 ELF artifact parameters.

## Verdict per story (old strongest at 3cd058e → new strongest at ca1d7ab)

| # | Story | Rows lost | Verdict |
|---|---|---:|---|
| S01 | Insurance LP: deposit → request → withdraw exact payout, delayed and resolved exits | 61 | **WEAKER** |
| S02 | Buffer pool LP exit | 14 | **WEAKER** |
| S03 | Vault LP: deposit no-dilution, queued-exit exact payout and liveness, Op 9, takeover | 101 | **WEAKER** |
| S04 | Trader reduce/close incl. off-mark (#199), Op 23 settled/batch (#140/#145), LP grow/flip (#157), mode-4 IM (#159) | 42 | **WEAKER** |
| S05 | Liquidation: flash-loan mode 0/1 exact, fee, no-loop refusals (#137/#161), multi-leg | 37 (+1 EQUIV) | **WEAKER** |
| S06 | Buffer-charge provenance (#178/#182) | 60 | **LOST** (kernel-level only) |
| S07 | Exact Core rules: spread band, fee, funding+snap, ADL guard, anti-selective; PnL solvency / sums | 18 (+1 EQUIV) | **WEAKER** |
| S08 | Winner payout (#184) / #162 fronted chains / resolved claim + haircut | 36 | **LOST** (backward claim spec only) |
| S09 | Wind-down / outage exits (constructive Ops 10/13/14/16/17, composed drains, genesis) | 39 | **LOST → Model** |
| S10 | Flat exit / genesis / owner NI / multi-DEX / vault-never-insolvent | 28 | **WEAKER → Model + Conditional (G1/G2)** |
| S11 | Oracle-field frame (#139) | 2 | **LOST → Model** |
| S12 | Token-2022 chain preservation (#180) | 68 | **LOST** (guards/specs only) |
| S13 | Governance / incentives compiled traces and liveness | 15 | **LOST → Model + backward** |
| S14 | Reward claims / epoch liveness | 23 | **WEAKER** |
| S15 | Companion matcher strengthening | 14 | **WEAKER** |
| S16 | Certified-ELF entrypoint / forward-existence leaves | 8 (+1 SUBSUMED) | **WEAKER** (backward `_sound` only) |
| S99 | Insurance and vault cancel → re-request | 4 | **LOST** |

Every story was checked; none survives at equal strength.

What remains intact:
- the Layer-0 compiled backward handler and kernel specs (169 rows were already pinned to them);
- the backward `_sound` leaves of the 12 certified ELF targets;
- the model-level promises.

---

## DRAFT [proof regression] (not filed)

**Title:** ca1d7ab strangler-fig reduction removed compiled-level user guarantees for every exit, liquidation and
payout story; new stack covers them only as Model / Conditional / backward specs.

ca1d7ab deleted 1,886 verification files. Its own PROOFS.md §8 says "the reduction removed proofs, not only lines".
Below, per user story: the old compiled-level theorem (still in git history at 3cd058e) with a gist of what it said,
and what replaces it at ca1d7ab. Lineage issues: #178/#182 (buffer-charge provenance), #184 (winner payout),
#199 (off-mark full close), #198 (Op 9 in vault traces), #180 (Token-2022), #139 (oracle frame), #137/#161
(no-loop liquidation), #152/#134 (vault queue).

1. **Insurance / buffer LP exit (S01/S02)**
   - **Gone, compiled:**
     - `ins_delayed_exit_end_to_end` and `ins_resolved_delayed_exit_end_to_end`: request → wait → withdraw pays exactly
       the computed amount, with zero `InsCrossTxSync` assumed.
     - `ins_delayed_exit_from_genesis_other_users`, `buf_delayed_exit_end_to_end` and their genesis / multi-user
       witnesses.
     - `handleWithdrawK_exists` (forward).
     - `handleWithdrawK_minPayout_enforced` (**backward slippage guard**: the payout is at least `minPayout`;
       nothing at ca1d7ab mentions `minPayout`).
     - The share-ledger trace invariants.
     - `compiled_core_liveOp_tracked_market_ins_buf_laws`: all 21 Core handlers satisfy `MktInsStepLaw`.
     - The certified `withdraw_{insurance,buffer}_payment_exists`.
   - **Now:**
     - backward specs: `compiled_withdraw_exact_payout`, `ins_delayed_withdraw_pays_at_most_cap_compiled`;
     - `ins_lp_share_conservation_compiled`, which takes each Core step's `MktInsStepLaw` as a **hypothesis** (G5);
     - `ins_delayed_exit_request_cap_fair`, which is Model.
2. **Vault LP (S03)**
   - **Gone, compiled:**
     - `dispatch_spot_no_dilution` (deposit no-dilution bounds on compiled dispatch).
     - `handleWithdrawVault_payout_le_spot_equity`: payout ≤ spot equity (backward safety).
     - `compiled_lp_a_end_to_end_queued_payout` / `compiled_lp_a_exit_liveness` (#152, exact queued payout and liveness).
     - `compiled_vault_queue_ni` (#134).
     - `vault_compiled_trace_preserves_ledger` (including the Op 9 case, #198).
     - `pv{Deposit,Withdraw,Cancel}_requires_owner_signer` (only the fresh-receipt deposit case survives, as
       `percolatorVault_fresh_receipt_requires_signer`).
     - The certified `withdraw/request_delayed_exists`.
   - **Now:**
     - `percolatorVault_deposit_withdraw_nav_bounds`: backward, with intermediate states not tied to the entry state
       (PROOFS 4.5);
     - `vault_deposit_withdraw_no_dilution` and `vault_sovereign_exit_game`: Model (G4);
     - gate-kernel lemmas;
     - backward `certified_percolatorVault_*_sound`;
     - **no theorem** for Request/Cancel/SettleMatured/AMM-exit handlers.
3. **Trader reduce / close against the AMM (S04, #199 lineage)**
   - **Gone:**
     - all compiled forward existence: `tradeCore_mode1_offMark_exists` (underwater full close off-mark),
       `dispatch_oracleAmm_reducing_settled_exists`, `dispatch_matcher_reducing_multi_exists`, the #157 LP grow/flip
       dispatch theorems;
     - the #159 backward safety `dispatch_op23_bothIm` / `handleTrade_bothIm` (IM enforced on both legs of a mode-4
       flip);
     - `handleTradeWithMatcher_h2b_im_enforced`.
   - **Now:** `handleTradeWithMatcher_spec` / `_auth_spec` (backward), `reduce_only_never_increases_risk`
     (arithmetic), `compiled_close_strictly_reduces_position` (kernel).
4. **Liquidation (S05)**
   - **Gone:**
     - `core_dispatch_liquidate_mode1_exact` / `handleLiquidate_mode1_exact` (flash-loan path, exact effects);
     - `multiLeg_mode0/mode1_*_constructive`;
     - `handleLiquidate_partial_second_errors_of_post`, `..._after_other_markets_errors`,
       `..._after_mixed_mkts_errors` (no-loop refusals, #137/#161);
     - the `SlotLiqSeq.totalFee_*` bounds;
     - `handleLiquidate_trigger_and_exact_fee`;
     - `bankrupt_or_dead_portfolio_admits_unsigned_liquidation`.
   - **Now:** `compiled_liquidate_passes_guard`, `healthy_position_immune_to_liquidation` (kept, EQUIVALENT to the old
     healthy-victim rejection), and the firewall/buffer kernels.
5. **Buffer-charge provenance (S06, #178/#182)**
   - **Gone:**
     - `nonbankrupt_ops_never_charge_buffer` (refresh/trade/matcher/liquidate charge the buffer only through a
       bankruptcy);
     - `transaction_settlement_origin`;
     - `compiled_liquidation_charge_effect`, `compiled_clearDeadLeg_charge_effect`;
     - all trade / matcher / deposit / withdraw / refresh / resolve / takeover counter frames;
     - `buffer_shortfall_trace_conservation`.
   - **Now:** only the kernels `compiled_buffer_absorbs_shortfall` and `compiled_firewall_exhausts_equity_first`.
     The "only bankrupt liquidation can charge the buffer" guarantee is not stated anywhere.
6. **Exact Core rules (S07)**
   - **Gone:** `handleTrade_open_arm_spread_band`, `tradeCore_mode0_spread_band`, `applyExecSpread_clamp_band`,
     `handleTradeWithMatcher_binds_limit_and_buy`, `handleUpdateOracle_funding_and_snap` (G8),
     `op12_anti_selective_sibling_fresh`, `adlActive/mode0_winddown_iff_adl_guard`, `applySidePay_*`,
     `programAgaveTrace_preserves_fullInv`, `typed_chain_bounty_not_claimable_maxFront5000`.
   - **Now:** the kernel specs, `computeMarginReq_spec` (EQUIVALENT to the fee formula) and
     `core_op4_oracle_auth_and_clamp`.
7. **Winner payout / resolved claim (S08, #184 lineage)**
   - **Gone:**
     - `winner_open_close_realise_withdraw_exact_payout` (#184 general exact payout);
     - `winner_fronted_op23_op10_op7_exact_chain` and the multi-leg chains (#162);
     - `genesis_resolveMarket_claimResolved_zero_debt_full_payout`;
     - `genesis_dispatch_resolveMarket_winner_haircut_le_trace_debt`;
     - `permissionless_live_realize_flat_winner_exact_seq`;
     - the live-refresh `winner_exists`.
   - **Now:** `handleClaimResolved_spec` (backward), `payout_matches_compiled_claim` (definitional),
     `realizeWinnerPnl_spec` (kernel).
8. **Wind-down / outage exits (S09)**
   - **Gone:**
     - every constructive compiled step: `op10_probeBankrupt_constructive`, `op13_clearDeadLeg_constructive`,
       `op13_clearDeadLeg_losing_constructive`, `op14_startWindDown_constructive`,
       `op16_resolveMarket_constructive`, `op17_claimResolved_constructive`;
     - `winddown_mixed_drain_resolve_claim`, `winddown_zero_oi_exit_all_claimants`,
       `reachable_winddown_composed_exit_from_genesis`;
     - `constructive_outage_exit_*`, `multiMarket_withdraw_stale_sibling_ok`;
     - `op19_closeAccount_dispatch_exists`.
   - **Now:** `outage_winddown_permissionless_progress` and `winddown_bounded_exit_game`, both Model (G3), plus two
     backward guards.
9. **Flat exit / genesis / non-interference / multi-DEX (S10)**
   - **Gone, compiled and unconditional:**
     - `vault_never_insolvent`, `no_unauthorized_outflow`, `bounty_not_claimable` (`TypedComposition`, built on a
       discharged `WaveHandlers`);
     - `core_unconditional_flat_withdraw_from_genesis`, `multiDex_core_flat_withdraw_from_genesis`,
       `core_dispatch_preserves_flat_nondelegated`, `core_unconditional_flat_withdraw_with_owner_other_txs`;
     - `op7_withdraw_open_multiLeg_live_constructive`;
     - `core_dispatch_withdrawCollateral` (existence plus exact payment).
   - **Now:**
     - `typedChainTrace_*`, `compiled_trace_backs_five_buckets` and `two_dex_solvency_compose`, all **conditional on
       `WaveHandlers`** (G1);
     - `flat_exit_lifts_to_compiled`, conditional on `RefinesStep` (G2);
     - CoreWorld Model promises;
     - `compiled_withdraw_guards_match_model` (backward).
10. **Oracle-field frame (S11, #139)**
    - **Gone:** `dispatchFrame` (no instruction other than Op 4 moves oracle fields, over all 21 ops).
    - **Now:** only the Model `core_rules_and_authorities_frozen`.
11. **Token-2022 (S12, #180)**
    - **Gone:** `token2022_trace_preserves_globalInv` and the per-op preservation lemmas (all Core ops plus external
      steps), the owner-pin traces, and the thaw witnesses.
    - **Now:** Token-2022 guards, InitDex extension specs, `TransferChecked` commit specs, and one InitDex fixture.
12. **Governance / incentives (S13)**
    - **Gone:**
      - `compiled_gov_trace_escrow_solvency`, `compiled_gov_trace_proposal_passed_authorized`,
        `compiled_gov_trace_veto_is_terminal`, `compiled_gov_dispatch_owner_only_decrease_or_close`;
      - `compiled_inc_trace_mint_cap_and_supply`, `compiled_inc_dispatch_cross_user_non_interference`;
      - `gov_lock_vote_wait_unlock_liveness` / `certified_governanceModule_unlock_liveness`;
      - `inc_two_lp_claim_liveness_story`.
    - **Now:** backward handler specs, the backward certified `_sound` leaves, and the escrow/claim exit games
      (Model).
13. **Reward (S14)**
    - **Gone:** `reward_claim_quote_liveness_and_solvency`, `handleClaimQuote_exists`, `handleSettleEpoch_exists`,
      the `*RewardDbTrace_*_liveness` theorems, `verifiedRewardDbTrace_preserves_inv`, and
      `certified_rewardModule_claim_payment_exists`.
    - **Now:** `rewardModule_deposit_claim_conserved` and `certified_rewardModule_claimQuote_sound`, both backward.
14. **Companion matchers (S15)**
    - **Gone:** `limitMatcher_place_and_cancel_require_owner_signer` (place and single-order cancel are still
      covered by `limitMatcher_place_requires_owner_signer` / `limitMatcher_oco_cancel_clears_slot`, but the
      `CancelAll` operation has no spec),
      `tryFillOrderSlot_latched_stop_fills_after_retrace`, `ewmaOracle_crank_preserves_band_from_input`, and the
      oracle-AMM paused/allowed/caps composite.
15. **Certified ELF (S16)**
    - **Gone:** `core_entrypoint_exit_exists` / `_noninterference` / `_protocol`, and the forward certified payment and
      existence leaves for vault, insurance, reward, governance and incentives.
    - **Now:** the backward `certified_*_sound` leaves, still conditional on an uninstantiated `CheckedArtifact` (G6).
16. **Cancel → re-request (S99)**
    - **Gone:** `ins/vault_cancel_request_exists` and `ins/vault_cancel_requeue_cap_growth`.
    - **Now:** nothing.

**Ask.** Restore, or re-prove on the new stack, at least the compiled-level guarantees that bear on getting money out
and on the safety of a third party's actions:
- **G1:** construct `WaveHandlers`. That restores the unconditional vault solvency, authorized-outflow and bounty
  theorems.
- **G3:** compiled forward existence for the exits. This covers insurance, buffer and vault withdraw; reduce/close
  including #199; flat withdraw; the wind-down cranks; claims; and liquidation modes 0/1.
- **Lost backward safety properties:** `minPayout` slippage, vault payout ≤ spot equity, the vault owner-signer
  checks, mode-4 both-leg IM (#159), the liquidation no-loop refusals (#137/#161), buffer-charge provenance
  (#178/#182), the oracle-field frame (#139), Token-2022 trace preservation (#180), and the #184 winner exact payout.

Until then, the new stack does **not** carry the per-story compiled guarantees the ledger tracked at 3cd058e.
