# percolator-lean d6d9c11 — client port, issue #20 measurements, devnet smoke (2026-12-07)

Upstream head `d6d9c11` ("Change 3 (K_SCALE=10_000), Change 4 (keeper), Proofs A–D & decouple open spread cap")
replaces `a603814` as the client's `abi: "v2"` table. Nothing was sent to mainnet. The r4 (e3e534d) tables, builders
and parser output are untouched (`tests/lean/fixtures/r4-golden.json` unchanged, golden test passes).

## Verdict

**The d6d9c11 port is READY** (build, hashes, client, keeper, smoke). **d6d9c11 is NOT the round-5 launch commit**:
issue #20 widened the core's opening band but not the OracleAmm's, so a tight maxMove (4–8 bps) leaves the two AMM
targets untradeable. The user will land a one-line program fix (the matcher gets the opening cap instead of the raw
`maxMoveBps`); the round-5 rehearsal is to be redone on that commit. It was not run here.

| question | answer | source (d6d9c11) | devnet |
|---|---|---|---|
| is the opening spread cap decoupled from maxMove? | **in the core, yes**: `min(8 x maxMoveBps, imBps - mmBps)`, no new field, no CreateMarket parameter | `Program.lean:1377-1384` | bilateral open exactly at the cap OK, one atom beyond 130, both directions, at maxMove 4 / 5 / 6 / 8 / 10 / 12 / 16 / 20 (caps 32 … 160 bps) |
| does that reach the OracleAmm? | **no**: `TradeWithMatcher` still hands the matcher the raw `maxMoveBps`; `OracleAmmMatcher.lean` is byte-identical to a603814 and rejects everything outside `mark x (1 ± maxMove)` | `Program.lean:2342`, `OracleAmmMatcher.lean:838-840`, `:926`, `:940`, `:1033`, `:1045` | maxMove 4 / 5 / 6 / 8 with mark == feed: **every AMM fill 604** — tight profile, the tightest profile the matcher accepts, and the reducing fill |
| open item 5 (AMM rejects reduce-only fills while the mark lags) | **NOT fixed**; unchanged at maxMove 20 and worse below it | same | reducing fill accepted up to a lag of 4.1 bps at maxMove 12 and 11.1 bps at maxMove 20; rejected from 6.1 / 12.7 bps |
| K_SCALE | `kLong` / `kShort` / `entryK` carry 4 more digits; PnL = `rawBasis x dK / (1e6 x 1e4)` | `Layout.lean:20`, `Program.lean:286, 701, 704, 1003, 1345` | every settlement of the smoke predicted by the client and equal on chain |
| Change 4 (keeper) | **no program change** (no op, no reward): a documented duty — RefreshLeg losing legs before the loss exceeds the leg's own `posPnl + lockedMm` | `README.md` "What the exchange relies on: a keeper", `ProofB_MarketIsolation.lean`, `boring_50 / 51` | keeper has the trigger (`FIREWALL_REFRESH_BPS`); the two-market default itself was not reproduced on devnet |

## What changed a603814 -> d6d9c11 (read from source)

Outside `Percolator/Verify/`, the docs and the LiteSVM runner: `Layout.lean` (one constant) and `Program.lean` (59
diff lines). The other eight sources are byte-identical. **No account size, offset, opcode or error number changed.**

