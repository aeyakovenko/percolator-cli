# percolator-lean dcf6996 — client port, round-5 parameters, devnet smoke and rehearsal (2026-12-07)

Upstream head `dcf6996` ("Pass openCapBps to matchers and unband reduce-only OracleAmm exits") replaces `d6d9c11` as
the client's `abi: "v2"` table. It is the fix for the finding in `../d6d9c11/README.md` (issue #20 had not reached the
OracleAmm). Nothing was sent to mainnet. The r4 (e3e534d) tables, builders and parser output are untouched
(`tests/lean/fixtures/r4-golden.json` unchanged, golden test passes).

## Verdict

**READY for the round-5 launch at these parameters**, with two things to know first (below).

| | value | measured on devnet |
|---|---|---|
| IM / MM / liqFee | 2000 / 1000 / 50 bps | |
| maxMoveBps | **5** (top mark speed 2.5 bps per slot) | censorship **K = 421 slots** (~168 s) from "liquidatable" to the first bad debt (MM 500: 205) |
| opening cap = matcher band | `min(8 x 5, 2000 − 1000)` = **40 bps** | bilateral open at 40 bps OK, one atom beyond 130; AMM opens with mark == feed OK at maxMove 4, 5 and 6 |
| AMM profile | "tight": edge 5 bps at rest, 15 bps worst case; conf pad 100% | opens on the feed's side accepted up to a lag of **17 bps**, rejected from 26–27 bps (conf 3.5–5.5 bps); mode-4 reducing fills to 30 bps |
| AMM caps per market | `maxInvQty = $694.20 / mark` (BTC ~14,790, ETH ~474,000 units at the DRY's prices), `maxFillQty = maxInvQty / 7` | rehearsal at 1/100 scale: 21 / 677 units filled and closed |
| taker's reduce-only close (mode 1, with a limit price) against AMM inventory | no band | accepted at every lag probed, **−304 … +299 bps** |
| maxFrontBps, insurance, buffer | 5000; InsuranceModule pool, cooldown 0, InitPool in the market's tx; buffer $694.20 per market, bufferAuth zero | smoke FRT at 5000; rehearsal deployment verified |
| program upgrade authority | **kept** (the funder key) on all five programs | recorded in the manifest per program, printed by the DRY |

To know before `--live`:

1. **"Unbanded exit" means: against inventory the AMM holds on the other side.** A mode-1 close needs both sides to
   reduce; against a flat AMM the core answers 125 legNotFound, against an AMM on the same side 121 invalidSide. A
   position opened against the AMM can always be closed against it; a position opened bilaterally (our four prize
   portfolios against each other) can leave through the AMM only as a mode-4 fill, inside the 40 bps band.
2. **The Pyth keeper has no heartbeat for the AMM's feed age — decide `maxFeedAge` before the ctx is created.** The
   OracleAmm rejects (300) every fill, mode-1 exits included, when the price account is older than its `maxFeedAge`
   (60 s in the runbook; frozen at ctx creation, the program allows up to 300). The keeper pushes on a mark gap, so
   in a flat minute nothing is posted. Rehearsal, age of the price account at the 230 probes: median 10–11 s; older
   than 30 s on 22, than 40 s on 11, than 50 s on 5, than 60 s on **1** (BTC, 64 s -> 300). The keeper's own
   heartbeat reported "AMM unavailable 0s" throughout: it does not see this. Anyone can post the Pyth update
   themselves. Options: an age trigger in the keeper (~40 s; not implemented), or a longer `maxFeedAge`.
   **Done since: both** — `../dcf6996-takeover/README.md` (FEED_MAX_AGE_S 30, ctx maxFeedAge 300; devnet max age 26 s).
3. **The keepers must be started with settings for maxMove 5**; the defaults are the maxMove-100 values and would
   throttle. Rehearsal env per market: `ORACLE_SOURCE=pyth THRESHOLD_BPS=4 MIN_INTERVAL_MS=2000
   MAX_PUSHES_PER_HOUR=1800` (it sent ~280 price pushes per hour per market in a quiet market; the default brake is
   120 per hour, the default threshold 10 bps, the default minimum interval 10 s). Do not raise the threshold
   without an age trigger: fewer pushes mean an older price account (point 2). Liquidator: `WINDDOWN_CLOSE=on
   BUFFER_MIN_USD=<alarm floor>`, `FIREWALL_REFRESH_BPS` default 2500.
4. **$278 does not cover a takeover of our own short prize position.** A takeover needs IM at the mark where the leg
   becomes liquidatable: the 2x long is liquidatable ~44% below entry (notional $771, IM $154 — covered); the 2x short
   ~36% above entry (notional $1,893, **IM $379**). With $278 the short-side portfolio cannot take that leg over; it
   stays unserved until it is bankrupt at +50% (mode 0, the buffer pays the shortfall). Computed from the margin
   rules and printed by the DRY; a takeover at these margins was not run on dcf6996 (the a603814 run showed the
   "capital < initial margin needed" refusal). $380 per side would close it ($760 instead of $556).
   **Superseded: the keeper now takes legs over in slices** — `../dcf6996-takeover/README.md` ($38 shared walked the
   short to +59% on devnet; the AMM inventory cap and the mark-vs-feed lag are what limit it, not the capital).

## What changed d6d9c11 -> dcf6996 (read from source)

Outside `Percolator/Verify/`, the docs and the LiteSVM runner: `Program.lean` (7 lines) and `OracleAmmMatcher.lean`
(4 sites). **No account size, offset, opcode or error number changed.** `percolator.so` and `oracle_amm_matcher.so`
have new hashes; the other seven ELFs are byte-identical to d6d9c11's.

| item | d6d9c11 | dcf6996 |
|---|---|---|
| what `TradeWithMatcher` writes into each matcher offer (u64 @40) | `Market.maxMoveBps` | `min(8 x maxMoveBps, imBps − mmBps)` — `Program.lean:2342-2348`. Applies to every matcher (OracleAmm band, PropAMM clamp) |
| OracleAmm, mode-1 fill where the AMM reduces its inventory | 604 outside the band, clamped onto it inside | **no band, no clamp**: fills at the worst-of-two reference (max / min of mark and feed, ± conf) ± `reduceSpread − skew` — `OracleAmmMatcher.lean:926-930, 943-947` |
| OracleAmm, mode-1 fill where the AMM would take new inventory | 604 outside the band | the matcher no longer bands it (`:1041-1042, 1054-1055`) — but the core does not allow that fill (125 / 121) |
| OracleAmm, mode 0 / 4 fills, a reducing mode-4 fill included | 604 outside the band | unchanged, the band is now the opening cap |
| core clamp on a matcher close | exempt with a non-zero limit price | unchanged (devnet: without a limit 130 beyond the cap) |
| cargo tests | 53 | 54 (`boring_54`) |

## Build

`/home/ubuntu/build-tree/dcf6996/2cf9ab1/`, GitHub tarball of the exact commit, lean-svm **2cf9ab1** (still its head;
the docs still name 2d4ad2f). No source was modified. `scripts/build-and-test.sh` **exit 0** in 15m27s: 17 / 17
LiteSVM suites, `cargo test --release` 54 passed, 0 failed. All 9 ELFs == `MainnetFacts.lean`.

| binary | size | sha256 (== `V2_*_ELF_SHA256`) | vs d6d9c11 |
|---|---|---|---|
| `percolator.so` | 103536 | `395fdd2fce72761efe021f1badef6dfac6266c77842485c4d4584962c2df0e93` | new (was 103480) |
| `oracle_adapter.so` | 20048 | `aa40b29e832eca748e04271ed3cd5b28551b21d65cb2ef78c533e589a0715cba` | same |
| `reward_module.so` | 23560 | `7f067ab8dfc04e8c7bd3ccbcdf996bd19b493b300cbb8f1298986a60755a279c` | same |
| `insurance_module.so` | 15824 | `f9114dfcbe44acd451ae105ea9688d7fdd0b53f0252109cd6cff110d6a8071c2` | same |
| `oracle_amm_matcher.so` | 25248 | `943a6756eb1386f7f65536186e83856a0eb2b815dc1edb3e72e8cab5ccc571e1` | new (was 24976) |
| `percolator_vault.so` | 30944 | `0737a198fa2046ba1d3163c36f386652777069f628d0b587db66420c5163aa70` | same |
| `ewma_oracle.so` | 23408 | `daf3f3c476a46e65b125bed571dbec6a44e2470f4c08d35b8ed1dbf50f03b6d6` | same |
| `limit_matcher.so` | 16536 | `42a92ca709ee7f6cf967e8084a488af1b1568bcab28851ecdb06e77f778f69f5` | same |
| `matcher.so` | 7408 | `58ed5ca1e41944aa1b711ce5123af3781fe8791c9bea731b946f741758bc8f27` | same |

## Devnet

Three deployments on fresh program ids, on-chain sha256 == the build, upgrade authority = the funder:

| deployment | manifest | parameters | used for |
|---|---|---|---|
| percolator `G9BBntLRvBwJyCqLNwsbhUUC8eE88XnbMp3zrDgFjvgL` (keys `~/.config/solana/lean-dcf6996-devnet/`) | `manifest-v2-devnet.json` | maxMove 20 | the issue #20 check (its own markets) |
| keys `~/.config/solana/lean-dcf6996-smoke-devnet/` | `manifest-v2-devnet-smoke.json` | the round-5 defaults: IM 2000 / MM 1000 / maxMove 5, tight AMM, front 5000, buffer $5, bufferAuth wallet | the smoke |
| percolator `A1KKcgeNiuiKUJhDKrhkqmPXKGauiWjiXPtnjfgUo9QP` (keys `~/.config/solana/lean-dcf6996-r5-devnet/`) | `manifest-v2-devnet-r5.json` | the mainnet layout at 1/100: 10 targets of $6.942, bufferAuth zero, 2x prize positions, liquidator portfolios $2.78, AMM caps by the mainnet formula | the rehearsal |

### Issue #20 check (`scripts/lean-v2-issue20-devnet.sh`; `proof/8-issue20-check.txt`, `issue20-issue20-*.txt`, `gate-issue20-*.json`)

**1. AMM with mark == feed** (each market's own adapter cranked onto the feed; conf 3.7–4.2 bps):

| maxMove | core cap = matcher band | tight buy / sell | min-profile buy / sell | mode-4 reducing fill | mode-1 exit with a limit | bilateral open at the cap / 1 atom beyond |
|---|---|---|---|---|---|---|
| 4 | 32 | OK / OK | OK / OK | OK | OK | OK / 130 |
| 5 | 40 | OK / OK | OK / OK | OK | OK | OK / 130 |
| 6 | 48 | OK / OK | OK / OK | OK | OK | OK / 130 |

(d6d9c11: every AMM cell 604.)

**2. AMM under lag, maxMove 5** (11 markets created 6–300 bps away from the feed and not cranked; 33 rows; lag read
from the price account at probe time; conf 3.5–5.5 bps):

| fill | accepted up to a lag of | rejected from |
|---|---|---|
| tight open on the feed's side (taker buys, feed above) | 17.2 bps | 27.1 bps (604) |
| tight open on the feed's side (taker sells, feed below) | 9.8 bps | 25.9 bps (604) |
| min-profile open on the feed's side | 30.1 / 29.0 bps | 47.2 / 41.9 bps (604) |
| mode-4 reducing fill (LP long, taker buys, feed above) | 30.1 bps | 47.2 bps (604) |
| **mode-1 exit with a limit price against the reducing LP** | **every lag: −303.9 … +299.0 bps** (33 of 33) | — |
| mode-1 exit without a limit price | 30.1 bps | 47.2 bps (core 130) |
| mode-1 exit against a flat LP | — | always 125 legNotFound |
| tight open on the other side | 72.6 bps (buy, feed below) / 50.3 bps (sell, feed above) | 301.0 / 295.8 bps (604) |

The band law is unchanged, with the cap in place of maxMove: accepted while `lag + conf + edge <= 40 bps`; the tight
profile's edge grows with the lag (25% surcharge), which puts its threshold near 22–24 bps at these confs. The open-
fill lag threshold is therefore **between 17 and 26 bps** (not resolved finer on chain).

**3. Censorship, maxMove 5** (operator oracle at the largest accepted step; K = `2 x updates − 1`, the fewest slots
in which those updates can land — derived from the on-chain update count and the pacing rule, not an observed slot
count: the script lands an update every 5–8 slots):

| IM / MM | liquidatable at | first bad debt at | further move | updates | **K** | ≈ time |
|---|---|---|---|---|---|---|
| 1000 / 500 | $94.647 | $89.895 | 502.08 bps | 103 | **205 slots** | 82 s |
| 2000 / 1000 | $88.778 | $79.887 | 1001.48 bps | 211 | **421 slots** | 168 s |

Identical to the d6d9c11 runs (the oracle path did not change). d6d9c11 also measured maxMove 10 / 12 / 20 at MM
1000: K 211 / 175 / 103. After each run the production keeper (`WINDDOWN_CLOSE=on`) liquidated the bankrupt leg,
closed the maker after the exit window and resolved.

### Why these parameters

- **MM 1000 / IM 2000** over 500 / 1000: twice the censorship window (421 vs 205 slots) and twice the keeper window
  (below); the cap is 40 bps either way (8 x maxMove binds, not IM − MM). Max leverage 5x instead of 10x.
- **maxMove 5** (issue #20's range is 4–6): 4 gives a 32 bps band, which the tight profile's worst case (15 bps edge +
  up to 8 bps of conf) leaves only ~9 bps of lag; 6 gives 48 bps and K ≈ 340. 5 keeps ~17–20 bps of lag for opens.
- **Cost side**: the mark can follow the feed at 2.5 bps per slot at best (3.75% per minute); each push moves it at
  most 5 bps, so a given move needs ~4x the pushes of maxMove 20. Rehearsal, THRESHOLD_BPS 4: 81 (BTC) and 74 (ETH)
  pushes in 17 minutes, ~6,700 per day per market, **~0.066 SOL per day per market at devnet fees** (9,877 lamports
  per push; with `PRIORITY_MICROLAMPORTS=2000` on mainnet somewhat more) — inside the 0.35 SOL/day budget for both.
  The default hourly brake (120) would have throttled this run: see the verdict, point 3.
- **Keeper window (Change 4)**: a leg's own cushion is 1000 bps of its notional at the last refresh; the liquidator
  refreshes at 25% of it (`FIREWALL_REFRESH_BPS`), i.e. after a 250 bps move — the mark needs 99 slots for that and
  399 for the whole cushion.

### Smoke (`proof/2-*`, `5-*`)

On the smoke deployment, i.e. **at the round-5 market parameters** for the Pyth markets (sections 0–6: cranks at
maxMove 5, an AMM fill through the tight ctx, cross margin, module insurance with open interest, keeper takeover).
The scenario markets (FRT, XA / XB, FC*, XW …, BUF) are operator-oracle markets at IM 1000 / MM 600 / maxMove 100 as
in every earlier smoke — their dollar amounts are calibrated to those margins; FRT runs at maxFrontBps 5000.

| file | what | result |
|---|---|---|
| `1b-devnet-deploy-smoke.txt` | runbook `--devnet` with the defaults | 34 ok, 0 failed |
| `2-devnet-smoke-run.txt` | sections 0–11b (through XQ) | **283 ok, 0 failed**, then the script died on an RPC error ("Blockhash not found") while setting up XU |
| `2b-devnet-smoke-resume.txt` | resumed: XU, 12 BUF, the read-backs | **80 ok, 1 failed** — the script, below |
| `3*-liquidator-keeper-*.txt` | the production keeper `--live --once`: TST takeover, cross takeover, XB bankruptcy (winds XB down), FCS wind-down | on-chain == predicted each time |
| `5-devnet-smoke-exit.txt` | `--exit` | **52 ok, 0 failed** |

- **The failed check ("PO with a BUFFER: XU")**: the transaction `XU.open-W1-LA` had landed when the first pass died,
  but its stage was not recorded, so the resume sent the open again: W1 and LA hold 1.0 instead of 0.5. The line
  itself reads `== predicted`: W1 +$17.00 (its whole gain), W2 +$8.50, the buffer paid X's $1.02 of bad debt ($2.00 ->
  $0.98). Only the script's fixed expectation (W1 +$8.50) is off. No program result.
- Conservation `V == SPL == C + I + R + F + B`, PotMutex and the front-counter identity after every step of both
  passes and the exit: 0 deviations. Every state change predicted by the client and equal on chain.
- Re-measured, same as d6d9c11: FRT at the 5000 cap (front $10.00, bad debt $2.02, buffer $1.00, unpaid front $1.02,
  market WINDDOWN in the liquidation, LPs out $1.021044 together); XB wound down by the keeper's own Liquidate; FCP /
  FCS / FCD $33.00 of $33.00; XW and XV $7.99 / $7.99 in both orders; **XQ $8.50 / $7.48** (the queue jump before a
  wind-down is still there); BUF: two bankruptcies paid by the buffer, exact cover -> WINDDOWN, 0 atoms of ADL dust.
- **Clean exit**: all positions closed, every LP receipt at 0 shares, C == 0, both deploy buffers withdrawn. Vault
  $10.747630 = insurance no receipt can claim ($10.740935) + reward pots 6,692 atoms + 3 atoms dust.
- `tests/lean/fixtures/v2-devnet.json` is the first pass's capture (after one AMM trade and one bilateral trade, and
  the FRT market right after its bankruptcy). The capture now runs only on a first pass.

