# Tight OracleAmm quotes on a $10/day keeper budget — runbook

Goal: the round-4 OracleAmm vault quotes as tight as is safe, both keepers together spend <= 0.14 SOL/day
(~$10 at $71/SOL) on-chain, price source = Pyth.

## What makes the live quote wide (measured on mainnet, read-only, 2026-11-30)

`scripts/_r4-amm-quote-now.ts` against mainnet, before any change (base 13 / reduce 13 / maxSkew 3 / crossBeta 3):

| | taker BUY | taker SELL | parts |
|---|---|---|---|
| BTC | 12 bps (reducing fill) | 51 bps | base 13 + skew 1 + impact 3 + quad 11 + **vol 20** + toxic 1 + fee 2 |
| ETH | 34 bps | 37 bps | base 11..15 + **vol 20** + toxic 1 + fee 2 |

The base spread is the smaller part. The vault adds, on every inventory-increasing fill:

1. **vol pad** = `volMult x (decayed vol + |feed now - feed at the vault's last state write|)`, capped at `toxicFlowMax`
   (20 bps). The state is only written by a fill or a direct quote, so with few trades the "instant" term is the whole
   drift since the last trade (BTC 304 bps, ETH 180 bps) and the pad sits at its 20 bps cap all the time.
2. **basis pad** = `|mark - feed|` (basisSurcharge 1.0x), on top of the worst-of-two reference `max/min(mark, feed)`:
   a mark that trails the feed (mark pushed only on a 10 bps move) widens the quote twice.
3. base + fee (+ skew / impact / quad / toxic with inventory and flow).

So three things tighten the quote, in this order of effect:

- **book every feed move** (`FEED_BOOK_VOL=1`): the keeper appends a permissionless OracleAmm op-2 quote to each feed
  write (no extra signature, no extra fee). The pad becomes the Hawkes sum of the last 60 s of moves instead of the
  drift since the last trade. `volMult` 10000 -> 5000 halves it again (mean 4.7 vs 9.9 bps in the clustered-jump test)
  without losing the protection that test measured; 2500 did lose it.
- **keep the mark next to the feed**: `THRESHOLD_BPS=5` instead of 10 (4 was soaked: it used 98% of the budget) (mean |mark - feed| 1.6-2.2 bps in the replays).
- **lower the floor**: base 5 / reduce 5 / maxSkew 1 / crossBeta 1 = 4 bps LP net floor (taker pays 5 + 2 fee on an
  opening fill, 4-5 on a reducing one).

## Keeper changes (all opt-in; nothing changes without `TIGHT=1`)

| env | effect |
|---|---|
| `FEED_STREAM=1` | Hermes price **stream** (1 update/s) drives the AMM feed; every streamed price is cross-checked against the exchanges' newest readings and evaluated at once (cached mark / slot / blockhash, no preflight). REST poll loop unchanged = fallback when the stream is silent (watchdog 5 s, auto-reconnect). |
| `FEE_PAYER=oracle` | the oracle key pays: 1 signature = 5,000 lamports per feed write; Pyth post + crank = 2 txs x 1 signature = 10,000 lamports (was 15,000). Falls back to the funder with an ALARM when the key holds < 0.03 SOL; logs the balance in days-of-budget, ALARM below 2 days. |
| `FEED_BOOK_VOL=1` | books each move write into the vault's vol state (see above). A failed booking quote is detected and the feed is rewritten alone at once; 3 failures pause booking for 10 min. |
| `BUDGET_SOL_PER_DAY=0.14` | **budget governor**, one budget for both keepers (per-keeper spend files under `~/.cache/lean-keeper-budget/<program>/`, summed by each reader; survives restarts). Token bucket: capacity 15% of the budget, refill (budget - capacity)/day, so any 24 h window spends <= the budget. Bucket >= 60%: triggers x1; below: `FEED_MOVE_BPS` and `THRESHOLD_BPS` are multiplied geometrically up to `BUDGET_MAX_MULT` (4) at 10%; below the 30-min mandatory reserve MOVE writes stop and only heartbeats / liveness pushes go out (ALARM). Every transaction is charged 5,000 x signatures when sent and corrected to `meta.fee` once confirmed (refunded if it never landed). ALARM when the raised feed trigger exceeds the safe bound (net floor - 1 bps). |
| guard write (on with the stream; `FEED_GUARD=0` off) | a streamed price that fails the cross-check (Pyth vs exchanges > 50 bps) or is an unconfirmed > 50 bps jump is written **with a confidence band as wide as the disagreement** instead of leaving the old price on-chain; the vault widens both sides by it. Cleared by the first confirmed price. |

