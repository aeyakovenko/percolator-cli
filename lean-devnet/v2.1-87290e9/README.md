# percolator-lean v2.1 (87290e9) — client update and devnet SMOKE (2026-12-05)

Upstream head `87290e9` ("v2.1: route 100% of trade fees to rewards (drop rewardBps)") replaces `74d0e1b` as the
client's `abi: "v2"` table. 74d0e1b was never deployed to mainnet; its devnet deployment (`../v2-74d0e1b/`) is kept as
history but is no longer readable by this client (Market was 368 B there). The r4 (e3e534d) tables and builders are
untouched (`tests/lean/fixtures/r4-golden.json` unchanged, golden test passes). Scope here is a smoke, not the full
proof list. Nothing was sent to mainnet.

## What changed 74d0e1b -> 87290e9 (verified against source)

Only `Percolator/Layout.lean`, `Program.lean` and `EwmaOracle.lean` changed outside the proofs.

| item | 74d0e1b | 87290e9 |
|---|---|---|
| Market size | 368 B | **360 B** |
| `MktOff.rewardBps` | 304 | removed |
| `rewardAccrued` / `rewardRecipient` / `fundingCfg` / `premiumEwma` | 312 / 320 / 352 / 360 | **304 / 312 / 344 / 352** |
| `creditTradeFee` | `floor(fee x rewardBps / 1e4)` -> `rewardAccrued`, rest -> `insurance` | **100% -> `rewardAccrued`** (`Dex.totalRewards`); insurance gets no trade fee |
| CreateMarket data | 81 B; + `rewardBps`@81 + `rewardRecipient`@89 = 121 B; + `fundingCfg`@121 = 129 B | 81 B; + `rewardRecipient`@81 = **113 B**; + `fundingCfg`@113 = **121 B** |
| recipient rule | non-zero iff `rewardBps > 0` | **`tradeFeeBps > 0` requires `ix.len >= 113` and a non-zero recipient** (103 otherwise); stored whenever `ix.len >= 113` |
| `checkFundingCfg` budget | `floor(tradeFeeBps x rewardBps / 1e4) x 72000` | **`tradeFeeBps x 72000`**, `tradeFeeBps > 0` required |
| Dex (128 B), adapter cfg (312 B), OracleAmm ctx (1,712 B), RewardCfg, Portfolio, PercolatorVault | | unchanged (their sources did not change; they read `MktOff` fields below 304 or by name) |

Funding consequence: at tradeFee 2 / maxMove 100 / maxFund 100 the budget is 144000, so decay **1440** (the r4 value)
is accepted exactly at the boundary and 1441 is rejected. The runbook now uses 100 / 500 / 100 / 1440 (was 720).

## Build

- `/home/ubuntu/build-tree/v2.1-87290e9/percolator-lean` (fresh clone at 87290e9) with sibling `lean-svm` at
  **8e4d3f1** (lean-svm main; the 2ce8b6e clone used for 74d0e1b was not reused — the build script pins no revision).
  Lean v4.36.0. Repo script `scripts/build-and-test.sh`, unmodified: exit 0, HygieneCheck "3116 theorems", all 17
  LiteSVM suites passed.
- All 8 production ELFs equal the `V2_*_ELF_SHA256` constants in `Percolator/Verify/MainnetFacts.lean` at 87290e9:

| binary | size | sha256 |
|---|---|---|
| `percolator.so` | 100536 | `b259fb8ca9cc351aa3d643dc1a463f5bc5db8e7ee2597f0eacf70694ba587d2a` |
| `oracle_adapter.so` | 18656 | `c92e7b41b1a5d19576d001c5d51add6903114b381ec40c014624ddec0b69bd53` |
| `reward_module.so` | 21856 | `a3e99306d9138c2bb5a1a316f7eea51234195470d91bbd106431016e19cf046c` |
| `oracle_amm_matcher.so` | 23672 | `c5fd347caa6b355b0064530b42ec6816b23b654ce9c5eb0274d7e8c2aaaf607a` |
| `percolator_vault.so` | 29640 | `d20eb9eebea95bd53658def520e5ecee37e67e05dc8868e629494b32e7d88192` |
| `ewma_oracle.so` | 21984 | `8cfbb9e79f015f03df742b68863f1533d179851a46b4c4a6417fea8387ed3be2` |
| `limit_matcher.so` | 14832 | `96a8c70f133030a4ee7c1d9fd7447bbe2e1355088d541fe63ce65e17e0bde058` |
| `matcher.so` | 6416 | `ca9ca4fe52ceddffc538b23f62b3eb21a534c7437d520d8a6672795f93db069e` (unchanged) |

## Devnet smoke (`proof/`)

Fresh program ids (keys in `~/.config/solana/lean-v2.1-devnet/`, on-chain sha256 == the build):
percolator `5g96Db1giSUsiPP4pw7QSQ4jn9t5S79EyTcApGEeP4Y1`, oracle_adapter `6VZkGt7k8FascQvFUSe2jihazM79imeEVxKqFNAtyHSB`,
reward_module `6wi4i9uDqxoD7VAg3w64xCL6qNhYycEwu8gtcKGHaT1K`, oracle_amm_matcher `DbuCVsA5HLPU3XZEN9kLz1RepBN6HAKBcs9wfyAg4Dup`.
DEX `4UtY8TZH2nNJPoEHyJhYFs9xAEW4DnZ2vaFEQb4aH4tX`. All signatures are in `manifest-v2-devnet.json`.

