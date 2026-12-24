# Old user promises against new main 5b6d71e6

Read only; nothing was built. 147 rows (133 MISSING, 14 CHANGED), one line each in `rows.tsv`.
Compared with: what was promised at e2d03e89, the last commit with the old programs. The ledger already called 40 of
these rows weaker than the first version. 10 of them are WEAKER or LOST here. For the other 30, EQUAL or STRONGER does
not mean "as good as the first version": the ledger's reason is gone for 8, holds in part for 9 and still holds for 13
(mostly by design). `rows.tsv` says which. Rows without such a note were not weaker before.

| STRONGER | EQUAL | CHANGED-DESIGN | INTERNAL | WEAKER | LOST |
|---|---|---|---|---|---|
| 12 | 87 | 12 | 15 | 18 | 3 |

Of the 21 WEAKER and LOST rows, 11 were still held at e2d03e89 and were lost in this rewrite. The other 10 were
already weaker there and still are. I found no way to lose money in them; what is missing is a proof.

## What users lose, most serious first
**1. An LP's withdrawal is no longer proved to succeed with the real Core (12 rows, 10 of them lost in this rewrite).**
Before: if the accounts are in order, the withdrawal succeeds and Core pays. Now `Withdraw.OnlyAndAlwaysIfAllowed`
(Percolator/Insurance/Audit/InsuranceWithdraw.lean:128) and `ARequestLeadsOut` (:210) need `CoreAccepts` (:114) as a
premise. The real Core appears only in one example for each pool kind. Still promised: if it succeeds, the exact payout
arrives (`ThePayoutArrives` :194). The missing piece is a theorem that `PotPayout.Works` gives `CoreAccepts`.
- lost now: certified_insuranceModule_withdraw_buffer_payment_exists, ..._insurance_payment_exists,
  handleWithdraw{Buffer,Insurance,K,}_end_to_end, handleWithdrawK_payment_exists, ins_withdraw_dispatch_end_to_end,
  insurance_withdraw_{buffer,insurance}_payment_exists
- weaker before: handleWithdrawK_exists, ins_delayed_exit_end_to_end

**2. What an LP's share is worth over time (4 rows, 1 lost in this rewrite).** Only single steps are promised: one
deposit, one withdrawal, one Core call. Nothing joins them over a history of both programs. AUDIT.md section 5 says so.
- lost now: combinedInsTrace_refines_insPoolTrace (insurance)
- weaker before: combinedBufTrace_refines_bufferTrace (buffer), compiled_core_and_pool_trace_nav,
  lp_no_dilution_over_full_interleaved_trace
- insPoolTrace_nav_nondecreasing and protected_payout_never_shrinks are still on main, but only about a model of a pool.

**3. How much winners can lose when a market resolves (4 rows, all weaker before).** Nothing says that the cut is at most
what losers could not pay. The page gives the ratio (pool over gains, at most 100%) and that every claim is covered.
- LOST: genesis_dispatch_resolveMarket_winner_haircut_le_trace_debt, genesis_agaveTrace_establishes_marketDebtHistory,
  genesis_debtChainTrace_establishes_marketDebtHistory
- WEAKER: genesis_dispatch_resolveMarket_fronted_le_trace_debt

**4. An example, no guarantee (1 row, weaker before).** openRewardDbTrace_full_lifecycle_witness: no single example runs
a reward from set-up to claim any more.

## Not in issue 420
- **Loss 1:** 420 names only the backward sentence InsuranceWithdrawLinkedCoreCpiPreservesC13AndClaim. The forward ones
  (RealCoreWithdrawLive, RealCoreDelayedExitLive, withdraw_cpi_settled, withdraw_zero_refines) are missing there.
  Branch `derivations` counts them as derived, but its file uses CoreWouldPay and CoreAnswers, which main does not have.
  They are on the branches w185-insall and w185-deposit.
- **Loss 2:** none of the 4 row names is in 420, but the topic is, through the share value theorems of
  PromiseCoreMktInsLaw. A page with six sentences, whose commits say it is proved, is on wdead-share-value, not on main.
- **Losses 3 and 4:** not in 420 at all.

## Changed on purpose (12 rows)
Takeover looks at the whole portfolio, with a floor of three fifths of the margin of the position. A refresh takes all
positions at once. Trades need a price within the market's age limit, not a refresh in the same slot. Rent goes only to
the owner. Rewards only burn. Unpaid gains count for opening. A
request against a wrong market is refused. The counter of lost money is gone, and an ownerless buffer goes to the insurance first.

## New promises with premises to look at (none is impossible to meet)
- **Core accepts** (Insurance deposit and withdrawal, Reward StartEpoch): assumed, see loss 1.
- **NobodyTakesWhatIsCovered** (Headline.lean:135) leaves out everybody with a matcher or with a gain that waits.
- **TradingWorks** (TradeOp11.lean:88) and AnsweredTradesWork (TradeOp23.lean:180): only markets that no liquidation has
  cut. In a cut market only reducing at the mark is promised to work.
- **AnsweredTradesWork** needs a matcher that answers well in every state it may leave. That Core's call of the limit
  book goes through is only tested (lean-svm#217).
- **NobodyStuckEver** (Exit.lean:64): every other active market of each holder needs a young price.
- **LentInsuranceComesBack** (Headline.lean:191): only if no position ever lost more than one booking can take.
- **ClaimNeverStuck** (Reward History.lean:152): the only example of its history stops before an epoch is settled.
- **Reward money** (VaultCoversDebts and after): needs the real Core, no frozen token account, no other reward with the
  same authority. A quote token like USDC can be frozen.
- **Certified theorems** for Reward, OracleAdapter and EwmaOracle: the promises stand beside the run as a fact that is
  true anyway; they do not name this run. All certified theorems take the checked program file as a premise.

## Open
- Margin on a cut side over five price moves (2 rows, EQUAL): no page says it. The proof is on `derivations` (wip-w143,
  five_updates). The higher limit after a new request (1 row, EQUAL): wip-w272, limit_grows. Both need a build on main.
- The old buffer law of Core (2 rows, CHANGED-DESIGN): the pieces are on the pages, but nobody derived it as a whole.
- Issue 420 lists as open some old theorems that I call EQUAL or STRONGER from the text (oracle adapter, reward, cancel,
  request, insurance law). A derivation that passes review would settle them.

## How the ledger counts it
Our own build of 5b6d71e passed: 36 of 36 certificates (9 programs), all proofs, no `sorryAx`. The ledger is pinned there.
It is stricter than the table above: a row that was weaker than the first version before stays WEAKER while that reason applies, also in
part (22 rows); so do rows that rest on a proof that is only on a branch, and changes by design. Every cited sentence is pinned by the
theorem that proves it, a building block without a theorem by its definition (`def:` in `replacements.tsv`).
