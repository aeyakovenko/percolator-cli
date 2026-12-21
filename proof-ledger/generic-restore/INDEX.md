# Generic restore of the 529 WEAKER #200 rows: filing index

**Goal.** Restore the 529 WEAKER ledger rows (old compiled user promises that the ca1d7ab strangler fig weakened) without writing 529 proofs. The honest count of what that takes:

| piece | count |
|---|---|
| generic statements | 6 |
| per-op handler proofs, one per hand-written op | 44 |
| Core adoption of `DslPostStage` (9 Core ops, #270) | 1 piece of work |
| formula lemmas | 34 |
| certified-ELF rows (aeyakovenko/lean-svm#127) | 5 |
| helper rows | 81 |

Every other row is a thin instance or corollary of one of the six generic statements. Whether the 81 helper rows are re-verdicted `SUBSUMED-HELPER` is an **owner decision**; these drafts do not change the ledger.

**Inputs:**
- `proof-ledger/replacements.tsv`, re-pinned at `ae2be8a` (213 ok / 529 WEAKER);
- `ledger.tsv` (old statements);
- percolator-lean origin/main `ae2be8a` (lean-svm pin `81e160f`);
- lean-svm main `38a3873`.

All reads were static (`git show` / `archive`). Nothing was built and nothing was filed.

**Shapes.** Each old statement is split at its conclusion: forward means it asserts a run or trace that it does not assume. When a run is both assumed and asserted, a name tie-break decides (`_exists`, `_constructive`, `_chain`, …). 21 hand overrides cover the rest (`SHAPE_OVERRIDE`, each with a comment).

**Files.** The row map is generated:
- Re-run `python3 proof-ledger/generic-restore/make_rows.py` after any rule change. It asserts that all 529 rows land in exactly one batch, and it rewrites the `<!-- BEGIN … -->` blocks of `B1.md`–`B6.md`.
- Then run `normalize_refs.py` to fix the cross-repo references, and `make_file_copies.py` to rebuild `file/`.

| file | what (canonical titles: `file/TITLES.tsv`) |
|---|---|
| `file/B1.md` … `file/B6.md`, `file/LSVM.md`, `file/COMMENT200.md`, `file/COMMENT247.md` | filing copies: marker lines stripped, title line removed (pass the title with `-t`), ready for `gh … -F` |
| `B1.md` … `B6.md`, `LSVM-composed-step.md`, `COMMENTS.md` | sources (title on the first `## ` line) |
| `B1-rows.tsv` … `B6-rows.tsv` | per-row tables, linked from each body as `https://github.com/aeyakovenko/percolator-cli/blob/master/proof-ledger/generic-restore/Bk-rows.tsv`. Columns: `old_name`, `story`, `group`, `shape`, `corollary`, `instance`, `dup`, `proof_source`, `exception`, `notes`. |
| `groups.md` | per-batch group / shape / story counts |
| `DUP-TABLE.md` | ask 0: per-op duplicate-account handling (linked from the #200 umbrella comment) |
| `ACCEPT.md` | the shared acceptance rule (pasted into each body's section 3) |

**Reference convention.** These are percolator-lean issues, so a bare `#N` means a percolator-lean issue. lean-svm issues are written `aeyakovenko/lean-svm#N`. aeyakovenko/lean-svm#128 items are written "item N", with no `#`.

## Filing order

1. File the lean-svm issue `file/LSVM.md` first, in aeyakovenko/lean-svm. Then replace `aeyakovenko/lean-svm#COMPOSED` with its number in `file/B3.md`, `file/B4.md` and `file/COMMENT200.md` / `file/COMMENT247.md`.
2. File B1 first among the batches: B2 is its `tok` parameter, and B3 uses B1's callee contracts.
3. Then B4 / B5 (B3 also uses them as callee contracts / chain stages), then B3, then B6.
4. Post the #200 umbrella comment, with the issue numbers in place of `#B1`…`#B6`, and then the #247 comment.
5. Create the label `generic-restore` on first use. `depends: lean-svm` goes only on the batches that wait on an open lean-svm issue.

| # | repo | title | labels | rows | exceptions |
|---|---|---|---|---|---|
| LSVM | aeyakovenko/lean-svm | `[dsl] aeyakovenko/lean-svm#128 item 3: composed step (caller handler × named callee contract → one step) + two-program trace / liveness, for the aeyakovenko/percolator-lean#200 generic restore` | (none needed) | – | – |
| B1 | aeyakovenko/percolator-lean | `[generic-restore B1] Single-program exit steps: one ExitStepIff (handler with an optional SPL effect ⇒ ok ↔ Enabled, exact commit), instantiated per op (61 #200 rows)` | `generic-restore` | 61 | 0 |
| B2 | aeyakovenko/percolator-lean | `[generic-restore B2] Token-2022: one tok : TokenFlavor parameter on ExitStepIff and the C13 vault ledger, instantiated at t22 (68 #200 rows, S12 / #180)` | `generic-restore` | 68 | 0 |
| B3 | aeyakovenko/percolator-lean | `[generic-restore B3] Cross-program composition: one ComposedStep (caller handler × named callee contract → one step, both ledgers) + one two-program trace / liveness (144 #200 rows)` | `generic-restore`, `depends: lean-svm` | 144 | 0 |
| B4 | aeyakovenko/percolator-lean | `[generic-restore B4] Trader reduce / close and liquidation: one RiskGatedLegOp (ok ↔ auth ∧ legs fresh ∧ risk gate, exact leg effect) for Ops 11 / 23 / 12 (94 #200 rows)` | `generic-restore`, `depends: lean-svm` | 94 | 0 |
| B5 | aeyakovenko/percolator-lean | `[generic-restore B5] Core frames, exact effects and permissionless cranks: one OpOutcome with a key + field footprint, instantiated per Core op (130 #200 rows)` | `generic-restore` | 130 | 0 |
| B6 | aeyakovenko/percolator-lean | `[generic-restore B6] Governance / incentives / matchers / oracles: one ProgramContract (route + per-op Outcome + keyed ledger ⇒ trace, frame, liveness) (32 #200 rows)` | `generic-restore`, `depends: lean-svm` | 32 | 5 (aeyakovenko/lean-svm#127) |
| | | **total** | | **529** | **5** |

What each batch waits on, from the `proof_source` column (a row can need several pieces):

| batch | Core adoption of `DslPostStage` (#270) | aeyakovenko/lean-svm#COMPOSED | lean-svm pin bump (`DslFootprintFrame`) | hand-written op (per-op proof) | free at the pin | open lean-svm wait |
|---|---|---|---|---|---|---|
| B1 | 24 | – | 1 | 29 | 0 | none |
| B2 | 25 | – | 9 | 11 | 6 | none |
| B3 | 84 | 114 | – | 114 | 0 | aeyakovenko/lean-svm#COMPOSED, aeyakovenko/lean-svm#138 |
| B4 | 84 | Op 23 rows (matcher contract) | – | 0 | 0 | aeyakovenko/lean-svm#COMPOSED |
| B5 | 91 | – | 26 | 0 | 3 | none |
| B6 | 0 | – | – | 25 | 0 | aeyakovenko/lean-svm#127 (exceptions only) |

**Item 37 is not a lean-svm wait.** aeyakovenko/lean-svm#128 items 37 / 38 (`DslPostStage`, `DslStageRunKit`) are already at the pin `81e160f` (lean-svm `fbb20ea`). "Core adoption of `DslPostStage`" is percolator-lean work under #270 for Core Ops 0 / 2 / 7 / 10 / 11 / 12 / 13 / 17 / 23.

**Item 3 has no open issue.** Its composition theorem is drafted as `LSVM-composed-step.md`, inside the 12-21 freeze.

The Reward burn (6 `B1.rw-settle` rows) does not reopen aeyakovenko/lean-svm#143, which stays closed under the 12-21 freeze. It restores through the Reward 3 SettleEpoch hand-written-dispatch instance proof.

`proof_source` follows the #270–#277 inventories (the declared / split / hand-written op lists); it was not re-derived at `ae2be8a`.

**The 44 hand-written ops (K = 44)**, one per-op handler proof each:

| program | issue | count | ops |
|---|---|---|---|
| Vault | #271 | 9 | 0 InitVault, 1 SetVaultMatcher, 2 DepositVault, 3 WithdrawVault, 4 TakeoverLiquidate, 5 RequestWithdraw, 7 RequestVaultAmmExit, 8 CancelVaultAmmExit, 9 SettleMatured |
| Insurance | #272 | 4 | 0 InitPool, 1 Deposit, 2 Withdraw, 4 RequestWithdraw |
| Reward | #273 | 5 | 0 InitReward, 1 StartEpoch, 2 SubmitBid, 3 SettleEpoch, 4 ClaimQuote |
| Governance | #274 | 9 | 0 InitGovRealm, 1 Lock, 2 Unlock, 3 CreateProposal, 4 CastVote, 6 AllocVoteRecord, 7 CloseVoteEscrow, 8 CloseVoteRecord, 9 CloseProposal |
| Incentives | #275 | 9 | Ops 0–8 |
| Oracles | #276 | 2 | EWMA 0 Init, 1 Crank |
| Matchers | #277 | 6 | LimitMatcher 1 PlaceOrder, 2 FillOrders; PropAMM 2 Quote; OracleAmm 2 Quote, 3 / 4 exit control |

Each proof is shared by every row of its op and is deleted when the op moves onto the DSL. A port changes the bytes, so it means new program ids.

## Regrouping vs the first plan (moves made because of each statement's shape)

| first plan | rows | final | why |
|---|---|---|---|
| B1 = S01, S02, S03, S08, S14, S10 (≈218) | 61 | B1 | Only the Core-direct exits (Op 7 and chains ending in it), the Reward payouts, the Insurance / Vault queue ops and S99 run in one program. |
| → B3 | 121 + 15 untagged + 8 | B3 | S01 34, S02 13, S03 74, plus 15 untagged vault-exit / pool-NAV rows. Every Insurance / Vault money step and NAV / share trace runs through a Core CPI, so they are composition rows. Also S10 3, S14 4 and S08 1 (two-program traces / Reward × Core 21). |
| → B5 | 22 + 9 + 4 | B5 | S08 resolve / claim effects and debt traces (22), S10 non-interference frames (9), and the Core-only crank steps inside S01 resolved-exit witnesses (4). |
| B3 = S06 + parts of S01–S03 | 60 | **B5** | S06 is Core-only: per-op buffer / cumBadDebtPaid frames, exact charge effects and trace conservation. Nothing in it is cross-program. |
| B5 = S07, S11, S09 | 13 | **B4** | The S07 rows that are Op 11 / 12 / 23 exact rules (spread band, matcher binding, side-pay, liquidation trigger / fee). |
| B6 = S13, S15, S16, S99, untagged | 3 / 15 / 3 | B1 / B3 / B1 + B5 | S99 → B1 (queue liveness). Untagged vault exits / pool NAV → B3. S16 Core-entrypoint exit / NI → B1 / B5. |

**Final per-story placement:**

| story | rows | placement |
|---|---|---|
| S01 | 39 | B3 34, B5 4, B1 1 |
| S02 | 13 | B3 13 |
| S03 | 88 | B3 74, B1 13, B6 1 |
| S04 | 42 | B4 42 |
| S05 | 37 | B4 37 |
| S06 | 60 | B5 60 |
| S07 | 18 | B4 13, B5 5 |
| S08 | 35 | B5 22, B1 10, B4 2, B3 1 |
| S09 | 33 | B5 27, B1 6 |
| S10 | 20 | B5 9, B1 8, B3 3 |
| S11 | 1 | B5 1 |
| S12 | 68 | B2 68 |
| S13 | 15 | B6 15 |
| S14 | 23 | B1 18, B3 4, B6 1 |
| S15 | 13 | B6 13 |
| S16 | 4 | B1 2, B5 1, B6 1 |
| S99 | 3 | B1 3 |
| untagged | 17 | B3 15, B5 1, B6 1 |

## Ask 0, in one line per class (529 rows)

| class | rows | premise in the generic |
|---|---|---|
| neutral | 97 | the parser rejects the duplicate (109 / `GErr.aliased`) → `StrictInput.Prefix n` + the reject arm |
| neutral, trail-skip | 192 | Core 7 / 12 / 13 / 23 skip duplicate trailing extras → the same, with trailing accounts unconstrained |
| must-cover | 119 | the row rests on Core 11 (ownerL = ownerS), Core 19 (dest = authority), Reward 0, Gov 7 / 8 or Incentives 6 (dest = owner / voter) → `PrefixWithDup n roles` + the aliased layout in the iff + NV |
| n/a | 121 | math / helper / certified-ELF exceptions |

## What the 529 rows rest on (from `make_rows.py`)

**Shapes** (read from each old statement's conclusion):

| shape | rows | shape | rows |
|---|---|---|---|
| backward | 124 | frame | 25 |
| forward | 80 | chain | 51 |
| trace | 63 | reject | 9 |
| nv-witness | 61 | step-iff | 1 |
| helper | 81 | math | 34 |

**What restores each kind of row:**
- **Exceptions (5):** certified-ELF rows; they need aeyakovenko/lean-svm#127.
- **Helpers (81):** internal steps of the old proofs; they close with their consumer rows. **Owner question:** should they be re-verdicted `SUBSUMED-HELPER` (a verdict the ledger already has)? The ledger is left unchanged.
- **Math (34):** formula lemmas over the Impl formulas, cited by the read-offs. They are not instances.
- **Instances (409).** What proves them (`proof_source` column):
  - **declared at the pin, free:** 9;
  - **needs Core adoption of `DslPostStage` (#270), aeyakovenko/lean-svm#COMPOSED or a lean-svm pin bump:** the rest;
  - **rests on at least one hand-written op (#271–#277):** 179. These need **one handler-level instance proof per op**, never per row (ACCEPT rule (c)). Those proofs go away when the op moves onto the DSL, which means new program ids.

**Other flags:**
- **≈BND (4):** `compiled_deposit_min_shares_floor`, `insModule_deposit_fresh_receipt_requires_signer`, `compiled_pv_requestWithdraw_locks_timer_and_cap`, `compiled_pv_cancelWithdraw_resets_start_slot`. They restore as soon as their instance is stated over the per-op premise.
- **CPI repeat (230 rows):** they touch the `[vault, mint, dst, vault]` payout CPI. That layout must be instantiated through the aeyakovenko/lean-svm#128 item 34 `*_selfAuth_iff` theorems, because the item 22 form's `hNodup4` excludes it.

**Where the old statements come from.** 452 of the 529 old theorems are not in `3cd058e`. The deleted `Typed*` files predate it, and 1fe22d9 is their main baseline. The shape classification therefore reads the `stmt` column of `ledger.tsv` (baselines `1fe22d9` 497, `2a912a9` 13, `bd627d7` 7, `dbeb8a9` 6, `dcd6e13` 6).
