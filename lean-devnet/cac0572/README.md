# percolator-lean cac0572 — Grok R6 F3 in `reward_module` (InitReward's Token-2022 check): build, live-account check, in-place rehearsal (devnet, 2026-12-09)

Mainnet runs the 2e5f160 set since ~16:15Z (`lean-mainnet-v4.json`, commit `2e5f160`). Upstream `cac0572` (upstream
main when this was written) changes one of the five deployed programs. Nothing here was sent to mainnet; the one
mainnet item is a read of accounts (`proof/mainnet-readonly.*`).

## Verdict

| | |
|---|---|
| ELFs | only `reward_module.so` is new; the other four are byte-identical to the live 2e5f160 set. lean-svm pin unchanged (`9d624a2`, the 220c05d pin). |
| what changed | one check inside InitReward, entered only for a Token-2022 target mint with extensions. StartEpoch, SubmitBid, SettleEpoch, ClaimQuote: no diff. |
| live accounts | **safe.** All 8 live reward cfgs are burnMode 1 on wSOL (classic SPL Token, 82 B mint) with USDC quote; the changed check would not even be entered at init, and an initialized cfg is never re-checked. |
| F7 / PR #49 | **not changed by cac0572**: `computeVirtBidsU64` is identical to 2e5f160, so StartEpoch still rejects an over-range virtual reserve with 103. |
| devnet | reward module switched 2e5f160 → cac0572 → 2e5f160 in place with production keepers and liquidator running: three epochs (two straddling a switch) incl. the burn path = the client's arithmetic, 0 failed keeper / liquidator transactions, conservation in every sample. A fresh deployment on cac0572 (InitReward on wSOL): 35 ok. |
| client | `V2Rev` `"cac0572"` with pinned hashes; `V2_REV_LATEST` unchanged. `test:unit` 361 pass, `typecheck` clean. |
| mainnet | one `solana program deploy` of `reward_module`, no `extend`. Needs the owner's go. |

## 1. Build

`/home/ubuntu/build-tree/cac0572/` (`elf-only.sh`, `elf-only.log`, `elf.sha256`): a clone at cac0572 with its pinned
lean-svm `9d624a28b0ecfdf946711013b942723acfaaee23`, the lake targets and `lean-svm build … --certify` lines of
`scripts/build-and-test.sh`. ELF-only: no proofs, no LiteSVM suites, no `cargo test`. All five CERTIFIED.

| ELF | 2e5f160 (mainnet) | cac0572 |
|---|---|---|
| `percolator.so` | 86,944 B `723105606b8e60285ef1186a20ac4f02583e14515cb58e329aac29d2a3bdc650` | identical |
| `oracle_adapter.so` | 22,240 B `7efbdbb49b3b5ab191c7b6021468124e26656bd371c91d76ca7211981b93fdbf` | identical |
| `reward_module.so` | 23,752 B `c43da364ec6a78144d2327883983e2b5ab6a455e91036197d10ea6ac233dabfe` | **25,320 B `2adc384279c38235ad9b309cb73f709711f5f49ff4406c8f3e9b432a715828dd`** |
| `insurance_module.so` | 16,264 B `59514756634c1b57434ef37ad046a23384f8551620fab38274538d8ebc533667` | identical |
| `oracle_amm_matcher.so` | 25,912 B `f162e6926b2292fb54dfb71eb0fefe31c7d2f413ff7f4d74b4ab65ad7ab3156f` | identical |

Upstream's `PROOFS.md` / `README.md` at cac0572 do not carry this hash; the only reference is this build.

## 2. Source diff 220c05d (= 2e5f160 ELFs) → cac0572

Outside `Percolator/Verify/`: `RewardModule.lean` (+29 −26), `EwmaOracle.lean` (not deployed by us), a test file.
`OracleAdapter.lean`, `InsuranceModule.lean`, `OracleAmmMatcher.lean`, `Layout.lean`, `Core/*`, `lakefile.toml`: no diff.

