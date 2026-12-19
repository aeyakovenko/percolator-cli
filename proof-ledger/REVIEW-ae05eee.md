# Proof-ledger review: 0f6e98d → ae05eee (lean-svm 5196e53, unchanged)

One upstream commit: **ae05eee** "verify: dynamic TypedHygieneCheck queue (#120), retire legacy WithdrawFwd (#239),
reaped burn+close (#234)".

- **Files (9, +576 / −1,537):** `PromiseInsBufWithdrawFwd` (1,495 → 124), `PromiseInsBufWithdrawCpi` (+115 / −27,
  new `delayed_settlement_of_ledger`), `PromiseInsBufDelayedExitFwd` (+307, `reaped_market_burn_and_close`),
  `TypedHygieneCheck` (+72 / −35), `PromiseMasterIndex` / `PromiseLinkedCoreCpi` (doc refs), PROOFS / INVARIANTS / README.
- **Proof-only: confirmed.** Nothing outside `Percolator/Verify/` + docs changed; the lake manifest is untouched (lean-svm
  5196e53). The ELF is unchanged by source (0f6e98d autobuild: insurance_module `d7bb33e1…`, same as before).
- **0f6e98d compile gate cleared:** `proofs-0f6e98d.log` ends `PROOF-EXIT=0` (10,543 Verify theorems audited, 8 shards),
  so the 10 restores in REVIEW-0f6e98d stand.
- **ae05eee autobuild:** the ELF stage is done and insurance_module is `d7bb33e1…`, byte-identical to 0f6e98d. The proof
  stage was still running at review time (0 errors so far, no `PROOF-EXIT`). **Everything below is compile-gated on
  `proofs-ae05eee`.**
- lean-svm definitions cited (`SplTransferFacts.credit`, `LedgerFunds.live`, `Funded`) were checked at the pin
  5196e53. The 3 new imports (`CpiFunding`, `CalleeOrdered`, `CalleePacket`) exist there.
- No `sorry` / `axiom` / `native_decide` added.

```
LEDGER ae05eee before:  20 same, 0 changed, 10 missing-unreviewed, 202 ok, 528 WEAKER
LEDGER ae05eee after:   20 same, 0 changed,  0 missing-unreviewed, 212 ok, 528 WEAKER   (10 re-pinned, 0 restored, 0 weakened)
```

Date: 2026-12-19. Read-only `git show` / `git diff` in `build-tree/read-bec5e1c`, the ledger checker and its selftest.
No Lean compiled.

## Result

| Question | Answer |
|---|---|
| Q1 #239 retirement | Whole legacy kit deleted (`linked_withdraw{,_of_ledger}`, `paying_withdraw{,_reaches_core}`, `commit_withdraw`, `CallKeys`, `Settlement{,.of_inputs}`, `Payment`, `LedgerPayment`, `PoolSigner`, `DebitInputs`, `Entry` / `Ready`, `queued_cap`, `withdraw_forwarded`, `delayed_settlement`, `quote`). **No ledger row pinned any of them.** Everything is superseded equal-or-stronger by `withdraw_cpi_settled` / new `delayed_settlement_of_ledger`. **`delayed_settlement_of_ledger` is kept** (rewritten in `PromiseInsBufWithdrawCpi.lean:3695`, stronger). No weakening |
| Q2 #234 | `reaped_market_burn_and_close` (`DelayedExitFwd.lean:883`): burn → close → rent reclaim, **tx (chain) level, not ELF-composed, queue step not composed** (§2) |
| Q3 #120 hygiene | Same audit, scheduling only. Per-prefix count checks are **stricter** than the old per-bin checks; nothing can be skipped silently (§3) |
| Q4 Program / ELF | No change |
| Q5 Ledger | 10 rows re-pinned, verdicts unchanged (fingerprint moved by checker token resolution only) |
| LOC | Verify **49,452 → 48,512 (−940)**. #239 realized: WithdrawFwd −1,371; new code +~420 (§4) |

## 1. #239 retirement (Q1)

Old vs new for the two public ledger-facing theorems:

- **`linked_withdraw_of_ledger` → `withdraw_cpi_settled` (Cpi:3323), stronger.**
  - Old premises: `Ready` (raw `SvmState` entry facts, `pending` + `unlock`, so delay > 0 only), `LedgerFunds`,
    `CallKeys`, `CoreLedger`, `Registered`; dest conjunct also needed `member` + `nonDup dest`.
  - Old conclusion: dispatch `.ok`, market `MarketEffect debit`, dest `splAmount + amount`.
  - New: no `Ready` / `CallKeys` / `nonDup`, any delay; concludes tx success, `accts = commit` (so status / fronted
    insurance unchanged follows), both share burns, mkt / dex debits, vault `− pay`, dest `+ pay`, `LedgerFunds c'`,
    `Protects`. `member` / `pid,core ≠ SPL` are now up-front deployment premises (already noted at 0f6e98d).
- **`delayed_settlement_of_ledger` (old WithdrawFwd:1474 → new Cpi:3695), stronger.**
  - Same request half: `ExitStep` for Op 4 from `R : RequestReady` on the request-time chain `c`, `next =
    advanceSlot … ticket.unlock`, `recOf next receipt = ticket`; now also exports `0 < pending` and `unlock ≤ slot`.
  - Settle half: old = `LedgerPayment` on an arbitrary bundle with raw `Entry` memory facts and `quote` (= min(live,
    ticket cap)); new = `StrictInput.Prefix 10` on `next` + `withdrawPayout` (same min(live, cap)) + full
    `withdraw_cpi_settled` conclusion. Burn ≤ pending / shares is derived from the request, not assumed.
  - Nit: the 25-conjunct enabled list is written out a 5th time as curried premises. About 6 receipt-side premises
    (owner / size / magic / pool / owner field) and the pool-side ones are derivable from `R` + `stored` but are
    re-assumed on `next`.
- `delayed_settlement` (`DebitInputs` variant) and `linked_withdraw` are subsumed by the `_of_ledger` / `_settled` forms.

### 1a. Key-exit watch: exact `delayed_settlement{,_of_ledger}` statement diff

The old file had two theorems; only `delayed_settlement_of_ledger` survives, moved to Cpi:3695. **Verdict: not weaker
for any user story, so not an issue.** In the letter the old and new statements are incomparable in two small places
(listed below), the same call REVIEW-0f6e98d made for `withdraw_cpi_settled`.

| Part | Old (WithdrawFwd:1452 / :1474) | New (Cpi:3695) |
|---|---|---|
| Request half | `S` `signed` `auth` `funded` `R : RequestReady` `idle` → `∃ t next, ExitStep … ∧ next = advanceSlot … ticket.unlock ∧ c.slot ≤ next.slot ∧ recOf next receipt = ticket` | Same premises, same conjuncts, **plus** `0 < pending` and `unlock ≤ next.slot` |
| Tx scope | `∀ b : TxSlotBundle next ms sg ix progId 10`, arbitrary `ms` | `∀ S2 : StrictInput.Prefix 10 next (withdrawMetas … w)`. `WithdrawShape` makes every flag free and allows `extra` accounts, so this is the same generality |
| Entry facts | raw `Entry st …`. It extends `ExitInput` (receipt magic / pool / owner) with: valid input, `width ≥ 9`, 10 nonDup slots, writable {0,1,3,4,5,7}, pool owner / len / magic, core / dex / market / mint bound to pool fields, `burn > 0`, `shares ≤ total`, cooldown, **`delay > 0`**, market owner = core, market len / magic, marketId live, token ∈ {SPL, 2022}. Plus `b.key rec = receipt`, `nonDup rec/mk` | the 25 enabled conjuncts as chain-level premises (tag, `9 ≤ ix.size`, writability, `owner ∈ sg`, pool / receipt owner / size / magic / binding, cooldown). Burn ≤ pending and burn ≤ shares are **derived** |
| Amount | `quote` = min(proRata live cash, proRata ticket cap); `quote > 0`; `minimum ≤ quote` | `withdrawPayout` = min(live, cap), the same quantity; `0 < pay`; `withdrawMinPayout ≤ pay` |
| Ledger premises | `_of_ledger`: `LedgerFunds`, **`CallKeys`**, `CoreLedger`, `Registered`. Plain `delayed_settlement`: also **`PoolSigner` + `DebitInputs`** (mid-run) | `LedgerFunds next`, `CoreLedger (bundle10 S2)`, `Registered`, plus `core ∈ linked`, `pid ≠ SPL`, `core ≠ SPL` (no `CallKeys` / `PoolSigner` / `DebitInputs`) |
| Conclusion | dispatch `.ok`; mkt exists, live, `MarketEffect debit kind quote`; `member → nonDup dest →` dest exists, live, `splAmount.toNat + quote.toNat = new.toNat` | tx success; `c'.accts = withdrawFullContract.commit`; pool / receipt burns; mkt cash, dex bucket total, dex vaultBalance `− pay`; vault `− pay`; dest `+ pay`; `LedgerFunds c'`; foreign `Protects` |

Why it is not weaker:
- **The enabled conjuncts cannot be new restrictions.** `withdraw_enabled` / `withdraw_eval_ok_iff` is an **iff**, so
  each of the 25 conjuncts is necessary for Op 2 to succeed at all. The old `Entry` assumed a superset of them, plus
  market facts and `delay > 0`.
- **New premises that are not necessary for success:**
  - `Prefix` `full` / `bounds`: serialization facts every real tx meets.
  - `pid ≠ SPL` and `core ≠ SPL`: deployment facts.
  - `core ∈ linked`, now global (see below).
- **Incomparable in letter:**
  1. The old market-debit conjunct held without `core ∈ linked`; only the old dest conjunct needed it.
  2. The old plain `delayed_settlement` concluded `Settlement` = `∃ site, AtCore` with no ledger premise on that part.

  Neither is a user-story loss: `linked` is the runtime model and is universally quantified (users choose it to include
  Core), and `AtCore` is a mid-run reachability fact.

Points checked:
- **Dest credit is UInt64 `+`, but it does not wrap.** `CoreLedger.transfer.credit` gives
  `dst.splAmount.toNat + amount.toNat < 2^64`, so the old toNat equation is a one-line corollary.
- **The UInt64 `−` conclusions do not wrap either.**
  - dex: `CoreLedger.dexTotal` / `dexBalance`.
  - vault: `transfer.debit`.
  - mkt cash: derived (`pay_le_mkt_cash`).
  - shares: burn ≤ shares / pending, derived.
- **Existence and liveness of the market and dest** follow from `accts = commit` (the accounts are in the ledger)
  together with `LedgerFunds c'.live`.
- **Market status and fronted insurance are unchanged:** this follows from commit equality, since the Words patches
  only the cash bucket.
- **`core ∈ linked` is now a whole-theorem premise.** Old: only the dest conjunct needed it. This is a choice of runtime
  model that users always pick (`linked` is universally quantified). `core ≠ SPL` follows from `Registered.token`, and
  `pid ≠ SPL` holds for the deployed id. These are nits, not losses.
- `PromiseVaultPayFwd.linked_withdraw` / `delayed_settlement` (vault Op 9) are a different module and untouched.

## 2. `reaped_market_burn_and_close` (#234, Q2)

Premises: `c.accts mkt = none`; `S1 : Prefix 10` for Op 2 (tag 2); `en1` (local Withdraw `Enabled` =
`withdraw_enabled` pre-state iff); `ixReq ix = (recOf c receipt).shares`; `pid ≠ SPL`; `LedgerFunds c`.
Then ∀ `S2 : Prefix 2` Op 3 on `c1` (tag 3, `receipt ≠ owner`, both writable, `owner ∈ sg2`, owner lamports + rent < 2^64).

Conclusion: Op 2 succeeds, `shares = 0`, receipt lamports unchanged, `LedgerFunds c1`; then Op 3 succeeds,
`c2.accts receipt = none`, owner lamports `+ (c.acctOrEmpty receipt).lamports` (full rent), `LedgerFunds c2`.

- **Non-vacuous on a reaped market:** the market branch reads size 0 → insurance 0 → payout 0
  (`withdraw_reaped_zero`, :612), and the enabled list only asks market writability under `0 < payout`.
- **Level: chain tx (`executeChainTxn`, dispatch on the serialized prefix), not ELF.** The ELF halves exist separately
  (`withdraw_zero_checked` :760, `close_checked` :511), but the composition isn't stated.
- `dex = poolDex` and `mint = poolMint` read the pool's data (`InsuranceContract.lean:737/740`), not the market. So the
  distinct-key `Prefix` together with `en1` is satisfiable when the market is reaped.
- **The queue step is not composed.** For delay > 0 pools, `en1` requires `0 < pending ∧ shares ≤ pending ∧ unlock ≤
  slot`. So the user story is: Op 4 → wait → this theorem. Op 4 is available on a reaped market:
  - `RequestReady` doesn't need the market, and `stale_cap` gives cap 0.
  - `ins_buf_request_matures_after_delay` is stated for any `QueueShape q`, whose `market` flag defaults to read-only,
    so `Funded` (writable metas only) holds. Each step is proved, but there is no
  one theorem going queue → burn → reclaim; `en1` is assumed rather than derived from the request.
- Ask (small): `reaped_queue_burn_close` = `ins_buf_request_matures_after_delay` ∘ `reaped_market_burn_and_close`,
  deriving `en1` on `next`, plus the `checked` ∧ halves for ELF.

## 3. TypedHygieneCheck (#120, Q3)

Static LPT bins became a shared work queue (`IO.Ref` index, `modifyGet` is atomic) over the same
`collectVerifyWork` prefix partition, with `heavyPriority` just ordering heavy prefixes first.

- The partition sum check (`partitionSum = expectedTotal`) is unchanged.
- **Per-prefix** now: exactly 1 PASSED line, and audited count = expected count (old: per bin).
- Global: `auditedPfxs = work.size` (new), `expectedSum = auditedTotal = expectedTotal`.
- A failing or throwing audit still surfaces as `logError` (the worker exits and the other workers drain the queue).

So the audit set and the axiom / existential checks are unchanged, and skipping is caught. **No coverage change.**

## 4. Ledger and size (Q5)

Before the edit, the checker flagged the 10 rows restored at 0f6e98d as stale: `withdraw_cpi_settled` and
`withdraw_cpi_checked` fingerprints moved. Statement and section context are **byte-identical**. `explain_tdeps` shows
only three removed reachable-set entries (`proRata`, `withdrawEntries`, `withdrawLayout`), and no surviving def
changed. All three still exist (`WithdrawFwd:30`, `TypedInsCpiForward:33/152`); they presumably dropped out of the
checker's token-level reachable set with the deleted WithdrawFwd code. They are re-pinned with the same verdict (`make_replacements.py` section "0f6e98d..ae05eee"). The selftest passes.

Size: Verify −940 (49,452 → 48,512), still about 8.5K over the 40K soft cap.

| Change | Lines |
|---|---|
| WithdrawFwd legacy kit removed | −1,371 |
| New `delayed_settlement_of_ledger` | +~110 |
| `reaped_market_burn_and_close` + private helpers | +~305 (about 100 of which are `patch_u32/u64/pk_disjoint` + `words_lamports/owner/size/other`, generic and duplicating the Cpi `words_apply_*` family → lean-svm) |
| Hygiene queue | +37 |

The 0f6e98d asks (`CpiWriteback.of_forwarded` about 1.5–1.9K, named `WithdrawEnabled` about 130 + this commit's 5th
copy, distinct-key bundle about 70) are still open.

## 5. Suggested comments

### #239

> ae05eee retires the legacy single-step kit (`linked_withdraw{,_of_ledger}`, `paying_withdraw`, `commit_withdraw`,
> `CallKeys`, `Settlement` / `LedgerPayment`, `DebitInputs`, `Entry` / `Ready`): `PromiseInsBufWithdrawFwd` goes from
> 1,495 to 124 lines, and Verify is −940 net (48,512).
>
> Checked against our ledger: no user-story row pinned any deleted theorem. `withdraw_cpi_settled` strictly supersedes
> `linked_withdraw_of_ledger` (no `Ready` / `CallKeys`, any delay, 4 effects + `Protects`). `delayed_settlement_of_ledger`
> survives, rewritten on top of `withdraw_cpi_settled` (Cpi:3695), and is stronger: the same request half plus
> `pending > 0` / `unlock ≤ slot`, no `CallKeys`, and 4 effects instead of mkt debit + dest credit. The 10 restored rows
> only needed a
> re-pin (212 ok / 528 WEAKER, 0 weakened). **Closable once our proof build of ae05eee passes** (ELF
> byte-identical, `d7bb33e1`).
>
> Nits: the new `delayed_settlement_of_ledger` spells out the 25-conjunct enabled list a 5th time, and re-assumes on
> `next` receipt / pool facts derivable from `RequestReady` + `stored`. The new private `patch_*_disjoint` /
> `words_lamports/owner/size/other` helpers in DelayedExitFwd duplicate the Cpi `words_apply_*` family (lean-svm).
>
> (Review: percolator-cli proof-ledger/REVIEW-ae05eee.md.)

### #228

> Update for ae05eee: 0f6e98d's proof build passed, so gaps 1/3/4 are confirmed closed and the 10 rows are restored in
> our ledger. Gap 5 is **partly** addressed: `delayed_settlement_of_ledger` (Cpi:3695) now composes Op 4 request →
> wait → full 4-effect settlement. But the settle half still assumes, on the post-wait chain, the receipt / pool facts,
> `LedgerFunds next` and `CoreLedger` instead of deriving them from the request-time chain + `Inv`. The first two
> should be derivable from `RequestReady` + `stored` + an Op 4 `LedgerFunds` preservation lemma (not exported today). Gap 6 (`CoreLedger` from `Inv`) and
> Token-2022 are still open. Suggest closing #228 and tracking gaps 5-residual / 6 / Token-2022 in a follow-up.

### #234 (optional)

> `reaped_market_burn_and_close` (DelayedExitFwd:883) proves burn-to-zero + `CloseReceipt` rent reclaim on a reaped
> market at tx level, with `LedgerFunds` preserved. It is non-vacuous (payout forced to 0 by the size-0 market branch).
> Two gaps remain. For delay > 0 pools the Op 4 request is not composed: `en1` is assumed, not derived from
> `ins_buf_request_matures_after_delay`. And there is no ELF composition (`withdraw_zero_checked` / `close_checked`
> exist separately). Small ask: one queue → burn → close theorem.

## Files

- `proof-ledger/REVIEW-ae05eee.md` (this file).
- `proof-ledger/make_replacements.py`: new section "0f6e98d..ae05eee" (10 re-pins, verdicts unchanged).
- `proof-ledger/replacements.tsv`: regenerated at ae05eee.
