# Generic restore of the 529 WEAKER #200 rows: filing index

**Goal.** Restore the 529 WEAKER ledger rows (old compiled user promises weakened by the ca1d7ab strangler fig) as **six generic statements**, with each row a thin instance or corollary of one of them. It is not 529 proofs.

**Inputs:**
- `proof-ledger/replacements.tsv` (verdicts pinned at `73a8384`);
- `ledger.tsv` (old statements);
- percolator-lean origin/main `ae2be8a` (lean-svm pin `81e160f`);
- lean-svm main `38a3873`.

All reads were static (`git show` / `archive`). Nothing was built and nothing was filed.

**Files.** The row map is generated, so re-run `python3 proof-ledger/generic-restore/make_rows.py` after any rule change. It asserts that all 529 rows land in exactly one batch, and it rewrites the `<!-- BEGIN … -->` blocks of `B1.md`–`B6.md`.

| file | what |
|---|---|
| `B1.md` … `B6.md` | ready issue bodies (title on the first line, `## `; drop the `<!-- … -->` marker lines when pasting) |
| `B1-rows.tsv` … `B6-rows.tsv` | per-row table to attach to each issue: `old_name`, `story`, `group`, `shape`, `corollary`, `instance`, `dup`, `exception` |
| `groups.md` | per-batch group / shape / story counts |
| `DUP-TABLE.md` | ask 0: per-op duplicate-account handling (attach to the #200 umbrella comment) |
| `ACCEPT.md` | the shared acceptance rule (already pasted into each body's section 3) |
| `COMMENTS.md` | the #200 umbrella comment and the #247 comment |

## Filing order

File B1 first: B2 is its `tok` parameter, and B3 uses B1's callee contracts. File B4 / B5 next (B3 also uses them as callee contracts / chain stages), then B6. Then post the #200 umbrella comment, with the six issue numbers in place of `#B1`…`#B6`, and the #247 comment. Create the label `generic-restore` on first use.

| # | repo | title | labels | rows | exceptions |
|---|---|---|---|---|---|
| B1 | aeyakovenko/percolator-lean | `[generic-restore B1] Single-program exit steps: one ExitStepIff (handler with an optional SPL effect ⇒ ok ↔ Enabled, exact commit), instantiated per op (61 #200 rows)` | `generic-restore`, `depends: lean-svm` | 61 | 0 |
| B2 | aeyakovenko/percolator-lean | `[generic-restore B2] Token-2022: one tok : TokenFlavor parameter on ExitStepIff and the C13 vault ledger, instantiated at t22 (68 #200 rows, S12 / #180)` | `generic-restore`, `depends: lean-svm` | 68 | 0 |
| B3 | aeyakovenko/percolator-lean | `[generic-restore B3] Cross-program composition: one ComposedStep (caller handler × named callee contract → one step, both ledgers) + one two-program trace / liveness (144 #200 rows)` | `generic-restore`, `depends: lean-svm` | 144 | 0 |
| B4 | aeyakovenko/percolator-lean | `[generic-restore B4] Trader reduce / close and liquidation: one RiskGatedLegOp (ok ↔ auth ∧ legs fresh ∧ risk gate, exact leg effect) for Ops 11 / 23 / 12 (94 #200 rows)` | `generic-restore`, `depends: lean-svm` | 94 | 3 (#265) |
| B5 | aeyakovenko/percolator-lean | `[generic-restore B5] Core frames, exact effects and permissionless cranks: one OpOutcome with a key + field footprint, instantiated per Core op (130 #200 rows)` | `generic-restore`, `depends: lean-svm` | 130 | 0 |
| B6 | aeyakovenko/percolator-lean | `[generic-restore B6] Governance / incentives / matchers / oracles: one ProgramContract (route + per-op Outcome + keyed ledger ⇒ trace, frame, liveness) (32 #200 rows)` | `generic-restore`, `depends: lean-svm` | 32 | 5 (#127 certified ELF) |
| | | **total** | | **529** | **8** |

Every batch needs lean-svm work, which is why each carries `depends: lean-svm`:
- **B1, B2, B5, B6:** a pin bump to main for `DslFootprintFrame` / `DslForLegs` / `DslStageCheckKit`. B6 also needs #127.
- **B3:** #128 #3.
- **B4:** #128 #37 and #3.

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
| neutral | 98 | the parser rejects the duplicate (109 / `GErr.aliased`) → `StrictInput.Prefix n` + the reject arm |
| neutral, trail-skip | 193 | Core 7 / 12 / 13 / 23 skip duplicate trailing extras → the same, with trailing accounts unconstrained |
| must-cover | 120 | the row rests on Core 11 (ownerL = ownerS), Core 19 (dest = authority), Reward 0, Gov 7 / 8 or Incentives 6 (dest = owner / voter) → `PrefixWithDup n roles` + the aliased layout in the iff + NV |
| n/a | 118 | math / helper |