### Round-5 rehearsal (`proof/9-*`, `10-*`, `rehearsal/`)

`proof/9-devnet-deploy-round5-rehearsal.txt` (`9b-*`: the same command after the run — it only re-reads, writes the
upgrade authorities into the manifest, and its four "failed" lines are the live state it no longer expects: prize
balances after fees and $0.011310 of ETH insurance fronted to the long that closed against the AMM): the runbook with `PRIZE_USD=6.942 LIQ_USD=2.78 BUFFER_USD=6.942
BUFFER_AUTH=none PRIZE_LEVERAGE=2 AMM_CAPS=prize` — **34 ok, 0 failed**: 5 programs, InitDex, BTC + ETH markets
(CreateMarket + InitAdapter + InitPool in one transaction each), module insurance $6.942 + buffer $6.942 per market
(bufferAuth zero), reward cfgs, shared ownerless tight AMM ctx with its LP ($13.884), four prize portfolios opened
against each other at 2x (BTC 295 units, ETH 9,485), two liquidator takeover portfolios, conservation.

`scripts/lean-v2-rehearsal-devnet.sh` then ran on its manifest for **17 minutes**: two Pyth keepers (`--live`,
THRESHOLD_BPS 4, MIN_INTERVAL_MS 2000), the liquidator (`--live`, `WINDDOWN_CLOSE=on`, `BUFFER_MIN_USD=1`), the
monitor, and a read-only probe every 8 s (`scripts/_lean-v2-amm-probe.ts`). During the run each long prize portfolio
bought `maxFillQty` from the AMM (`10b-*`) and afterwards closed it in mode 1 (`10c-*`: AMM flat again).

