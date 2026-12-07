# percolator-lean 08abab6 — client port next to 06b4f17, funding on Pyth-fed markets, devnet evidence, round-5 migration plan (2026-12-07)

`08abab6` = `06b4f17` (the live round 5) + upstream #25 (OracleAdapter funding gate / clamp, Op 13 freshness) and #30
(OracleAmm LP pin). Nothing in this directory was sent to mainnet; the mainnet parts are DRY runs (reads and
simulations).

## Verdict

| | |
|---|---|
| client | **READY for both revisions.** One v2 layout table, a revision switch (`V2Rev`) for the three rules that differ. The running round-5 keepers and liquidator work unchanged from this code against the live 06b4f17 deployment (`proof/7-*`: `--dry` on `lean-mainnet-v2.json`, adapter revision detected by code hash). r4 is untouched (323 / 323 unit tests, the r4 and v2 fixtures included). |
| programs | 08abab6 behaves as read from source on devnet: funding is paid by the adapter inside the core's cap, the foreign-portfolio quote is refused (605), the bankrupt wind-down close needs its sibling legs (122 without). |
| funding parameters | **cap 5 bps / 8 h, adapter `fundingBpsPerStep` 1.** NOT r4's 100: the sign of each crank's funding is the direction of that crank's price step and the crank is permissionless — see "Funding". |
| migration | **option (a): in-place upgrade + new funded markets on the same Dex**, rehearsed end to end on a devnet mirror of the live layout with the production keepers running through the upgrade (56 ok, 0 failed). Mainnet DRY: 34 ok, 0 failed. |
| **mainnet** | **DONE 2026-12-07 ~22:30 UTC:** `scripts/lean-mainnet-r5-migrate.ts --live` ran 62 ok / 0 failed (in-place upgrade of percolator / oracle_adapter / oracle_amm_matcher to 08abab6, funded BTC `4ENg346oJfpwqwDKEeFsoz4xaeMHdo1hjCTZz3YttGaf` and ETH `DUM3uwrc9fD6iPax5PjcnyZhBrvjPnNFxtwh7K528oiJ`, prizes moved at $555.73 per target; legacy buffers stay on BTC0/ETH0). Manifest `lean-mainnet-v2-funded.json`; log of the run `proof/8-mainnet-migrate-live.txt`. |

Decided by the owner (2026-12-07): "pull the funds from the old one and open in the new one" — option (a) at the auto
target, no new USDC; the legacy buffers stay on the legacy markets, which stay ACTIVE and cranked. That settles items
1 and 2 below; item 3 (the cap) is the script's default and can still be changed with `FUND_CAP_8H_BPS`.

What that decision accepts:

1. **The in-place matcher upgrade kills the live OracleAmm ctx** (`4Wkxiza…`: its LP pin bytes are zero, the 08abab6
   matcher gives it no quote — devnet: 605 on every probe from the upgrade second on). The plan replaces it with a new
   ctx for the funded markets; the legacy markets get no AMM slot. This is an ABI break for a live account, the "devnet
   + ask" case of the upgrade policy.
2. **The two legacy buffers ($1,388.40) cannot move.** Target size on the funded markets: $555.6x per target with no
   new USDC (12 targets, $6,944.60 in total), or $694.20 per target with $1,384.78 of new USDC.
3. **Funding cap 5 bps / 8 h** (or another value; the cap is frozen at market creation).

## What changed 06b4f17 -> 08abab6 (outside the proofs, the docs and the LiteSVM runner)

