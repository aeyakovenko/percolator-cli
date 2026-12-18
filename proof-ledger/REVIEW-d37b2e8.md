# Proof-ledger review: b28fa8c → d37b2e8 (0bfa911 LOC-reclaim Pass C + d37b2e8 RewardModule PROGRAM change for #223; lake-manifest / lakefile unchanged b28fa8c..d37b2e8, so no lean-svm bump)

Date: 2026-12-18. This review is read-only. Statements, contexts and definitions were read with `git show` / `git diff`
in the read-only tree `/home/ubuntu/build-tree/read-bec5e1c`. Nothing was rebuilt and no ELF hash was reproduced, so
every verdict below comes from reading the source.

```
0bfa911: LEDGER 0bfa911: 28 same, 0 changed, 0 missing-unreviewed, 186 replaced-ok, 546 replaced-WEAKER
before:  LEDGER d37b2e8: 24 same, 4 changed, 0 missing-unreviewed, 186 replaced-ok, 546 replaced-WEAKER
after:   LEDGER d37b2e8: 24 same, 0 changed, 0 missing-unreviewed, 190 replaced-ok, 546 replaced-WEAKER   (pins refreshed at d37b2e8)
```

**Result:** all 4 changed rows are EQUIVALENT. The program change fixes #223 and removes no authorization check.
Three caveats:

- **Judgement calls:**
  - `startEpochTail_terminal_dust_succeeds` widens a span premise from 400 to 408. Under a strict "stronger premise ⇒
    WEAKER" rule it would flip to WEAKER, which is a one-line change in `make_replacements.py`.
  - `resolved_submin_clears` is EQUIVALENT only because of handler pins that the theorem does not state (§1).
- **One new strand path, operator-avoidable (§2b).** A market creator closes a market and re-creates it at the same key
  with the old cfg's PDA as `rewardRecipient`. That market's later fees and its rent are then stuck for good, and no
  error warns about it. It needs only key reuse, not malice.
  - Cause: the `marketId` clause at `RewardModule.lean:839-842`.
  - Migration rule: never reuse a market keypair together with an existing cfg PDA.

## Scope

- **0bfa911** (Verify LOC-reclaim Pass C, "−143 net Verify LOC" per the commit title):
  - No program source changed: `git diff --stat b28fa8c 0bfa911 -- Percolator ':!Percolator/Verify'` is empty.
  - The checker at 0bfa911 reads 28 / 0 / 0 / 186 / 546, so no pin moved.
- **d37b2e8** (+446 / −113, all files):
  - **Program:** `Percolator/RewardModule.lean` +51 / −37. This is the only file outside `Verify` that changed (task 3:
    `git diff --stat 0bfa911 d37b2e8 -- Percolator ':!Percolator/Verify'` lists one file).
  - **Verify:**
    - `TypedRewardModuleSpecs` +88 / −50;
    - `TypedCertifiedRewardModule` and `TypedCertifiedIndex` +2 / −2 each, for the new `reward_module.so` pin: 38,280 →
      **38,752** bytes, sha256 `90d26feb…bfc097` → **`a661b73a…827694`**.
  - **Tests:** `svm-runner` `REW_SIZE` 400 → 408, plus +280 lines of #223 vectors in `boring_tests.rs`.
  - **Docs:** `PROOFS.md`, `INVARIANTS.md` and `README.md`.
- **Verify LOC:** 39,325 at 0bfa911 → **39,363** at d37b2e8. That leaves **637 lines** under the 40K cap.
- **Banned constructs:** no added line contains `sorry`, `axiom`, `admit`, `native_decide` or `implemented_by`. The
  two `unsafe` hits are doc text ("unsafe Token-2022 mint extensions").

### Program diff (`Percolator/RewardModule.lean` at d37b2e8)

| Where | Change |
|---|---|
| `:80`, `:105` | `RewOff.size` 400 → **408**; new `RewOff.marketId := 400` (u64). `reward_layout_sizes_valid` updated (`totalTargetBurned+8 ≤ marketId`, `marketId+8 ≤ size`). |
| `:718`, `:763` | `InitReward` reads `mkt.marketId` and stores it at `cfg+400`. No check is added or removed. The existing `dex == mkt.dex` (`:712`) and `rewAuthPda == mkt.rewardRecipient` (`:717`) checks are unchanged. `zeroWords` now clears 51 words. |
| `:827-866` | The StartEpoch pull-and-tail body is moved into the new `@[inline] startEpochPullAndTail`. `mktIsLive` now also requires `mkt.dex == dex ∧ mkt.marketId == cfg.marketId ∧ mkt.rewardRecipient == rewAuthPda` (`:836-843`). Everything else, `availMkt` / `mktStatus` / `mktTerminal` / CPI / `startEpochTail`, is text-identical. |
| `:915-916` | **New StartEpoch requires:** `quoteVault.dataLen ≥ 165` (`vaultMismatch`) and `quoteVault.data[32..64] (token owner) == rewAuthPda` (`recipientBad` = 407). |