| | BTC | ETH |
|---|---|---|
| probes | 115 | 115 |
| AMM open buy / sell accepted | 114 / 114 | 115 / 115 |
| mode-1 exit of the long (after its AMM open) | 111 of 111 | 112 of 112 |
| mark-vs-feed lag at probe time | median 0.00, max 3.05 bps | median 0.00, max 2.76 bps |
| Pyth conf | 2.55–7.79 bps | 3.87–8.17 bps |
| keeper pushes (posted / crank-only / failed) | 81 (77 / 4 / 1) | 74 |
| keeper's "max gap" (all-time) | 5.26 bps (13.74) | 5.50 bps (11.88) |
| client quote model vs simulation | equal on 115 | equal on 115 |

- The one rejected BTC probe: 300, the price account was 64 s old (verdict, point 2).
- The short prize portfolio's mode-1 exit was 121 on every probe: the AMM held a short too (verdict, point 1); before
  the AMM open both exits were 125.
- Liquidator: 203 ticks, 0 failed, 5 portfolios / 6 open legs, nothing at risk, no refresh due, 0 SOL spent. Monitor:
  baseline line with both insurances, both buffers, the four prize portfolios, the LP and our insurance receipts; no
  alert in 17 minutes.
- Not part of this run: a liquidation or bankruptcy on the rehearsal deployment itself (its markets are Pyth-fed; the
  price cannot be driven). Those ran at the same parameters on operator-oracle markets: the two censorship runs above
  (bankruptcy, wind-down, resolve by the production keeper), and at the smoke's margins in the smoke.