| program | change | ABI |
|---|---|---|
| core (`Program.lean`, Op 13 only) | `handleClearDeadLeg`: when the settlement of the closed leg leaves a shortfall, `checkAllLegsFreshLoop` runs over the portfolio: every OTHER open leg must have been refreshed in this slot and its Market must be among the instruction's trailing accounts (accounts 3..). 122 otherwise. | instruction: optional trailing accounts (the 3-account form stays valid for a solvent close and for a single-leg portfolio). No layout / opcode / error number change. |
| core (`Layout.lean`) | the dead opcode constant 18 is gone (the op was already removed at 06b4f17) | none |
| oracle adapter (`computeCrankStep`, `handleCrank`) | the inverted `fundingCfg` gate is fixed and the funding is clamped to the core's cap: see "Funding" | none (same 312 B cfg, same instruction data; `fundingBpsPerStep` @120 now has an effect) |
| OracleAmm matcher (Ops 0, 2) | InitOracleAmm account 1 (was an unused "payer") is the **LP portfolio**; its key (non-zero, 103) is stored at ctx **@80** (32 B, immutable; ctx still 1,712 B). OracleAmmQuote requires `lpPfl == ctx.lpPfl` (605). | ctx bytes 80..112 have a meaning now; a ctx created before 08abab6 has zero there and **gets no quote from the 08abab6 matcher**. Init account 1 changed meaning. |
| reward module, insurance module | source unchanged | **byte-identical ELFs** |
| removed | `Percolator/Verify/MainnetFacts.lean` (the mainnet pubkeys / ELF hash constants inside the proofs). The ELF hashes are now in `PROOFS.md`. | — |

UpdateOracle (the funding cap in the core), CreateMarket, settlement, fronting, buffer, insurance and fees are the
06b4f17 source byte for byte.

## Build

Sources: tarballs of percolator-lean `08abab6` and of the lean-svm revision its `lakefile.toml` /
`lake-manifest.json` pin (`0bf0352`), in `/home/ubuntu/build-tree/08abab6/0bf0352/` (no source modified;
`build-all.sh` there). `scripts/build-and-test.sh` as shipped: **exit 0** in 21 min — proofs, 9 `--certify` ELFs,
17 / 17 LiteSVM suites, `cargo test --release` 58 / 58.

| ELF | bytes | sha256 | vs 06b4f17 |
|---|---|---|---|
| `percolator.so` | 97,416 | `b5c6ff8bd87d29e3cb9e96205111a5640760aa0d5afeb3c98cb89f48dc7ad14f` | +384 B |
| `oracle_adapter.so` | 20,368 | `2f060ed911f41335a72591ab2e8aaad83202739fa59a0310ebe4b27b2221a9ef` | +320 B |
| `oracle_amm_matcher.so` | 25,656 | `1fb047e96e73f109af8399765e236987af47b9cdaa87098f3764fde1aa56f02f` | +408 B |
| `reward_module.so` | 23,560 | `7f067ab8dfc04e8c7bd3ccbcdf996bd19b493b300cbb8f1298986a60755a279c` | identical |
| `insurance_module.so` | 15,824 | `f9114dfcbe44acd451ae105ea9688d7fdd0b53f0252109cd6cff110d6a8071c2` | identical |

`MainnetFacts.lean` no longer exists, so there is nothing of that name to compare with. The reference is the ELF table
of upstream `PROOFS.md` (:88-99): our build equals it for all nine production ELFs (the test-only `evil_matcher.so` is
not listed there).

## Funding

### What the code does

The core has no formula. UpdateOracle applies the `(fundSign, fundE6)` its oracle authority passes, at most
`min(mark x cap x 100 x dt / (1e6 x 72000), maxAllowed - |price step|)` per update (`cap` = `fundingCfg` bits 32..47 in
bps per 8 h, `dt` = slots since the last oracle update, `maxAllowed` = the maxMove clamp of this update). The oracle
authority of our markets is the adapter PDA, so the funding is whatever the adapter's crank computes:

```
no funding   when the market has no cap (fundingCfg 0), the adapter's fundingBpsPerStep is 0, the market is empty,
             feed == mark, or the price step used the whole clamp
fundE6     = min( mark x fundingBpsPerStep / 1e4,  the core's cap for this update )
fundSign   = longs pay when the mark was above the feed, shorts pay when it was below
```

So it is not a premium or an imbalance formula. Every crank that moves the mark by less than the clamp also pays a
funding amount **in the direction of that move**, and with `fundingBpsPerStep >= 1` (1 bps of the mark per crank —
the smallest non-zero value) the cap term is the smaller one for any crank less than `72000 / cap` slots after the
previous one: the funding is the **cap rate x the slots since the last update**, signed by the direction of the crank.
Three consequences, all measured below:

