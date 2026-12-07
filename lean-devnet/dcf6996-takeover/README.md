# Round 5 pre-launch: partial ("slow") takeovers + the Pyth keeper's feed-age trigger (dcf6996, devnet, 2026-12-07)

Two client changes on top of `../dcf6996/README.md` and their devnet proof. Nothing was sent to mainnet; the running
r4 keepers were not touched. Program source read: `/home/ubuntu/build-tree/dcf6996/2cf9ab1/percolator-lean`
(`Percolator/Program.lean`, `OracleAmmMatcher.lean`), unmodified.

## Verdict

| question | answer |
|---|---|
| Does Liquidate mode 1 take a partial quantity? | Yes (`reqQty`). But every accepted partial close must leave the victim's remainder **at or above maintenance margin** — so one slice always "cures" the leg, and the next slice is only possible after the mark has moved further against it. |
| Does a small shared takeover portfolio work? | Yes. On devnet at mainnet scale (2x short of $694.20), a shared portfolio of **$37.86 = 10% of the short's whole-leg takeover IM ($378.65)** walked the short from +36.4% through +50% (where an untouched 2x short is bankrupt) to **+58.96%**: 9 slices of 8–10% of the position, each unloaded to the OracleAmm, victim healthy at the end with 18.5% left, **no bad debt, buffer $694.20 untouched, 0 conservation deviations**. |
| Is $278 per portfolio (or one shared $556) enough? | More than enough as capital: $278 takes 72.7% of the short in one Liquidate and reaches 627 bps past the liquidation point. **Capital is not the binding constraint — the AMM is** (next two rows). |
| What stops the loop? (1) the AMM's inventory cap | With the runbook's cap (`maxInvQty = PRIZE / mark` = **50% of one prize position**) the loop stalled at **+45.0%**: AMM full, the last slice partly kept, the remaining 43.6% of the short unserved and below MM from +47.3% on (run A; still solvent at +50%; from its equity there, $72.60 on 12,781 units, bad debt starts near +62% instead of +50%). To carry a 2x short through +50% the AMM had to absorb 73.5% of the position, through +59% 81.5% (run B, cap = 100%). |
| What stops the loop? (2) a mark that lags its feed | A taken-over slice can only leave as a banded mode-4 fill (the AMM is flat or on our side). With the feed held 40 bps ahead of a mark running at 2.4 bps per slot, every unload was rejected **604** until the feed stopped leading (18 attempts, 26 s); the keeper kept the slice and took no further one. The kept slice lost $4.53 (13% of the takeover capital) while the mark ran 250 bps before it could be unloaded. |
| Minimum capital I would launch with | **$80 shared** (about 20% of the short's takeover IM; both markets' shorts become liquidatable together), $40 is the floor that worked here with a keeper that reacted within 2.4 s. See "Capital". |
| Feed-age trigger | Works: 15 minutes, 900 one-second samples per market, price account **never older than 26 s** (cluster clock) on the market whose keeper could only push on age; 0 of 202 AMM probes returned 300. |

## Source facts: Liquidate mode 1 with a partial quantity (`Program.lean`, dcf6996)