| item | a603814 | d6d9c11 |
|---|---|---|
| `K_SCALE` | — | `10_000`. `applyKDelta`: `deltaK = priceDelta x K_SCALE`; winner side `+= floor(adl x deltaK / 1e9)`, loser side `-= ceil(oi x deltaK / rawBasis)`. Every settlement divides by `POS_SCALE x K_SCALE`. `K_ZERO` unchanged. On a side with `oi == rawBasis` nothing changes to the atom; on an ADL-reduced side the per-update rounding is 10,000x smaller |
| core opening band (error 130) | `maxMoveBps` | `min(8 x maxMoveBps, imBps - mmBps)` |
| OracleAmm band (error 604) | `maxMoveBps` | `maxMoveBps` (unchanged) |
| creation rule `mmBps + maxMoveBps <= imBps`, premium-EWMA sample clamp, funding guard | read `maxMoveBps` | unchanged |
| ResolveMarket, leftover buffer of a market with `bufferAuth == 0` | -> reward pot if it has a rewardRecipient, else stays | -> reward pot if it has a rewardRecipient, **else -> insurance if it has an insuranceAuth**, else stays |
| keeper | not mentioned | stated as what the exchange relies on; proofs under the keeper hypothesis `loss <= posPnl + lockedMm` |
| proofs | 4,046 theorems | Proofs A–D added (exact rules, two-market isolation, wind-down liveness incl. the side-sum invariant, callee-linked InsuranceModule) |
| `scripts/build-and-test.sh` | cargo tests | 53 cargo tests (`boring_50..53`: cross-market default with / without a keeper refresh, the 4–5 vs 6–7 move window, K_SCALE bleed, issue #20 band) |

**A d6d9c11 Market / Portfolio is not readable with the a603814 table and vice versa** (same bytes, K differs by
1e4). The client has one v2 table; a603814 was never on mainnet.

## Build

`/home/ubuntu/build-tree/d6d9c11/`, GitHub tarballs of the exact commits, two trees built in parallel. No source was
modified.

| lean-svm | ELFs | `scripts/build-and-test.sh` |
|---|---|---|
| **f0de151** (reproduced a603814's pins) | **different from `MainnetFacts.lean`** (percolator 129,368 B `82fda8b5…`; the eight unchanged programs come out as their a603814 bytes) | **exit 1**: `ProofC_WindDownLiveness.lean: bad import 'LeanSVM.Verify.ChainLegSum'` |
| **2cf9ab1** (lean-svm head on 2026-12-07; the only revision with `ChainLegSum`) | **all 9 == `MainnetFacts.lean`** | **exit 0** in 15m48s: 17 / 17 LiteSVM suites, `cargo test --release` 53 passed, 0 failed |

Upstream's docs still name lean-svm `2d4ad2f`. The runbook reads `build-tree/d6d9c11/2cf9ab1/percolator-lean/build`.

| binary | size | sha256 (== `V2_*_ELF_SHA256`) |
|---|---|---|
| `percolator.so` | 103480 | `c24f57abd006a3c07380ae446dafa7ff89a9fa3039337136a943b6bed6525a0b` |
| `oracle_adapter.so` | 20048 | `aa40b29e832eca748e04271ed3cd5b28551b21d65cb2ef78c533e589a0715cba` |
| `reward_module.so` | 23560 | `7f067ab8dfc04e8c7bd3ccbcdf996bd19b493b300cbb8f1298986a60755a279c` |
| `insurance_module.so` | 15824 | `f9114dfcbe44acd451ae105ea9688d7fdd0b53f0252109cd6cff110d6a8071c2` |
| `oracle_amm_matcher.so` | 24976 | `60a6cb9842d293629fcb92e05dc33b1e03bad77f000deed79e026f3c347a4241` |
| `percolator_vault.so` | 30944 | `0737a198fa2046ba1d3163c36f386652777069f628d0b587db66420c5163aa70` |
| `ewma_oracle.so` | 23408 | `daf3f3c476a46e65b125bed571dbec6a44e2470f4c08d35b8ed1dbf50f03b6d6` |
| `limit_matcher.so` | 16536 | `42a92ca709ee7f6cf967e8084a488af1b1568bcab28851ecdb06e77f778f69f5` |
| `matcher.so` | 7408 | `58ed5ca1e41944aa1b711ce5123af3781fe8791c9bea731b946f741758bc8f27` |

## Issue #20 on devnet

Two deployments on fresh program ids, on-chain sha256 == the build:

| deployment | manifest | market parameters | used for |
|---|---|---|---|
| percolator `9dvApyRgw6LUbYyqWmzwU7erwNUVPv5sKku4YFgRMYD2`, DEX `8q6U18t4rkViuvFLu8xmHo9txBBNvgXFQUvXpMrbfJv9` (keys `~/.config/solana/lean-d6d9c11-devnet/`) | `manifest-v2-devnet.json` | IM 2000 / MM 1000 / maxMove 20, tight AMM | the band, lag and censorship experiments (each creates its own markets) |
| percolator `2w6DZk4ZdfQjj9siv8YMceq5GDhjtWkqEDL63Fx5GCi3`, DEX `vQ9FV4hce2oPvPxfikLuchcMJDq6FwjMokrh1BqvHFZ` (keys `~/.config/solana/lean-d6d9c11-smoke-devnet/`) | `manifest-v2-devnet-smoke.json` | IM 2000 / MM 1000 / **maxMove 12**, "narrow" AMM, maxFrontBps 5000, module insurance with cooldown 0, buffer $5 (bufferAuth wallet) | the smoke |

### The two bands (`proof/8g2-gate-catchup.txt`, `gate-gate.json`)

Eight Pyth-adapter BTC markets (IM 2000 / MM 1000), one per maxMove, each with three OracleAmm ctxs: the round-5
"tight" profile, the tightest profile the matcher's Init accepts ("min": base 1, reduce 1, no skew / impact / pads —
`confMultBps` cannot go below 100%), and tight with the LP long 1,000 units. Each market's own adapter was cranked
until the mark sat on the feed; after every crank six quotes were simulated through the deployed `TradeWithMatcher`
and four bilateral opens through `Trade`. Pyth conf during the run: 3.4–7.3 bps.

| maxMove | core cap | bilateral open at the cap / 1 atom beyond | AMM at lag 0.00: tight buy / sell | min buy / sell | reducing fill |
|---|---|---|---|---|---|
| 4 | 32 | OK / 130 | 604 / 604 | 604 / 604 | **604** |
| 5 | 40 | OK / 130 | 604 / 604 | 604 / 604 | **604** |
| 6 | 48 | OK / 130 | 604 / 604 | 604 / 604 | **604** |
| 8 | 64 | OK / 130 | 604 / 604 | 604 / 604 | **604** |
| 10 | 80 | OK / 130 | OK / OK | OK / OK | OK |
| 12 | 96 | OK / 130 | OK / OK | OK / OK | OK |
| 16 | 128 | OK / 130 | OK / OK | OK / OK | OK |
| 20 | 160 | OK / 130 | OK / OK | OK / OK | OK |

At maxMove 4–8 the conf pad alone (4.5–5.3 bps in those rows) plus the 2 bps fee-on-top exceeds the band: no
profile can quote. Rows with a lag of 5 bps or more (up to 47 bps) were 604 on the feed's side for every maxMove; the thresholds are in the next table.

### AMM fills while the mark lags the feed (`proof/8b-amm-lag-sweep.txt`, `gate-lag.json`)

15 more markets created 2–16 bps away from the feed (both directions) and **not cranked**; the shared price account
was refreshed between rounds, so the feed drifted against the fixed marks: 60 rows, conf 3.6–4.7 bps, lags −25 … +23
bps, read from the price account at probe time. "Feed's side" = the taker buys while the feed is above the mark (or
sells while it is below).

| maxMove | opens on the feed's side, tight: accepted up to / rejected from | min profile | **reducing fill** (LP long, taker buys, feed above) | other side |
|---|---|---|---|---|
| 10 | 0 bps / 0.6–2.1 bps | 2.1 / 4.1 (buy), 0.6 / 2.6 (sell) | **2.1 / 4.1** | tight to 3.9–4.1; min to 20+ |
| 12 | 2.1–2.2 / 2.6–3.4 | 4.1–4.2 / 6.1–6.2 | **4.1 / 6.1** | tight to 8.1–10.4; min to 24+ |
| 20 | 6.6–8.9 / 8.7–11.3 | 11.1–11.3 / 12.7–13.7 | **11.1 / 12.7** | tight to 23–25; min to 25+ |

The rule the rows follow: a quote on the feed's side is accepted while `lag + conf + edge <= maxMove` (edge: tight
5–6 bps, min 3 bps, a reducing fill `reduceSpread − skew` = 3 bps here). With conf at 4–5 bps the **AMM lag
threshold is ≈ maxMove − 8 bps for a reducing fill and ≈ maxMove − 10 … 13 bps for a tight open** — the same law as at
a603814 (which only bracketed it between 0.18 and 20.19 bps at maxMove 20). On the other side the min profile keeps
quoting at any lag seen; tight stops when its 25% lag surcharge fills the band.