- a crank that finds feed == mark pays nothing **and restarts the clock**: the funding of that interval is gone;
- a crank that is clamped (the mark is catching up over several cranks) pays nothing either;
- the crank is permissionless and the sign is decided at the crank: whoever cranks decides which side collects the
  slots that have accumulated.

Price step + funding of one update stay inside the maxMove clamp, so every liquidation / censorship window derived
from maxMove 5 holds unchanged.

### Chosen parameters and why

`FUND_CAP_8H_BPS=5`, `FUND_BPS_PER_STEP=1` (the runbook defaults for 08abab6; both are frozen at creation).

The old guard (`max(maxFund, maxMove) x decaySlots <= fee x 72000`) has no counterpart: there is no decay window, and
nothing in the program makes steering unprofitable. The cap is the only knob, and it bounds what one side can be made
to pay: `cap` bps of notional per 8 h. Who can be made to pay, at the live sizes (SOL $71, a Pyth post + crank costs
~9,700 lamports = $0.0007, measured on the live keepers):

| cap (bps / 8 h) | most a crank-timer can take from the OracleAmm LP (inventory caps ~$700 notional per market, $1,400) | cost of ~4,000–8,600 timed cranks a day | most that moves between our own long and short prize leg ($1,388 notional per leg) |
|---|---|---|---|
| 1 | $0.42 / day | $3–6 | $0.42 / day |
| **5** | **$2.10 / day** | $3–6 | $2.08 / day |
| 10 | $4.20 / day | $3–6 | $4.17 / day |
| 100 (r4's cap) | $42 / day — 3% of the LP's capital a day, for $3–6 of cranks | $3–6 | $41.6 / day |

The cost column is a full post + crank each time. A patient steerer needs fewer and cheaper transactions (one timed
crank per keeper interval, crank-only at 5,000 lamports when the price account already holds a price on its side:
~$1.5 a day), so at 5 the attack is **about break-even, not unprofitable** — what the cap guarantees is the bound: the
LP cannot be made to pay more than $2.10 a day (0.15% of its capital). At 1 the bound is $0.42 a day and the attack
loses money on any schedule; at 100 it is a paying drain. 5 is the default; `FUND_CAP_8H_BPS=1` is the choice if the
bounded bleed is not wanted. Our two prize legs of a market face each other, so funding between them stays with
us; a griefer who steers it one way for 13 days at cap 100 would walk a 2x leg to its maintenance margin, at cap 5
that takes most of a year. With honest keepers (gap / feed-age triggers) the sign follows the price path and the net
is small against the cap (below: 31% and 11% of the cap over ~400 slots).

This is a design observation for upstream, not a bug in 08abab6: the funding sign is chosen by the cranker.

### Devnet numbers (fresh 08abab6 deployment, mainnet layout, cap 5 / step 1)

`proof/3-funding-cranks.txt` — 12 real Pyth cranks per market, the two prize portfolios refreshed before and after:

| | BTC | ETH |
|---|---|---|
| cranks landed / carried funding / found feed == mark | 12 / 6 / 6 | 12 / 7 / 5 |
| every K change == (price step + funding) x K_SCALE, funding == client kernel `adapterCrankStep(rev 08abab6)` and <= the core cap | 12 of 12 | 12 of 12 |
| funding of a crank that moved the mark | exactly the core's cap for it (e.g. dt 34 slots: 11,219 atoms per BTC = 0.0023 bps) | same |
| window | 398 slots, mark +$55.58 | 411 slots, mark −$0.57 |
| net funding | **+41,264 atoms per unit, shorts -> longs** (0.0086 bps; the cap for the window is 0.0276 bps) | **−452, longs -> shorts** (0.0031 of 0.0285 bps) |
| prize pair | long +$1.622253, short −$1.622254, of which funding **$0.001203 short -> long** | long −$0.546219, short +$0.546218, of which funding **$0.000432 long -> short** |
| zero-sum, predicted == observed | within 1 atom | within 1 atom |

(The first run of this section reported 2 failed checks: my expectation that EVERY crank pays the cap was wrong — a
crank at feed == mark pays nothing. The check now says what the program does; the numbers above are from that run.)

Steering (`proof/3b-*`, `3c-*`; nobody else cranks the market meanwhile): cranking only while the feed was above the
mark gave the longs 77% of the cap rate over the cranked span and nothing to the shorts; cranking only while it was
below, in a fast fall (−16.7 bps, the mark clamped on most cranks), gave the shorts 13% and nothing to the longs. The
direction is fully the cranker's; the amount is bounded by the cap and reduced by clamped cranks.

### Keepers

No new duty. The adapter computes the funding itself from the market, its own cfg and the clock; the Pyth keeper
sends the same post + crank as before. The client only **predicts** it (`PythPushResult.fundSign / fundE6`, logged
per push; revision detected from the adapter's code hash at start, so an in-place upgrade needs no manifest edit).
Every push also cranks, including the feed-age posts, so `dt` stays at tens of slots.

The monitor shows a funded market as `fund=cap5bps/8h net=+0.0086bps(longs)` (net funding since the market's birth,
read from the K indices: `oracleFundingNetE6`); a market without a cap — r4, the live round 5 — keeps its line byte
for byte.

## OracleAmm LP pin (#30) — `proof/2-pin-probe.txt`, `rehearsal/0-pin-probe-on-06b4f17-mirror.txt`

| probe | 06b4f17 (mirror) | 08abab6 (fresh) |
|---|---|---|
| a foreign portfolio binds itself to our ctx (Op 22) | accepted | accepted (the core does not look) |
| TradeWithMatcher against the foreign portfolio through our ctx | **OK** — it is quoted with our ctx's parameters | **605** |
| direct OracleAmmQuote for the foreign portfolio / for our LP | OK / OK | **605** / OK |
| InitOracleAmm with a zero LP key / a real key | — | **103** / OK |
| real fill by a third portfolio + mode-1 close against our LP | OK, AMM flat again | OK, AMM flat again |

Our binding still works: the runbook passes the LP portfolio as account 1 and verifies `ctx.lpPfl == LP` after the
init. (The trap: the 06b4f17 call shape — payer in account 1 — still succeeds on 08abab6 and pins the ctx to the
payer's wallet: a dead ctx. `oracleAmmInit` takes `lpPortfolio`; the runbook checks the stored key.) No new account in
the quote.

## Op 13 freshness (#25.2) — `proof/4-*`

Two operator-oracle markets X (maxStaleness 40) and Y, a victim long 1.0 X ($100) and 0.1 Y ($10) with $12 of
collateral, X −16% (loss $16: bankrupt), Y +4% (gain $0.40, unsettled), X wound down by staleness.

| instruction(s) | 08abab6 |
|---|---|
| Op 13 `[dex, X, victim]` | **122** stalePortfolioLeg |
| RefreshLeg(Y, victim) + Op 13 `[dex, X, victim]` (Y not trailing) | **122** |
| RefreshLeg(Y, victim) + Op 13 `[dex, X, victim, Y]` | OK |
| Op 13 `[dex, X, counterparty]` (solvent winner, its Y leg unrefreshed) | OK — the rule applies to a close with a shortfall only |

The production liquidator (`--live --once`, `WINDDOWN_CLOSE=on`; `4b-*`, `4d-*`) then finished the wind-down with the
long form (`… with 1 other leg(s) refreshed first — required: the close leaves a shortfall`): both closes, resolve,
claim. Buffer $10.00 -> $5.378: bad debt **$4.622** = $16 − collateral − **the $0.40 Y gain, settled first** (the short
form, which 06b4f17 accepts, would have written off $5.022 and left the gain with the bankrupt portfolio — read from
the source and from the keeper's own stand-alone prediction, not run on a 06b4f17 deployment). Conservation held after every
step. The keeper sends the long form whenever the portfolio has other open legs; 06b4f17 ignores trailing accounts
(`parse3` skips them), so one form serves both revisions.

One cosmetic gap: the keeper predicted "bad debt $5.022" for that close. Its tick had refreshed the counterparty's Y
loss a second earlier, and the wind-down plan was still computed on the snapshot from the start of the tick. The
transaction and the on-chain result are right; the printed prediction of a wind-down close can be stale by what the
same tick's refreshes changed.

## Quick sanity of what did not change

The fresh deployment went through the unchanged runbook steps with module insurance, buffers (bufferAuth zero),
fronting 5000 and 2x prize pairs: `proof/1-*`, 38 ok, 0 failed, conservation `V == SPL == C + I + R + F + B`. The
settlement, fronting, buffer and insurance code is the 06b4f17 source; its devnet evidence is `../06b4f17/README.md`.
Not re-run here: the full 06b4f17 smoke and the takeover / unload runs at mainnet scale (no source line they exercise
changed; the bankruptcy + wind-down path was exercised above through the liquidator).

## Migration of round 5 — `scripts/lean-mainnet-r5-migrate.ts`

### Option (a), in place, and why

Every live account keeps its size and offsets, and all core / adapter / reward / insurance instructions the live
markets use behave the same for them (their `fundingCfg` is 0 and their adapters' `fundingBpsPerStep` is 0: no funding
under either adapter). The exception is the OracleAmm ctx. Fresh program ids (b) would not avoid anything:

| | (a) in place + funded markets on the same Dex | (b) fresh ids |
|---|---|---|
| the two legacy buffers ($1,388.40, bufferAuth zero) | stay on the legacy markets | the same — and the old programs can never be closed while they hold them |
| the live AMM ctx | dead from the matcher upgrade; replaced | stays usable on the old matcher, but the LP capital leaves it anyway |
| portfolios, liquidator, keepers | the SAME prize / LP / takeover portfolios (one Dex: no withdrawals for the positions), one liquidator and one monitor for all four markets | everything twice |
| SOL | ~0.27 (3 x ExtendProgram of 10,240 B — the loader's minimum — and the new accounts) | 1.03 spent / locked, 0.94 of it program rent (`proof/5-mainnet-deploy-dry-fresh-ids.txt`, the runbook's own mainnet DRY: 13 ok) |
| risk | the upgrade itself (rehearsed with keepers running; the first step, before any money moves) | none on the old deployment |

`fundingCfg` is frozen at birth, so in both options funding needs NEW markets.

### The legacy buffers

`bufferAuth` is zero: op 25 fails for everyone, forever. A buffer leaves its market only as bad-debt payments, or —
when the market is resolved — into the market's reward pot, where it is auctioned for wSOL that is **burned**. To get
it back from the auction we would have to burn about as much SOL as it is worth; whoever else bids pays ~90% of it in
burned SOL. Resolving the legacy markets therefore **loses $1,388.40 (20% of the bounty)** to us in every variant.

Least bad: **keep the two legacy markets ACTIVE** as buffer-only targets ($694.20 each). They stay real markets
(bilateral trading, liquidations by our liquidator, their buffers pay bad debt as before); they have no AMM slot, no
insurance of ours and no prize pair. They must stay cranked: after 9,000 slots without an oracle update anyone can
call StartWindDown. On an empty market that is cheap — the keeper's liveness push at 0.4 x maxStaleness is ~60 cranks
a day (~$0.04) — with the normal gap trigger back on as soon as somebody opens a position there.

Why the legacy markets are not listed in the new ctx: a trader long on the funded BTC market and short on the unfunded
one, both against the same LP, would hold a free hedge for the funding steer above.

### The plan and the mainnet DRY (`proof/6-mainnet-migrate-dry.txt`, 34 ok, 0 failed; live state of 2026-12-07 21:5x UTC)

| | |
|---|---|
| third parties | 1 portfolio (`GHWC9q5…`, owner `AL5dFK…`), **$44.71 of collateral, no open leg**. Unaffected (WithdrawCollateral does not change). The script refuses to start if a third party holds an open leg on a legacy market or the LP holds inventory. |
| programs | `percolator`, `oracle_adapter`, `oracle_amm_matcher`: 06b4f17 on chain, upgrade authority = funder, each 320–408 B too small -> ExtendProgram 10,240 B, then upgrade (matcher last). `reward_module`, `insurance_module`: already the 08abab6 bytes, not touched. |
| movable | prize pairs $2,774.58 (after $1.11 of closing fees) + insurance receipts $1,388.398 + AMM LP $1,388.61 = **$5,551.59**; funder $5.62 USDC, 14.37 SOL |
| not movable | **the two legacy buffers, $1,388.40** |
| target, no new USDC | **$555.62 x 10 = $5,556.20** on the funded markets (4 prize portfolios, the LP's two halves, 2 insurance, 2 buffers); fixed to the cent in step 4 from what is actually there |
| target $694.20 | needs **$1,384.78 of new USDC** in the funder's token account (`TARGET_USD=694.20`) |
| bounty afterwards | $5,556.20 in 10 funded targets + $1,388.40 in 2 legacy buffers = **$6,944.60 in 12 targets** (now $6,939.99 + funder cash in 10) |
| SOL | 0.27 spent (0.214 ExtendProgram rent, 0.040 new accounts, fees), up to 0.50 transient per upgrade buffer |
| simulated on the live state | bilateral close of both prize pairs, both insurance withdrawals, the LP excess withdrawal: all OK |

Steps: (1) extend + upgrade, matcher last, then one crank per legacy market through the new code; (2) close the two
prize pairs bilaterally; (3) withdraw the two insurance receipts (cooldown 0; 1,000 dead shares = $0.001 stay);
(4) rebalance the four prize portfolios to TARGET and the LP to 2 x TARGET; (5) the runbook's steps 3–7 on the same
program ids / Dex / portfolios: funded BTC + ETH markets (ids 3, 4), module insurance + buffer TARGET each, a tight
ctx pinned to the LP + SetPortfolioMatcher, the prize pairs at 2x; (6) the new manifest
`lean-mainnet-v2-funded.json` with the legacy markets as `BTC0` / `ETH0`. `lean-mainnet-v2.json` is not rewritten.
DRY by default, `--live` needs `CONFIRM_MAINNET=yes`, every step is recorded in a state file and skipped on resume.

Keepers and liquidator, before and after (the migration script starts and stops nothing):

- **Precondition: this branch on master.** The cron entries run `scripts/lean-r5-keepers-start.sh` and
  `scripts/lean-r5-liquidator-start.sh` from the master checkout every 5 minutes. With this client they switch by
  themselves once `lean-mainnet-v2-funded.json` is complete (it has `verifiedAt` and the `BTC0` / `ETH0` entries, i.e.
  after step 6); until then they behave exactly as now.
- **Keepers — nothing to do.** The processes that are running now keep cranking the legacy markets through the
  upgrade and after it (the adapter crank they send is the same instruction; rehearsed: 0 failed pushes). At its next
  run the start script starts the two funded-market keepers (`BTC`, `ETH` of the new manifest, `PYTH_SEED_TAG=fd`) and
  tries `BTC0` / `ETH0`, which exit at once on the per-market lock while the old processes hold it. Whenever an old
  keeper is restarted, the start script brings it back as `BTC0` / `ETH0`: crank only (`FEED_MAX_AGE_S=0`, the gap
  trigger unchanged, `PYTH_SEED_TAG=pv`). The two sets must not share the encoded-VAA scratch account — same fee
  payer, same two Pyth feeds — hence the two tags (devnet: without them the posts of both sets failed from the second
  the second set started).
- **Liquidator — ONE manual step: stop the running one after the migration** (it holds the per-Dex lock on the old
  manifest; it does not know the funded markets, it would send the 3-account Op 13 on a bankrupt multi-leg wind-down
  close — 122 — and unload to the dead ctx — 605). The next cron run starts it on the new manifest: one liquidator,
  one takeover portfolio, all four markets, unload to the new ctx on the funded markets and no unload on the legacy
  ones. Until it is restarted the funded markets have no liquidator: do it right after the script prints its last line.
- Monitor: `LEAN_MANIFEST=lean-mainnet-v2-funded.json` (all four markets on one line).
- Budget: the four keepers share the one 0.5 SOL / day bucket of the program id (two markets use ~0.13 now).

### Rehearsal on devnet (`rehearsal/`)

A 06b4f17 deployment in the mainnet layout (`1-*`, 37 ok: 10 targets of $694.20, bufferAuth zero, 2x prize pairs,
shared takeover portfolio), the funder's test USDC cut to $5.62, the production keepers + liquidator + monitor + AMM
probe started on it (`keepers-through-upgrade/`), then `lean-mainnet-r5-migrate.ts --devnet` (`3-migrate-devnet.txt`):
**56 ok, 0 failed**, 27 transactions + 3 extends + 3 upgrades.

| | |
|---|---|
| upgrade | 21:48:12 core, :21 adapter, :29 matcher (UTC); on-chain sha256 == the 08abab6 build after each |
| keepers through it | BTC and ETH keepers: **0 failed pushes** from start to 21:49:40, cranks before and after each upgrade; the migrate script's own crank per legacy market landed on the new code |
| legacy AMM | the probe's opens and mode-1 exits turn from OK to **605 at 21:48:29** and stay there |
| closes | BTC pair $692.86 + $694.99, ETH pair $690.93 + $696.92; legacy oi 0 / 0 |
| insurance | 2 x $694.199 withdrawn, $0.001 of dead shares stays per market |
| target | fixed at **$555.71** from the $5,558.17 actually there |
| funded markets | ids 3 / 4, cap 5 bps / 8 h, step 1, insurance $555.71, buffer $555.71 (bufferAuth zero), prize pairs open at 2x |
| new ctx | pinned to the same LP portfolio, LP re-bound, 2 slots |
| legacy markets | ACTIVE, buffers $694.20 untouched, no open interest |
| conservation | after every step; at the end `V = $7,126.55 = C 3,513.30 + I 1,111.42 + Rew 2.01 + B 2,499.82` |

What the first attempt taught: `ExtendProgram` refuses less than 10,240 bytes (the script asked for 384); and the
keeper failures after 21:50 in `keepers-through-upgrade/` are the scratch-account collision with the second keeper set
I started on the funded manifest with the same payer — Pyth-post errors (instruction 1: 2004 / 6002 / 0), not crank
errors. Both are fixed in the scripts (`MIN_EXTEND`, `PYTH_SEED_TAG`).

### Soak on the migrated deployment (`rehearsal/soak-funded/`, `4*-*`; 21:56:30 – 22:02:57 UTC, 6.5 minutes)

`scripts/lean-v2-rehearsal-devnet.sh` on the NEW manifest with `PYTH_SEED_TAG=fd`: two Pyth keepers on the funded
markets, the liquidator and the monitor on all four markets, the AMM probe on the new ctx; next to it one keeper on
the legacy market `BTC0` from the same manifest, same fee payer, `PYTH_SEED_TAG=lg`, `FEED_MAX_AGE_S=0`.

| | funded BTC | funded ETH | legacy BTC0 |
|---|---|---|---|
| keeper pushes (posted / crank-only / failed) | 21 (19 / 2 / **0**) | 25 (23 / 2 / **0**) | 25+ (0 program failures; one RPC "Blockhash not found" preflight) |
| pushes with a predicted funding | 14 | 19 | none (no cap) |
| crank failures (104 or any other program error) | 0 | 0 | 0 |
| AMM probe: open buy / sell, mode-1 exit of the long | 41 / 41, 41 / 41 | 41 / 41, 41 / 41 | not listed in the ctx |
| client quote model vs simulation | equal on 41 | equal on 41 | — |
| price-account age | max 57 s | max 59 s | — |

In minute 1 each long prize portfolio bought `maxFillQty` from the AMM through the pinned ctx (`4c-*`: BTC 1,668
units, ETH 54,768), afterwards it closed them in mode 1 (`4d-*`: AMM flat; the close needed a fresh Pyth post first —
the keepers had stopped and the ctx's 300 s feed-age limit had passed: 300). Liquidator: 76 ticks, 0 failed, 10
refreshes, nothing at risk. Monitor line at 22:01:
`BTC ins=$555.71 buf=$555.71 … fund=cap5bps/8h net=+0.0232bps(longs) | ETH … fund=cap5bps/8h net=-0.0026bps(shorts) | BTC0 ins=$0.001 buf=$694.2 status=Active … oi=0/0 | ETH0 ins=$0.001 buf=$694.2 …`.

`rehearsal/soak-funded-untagged-collision/` is the first attempt, kept as the evidence for the seed tag: started
without a tag while the legacy keepers were still running, both sets failed their Pyth posts.

Resume (`5-*`, `5b-*`): the script run again on the finished migration does nothing (32 ok, 0 failed); run again with
step 5 marked undone, with the LP holding inventory and the prize legs 15 minutes old, it re-enters the runbook, which
creates nothing twice and verifies (33 ok, 0 failed). The first attempts at both failed — the start conditions (LP
flat and bound to the legacy ctx, USDC estimate, flat prize portfolios) were being enforced after the steps that end
them, and the runbook checked each prize portfolio's equity alone instead of the pair's. Both fixed; the script also
looks again for third-party legs and LP inventory immediately before the matcher upgrade and stops there if any
appeared.

Scope of this devnet pass (trimmed on request): the soak is 6.5 minutes, not 15; the 06b4f17 smoke and the takeover /
unload runs at mainnet scale were not repeated.

## Client changes

- `src/lean/abi.ts`: `V2Rev` (`06b4f17` | `08abab6`), `V2_CODE_BY_REV` (`V2_CODE` = the latest), `V2_REV_CAPS`
  (adapterFunding, op13Fresh, ammLpPin), `manifestV2Rev`, `v2RevOfCode`, `oracleFundingNetE6`; ctx layout `lpPfl @80`.
- `src/lean/pyth.ts` `adapterCrankStep`: `rev` + `fundingCfg` (the 08abab6 rule; without `rev` the old one).
  `src/lean/bundle.ts` `projectOracleK(m, price, funding?)` and `AtomicBundleAdapter.expectedFunding`.
- `src/lean/parsers.ts`: `OracleAmmCtx.lpPfl`, `oracleAmmQuote` refuses another portfolio (605) and, as `08abab6`, an
  unpinned ctx. `constants.ts`: matcher revision `08abab6` with its code hash.
- `src/lean/instructions.ts`: `oracleAmmInit({ lpPortfolio })`, `clearDeadLeg({ otherMarkets })`.
- `src/lean/liquidator.ts` `simWindDownCloseBundle`; `scripts/_lean-liquidator.ts` sends the long form of a wind-down
  close.
- `src/lean/pyth-keeper.ts`, `quote-keeper.ts`, `scripts/_lean-quote-keeper.ts`: adapter revision by code hash
  (`detectV2Rev`), predicted funding in the push log, `PYTH_SEED_TAG`, `markets[KEY].spotSymbol` (so `BTC0` is BTC).
- `src/lean/prize-monitor.ts`: `fund=cap…bps/8h net=…` on funded markets only.
- `scripts/lean-v2-deploy.ts`: `V2_REV`, `FUND_CAP_8H_BPS` (default 5 at 08abab6), `FUND_BPS_PER_STEP` (1),
  LP pin + its verification, `V2_KEY_DIR`, `V2_STOP_AFTER`, `V2_NO_MINT`; an 08abab6 deployment on new ids never
  touches `lean-mainnet-v2.json` / `~/.config/solana/lean-v2`.
- `scripts/lean-mainnet-r5-migrate.ts`, `scripts/lean-08abab6-devnet.sh`, `scripts/_lean-08abab6-probes-devnet.ts`,
  `scripts/lean-r5-keepers-start.sh` (`R5_KEEPER_SYMBOLS`), `tests/lean/v2-08abab6.test.ts`.

## Findings

1. **Funding sign is the cranker's choice** (design; "Funding"). Bounded by the cap; the reason for cap 5.
2. **A crank at feed == mark, and a clamped crank, pay no funding and restart the clock** — funding accrues only on
   unclamped cranks that move the mark.
3. **InitOracleAmm in the 06b4f17 call shape still succeeds on 08abab6 and pins the payer** — a silently dead ctx.
4. **ExtendProgram minimum 10,240 B**: each in-place upgrade to a larger ELF locks 0.071 SOL.
5. Keeper prediction of a wind-down close can be stale within a tick (cosmetic; "Op 13").
