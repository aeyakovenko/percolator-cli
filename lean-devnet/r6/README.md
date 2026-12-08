# Round 6 — move the live bounty onto new markets on the 8dc1bbe insurance module (2026-12-08)

Owner decision: "withdraw our funds and make new markets and update readme with new addresses". **Nothing in this
directory was sent to mainnet.** The mainnet part is a DRY run (account reads and simulations): `proof/mainnet-dry.txt`.
The `--live` run is the operator's.

## Verdict

| | |
|---|---|
| script | `scripts/lean-mainnet-r6-migrate.ts` — DRY by default, `--devnet` on a mirror, `--live` needs `CONFIRM_MAINNET=yes`; resumable (state file + chain state), conservation checked after every step |
| devnet rehearsal | the whole thing, end to end, on a fresh mirror of the live layout (06b4f17 → 08abab6 in place, 4 markets, third parties with their own keys), with the production keepers and liquidator running: **115 ok, 0 failed**, 121 transactions; resumed afterwards as a no-op (85 ok, 0 transactions) |
| third parties | closed by the protocol's own permissionless path only; every one of them then took ALL its collateral out with its own key (4 of 4; deposited $228.95, took out $228.78 — the difference is their own trading PnL and fees) |
| mainnet DRY | **46 ok, 0 failed** on the live state of 2026-12-08 ~21:50 UTC |
| money (mainnet, today's marks) | comes back by itself: **$4,444.49** (→ $444.44 per target). The four locked buffers ($2,499.86) go to the reward pots at resolve; bidding for them brings back **$2,502.06 uncontested for 0.324 wSOL burned + 0.075 SOL of epoch rent** (net $2,478) → **$694.65 per target**. Contested (devnet): 85 % of a pot came back, 72 % net |
| new markets | `bufferAuth` = the funder key (owner decision): the round-6 buffers stay ours to withdraw (op 25); asserted on chain by the script |

## Why the old markets have to die first

`8dc1bbe` = `08abab6` with a new `insurance_module` (core, adapter, reward module and matcher are byte-identical). The
new module signs a Withdraw with `["ins_pool", market, cooldown, bump]`; the four live pools are
`["ins_pool", market]`. After an in-place upgrade no old pool pays anybody, while a Deposit into one still lands as
long as its market is ACTIVE (`lean-devnet/8dc1bbe/README.md`, proved on devnet). `8dc1bbe` refuses a Deposit on any
non-ACTIVE market. So the order is forced:

1. our receipts out (the only receipts with shares on the module are ours: full scan, checked again before the upgrade);
2. all four markets out of ACTIVE. They have no admin: the only way is `StartWindDown`, which anyone may call once the
   oracle has not been updated for `maxStaleness` = 9,000 slots. That needs OUR keepers stopped;
3. the upgrade — only with no ACTIVE old market and nothing but the 1,000 dead shares in every old pool;
4. new markets.

`08abab6` still takes deposits into WINDDOWN / RESOLVED markets, so "not ACTIVE" alone does not close the door until
the new code is live. The script therefore scans every receipt of the module immediately before `ExtendProgram`,
again immediately before the deploy, and again after it; a share that slipped in between stops the run BEFORE any
3-seed pool exists and prints the rollback (the 08abab6 ELF back onto the id lets that holder out; rehearsed in
`lean-devnet/8dc1bbe/`). After the upgrade a Deposit into each old pool is simulated and must fail 101.

## The steps (`scripts/lean-mainnet-r6-migrate.ts`)

| step | what | devnet rehearsal |
|---|---|---|
| 0 preflight | builds == the pinned ELFs (8dc1bbe, and the 08abab6 module for a rollback); the five programs on chain (hash, upgrade authority, key files); every market / pool; FULL receipt scan (ours only?); every portfolio (ours / third party); keepers on this machine (lock pids, pause file); a running reward bidder refuses; the money; SOL; simulations; the reward-pot plan; the deploy runbook's own DRY with step 5's environment | all ok |
| 1 insurance | withdraw our receipts (cooldown 0) | 2 x $555.729 |
| 2 close | our prize pairs bilaterally (Pyth crank + Trade mode 1), settle, empty every flat portfolio of ours; an LP that still holds inventory keeps max(110 % of its notional, 3 x IM) | pairs closed; LP kept $43.54 behind the 835-unit BTC short a third party held against it, $1,067.96 out |
| 3 wind-down | REFUSES while a keeper of an old market runs or the pause file is missing (names pid and file). Waits for all four oracles to be stale; any crank restarts that market's wait and its fee payer is printed. `StartWindDown` x 4 in ONE transaction; Op 13 per open leg (long form: sibling legs refreshed); `ResolveMarket`; `ClaimResolved`; our collateral out | refused with the 4 keeper pids; after the stop: a stranger's crank on BTC0 was detected and named; 36 min later all four wound down in one transaction; the liquidator (`WINDDOWN_CLOSE=on`) closed the BTC legs and resolved BTC / ETH first, the script did the ETH legs, BTC0 / ETH0 and the last claim — no conflict |
| 3b reward pots | per old market: empty epochs until one more halving gains less than an epoch costs, then the max-net bid `b* = sqrt(V·L) − L`, settle, claim; the remainder again while it nets more than its epoch; every epoch is watched and a foreign bid answered with `b*` against `Bvirt + theirs`; final pass claims every receipt of ours | see "Reward pots" |
| 4 upgrade | gate, `ExtendProgram` +10,240 B (loader minimum; the ELF is 432 B larger), gate again, deploy, on-chain sha256 == `013d3dac…e0ff2c`, scan again, seal (Deposit into each old pool = 101) | upgraded at slot 530961000; 4 x seal = 101 `invalidStatus` |
| 5 new markets | TARGET = floor((funder USDC now − before step 1) / 10) to the cent; `scripts/lean-v2-deploy.ts` steps 3..7 with `V2_REV=8dc1bbe` on the same program ids / Dex / portfolios; `bufferAuth == funder` asserted on chain | TARGET $674.14; markets ids 5 / 6; deploy runbook 36 ok |
| 6 manifest | round 6; new markets under `markets`, the old ones under `resolvedMarkets`; verification incl. op 25 `WithdrawBuffer` simulated OK for the funder and 102 for any other key | done |

`--until=N` stops after step N; `--wait` polls through the stale wait; `--no-pots` skips 3b, `--pots-only` runs it later.

Parameters of the new markets = round 5's funded markets: funding cap 5 bps / 8 h + adapter `fundingBpsPerStep` 1,
`maxFrontBps` 5000, `maxMove` 5, IM 2000 / MM 1000, liqFee 50, insurance cooldown 0 (3-seed pool created in the
CreateMarket transaction; the receipt signs its first deposit), tight OracleAmm ctx pinned to the LP portfolio, prize
pairs at 2x. **Different: `bufferAuth` = the funder** (round 5: zero).

## Devnet rehearsal (`rehearsal/`)

Mirror (`scripts/lean-r6-devnet.sh mirror`, `mirror-migrate`; `0a-*`, `0b-*`): a 06b4f17 deployment in the mainnet
layout, then `lean-mainnet-r5-migrate.ts --devnet` at TARGET $555.73 — the same history as mainnet: legacy BTC0 / ETH0
(ids 1 / 2, $694.20 buffers), funded BTC / ETH (ids 3 / 4), all at 08abab6, 2-seed pools. Programs: percolator
`Ey4EzZkX…`, insurance module `C9XmdPCt…`. The production start scripts (`lean-r5-keepers-start.sh`,
`lean-r5-liquidator-start.sh`) ran four keepers and the liquidator on it (`logs-old/`).

Third parties with their own keys (`scripts/_r6-devnet-third.ts setup`, `1-*`), after today's mainnet state: hunter H
with an ETH long of 249,195 and an equal short on two portfolios of its own (owner `3fwMAk…` on mainnet holds exactly
that; `5mEDPF…` is empty now), T2 with a BTC long opened through the OracleAmm (so the LP holds inventory against a
third party — the branch a trade between DRY and live would create), T3 with $44.71 of idle collateral, one empty
portfolio.

| | file | result |
|---|---|---|
| steps 0–2, then refused | `2-*` | 9 transactions; `STOPPED at step 3` with the four keeper pids and the pause file |
| keepers stopped by the pid in their own lock files; pause file created | | |
| a stranger cranks BTC0 | `3a-*`, `3-migrate-wait-first-part-*` | `BTC0: the oracle was UPDATED at slot 530951262 … Fee payer …: 6LYtNhDK… (NOT the funder / liquidator key …)` — that market's wait started again |
| (my restart of the run with fixed 3b code, 15 min into the wait — the wait is on chain, nothing was lost) | | |
| steps 3–6 | `3-migrate-wait-steps-3-6.txt` | **115 ok, 0 failed** |
| third parties withdraw with their own keys | `4-*` | 4 ok, 0 failed |
| soak on the new markets, production keepers + liquidator started by the production start scripts from the new manifest | `logs-new/`, `5-*` | see "Soak" |
| the migration run again | `6-*` | 85 ok, **0 transactions** |

Timeline (UTC): 21:01:19 start · 21:01:43 steps 1–2 done · keepers stopped ~21:02 · stranger crank on BTC0 ~21:03 ·
**21:38:09 StartWindDown x 4** (9,001 slots after the last crank, 36 min at ~239 ms/slot) · 21:38:24 all four RESOLVED ·
21:40:51 pots done · 21:41:04 module upgraded · 21:41:44 new markets · 21:43:19 verified.

Conservation `V == SPL == C + I + R + F + B` held after every step: $7,255.76 at the start → $2,854.31 after our money
was out → $308.78 after the pots (third-party collateral + the liquidator's $80 + dust) → $7,050.18 at the end.

### Third parties

| portfolio | before the wind-down | after | took out with its own key |
|---|---|---|---|
| hunter long ETH 249,195 `DutxmEdp…` | $79.36, unsettled −$0.23 | flat, $79.25 | $79.251581 |
| hunter short ETH 249,195 `5a6VDDir…` | $74.74, unsettled +$0.23 | flat, $74.85 (its gain paid by `ClaimResolved`) | $74.845774 |
| AMM taker long BTC 835 `iX8vcWWN…` | $29.94, unsettled +$0.005 | flat, $29.97 (closed, resolved and claimed by the liquidator) | $29.971201 |
| idle `AXjUbzEE…` | $44.71 | $44.71 | $44.710000 |

The script signs nothing for them: Op 13 and `ClaimResolved` are permissionless and pay into THEIR portfolio;
`WithdrawCollateral` was simulated with their owner as the unsigned signer (all OK on the RESOLVED markets) and then
actually sent by them (`4-*`).

### Reward pots (step 3b)

The devnet reward cfgs start at reserve rate 1,000,000 (mainnet: 3,527,696 BTC / 119,228 ETH), SOL/USD $59.73.

| pot | what happened | recovered | burned | epochs (rent + fees) | net |
|---|---|---|---|---|---|
| BTC $556.19 — uncontested | 10 empty epochs to rate 1,000, bid 0.0714 wSOL → $551.89; remainder $4.30 at rate 2,000: bid 0.00078 → $4.25 | **$556.14 (99.99 %)** | 0.0722 wSOL ($4.31) | 12 ($1.17) | **$550.66** |
| ETH $556.32 — uncontested | the same | **$556.27 (99.99 %)** | 0.0722 wSOL ($4.31) | 12 ($1.17) | **$550.79** |
| BTC0 $694.76 — a sniper bid its best response (0.2456 wSOL, $14.70) into our "empty" epoch at rate 7,812 (`3b-rival-BTC0-*`) | the script answered in the same epoch with 1.458 wSOL (b* against Bvirt + the sniper) | $594.84 (85.6 %); **the sniper took $99.84** | 1.459 wSOL ($87.14) | 9 ($0.88) | $506.82 |
| ETH0 $694.76 — a rival added 3 x our bid (0.2676 wSOL, $16.01) after our bid at rate 1,000 (`3b-rival-ETH0-*`) | answered with +1.409 wSOL | $589.23 (84.8 %); **the rival took $105.25** | 1.498 wSOL ($89.47) | 11 ($1.07) | $498.69 |

- Uncontested the plan and the chain agree to the atom (`rateAfter` 2,000 after a healthy epoch: the v2 reward module
  lets the rate at most double; the remainder below the $1 minimum batch cannot be auctioned by anybody).
- Contested: whoever bids `r` in the same epoch takes `pot × r / (ours + r + Bvirt)`. In these two cases answering
  was right — not answering the ETH0 rival would have left us $173 for our $5.33 — but it costs: ~72 % net instead
  of ~99 %. A bid in an
  epoch's last slots cannot be answered at all (the script needs 3 slots). The empty epochs are the exposed ones: the
  pot gets cheaper for an entrant with every halving, and anybody can start epochs too.
- **The answer rule was tightened AFTER this rehearsal** (review finding): the rehearsed code answered ANY foreign bid
  with `b*`. At mainnet's starting rates that would have been wrong — one lamport from a stranger in the first
  "empty" BTC0 epoch (rate 3,527,696, Bvirt 2.45 SOL) makes `b*` ≈ 2.9 SOL for about half the pot. Now
  `potAnswer` (`src/lean/r6-plan.ts`) answers only when that nets more than letting the epoch settle and sweeping the
  rollover at the rate the settlement leaves (on the v2 module a bid below `ceil(Bvirt/4)` still halves the rate, so
  a dust bid costs nothing). Unit-tested on exactly these cases (the dust bid and a quarter-Bvirt bid at the mainnet
  rate: not answered; the rehearsed sniper and the 3x rival: answered); on chain only the unchanged send path was
  rehearsed, plus a no-op `--pots-only` run of the new code (`7-*`).
- **Budget.** Step 3b burns at most `R6_POTS_MAX_SOL` (default 5 SOL) per run and never takes the funder below
  `R6_POTS_SOL_FLOOR` (default 1 SOL; steps 4–5 need ~0.25). Uncontested it needs 0.40 SOL. A pot it cannot finish
  inside the cap stays in its reward cfg (`--pots-only` later); step 5 goes on with what is back.
- The bid never exceeds the pot's value: `b* + Bvirt + others <= V` at the Pyth SOL/USD price (checked in the DRY and
  in `tests/lean/r6-plan.test.ts`). A fixed `SOL_PRICE_USD` is accepted on devnet only.

### Soak on the new markets (`logs-new/`, `5-*`)

Old liquidator stopped, pause file removed, then `lean-r5-keepers-start.sh` / `lean-r5-liquidator-start.sh` with the
new manifest: they start **two** keepers (BTC, ETH; `PYTH_SEED_TAG=r6`) and one liquidator; nothing for the resolved
markets. 6.5 minutes (21:42 – 21:48 UTC):

| | |
|---|---|
| keepers | BTC 22 pushes, ETH 19 (1 failed: blockhash not found, retried); feed-age posts kept the Pyth accounts under 30 s; oracle age at most 1 % of `maxStaleness` |
| liquidator | 179 ticks, 0 failed; 12 loss refreshes on the new prize legs; nothing at risk |
| AMM probe (`5-soak-amm-probe.txt`, read-only, 40 probes per market) | open buy 40/40 and open sell 40/40 on both markets; mode-1 exit of the long 39/40 (the one miss: the probe's first tick, before the AMM held the short); exit of the short 0/40 as expected (the AMM held no long to reduce against); mark lag at most 2.67 bps; client quote model == simulation on every probe |
| real fills | the long prize portfolios bought 2,030 BTC units / 67,313 ETH units from the AMM (`5b-*`) and closed them in mode 1 (`5c-*`); the AMM ended flat |

## Mainnet DRY (`proof/mainnet-dry.txt`, 46 ok, 0 failed)

State drift since the brief: `5mEDPF…` is empty; owner `3fwMAk…` now holds an ETH long of 249,195 on `6m85Di…` and
an equal short on `4Nkhx…` ($130.24 of collateral, all of it initial margin right now). Both legs are closed by the
wind-down at the frozen mark.

| | |
|---|---|
| receipts on the module | 4, all ours; BTC and ETH hold 555,729,000 shares each ($1,111.458); no third-party share |
| comes back by itself | receipts $1,111.46 + our portfolios $3,333.9 (incl. the unsettled gains in R) − closing fees $0.88 = **$4,444.49** |
| buffers | BTC $555.73, ETH $555.73, BTC0 $694.20, ETH0 $694.20 = **$2,499.86**, `bufferAuth` zero: op 25 simulates 102 for everybody → reward pots at resolve |
| reward pots, contested | bounded by the cap above: at most 5 SOL burned (the four pots are worth 41.7 SOL at $59.95, so "never more than the pot is worth" alone would not protect a 14-SOL wallet) |
| reward pots, uncontested, SOL $59.9 | BTC / BTC0 (rate 3,527,696): 12 empty epochs each; ETH / ETH0 (rate 119,228): 7 each; then bids of 0.0713 / 0.0890 / 0.0713 / 0.0890 wSOL and a second sweep of ~0.0008–0.0010 wSOL. **Recovered $2,502.06 (99.99 %; includes the $2.4 of fees already in the pots), burned 0.3240 wSOL ($19.4), 46 epochs = 0.0752 SOL ($4.5), NET $2,478.11.** The funder needs 0.40 SOL for it and holds 14.17 |
| new per-target size | **$444.44** without the pots, **~$694.65** with them (uncontested); fixed in step 5 from what is actually back. The funder's own $1.02 USDC is not used |
| SOL | ExtendProgram rent 0.0713 + new accounts 0.0404 + fees ~0.02 = 0.132 SOL, a transient deploy buffer of 0.083 (refunded), + 0.40 for the pots |
| the wait | 9,001 slots at ~214 ms/slot = **~32 min** after the last oracle update of each market |
| simulations | both Withdraws OK, both bilateral closes OK, `StartWindDown` 105 on all four (not stale), op 25 on the old buffers 102, the deploy runbook's DRY with step 5's environment (r4 reference reads, `BUFFER_AUTH=wallet`) 13 ok |

Not simulable on mainnet before it exists: op 25 on a round-6 market (shown on devnet: OK for the funder, 102 for any
other key, in the script's step 6, which runs the same check live).

## Operator sequence for `--live`

0. **Merge this branch into the checkout cron uses (`/home/ubuntu/percolator-cli`, master) and run from there.** The
   start scripts there must know `lean-mainnet-v3.json`, and the script must write that file where cron reads it. The
   new precedence is inert until the file is complete (`round6CompleteAt`). Run the DRY once more from there.
1. `CONFIRM_MAINNET=yes npx tsx scripts/lean-mainnet-r6-migrate.ts --live` — steps 0–2 (about a minute, ~9
   transactions), then it stops with exit 3 and prints the four keeper pids. From here the old markets run without our
   insurance; the prizes are in the wallet.
2. `touch ~/.lean-r5-keepers.pause ~/.lean-r5-liquidator.pause`, then `kill` the four quote-keeper pids it printed
   (BTC, ETH, BTC0, ETH0). Leave the running liquidator alone: it helps the wind-down. Do not start a reward bidder.
   (`~/.lean-r5-keepers.env` and `~/.lean-r5-liquidator.env` set no `LEAN_MANIFEST` today — checked — so the start
   scripts will pick the new manifest by themselves in step 4.)
3. `CONFIRM_MAINNET=yes npx tsx scripts/lean-mainnet-r6-migrate.ts --live --wait` — waits **~32 minutes** (9,001 slots
   from the last crank of each market; step 2's own crank on BTC and ETH is the latest). If anybody cranks a market
   meanwhile its wait starts again and the script names the fee payer. Then, without further input: wind-down and
   resolve (~15 s), reward pots (~3–4 min), upgrade (~15 s), new markets (~40 s), verification. A stop anywhere is
   resumed by the same command.
4. **At once** when it prints its last line (the new markets have no keeper and no liquidator until then, and a market
   whose oracle is 9,000 slots old can be wound down by anybody): `kill` the old liquidator's pid;
   `rm ~/.lean-r5-keepers.pause ~/.lean-r5-liquidator.pause`; then `scripts/lean-r5-keepers-start.sh` and
   `scripts/lean-r5-liquidator-start.sh` (or wait for cron, ≤ 5 min): two keepers and one liquidator from
   `lean-mainnet-v3.json`. Restart the monitor with `LEAN_MANIFEST=lean-mainnet-v3.json`.
5. `npx tsx scripts/lean-r6-readme.ts --write`, look at the diff, commit `lean-mainnet-v3.json`, its state file and
   `README.md`.

**No way back.** After step 1–2 the round-5 prizes are in the wallet. If somebody keeps cranking an old market (one
Pyth post + crank every < 32 min, a few cents) step 3 waits for as long as they do; the script names the fee payer
each time but cannot stop it, and it has no path that re-creates round 5. The choices then are to wait it out, or to
re-fund the old markets by hand. On mainnet our own keepers pay with their own fee-payer key, which the script
reports as "a keeper fee payer of ours, or a third party": check the keeper pids first.

Why the liquidator's pause file too: its lock is per market set, so a liquidator on the new manifest would start next
to the old one (same key, same takeover portfolio) as soon as the manifest is complete. Two liquidators on one Dex were
NOT rehearsed (the devnet run pins one lock file): the pause file is the only guard.

## README

Round 6's addresses exist only after the live run, so the README update is a generator:
`scripts/lean-r6-readme.ts` renders the round-6 section (every address: markets, pools, receipts, ctx, portfolios;
the 8dc1bbe module hash; what happened to the buffers and why), marks round 5 historical, and puts a round-6 note
under "Trust model" (the funder key now also holds `bufferAuth`; it stays a key we hold; insurance LP stays
permissionless). Rendered from the devnet rehearsal's manifest: `README-round6-preview.md`; the diff `--write` makes on
a copy of the repository README: `README-round6-preview.diff`. The repository README itself is unchanged in this
branch (round 5 is still what is live).

## Client changes

- `src/lean/r6-plan.ts` (pure, `tests/lean/r6-plan.test.ts`, 9 tests): `upgradeGate`, `sealBroken`, `r6Target`,
  `keeperGate`, `lpKeepWhileOpen`, `maxNetBid`, `potNextStep`, `potPlan`, `potAnswer`.
- `scripts/lean-v2-deploy.ts`: `V2_ROUND` (the manifest's round number; default 5); from round 6 on it refuses
  `BUFFER_AUTH` other than `wallet` (standing rule: `bufferAuth` is the funder key and stays a key we hold).
- `scripts/lean-r5-keepers-start.sh`, `lean-r5-liquidator-start.sh`: `lean-mainnet-v3.json` wins once complete; the
  layout is read from the manifest served (round 6: BTC ETH only); the pause files' paths can be overridden
  (`R5_KEEPERS_PAUSE`, `R5_LIQUIDATOR_PAUSE`) so that a devnet rehearsal never touches the mainnet ones.
- `npm run -s test:unit`: 337 pass, 0 fail. `npm run -s typecheck`: clean.

## Findings

1. **A 9,000-slot staleness window is ~32 minutes, not an hour**: mainnet runs at ~214 ms/slot today (measured over
   the last 9,000 slots, `scripts/_r6-slot.ts`). That is also how long a keeper outage may last before anybody can
   wind a market down.
2. The four locked buffers are not lost: the reward auction gives them back for ~1 % of their value when nobody else
   bids. With a competitor it is a real auction (devnet: 14–15 % of a pot went to a rival that spent $15–16).
3. The liquidator's lock is per market set, not per Dex: two manifests on one Dex mean two liquidators unless the
   pause file is used.
4. Resuming after step 5 must never "empty our flat portfolios" again (they hold the new prizes). Found in the no-op
   resume on devnet before it could matter; guarded by the state file's `funded` mark.