`scripts/lean-r4-keepers-start.sh` reads an optional settings file `~/.lean-r4-keepers.env` (KEY=VALUE), so a cron
restart keeps the mode. `TIGHT=1` there sets: FEED_STREAM=1 FEED_BOOK_VOL=1 FEE_PAYER=oracle FEED_MOVE_BPS=2
THRESHOLD_BPS=5 MIN_INTERVAL_MS=5000 MAX_PUSHES_PER_HOUR=600 BUDGET_SOL_PER_DAY=0.14.

## Mainnet run order

The tight floor is only safe with the fast keepers running, so: fund, keepers, verify, params.

```bash
cd ~/percolator-cli            # after merging this branch
export SOLANA_RPC_URL="https://mainnet.helius-rpc.com/?api-key=$(tr -d ' \n' < ~/.helius)"

# 0. before: what the vault quotes now (read-only)
npx tsx scripts/_r4-amm-quote-now.ts

# 1. fund the oracle key (fee payer of BOTH keepers). 0.14 SOL/day budget + ~0.02 SOL float for the two Pyth
#    scratch accounts (rent, returned by every push): 1.5 SOL = ~10 days.
~/.local/agave-latest/bin/solana transfer GidoyxeAwxEJNFf35QXosmQq8ZPm13csVBRmciAxGw7i 1.5 \
  -u "$SOLANA_RPC_URL" -k ~/.config/solana/id.json --allow-unfunded-recipient

# 2. keepers -> tight mode (params still 13/13/3/3: the wider floor is safe with the faster keepers)
printf 'TIGHT=1\n' > ~/.lean-r4-keepers.env
stop_keepers() { for f in "${TMPDIR:-/tmp}"/lean-quote-keeper-{4EWHoCLweWAbb1DZ2sUfLRLnL9xvNJEwhnekaV7qthAp,74R9JRiAPgt1J7Aq9UVS2uhzY8hNds6J5tEjGwqAbB16}.lock; do [ -f "$f" ] && kill -TERM "$(cat "$f")"; done; sleep 25; }
stop_keepers                                  # by lock-file pid (clean shutdown: each sweeps its funder-paid Pyth scratch account)
scripts/lean-r4-keepers-start.sh              # (cron runs this every 5 min anyway)
tail -n 40 ~/lean-quote-keeper.out ~/lean-quote-keeper-eth.out
#    expect: "fee payer = the oracle key", "FEED_STREAM=1", "feed FAST PATH ON", "budget governor ON ... shared by 2
#    keeper(s)", "vol booking ON", then "feed move (fast): ... landed +3xx ms" lines and "vol booked with N writes (0
#    booking failures)"

# 3. after ~10 min: health, spend, and the quote (the vol pad should have dropped from 20 to a few bps)
LEAN_SYMBOL=BTC npx tsx scripts/_lean-quote-keeper.ts --health; LEAN_SYMBOL=ETH npx tsx scripts/_lean-quote-keeper.ts --health
grep 'heartbeat: budget' ~/lean-quote-keeper.out | tail -n 1
npx tsx scripts/_r4-amm-quote-now.ts

# 4. params, in place on the existing ctx (ONE UpdateOracleAmm; per-market caps are not touched: the script sends the
#    12 global params only and asserts maxInv / maxFill / maxFeedAge unchanged). DRY first, then --live.
export AMM_BASE_SPREAD_BPS=5 AMM_REDUCE_SPREAD_BPS=5 AMM_MAX_SKEW_BPS=1 AMM_CROSS_BETA_BPS=1 AMM_VOL_MULT_BPS=5000
npx tsx scripts/lean-mainnet-r4-amm-params.ts
npx tsx scripts/lean-mainnet-r4-amm-params.ts --live      # writes minHalfSpreadBps 4 / feedBandFloorBps 6 to the manifest
#    floor went DOWN: restart the keepers AFTER (they read the band floor and the safe-trigger bound from the manifest)
stop_keepers; scripts/lean-r4-keepers-start.sh

# 5. smoke + after. The smoke compares the ctx's last quote slot with the client predictor; a keeper write (and now its
#    booking quote, which overwrites that slot) landing in between makes those checks fail spuriously — with the fast
#    keepers that is the usual case (devnet: 40 ok / 4 failed with keepers running, 44 / 0 with them stopped). So stop
#    the keepers for the ~2 minutes of the smoke (it keeps the AMM feeds fresh itself with the oracle key; the mark's
#    maxStaleness is 9000 slots = 1 h). Cron relaunches the keepers every 5 min: the pause file holds it off.
touch ~/.lean-r4-keepers.pause; stop_keepers
AMM_FLOOR_FEE_MULT=2 CONFIRM_MAINNET=yes npx tsx scripts/lean-mainnet-r4-amm-b8208ca.ts --live
rm ~/.lean-r4-keepers.pause; scripts/lean-r4-keepers-start.sh
npx tsx scripts/_r4-amm-quote-now.ts
# measured spend, any time (read-only; needs the oracle PUBLIC key only):
SINCE=$(date -d '1 hour ago' +%s) ORACLE_PUBKEY=GidoyxeAwxEJNFf35QXosmQq8ZPm13csVBRmciAxGw7i LEAN_MANIFEST=lean-mainnet-r4.json \
  BUDGET_DIR=~/.cache/lean-keeper-budget/EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB npx tsx scripts/_r4-tight-fee-audit.ts
```

