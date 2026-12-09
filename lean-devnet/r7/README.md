# Round 7 — the round-6 money on new high-risk markets: one cross-margined 19x position against the AMM (2026-12-09)

Owner decisions: "make it a single cross high leverage position" → "wind down the older positions and amms into the
new high risk ones", IM 500 / MM 250 → "make sure our liquidation keeper refreshes, and we refresh our legs" → "make
sure to smoke them on mn too". **Nothing in this directory was sent to mainnet.** The mainnet part is a DRY run
(account reads and simulations): `proof/mainnet-dry.txt`. The `--live` run is the operator's.

## Verdict

| | |
|---|---|
| script | `scripts/lean-mainnet-r7-migrate.ts` — DRY by default, `--devnet` on a mirror, `--live` needs `CONFIRM_MAINNET=yes`; resumable (state file + chain state), third-party gate before and conservation after every step, a smoke step on the new markets |
| devnet rehearsal | end to end on the mirror of the live round-6 layout, production keepers + liquidator running, a third party with its own key on the old market: **65 ok, 0 failed** (steps 0–4: 47 ok; with the smoke: 65); resumed after the third party left: 51 ok (the old LP's last $26.50 swept); resumed again: 50 ok, **0 transactions** |
| liquidation (driven price) | a 19.4x cross on two custom-feed markets at IM 500 / MM 250: sibling-gain case **`116 positionHealthy`** in the long form, `122 stalePortfolioLeg` without the sibling's refresh; then the marks moved against it past its bankruptcy distance: **7 takeover slices, 14 unload fills, 0 failures, bad debt $0, buffers untouched**, conservation 615 / 615 snapshots |
| mainnet DRY | **32 ok, 0 failed** on the live state of 2026-12-09 ~01:00 UTC |
| money (mainnet, today's marks) | everything comes back — receipts $1,389.48 + buffers $1,389.48 + five portfolios $4,167.33 − closing fees $1.11 = **$6,945.17** → $12 smoke reserve → **$693.31 per target** |

## What limits the leverage (read this first)

Asked for: all four position targets in ONE cross portfolio, then "2 targets at 20x". Neither is possible, for a reason
that has nothing to do with margin:

- **The live ctx** (`5ckgRVcL…`, ownerless): `maxInvQty` = one target of notional per market. A cross against it is at
  most $695 + $695 = $1,390 of notional: 0.5x on four targets. Nothing can raise a cap of an ownerless ctx.
- **Any new ctx**: `InitOracleAmm` requires `1 <= maxUtilBps <= 20000` (`OracleAmmMatcher.lean:786`), and every
  inventory-increasing fill needs `notional_market <= lpEquity x maxUtilBps / 1e4 / nMarkets` (`:961-969`). The LP never
  carries more than **2x its equity** — so **cross notional <= 2 x LP equity**, whatever IM is.

With six position targets (6T) and a wanted leverage X at 95 % of the limits: `cross = 6T x 1.9 / (X + 1.9)`.

| cross collateral | LP | cross leverage | cross liquidatable after (both legs at once) | bankrupt |
|---|---|---|---|---|
| 2 targets ($1,386.62) | 4 targets | **3.8x** (utilisation-limited; IM 500 buys nothing) | 23.8 % | 26.3 % |
| 1 target ($693.31) | 5 targets | 9.5x | 8.0 % | 10.5 % |
| **0.5 target ($346.66) — built** | 5.5 targets ($3,813.21) | **19x** (95 % of the IM-500 limit) | **2.77 %** (BTC −5.67 % alone, ETH +5.40 % alone) | 5.27 % (10.5 % alone) |

`scripts/lean-v2-deploy.ts` (`PRIZE_LAYOUT=cross`) picks the split AUTOMATICALLY from the leverage asked for (largest
collateral, in quarter targets, that still reaches it); `R7_CROSS_TARGETS=2` / `R7_CROSS_USD=<usd>` / `R7_LEVERAGE=<x>`
override. The ctx is created with caps sized for the position: `maxInvQty` = 110 % of a cross leg, `maxFillQty` =
`maxInvQty / 7`, `maxUtilBps` 20000.

"20x" itself cannot be opened: at IM 5 % a 20.0x position has no margin left for the 5–15 bps the opening fills cost.
"max" = 95 % of the IM limit = 19x planned; after the opening fills paid the spread the devnet positions stood at
19.2–19.6x. That is ~$7 of margin left: if the mark drifts during the 14 fills the last one can be refused. The runbook
then ACCEPTS a position that is open to at least 80 % on both legs and records the real quantities (a rerun would meet
the same refusal); this branch of the code was added after the rehearsal and has not run on chain.

**Bankrupt window.** The mark moves at most `maxMove` per update, 2.5 bps per slot at best. From maintenance (2.5 % of
notional) to zero: **100 slots (~40 s)** for one leg, **50 slots (~20 s)** with both legs of the cross running against
it (round 6, MM 10 %: 400). `maxMove` was NOT changed. A smaller one (2: 250 / 125 slots) widens the window but slows
the mark by the same factor; with the opening band at IM − MM = 250 bps the AMM would still open.

## The steps (`scripts/lean-mainnet-r7-migrate.ts`)

| step | what | devnet rehearsal (`rehearsal/2-*`, `3-*`) |
|---|---|---|
| 0 preflight | the five programs == the pinned 8dc1bbe ELFs, upgrade authority, key files; old markets (bufferAuth = funder); every receipt of the old pools; every portfolio (ours / third party); the money; the deploy runbook's own DRY with step 3's environment; simulations (receipt withdrawals, op 25, bilateral closes, LP withdrawal) | all ok; a third party (long 507 BTC against the old AMM + $20 idle) reported: "the OLD markets' keepers must keep running" |
| 1 close | our prize pairs bilaterally (Trade mode 1 between two portfolios of ours), pending gains realized | 2 pairs closed |
| 2 withdraw | insurance receipts (3-seed pools, cooldown 0), both buffers (op 25), the four prize portfolios, the old LP. An LP with inventory against a third party keeps max(110 % of its notional, 3 x IM). Idempotent: a later run sweeps what a third party's exit freed | 2 x $674.139 + 2 x $674.14 + portfolios; old LP kept $26.43 behind the third party's 507 units |
| 3 new markets | TARGET = floor((recovered − smoke reserve) / 10); `lean-v2-deploy.ts` (`V2_REV=8dc1bbe PRIZE_LAYOUT=cross IM_BPS=500 MM_BPS=250`) on the same program ids / Dex: 2 markets, 3-seed pools, buffers (bufferAuth = funder), NEW ctx + NEW LP + NEW cross portfolio, 14 opening fills | TARGET $670.18; markets ids 7 / 8 — **CreateMarket accepts IM 500 / MM 250 on chain**; cross $335.09 → long 67,144 BTC + short 2,226,559 ETH = 19.0x planned, 19.56x after the fills |
| 4 manifest | round 7; old markets under `retiredMarkets` (left ACTIVE, empty of our money), old portfolios under `prizes.retired`; verification incl. op 25 simulated OK for the funder and 102 for another key; the old ctx is an AMM without equity | done |
| 5 smoke | see below | all ok |

The old portfolios are NOT reused: the cross and the LP are new accounts, the old LP stays bound to the old ctx with no
capital (every opening fill there fails the utilisation limit). The takeover portfolio is the same.

### Smoke on the new markets (step 5; `rehearsal/3-*`)

Our own money ($12 reserve), everything closed again, conservation after each transaction:

| check | devnet |
|---|---|
| OracleAmm fill opened and closed on BTC and on ETH from a retired portfolio, on top of the cross inventory | BTC 421 units in / out, ETH 13,988 in / out; LP inventory back at the cross's |
| the new ctx's cap with the cross inventory in place: one more `maxFillQty` | `602 oracleAmm.invCapExceeded` on both markets (as sized) |
| RefreshLeg of both cross legs in ONE transaction | ok |
| liquidator own-winner policy, dry evaluation after a +2 % move of BTC | tick 1: LP's BTC short `[firewall loss $63.67]`; tick 2: cross BTC long `[own-backed gain $63.67, fronted $0]` |
| $1 into and out of each new insurance pool on a fresh SIGNED receipt | 1,000,000 shares, $1.000000 back, both pools |
| a fresh receipt that does not sign | `MissingRequiredSignature` |
| late-deposit guard: a signed deposit into a RESOLVED round-5 market's pool | `101 invalidStatus` |
| op 25 `WithdrawBuffer` $1 as the funder / as another key (simulated) | OK / `102 unauthorized` |
| both keepers pushing (fee payer not the funder), liquidator health file live | seen |
| funding moving | BTC and ETH net funding changed during the smoke |
| cost | $0.10 of spread and fees |

In the mainnet DRY the same checks are simulated against the live round-6 markets (same five programs):
`proof/mainnet-dry.txt`, section 0f.

### Third party (`rehearsal/1-*`, `4-*`, `5-*`)

A stranger with its own key bought 507 BTC units from the OLD OracleAmm and parked $20 in a second portfolio before the
migration. The script named neither portfolio in any transaction; the old LP kept $26.43 behind its 507-unit short;
the old keepers and the old liquidator kept running next to the new ones (keeper locks are per market, the
liquidator's lock per market set, the Pyth scratch account per round: `PYTH_SEED_TAG=r6` / `r7`). The stranger then
closed against the old AMM (mode 1) and withdrew **$49.891382 of $50** with its own signature; the next run of the
script swept the old LP's $26.50 and reported "nobody else holds anything".

Note: step 2 withdraws the old buffers while a third party may still hold a leg there. From then on a bankruptcy of
any size on an old market winds it down (the buffer is $0) — that is the round-6 design (bufferAuth = funder), and
nothing of a third party's own collateral is at stake in it.

## Liquidation of the cross under a driven price (`liquidation/`)

A Pyth-fed mirror cannot show a liquidation. `scripts/_r7-cross-liq-devnet.ts` builds the round-7 layout on two
custom-feed markets (IM 500 / MM 250, insurance and buffer $693.31 each, LP $3,813.21, cross $346.66 → long 69,475
BTC + short 2,304,419 ETH = 19.44x after the fills, takeover portfolio $45 as on mainnet) and
`scripts/lean-r7-cross-liq-devnet.sh` drives both marks with the production liquidator next to it.

| phase | what happened |
|---|---|
| both marks **+6.5 %**, NO liquidator (`1-*`) | the long gains $214.06, the short loses $214.06. From +5.16 % on the ETH short ALONE (shared capital + its own lock) is below maintenance; at +6.5 %: eq $42.32 vs MM $87.68 |
| probe (`2-*`) | Liquidate of the ETH leg, long form `[RefreshLeg BTC sibling, Liquidate + trailing BTC market]`: **`116 positionHealthy`** (the sibling's $214.06 is swept into the shared capital: eq $251.03 vs MM $87.68). Without the sibling's RefreshLeg, with or without the trailing market: **`122 stalePortfolioLeg`** — a cross leg cannot be liquidated without refreshing its sibling |
| liquidator started (`liquidator-A.txt`, `3-*`) | no liquidation. First tick: `REFRESHED BTC … [own-near-mm] — OUR OWN winner: gain $214.058320 to its capital, $214.058320 of it FRONTED by insurance (a sibling leg is near maintenance)` together with the LP's BTC short `[firewall]` (the loser's payment repays the front in the same transaction); then the ETH short `[firewall]`, then the LP's ETH long `[own-backed]` (nothing fronted) |
| **BTC → +3 %, ETH → +9 %** (`4-*`) | LIQUIDATABLE at BTC +4.04 % / ETH +9.00 % (eq $85.50 vs MM $85.65). 2.5 s later: `LIQUIDATED mode 1 … siblings refresh:ETH … SLICE 18080 of 69475 = 26.02 %` into the takeover portfolio, healthy again; the slice unloaded to the AMM in 2 fills (the LP's short shrinks). Again at +3.29 %: 33.84 % |
| **BTC → 0 %, ETH → +12 %** — 12 % of relative move, more than twice the bankruptcy distance | 5 more slices alternating between the legs, each unloaded; the position walked down from 69,475 / 2,304,419 to 3,476 / 852,103 units and was **never bankrupt** |
| end (`5-report.txt`) | 7 liquidations, 14 unload fills, 38 refreshes, 0 failed; **bad debt paid 0 / 0, buffers $693.31 / $693.31**; conservation 615 of 615 snapshots; liquidation fees $27.47; the takeover portfolio $45 → $33.33 (what unloading into a running mark cost; the fees are recycled into it) |

The drive moved the marks at ~2 bps per slot, the clamp's top speed. The liquidator kept up because every slice puts
the remainder back above maintenance; a faster succession than its 2 s poll, or a takeover portfolio that has run
down, ends in a bankrupt (mode 0) close paid by the buffer.

### The bankrupt path and Op 13 on the cross portfolio (bed B, `liquidation/B-*`, `liquidator-B.txt`)

`MODE=winddown scripts/lean-r7-cross-liq-devnet.sh`: a fresh bed, a tiny 18x victim (long 759 BTC against the AMM, $2),
the BTC buffer withdrawn with op 25, NO liquidator, BTC driven to −6.5 % (ETH flat). The victim is bankrupt; the
cross's BTC leg is under-margined but solvent (eq $42.32 vs MM $76.98). Then the production liquidator:

| | |
|---|---|
| +1.7 s | `LIQUIDATED mode 0 [bankrupt] BTC long 759 … bad debt $0.382550 … buffer EMPTY: this liquidation puts the market into WINDDOWN`, prediction MATCH |
| +3.1 s | `WIND-DOWN CLOSE BTC long 69451 of <cross> (unsettled PnL -$214.058347; with 1 other leg(s) refreshed first)` — **Op 13 in the long form on the cross portfolio**: its ETH sibling refreshed in the same transaction, the ETH market trailing |
| +4.3 s | `WIND-DOWN CLOSE BTC short 70210 of <LP> (… with 1 other leg(s) refreshed first)`, pending gain $216.40 |
| +7.3 s | `WIND-DOWN RESOLVE BTC`, then `WIND-DOWN CLAIM … paid $216.015149` of $216.397697 (the $0.38 of bad debt has no buffer to pay it: the winner takes the haircut) |
| end | BTC RESOLVED, ETH ACTIVE; conservation 308 of 308 snapshots |

Two things to know: (1) after a wind-down of ONE market the cross is a one-legged position (here: short ETH only,
equity $124.66) — the keepers and the liquidator keep serving it, but it is directional from then on; (2) one failed
SIMULATION in the log (`WIND-DOWN CLOSE … of <victim>: 125 legNotFound`, nothing sent): the keeper's snapshot still
showed the leg its own mode-0 liquidation had just closed. Also in `B-3-probe.txt`: a Liquidate of the WHOLE cross BTC
leg into the $45 takeover portfolio simulates `107 insufficientMargin` — the keeper never asks for that, it sizes a
slice.

## "We refresh our legs" (`src/lean/liquidator.ts`, `scripts/_lean-liquidator.ts`)

Rule (c) — never refresh a winner on its own, because a winner refresh is what fronts insurance — stays for everybody
else. New `LiquidatorPolicy.ownPortfolios` (`OWN_PORTFOLIOS`, default: the manifest's prize and LP portfolios; `off`):

- **own-backed**: a winning leg of ours is refreshed whenever the RefreshLeg pays the gain from the market's realized
  pool alone (the simulation fronts nothing) and realizes at least `REFRESH_OWN_MIN_GAIN_USD` (0.25);
- **own-near-mm**: whatever it fronts, when another leg of the same portfolio is within `REFRESH_OWN_NEAR_MM_BPS`
  (3000) of maintenance (stand-alone eq < MM x 1.3) and the gain is at least the same minimum — it is what keeps that
  leg from being liquidated. As urgent
  as a firewall refresh (only the hard budget stops it), first in the tick.

Every Liquidate / Op 13 the keeper sends already carried the victim's sibling legs (`liquidationIxs`: RefreshLeg or
probe per sibling, their markets trailing): proved for the cross above. Unit tests: `tests/lean/liquidator.test.ts`
("own winners: …", 3 tests).

**Worked example: equal and opposite PnL does not always keep a cross leg healthy.** A portfolio long 1.0 B and short
1.0 A at $100, MM 6 % (lock $6 each), free capital $0.20. Both marks rise 5 %: the long gains $5, the short loses $5.
The bundle refreshes the long first: +$5 to the shared capital — and its maintenance margin is now 6 % of $105 =
$6.30, so $0.30 of that capital is locked into the LONG leg. Then the short settles its $5: the $4.90 that is free
and $0.10 of its own lock. The short leg is left with $5.90 against a maintenance margin of $6.30:
**liquidatable**, although the portfolio lost nothing. With $1.20 of free capital the same move leaves it at $6.90:
healthy. A parallel move raises the total maintenance requirement by MM x move x notional, and that comes out of the
shared capital before the loser sees the winner's gain. For the round-7 cross (free capital ~$174, total MM ~$165) a
parallel move of +10 % costs $16.50 of it.

**Refresh cost at 19x.** On the Pyth-fed devnet soak the liquidator sent 193 refresh transactions in 14.5 minutes
(a $0.25 threshold is 0.4 bps of a $3,300 leg): ~0.1 SOL / day projected. The mainnet default budget is 0.2 SOL / day
with half reserved for liquidations: set `BUDGET_SOL_PER_DAY=0.5`, or `REFRESH_MIN_LOSS_USD=1` and
`REFRESH_OWN_MIN_GAIN_USD=1`, in `~/.lean-r5-liquidator.env`. Firewall and own-near-mm refreshes are not held back by
the soft budget either way.

## Monitor (`scripts/_lean-oi-monitor.ts`)

A manifest with `prizes.layout == "cross-amm"` shows the cross portfolio and the LP as POSITIONS: equity incl. the
unsettled PnL at the markets' present K, the legs, the leverage (`rehearsal/7-monitor-line.txt`):

    … | userCross=$330.314093 [BTC L 67144 + ETH S 2226559 19.26x; collateral $330.518222] | ammLp=$3688.306447 [BTC S 67144 + ETH L 2226559 1.72x; collateral $3688.102319] | …

A `[CHANGE]` fires when a leg quantity changes (a takeover slice, a fill against the LP) or the equity moves by 2 %
of the open notional; not on every tick of the mark.

## Operator steps for mainnet

1. Merge this branch into the checkout cron runs from (`/home/ubuntu/percolator-cli`): the start scripts pick
   `lean-mainnet-v4.json` once it is complete, the liquidator carries the own-winner policy, the monitor the position
   view. Running processes keep the old code until they are restarted.
2. `npx tsx scripts/lean-mainnet-r7-migrate.ts` (DRY) — read section 0b: does a third party hold anything?
3. `CONFIRM_MAINNET=yes npx tsx scripts/lean-mainnet-r7-migrate.ts --live` from that checkout. After step 4 the new
   markets have no keeper until cron (every 5 minutes) or you run `scripts/lean-r5-keepers-start.sh` and
   `scripts/lean-r5-liquidator-start.sh`; the smoke waits 7 minutes for them. A failed or stopped run: run it again.
4. The old keepers and the old liquidator: stop them (kill the pid in `$TMPDIR/lean-quote-keeper-<old market>.lock`
   and the old liquidator's) **only if section 0b / the final OPERATOR line says nobody else holds anything**. If a
   third party does, leave them running and run the script again after it has left (it sweeps the old LP).
5. Liquidator settings (`~/.lean-r5-liquidator.env`): the refresh budget above; consider topping the takeover
   portfolio up (it is $45: one Liquidate takes ~27 % of a $3,300 leg).
6. Monitor: restart with `LEAN_MANIFEST=lean-mainnet-v4.json`. README: `npx tsx scripts/lean-r7-readme.ts --write`
   (preview from the devnet manifest: `README-round7-preview.md`, `README-round7-preview.diff`).

## Files

- `manifest-r6-mirror.json` — the mirror of the live round-6 layout (copy of `../r6/manifest-v3-devnet.json`)
- `manifest-v4-devnet.json`, `.migrate-state.json` — the rehearsal's round-7 manifest and state
- `rehearsal/` — `1` third-party setup, `2` steps 0–4, `3` step 5 (smoke), `4` the third party leaves with its own
  key, `5` resumed run sweeps the old LP, `6` resumed run = no-op, `7` monitor line, `logs-old/`, `logs-new/`
  (production keepers + liquidator)
- `liquidation/` — the driven-price bed: `0` setup, `1` both marks up without a liquidator, `2` probe, `3` liquidator
  on (healthy), `4` marks against the cross, `5` report, `liquidator-A.txt`; bed B (`B-0` … `B-4`, `liquidator-B.txt`):
  the bankrupt path, WINDDOWN and Op 13
- `proof/mainnet-dry.txt` — the mainnet DRY
- `README-round7-preview.md`, `.diff` — the README generator's output from the devnet manifest