### Censorship: slots from "liquidatable" to the first bad debt (`proof/8a-censorship-*.txt`, `params-*.json`)

A long of 1.0 opened at $100 with IM + $0.10 on an operator-oracle market, walked to maintenance margin, then nobody
liquidates while the oracle keeps moving against it with the largest step accepted (a full `maxMove` step, two or
more slots after the previous one; in consecutive slots only `maxMove >> 1`). K = `2 x updates − 1`: the fewest
slots in which those updates can land.

| maxMove | IM / MM | liquidatable at | first bad debt at | further move | updates | **K (slots)** | ≈ time |
|---|---|---|---|---|---|---|---|
| 5 | 1000 / 500 | $94.647 | $89.895 | 502.08 bps | 103 | **205** | 82 s |
| 5 | 2000 / 1000 | $88.778 | $79.887 | 1001.48 bps | 211 | **421** | 168 s |
| 10 | 2000 / 1000 | $88.776 | $79.843 | 1006.22 bps | 106 | **211** | 84 s |
| 12 | 2000 / 1000 | $88.792 | $79.889 | 1002.72 bps | 88 | **175** | 70 s |
| 20 | 2000 / 1000 | $88.681 | $79.914 | 988.68 bps | 52 | **103** | 41 s |

(The devnet walks took 349–1,360 slots: this script lands an update every 5–8 slots.) Client model:
`slotsToMoveBps(mm, maxMove)` = 199 / 399 / 199 / 167 / 99 — the measured K is 3–5% above it because each step is a
percentage of the falling mark. Odd maxMove: `5 >> 1 = 2`, so the every-second-slot pace (2.5 bps per slot) is the
fast one. After each run the production keeper (`WINDDOWN_CLOSE=on`) liquidated the bankrupt leg mode 0 (no buffer:
the market winds down), closed the maker with Op 13 after the exit window, realized and resolved: 5 of 5, prediction
== chain.