Rollback: FIRST `AMM_BASE_SPREAD_BPS=13 AMM_REDUCE_SPREAD_BPS=13 AMM_MAX_SKEW_BPS=3 AMM_CROSS_BETA_BPS=3
AMM_VOL_MULT_BPS=10000 npx tsx scripts/lean-mainnet-r4-amm-params.ts --live` (raise the floor while the fast keepers
still run), THEN `rm ~/.lean-r4-keepers.env` + restart the keepers (old mode, funder pays).

Not in the budget ledger: the backup crank cron (`lean-r4-crank-cron.sh`, every 5 min per market, funder pays). It is
`lazy` — it only pushes when the oracle is within 1/3 of its staleness window, i.e. never while a keeper is healthy.

Anyone else sending `UpdateOracleAmm` (e.g. a caps change) must pass the CURRENT twelve params, or it silently
restores the old spreads: the instruction always rewrites all of them.

## Measured on devnet (evidence in this directory)

Mirror of the round-4 deployment on fresh program ids (9431d62 core / adapter / reward module, b8cca72 OracleAmm
matcher, markets rotated to Pyth adapter PDAs on our own push-oracle shard 4217), caps x10 and LP $841 like the scaled
mainnet vault.

**Spend** (`soak-keeper-*.txt`, `soak-fee-audit.txt`): 31.8 min, both keepers, real Hermes stream, real Pyth posts and
cranks, FEED_MOVE_BPS=2 / THRESHOLD_BPS=4, oracle key pays. Read back from the chain (sum of `meta.fee` over the 607
transactions the key paid): 3,035,000 lamports = **0.1374 SOL/day = $9.76/day**, and the keepers' shared ledger shows
exactly the same 3,035,000. Per market per day: 7,700-9,500 feed writes (5,000 lamports) and 2,400-2,700 mark pushes
(10,000 lamports). That is 98% of the budget and ABOVE the governor's steady refill (budget minus the 15% burst
capacity = 0.119 SOL/day), so at 2/4 the governor would keep the triggers slightly raised. The launcher default is
therefore THRESHOLD_BPS=5; soaked for 25.4 min in a quieter window (`soak2-keeper-*.txt`, `soak2-fee-audit.txt`): **0.0768 SOL/day =
$5.45/day** (271 txs, ledger again identical to the lamport) read back from the chain. (Offline replay of 75 min of recorded ticks, `replay-75min.txt`, a
different window: 0.115 SOL/day at 2/4, 0.103 at 2/5, 0.078 at 2/10.) On a busier day the governor raises both triggers. Latency, price received -> write visible at `processed`: p50 ~280 ms, p90 ~440 ms, max 1.6 s.

**Hard cap** (`cap2-keeper-*.txt`: budget 0.04 SOL/day, burst 3%, 18 min): bucket 100% -> 57% (trigger x1.08) -> 43%
(x1.62) -> below the mandatory reserve: MOVE writes off (~190 skipped per keeper), heartbeats and liveness pushes
continue, `--health` 0, feed never stale. `cap-keeper-*.txt` is the degenerate case of a budget below the heartbeat
cost itself (straight to heartbeat-only).

**Latency arbitrage** (`arb-replay-*.txt`, `arb-replay-summary.txt`): the real keeper on 8 min of replayed real BTC
ticks (Pyth stream ticks and exchange REST readings exactly as late as recorded) with six injected jumps
(+10, -10, +20, -20, +50, -50 bps), against an informed taker that sees the Coinbase websocket and the jumps at once,
polls the vault at `processed` every 150 ms and takes max-size fills (limit at its break-even) whenever the quote is
beyond the truth by more than its fee. LP P&L = per-fill markout against the truth, net of the LP's fees:

| LP net floor | params (base/reduce/maxSkew/crossBeta, volMult 2500) | taker fills | notional | LP P&L | mean quoted half-spread incl. jump periods |
|---|---|---|---|---|---|
| 3 bps | 4/4/1/1 | 8 (+2 lost the race) | $595 | -$1.79 | 11.1 bps |
| 4 bps | 5/5/1/1 | 7 (+2) | $479 | -$1.31 | 11.3 bps |
| 6 bps | 7/7/1/1 | 6 (+1) | $479 | -$1.30 | 12.8 bps |
| 8 bps | 9/9/1/1 | 7 (+1) | $701 | -$2.52 | 16.2 bps |