## Mainnet DRY (`proof/6-mainnet-dry.txt`, reads only, nothing sent)

`LIQ_USD=278 BUFFER_AUTH=none`, defaults otherwise: 12 ok, 0 failed.

- Transactions, in order: 5 program deploys to new ids (upgrade authority = the funder, kept); InitDex; per market
  CreateMarket (155 B) + InitAdapter + InitPool in one transaction, InsuranceModule Deposit $694.20 + DepositBuffer
  $694.20 in one transaction, reward token accounts, InitReward, first Pyth crank; OracleAmm ctx + LP portfolio
  ($1,388.40); four prize portfolios ($694.20 each) and the two bilateral 2x opens (BTC ~29,580 units, ETH ~948,500;
  IM $277.68 each); two liquidator takeover portfolios ($278 each); verification.
- **USDC $7,498.00** = 8 x $694.20 ($5,553.60) + 2 buffers x $694.20 ($1,388.40) = **$6,942.00** + 2 x $278
  (**$556.00**). The funder holds $33.98.
- **SOL ~2.032 needed available, ~1.067 spent or locked** (program rent ~0.965, the same again in transient buffers,
  account rent, fees). The funder holds 15.249 SOL; the liquidator key holds 0 — fund it (~0.3 SOL) first.
- The DRY prints the trust line: the upgrade authority is kept on all five programs; every other role is zero or a
  PDA. `--live` writes `upgradeAuthority` per program (read back from chain) and at the top of the manifest.
  Draft README section: `ROUND5-TRUST-MODEL.md`.

