# Comments to post after filing B1–B6 (replace `#B1`…`#B6` with the issue numbers)

## 1. Umbrella comment on aeyakovenko/percolator-lean#200

**#200 restore plan: 529 WEAKER rows → 6 generic statements (tracked as #B1–#B6, label `generic-restore`).**

Every WEAKER row of the proof ledger now belongs to exactly one batch. Each row is restored as an **instance** of that batch's single generic statement, or as a ≤ ~10-line corollary of it. It is not restored as its own proof.
- **Ledger:** percolator-cli `proof-ledger/replacements.tsv`, pinned at `73a8384`.
- **Read at:** `ae2be8a`, lean-svm pin `81e160f`.
- **Row tables:** attached to each issue (`B*-rows.tsv`).

| batch | issue | generic statement | rows | exceptions |
|---|---|---|---|---|
| B1 | #B1 | `ExitStepIff P op roles Enabled eff Eff`: ok ↔ Enabled ∧ SPL pre, exact commit, rollback, alias-reject arm. Generalizes `PayoutSplV1Iff` (Core 9 / 21 / 25) to Core 7, the Reward payouts and the queue ops. | 61 | 0 |
| B2 | #B2 | `tok : TokenFlavor` (classic / T22 165B / 170B) as a parameter of `ExitStepIff` and of `CoreBucketVaultLedger` (C13) | 68 | 0 |
| B3 | #B3 | `ComposedStep`: caller handler × `CalleeContract` (a callee's Audit instance) → one step preserving both ledgers, plus `twoProg_trace` / `twoProg_liveness` (lean-svm#128 #3) | 144 | 0 |
| B4 | #B4 | `RiskGatedLegOp op mode roles health Auth Gate Eff`: ok ↔ auth ∧ touched legs fresh ∧ risk gate, exact leg effect. Ops 11 / 23 / 12, plus Op 7's gate. `health` is a parameter until #265 decides it. | 94 | 0 |
| B5 | #B5 | `OpOutcome op roles Enabled Eff (fp : FieldFootprint)`: iff + exact effect + key frame + **field** frame for every Core op. Frames, charge effects, cranks, debt traces and wind-down exits. | 130 | 0 |
| B6 | #B6 | `ProgramContract P` = route + per-op Outcome + keyed ledger ⇒ `.trace` / `.frame` / `.liveness` for Governance, Incentives, Matchers and Oracles | 32 | 5 |
| | | **total** | **529** | **5** |

**The 5 exceptions** all conclude `CertifiedMachineOutcome` over an ELF artifact (B6). They need lean-svm#127 (the bytes chain), not a DSL generic.