The floor does not decide the outcome against 10-50 bps jumps (the differences between rows are which fills happened
to land inside the 1-2 s window). By jump size, all four runs together: 10 bps: 5 fills, LP -$0.13 (-5 bps of the
notional, $0.02 per jump); 20 bps: 8 fills, -$0.81 (-13 bps, $0.10 per jump); 50 bps: 15 fills, -$5.99 (-42 bps,
$0.75 per jump). **These are for a taker that sends one fill and waits ~1.1 s for it**; a taker sending in parallel
gets more fills into the same window and is limited only by the impact / quad / toxic pads on inventory-increasing
fills (six consecutive fills at 42 -> 11 bps of profit in the pre-guard 3 bps run) and by the LP's inventory headroom
— inventory-REDUCING fills carry no escalating pad at all, and the mainnet LP holds inventory on both markets.
Without the guard write a 50 bps jump froze the feed for ~6 s (cross-check refusal); with it the window is 1-2 s.

A floor matters for moves of about its own size. Offline, 75 min of recorded ticks (`replay-75min.txt`), keeper policy
2 bps / 4-5 bps, LP pads at zero: episodes in which the truth was beyond the on-chain reference by more than a taker
needs, each ~2 bps of excess for 0.5-0.9 s (= ~$0.02 on a max fill):

| LP net floor | LP flat (taker needs floor + 5 bps) | fill reduces LP inventory (floor + 3 bps) |
|---|---|---|
| 4 bps | 10 episodes (BTC 3, ETH 7) | 20 (BTC 7, ETH 13) |
| 6 bps | 4 | 10 |
| 8 bps | 3 | 4 |

So a perfect latency taker that hits every episode with a max fill takes roughly $4-8/day from a 4 bps floor at these
caps, $1.5-4 at 6 bps, about $1 at 8 bps; none of it existed in the first 23 minutes of the recording, all of it came
from two bursts. With the governor's triggers raised x1.5 / x2 (3 / 7.5 and 4 / 10 bps) the counts were 10-11 and
20-21: the raised trigger did not open more of them.

**volMult** (`arb-clustered-volmult-*.txt`): floor 4, three 20 bps jumps 8 s apart in one direction, then three back.
volMult 2500: 3 fills, LP -$0.25 (the second jump got through: pad 3 bps), mean vol pad 1.9 bps; 5000: 2 fills,
-$0.16, mean pad 4.7 bps, mean quoted half-spread 13.1 bps; 10000: 2 fills, -$0.16, pad 9.9 bps, half-spread 18.0 bps.
One run each: indicative, not a distribution.

**Smoke** (`smoke-4bps.txt`): `lean-mainnet-r4-amm-b8208ca.ts --live` at 5/5/1/1, volMult 5000, AMM_FLOOR_FEE_MULT=2:
44 ok, 0 failed (keepers stopped; `smoke-4bps-keepers-running.txt` shows the 4 spurious predictor mismatches otherwise).

## Risks

- **Fat-tail jumps are not covered by any floor.** Hermes publishes once a second and trails Coinbase by ~0.3 s; a
  write lands ~0.3-0.5 s after the tick. For 1-2 s after a jump an informed taker fills at the old price: the LP
  loses roughly (jump - edge) x maxFill per fill (devnet, maxFill 2000 = $117: measured $0.75 per 50 bps jump and
  $0.10 per 20 bps for a one-fill-at-a-time taker). The bound per jump is NOT one fill: it is the inventory headroom
  (maxInv, plus the LP's existing inventory on the reducing side) at pads that only grow on increasing fills.
- **Budget exhaustion** stops MOVE writes (heartbeats continue): quotes can then be stale by more than the edge. It
  ALARMs; raise the budget or the floor. Hours of sustained high volatility raise the triggers first (up to 4x = 8 bps
  feed / 20 bps mark); above x1.5 the feed trigger exceeds the 3 bps safe bound for a 4 bps floor (ALARM).
- **Stream drops**: watchdog 5 s, reconnect with backoff; meanwhile the REST poll (2 s) feeds the same decisions, so
  the feed is at worst as fresh as today.
- **Oracle key runs dry**: writes fail, feed expires after 60 s, the AMM fails closed. ALARM below 2 days of budget.
- **Pyth vs Coinbase basis** (BTC +3.6..4.5 bps, ETH ~+1 bps during the recording) is not latency and is not
  protected by anything here: the vault quotes around Pyth by design.
- The booking quote makes the keeper's feed write depend on a second program; handled (resend without it), and a
  guard write never carries it.
