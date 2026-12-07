# percolator-lean 06b4f17 — client port, round-5 parameters, devnet smoke and rehearsal (2026-12-07)

Upstream head `06b4f17` ("Slim core (21 ops, external funding hook), close §2 proof gaps (5,182 theorems), pin
lean-svm, fix #24") replaces `dcf6996` as the client's `abi: "v2"` table. Nothing was sent to mainnet; the running r4
keepers were not touched. The r4 (e3e534d) tables, builders and parser output are unchanged
(`tests/lean/fixtures/r4-golden.json` untouched, golden test passes). Program source read and built in
`/home/ubuntu/build-tree/06b4f17/`, unmodified.

## Verdict

**READY for the round-5 launch at these parameters**, with the points under "To know before `--live`" (two of them are operational: fund the liquidator key, and the USDC shortfall of ~$28).

| | value | measured on devnet at 06b4f17 |
|---|---|---|
| IM / MM / liqFee | 2000 / 1000 / 50 bps | the liquidation fee is now FLAT: a takeover pays 50 bps of what it closes (slice of $394: $1.97; dcf6996 charged the deficit, $0.32) |
| maxMoveBps | **5** (unchanged; re-derived below) | censorship **K = 421 slots** (~168 s) from "liquidatable" to the first bad debt — the dcf6996 number, re-measured (the clamp did not change) |
| opening cap = matcher band | **`IM − MM` = 1000 bps** (dcf6996: `min(8 x 5, 1000)` = 40) | bilateral open at mark ± 1000 bps OK, one atom beyond 130 (24 of 24 rows) |
| AMM profile | "tight", now pinned (the band no longer selects it): edge 5 bps at rest, 15 bps worst case, 25% lag surcharge | opens on the feed's side accepted up to a mark-vs-feed lag of **678 bps** (buy) / **713 bps** (sell), rejected (604) from 902 / 958 bps; mode-4 reducing fill to 910 bps; mode-1 exit with a limit at every lag probed (−964 … +1,278 bps) |
| AMM caps per market | `maxInvQty = $694.20 / mark`, `maxFillQty = maxInvQty / 7` (DRY: BTC 14,714 / 2,102, ETH 476,800 / 68,114) | rehearsal at full scale: BTC 2,109 / ETH 68,018 units bought from the AMM by the long prize portfolios and closed again in mode 1 |
| funding | **none**: `fundingCfg` 0 on both markets (my choice, see "Funding") | an adapter-fed market cannot carry funding at 06b4f17 whatever its cap: 10 of 10 cranks moved K by the price alone |
| maxFrontBps, insurance, buffer | 5000; InsuranceModule pool, cooldown 0, InitPool in the market's tx; buffer $694.20 per market, bufferAuth zero | smoke FRT at 5000; rehearsal deployment verified |
| liquidator | ONE shared takeover portfolio of ~$80, slices + AMM unload, `WINDDOWN_CLOSE=on`, `POLL_MS=2000` (`scripts/lean-r5-liquidator-start.sh`) | run A: 3 slices of ~20% each from +36.4% to +43.7%, every one cured the victim, the third unloaded while the feed led the mark by 40 bps (dcf6996: 604 for 26 s); **launch layout (two markets, one LP, one $80 portfolio, both shorts at once): 7 slices, 17 unload fills, no bad debt, both victims healthy at +46%**; run K: bankruptcy liquidated in mode 0, the buffer paid $2.76 |
| keepers | Pyth keepers `THRESHOLD_BPS=4 MIN_INTERVAL_MS=2000 MAX_PUSHES_PER_HOUR=1800 FEED_MAX_AGE_S=30` (`scripts/lean-r5-keepers-start.sh`), ctx `maxFeedAge` 300 | 17.5-minute rehearsal: price account median 7–8 s, max 28 s (BTC) / 31 s (ETH) at the 234 probes; 0 fills rejected for age; 0 send failures |
| program upgrade authority | **kept** (the funder key) on all five programs | recorded in the manifest per program, printed by the DRY |

To know before `--live`:

1. **No funding.** Round-5 positions pay and receive none: the built-in funding is gone and the shipped oracle adapter
   never passes any ("Funding" below). `fundingCfg` 0 is my choice; say so if a dormant cap is wanted instead.
2. **A wind-down pays through ResolveMarket + ClaimResolved only, and has no exit window.** A market that ends (a
   bankruptcy with bad debt >= its buffer, or an oracle older than 9,000 slots) is closed out by the first keeper tick;
   a winner's gain is then pending until somebody resolves the market and claims for that portfolio. All three steps
   are permissionless. Our liquidator sends them **only with `WINDDOWN_CLOSE=on`** — start it with
   `scripts/lean-r5-liquidator-start.sh` (its defaults; the keeper's own default is off). Smoke: the production keeper
   closed 3 legs, resolved and claimed 2 winners ($33.00 of $33.00) in one tick.
3. **USDC: the full r4 unwind does not quite fund it.** Round 5 needs $7,022.00 ($6,942.00 + the $80 takeover
   portfolio). `proof/7b-r4-unwind-dry.txt`: the funder ends with ~$6,993.68 when everything of round 4 is out (P1
   alone: $6,662.75 + the $33.98 in the wallet). **~$28.32 short**: add it, or launch the takeover portfolio with
   ~$51 (reach ~115 bps instead of ~180) and top it up.
4. **Fund the liquidator key** (`DzuxSBSY…`, 0 SOL today; ~0.3 SOL). At mainnet scale the liquidator is not idle: in the
   rehearsal it refreshed losing prize legs 54 times in 17.5 minutes (0.00027 SOL; ~0.023 SOL/day at devnet fees):
   `REFRESH_MIN_LOSS_USD` defaults to $0.25, 2 bps of a $1,388 position. Raise that setting if the spend matters; the
   firewall refresh (`FIREWALL_REFRESH_BPS`) is separate.
5. **The slow unwind still ends at the AMM's inventory cap** (run A: full at +44.4% with 39.9% of the short left,
   healthy to +47.5%; beyond that it runs to bankruptcy and the buffer pays — run K). Unchanged from dcf6996; what
   changed is that a mark lagging its feed no longer blocks the unload. The keeper's own limit is now the binding one
   there: `UNLOAD_SLIPPAGE_BPS` (default 100; a slice whose AMM price is further from the mark is kept).
6. **The liquidation fee of our own positions is higher**: a slice pays the full 50 bps of what it closes (run A:
   $1.97 per ~$394 slice, $5.83 over three). It lands in the liquidator's token account, not in the takeover portfolio —
   the portfolio itself lost $0.91 / $1.15 per unloaded slice (23 / 29 bps of the slice) and $2.57 on the slice unloaded
   under a 40 bps lag. ~~Redeposit by hand.~~ The keeper now deposits the fees back itself on the next quiet tick
   (`RECYCLE=on`, the default) and alarms / degrades `--health` when the portfolio's free capital is below
   `TAKEOVER_MIN_USD` (30) or its key's SOL below `LIQ_SOL_MIN` (0.05): `liquidator-recycle/README.md`.
7. **Anyone can close a drained, resolved market account and take its rent** (~0.003 SOL; smoke section 14: a
   stranger did). No funds can be inside. Our two markets cannot reach that state while the insurance pool's 1,000 dead
   shares hold a remainder.

## What changed dcf6996 -> 06b4f17 (read from source, each item then exercised on devnet)

Outside `Percolator/Verify/`, the docs and the LiteSVM runner only `Program.lean` changed (2,542 -> 2,356 lines);
`Layout.lean` lost three unused event tags. **No account size, offset, opcode number or error number changed.**
`percolator.so` has a new hash (103,536 -> 97,032 B); the other eight ELFs are byte-identical to dcf6996's — the oracle
adapter, the OracleAmm, the insurance and reward modules included.

| item | dcf6996 | 06b4f17 (`Program.lean` line) | client |
|---|---|---|---|
| Op 18 TombstoneMarket | marks a drained RESOLVED market, then CloseAccount | **removed** (123). Op 19 CloseAccount takes a RESOLVED market that holds nothing (`:1981-1988`: oi, rawBasis, insurance, insFronted, buffer, pot, reward pot, activeLegs, pending PnL all 0; 119 otherwise) directly. **Any signer** may send it and names where the rent goes | `tombstoneMarket(…, "v2")` throws; `removedOps.core` has 18 |
| CloseAccount of a Portfolio | `legCount == 0` | all 8 leg slots inactive and FLAT (`checkAllLegsFlatLoop :415`), capital and margins 0 | — |
| fields no longer written | Dex.version = 2, Dex.nextPortfolioId, Portfolio.legCount / portfolioId, Market.exitWindow / windDownSlot, Market.premiumEwma = 2^62 | all read **0** on every account created at 06b4f17 | `caps.deadFields`; the legCount invariant is r4-only; `premiumE6` is 0 instead of −2^62 |
| core events (`log64`) | deposit, withdraw, oracle, trade, liquidate, resolve, claimReward | **none** | the liquidator reads the fee from the transaction's token balances and the closed quantity / buffer charge from the accounts (`prediction MATCH` as before) |
| funding | built-in formula from `fundingCfg` + a premium EWMA; a caller's `fundE6` rejected | **the oracle authority supplies it**: `UpdateOracle [4, price, fundSign u8, fundE6 u64]` moves `fundE6` per unit from the side `fundSign` names (0 longs pay, 1 shorts pay) to the other. `fundingCfg` only holds a cap, `maxFund8hBps` 1..1000 (bits 32..47; the rest is ignored): `fundE6 <= min(mark x cap x dt / 72000, clamp budget left after the price move)` (`:919-943`), 104 beyond; any funding on an empty market or with `fundingCfg` 0: 104 | `oracleFundingCapE6`, `packFundingCapV2`, `fundingCfgProblem("v2")` = the cap rule only |
| opening spread cap, and what matchers are handed | `min(8 x maxMove, IM − MM)` | **`IM − MM`** (`:1225-1228`, `:2161-2163`) | `caps.openCap "imGap"`, `openSpreadCapBps`, `matcherBandBps` |
| liquidation fee | `min(max(deficit, maxFee / 4), maxFee)` on a solvent leg | **`maxFee`** = `liqFeeBps` of the closed notional, capped by the leg's own free capital + locked margin (`:1746`) | `caps.liqFee "flat"` in `simLiquidate` |
| exit window | Op 13 in WINDDOWN waits `windDownSlot + exitWindow` (117) | **no wait** (`:1847-1882`); CreateMarket data @57 is reserved and ignored | `exitWindow` optional in `MarketParamsV2`, not validated; the keeper's plan has no "exitWindow" phase |
| payout of a wound-down market | a RefreshLeg of the flat slot paid `floor(p x min(R, P+) / P+)` once nothing was open; owner-signed `optFlag 1` forced it | **only `ResolveMarket` + `ClaimResolved`** (`:583-584`: nothing is paid while status != ACTIVE). RefreshLeg `optFlag 1` is 103 | `caps.windDownPayout "claim"`: `simResolveAndClaim`, `planResolvedClaims`, `resolveRatio`; `realizeFlatLegs` emits ClaimResolved on a RESOLVED v2 market and nothing on a WINDDOWN one; the liquidator cranks ClaimResolved |
| #24 | `insFronted` survived a ResolveMarket with pending PnL | zeroed by ResolveMarket itself (`:1919`) | probe re-run: fixed |
| account lists | CreateMarket 5 accounts, creator signs; StartWindDown market + signer; InitPortfolio dex writable | CreateMarket **4 accounts, no signer**; StartWindDown **1 account, no signer**; trailing accounts are still accepted (the old forms simulate OK) | `createMarketV2` emits 4 accounts (`creator` optional, ignored); `startWindDown(…, "v2")` 1 account |
| cargo tests / theorems / lean-svm | 54 / 4,401 / 2cf9ab1 (path dependency) | 55 (`boring_55`: #24) / 5,182 / **dd12ad9**, pinned in `lakefile.toml` + `lake-manifest.json` | `V2_CODE.percolator` |

Unchanged: fronting (cap, repay order, loss at resolve), the buffer (charge, exhaustion -> WINDDOWN in the liquidation),
the InsuranceModule, the speed rule (`maxMove`, half at dt == 1), the partial-liquidation rule #107, S1(a), ADL.

### The nine cuts of `/tmp/perc.md`: what landed

| # | cut | landed? | what a user sees |
|---|---|---|---|
| 1 | leftover sweep, TombstoneMarket, CloseAccount, leg-count byte | **partly**: TombstoneMarket and the leg-count byte are gone; the sweep (`sweepResolvedDust`) and CloseAccount are KEPT | rent is still returned: a portfolio's to its owner, a drained resolved market's to whoever sends the close. An orphan buffer / dust is still swept (now at the LAST ClaimResolved when gains are pending at the resolve) |
| 2 | matcher calls covering several markets | **no** (k = 1..8 kept) | — |
| 3 | the second payout path after a wind-down | **yes** (Resolve + Claim kept, the RefreshLeg payout cut) | a winner of a wound-down market is paid only after ResolveMarket, by ClaimResolved. Both are permissionless; our liquidator sends them (`WINDDOWN_CLOSE=on`). Until then the gain is not withdrawable |
| 4 | exit window | **yes** | a winding-down market is closed out at once: the first keeper tick closes every open leg at the frozen mark. An owner has no time to close voluntarily (same price either way) |
| 5 | event logs, portfolio id counter, version byte | **yes** | nothing on chain; explorers / indexers see no core events |
| 6 | empty-market price snap | **no** (kept) | an empty market still jumps to the feed in one crank (our markets start that way) |
| 7 | oracle parameters that must be zero | **reversed**, as the note predicted: `fundSign` / `fundE6` are live inputs again | see "Funding" |
| 8 | signers whose identity is unused | **yes** | CreateMarket and StartWindDown need no signer account. Whoever holds a fresh program-owned 464 B account can turn it into a market: create + CreateMarket must stay in one transaction (the runbook does) |
| 9 | numbers no proof uses | **yes**: opening band `IM − MM`, flat liquidation fee; the premium weight went with the premium | a bilateral or matcher open may be priced up to 10% from the mark at our margins (the spread moves between the two portfolios, both must still hold IM); the AMM is reachable under any realistic lag; a liquidated trader always pays the full 50 bps |
| — | funding moved to the oracle | **yes in the core, not in the adapter** | no funding on any adapter-fed market |

## Funding at 06b4f17: who supplies it, and what our Pyth keeper must send

- The core applies whatever `(fundSign, fundE6)` the market's **oracle authority** passes with a price update, inside
  the cap frozen at creation. There is no formula, no premium tracking and no default.
- The oracle authority of a Pyth market is the adapter PDA. The adapter ELF is unchanged
  (`aa40b29e…`): `OracleAdapter.lean:732-735` passes `fundBps = 0` when the market's `fundingCfg != 0`, else its own
  `fundingBpsPerStep`.
- So **no adapter-fed market can carry funding at 06b4f17** (`proof/11-adapter-funding-cap.txt`,
  `11b-adapter-funding-step.txt`, `scripts/_lean-v2-adapter-funding-devnet.ts`):
  - market with the largest cap (1000 bps / 8 h), adapter `fundingBpsPerStep` 0, open interest 1000 / 1000: **10 of 10
    cranks changed K by the price move alone** (3 of them had room for $1.06–$1.99 of funding per unit of position
    under the cap and the clamp, i.e. 0.2–0.4 bps);
  - market with `fundingCfg` 0 and adapter `fundingBpsPerStep` 1: **4 of 4 cranks that moved the mark by less than a
    full step simulate 104** (the adapter's funding meets a core that takes none); full-step cranks pass because a full
    step leaves no clamp budget. Such a market can only follow its feed in full `maxMove` steps.
- **Duties of our Pyth keeper: none new.** It posts the Pyth update and sends the adapter's permissionless Crank; the
  crank carries `fundE6 = 0`. The quote keeper and its settings are unchanged (`scripts/lean-r5-keepers-start.sh`).
- The hook itself works on an operator-oracle market (smoke section 13, below).
- **Round 5: `fundingCfg` 0** — my choice, open to a veto (`FUND_CAP_8H_BPS=<1..1000>` in the runbook stores a cap).
  Reason: with the shipped adapter a cap is a promise nobody can keep. The difference between the two: with a cap, an
  UPGRADE of the adapter program (we keep the upgrade key) could start charging funding on these markets; with 0 it
  can never be turned on for them. The trust-model draft states "funding: none".

## Build

`/home/ubuntu/build-tree/06b4f17/dd12ad9/percolator-lean`, GitHub tarball of the exact commit; lean-svm is the
revision `lakefile.toml` / `lake-manifest.json` pin, **dd12ad91** (lake clones it into `.lake/packages`). No source was
modified.

- `scripts/build-and-test.sh` as shipped: step 1 (187 / 187 lake jobs; the hygiene audit prints `5182 theorems … 0
  unconstrained existentials, strictly [propext, Classical.choice, Quot.sound]`) and step 2 (9 `--certify` ELFs) pass in
  21 min; **step 3 stops** — `svm-runner/src/main.rs:1888` reads `../lean-svm/build/noop.so` from a sibling lean-svm
  checkout, which the script no longer builds now that it uses the pinned package (exit 101 on a fresh clone).
- With `Examples.Noop` built from the same pinned revision at `../lean-svm` (`build-rest.sh` next to the logs): **17 /
  17 LiteSVM suites, `cargo test --release` 55 passed, 0 failed**.
- All 9 ELFs == `MainnetFacts.lean`:

| binary | size | sha256 (== `V2_*_ELF_SHA256`) | vs dcf6996 |
|---|---|---|---|
| `percolator.so` | 97032 | `8526e42287f30d959d2fddbf64063954d096ba31ea37677427aa35f73291dafc` | **new** (was 103536 `395fdd2f…`) |
| `oracle_adapter.so` | 20048 | `aa40b29e832eca748e04271ed3cd5b28551b21d65cb2ef78c533e589a0715cba` | same |
| `reward_module.so` | 23560 | `7f067ab8dfc04e8c7bd3ccbcdf996bd19b493b300cbb8f1298986a60755a279c` | same |
| `insurance_module.so` | 15824 | `f9114dfcbe44acd451ae105ea9688d7fdd0b53f0252109cd6cff110d6a8071c2` | same |
| `oracle_amm_matcher.so` | 25248 | `943a6756eb1386f7f65536186e83856a0eb2b815dc1edb3e72e8cab5ccc571e1` | same |
| `percolator_vault.so` | 30944 | `0737a198fa2046ba1d3163c36f386652777069f628d0b587db66420c5163aa70` | same |
| `ewma_oracle.so` | 23408 | `daf3f3c476a46e65b125bed571dbec6a44e2470f4c08d35b8ed1dbf50f03b6d6` | same |
| `limit_matcher.so` | 16536 | `42a92ca709ee7f6cf967e8084a488af1b1568bcab28851ecdb06e77f778f69f5` | same |
| `matcher.so` | 7408 | `58ed5ca1e41944aa1b711ce5123af3781fe8791c9bea731b946f741758bc8f27` | same |

The proofs were built, not read: "5,182 theorems, gaps closed" is upstream's statement plus the build's own audit line.

## Devnet

Two deployments on fresh program ids, on-chain sha256 == the build, upgrade authority = the funder:

| deployment | manifest | parameters | used for |
|---|---|---|---|
| keys `~/.config/solana/lean-06b4f17-smoke-devnet/` | `manifest-v2-devnet-smoke.json` | the round-5 defaults (IM 2000 / MM 1000 / maxMove 5, tight AMM, front 5000, fundingCfg 0), buffer $5, bufferAuth wallet, side takeover portfolios | the smoke |
| percolator `Es8QBuTQPZuL9TaMMCaVApdznirsETNiKAQpwqc5FBpk` (keys `~/.config/solana/lean-06b4f17-r5-devnet/`) | `manifest-v2-devnet-r5.json` | **the mainnet layout 1:1** (test USDC): 10 targets of $694.20, bufferAuth zero, 2x prize positions, ONE shared takeover portfolio of $80, AMM caps by the mainnet formula | the rehearsal, the takeover runs, the band / lag gate, censorship, the funding and #24 probes |

`solana program show` / `dump` of the r5 percolator: `Data Length: 97032 (0x17b08)`, sha256 `8526e422…`.

### Opening band and the AMM under lag (`scripts/_lean-d6d9c11-gate-devnet.ts`; `proof/8b-amm-band-lag.txt`, `gate-band-lag.json`)

12 Pyth-adapter markets at IM 2000 / MM 1000 / maxMove 5, created 0 … ±1,100 bps away from the feed and not cranked;
24 rows; the lag is read from the price account at probe time (conf 2.4–2.9 bps). Probes are simulations through the
deployed TradeWithMatcher.

| fill | accepted up to a lag of | rejected from |
|---|---|---|
| **core band**: bilateral open at mark ± 1000 bps | every row (24 of 24) | one atom beyond: 130 (24 of 24) |
| tight open on the feed's side (taker buys, feed above) | 677.7 bps | 901.9 bps (604) |
| tight open on the feed's side (taker sells, feed below) | 713.2 bps | 957.6 bps (604) |
| min-profile open on the feed's side | 909.8 bps | 1,021.7 bps (604) |
| mode-4 reducing fill (LP long, taker buys, feed above) | 909.8 bps | 1,021.7 bps (604) |
| mode-1 exit with a limit price against the reducing LP | **every lag: −964 … +1,278 bps** | — |
| mode-1 exit without a limit price | 909.8 bps | 1,021.7 bps (core 130) |
| mode-1 exit against a flat LP | — | always 125 legNotFound |
| tight open on the other side | every lag probed (to 1,278 / −964 bps) | — |

The law is the dcf6996 one with 1000 in place of 40: accepted while `lag + conf + edge <= band`; the tight profile's
edge grows with the lag (25% surcharge: at 700 bps the ask is ~173 bps over the feed), which puts its limit near
780 bps. The client's quote model (`oracleAmmQuote` with `matcherBandBps`) agrees: OK at 700 bps, 604 at 900.

What the wide band does NOT change: the AMM prices off the worse of mark and feed, so a lagging mark is not a free
option; the LP's exposure to a stale PRICE ACCOUNT is bounded by the feed-age keeper (30 s), as before — the 40 bps band
never bounded that (mark and feed are equally stale then).

### Censorship, maxMove 5 (`proof/8a-censorship-maxmove5-mm1000.txt`, `params-5k-mm1000.json`)

Operator oracle at the largest accepted step, nobody liquidates. K = `2 x updates − 1`, the fewest slots in which
those updates can land (derived from the on-chain update count and the pacing rule; the script lands an update every
4–8 slots):

| IM / MM | liquidatable at | first bad debt at | further move | updates | **K** | ≈ time |
|---|---|---|---|---|---|---|
| 2000 / 1000 | $88.778 | $79.887 | 1001.48 bps | 211 | **421 slots** | 168 s |

Identical to dcf6996 (the clamp did not change: dt >= 2 at most 5 bps on 449 of 449 samples; after a 67-slot gap ONE
update moved 4.99 bps). Afterwards the production keeper (`WINDDOWN_CLOSE=on`): mode-0 liquidation of the bankrupt leg
(no buffer -> WINDDOWN), then 1 close, 1 resolve, 1 claim — market RESOLVED, maker equity $80.06 of a $60 deposit.

### Why these parameters (re-derived)

- **Nothing in the margin ladder moved**: CreateMarket still requires `5-move + liqFee <= MM` and `MM + maxMove <= IM`;
  the speed rule is unchanged; K is unchanged.
- **maxMove 5 stays.** At dcf6996 it was the compromise between K (wants it small) and the 8 x maxMove band (wanted
  it large: 4 gave 32 bps, too tight for the AMM). The band no longer depends on it, so the upper pressure is gone.
  Going lower would buy censorship time (K scales ~1 / maxMove) at the price of a slower mark (2.5 bps per slot = 3.75%
  per minute at 5; 1.5 bps per slot at 3) and proportionally more keeper pushes; 5 is the value every devnet number
  here and in the takeover work was measured at. I see no reason to change it.
- **MM 1000 / IM 2000** as before (K 421 vs 205 at 500 / 1000). New with the IM − MM band: these two also set the
  opening band (1000 bps); with 500 / 1000 it would be 500.
- **AMM profile "tight"**, now a choice (it was forced by the 40 bps band): edge 5 bps at rest, 15 worst case. The
  runbook no longer derives the profile from the band (it would have switched to the r4 profile, edge up to 74 bps).
- **Keeper cost**, rehearsal: 161 (BTC) / 149 (ETH) price pushes in 17.5 minutes with the catch-up at the start,
  ~0.115 / 0.108 SOL per day per market at devnet fees and that rate — inside the 0.5 SOL/day budget.

### Smoke (`proof/1b-*`, `2*-*`, `3*-*`, `5-*`)

On the smoke deployment, i.e. at the round-5 market parameters for the Pyth markets (sections 0–6). The scenario
markets (FRT, XA / XB, FC*, XW …, BUF, FND, CLS) are operator-oracle markets at IM 1000 / MM 600 / maxMove 100 as in
every earlier smoke; FRT runs at maxFrontBps 5000.

| file | what | result |
|---|---|---|
| `1b-devnet-deploy-smoke.txt` | runbook `--devnet` with the defaults | 34 ok, 0 failed |
| `2-devnet-smoke-run-part1.txt` | sections 0–2 | 22 ok, then the script died in its own fixture capture (a field that is now null — my bug, fixed) |
| `2-devnet-smoke-run.txt` | resumed: sections 2–10 up to FCP's first wind-down close | **135 ok, 0 failed**, then an RPC error ("Blockhash not found") |
| `2b-devnet-smoke-resume.txt` | FCP: second close, resolve, claims, withdrawal | **45 ok, 0 failed**, then the same RPC error |
| `2c-devnet-smoke-resume.txt` | FCS, FCD, 11, 11b, 12, 13, 14 | **238 ok, 2 failed** — both are expectations of my two new probes, not program results (below) |
| `2d-devnet-smoke-readback.txt` | the read-backs and the two probes, corrected | **35 ok, 0 failed** |
| `3*-liquidator-keeper-*.txt` | the production keeper `--live --once`: TST takeover, cross takeover, XB bankruptcy (winds XB down), FCS wind-down (3 closes, resolve, 2 claims) | on-chain == predicted each time |
| `5-devnet-smoke-exit.txt` | `--exit` | **52 ok, 0 failed** |

- **The two failed lines of `2c`**: (1) the Portfolio CloseAccount probe was simulated with a fee payer that holds no
  SOL (`InvalidAccountForFee` instead of 119); (2) the StartWindDown probe expected 105 on TST, whose oracle had gone
  stale during the hour the smoke had run, so both account forms simulated OK. Re-run in `2d` on a fresh portfolio and
  a fresh oracle: 119 with capital, 111 for a non-owner, closed by its owner; 105 / 105.
- **Clean exit**: all positions closed, every LP receipt at 0 shares, C == 0, both deploy buffers withdrawn. Vault
  $10.747598 = insurance no receipt can claim ($10.740935) + reward pots 6,660 atoms + 3 atoms dust.

What the 06b4f17 semantics look like on chain:

- **Flat fee**: keeper takeover of XB short 1.0 ($114 notional, deficit $0.06): fee **$0.57** = 50 bps (dcf6996:
  $0.1425); TST long ($94.90): $0.4745. `prediction MATCH`, read back from state.
- **Fronting at 5000 / unpaid front** (FRT, unchanged rules): front $10.00, bankrupt loser, buffer $1.00, bad debt
  $2.02 -> unpaid front **$1.02**, market WINDDOWN in the liquidation; both LPs out with the front unpaid: together
  **−$1.021044** (LP1 +$0.525756, LP2 −$1.546800), shared pro rata by shares.
- **No exit window**: Op 13 simulates OK right after the bankruptcy / StartWindDown (FRT, XB, FCP, XW); `windDownSlot`
  and `exitWindow` read 0.
- **Payout by resolve + claim**: FCP / FCS / FCD $33.00 of $33.00 (FCS by the production keeper in one tick: 3 closes,
  1 resolve, 2 claims); XW and XV $7.99 / $7.99 in both closing orders; **XQ $8.50 / $7.48** (the queue jump before a
  wind-down is unchanged); XU $8.50 / $8.50 with the buffer paying X's $1.02 in the wind-down (this time without the doubled open of the dcf6996 run); BUF: two bankruptcies paid by the buffer, exact cover -> WINDDOWN, the winner paid
  100% by its claim. In every case a RefreshLeg of the flat slot in WINDDOWN paid nothing, `optFlag 1` simulated 103,
  ClaimResolved before the resolve 101, and ResolveMarket zeroed `insFronted` with gains still pending (#24).
- **Orphan buffer**: FCP's leftover $0.96 (no bufferAuth) went to the reward pot at the LAST claim (at dcf6996: at the
  resolve).
- **Funding hook** (section 13, FND, cap 100 bps / 8 h, operator oracle): on the empty market any funding is 104 and the price still snaps; with open interest `UpdateOracle(same price, fundSign 0, fundE6 500)` (cap 500 at the slot read, 555 at the landing slot, dt 40) moved K by ∓500 x 10^4: **the long lost 500 atoms, the short gained 500** on 1.0 unit, settled by a stranger's RefreshLeg; `fundSign 1` the mirror image. Above the cap, `fundSign 2`, and 1 atom of funding on top of a full-clamp price step: 104 each.
- **CloseAccount** (section 14, CLS): a drained RESOLVED market was closed by `CloseAccount` sent by a stranger (no role on the market), who received its rent (1,524,400 lamports on devnet); before it was drained 119, while ACTIVE 101; op 18 simulates 123. A Portfolio: 119 with capital, 111 for a non-owner, closed by its owner.
- **Old account lists**: CreateMarket with 4 accounts and no signer OK, with a non-signing fifth account OK, in the dcf6996 form OK; StartWindDown with 1 account and with the old 2-account form both reach the staleness check (105).
- Conservation `V == SPL == C + I + R + F + B`, PotMutex and the front-counter identity after every step of every
  pass: 124 conservation lines, 0 deviations. Every state change predicted by the client and equal on chain.
- `tests/lean/fixtures/v2-devnet.json` is the first pass's capture.

Two passes died on an RPC error ("Blockhash not found" in a preflight) and were resumed; the second time a leg's
close had landed without being recorded, which the wind-down loop now detects (it is resumable). The client's `sendTx`
now retries that error.

### Takeovers by the production liquidator at mainnet scale (`proof/takeover/`)

Custom-feed markets at the round-5 parameters (`scripts/_lean-v2-takeover-devnet.ts`, as in
`../dcf6996-takeover/README.md`: the mark follows a feed we write, under the program's own clamp), insurance $694.20,
buffer $694.20 (bufferAuth zero), tight AMM, 2x prize long / short of $694.20. The liquidator is the production
keeper, `--live`, `WINDDOWN_CLOSE=on`.

| | run A — $79.52 takeover portfolio (21% of the short's whole-leg IM) | run K — $3.79 (1%) |
|---|---|---|
| drive | +36% -> +41.5% at 0.70 bps/slot; 25 s with the feed 40 bps ahead (2.38 bps/slot) to +45.1%; -> +47.5% | +36% -> +53.5% at 1.01 bps/slot |
| slices | **3**: 20.8% at +36.4%, 20.1% at +39.7%, 19.2% at +43.7% (in the lag phase); each put the victim back above MM (after 4 / 31 / 5 slots) | none: the first deficit ($3.04) was already beyond the capital's reach (`ALARM UNSERVED`, re-planned every tick) |
| unload | 8 mode-4 fills, 14,725 units, **0 rejected** — the two fills under the 40 bps lag landed 3.4 and 5.1 s after the takeover (dcf6996: 604 for 26 s) | — |
| what stopped it | the AMM's inventory cap (50% of the position) at +44.4%: 2,978 units kept, `TAKEOVER_WHEN_STUCK=stop` | bankrupt at +50.25%, 1,045 slots (241 s) after it fell below MM |
| end state | +47.5%: victim short 11,747 (39.9%), eq $93.01 vs MM $81.69 — **healthy**; takeover portfolio short 2,978 (eq $70.46 vs MM $20.71) | victim FLAT: **Liquidate mode 0 by the keeper within 15 s of the first bad debt**, bad debt **$2.76 paid by the buffer** ($694.20 -> $691.44), market ACTIVE. The long keeps its $696.68 gain but is **deleveraged to zero** by the ADL (oi 0 / 0, adlLong 0: its 29,450 raw units have no effective size left) |
| takeover capital | $79.52 -> $74.90 realised (−$0.91, −$1.15, −$2.57 per slice = 23 / 29 / 140 bps of what was unloaded) and −$4.43 unrealised on the kept slice | untouched |
| liquidation fees earned (token account) | **$5.83** (3 x 50 bps of ~$390) | $0 (a bankrupt leg has nothing left) |
| bad debt / buffer | 0 / $694.20 | $2.76 / $691.44 |
| conservation, every iteration | 2,117 ok, 0 deviations | 2,179 ok, 0 deviations |

Run K is what a bankruptcy looks like in the launch layout, where the two prize legs of a market face each other: the
bankrupt short is closed, the buffer pays its bad debt, and the ADL closes the long's whole position with it (the long
is paid its gain; the market is empty and ACTIVE afterwards).

**The launch layout: two markets at once** (`setup-pair`, `scripts/lean-v2-takeover-pair-devnet.sh`; `drive-P.txt`,
`drive-Q.txt`, `liquidator-P+Q.txt`, `report-P.txt`, `report-Q.txt`) — the case the dcf6996 work left unexercised. Two
custom-feed markets (P at the BTC price, Q at the ETH price) on **ONE OracleAmm ctx with ONE LP ($1,388.40) and ONE
shared takeover portfolio ($80.00)**, both driven together: lag walk to +36%, +36% -> +42.5% at 1.09 bps/slot, 20 s
with the feed 40 bps ahead (2.4 bps/slot), -> +46%.

| | P (BTC-like, 29,112 units) | Q (ETH-like, 942,984 units) |
|---|---|---|
| slices | **4**: 20.5% at +36.9%, 19.9% at +39.4%, 8.7% at +44.4%, 7.9% at +45.4% | **3**: 20.9% at +36.5%, 19.5% at +40.0%, 18.7% at +43.7% |
| victim below MM | 4 times, cured after at most 34 slots (8.2 s; the mark moved 80 bps meanwhile, in the lag phase) | 3 times, at most 32 slots (7.8 s, 35 bps) |
| end state at +46% | victim short 12,509 (43.0%), eq $96.58 vs MM $87.10 — healthy | victim short 386,142 (40.9%), eq $99.61 vs MM $83.01 — healthy |
| AMM slot | short 14,556 = its cap, reached at +45.4% | short 471,492 = its cap, reached at +44.6% |
| kept by the takeover portfolio | 2,047 units | 85,350 units |
| bad debt / buffer | 0 / $694.20 | 0 / $694.20 |
| conservation, every iteration | 1,018 ok, 0 deviations | 1,015 ok, 0 deviations |

- One liquidator: 214 ticks, 0 failed; **7 Liquidate mode 1, 17 unload fills (0 rejected)**, fees earned $11.28.
- **What sharing costs**: both shorts fall below MM within seconds of each other; the portfolio serves one, unloads,
  then serves the other. The second victim waited 32–34 slots twice (once `ALARM UNSERVED … no-capital` while the other
  market's slice was still in the portfolio, re-planned every tick) and got a smaller slice (8.7% / 7.9% instead of
  ~20%) when part of the capital was tied up in a kept slice. **The tightest point**: P's third slice, in the lag phase —
  below MM for 34 slots (8.2 s) while the mark ran 80 bps, with part of the $80 sitting in Q's kept slice; the slice
  that then fit was 8.7% of the position and it did put P back above MM (eq $107.86 vs MM $101.98). With part
  of its capital stuck the portfolio could margin 8.7% where the free $80 margins ~19%: under half its reach (~180 bps
  when free), against a mark that had already run 80 bps. This is the number behind "$80 is the minimum": it held,
  without much to spare, and only while the AMM still had room.
- **Shared LP**: $1,388.40 -> $1,303.45 with both slots full; the utilisation limit (20000 bps of the LP's equity over
  2 markets = ~$1,300 per market) was NOT what stopped it — each slot's `maxInvQty` (50% of a position, ~$1,013 of
  notional at +45%) was. No 603.
- Takeover portfolio: $80.00 -> $69.09, holding the two kept slices; both markets then `stop` (as in run A).

### Round-5 rehearsal (`proof/9-*`, `10*-*`, `rehearsal/`)

`proof/9-devnet-deploy-round5-rehearsal.txt`: the runbook with `PRIZE_USD=694.20 LIQ_USD=80 LIQ_LAYOUT=shared
BUFFER_USD=694.20 BUFFER_AUTH=none PRIZE_LEVERAGE=2 AMM_CAPS=prize INS_COOLDOWN_SLOTS=0` — the mainnet command line on
devnet, **34 ok, 0 failed**: 5 programs, InitDex, BTC + ETH markets (CreateMarket + InitAdapter + InitPool in one
transaction each), module insurance $694.20 + buffer $694.20 per market (bufferAuth zero), reward cfgs, shared
ownerless tight AMM ctx with its LP ($1,388.40), four prize portfolios opened against each other at 2x (BTC 29,534
units, ETH 952,254), ONE shared takeover portfolio ($80), conservation.

`scripts/lean-v2-rehearsal-devnet.sh` on its manifest for **17.5 minutes** (15:40:39 – 15:58:07 UTC): two Pyth keepers
(`--live`, the round-5 keeper settings), the liquidator (`--live`, `WINDDOWN_CLOSE=on`, `POLL_MS=2000`,
`BUFFER_MIN_USD=100`), the monitor, and a read-only probe every 8 s. In minute 2 each long prize portfolio bought
`maxFillQty` from the AMM (`10b-*`: BTC 2,109, ETH 68,018 units), in minute 12 it closed it in mode 1 (`10c-*`: AMM
flat again).

| | BTC | ETH |
|---|---|---|
| probes | 117 | 117 |
| AMM open buy / sell accepted | 117 / 117 | 117 / 117 |
| mode-1 exit of the long while the AMM held the other side (15:42 – 15:52) | 70 of 70 | 69 of 69 |
| mark-vs-feed lag at probe time | median 0.00, p90 2.74, max **82.69** bps | median 0.00, p90 2.36, max **63.48** bps |
| price-account age at probe time | median 7 s, max 28 s | median 8 s, max 31 s |
| Pyth conf | 2.17–3.95 bps | 2.46–4.44 bps |
| keeper pushes (posted / crank-only / failed) | 161 (128 / 33 / 0), 6 of them `feed-age` | 149 (122 / 27 / 0), 10 `feed-age` |
| client quote model vs simulation | equal on 117 | equal on 117 |

- The lag maximum is the start: the markets had not been cranked for 33 minutes, the keepers walked the mark back
  onto the feed in ~20 s (82.7 -> 50.4 -> 22.5 bps) — and the AMM took opens throughout (at dcf6996 the first two
  probes, beyond the 17–26 bps limit of the 40 bps band, would have been 604).
- Before and after the long's AMM position the mode-1 exit is 125 / 121, as before (a mode-1 close needs opposite AMM
  inventory).
- Keepers: 0 send failures. Three times a keeper got no RPC answer for 12–13 s (`ALARM BLIND`), and the price account
  passed the 30 s target three times (31 s at a probe, 32–33 s in the keepers' own alarms; `health degraded`,
  recovered with the next post). My other devnet runs shared the endpoint at the time; that this was the cause is
  not isolated by this run — see the quiet sample below. No fill was rejected for feed age (ctx maxFeedAge 300 s).
- **Quiet sample** (`proof/feed-age/`, `scripts/lean-v2-feed-age-devnet.sh`, 7 minutes with nothing else of mine on
  the endpoint; one-second samples against the cluster clock): BTC keeper with `THRESHOLD_BPS=500` (age posts only):
  420 samples, **max 22 s**, median 11 s; ETH keeper with the round-5 settings: 420 samples, **max 22 s**, median 7 s;
  0 samples older than 30 s; 0 of 96 AMM probes returned 300 (one probe's simulation came back `BlockhashNotFound`
  from the RPC). The 31–33 s of the rehearsal carry the same timestamps as the keepers' 12–13 s RPC gaps there.
- Seen at the start of that sample: the keepers had been stopped for 44 minutes after the rehearsal and both markets'
  oracles were **stale** (11,350 slots > maxStaleness 9,000) — the state in which anyone can StartWindDown, for good.
  Nobody did on devnet; on mainnet a keeper outage of an hour lets anyone end the market (unchanged rule; the adapter
  crank is permissionless, so anybody can also keep it alive).
- Liquidator: 488 ticks, 0 failed; **54 RefreshLeg** of losing prize legs (plain refresh, loss >= $0.25; 0.00027 SOL,
  projected 0.023 SOL/day), no leg at risk. Monitor: baseline + 13 change lines with both insurances, both buffers, the
  four prize portfolios, the LP and our insurance receipts; no alert.
- `scripts/lean-r5-liquidator-start.sh --dry` on the same manifest: `proof/12-r5-liquidator-start-dry.txt`.
- Not part of this run: a liquidation on the rehearsal deployment's own Pyth markets (their price cannot be driven);
  those are the takeover runs above, on the same deployment.

### Probes on the r5 deployment

- **#24** (`proof/issue24/run.txt`): the dcf6996 steps again — front $0.20, $0.30 pending, bankrupt short, WINDDOWN,
  ClearDeadLeg at once, ResolveMarket: **RESOLVED with insFronted $0** and totalPosPnl $0.30 (dcf6996: $0.15). Op 18
  simulates 123, CloseAccount of the market 119, WithdrawInsurance of the cash passes, DepositInsurance 101.
- **Adapter funding**: see "Funding".

## Mainnet DRY (`proof/6-mainnet-dry.txt`, reads only, nothing sent)

`BUFFER_AUTH=none`, defaults otherwise (the runbook's mainnet defaults are now the decided ones: `PRIZE_USD=694.20`,
`PRIZE_LEVERAGE=2`, `LIQ_USD=80`, `LIQ_LAYOUT=shared`, `MAX_FRONT_BPS=5000`, `INSURANCE_AUTH=module`, fundingCfg 0, AMM
profile tight with the prize caps, `AMM_MAX_FEED_AGE=300`): 12 ok, 0 failed. The command it stands for (the script
refuses `--live` without the three explicit settings):

    CONFIRM_MAINNET=yes BUFFER_USD=694.20 BUFFER_AUTH=none INS_COOLDOWN_SLOTS=0 npx tsx scripts/lean-v2-deploy.ts --live


- Transactions, in order: 5 program deploys to NEW ids (upgrade authority = the funder, kept); InitDex; per market
  [create account + CreateMarket (155 B data, **4 accounts**) + InitAdapter + InsuranceModule InitPool] in ONE
  transaction (987 B), [InsuranceModule Deposit $694.20 + DepositBuffer $694.20] in one transaction, reward cfg + 3
  token accounts, InitReward, first Pyth crank; AMM LP portfolio ($1,388.40) + ownerless OracleAmm ctx (maxFeedAge
  300) + bind; four prize portfolios ($694.20 each) and the two bilateral 2x opens (BTC 29,429 units, ETH 953,601; IM
  $277.68 each); ONE liquidator takeover portfolio ($80); verification.
- **USDC $7,022.00** = 8 x $694.20 ($5,553.60) + 2 buffers x $694.20 ($1,388.40) = **$6,942.00** + **$80.00**. The
  funder holds $33.98.
- **SOL ~1.960 needed available, ~1.029 spent or locked** (program rent 0.932, the same again in transient buffers,
  account rent 0.077, fees ~0.02). The funder holds 15.249 SOL; the liquidator key holds **0** — fund it (~0.3 SOL).
- The DRY prints the trust line (upgrade authority kept on all five programs) and the funding line.

## r4 (mainnet, read only)

- `proof/7-r4-mainnet-readonly-check.txt` (`scripts/lean-v2-r4-readcheck.sh`): the oi monitor reads both r4 markets;
  the liquidator plans a tick in `--dry`; **both r4 quote keepers run from this code in `--dry`** with the settings
  file and profile `scripts/lean-r4-keepers-start.sh` gives them (scratch lock / health / budget files): 11 / 11 DRY
  pushes in 40 s each ("posted Pyth update + crank" / "crank only"), Hermes stream served, health 0.
- `proof/7b-r4-unwind-dry.txt`: `scripts/lean-mainnet-r4-unwind.ts` in DRY (simulations against live mainnet): P1
  recovers $6,662.75, ~$296.95 follows in P2 + P3, **expected funder USDC when everything is out ~$6,993.68**.
- Seen in the liquidator's dry tick, not new and not ours: a third-party BTC short (2,012 units, $95 notional) is
  below maintenance margin on r4 (deficit $0.49); the simulation of its liquidation fails `InvalidAccountForFee`
  because the mainnet liquidator key holds 0 SOL.

## Client changes since the dcf6996 port

- `src/lean/abi.ts`: v2 pinned to 06b4f17 (`V2_CODE.percolator` 97,032 B `8526e422…`), `removedOps.core` + 18, new
  caps `liqFee`, `windDownPayout`, `exitWindow`, `funding`, `coreEvents`, `deadFields`, `idleSigners`, `openCap
  "imGap"`; `oracleFundingCapE6`, `packFundingCapV2`; `fundingCfgProblem("v2")` is the cap rule only.
- `src/lean/instructions.ts`: `createMarketV2` 4 accounts (no creator), `exitWindow` optional and not validated;
  `startWindDown(…, "v2")` 1 account; `refreshLeg(…, "v2")` refuses `forceHaircut`; `tombstoneMarket(…, "v2")` throws.
  Every default is the r4 form: r4 bytes are unchanged.
- `src/lean/liquidator.ts`: flat fee in `simLiquidate`; `simRealizeWinner` pays nothing off an ACTIVE v2 market;
  `planWindDown` goes close -> resolve (no "realize" phase on v2); new `simResolveAndClaim`, `planResolvedClaims`,
  `resolveRatio`. The slice planner is the exact simulation and needed no change: the smallest curing slice is where it
  was (there the deficit exceeds the fee cap, where the old fee was the cap too); only the fee on larger slices rose.
- `src/lean/parsers.ts`, `refresh.ts`, `prize-monitor.ts`: dead fields (above); `realizeFlatLegs` -> ClaimResolved on a
  RESOLVED v2 market; the monitor's WINDDOWN alert without an exit window.
- `scripts/_lean-liquidator.ts`: results of a landed liquidation from the transaction's token balances and the
  accounts (no events); **ClaimResolved crank** on a RESOLVED v2 market (`WINDDOWN_CLOSE=on`: close -> resolve -> claim
  in one tick); metadata parsing can no longer turn a landed transaction into a failed one.
- `scripts/lean-v2-deploy.ts`: 06b4f17 build; `fundingCfg` 0 (`FUND_CAP_8H_BPS` stores a cap; the old `FUNDING=on|off`
  is refused); AMM profile "tight" whatever the band; mainnet defaults `LIQ_USD=80 LIQ_LAYOUT=shared`; no exit window.
- New: `scripts/lean-r5-liquidator-start.sh` (round-5 settings: `WINDDOWN_CLOSE=on POLL_MS=2000`, own settings file and
  log; `--dry` run on the r5 devnet manifest: `proof/12-…`), `scripts/_lean-v2-adapter-funding-devnet.ts`.
- `scripts/_r4-eth-lib.ts` `sendTx`: a preflight "Blockhash not found" (nothing was forwarded) is retried with a fresh
  blockhash instead of being thrown as a failed simulation — it killed two smoke passes here. Shared by the r4 scripts;
  no other behaviour changed.
- `scripts/_lean-v2-smoke-devnet.ts`: payout by resolve + claim everywhere, no exit-window waits, sections 13
  (funding hook) and 14 (CloseAccount), old-account-form probes, a resumable wind-down loop.
- Tests: `npm run test:unit` 303 / 303 (299 at 421c330), `npm run typecheck`, `npm run typecheck:tests` clean;
  `tsconfig.scripts-check.json` (now also the gate, #24 and funding scripts) reports only the two `bs58` declaration
  errors it reported before. `tests/lean/fixtures/v2-devnet.json` is the 06b4f17 smoke deployment (real bytes with the
  dead fields at 0); new tests: funding cap, account lists, flat fee, resolve + claim, `realizeFlatLegs` on v2.

## Findings against 06b4f17

Fixed since dcf6996: #24 (probe re-run: RESOLVED with `insFronted` $0 while $0.30 was still pending); the 604 on an
unload / exit while the mark lags its feed (the band is 1000 bps).

New:

1. **The funding hook has no provider on adapter-fed markets** (above). The core's half landed; `OracleAdapter.lean`
   still zeroes its funding on a market with a cap and sends its own rate into a core that rejects it on a market
   without one. Until the adapter is changed, "funding" exists only where the oracle authority is a wallet or a custom
   program. Not a launch blocker for round 5 (no funding by decision); the README of upstream ("external funding …
   supplied by the market's oracle") reads as if Pyth markets had it.
2. **`scripts/build-and-test.sh` does not run to the end on a fresh clone**: the LiteSVM runner reads
   `../lean-svm/build/noop.so`, the script now builds lean-svm only as a lake package. ELFs and proofs are produced
   before the stop; the suites pass once the no-op exists.
3. **CloseAccount of a drained RESOLVED market has no authority check**: the rent goes to whoever sends it first
   (devnet: 1,524,400 lamports to a stranger; a mainnet market account holds ~0.003 SOL). Dust only, by construction; the old TombstoneMarket step had the same
   "anyone" property for the status change.
4. **CreateMarket reads no signer**: a program-owned 464 B account that is not initialised in the transaction that
   creates it can be turned into a market by anyone, with any parameters. The runbook and every script here create
   and initialise in one transaction.
5. **A wound-down market's winners depend on two more permissionless transactions** (resolve, claim) before they can
   withdraw; nothing pays them earlier. Our keeper sends both.
6. Client-side, found while porting: `sendTx` threw on a preflight "Blockhash not found" instead of retrying (fixed).

Carried over, unchanged by this commit (sources untouched): the AMM inventory / utilisation cap as the limit of the
slow unwind; market end on an exhausted buffer; the queue jump before a wind-down (smoke XQ: W1 refreshed while the
market was still ACTIVE keeps $8.50 of $8.50, W2 gets $7.48); buffer extraction by self-dealing and its two-market
route (the keeper's refresh is the defence); a mode-1 exit exists only against opposite AMM inventory (125 / 121
otherwise).

Not exercised on chain: an OracleAmm 603 (utilisation) on the two-market ctx (the caps bound first); a mode-1
unload against opposite AMM inventory inside a takeover run (unit-tested; mode-1 exits ran in the rehearsal); a
bankruptcy on the paired bed (run K is the single-market one); `TAKEOVER_WHEN_STUCK=continue`; a higher
`UNLOAD_SLIPPAGE_BPS`; a non-zero `FUND_CAP_8H_BPS` through the runbook itself (the cap market of the funding probe was
created by the probe script); the empty-budget stop of the feed-age trigger (unit-tested). The r5 rehearsal deployment
was left running (no exit script for the shared-takeover layout; devnet only).