`proof/7-r4-mainnet-readonly-check.txt`: oi monitor + liquidator (dry) on the live r4 manifest with this client.

## Open findings against dcf6996

Fixed since d6d9c11: the OracleAmm band (finding 1 there) and open item 5 of `/tmp/bugs.md` for positions opened
against the AMM.

New / to decide:

1. A mode-1 exit exists only against opposite AMM inventory (125 / 121 otherwise) — by construction of the core's
   close, now the only unbanded path.
2. The AMM closes (300) when nobody has posted the Pyth price for 60 s; the keeper does not post on age.
3. Docs still pin lean-svm 2d4ad2f; only 2cf9ab1 reproduces `MainnetFacts.lean`.

Unchanged (sources untouched): market end on an exhausted buffer; the queue jump before a wind-down (smoke XQ);
buffer extraction by self-dealing and its two-market route (the keeper's refresh is the defence); the carry-over
list in `../d6d9c11/README.md`.

## Client changes since the d6d9c11 port

- `src/lean/abi.ts`: v2 pinned to dcf6996, `V2_CODE` (percolator, oracle_amm_matcher), `caps.matcherBand`,
  `matcherBandBps`.
- `src/lean/parsers.ts`: `oracleAmmQuote` — a mode-1 fill on a v2 ctx has no band; `maxMoveBps` in the quote input is
  the value the core hands the matcher (callers pass `matcherBandBps`).
- `src/lean/constants.ts`: `ORACLE_AMM_CODE["1ec11db"]`.
- `scripts/lean-v2-deploy.ts`: dcf6996 build; `MAX_MOVE_BPS` 5, `IM_BPS` / `MM_BPS`; AMM profile chosen from the
  matcher band; the band / worst-edge check; `AMM_CAPS=prize` (mainnet cap formula on devnet); per-program
  `upgradeAuthority` in the manifest and the trust note.
- New: `scripts/lean-v2-rehearsal-devnet.sh`, `scripts/_lean-v2-amm-probe.ts` (read-only), 
  `scripts/_lean-v2-amm-open-devnet.ts`; the gate script probes mode-1 exits; `ROUND5-TRUST-MODEL.md`.
- Tests: `npm run test:unit` 284 / 284 (new: matcher band, unbanded mode-1 close), `typecheck`, `typecheck:tests`
  clean. Fixture and the smoke-manifest test are the dcf6996 smoke deployment.

Not changed and worth doing before or right after launch: the Pyth keeper's feed-age trigger; its THRESHOLD_BPS /
MIN_INTERVAL_MS defaults are still the maxMove-100 values (the rehearsal passed them by env); PropAMM callers
(`matcherQuote`) are not used by round 5 and still take the band as a parameter.