| file | what | result |
|---|---|---|
| `1-devnet-deploy.txt` | `scripts/lean-v2-deploy.ts --devnet`: 4 programs, InitDex, BTC + ETH markets (360 B, Pyth adapter PDA as oracleAuth from birth, rewardRecipient = reward-module auth PDA, funding 100/500/100/1440), reward cfgs, first Pyth cranks, ownerless OracleAmm ctx + LP, prizes, insurance, liquidator portfolios | 25 ok, 0 failed |
| `2-devnet-smoke-run.txt` | `scripts/_lean-v2-smoke-devnet.ts` | 40 ok, 0 failed |
| `3-liquidator-keeper-once.txt` | production keeper `--live --once` on the v2 manifest (called by the smoke) | 1 mode-1 takeover, on-chain event == prediction |
| `4-keepers-on-v2-manifest.txt` | crank cron script, quote keeper (dry), liquidator (dry), reward bidder (dry), oi monitor on the new manifest | all run |
| `5-devnet-smoke-exit.txt` | `--exit` | 11 ok, 0 failed |
| `6-mainnet-dry.txt` | `scripts/lean-v2-deploy.ts` DRY (mainnet plan, reads only) | 10 ok, 0 failed |
| `7-r4-mainnet-readonly-check.txt` | oi monitor + liquidator `--dry --once` on the LIVE `lean-mainnet-r4.json` (read only) | r4 state read correctly (abi r4); the one "AccountNotFound" refresh simulation is the unfunded mainnet liquidator key, same as before the change |

What it shows:

1. **Dual-ABI read**: the r4 devnet mirror (208 / 416 / 352 / 1,744 B) and the v2.1 deployment (128 / 360 / 312 / 1,712 B)
   parsed in one process, each with its own conservation identity.
2. **Pyth cranks** through the v2 adapter on BTC and ETH.
3. **AMM trade, 100% of the fee -> reward pot**: taker bought 200 (0.0002 BTC) from the AMM LP; trade fee 3,612 atoms ->
   `Market.rewardAccrued` +3,612, `Market.insurance` unchanged (20,000,000 -> 20,000,000), Dex `F +3612, I +0, C -3612,
   R +0`, V unchanged (`tnH5o2RyV1oG374f39GSg6pzv9MFQkMmWZtLzYF6ZsiN1c9NFBUKdcRParQjk2V8jQfZm6qER6tXGLVJWeyyhw5`).
4. **Insurance deposit + withdraw** on the market with open interest: $5 in, withdrawal inside the cooldown simulates 118,
   after the cooldown it succeeds, wallet net 0 atoms.
5. **Simulations**: removed ops answer 123; `minMm = 0` answers 103; **CreateMarket with tradeFeeBps 2 and no recipient
   answers 103** (both the 81 B form and a zero recipient); controls (81 B at tradeFeeBps 0, 113 B with a recipient) pass.
6. **Mode-1 liquidation**: on an operator-oracle test market (113 B CreateMarket form) a solvent under-margined long
   (eq $4.98 < MM $5.694): mode 0 simulates 103, the keeper took it over in mode 1, liqFee $0.4745, adl / oi unchanged
   (`3vNxNTWmWtxTpcdsDWU5MvM6d73646ryAjNZms4YWsBcbNrHMpbDY5zRdX3w7TLZ9gbHf4cgXSZxxwYvc1FqCg2`).
7. **Clean exit**: all positions closed, all collateral and both insurance receipts withdrawn, the test market's reward
   pot claimed by its recipient. `C == 0`, `I == 0`, vault `$0.003613` = BTC reward pot 3,612 atoms (claimable only by the
   reward module, below its 1 USDC minimum batch) + 1 atom residual dust. The LP-less test market ended with insurance 0
   (at 74d0e1b it kept the orphaned insurance half of its fees).

## Client changes

- `src/lean/abi.ts`: `LEAN_ABI.v2` = 87290e9 (Market 360 B, shifted offsets, `rewardBps` offset optional / absent on v2),
  caps `fundingBudget: "fullFee"` and new `feeRouting: "allToReward"`, `V2_CODE` hashes, `fundingCfgProblem` v2 branch.
- `src/lean/parsers.ts`: `parseMarket(...).rewardBps` is reported as 10000 on v2 (no stored field; 100% goes to the pot).
- `src/lean/instructions.ts`: `MarketParamsV2` has no `rewardBps`; `createMarketV2` emits 81 / 113 / 121 B, refuses
  `tradeFeeBps > 0` without a non-zero `rewardRecipient`, and throws if a `rewardBps` is still passed.
- OracleAmm revision id `"74d0e1b"` renamed to `"87290e9"` (new ELF hash, same quoting, same ctx layout).
- `scripts/lean-v2-deploy.ts`, `scripts/_lean-v2-smoke-devnet.ts`, `scripts/lean-v2-devnet-keepers-check.sh`: no
  `rewardBps`, funding decay 1440, default build dir / manifest / devnet key dir moved to the v2.1 names.
- `tests/lean/abi-v2.test.ts` + re-captured `tests/lean/fixtures/v2-devnet.json` (real 87290e9 account bytes).
