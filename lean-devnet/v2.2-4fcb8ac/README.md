# percolator-lean v2.2 (4fcb8ac) — client update and devnet SMOKE (2026-12-05)

Upstream head `4fcb8ac` ("v2.2: bounded insurance fronting, audit items 1/2/4/5, constructive InitDex genesis,
scenario-format promises") replaces `87290e9` (v2.1) as the client's `abi: "v2"` table. Neither was ever deployed to
mainnet. The v2.1 devnet deployment (`../v2.1-87290e9/`) is history: its Market accounts (360 B) are no longer readable
by this client. The r4 (e3e534d) tables and builders are untouched (`tests/lean/fixtures/r4-golden.json` unchanged, golden
test passes). Scope is a smoke. Nothing was sent to mainnet.

## What changed 87290e9 -> 4fcb8ac (verified against source)

Outside `Percolator/Verify/` (proofs), the README / INVARIANTS and the LiteSVM runner, **only `Layout.lean` (+6 / -4)
and `Program.lean` (+77 / -17) changed**, and all of it is fronting:

| item | 87290e9 | 4fcb8ac |
|---|---|---|
| Market size | 360 B | **368 B** |
| `MktOff.maxFrontBps` | — (pad bytes 6..7) | **u16 @6** (immutable, 0..10000) |
| `MktOff.insFronted` | — | **u64 @360** (appended; every other offset is unchanged) |
| CreateMarket data | 81 / 113 / 121 B | same, **+ `maxFrontBps` u16 @121 = 123 B** (optional; default 0; `> 10000` -> 103). There is **no `maxInsDrawBps`** |
| `realizeWinnerPnl` | R_m only | R_m >= P+ pays from R_m; else, if the market is ACTIVE, `adlLong == adlShort == ADL_ONE`, `maxFrontBps > 0`, not within 150 slots of `lastRampSlot`, and `R_m + availIns >= P+` (ALL winners covered): pay `min(posPnl, R_m)` from R_m and the rest from insurance (`I_m -= x`, `insFronted += x`). `availIns = min(I_m, max(0, floor((I_m + insFronted) * maxFrontBps / 1e4) - insFronted))` |
| `creditMarketFromLoser` | all to R_m | **repays `insFronted` into I_m first**, the remainder to R_m |
| `writeOffShortfall` | latch `deficitMode`, return the bad debt | **unchanged — nothing is written off at a bankruptcy**; the unpaid front stays in `insFronted` |
| `lastRampSlot` stamp in a settlement | on bad debt | unchanged: on bad debt only (NOT on a repay, unlike e3e534d) |
| `sweepResolvedDust` (ResolveMarket / ClaimResolved) | — | **zeroes `insFronted`** once the market is RESOLVED and `totalPosPnl == 0` — the only write-off |
| DepositInsurance (LP form) / WithdrawInsurance / TombstoneMarket | — | **require `insFronted == 0`, else 119 `nonzeroState`** (any status, empty market or not); a donation (`donate = 1`) is not gated |

Unchanged byte for byte (so the earlier findings stay open): `handleInitDex` ("constructive genesis" is a proof,
`Promises.initDex_establishes_chainGlobalInv`), `creditTradeFee` (100% of the trade fee -> `rewardAccrued`),
`checkFundingCfg` (budget `tradeFeeBps x 72000`), the `rewardRecipient` rule (any non-zero key), the first-deposit
share pricing of pre-LP insurance, Dex (128 B), adapter cfg (312 B), OracleAmm ctx (1,712 B), RewardCfg, Portfolio.
"Audit items 1/2/4/5" are items of a PROOF audit (byte-linked settle records, trade capital bounds, constructive
genesis, per-user 1-ULP ADL bounds) — they are not the numbered findings of `/tmp/bugs.md` and change no handler.

This is NOT the e3e534d (r4) fronting: r4 writes the unpaid front off inside the bankrupt settlement (and only the rest is
ADL shortfall) and stamps the ramp on every repay; v2.2 does neither. The client keys that on `caps.frontLoss`
(`"atBankruptcy"` r4 / `"atResolve"` v2).

## Build

- `/home/ubuntu/build-tree/v2.2-4fcb8ac/percolator-lean` (fresh clone at 4fcb8ac), sibling `lean-svm`, Lean v4.36.0.
- **lean-svm 8e4d3f1 (the revision that reproduced 87290e9) does NOT build 4fcb8ac**: the proofs import
  `LeanSVM.Verify.HandlerFootprint` / `ProgramTrace`, which only exist at **03d9f4f** (lean-svm main; the revision the
  upstream README names). Failed log: `build-percolator-leansvm-8e4d3f1-FAILED.log`. The build script still pins nothing.
- With **lean-svm 03d9f4f** all 8 production ELFs equal the `V2_*_ELF_SHA256` constants in
  `Percolator/Verify/MainnetFacts.lean` at 4fcb8ac:

| binary | size | sha256 |
|---|---|---|
| `percolator.so` | 102904 | `38e545d5a4735aae410e2f481d866fff2824483d0fb35f1c77df17d69cc35096` |
| `oracle_adapter.so` | 18656 | `b5128cc9823e791c73f6991f05fa91d515f9b7b295544f7c9d0355ae4d1100de` |
| `reward_module.so` | 21856 | `31be16fdd2a0af4e4781b5518403440556ac83f45c47cc97762cab80b34b7e3d` |
| `oracle_amm_matcher.so` | 23672 | `98f73507a0fae358eb8676c8d4784cbcacdf2b34ebcec516df69b50e32a3cf77` |
| `percolator_vault.so` | 29640 | `65da374f1ccdc33a5937b13d9697b6c211289d9d746135a310e1d8a9956fd956` |
| `ewma_oracle.so` | 21984 | `b50a1feac92b3f7c849222945526d4c37ad95f8788646972ca2fd5eb1d34dc3e` |
| `limit_matcher.so` | 14832 | `c53875352ae7e39c9c43787af122b59bb695b7290fdb25ef6ddee29325a7a0e5` |
| `matcher.so` | 6416 | `ca9ca4fe52ceddffc538b23f62b3eb21a534c7437d520d8a6672795f93db069e` (unchanged) |

  (adapter / reward / matcher / vault sources did not change; their ELFs still differ from 87290e9 — Market size
  constant and / or the other lean-svm revision; not bisected.)
- Repo script `scripts/build-and-test.sh`, unmodified, with lean-svm 03d9f4f: **exit 0**, HygieneCheck "3166 theorems"
  (+ the three record-linkage audits), "ALL 17 ... SUITES PASSED 100%" (log: `build-tree/v2.2-4fcb8ac/build-percolator.log`).
- The devnet programs were deployed from `build-tree/v2.2-4fcb8ac/elf-early/` (the same eight `lean-svm build ... --certify`
  commands, run while the proofs were still compiling); `build/*.so` of the finished script run are byte-identical
  (sha256 compared). `6-mainnet-dry.txt` was produced with the runbook's default `build/` directory.

## Devnet smoke (`proof/`)

Fresh program ids (keys in `~/.config/solana/lean-v2.2-devnet/`, on-chain sha256 == the build):
percolator `A43sWSo6ZaUiJr5ZemJPXhYnYqQ6qdE5aPSts3k57DHX`, oracle_adapter `8GiPeKzw98QaBHjDzTWZWdYuzk9WgfN6PSxTbpMmswbn`,
reward_module `92Q8W2tUoRuQoMKh1UxRaK13WgB91hMCpFr9SfRan7Pn`, oracle_amm_matcher `47QDhXkiSHgeuKp6Ps7cCREQypz2jdLbZ8mq3nYXWbK1`.
DEX `DcdyuEc1g5uY5KS4Jh925HJ9QoCxatJBopTYi8PU33gX`. All signatures are in `manifest-v2-devnet.json`.

| file | what | result |
|---|---|---|
| `1-devnet-deploy.txt` | `scripts/lean-v2-deploy.ts --devnet`: 4 programs, InitDex, BTC + ETH markets (368 B, **123 B CreateMarket, maxFrontBps 10000**, Pyth adapter PDA as oracleAuth from birth, rewardRecipient = reward-module auth PDA, funding 100/500/100/1440), reward cfgs, first Pyth cranks, ownerless OracleAmm ctx + LP, prizes, insurance, liquidator portfolios | 25 ok, 0 failed |
| `2-devnet-smoke-run.txt` | `scripts/_lean-v2-smoke-devnet.ts` | 60 ok, 0 failed |
| `3-liquidator-keeper-once.txt` | production keeper `--live --once` on the v2 manifest (called by the smoke) | 1 mode-1 takeover, on-chain event == prediction |
| `4-keepers-on-v2-manifest.txt` | crank cron script (real Pyth push, BTC + ETH), quote keeper (dry), liquidator (dry), reward bidder (dry), oi monitor on the new manifest | all run |
| `5-devnet-smoke-exit.txt` | `--exit` | 13 ok, 0 failed |
| `6-mainnet-dry.txt` | `scripts/lean-v2-deploy.ts` DRY (mainnet plan, reads only) | 10 ok, 0 failed |
| `7-r4-mainnet-readonly-check.txt` | oi monitor + liquidator `--dry --once` on the LIVE `lean-mainnet-r4.json` (read only) | r4 state read correctly (abi r4); the one "AccountNotFound" refresh simulation is the unfunded mainnet liquidator key, as before |

What it shows:

1. **Dual-ABI read**: the r4 devnet mirror (208 / 416 / 352 / 1,744 B) and the v2.2 deployment (128 / 368 / 312 / 1,712 B)
   parsed in one process, each with its own conservation identity.
2. **Pyth cranks** through the v2 adapter on BTC and ETH.
3. **AMM trade, fee routing unchanged**: taker bought 200 from the AMM LP; trade fee 3,468 atoms -> `rewardAccrued`
   +3,468, insurance unchanged, Dex `F +3468, I +0, C -3468` (`4LGgNmqTtba7vxK2482zxc1XePwy8XAG63M4Y5hw6WA2KpxkygaRadEVAnzVnvE8TpQdn8JuCBcrSdXV1hyNnN8d`).
4. **Insurance deposit + withdraw** on the BTC market with open interest: $5 in, 118 inside the cooldown, out after it,
   wallet net 0 atoms.
5. **Simulations**: removed ops 123; `minMm = 0` 103; tradeFeeBps > 0 without a recipient 103; **`maxFrontBps = 10001`
   103**; the 123 B form with funding off (zero fundingCfg slot) is accepted.
6. **Mode-1 liquidation by our keeper** on an operator-oracle market created with the 113 B form (maxFrontBps 0): solvent
   under-margined long (eq $4.98 < MM $5.694), mode 0 simulates 103, keeper took it over, liqFee $0.4745, adl / oi
   unchanged (`5YHSfdw3ZHsvbU4WXJe3ZRXrysJmV2d5MtDGEnabbSnWsffoouMcB9qrpZiDA91ihmQhecbQZ6i3gciYh2FjSHZ1`).
7. **Fronting** on an operator-oracle market `v5G98oKZZ51C2w5wJKH9A92LXsZ1Hu6LjEWYNNqbMdK` (maxFrontBps 10000, our
   insurance LP $20, winner long 1.0 / loser short 1.0 opened at $100; every step predicted by the client's settlement
   simulation and equal on chain). NOT exercised on chain: the 150-slot fronting pause after a saturated oracle ramp
   (`lastRampSlot` stayed 0 until the bankruptcy stamped it; the smoke's oracle walk stays below the ramp threshold) and
   a `maxFrontBps` below 10000 — both are covered by unit tests of the simulation only:

| step | insurance | insFronted | note |
|---|---|---|---|
| start | $20.00 | 0 | |
| **A** mark $103, winner refreshed first (`34UviaZ5…`) | **$17.00** | **$3.00** | winner capital +$3.00 paid from insurance; LP WithdrawInsurance / DepositInsurance simulate **119**, a donation is accepted |
| A loser refreshed (`3vmhN8Xo…`) | $20.00 | 0 | repaid in full; `lastRampSlot` not stamped |
| **B** mark $113: loser (capital $7.98) is bankrupt, RefreshLeg simulates 107; winner refreshed first (`4NRcntjZ…`) | **$10.00** | **$10.00** | |
| B Liquidate mode 0 on the loser (`3eUazSNz…`) | **$17.98** | **$2.02** | he repays his last $7.98; bad debt $2.02 = ADL shortfall; `deficitMode 1`, ramp stamped, the winner's leg is ADL-closed (oi 0/0). **Nothing is written off**: LP ops still 119 |
| B ClearDeadLeg on the winner (`62HaFUxz…`) | $17.98 | $2.02 | market EMPTY and ACTIVE with a fresh oracle — LP withdraw still **119** |
| **C** oracle left stale (> 400 slots), StartWindDown (`bwCUVf5E…`), ResolveMarket (`5DJ7ggZb…`) | $17.98 | **0** | zeroed by `sweepResolvedDust`: this is the write-off (LP ops were 119 in WINDDOWN too) |
| C LP WithdrawInsurance (`3vLjAaxN…`) | 0 | 0 | **LP put in $20.00, got $17.98: insurance LOST $2.02** (the bankrupt loser's bad debt, kept by the winner, whose portfolio left with $27.98 of a $15 deposit) |

8. **Clean exit**: all positions closed, all collateral and insurance receipts withdrawn. `C == 0`, `I == 0`, every
   `insFronted == 0`, vault `$0.003469` = BTC reward pot 3,468 atoms (reward module only, below its 1 USDC minimum
   batch) + 1 atom residual dust.

## Client changes

- `src/lean/abi.ts`: `LEAN_ABI.v2` = 4fcb8ac (Market 368 B, `maxFrontBps: 6`, `insFronted: 360`), `caps.fronting = true`,
  new `caps.frontLoss` (`"atBankruptcy"` r4 / `"atResolve"` v2), `V2_CODE` hashes, the fronting semantics in the header.
- `src/lean/instructions.ts`: `MarketParamsV2.maxFrontBps` (0..10000); `createMarketV2` emits 123 B only when it is > 0
  (81 / 113 / 121 B forms byte-identical otherwise) and refuses `maxInsDrawBps`; `marketParamsV2Problem` checks the cap.
- `src/lean/liquidator.ts`: `simSettleLeg` loser path keyed on `caps.frontLoss` (v2: no write-off, shortfall = whole bad
  debt, ramp stamp on bad debt only; new `SettleResult.frontUnpaid`); the repay cooldown of `planTick` applies to r4
  only. The winner path (`simRealizeWinner`) already matched 4fcb8ac line for line.
- OracleAmm revision id `"87290e9"` renamed to `"4fcb8ac"` (new ELF hash, same quoting, same ctx layout).
- `scripts/lean-v2-deploy.ts`: `MAX_FRONT_BPS` (default **10000 = the program's maximum**, i.e. the whole insurance of a
  market is frontable; `MAX_FRONT_BPS=0` gives the v2.1 behaviour), verify step checks `maxFrontBps` / `insFronted == 0`,
  manifest gets a `fronting` block. `scripts/_lean-v2-smoke-devnet.ts`: section 6 (fronting rounds A / B / C).
- `src/lean/prize-monitor.ts` (the bounty / oi monitor): a market line gets ` fronted=$X` and the change key a `+f<cents>`
  part WHILE `insFronted > 0`, so a drop of `ins=` caused by a front can be told from a theft. Nothing changes while it
  is 0 (every r4 line and key is as before). The alert logic itself was not changed: with `maxFrontBps 10000` on
  mainnet every front / repay will print a CHANGE line.
- Tests: `tests/lean/abi-v2.test.ts` (layout, 123 B builder, v2-vs-r4 loser path, cap arithmetic), re-captured
  `tests/lean/fixtures/v2-devnet.json` (real 4fcb8ac bytes incl. a market with an UNPAID front), `liquidator.test.ts`
  (no cooldown on v2), a monitor case on the real fronted market. `npm run test:unit` 247 / 247, `typecheck`,
  `typecheck:tests` clean.

## Mainnet DRY plan (`proof/6-mainnet-dry.txt`; nothing sent)

Same steps as devnet on NEW program ids (`CONFIRM_MAINNET=yes npx tsx scripts/lean-v2-deploy.ts --live`):
SOL ~1.80 available (program rent 0.856 kept + 0.856 transient buffers refunded + account rent 0.066 + fees ~0.02;
~0.94 spent / locked; funder holds 15.25). USDC $7,142 (5 prizes x $1,388.40 = $6,942 + 2 liquidator takeover
portfolios x $100); the funder holds $33.98 — the round-4 prizes are still on the old DEX. The mainnet liquidator key
holds 0 SOL (fund ~0.3). Markets get `maxFrontBps 10000`: both insurance prizes become fully frontable.

## Program findings (4fcb8ac)

Shown on devnet above: the front, the repay, the $2.02 unpaid front, the 119 gates (fronted, after the bankruptcy, on
the empty ACTIVE market, in WINDDOWN) and the write-off at resolve. Everything else below is read from source only.

1. **An unpaid front pins the market's insurance LPs; only later losers or a resolve release it.** After a bankrupt
   loser, `insFronted > 0` stays. LP DepositInsurance / WithdrawInsurance fail 119 on any status. From source: no
   instruction repays `insFronted` directly (a donation raises `insurance`, not `insFronted`); StartWindDown needs
   oracle age > `maxStaleness`, so on a market whose oracle anybody can crank (the Pyth adapter) the market stays ACTIVE
   for as long as anybody keeps cranking it, and the remaining insurance (here $17.98 of $20) stays locked until later
   losers on that market have paid the unpaid amount. The gate is `insFronted == 0`, so by source any unpaid amount,
   down to 1 atom, has this effect (not tried on chain).
2. **Who bears the loss is decided late.** The front is not written off at the bankruptcy (upstream documents the
   resolve-time write-off in its README / INVARIANTS). From source: in a market that keeps trading, later losers refill
   insurance ahead of R_m (`creditMarketFromLoser`), so the hole moves to that market's later winners (pending, or
   pro-rata in deficit mode); insurance loses for good only if the market resolves with the front unpaid (shown). The
   bounty property "insurance can be lost" therefore reads: the winner keeps the fronted cash (up to `maxFrontBps` of
   the insurance, all-winners coverage required) when its loser goes bankrupt before anybody refreshes it or takes it
   over — which is what the liquidator keeper (mode-1 takeover of solvent legs, loser refreshes) is there to prevent.
3. Still open from v2.1 (code unchanged): `rewardRecipient` is any non-zero key (a creator can name itself and take
   100% of the fees, which also makes the funding guard's "irrecoverable" budget recoverable); pre-LP insurance is
   priced as dead shares by the first deposit (only donations / dust reach an LP-less market now);
   `MainnetFacts.lean` `MAINNET_*_ELF_SHA256` alias the V2 hashes while mainnet runs e3e534d; `build-and-test.sh` pins
   no lean-svm revision (8e4d3f1 no longer builds the proofs; the README names 03d9f4f).