| line | rule |
|---|---|
| `:1834`, `:1867` | `reqQty` (u64 at ix data 2, optional). `rawClose = reqQty` unless `shortfall > 0`, `freeCap == 0 && legLock == 0`, `reqQty == 0` or `reqQty >= rawBasis` — then the whole leg. |
| `:1861` | the leg is settled first; mode 1 settles with `allowBankrupt = false`: a bankrupt leg fails 107 (mode 0 only). |
| `:1891` | every other open leg of the victim must have been refreshed in this slot (unchanged). |
| `:1895` | the **whole** leg must be liquidatable: `shortfall > 0 || eq < cachedMm`, `eq = freeCap + legLock + posPnl`. Healthy -> 116. |
| `:1900-1912` | fee on the **closed** notional only: `maxFee = closedNotional x liqFeeBps`, `fee = min(max(deficit, maxFee / 4), maxFee, freeCap + legLock)`. Paid from the victim to the liquidator's **token account**, not into the takeover portfolio. |
| `:1916-1923` (#107) | partial close only: after the fee the remainder must satisfy `postAvail > 0`, `postAvail + posPnl >= remMm`, `remMm >= minMm`; else 103. There is no "minimum remaining size" beyond the `minMm` floor ($1). |
| `:1944-1970` | liquidator side: its leg on the market must be FLAT or on the victim's side (121) — one portfolio can serve both sides only if it is flat in between; the leg is settled, credited `rawClose` **at the current K** (no discount, no equity transferred), then `requirePortfolioIm` (`:374-377`): `capital + totalLockedMm >= totalIm`, every open leg fresh and fully locked. |
| — | Nothing blocks a second slice in the same slot except `:1895`: after an accepted partial the leg is healthy by construction, so the second Liquidate fails 116 until the oracle moves again. |

Consequences: `qMin` (smallest slice that restores the victim) ≈ `deficit / (MM − liqFee)` of notional; `qMax` (largest the
takeover portfolio can margin) = `capital / IM` of notional. A slice exists while `qMin <= qMax`, i.e. while
**deficit <= capital x (MM − liqFee) / IM = 0.475 x capital**. Past that the leg is out of reach of that capital until it
is bankrupt (mode 0, the buffer pays).

## A. The slice algorithm (`src/lean/liquidator.ts`, `scripts/_lean-liquidator.ts`)

Per tick, for each solvent under-margined leg (v2: takeover is its only liquidation):

1. `planTakeoverSlice` — on the exact simulation of both sides of the instruction (`simLiquidationBundle` with `reqQty`,
   new `simTakeoverCredit` for the liquidator's portfolio): the whole leg if its IM fits; else the **largest quantity
   whose IM fits** the takeover portfolio's equity less `TAKEOVER_SAFETY_BPS` (default 100), found by bisection —
   provided it is `>= qMin`. Otherwise the leg is reported `ALARM UNSERVED` with the reason (`deficit-too-large`,
   `no-capital`, the portfolio holds the other side, a stuck slice) and is re-planned every tick (no backoff).
2. `Liquidate(mode 1, reqQty)`; prediction vs the on-chain event is logged (`prediction MATCH`).
3. Unload in the **same tick** (`planUnload`): mode-1 closes with a limit against inventory the AMM holds on the other
   side (unbanded at dcf6996), the rest as mode-4 fills, each `<= maxFillQty`, never more than we hold, until the AMM's
   `maxInvQty`. Every fill is simulated first; on a failure (604 band, 300 feed age, 130 limit, cap reached) nothing is
   sent, the slice is **kept**, `ALARM HOLDING` names the reason and the kept leg's own margin, and — default
   `TAKEOVER_WHEN_STUCK=stop` — no further slice goes into that portfolio on that market until the unload works.
4. Next tick: the victim is healthy (#107); the next slice follows when the mark has moved on.

Config: `TAKEOVER_SLICE=on` (default) | `off`, `TAKEOVER_SAFETY_BPS=100`, `TAKEOVER_WHEN_STUCK=stop|continue`,
`UNLOAD=on` (default when the manifest names an AMM: `markets.{SYM}.amm` or `ammVault`) | `off`,
`UNLOAD_SLIPPAGE_BPS=100`, `UNLOAD_MAX_FILLS=8`. One shared portfolio: `LIQ_PORTFOLIO` or the manifest's
`liquidator.portfolios.shared` (runbook: `LIQ_LAYOUT=shared LIQ_USD=<usd>`). "Keep the slice if it is profitable or
hedged" is not implemented: `UNLOAD=off` keeps everything.

Also fixed while testing: the keeper's simulation carried no nonce (two identical instruction lists on one blockhash
came back "AlreadyProcessed" and were counted as failures — the 39 "failed" refreshes in `liquidator-B.txt`); a
takeover that fails is retried after 1–8 s instead of 15 s–10 min.

Unit tests (`tests/lean/liquidator.test.ts`, +5): sizing at the round-5 numbers ($278 -> 72.7% slice, $38 -> 9.9%),
the `qMin <= qMax` window and its closed form, the liquidator's own leg, a full slice loop to +50% without bad debt,
the unload plan. `scripts/_lean-takeover-model.ts` runs the same planner offline over capital / speed / cycle / cap.

## B. Feed-age trigger (`src/lean/quote-trigger.ts`, `quote-keeper.ts`, `pyth-keeper.ts`, `scripts/_lean-quote-keeper.ts`)

`FEED_MAX_AGE_S` (default 30) / `FEED_AGE_LEAD_S` (default 10): on the adapter (Pyth) path the keeper reads the price
account every tick and, once it is `FEED_MAX_AGE_S − FEED_AGE_LEAD_S` = 20 s old, pushes with a **forced post**
(post + crank, 2 transactions) — regardless of `THRESHOLD_BPS`, `MIN_INTERVAL_MS` and the hourly brake; a gap push
that is going out anyway is turned into a posting one. Budget: the posts of a flat market are added to the governor's
mandatory reserve (so move pushes are throttled first) and are still sent while the governor is "exhausted"; they stop,
with an ALARM, only when the bucket is **empty** (the 24 h budget itself is spent). `FEED_MAX_AGE_S=0` turns it off.

- Runbook: the OracleAmm ctx's `maxFeedAge` is now `AMM_MAX_FEED_AGE` = **300 s** (the adapter keeps its own 60 s).
  The deployment below was created with it (`ammVault.markets[].maxFeedAge: 300`).
- `scripts/lean-r5-keepers-start.sh` (new; settings file `~/.lean-r5-keepers.env`, never the r4 one): `THRESHOLD_BPS=4
  MIN_INTERVAL_MS=2000 MAX_PUSHES_PER_HOUR=1800 BUDGET_SOL_PER_DAY=0.5 FEED_MAX_AGE_S=30`, v2 manifests only.
- **Side effect to know** (liquidator): `TAKEOVER_SLICE` and `UNLOAD` default to on for every manifest that names an
  AMM, `lean-mainnet-r4.json` included. The r4 manifest has no takeover portfolio, so nothing changes there unless the
  r4 liquidator is started with `LIQ_PORTFOLIO*`; then set `TAKEOVER_SLICE=off UNLOAD=off` to keep its old behaviour.
  `proof/2-r4-mainnet-readonly-check.txt`: both changed keepers still read the r4 deployment (dry, nothing sent).
- **Side effect to know** (keeper): the default is in the keeper itself, so the r4 keepers (Pyth-fed too) will also post on age
  after their next restart from this code — about 4,200 posts per day per market, ~0.043 SOL/day each at 5,000
  lamports per signature (more with the priority fee), against their 0.35 SOL/day budget. Put `FEED_MAX_AGE_S=0` into
  `~/.lean-r4-keepers.env` to keep them as they are.

## C. Devnet proof

Fresh dcf6996 deployment, on-chain hashes == the build (`proof/1-devnet-deploy.txt`, 34 ok / 0 failed): percolator
`2V7tfLTrMCL9x5vYujKDftFwgtQhJMbXD73UEiWSbmFD`, manifest `manifest-v2-devnet-takeover.json`, keys
`~/.config/solana/lean-dcf6996-takeover-devnet/`; `PRIZE_USD=694.20 LIQ_USD=38 LIQ_LAYOUT=shared BUFFER_USD=694.20
BUFFER_AUTH=none PRIZE_LEVERAGE=2 AMM_CAPS=prize` — **mainnet scale, 1:1** (at 1/100 the $1 `minMm` floor would
dominate every slice).

### Takeover runs (`scripts/_lean-v2-takeover-devnet.ts`, `lean-v2-takeover-devnet.sh`; `proof/takeover/`)

The task said "operator-oracle market"; that cannot have an OracleAmm (`initAmmMarketsLoop :682-693` pins every slot
to the market's oracle-adapter PDA). The two test markets are therefore adapter-fed from a **Custom feed account we
write** (`lean-devnet/mock-feed`): each step is `[feed write, adapter crank]`, the mark follows under the program's
own clamp, and the AMM reads the same feed. Round-5 parameters (IM 2000 / MM 1000 / liqFee 50 / maxMove 5, minMm $1,
front 5000, funding on), insurance $694.20, buffer $694.20 with bufferAuth zero, tight AMM profile, 2x prize long and
short of $694.20 opened against each other (29,284 / 29,269 units at ~$47.4k), one shared takeover portfolio of
$37.86. The liquidator is the production keeper, `--live`, defaults, `POLL_MS=1500`.

| | run A — runbook AMM cap | run B — AMM cap = the position |
|---|---|---|
| AMM `maxInvQty` / `maxFillQty`, LP | 14,642 (50% of the position) / 2,091, $694.20 | 29,269 (100%) / 4,181, $1,388.40 |
| drive | +36% -> +41% at 0.65 bps/slot, 12 s with the feed 40 bps ahead, hold, -> +50% at 0.66 bps/slot | +36% -> +44% at 0.67 bps/slot (2.8 bps/s, 1.7%/min), -> +52% at 1.16 bps/slot (4.8 bps/s, 2.9%/min); then 45 s with the feed 40 bps ahead at 2.40 bps/slot (10 bps/s) to +58.9% |
| first slice | at +36.4%, ~9.9% of the position (no slice fell due during the 12 s lag phase) | +36.37%: 2,897 units = 9.89%, deficit $0.32, fee $0.32 |
| slices / unload fills | 6 / 11 (14,642 units) | 8 / 8 (21,503 units = 73.5%) to +52%; 9 / 9 (23,840 = 81.5%) to +58.96% |
| victim below MM | 5 times, cured after 7–8 slots (1.8 s), the mark moved <= 5 bps meanwhile; then from +47.3% **unserved** | 8 times, cured after 4–9 slots (1.0–2.4 s), the mark moved <= 25 bps meanwhile |
| what stopped it | AMM cap reached at +45.03%: 733 of the 6th slice unloaded, 1,861 units kept, `TAKEOVER_WHEN_STUCK=stop` | nothing up to +52%; in the lag phase 18 unload attempts rejected 604 over 26 s, slice kept, unloaded 7 s after the feed stopped leading |
| end state | +50.00%: victim short 12,781 (43.6%), eq $72.60 vs MM $90.89 — **below MM, solvent**; takeover portfolio holds 1,861 (eq $31.38 vs MM $13.23) | +58.96%: victim short 5,429 (18.5%), eq $44.52 vs MM $40.94 — **healthy**; takeover portfolio flat |
| takeover capital | $37.87 -> $35.82 (+ $4.45 unrealised loss on the kept slice) | $37.86 -> $34.69 after 8 slices (−$0.40 per slice ≈ 21 bps of its notional: AMM edge + conf pad + the mark's move before the unload); -> $30.16 after the kept slice |
| liquidation fees earned (token account) | $4.14 (6 slices) | $5.06 (8 slices), $5.92 (9) |
| AMM LP | short 14,642, equity $694.20 -> $623.48 | short 23,840, equity $1,388.40 -> $1,220.65 |
| bad debt / buffer / `cumBadDebtPaid` | 0 / $694.20 / 0 | 0 / $694.20 / 0 |
| conservation `V == SPL == C+I+R+S+Rew+B`, every iteration | 1,618 ok, 0 deviations | 1,982 ok (lag phase included), 0 deviations |

Files: `../takeover-setup-*.txt` (in `proof/`), `drive-*.txt` (every event with mark, slot, time), `liquidator-*.txt` (the keeper's log, every
transaction signature), `report-*.txt`, `takeover-*.json` (state, phases, episodes), `takeover-*-rows.json` (one row
per iteration), `manifest-takeover-*.json`. `report-B.txt` is the state after the lag phase; the +52% state is in
`drive-B.txt` (04:52:28).

What the runs do **not** show: a mode-1 unload against opposite AMM inventory (the AMM was flat or short like us —
the round-5 layout; the path is unit-tested and was probed in `../dcf6996`), a bankruptcy (neither victim got there),
both markets liquidating at once out of one shared portfolio (the launch layout: the second plan of a tick now uses
what the first takeover left of the portfolio — coded after the runs, not exercised on chain), and the true top speed in the "unload works" regime (my
driver reached 1.3 bps/slot with the feed <= 5 bps ahead; 2.4 bps/slot only with the feed 40 bps ahead).

### The race: unwind rate vs how fast the price can run

- One slice per "below MM" episode, by construction (#107). A slice of fraction `x` of the remainder buys a cushion of
  about `x x (MM − liqFee) / ((1 − x)(1 + MM))` of the mark: $38 at the liquidation point = 9.9% -> **~97 bps** (measured: the
  2nd slice came 106 bps of the mark after the 1st, the following ones every 105–220 bps as the remainder shrank).
- Keeper capacity: detect -> takeover landed in 4–9 slots, unload landed ~2.5–3.5 s after it: one full cycle in
  **~4–6 s**, i.e. it could take ~10% of the position every ~5 s (**~100% of the position per minute**) if the
  program allowed back-to-back slices. Needed at the mark's top speed (2.5 bps/slot = 6.25 bps/s on mainnet, 3.75%
  per minute): one ~10% slice every ~100–200 bps = every 40–80 slots — **~20–40% of the position per minute**.
- So with a working unload the loop is faster than the clamp: the censorship margin of an untouched leg (K = 421 slots
  from "liquidatable" to bad debt) is not consumed at all — each episode was cured within 9 slots.
- It loses the race in two cases. (a) The keeper is late by more than the **reach** of its capital: $38 -> 85 bps =
  33 slots at top speed (13 s on mainnet), $76 -> 171 bps = 69 slots (28 s); after that no slice of that size
  restores the leg and it runs on to bankruptcy (~400 more slots at top speed). (b) The unload is impossible — and at
  top speed it is, because the mark only runs at the clamp when the feed is ahead of it: the first slice is kept,
  `stop` ends the loop, and the remainder has one cushion (~100–200 bps, 40–80 slots) plus its 10% MM left. A fast
  one-way move of more than ~10% beyond the liquidation point with the feed leading the whole time ends in bad debt
  whatever the takeover capital below the whole-leg IM ($379).

### Capital

`npx tsx scripts/_lean-takeover-model.ts` (the keeper's planner, offline):

| takeover capital | slice at the liquidation point | reach past it | slots at top speed (mainnet s) |
|---|---|---|---|
| $19 | 4.96% | 42 bps | 17 (7 s) |
| $38 | 9.93% | 85 bps | 33 (13 s) |
| $57 | 14.90% | 128 bps | 51 (20 s) |
| $76 | 19.87% | 171 bps | 69 (28 s) |
| $139 | 36.34% | 313 bps | 125 (50 s) |
| $278 | 72.68% | 627 bps | 251 (100 s) |

- $38 worked on devnet because the keeper cured every episode within 2.4 s. $19 leaves 7 s of slack on mainnet for
  detect + land — too thin for a 5 s poll.
- Erosion: ~$0.40 per slice (1% of $38); the liquidation fee ($0.3–0.9 per slice) more than pays for it but lands in
  the liquidator's token account — it has to be redeposited by hand. One kept slice through a 250 bps run of the mark cost $4.53.
- BTC and ETH shorts sit at the same leverage: in a market-wide move both become liquidatable together and share the
  portfolio (its free equity is used by whichever is planned first).
- Recommendation: **$80 shared as the minimum** ($40 per market if both go together; 28 s of reach for a single one),
  `POLL_MS` 2000 or lower for the liquidator, and redeposit fees. $150 if it is affordable. More than ~$380 buys
  nothing for one leg.
- The decision that matters more than the dollars: **the AMM's capacity**. With `maxInvQty = PRIZE / mark` the slow
  unwind ends at +45%; `2 x PRIZE / mark` (the position size) carried it to +59% here. The price is that the LP
  inherits the short: run B's LP is short 81.5% of the position and $168 down at +59%.
- **Run B's AMM is more than a doubled `maxInvQty`.** The matcher also caps each market's inventory notional at
  `LP equity x maxUtilBps / 10^4 / nAllowed` (`OracleAmmMatcher.lean:31`, 603 beyond). Run B: one market, $1,388.40 ->
  $2,777 of room (it used $1,550 at +52%, $1,797 at +59%). The mainnet ctx has TWO markets on the same $1,388.40 LP:
  **$1,388 per market, shrinking with the LP's losses** — about 63% of one position near +48%. So on the mainnet
  layout a doubled `maxInvQty` alone would stall there (not run on chain); reaching run B's result also needs about
  $1,000 more LP capital (or a one-market ctx per market). Run A's cap ($1,388 on $694.20, one market) did not bind.

### Feed-age run (`scripts/lean-v2-feed-age-devnet.sh`; `proof/feed-age/`)

15 minutes on the same deployment's Pyth markets (AMM ctx `maxFeedAge` 300 s). BTC keeper with `THRESHOLD_BPS=500`
(no gap push can fire: the "market that does not move"), ETH keeper with the round-5 defaults; both
`FEED_MAX_AGE_S=30`, budget governor 0.5 SOL/day. A read-only sampler read `[price account, Clock sysvar]` every
second; the AMM probe simulated fills every 8 s.

| | BTC (age pushes only) | ETH (round-5 defaults) |
|---|---|---|
| samples / failed reads | 900 / 0 | 900 / 0 |
| posts seen | 43 | 58 |
| age by the cluster clock: max / median / p99 | **26 s** / 12 s / 22 s | **24 s** / 10 s / 22 s |
| age by this host's clock, max | 27.6 s | 25.7 s |
| samples older than 30 s | 0 | 0 |
| keeper pushes | 47, all `feed-age` (1 send failure: the 26 s) | 71, of them 27 `feed-age` |
| AMM probes: open buy / sell OK, any 300 | 101 / 101, **0** | 101 / 101, **0** |
| cost | 96 signatures in 16 min -> 0.043 SOL/day at devnet fees | — |

The mode-1 exit columns of the probe are 0 / 101: the AMM was flat (125), as in `../dcf6996`. Not tested on chain:
the empty-budget stop (unit-tested).

## Checks

`npm run test:unit` 292 / 292 (284 at 2e4d694 + 8 new), `npm run typecheck`,
`npm run typecheck:tests` clean. `tsconfig.scripts-check.json` (now also the new scripts and the quote keeper) reports
only the two `bs58` declaration errors it reported before.

## Open

1. AMM cap vs slow unwind (above) — a launch decision, frozen at ctx creation.
2. No automatic redeposit of liquidation fees into the takeover portfolio.
3. A kept slice is the keeper's own ~5x position: it alarms when that leg is below MM, it cannot liquidate itself.
4. `TAKEOVER_WHEN_STUCK=continue` and "keep if profitable / hedged" were not exercised on chain.
5. Netting the AMM's inherited short against our own long prize portfolio (a mode-1 close by the prize owner) would
   free the cap; it needs the prize key and changes the prize layout — not done, not automated.

## D. External reports before launch: percolator-cli #132 and percolator-lean #24 (2026-12-07)

Both were read as untrusted text; every claim was checked against our code at `3a47aeb` and the dcf6996 source, the
fixes are our own code. Nothing was sent to mainnet, the r4 keepers were not touched.

### percolator-cli #132

| # | claim | verdict | source | fix |
|---|---|---|---|---|
| 1a | the unload ignores the OracleAmm's utilisation limit (603) | **REAL** | `OracleAmmMatcher.lean:950-960`: an inventory-increasing fill needs `ceil(postInv x max(mark, feed) / 1e6) <= floor(floor(lpEquity x maxUtilBps / 1e4) / nAllowed)` and is rejected, not clamped. `planUnload` (`src/lean/liquidator.ts:1010-1039` at 3a47aeb) knew `maxInvQty` only; a 603 marked the whole slice stuck (`_lean-liquidator.ts:666-681`) | `ammUtilMaxInv`, `planUnload({ util })`: mode-4 fills are cut to `min(maxInvQty, utilisation limit)`; `doUnload` feeds it the LP's equity after settling its legs, `max(mark, feed)`, `UNLOAD_UTIL_MARGIN_BPS` (30), and halves a fill the simulation still rejects with 602 / 603 (up to 4 times) |
| 1b | `legEffQty` instead of `rawBasis` for the AMM's inventory | **REAL, only on a side with an ADL haircut** (after a buffer-covered bankruptcy, `Program.lean:1980-2007`) | the matcher's inventory is `LegOff.rawBasis` (`OracleAmmMatcher.lean:810-812`), a mode-1 close is capped at `floor(rawBasis x oi / rawSide)` (`Program.lean:1432-1437`), a mode-4 fill against opposite inventory under ADL is 600 (`OracleAmmMatcher.lean:910`) | `lpRawQty` for the caps, `legClosableQty` for the mode-1 part; 600 / 602 / 603 are named in the log |
| 2 | `planTakeoverSlice` assumes the victim's side is monotone | **REAL** (the counterexample checks out) | `Program.lean:1914-1923`: `remMm = max(ceil(remNotional x mm), minMm)`; once the remainder's MM is at the floor only the fee grows. $11 leg, $1.04 behind it: 50% passes, 95% and `rawBasis - 1` fail | the accepted quantities are a window `[qMin, qTop]` around the point where the floor starts; the slice is `min(qMax, qTop)`. Identical plans wherever the old one was feasible (prize scale: `qTop = rawBasis - 1`) |
| 3a | the quote keeper has no cluster / ABI assert | **REAL as a missing guard** (a manifest of the other cluster normally fails at the first Market read; it would matter with the same keys on both clusters) | `scripts/_lean-quote-keeper.ts:160-187` at 3a47aeb | `assertCluster` (genesis hash), market owner + size, `assertManifestAbi`, before any key is loaded, in `--dry` too. `proof/issue132/quote-keeper-asserts.txt`: r4 manifest on mainnet starts as before; devnet manifest on the default RPC and r4 manifest on a devnet RPC are refused |
| 3b | `--health` ignores the price account's age in round-5 mode | **REAL** | `QuoteKeeper.health()` looked at the mark's age only; `feedWriter` is null in Pyth mode | degraded (1) while the price account is older than `FEED_MAX_AGE_S` or the feed-age push is stopped by the budget; the age is counted from the last publish time read, so it grows when the reads stop. Off with `FEED_MAX_AGE_S=0` |
| 4 | `snap.markets` is not refreshed after a mode-0 liquidation (fixed for v2 manifests only; r4 unchanged) | **PARTLY** (LOW) | true (`_lean-liquidator.ts:519-523`), but every send is simulated first: a slice sized on the old market is rejected and waits out a 1–8 s backoff — nothing wrong can land. A mode-0 liquidation carries no quantity | the Market is re-read after a landed mode 0 and the tick's remaining liquidations on it are re-evaluated (`replanAfterLiquidation`) |

Unit tests: +7 in `tests/lean/liquidator.test.ts` (the issue's $11 counterexample; the planner against trying every
quantity on 78 small leg / capital combinations; unchanged plans at prize scale; the utilisation limit against the on-chain inequality at the
limit and one past it; the clamp; the haircut side; the re-plan), the health code in `tests/lean/pyth.test.ts`. 299 / 299.

**Devnet** (`proof/issue132/`, the dcf6996 deployment above, a fresh market + ctx `TAG=U`: `AMM_CAP_PCT=100 LP_USD=150` —
maxInvQty 29,313, maxFillQty 4,187, LP $150 at `maxUtilBps` 20000 over one market: the utilisation limit, ~4,600 units,
is far below the inventory cap; takeover portfolio $37.86; `to:36.0@450,to:41.5@1100,hold:25`):

| | |
|---|---|
| slice 1, +36.6% | 2,899 units taken, unloaded whole (limit 4,622) |
| slice 2, +37.8% | 2,847 units taken; the plan sent **one fill of 1,642 = the room left** (limit 4,541 − inventory 2,899), it landed (`2NsheYfo…`); 1,205 kept: `ALARM HOLDING … the AMM's utilisation limit is reached (inventory at most 4541 = 20000 bps of the LP's equity … its inventory cap is 29313)` |
| before the fix | the plan was `min(held, maxFillQty)` against a maxInvQty room of 26,414: one fill of 2,847 -> 603, the whole slice kept (not replayed on chain). `old-plan-603.txt` shows only that the matcher rejects instead of clamping: at the END state (AMM at 4,541, its limit now 4,204) the old plan's fill of the 1,205 still held, with 24,772 of maxInvQty room, simulates to `Custom 603` |
| end, +41.5% | AMM short 4,541 (at its limit), takeover portfolio short 1,205 (eq $35.14 vs MM $8.08), victim short 23,567 below MM and solvent, no bad debt, buffer $694.20, 1,518 conservation reads OK |

The loop still ends when the AMM is really full (`TAKEOVER_WHEN_STUCK=stop`): that is the AMM's capacity (section C,
"Capital"), not the bug. The bug was that a fill larger than the room was rejected whole while room was left.

### percolator-lean #24 — **REAL** (proof-assumption gap + a stale field), no funds at risk

- `sweepResolvedDust` (`Program.lean:133-172`) does everything under `if totalPosPnl == 0` (`:134`), the
  `insFronted := 0` of `:151` included. `handleResolveMarket` (`:2071-2091`) sets RESOLVED (`:2089`) and calls it
  (`:2090`): with pending winner PnL the front stays. `handleClaimResolved` (`:2093-2126`, no signer: permissionless)
  ends with the same sweep, so the last claim clears it.
- `hResZeroF : status m2 = RESOLVED -> insFronted m2 = 0` is a **hypothesis** of
  `core_mktInsStepLaw_refines_insPoolTrace` (`Verify/T11InsuranceModule.lean:3106`), of the `coreMktStep` constructor
  (`:3294`) and of `CoreMktStep.step` (`Verify/ProofD_CalleeLinkedModules.lean:2223`); nothing discharges it from the
  program. A Resolve (or a non-final Claim) step with `totalPosPnl > 0` and an unpaid front is outside what T11 covers.
- Reachable only after bad debt the buffer did not cover: every loser payment and every buffer charge repays the front
  first (`creditMarketFromLoser :522-533`), so a front that survives to Resolve means the buffer ($694.20 per market in
  round 5) was exhausted. That unpaid front is lost to the insurance LPs by design (it was paid to winners); #24 does not
  change the amount.
- What the stale field does: nothing to funds. InsuranceModule Withdraw pays `shares x I / totalShares` from the cash
  `I` (`InsuranceModule.lean:544-545`), core WithdrawInsurance checks `amount <= insurance` only (`Program.lean:1228`), Deposit
  (the only place that prices at `I + F`, `:424-427`) cannot run: core DepositInsurance rejects a RESOLVED market
  (`Program.lean:1194`). TombstoneMarket needs `insFronted == 0` — and `totalPosPnl == 0` (`:2128-2140`), which already
  requires the same claims. The orphan-buffer sweep (bufferAuth zero -> rewards / insurance, `:159-172`) sits in the
  same `totalPosPnl == 0` block and waits for the last claim with or without the proposed fix.
- Fix (one line): `storeU64 mData MktOff.insFronted 0` in `handleResolveMarket` right after `STATUS_RESOLVED` (or move
  the line out of the `totalPosPnl == 0` block of `sweepResolvedDust`); then `hResZeroF` holds for every step.
- Devnet (`scripts/_lean-v2-issue24-devnet.ts`, `proof/issue24/run.txt`, market `st.market` in `issue24.json`): insurance
  $0.50 at maxFrontBps 5000, no buffer; the long's $0.20 gain is fronted, $0.30 more stays pending, the bankrupt short
  repays $0.05 -> WINDDOWN; ClearDeadLeg, ResolveMarket: **RESOLVED with insFronted $0.15, totalPosPnl $0.30**.
  There: TombstoneMarket 119, WithdrawInsurance of the whole cash $0.35 would pass, DepositInsurance 101. After
  ClaimResolved of the long: insFronted $0, totalPosPnl $0.
- Round 5: not a launch blocker. Our keeper realizes pending PnL before it resolves (`planWindDown`: realize, then
  resolve), but ResolveMarket is permissionless; if somebody resolves early, the winners' ClaimResolved (anyone can send
  it; `scripts/lean-mainnet-r4-unwind.ts` does for our portfolios) clears the field. The liquidator does not crank
  ClaimResolved on a RESOLVED market.