## 1. The 4 changed rows

`explain_tdeps` shows the same moved reachable defs for every row: `handleInitReward` (`25a350b2b87c → 35840f8d47cf`),
`handleStartEpoch` (`3aec380d5bee → 5b36c46a46a7`) and the new `startEpochPullAndTail`.

| Row | Verdict | Why |
|---|---|---|
| `TypedCertifiedRewardModule.entry_ok_iff` | **EQUIVALENT** (re-pinned) | The statement text is identical: `entrypoint = (0, post) ↔ dispatch = .ok () post`, by `runEntry_ok_iff`. Only the handler bodies and the section's `expectedElfSize` / `expectedSha256Hex` moved. It makes the same claim about the new artifact. |
| `TypedRewardModuleSpecs.rewardModule_deposit_claim_conserved` | **EQUIVALENT** (re-pinned) | The statement text is identical. Its conjuncts cover the SubmitBid / ClaimQuote backward facts, `dispatch` opcode ∈ {0..4}, pure payout arithmetic and span-disjointness of fixed `RewOff` offsets, none of which moved. InitReward / StartEpoch enter only through `dispatch`'s opcode case split. One side effect: `checkRewardCfg` now requires `dataLen == 408` inside SubmitBid / ClaimQuote. That changes which cfgs reach the success path, not what the theorem concludes. |
| `TypedRewardModuleSpecs.startEpochTail_terminal_dust_succeeds` | **EQUIVALENT** (re-pinned; **judgement call**) | `startEpochTail` is unchanged. Only the cfg-span premises widen from 400 to 408 (`hC`, `hDisj`, `hKDC`). Formally that is a stronger hypothesis. However, every cfg that reaches the tail has passed `checkRewardCfg` (`dataLen == RewOff.size = 408`). So the 408-byte span is exactly the account's data extent, and it can be discharged from input serialization just as the 400-byte span could when the account was 400 bytes. The conclusion is the same: forward existence, `virtBids = 0`, `quotePot = activeQuote = totalPot`, `rollover' = 0`. No user guarantee is lost. |
| `TypedRewardModuleSpecs.rewardModule_startEpoch_resolved_submin_clears` | **EQUIVALENT** (re-pinned; **residual noted**) | The binders and conjunct list are the same, and the span antecedents go from 400 to 408 as above. The let-bound `mktIsLive` gains the three new clauses, exactly as in the program, so `mktTerminal` is wider. No premise is gained and no conjunct is lost. See the residual below. |

### Residual on `resolved_submin_clears`

**The two readings.** The conjunct `(totalPot < minBatch → mktTerminal = true ∧ 0 < totalPot)` now reads differently:

- **Before:** "a sub-minimum, terminal-dust epoch (`virtBids = 0`, the first bidder takes 100%) opens only if the
  `mkt` account is not an owned Market of the right size and magic, or it is RESOLVED."
- **Now:** "… or its `dex`, `marketId` or `rewardRecipient` do not match the passed `dex`, `cfg.marketId` or
  `rewAuthPda`."

**Why the new terminal disjuncts are unreachable for the genuine bound market.** Each step rests on a handler pin that
no theorem states:

- `dex == cfg.dex` is required at `RewardModule.lean:908`.
- `Market.dex`, `Market.marketId` and `Market.rewardRecipient` are written only in `CreateMarket`
  (`Core/SimpleOps.lean:119,120,137`).
- `rewAuthPda == quoteVault.owner` is required at `:916`.
  - `quoteVault` is key-pinned to `cfg.quoteVault` (`:911`).
  - Its token owner was checked to equal the derived PDA at InitReward (`checkInitializedTokAcc :504`, plus
    `verifyRewAuthPda`).
  - Nothing can change that owner: the PDA signs only `ClaimReward`, `Burn` and `TransferChecked`, and there is no
    `SetAuthority` / `CloseAccount` CPI. `close_authority` is required to be `None` (`:507`).

**The old conclusion relied on an unstated pin too:** `mkt == cfg.market` (`:909`). The old reading is false for the new
program by design, because re-created markets must drain.

**What this misses.** Neither the theorem nor any other one proves "a spoofed `rewAuthPda` cannot force
`mktIsLive = false` on a genuine live market". Only the svm-runner test checks it (`Custom(407)` on `fake_pda`). If a
future edit dropped `:916`, a griefer could force a terminal-dust epoch on a live, unresolved market with a pot below
the minimum, and the first bidder would buy the whole pot for one atom. No ledger row would move.

### RewardModule theorems outside the ledger

- `rewardModule_init_pins_authorities` (`TypedRewardModuleSpecs.lean:133`) is **STRONGER** on content. Via
  `InitStamp` / `Stamp`, it gains the conjunct `cfg.marketId = mkt.marketId`. Its span antecedents go from 400 to 408, as
  above. It is not a ledger row, so it is not pinned.
- **New:** `rewardModule_startEpoch_recreated_submin_clears` (`:457`), covered in §2(c).

## 2. Program-change audit (gate: provably no worse for a future redeploy)

### (a) Does it fix #223? **YES (code), PARTIAL (proof)**

The attack in #223:

1. Close the drained market.
2. Agave reaps the account.
3. The holder of the market keypair re-creates the same key, gets a fresh `marketId` from `Dex.nextMarketId`, and sets
   a recipient nobody can sign for.
4. They accrue `rewardAccrued > 0`.
5. Before this fix, `mktIsLive` was true. The `ClaimReward` CPI then failed with 102 (`VaultOps.lean:258-259`), so
   every `StartEpoch` reverted and `rolloverQuote` froze.

What d37b2e8 does:

- **Same key, same Dex.** `marketId` is a strict per-Dex counter (`SimpleOps.lean:111-112`, `checkedAdd64`, starting
  at 1 at `:64`). A Dex account can never be closed: Op 19 accepts only `MAGIC_PORTFOLIO` / `MAGIC_MARKET`
  (`SimpleOps.lean:323-341`). InitDex cannot re-initialize a Dex either: `checkFreshAccount` → `checkUninitErr`
  (`SimpleOps.lean:14-18`, `:27`). So `nextMarketId` never resets, a re-created market on the same Dex always has
  `mId ≠ cfg.marketId`, and the guard sets `mktIsLive = false`, `availMkt = 0` and no CPI.
- **Same key, another Dex.** `mkt.dex ≠ cfg.dex`, so `mktIsLive = false`. The svm vector 2 constructs a `marketId`
  collision on a dummy Dex. The test source asserts that StartEpoch then drains rollover = 1; this is read from the
  test source, not run here.
- **The issue's edge case.** A re-created market that names this cfg's PDA and is kept fresh would stay non-terminal
  under a recipient-only check. The `marketId` clause handles that.
- **Draining.** With `mktTerminal = true`, the rollover drains through the existing terminal path:
  - a pot at or above the minimum opens normal epochs, whose rollover shrinks each epoch;
  - a pot below the minimum, or a pot of 1, gives terminal dust with `virtBids = 0` and is cleared 100% by the first
    bid.
- **Tests** (asserted by the test source in `boring_tests.rs`, not run here):
  - vector 1 reproduces the issue trace (rollover 1 < minBatch 2) and asserts that StartEpoch succeeds and drains it;
  - a spoofed `rewAuthPda` is rejected with 407.
  - No vector covers a re-created market with rollover ≥ minBatch.

### (b) New strand paths or removed authorization? **No authorization removed; one new strand path, operator-avoidable**

**No authorization check was removed.** InitReward only adds a load and a store. StartEpoch keeps every key pin
(`:907-911`) and adds two requires (`:915-916`).

**The new requires never fail for an honest cfg:**

- `quoteVault` is the init-checked token account, so its length is ≥ 165.
- Its token owner is the derived PDA, which is immutable as shown above.
- A caller who passes the real PDA, as the CLI already does, passes both.
- The only inputs they reject are a spoofed `rewAuthPda`. That is exactly the hole the new `rewardRecipient == rewAuthPda`
  clause would otherwise open: a fake PDA would make a genuine market look terminal. The pin closes it.

**The new `mktIsLive` clauses never fail for the genuine bound market.** `Market.dex`, `marketId` and
`rewardRecipient` are immutable (`SimpleOps.lean:119,120,137` are the only writers). InitReward requires `dex == mkt.dex`
(`:712`) and `rewAuthPda == mkt.rewardRecipient` (`:717`), then stores `mkt.marketId` (`:763`). So a bound live market
behaves exactly as before.

**New strand path (creator-induced and operator-avoidable; low severity, but real).** It is caused by the `marketId`
clause (`RewardModule.lean:839-842`). Take a market re-created at the same key that names the **old** cfg's PDA as
`rewardRecipient`. Doing so needs only key reuse, not malice, and nothing reports an error:

- **Before:** the old cfg pulled its `rewardAccrued`.
- **Now:** the `marketId` mismatch means nothing can ever pull it:
  - `ClaimReward` needs the PDA's signature (`VaultOps.lean:258-259`), and only this cfg signs for that PDA;
  - InitReward cannot rebind an initialized cfg, and any new cfg has a different PDA, so it fails `:717`;
  - `CloseAccount` needs `rewardAccrued == 0` (`SimpleOps.lean:339`), so the re-created market's rent is stranded too.

**Who loses.** Only the fees of the re-created market, which sit stuck in the Dex vault as `Dex.totalRewards`. Trader
principal is not affected.

**Why the severity is low.**

- **Same class as before.** The same outcome already held before d37b2e8 for any market at a *different* key that
  names an existing cfg's PDA (`:909` rejects it).
- **Who controls it.** Only the holder of the market keypair can trigger it.
- **But it is new for this setup.** Under the old program this exact setup worked: the old cfg kept pulling the fees.
  So it is the one "worse than before" behaviour, and it affects only that market's fees and rent.
- **Operator rule for the next round:** never re-create a market at a used key with an existing cfg's PDA as
  recipient. Use a fresh market keypair plus a fresh cfg.

**Migration (layout break).**

- `RewardCfg` is now 408 bytes. `checkRewardCfg` requires `dataLen == 408`, so the new program cannot operate any
  400-byte cfg. This does not matter for r16, which is immutable and on new ids, but the next round's tooling must
  update:
  - `src/lean/constants.ts:67`: `REWARD_CFG_SIZE = 400` → 408;
  - `src/lean/constants.ts:166-171`: add `RewOff.marketId: 400`;
  - `src/lean/discover.ts:75-77` (the scan uses the size filter);
  - `src/lean/parsers.ts:36,331` (exact-length parse).
- With 400 still in place, cfg creation allocates the wrong size and InitReward fails with `invalidAccountData`, and
  discovery and parsing miss 408-byte cfgs.
- Any migration script that pre-allocates a cfg with 400 bytes needs the same change.
- `StartEpoch` can now return 407 (`recipientBad`) at `:916` and 413 (`vaultMismatch`) at `:915`. Both codes are
  already in the CLI error map (`constants.ts:216,218`).

### (c) Theorem strength on success paths and the #223 terminal path

- **Success paths.** The changed StartEpoch / InitReward theorems are at least as strong (§1).
  - `init_pins_authorities` gains the `marketId` conjunct.
  - `resolved_submin_clears` and `terminal_dust_succeeds` are EQUIVALENT, subject to the residual above and the 408-byte
    span premise.
- **New theorem `rewardModule_startEpoch_recreated_submin_clears` (`:457`).**
  - **What it proves:** if `marketId`, `dex` or `rewardRecipient` mismatch, `0 < rollover < minBatch`, and there is
    stack, span and no-overflow room, then `startEpochPullAndTail` succeeds with `virtBids = 0`,
    `quotePot = activeQuote = rollover` and `rollover' = 0`. It is a real forward-existence theorem for the #223 drain.
  - It does not depend on the lean-svm tombstone model, because `s0` is arbitrary.