### What this means for the round-5 parameters

| setting | K | AMM targets |
|---|---|---|
| maxMove 5, MM 500 (issue #20's example) | 205 | **dead on d6d9c11**: every fill 604, also with mark == feed |
| maxMove 5, MM 1000 | 421 | dead on d6d9c11 |
| maxMove 10, MM 1000 | 211 | tradeable only with mark == feed and conf < ~5 bps (tight) / lag < ~2 bps (min) |
| maxMove 12, MM 1000 | 175 | reducing fills to a lag of ~4 bps, opens to ~2 bps (tight) / ~4 bps (min) |
| maxMove 20, MM 1000 (a603814's plan) | 103 | reducing fills to ~11 bps, opens to ~7–9 bps (tight) |

With the fix (matcher band = the opening cap) the first two rows become usable: at maxMove 5 the cap is 40 bps, i.e.
the AMM would tolerate lag + conf + edge up to 40 bps — more headroom than maxMove 20 has today — with K 205 at MM
500 or 421 at MM 1000. Recommended once the fix is in: **IM 2000 / MM 1000 / liqFee 50 / maxMove 5** (K ≈ 420; cap
40 bps; the creation rule's 5-move window is 9 slots, the MM window 399+), tight AMM profile (worst-case edge 15 bps
+ conf leaves ~20 bps of lag). MM 500 / IM 1000 halves K for 2x the leverage; nothing measured here argues for it.
The runbook's default until then is maxMove 12 with the "narrow" profile and it refuses maxMove < 10 unless
`ALLOW_DEAD_AMM=yes`.

**Re-run on the next commit** (after re-pinning, below): `scripts/lean-v2-issue20-devnet.sh <manifest> [key-dir] [tag]`
— (1) AMM opens and a reducing fill at maxMove 4 / 5 / 6 with mark == feed, (2) the same under lags of 3–40 bps at
maxMove 5, (3) censorship K at maxMove 5 with MM 500 and MM 1000, plus the core-band probes in every row. On
d6d9c11 step 1 is all 604; with the fix it must be all OK and step 2 must turn 604 only beyond the cap.

## Devnet smoke (`proof/2-*`)

On the second deployment (the runbook's defaults at that point: maxMove 12, AMM profile "narrow", maxFrontBps 5000,
module insurance with cooldown 0, buffer $5 per market, bufferAuth wallet so the exit can take it back).

| file | what | result |
|---|---|---|
| `1-devnet-deploy.txt` | runbook `--devnet`, first deployment (maxMove 20, tight) | 33 ok, 0 failed |
| `1b-devnet-deploy-smoke-maxmove12.txt` | runbook `--devnet`, the smoke deployment | 34 ok, 0 failed |
| `2-devnet-smoke-run.txt` | `scripts/_lean-v2-smoke-devnet.ts`, sections 0–12 in one pass | **331 ok, 2 failed** — both in the script, below |
| `2b-devnet-smoke-rerun.txt` | resumed (finished stages are skipped) | 33 ok, 0 failed |
| `3*-liquidator-keeper-*.txt` | the production keeper `--live --once` inside the smoke: TST takeover, cross takeover, cross bankruptcy (winds XB down), FCS wind-down with `WINDDOWN_CLOSE=on` | on-chain == predicted each time |
| `4-keepers-on-v2-manifest.txt` | oi monitor and liquidator (dry) on the smoke manifest after the exit | run; the empty-buffer alarm shows (the exit withdrew both buffers) |
| `5-devnet-smoke-exit.txt`, `5b-…` | `--exit` | 48 ok, 2 failed (script, below); second pass **49 ok, 0 failed** |
| `6-mainnet-dry.txt` | mainnet plan, reads only | 12 ok, 0 failed |
| `7-r4-mainnet-readonly-check.txt` | oi monitor + liquidator dry on the LIVE r4 manifest | r4 read as before |
| `8g-*`, `8g2-*`, `8b-*`, `8a-*`, `gate-*.json`, `params-*.json` | the issue #20 measurements above | see above |

The failed checks, none a program result:

- **"client OracleAmm revision table knows the v2 matcher"**: the run was started before `ORACLE_AMM_CODE["1ec11db"]`
  was re-pinned to the d6d9c11 matcher build. OK in the rerun.
- **"BTC pool … LP2 withdrawing right after its deposit"**: the script expected 505 cooldownActive; this deployment's
  pools have cooldown 0 (the round-5 setting), so the withdrawal simulates OK — as it should. The check now accepts
  that; the stage was already recorded and is not repeated by the rerun.
- **exit, first pass ("C == 0", "vault after the exit")**: the exit did not know the `ethLong` / `ethShort` prize
  portfolios of a round-5 deployment ($20 each stayed in). Added; second pass clean.

Conservation `V == SPL == C + I + R + F + B`, PotMutex and the front-counter identity after every step of every
pass: 0 deviations. Every state change predicted by the client (now with K_SCALE) and equal on chain.

What the pass shows that a603814's did not:

- **Round-5 market parameters on the Pyth markets** (sections 0–6): cranks at maxMove 12, an AMM fill through the
  narrow ctx (userCross bought 200 from the LP), cross margin over BTC + ETH, module insurance with open interest.
- **Fronting at maxFrontBps 5000** (7 FRT, LP1 $12 + LP2 $8): round A front $3.00, LP2 leaves while fronted, repay.
  Round B: the winner is fronted **$10.00 = the cap** (50% of $20); the loser is bankrupt by $2.02; buffer $1.00;
  Liquidate mode 0 repaid $8.98, **unpaid front $1.02**, market WINDDOWN in that transaction. Both LPs then withdrew
  their cash (LP1 $12.525756, LP2 $6.453200): together out $1.021044 = the unpaid front + the dead shares' part.
- **K_SCALE on an ADL-reduced side** (12 BUF): the winner's gain for a $4 move at adlLong 0.5 was $3.999992 at
  a603814 (10 atoms left in the pot and swept into insurance); at d6d9c11 it is $4.000000, **0 atoms** of dust.
- Unchanged and re-measured: buffer consume / exact cover / exhaustion → wind-down (FRT, XB, BUF), Op 13 wind-down
  regressions FCP / FCS / FCD ($33.00 of $33.00 paid), mode-1 takeovers and the XB bankruptcy by the production
  keeper, payout order: XW and XV $7.99 / $7.99 in both orders inside the wind-down, **XQ $8.50 / $7.48** when the
  winner is refreshed before the wind-down (open item 2), XU with a buffer $8.50 / $8.50.

**Clean exit**: all positions closed, every LP receipt at 0 shares, C == 0, both deploy buffers withdrawn. Vault
$10.747631 = insurance no receipt can claim ($10.740935: XB $9.888725, FRT $0.848210, dead shares) + reward pots
6,692 atoms + 4 atoms dust. The first deployment still holds the experiment markets (resolved censorship markets,
the uncranked band / lag markets with a 1,000-unit LP position each); it was not exited.

## Change 4: what the keeper has to do

Nothing new on chain. The program settles a leg's loss against its `posPnl`, then the portfolio's shared free
capital, then the leg's own `lockedMm`; the rest is bad debt and this market's buffer pays it. An owner who also
trades a market whose oracle he controls can move the free capital out through that market first. So a market can
only count on `posPnl + lockedMm` of the leg itself, and that is `mmBps` of the notional **at the last refresh**.
One permissionless RefreshLeg while the loss is still covered books it against the free capital and re-locks MM at
the new mark (`boring_50`: without it the buffer was charged $46 and the trader's three accounts netted exactly
that; with it 0). `boring_51`: at MM 5% / 87 bps moves the default failed after 4–5 unrefreshed maximum moves and
succeeded after 6–7.

- `src/lean/liquidator.ts`: `LegEval.firewall` (v2 only), `firewallUsedBps`, `LiquidatorPolicy.firewallBps`,
  `PlannedRefresh.trigger "firewall"`: a loser whose unsettled loss has consumed that share of its own cushion is
  refreshed first (most consumed first), whatever its dollar size.
- `scripts/_lean-liquidator.ts`: `FIREWALL_REFRESH_BPS` (default 2500); these refreshes are not held back by the
  liquidation reserve of the refresh budget (the hard cap still applies).
- Window at IM 2000 / MM 1000: the cushion is 1000 bps of the notional at the last refresh; the trigger fires after
  a 250 bps move; the mark needs 99 slots at maxMove 5 (41 at maxMove 12) for that and 399 (167) for the whole
  cushion. The keeper's tick must be well inside that.
- Round 5: the buffers ($694.20 each, bufferAuth zero) are what this attack pays out. It needs the liquidator down
  (or out of SOL) while BTC / ETH moves 10% against an unrefreshed leg. Not reproduced on devnet in this pass.

## Open findings against d6d9c11

New:

1. **Issue #20 does not reach the OracleAmm** (above). At the maxMove values the issue targets every AMM fill is
   rejected, reducing fills included. Fix in hand upstream.
2. **`MainnetFacts.lean` reproduces only with lean-svm head (2cf9ab1)**; f0de151 — the revision that reproduced
   a603814 — builds different ELFs and cannot build the proofs; the docs still name 2d4ad2f.

Open items of `/tmp/bugs.md` (a603814), re-read against d6d9c11 (`Program.lean` differs only in the K divisor, the
opening cap and the resolve sweep):

| item | d6d9c11 |
|---|---|
| 1 buffer exhaustion ends the market in the liquidator's own tx; exact cover counts; a refill does not revive it | unchanged (`:704-710`); smoke FRT / XB / BUF |
| 2 queue jump before a wind-down (ACTIVE market, winners refreshed before the bankrupt leg is liquidated) | unchanged (`realizeWinnerPnl` not touched); smoke XQ |
| 3 buffer extractable by self-dealing | unchanged, and upstream now documents the cheaper two-market route (Change 4): the defence is the keeper |
| 4 `bufferAuth` is an ungated key over the buffer | unchanged (round 5: zero key) |
| 5 AMM rejects all fills incl. reduce-only once the mark lags beyond its band | **not fixed** (finding 1) |
| 6 docs pin a lean-svm revision that cannot build | still 2d4ad2f; now see finding 2 |
| ADL rounding dust ends up in insurance at resolve (10 atoms on a $4 gain at adl 0.5) | **fixed by K_SCALE** (smoke BUF: 0 atoms) |
| build-and-test did not run the cargo tests | fixed (step 4, 53 tests) |
| wind-down termination rests on sum(leg rawBasis) == side rawBasis | proved upstream (ProofC, `sideRawSumInv_preserved_by_clearDeadLeg`) |
| a market without rewardRecipient and bufferAuth keeps its buffer for ever | fixed when it has an insuranceAuth (sweep to insurance); with neither still stuck |
| cap-0 dust leg cannot be removed on an ACTIVE market; #16 3.2 / 3.3 / FLAG_PIN_FID; #17 3.3 / 4.1 / 4.2 / 6.1–6.3; unsignable / ungated insuranceAuth; module leaver forfeits its share of a front; repay after all LPs left; InitPool first caller picks the cooldown; `MAINNET_*` hashes alias V2 | unchanged (sources byte-identical or the lines untouched) |

## Client changes

- `src/lean/abi.ts`: v2 pinned to d6d9c11; `LeanAbiSpec.kScale` (r4 1, v2 10,000), `kScaleOf`; `caps.openCap`,
  `openSpreadCapBps`; `V2_CODE` = the 2cf9ab1 build.
- `src/lean/liquidator.ts`: `unsettledPnl`, `simSettleLeg`, the bankrupt-probe check divide by `POS_SCALE x kScale`
  of the market's ABI; the firewall trigger; `slotsToMoveBps`.
- `src/lean/bundle.ts`: `projectOracleK` scales the price delta, `classifyLeg` the divisor (both by the `abi` tag;
  absent = r4).
- `src/lean/constants.ts`: `ORACLE_AMM_CODE["1ec11db"]` = the d6d9c11 matcher build. Quote model unchanged (the
  matcher's source is).
- Not changed because nothing they compute changed: `adl-heal.ts` (no K), `prize-monitor.ts` (values portfolios by
  stored PnL), `unwind-plan.ts` (r4 only), builders, parsers. The resolve sweep's new buffer -> insurance branch has
  no client model (no code simulates the resolve sweep); it is documented in `abi.ts`.
- `scripts/lean-v2-deploy.ts`: d6d9c11 build dir, maxMove default 12, AMM profile "narrow", a check that prints both
  bands and the keeper windows, refusal of maxMove < 10.
- `scripts/_lean-v2-smoke-devnet.ts`: FRT at maxFrontBps 5000 (`SMOKE_FRT_FRONT_BPS`); the pool check accepts an
  immediate withdrawal when the pool's cooldown is 0.
- `scripts/_lean-v2-params-devnet.ts`: `IM_BPS` / `MM_BPS`, per-run keeper files (parallel runs).
- New: `scripts/_lean-d6d9c11-gate-devnet.ts` (band / lag probes), `scripts/lean-v2-issue20-devnet.sh` (the re-run),
  `scripts/_lean-devnet-mint.ts`.
- Tests: `npm run test:unit` 283 / 283 (3 new: K_SCALE, the two bands, the firewall trigger), `typecheck`,
  `typecheck:tests` clean. `fixtures/v2-devnet.json` recaptured from the d6d9c11 smoke deployment.

### Re-pin for the next commit

1. Build with the lean-svm revision that reproduces its `MainnetFacts.lean` (try lean-svm head first); all 9 hashes.
2. `src/lean/abi.ts`: `LEAN_ABI.v2.commit`, `V2_CODE` (5 entries: len + sha256). If the matcher's band becomes the
   opening cap: `oracleAmmQuote` (`src/lean/parsers.ts`, `moveDelta` at `:548`) must use `openSpreadCapBps` for a v2
   ctx — that is the one model change the fix needs.
3. `src/lean/constants.ts`: `ORACLE_AMM_CODE["1ec11db"]` (same hash as `V2_CODE.oracle_amm_matcher`).
4. `scripts/lean-v2-deploy.ts`: `BUILD`, `KEY_DIR`, `MANI_PATH` defaults; `MAX_MOVE` default and the `< 10` refusal.
5. Tests: the three literals in `tests/lean/abi-v2.test.ts` (`LEAN_ABI.v2.commit`, `V2_CODE.percolator`, the error
   regexes) and `tests/lean/oracle-amm.test.ts` (`"1ec11db"`); recapture `fixtures/v2-devnet.json`
   (`CAPTURE_FIXTURE=1` on the smoke).
6. Deploy on fresh devnet ids, `scripts/lean-v2-issue20-devnet.sh`, the smoke, then the round-5 rehearsal.

## Mainnet DRY (`proof/6-mainnet-dry.txt`, reads only, nothing sent)

Run with the d6d9c11 pins, maxMove 12, `LIQ_USD=278 BUFFER_AUTH=none`: 12 ok, 0 failed. Transactions in order: 5
program deploys (new ids), InitDex, per market CreateMarket + InitAdapter + InitPool (one tx), module insurance
deposit + DepositBuffer (one tx), reward token accounts, InitReward, first Pyth crank; OracleAmm ctx + LP portfolio;
4 prize portfolios and the two bilateral 2x opens; 2 liquidator takeover portfolios.

- **USDC $7,498.00** = 8 x $694.20 ($5,553.60: per market long, short, half of the shared AMM LP, insurance) + 2
  buffers x $694.20 ($1,388.40) = **$6,942.00**, + 2 liquidator portfolios x $278 (**$556.00**). The funder holds
  $33.98.
- **SOL ~2.029 needed available, ~1.066 spent or locked** (program rent 0.963 — the d6d9c11 ELFs are smaller — the
  same again in transient buffers, account rent, fees). The funder holds 15.249 SOL; the liquidator key 0.
- These numbers will move with the next commit's ELF sizes; the USDC side will not.

`proof/7-r4-mainnet-readonly-check.txt`: the oi monitor and the liquidator (dry) on the live r4 manifest with this
client — r4 read as before (BTC oi 3001 / 3001, insurance $1,394.40 / $1,388.40, 9 portfolios).

## Not done

- The round-5 rehearsal (10 targets, bufferAuth zero, keepers + liquidator + monitor for 15 minutes): deferred to
  the fixed commit.
- The smoke's scenario markets (FRT, XA / XB, FC*, XW …, BUF) are operator-oracle markets at IM 1000 / MM 600 /
  maxMove 100, as before: their dollar amounts are calibrated to those margins. Round-5 parameters are on the
  deployment's own BTC / ETH markets (sections 0–6) and in the censorship runs above.
- The two-market default of `boring_50` on devnet; a censorship run with the keeper alive (refresh cadence against
  the 250 bps trigger).