In `RewardModule.lean` the hand-written TLV loop `checkToken2022MintTlvLoop` is replaced by `checkToken2022MintTlv`,
built on the library walk `LeanSVM.Token2022.findExtensionOffset`. Its single call site is in `handleInitReward`,
inside `if targetMintLen > 82` (`:621-625`).

| target mint at InitReward | 2e5f160 | cac0572 |
|---|---|---|
| classic SPL mint (82 B), e.g. wSOL | check not entered | check not entered |
| Token-2022 mint with extensions | refuses types 6, 12, 14, 26, 28 | also refuses 3 MintCloseAuthority, 4 ConfidentialTransferMint, 9 NonTransferable, 10 InterestBearingConfig, 16 ConfidentialTransferFeeConfig, 24 ConfidentialMintBurn, 25 ScaledUiAmount, any unknown type above 28, a malformed TLV tail, and a 355 B mint. `TransferFeeConfig` (1) stays allowed |

Nothing else in the module changes: `handleStartEpoch` (with `computeVirtBidsU64`), `handleSubmitBid`,
`handleSettleEpoch`, `handleClaimQuote` are byte-for-byte the 2e5f160 source.

**PR #49 (F7, StartEpoch bricking), not merged.** cac0572 does not touch that behaviour: a pot whose
`ceil(Q·r/1e6)` exceeds 2^62 − 1 is still rejected with 103 and that cfg still cannot start an epoch. For the live
cfgs the bound stays out of reach (largest live value 4,813,302; see `lean-devnet/2e5f160/README.md` section 3).

## 3. The live accounts (mainnet, read-only, slot 479,465,287)

`scripts/_lean-cac0572-mainnet-readonly.ts` → `proof/mainnet-readonly.{txt,json}`. 0 problems.

- The five programs run the 2e5f160 set (by code hash). `reward_module` has **33,800 B** of code space for the
  25,320 B ELF: fits, 8,480 B spare.
- The module owns 54 accounts, 8 of them reward cfgs. Every one: burnMode 1; target mint wSOL, owned by SPL Token,
  82 B; `cfg.targetTokProg` SPL Token; quote mint USDC (SPL Token, 82 B); quote vault, target escrow and burn sink
  are 165 B SPL Token accounts. No Token-2022 anywhere, no open epoch.
- So the changed check is not on any path a live cfg takes: it runs at init only, and for these mints not even there.

## 4. Client

- `src/lean/abi.ts`: `V2Rev` / `V2_REVS` gain `"cac0572"` (reward_module pinned, the other four = the 2e5f160
  entries); `V2_REV_CAPS.rewardInitTlvStrict` (true only at cac0572); `manifestV2Rev` knows `cac0572`.
  `V2_REV_LATEST` stays `"08abab6"`.
- `scripts/lean-v2-deploy.ts`, `scripts/_lean-42efdfa-devnet.ts`: build path for `V2_REV=cac0572`.
- `tests/lean/v2-42efdfa.test.ts`: the revision table and the cap.
- No builder, parser or keeper changes: nothing on the wire moves.

## 5. Devnet

`scripts/lean-cac0572-devnet.sh` on the round-7 mirror of `lean-devnet/42efdfa` (reward module `B4u6KbWv…`).
The mirror was first brought from c1edaff to the live set (adapter and reward → 2e5f160, `02-`, `03-`). Production
keepers and liquidator ran from before that until after the last step. `logs/NN-*.txt`, `keepers/`.