**The other 524 rows:**
- **Helpers (81):** proposed for a `SUBSUMED-HELPER` re-verdict.
- **Formula lemmas (34).**
- **Instances (409):**
  - 9 are free from the DSL declarations at the pin;
  - the rest need lean-svm#128 #37 / #3 or the pin bump;
  - **178 rest on a hand-written op** (#271–#277). For those, the instance needs **one handler-level proof per op** (never per row) until the op moves onto the DSL, which means new program ids.
- **≈BND (4):** the four rows the #200 checklist reads as ≈BND restore as soon as their instance uses the per-op premise below.

**Moves vs the first grouping** (made because of each statement's shape):
- S06 (60) is Core-only frames + charge effects, so it moved to B5.
- 136 S01 / S02 / S03 / untagged rows run through a Core CPI, so they moved to B3.
- 13 S07 rows are Op 11 / 12 / 23 exact rules, so they moved to B4.
- S99 moved to B1.

**Acceptance rule** (stated in every batch issue): a restore must cite the batch generic.
- A per-row bespoke proof is rejected even when it is equal-or-stronger.
- More than ~10 lines of glue means the generic lacks a parameter; the fix goes there.
- Helper rows close with their consumer. NV rows decide the generic's `Enabled` on the existing fixture.
- The bespoke forward promises already on main are **not** grandfathered until they are restated as instances: `WithdrawVaultSettles`, `WithdrawLive` / `DelayedExitLive`, `ClaimQuoteForwardLiveness`, `UnlockVoteCoinsForward`, `PayoutSpl*Iff`, `Op3ClaimEpochForward`, ….

**Ask 0 (is `LocalTxSetup` / the no-duplicate-accounts premise neutral?): not in general.** Solana makes *message* keys unique, not *instruction* account indices, so a program can receive one account twice, top level or in a CPI. The full per-op table is attached (`DUP-TABLE.md`). Over the 529 rows:

| class | rows | what it means |
|---|---|---|
| neutral | 96 | the parser rejects the duplicate (109 / `GErr.aliased`) on every account it reads. Restate under `StrictInput.Prefix n` + `parsePrefixStrict_reject_alias`; nothing lost. |
| neutral, trail-skip | 193 | Core 7 / 12 / 13 / 23 skip duplicate trailing extras unread. `LocalTxSetup` silently excludes those txs, so restate under `StrictInput.Prefix n` with trailing accounts unconstrained. |
| must-cover | 119 | the row rests on an op that **accepts and uses** a duplicate. The generic takes `PrefixWithDup n roles` and must cover the aliased layout, with an NV. |
| n/a | 121 | math / helpers / certified-ELF exceptions |

The ops that accept and use a duplicate:
- **Core 11:** `ownerS = dupOf 3`, a same-owner trade.
- **Core 19:** `dest dup_of 1`, rent to self.
- **Reward 0:** quote / target mint and token program.
- **Gov 7 / 8, Incentives 6:** close `dest` = owner / voter.

Of these, Core 19, Gov 7 / 8 and Incentives 6 are **dropped** by today's LTS / GTB promises. Core 11 and Reward 0 are in scope per-op (`AgaveTxBounds`). The all-op Core ledgers C13 / C14 (`CoreBucketVaultLedger`, `PflMarginHeaderLedger`) already state their step-preservation arms over `AgaveTxBounds`, so they keep these layouts today. Only their Genesis arms use `LocalTxSetup` (Core/Audit/Ledger.lean:123, :212). On an all-op row, "must-cover" therefore means **the new generic must keep the layout**, not that it is lost today.

**CPI repeats.** The payout CPI of Core 7 / 9 / 12 / 21 / 25 passes `[vault, mint, dst, vault]` (vault = source and PDA authority) by design. Its 230 rows must instantiate through the #34 `*_selfAuth_iff` theorems; the #22 form's `hNodup4` excludes that layout.

**Dependencies** (after the 12-21 lean-svm DSL scope freeze): the needed lean-svm work stays inside the kept scope.
- #128 **#3** (B3, Op 23's matcher contract);
- #128 **#37** (B4 / B5 / Core 7: staged handlers for Ops 10 / 11 / 12 / 13 / 17 / 23);
- **#127** (B6 exceptions);
- a percolator-lean pin bump (`DslFootprintFrame` #150, `DslForLegs` #139, `DslStageCheckKit` #149 are main-only).

The only reopen candidate is lean-svm#143 (`SplMintBurnCall`), for Reward SettleEpoch burnMode 1. The alternative is to state that instance over the hand-written dispatch.

## 2. Comment on aeyakovenko/percolator-lean#247

**#247 Audit and the #200 generic restore (#B1–#B6):** please write new Audit promises as **instances** of six generic statements, not as new bespoke ones.

#200's 529 WEAKER rows are now planned as instances or corollaries of six generic statements, one issue each:
- `ExitStepIff` (#B1);
- its `tok` parameter (#B2);
- `ComposedStep` / `twoProg_trace` / `twoProg_liveness` (#B3);
- `RiskGatedLegOp` (#B4);
- `OpOutcome` with a field footprint (#B5);
- `ProgramContract` (#B6).

For the #247 port this means:
1. **New Audit promises are written as instances** of these definitions, not as new hand-stated `*Settles` / `*Live` / `*Forward` promises. Existing ones (`PayoutSplV1Iff`, `WithdrawVaultSettles`, `WithdrawLive`, `ClaimQuoteForwardLiveness`, `UnlockVoteCoinsForward`, `Op3ClaimEpochForward`, `TradeAuthSolvencyAndFrame`, the `Liquidate*` promises, `mktRulesFrozen`) get restated through them. Each restatement should shrink the Audit, and the audit-LOC tracker will report the delta per batch.
2. **`LocalTxSetup` leaves the Audit premises.**
   - It is replaced per op by `StrictInput.Prefix n` + the alias-reject arm, or `PrefixWithDup n roles` for Core 11 / 19, Reward 0, Gov 7 / 8 and Incentives 6 (the attached `DUP-TABLE.md`).
   - Today only Core 11 / 12 / 19 / 23, Reward 2 / 4 and Incentives 6 / 7 state an alias reject arm.
   - Vault Ops 0 / 1 / 4 have no Audit promise at all.
3. **I3 (the Core leak in Vault / Insurance / Reward audits) closes through #B3's `CalleeContract`.** The cross-program audits then cite Core's Audit instances, not Core code. This is the composition item #3 the 12-21 freeze keeps.
4. **`mktRulesFrozen` becomes a derived field footprint (#B5).** Buffer / cumBadDebtPaid and the oracle fields are framed on every op by construction, which closes S06 / S11.