- **Gaps in the new theorem:**
  - It is stated for the inner `startEpochPullAndTail`, not for `handleStartEpoch` or `dispatch`. The prefix (account
    parse, key pins, `checkRewardCfg`, a fresh `epochAcc` and the new `:915-916` requires) is not shown to pass for the
    re-created state.
  - It covers only `0 < rollover < minBatch`. The `rollover ≥ minBatch` re-created case has no theorem, although by
    code reading the normal path opens and shrinks.
  - The "closed account" leg (owner, size or magic mismatch) is not among its `hMismatch` disjuncts. That leg is the
    pre-existing path, covered only through `resolved_submin_clears`.
  - There is still no compiled RewardModule claim liveness across epochs (PROOFS "removed, not re-proved").
- **Doc overclaim (minor).** The INVARIANTS row says "re-created/wrong-DEX market treated as terminal with zero
  `ClaimReward` CPI". That is proved for the inner function in the sub-minimum case only, not for the handler.

## Verdict for d37b2e8

- **Counts:** 24 same, 0 changed, 0 missing, **190 ok** (+4), 546 WEAKER (unchanged). No row regressed.
- **Rows:**
  - `entry_ok_iff`: EQUIVALENT.
  - `deposit_claim_conserved`: EQUIVALENT.
  - `startEpochTail_terminal_dust_succeeds`: EQUIVALENT (judgement call, the span premise goes from 400 to 408).
  - `resolved_submin_clears`: EQUIVALENT (residual: the `:916` `rewAuthPda` pin is unstated).
- **#223:** FIXED in code (`marketId` + `dex` + recipient binding, with the `:916` anti-spoof pin). Proved only at
  inner-function level for the sub-minimum drain.
- **Gate (provably no worse):**
  - No authorization was removed.
  - **One new, operator-avoidable strand** (`RewardModule.lean:839-842`): a same-key re-created market that names the
    old PDA strands its own fees and rent. Rule: never reuse a market keypair with an existing cfg PDA.
  - The anti-spoof pin `:916` is load-bearing and only tested, not proved.
  - The `RewardCfg` layout break (400 → 408) needs CLI changes before the next round.
- **ELF:** the new `reward_module.so` pin (`a661b73a…`, 38,752 B) was not reproduced here.
