# percolator-lean v2 (74d0e1b) — devnet SMOKE of the dual-ABI client (2026-12-05)

Scope: a quick smoke, not the full proof list of `../ASSESSMENT.md` (the user reduced the scope to "just smoke on
devnet"). Nothing was sent to mainnet. All transactions below are on devnet.

## What ran

| file | what | result |
|---|---|---|
| `1-devnet-deploy.txt` | `scripts/lean-v2-deploy.ts --devnet`: 4 programs to NEW ids, InitDex, BTC + ETH markets with the Pyth adapter PDA as oracleAuth from birth, reward cfgs, first real-Pyth cranks, ownerless Pyth-fed OracleAmm ctx + LP, 3 prize portfolios, 2 insurance receipts, 2 liquidator takeover portfolios | 24 ok, 0 failed |
| `2-devnet-smoke-run.txt` | `scripts/_lean-v2-smoke-devnet.ts` (run phase) | 36 ok, 0 failed |
| `3-liquidator-keeper-once.txt` | the production keeper `scripts/_lean-liquidator.ts --live --once` on the v2 manifest (called by the smoke) | 1 mode-1 takeover, prediction MATCH |
| `4-keepers-on-v2-manifest.txt` | `scripts/lean-v2-devnet-keepers-check.sh`: crank cron script (real Pyth pushes), quote keeper (dry), liquidator (dry), reward bidder (dry), oi monitor | all run on the v2 manifest |
| `5a-…first-pass.txt`, `5b-…final.txt` | `scripts/_lean-v2-smoke-devnet.ts --exit` | 5a: 10 ok, 1 failed (my expectation, see "Finding"); 5b: 11 ok, 0 failed |
| `6-mainnet-dry.txt` | `scripts/lean-v2-deploy.ts` (DRY, the mainnet plan; reads only) | 9 ok, 0 failed |
| `7-r4-mainnet-readonly-check.txt` | `scripts/lean-v2-r4-readcheck.sh`: oi monitor + liquidator `--dry --once` on the LIVE `lean-mainnet-r4.json` with the ported client (read only) | r4 state read correctly (abi r4) |
| `8a-…aborted.txt`, `8b-…resumed.txt`, `8c-…exit.txt` | a SECOND devnet deployment (same programs, new DEX `G6k3WB4Svbs8KSvcYaxavTo3jCSAQbJxUQERRER4VD2o`) with the final step order (insurance deposit right after `CreateMarket`): stopped on purpose after the BTC market transaction (`V2_TEST_ABORT_AFTER`), run again, then exited | resume continued the SAME market (BTC id 1, ETH id 2), 24 ok; exit 9 ok with the vault at exactly $0.000000 |
| `../manifest-v2-devnet.json` | the devnet deployment (`abi: "v2"`), every signature under `signatures` and `smoke.signatures` | |
| `manifest-v2-devnet-liquidator.json` | the same manifest plus the test market, as given to the liquidator keeper | |

Devnet program ids (on-chain sha256 == the 74d0e1b build == upstream `MainnetFacts.lean` constants):
percolator `DZar8729DMifFa5R7NPs5qjtUs2GfvHc72mmTmANbDNJ`, oracle_adapter `FJutS1ugYJwezYqWnBUv2rvQzdv17euW8oNNpeQKRjqW`,
reward_module `CvAUfDE4goJFRN66mvB8ywXKESyfWUURUz9sZZjcnTiq`, oracle_amm_matcher `GgqovpUo4Jsq6X3whrUMouqt3cMG7hrXdJ7MoX2RJHHq`.
DEX `8SDXaD2EdjtqtGmb1PEsCQjkpC8mYSBJPZXtGFUQQ2r`.

## What the smoke shows

1. **Dual-ABI read in one process.** The r4 devnet mirror (e3e534d programs: Dex 208 B, Market 416 B with
   `maxFrontBps 10000`, adapter cfg 352 B, ctx 1,744 B) and the v2 deployment (128 / 368 / 312 / 1,712 B) are parsed by the
   same client, each with its own conservation identity (r4 `V = C + I + R + S + F`, v2 `V = C + I + R + F`).
2. **Pyth crank through the v2 adapter** on BTC and ETH (the mark equals the cross-checked Pyth price).
3. **AMM trade + S2 fee split.** Taker bought 200 (0.0002 BTC) from the AMM LP: trade fee 3,564 atoms =
   `rewardAccrued` +1,782 + insurance +1,782, nothing to the DEX
   (`45HnaM3XmQ4AWLSyLmJEDkvvCWm6Z1qh2SeZ1D1UK6UgUERmdpKz7uHcrqFmHirkzxrD1eEoYD1UFzFFYRnvyUxJ`).
4. **Insurance round trip on the market with open interest.** $5 deposited to a fresh receipt; a withdrawal inside the
   cooldown simulates 118; after the cooldown the withdrawal succeeds with `adl == ADL_ONE`; wallet net -1 atom
   (`33ZUv4kw…` / `4udFjcVP…`).
5. **Removed ops answer 123** (core 1, 3, 20; adapter 2; OracleAmm 1, 3) and **`minMm = 0` answers 103** (simulations).
6. **S1(a).** On an operator-oracle test market a long leg was walked to eq $4.98 < MM $5.694 (solvent). `Liquidate`
   mode 0 simulates **103**. The keeper took it over in **mode 1** into the long-side liquidator portfolio
   (`2BdzGpE35qeRwSTeu94T2z9nVoqEqRZ3jkB6BWbUtZi1PLEWpP1bSu9xV5pzxnM1h3rrrT3mXSKwii33Pc1godCa`): liqFee $0.4745, on-chain
   event == the client's prediction, market adl / oi / rawBasis unchanged, `deficitMode 0`.
7. **Exit.** Every position closed, all collateral and both insurance receipts withdrawn: `C == 0`, no open interest,
   `V == SPL == $0.021783` = BTC reward pot 1,782 atoms (claimable only by the reward module, below its 1 USDC minimum
   batch) + 20,000 atoms of LP-less insurance on the test market + 1 atom of residual dust.

## Finding (v2 semantics, not a client problem)

The insurance half of the trade fees of a market that has **no insurance LP** has no owner. On the test market
$0.02 stayed in `Market.insurance` with `totalInsShares == 0`; a later first LP deposit ($1) and full withdrawal did not
receive it (wallet delta 0, observed). Source reading (74d0e1b `Program.lean`, not otherwise tested here):

- `handleDepositInsurance`: when `totalInsShares == 0` and the pool already holds value, the first deposit mints that
  value as **unowned dead shares** ("the first LP depositor captures 0 donated funds"). From then on
  `totalInsShares > 0` for good, and the dead shares keep taking their pro-rata part of later fee income.
- `sweepResolvedDust`: insurance is moved to the reward pot only when the market is RESOLVED **and**
  `totalInsShares == 0`. After a first deposit that condition can never hold again, so the pre-deposit fee income is
  locked for the life of the market.

Consequence for the runbook: our insurance deposit is now sent in the transaction right after `CreateMarket`
(`scripts/lean-v2-deploy.ts` step 3), so that nobody can trade on a market of ours while it has no LP. For the program
author: a market that never gets an LP pays that half of its fees to the reward pot at resolve; one whose first LP
arrives late locks it.

## Notes

- `1-devnet-deploy.txt` was produced before two changes to the deploy script that came out of a review: the insurance
  deposit moved from step 5 to step 3, and step 3 became resumable (the reward-cfg key is persisted before
  `CreateMarket` is sent). The second deployment (`8a` to `8c`) ran the final script.
- Program-data accounts hold exactly the ELF length (no 2x allocation), so the DRY rent figure (0.844 SOL for the four
  programs) stands.
- The mainnet liquidator key holds 0 SOL and has no USDC account (`7-…` shows its simulations fail `AccountNotFound`).
  That was already so before this work; the DRY output now flags it. On v2 that keeper is what stops a solvent
  under-margined leg from running into bankruptcy.
- `scripts/_lean-r4-crank.ts` still loads `ORACLE_KEYPAIR` (default: the r4 operator oracle key file) and adds it as a
  signer of the adapter crank even on a v2 manifest, where no operator key exists. It is harmless (an extra signature)
  but the file has to exist.
- Takeover sizing: a liquidator portfolio with $X can take over about $10 X of notional (IM 10%). Taken-over inventory
  is not unwound automatically.

## Not done (out of the reduced scope)

From the proof list in `../ASSESSMENT.md`: item 2 (pinned r4 mirror unwind), 3 (in-place negative control), 5's
bankruptcy half (mode-0 ADL, 118, heal), 6 (dust bleed timing), 7 (wind-down fallback), 8's funding accept / reject
table on chain (covered by unit tests of the client guard only; the deployed markets do use funding 100/500/100/720 with
rewardBps 5000, accepted), 9's live reward epoch (the bidder ran dry: pots are below the 1 USDC minimum batch) and a
keeper soak. The reward module ABI is unchanged by source diff (`RewardModule.lean` identical); its cfg was created
and read on v2, but no epoch was run.
