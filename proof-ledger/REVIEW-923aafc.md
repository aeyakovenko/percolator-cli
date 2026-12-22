# Ledger review 85faf3f..923aafc

Ledger: 9 same / 0 changed / 0 missing / 234 ok / 517 WEAKER (was 21 / 0 / 0 / 216 / 523). No verdict got worse.
Strict builds of 1ca509f0 and 923aafc7 are clean (48/48 certified, PROOF-EXIT=0, sorryAx=0, not-in-index=0).

**166 rows were flagged.** Almost all of them because the fingerprint includes the program code a statement reaches, and that code
was ported to the DSL (#270, #273, #274, #275) or fixed (#363, #366, #367, #372, #373, #375).

| Group | Rows | Result |
|---|---|---|
| Statement and spec definitions unchanged, or only the pinned size/hash of the new file | most | verdict kept, pinned again |
| Was SAME, statement word for word unchanged | 13 | EQUIVALENT to itself |
| Statement changed, row already WEAKER | 9 | stays WEAKER |
| Statement changed, row STRONGER (`vault_cancel_withdraw_exists`) | 1 | stays STRONGER, also states the armed counter |

**Restored by f57f66fb (#332, #333, #334), 6 rows:**
- word for word: `ins_deposit_min_shares_bound`
- equivalent: `protected_payout_never_shrinks`, `bounty_pv_sequential_redemptions`, `resolve_winner_haircut_bound`
- stronger: `insPoolTrace_nav_nondecreasing` (also starts from a resolved pool), `adlDust_jump_boundary` (any such leg and market, not one example)

**Statement changes worth knowing**
- `healthy_position_immune_to_liquidation` has a new condition: the leg must not be near-bankrupt on its own. This is the #366 rule:
  Mode 1 may take over such a leg although the whole portfolio is healthy. Intended, but it is a real change of the promise.
- Vault Op 8 now waits for `armedPendingShares`, not `totalPendingShares` (#367). What the counter means is not proved (#379), and
  arming can still be abused by a holder of about half the vault (#378).
- The cancel / re-queue rows use `CancelThen` (#351): the cancel succeeds, and the new request succeeds from any later state that is ready.
  Kept at WEAKER; not re-judged here.
- The three matcher quote promises also state that the context account keeps its owner (#363).

Not re-judged: `compiled_gov_trace_escrow_solvency`.