| step | result |
|---|---|
| ETH epoch #3 opened on 2e5f160 (`07-`): StartEpoch + SubmitBid `54Yohagu…` | pot $1.045873, `virtBids` 2,091,746 = client |
| **reward → cac0572** (`09-`), slot 531244324, keepers running | on-chain sha256 == the cac0572 build |
| ETH epoch #3 settled and claimed on cac0572 (`10-`): `4Kh5A14i…`, `knXc26HY…` | burn: escrow 2,091,746 → 0, dead sink +2,091,746 wSOL atoms, `totalTargetBurned` up by the same; paid $0.522936 = client; rate = client |
| BTC epoch #4, whole cycle on cac0572, cfg created by old code (`11-`, `12-`): `61X2xbsJ…`, `3s5xzHZ9…`, `5ssFoBv5…` | pot $2.523639, `virtBids` 5,047,278; burn +5,047,278 to the sink; paid $1.261819 = client |
| BTC epoch #5 opened on cac0572 (`13-`), **rollback reward → 2e5f160** (`15-`) slot 531244503, settled and claimed on 2e5f160 (`16-`): `4JE6t6e3…`, `3zZh3ekJ…` | burn +2,523,640; paid $0.630910 = client |
| watches (`08-` 200 s spanning the upgrade and the rollback, `14-` 180 s from cac0572 across the rollback) | BTC 14 / 13, ETH 16 / 15 oracle updates; mark never older than 85 slots; conservation 49 of 49 and 44 of 44 |
| snapshot diff (`06-`, `17-`, `18-`) | no account changed size or owner, none gone |
| **fresh deployment with `V2_REV=cac0572`** (`20-`, `manifest-v2-devnet.json`, reward module `DMG6ogvf…`): the round-7 runbook end to end, including InitReward for two wSOL cfgs under the new check | **35 ok, 0 failed** |

Keepers over the run: BTC 40 and ETH 30 Pyth pushes, 0 failed. Liquidator 143 ticks, 82 refresh transactions,
0 failed; no position was at risk, so no liquidation.

The mirror is left on the live mainnet set (2e5f160 adapter and reward module, the rest c1edaff = 2e5f160 ELFs),
keepers stopped.

Not run:
- InitReward with a Token-2022 target mint, accepted or refused. The new refusals were read from the source only;
  we have no Token-2022 cfg and do not plan one.
- The F7 rejection (unchanged; needs a $4.61 million pot).
- A liquidation, and a keeper restart under cac0572.
- The full `build-and-test.sh` for cac0572.

Devnet detail: the program-data account is cut to the ELF size on every deploy there, so the upgrade needed
`solana program extend` first (23,752 → 25,320 B; the script does it). Mainnet has the room already.

## 6. Mainnet step, if approved

One program: `reward_module` `FZvzefaXuLqXgZnWABdshXudXosZi1W8T4U1AEnmDRXV`, upgrade authority `A3Mu2nQd…`.
**No ExtendProgram** (33,800 B of code space, 25,320 B needed).

0. Upstream's head again: a commit touching `RewardModule.lean`, `Layout.lean` or the lean-svm pin needs a rebuild
   and compare.
1. `sha256sum /home/ubuntu/build-tree/cac0572/percolator-lean/build/reward_module.so` →
   `2adc384279c38235ad9b309cb73f709711f5f49ff4406c8f3e9b432a715828dd`.
2. `npx tsx scripts/_lean-cac0572-mainnet-readonly.ts`: stop on any problem.
3. `solana program deploy <reward_module.so> --program-id FZvzefaX… --upgrade-authority <key>`, keepers running
   (transient buffer about 0.18 SOL, refunded).
4. Verify the on-chain hash; in `lean-mainnet-v4.json` set `programs.reward_module` `sha256` + `len`. Set `commit`
   to `cac0572` only once this branch's client commit is on the production checkout (an unknown commit is read as
   `06b4f17`); until then leave it at `2e5f160`.
5. Rollback: the 2e5f160 `reward_module.so` (23,752 B) back; it fits.

## Files

- `scripts/lean-cac0572-devnet.sh` (same phases as `lean-2e5f160-devnet.sh`; `x reward-settle` now also checks the burn)
- `scripts/_lean-cac0572-mainnet-readonly.ts`
- `proof/`, `logs/`, `keepers/`, `snap-*.json`, `state-*.json`, `watch-*.json`, `reward-{BTC,ETH}.json`, `upgrades.json`, `manifest-v2-devnet.json`
