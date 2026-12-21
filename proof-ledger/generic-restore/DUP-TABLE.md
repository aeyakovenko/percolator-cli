# Duplicate accounts: per-op parser behaviour (ask 0 on #200), percolator-lean `ae2be8a`

This file feeds `OP_DUP` in `make_rows.py` and the section 4 tables of B1–B6. Paths are under `Percolator/` at `ae2be8a`; lean-svm paths are at the pin `81e160f`. It was a static read.

**Background.** Solana makes the *message* account keys unique. It does **not** make an *instruction's* account indices unique: a top-level instruction or a CPI's `AccountMeta` list can name one account twice, and the program receives a dup marker.
- **The premise.** `LocalTxSetup.keys` (lean-svm ConstructiveChainAutoCore.lean:86) asks for Nodup over **all** instruction metas.
- **Neutral.** `LocalTxSetup` is neutral for an op only where the parser rejects the duplicate. The generic statement then uses `StrictInput.Prefix n` (prefix distinct, trailing unconstrained) plus the `parsePrefixStrict_reject_alias` arm (VerifiedHandler.lean:194).
- **Accepted and used.** Where a duplicate is accepted and used, the generic takes the op's `DupRole`s (`DslTrailAndMatcher.withPrefixWithDup`), and its iff must cover the aliased layout.

**Legend:**
- **109** = `PErr.aliasedAccounts` (Layout.lean:85).
- **LTS** = `LocalTxSetup`.
- **AGB** = `AgaveTxBounds`, which has no Nodup.
- **GTB** = `GovTxBounds`, which is AGB + Nodup (Governance/Audit/Governance.lean:28).
- **trail-skip:** duplicate trailing extras are skipped unread (Core/Kernels.lean:352-354). LTS drops those txs, although each behaves like the same call with the duplicate removed.
- **vault×2:** the token CPI list `[vault, mint, dst, vault]`, with the vault as both source and PDA authority. This is the designed item 34 self-authority path, modelled by `DslSplSelfAuth*` (`*_selfAuth_iff`). The item 22 `verifiedCpiEffect_spl_iff` form assumes `hNodup4` on `[src, mint, dst, auth]` and **excludes** this layout, so the instances of Core 7 / 9 / 12 / 21 / 25 and their callers must cite the item 34 theorems.

## Ops that accept a duplicate and use it (the generic must cover these)

| program / op | accepted pair | where | current promise premise | covered today? |
|---|---|---|---|---|
| Core 11 trade | (ownerL, ownerS): `ownerS = dupOf 3` | Core/Impl/TradeDsl.lean:166-172 | AGB (`TradeAuthSolvencyAndFrame`, `TradeRejectsUnsignedOrAliased`) | yes per-op (AGB), and in the C13 / C14 step arms (AGB); not in LTS-only statements |
| Core 19 closeAccount | (authority, dest): `dest dup_of 1`, rent to self | Core/SimpleOps.lean:88-91 | LTS (`CloseAccountAuthAndRentReturn`) | **dropped**; no NV for dest = authority |
| Reward 0 InitReward | (quoteMint, targetMint), (quoteTokProg, targetTokProg): `dupOf 6` / `dupOf 8` | RewardModule.lean:673-680 | AGB (`InitRewardBindsConfigAndPda`) | yes per-op; no alias arm |
| Gov 7 CloseVoteEscrow | (owner, dest): `dupOf 1` via `resolveDrainDest` | GovernanceModule.lean:400, :64-71 | all-op GTB only | **dropped** |
| Gov 8 CloseVoteRecord | (voter, dest): `dupOf 2` | GovernanceModule.lean:439 | all-op GTB only | **dropped** |
| Incentives 6 CloseReceiptCheckpoint | (owner, dest): `dupOf 2` | IncentivesModule.lean:798 | LTS (`Op6CloseReceiptCheckpoint`) | **dropped** |

## Ops that reject every duplicate they read (premise neutral once restated)

| program | ops | parser | notes |
|---|---|---|---|
| Core | 0, 2, 4, 5, 6, 8, 9, 10, 14, 16, 17, 21, 22, 24, 25 | strict prefix (`svm_accounts` / `unpackN` / `parseStrict7` / `dsl_entry` / `withPrefixFlat` + `guardedRead`), 109 | 9 / 21 / 25 do vault×2 in the payout CPI |
| Core | 7, 12, 13, 23 | strict prefix, 109; **trail-skip** on trailing markets | 23: k markets `isNonDupAcc` (TradeMatcherDsl.lean:176), extra account strict (:313), matcher CPI `[matcherCtx, extra, lpPfl]` all strict; 12: mode 1 slots 7 / 8 `requireNonDup` + `requireKeyNe`, fee CPI vault×2 |
| Vault | 0–9 | hand-written `requireNonDup` per slot + key-ne checks; visited / CPI-appended markets strict | Core CPIs (ops 5 / 22 / 6 / 7 / 12) pass distinct metas; nested Core payout vault×2 |
| Insurance | 0–5 | `parseStrict7` / hand-written / `parseStrict2/4` / `RecordAction.runEntry`; pool ≠ receipt, receipt ≠ owner | Core CPIs (ops 8 / 24 / 9 / 25) pass 7 distinct metas |
| Reward | 1–4 | hand-written `requireNonDup`; srcTok ≠ escrow, rec ≠ bidder, qVault ≠ dst | Start CPIs Core 21 (nested vault×2) |
| Governance | 0–6, 9, 10 | strict / `checkRec` / `dsl_entry` + `errAlias`, `GErr.aliased` | – |
| Incentives | 0–5, 7, 8 | strict / `checkRec` / `checkSized`, `IErr.*` | – |
| Matchers | PropAMM 0–2, Limit 0–5, OracleAmm 0 / 2–4 | `parseStrict*` / `rawLoadU8` nonDup | a matcher's accounts arrive inside Core 23's CPI (strict there) |
| Oracles | Adapter 0–1, EWMA 0–2 | `rawLoadU8` nonDup; optional feed nonDup | crank CPIs Core 4 `[mkt, pda]` |

## Consequences for the restore

1. **Only six ops change a generic's shape:** Core 11, Core 19, Reward 0, Gov 7, Gov 8 and Incentives 6. Their instance takes `DupRole`s, and the aliased layout must be in the iff with an NV witness. Every all-op statement (frames, ledgers, traces) must keep the layouts of Core 11 / 19, Gov 7 / 8 or Incentives 6, so those must be stated over the aliased layouts as well.
2. **Core 7 / 12 / 13 / 23 (trail-skip)** need the premise restated as `StrictInput.Prefix n`, with trailing accounts unconstrained. Behaviour is unchanged, but LTS-based promises silently exclude those txs.
3. **Every other op is neutral,** but only once the promise states the reject arm. Today reject arms that name a key pair exist only for Core 11 / 12 / 19 / 23, Reward 2 / 4 and Incentives 6 / 7. Every other promise relies on LTS / GTB instead of stating 109.
4. **Vault ops 0, 1, 4** have no Audit promise at all. **Governance ops 3, 4, 6, 7, 8, 9** are covered only by the all-op GTB promises.
5. The all-op Core ledgers C13 / C14 (`CoreBucketVaultLedger`, `PflMarginHeaderLedger`) already state their step-preservation arms over `AgaveTxBounds`, so they keep these layouts today. Only their Genesis arms use `LocalTxSetup` (Core/Audit/Ledger.lean:123, :212). On an all-op row, "must-cover" therefore means **the new generic must keep the layout**, not that it is lost today.
