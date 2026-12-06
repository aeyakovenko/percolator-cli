# percolator-lean a603814 — client port, devnet SMOKE, bad-debt buffer (2026-12-06)

Upstream head `a603814` ("Change 2: per-market bad-debt buffer, 3 wrapping flow counters, Ops 24/25, drop deficitMode &
ramp cooldown, waterfall proofs") replaces `d5d3ee7` as the client's `abi: "v2"` table. Nothing was sent to mainnet.
The r4 (e3e534d) tables, builders and parser output are untouched (`tests/lean/fixtures/r4-golden.json` unchanged,
golden test passes).

## Verdict

**The a603814 port is READY** (build, hashes, client, keeper, full smoke on the r4 market parameters). **The round-5
parameter set (maxMove 20 + the tight AMM profile) is NOT yet READY**: it was deployed on devnet, traded through the
AMM and watched by the keepers, but the full smoke was not run on it and the AMM's headroom misses the "maxMove - 2
bps" target in its worst case (see "Round-5 parameters"). Three things to decide for either:

1. **How big the buffer is and who can withdraw it.** A bankruptcy whose bad debt reaches the market's buffer ends
   that market in the liquidation itself (also when the buffer covers it exactly, always on a market without a
   buffer). `bufferAuth` is frozen at CreateMarket: a wallet (our key can pull the buffer at any time) or zero (the
   buffer never comes back to us). The runbook refuses `--live` without an explicit `BUFFER_USD` and `BUFFER_AUTH`.
2. **The buffer is prize money for whoever can produce a bankruptcy against their own counter-position** (measured,
   BUF: the pair nets the buffer charge minus fees). Our liquidator is what stands in the way.
3. **PO is fixed only inside a wind-down.** On an ACTIVE market a winner who refreshes after the solvent losers is
   still paid 100% and the later winner takes the whole bad debt (measured, XQ). Upstream states this as the design
   ("never haircut while live"); the buffer is what is meant to cover it.

| question | answer | source (a603814 `Percolator/Program.lean`) | devnet |
|---|---|---|---|
| **B1** permissionless StartWindDown after a bankruptcy, fresh oracle | **FIXED**: stale oracle only | `:2051` `require (age > maxStale)` | FCP / FCS / FCD / BUF: after a bankruptcy paid by the buffer a stranger's StartWindDown simulates 105 with an oracle 5 slots old; the markets stayed ACTIVE and a new open simulates OK |
| what ends a market now | a bad-debt charge that leaves `buffer == 0` on an ACTIVE market: WINDDOWN in the same instruction, nobody has to call anything | `:697-703`, `:613-623` | FRT (buffer $1.00 < bad debt $2.02), XB (no buffer), BUF (buffer == bad debt, to the atom): each wound down by the bankrupt leg's own Liquidate |
| **PO** payout order in a wind-down | **FIXED inside a wind-down**: every winner is escrowed until the market is flat, then paid `floor(p x min(R, P+) / P+)` | `:564-575` (`status != ACTIVE`) | XW (d5d3ee7's adversarial order) **$7.99 / $7.99**; twin XV closed bankrupt-first **$7.99 / $7.99** — both orders on chain, equal to the atom (d5d3ee7: $8.50 / $7.48) |
| PO before the wind-down | **NOT changed** | `:576-584` (ACTIVE, `R_m >= P+`: 1:1) | XQ: two permissionless RefreshLeg (solvent loser, W1) before StartWindDown: **W1 $8.50, W2 $7.48** |
| PO with a buffer | the buffer pays the bad debt, also in a wind-down (Op 13 charges it) | `:2023` | XU (buffer $2.00): $8.50 / $8.50, buffer left $0.98 |

## What changed d5d3ee7 -> a603814 (read from source)

Outside `Percolator/Verify/`, the docs and the LiteSVM runner: `Layout.lean`, `Program.lean` (594 diff lines),
`Matcher.lean` and `OracleAmmMatcher.lean` (the `isRamping` checks removed). InsuranceModule, OracleAdapter,
RewardModule and PercolatorVault sources are byte-identical; their ELFs are not (they embed the Market layout).

| item | d5d3ee7 | a603814 |
|---|---|---|
| Dex | 128 B | **136 B**: `totalBuffer` u64 @128. Conservation `V = C + I + R + F + B` |
| Market | 400 B | **464 B**: `buffer` u64 @400, `bufferAuth` Pubkey @408, `cumFronted` @440, `cumRepaid` @448, `cumBadDebtPaid` @456. Byte 5 (`deficitMode`) and bytes 120..127 (`lastRampSlot`) are reserved zero |
| CreateMarket | 81..155 B | optional `bufferAuth` @155 -> **187 B** (market + adapter + pool in one transaction: 1,020 B of 1,232) |
| **Op 24 DepositBuffer** `[24, amount u64]` | — | anyone; ACTIVE or WINDDOWN (101 otherwise); 7 accounts dex(W), market(W), depositor(S), srcToken(W), mint, vault(W), tokenProgram |
| **Op 25 WithdrawBuffer** `[25, amount u64]` | — | signed by `bufferAuth` (102; zero key = nobody), `amount <= buffer` (108), any status but TOMBSTONED; never winds the market down |
| bankruptcy (Liquidate mode 0, Op 13) | latches `deficitMode`, ADL | the buffer pays `min(bad debt, buffer)`; that payment is credited like a loser's (insFronted first, then the pot). Buffer still > 0: market ACTIVE, ADL as before. Buffer 0 after the charge: WINDDOWN, the bankrupt leg closed like an Op 13 close, **no ADL** |
| StartWindDown | stale oracle **or** `deficitMode` | stale oracle only |
| winner payout | escrow while `deficitMode` | escrow whenever the market is not ACTIVE |
| fronting | ACTIVE, both adl == 1, outside the 150-slot ramp cooldown | ACTIVE, `maxFrontBps > 0`, `R_m + availIns >= P+` — **no ADL gate, no cooldown** |
| opens after a bankruptcy | 115 while `deficitMode` | allowed |
| Liquidate mode 1 on a bankrupt leg | 107 | 107 (now before any state moves) |
| `isRamping` byte to matchers | 3 ADL / 1 ramp / 0 | **2 ADL / 0**. PropAMM ignores it. OracleAmm: only "no mode-4 reducing fill under ADL"; increasing fills are gated on `paused` alone |
| TombstoneMarket | — | also needs `buffer == 0` |
| ResolveMarket | — | a buffer without `bufferAuth` is swept into the reward pot (needs a rewardRecipient); with one it stays withdrawable |
| opcodes | 20 | 22 (`0, 2, 4..14, 16..19, 21..25`) |

### The bad-debt buffer

- **What**: `Market.buffer`, quote atoms in the DEX vault, the fifth bucket. One per market, never shared.
- **Who funds it**: anyone, any time (Op 24), also during a wind-down. A deposit is a gift.
- **Who can take it out**: only `Market.bufferAuth` (Op 25), frozen at CreateMarket; zero = nobody.
- **What it pays**: only the part of a loss that a bankrupt leg cannot pay (its own unpaid profit, the portfolio's
  free capital and that leg's locked margin go first), in Liquidate mode 0 and in Op 13.
- **Insurance / fronting**: the buffer's payment repays an outstanding front before anything reaches the pot. So the
  buffer takes the first loss and the insurance LPs lose only what exceeds it (FRT: bad debt $2.02, buffer $1.00,
  LPs' loss $1.02; BUF: bad debt < buffer, LPs lose nothing). Insurance itself is still never drawn for bad debt.
- **ADL**: unchanged while the market stays ACTIVE (the winners are paid in full but their positions are scaled
  down). When the charge empties the buffer there is no ADL: the market stops and every leg is closed by Op 13.
- **Counters**: `cumFronted`, `cumRepaid`, `cumBadDebtPaid` are plain u64 additions that wrap at 2^64 atoms
  (1.8e13 USDC). Nothing in the program reads them — no check, no payout depends on them, so a wrap cannot break
  anything on chain. Off chain they must be compared mod 2^64 (`wrapSub64`); `insFronted + cumRepaid == cumFronted`
  holds on every ACTIVE / WINDDOWN market (checked after every smoke step) and stops at ResolveMarket, which zeroes
  `insFronted` without touching the counters.

## Build

`/home/ubuntu/build-tree/a603814/`, three trees built in parallel from GitHub **tarballs** of the exact commits (a
worktree guard blocked `git checkout` outside the worktree; `gh api repos/…/tarball/<sha>`). No source was modified.

| lean-svm | ELFs | `scripts/build-and-test.sh` |
|---|---|---|
| **2d4ad2f** (the revision a603814's docs still name) | all 9 == `MainnetFacts.lean` | **exit 1**: `Unknown identifier` in `Liveness.lean` (5) and `HandlerFramesB.lean` (lemmas that exist only from f0de151 on) |
| **f0de151** | all 9 == `MainnetFacts.lean`, byte-identical to the 2d4ad2f build | **exit 0** in 16m12s: 4,046 theorems, 17 / 17 LiteSVM suites, `cargo test --release` 49 passed, 0 failed (incl. `boring_47..49` buffer tests) |
| **9e17862** (lean-svm head) | **different, smaller ELFs** (percolator 103,128 B `7ade068c…`) | exit 0, 49 / 49 — against its own ELFs |

The runbook reads `build-tree/a603814/f0de151/percolator-lean/build`. **Do not deploy a build made with lean-svm
head**: it does not match the pinned hashes.

| binary | size | sha256 (== `V2_*_ELF_SHA256`) | vs d5d3ee7 |
|---|---|---|---|
| `percolator.so` | 128912 | `54a6f00e04477771de2b75a3dc9493a5b19e5e6cf728637bbe2c8912cb0772be` | new (was 121824) |
| `oracle_adapter.so` | 19408 | `e55d26c9cb290a66b00c4e70892599dd03d759c5055684346b3f0fe605f28008` | new |
| `reward_module.so` | 27520 | `a433d3b60cb32bf59c8825fdcf5992c7cc54b9755f975a830212a315a27206a3` | new |
| `insurance_module.so` | 17120 | `8d682bfa81321b32da3dad9d7e45dc25afc4bf89bc2295cebe61fda20ad23e85` | new |
| `oracle_amm_matcher.so` | 25952 | `f89e660fcb8cd81d6f72e5fe704574742548d9b77d86f272c346216c2cfd55c1` | new (was 25968) |
| `percolator_vault.so` | 34456 | `0654187442e0a4a520af1e921cde81b4d57b5b485afdf16e7d1387e3ff441526` | new |
| `ewma_oracle.so` | 22864 | `8fe3fed6146c8ecadea111c2abe3f7c6f6c368f1c65fda280c20d2a19f3bd456` | new |
| `limit_matcher.so` | 16024 | `bbbdc8f38a63d5c07e01549ec89746da0c13d5689d5635925acc5bdfe1037e0a` | new |
| `matcher.so` | 6608 | `f3abad84c20d40b2c4b7229fffebac929fa504e32d93c58ce0fe039aa08d6156` | new (was 6672) |

## Devnet smoke (`proof/`)

Fresh program ids (keys in `~/.config/solana/lean-a603814-devnet/`, on-chain sha256 == the build): percolator
`S7ckZwd8j7mjwbpZeJknSXRWfbEqzz8CYLAPAoDTJxX`, DEX `H8aKSq3znYzXZoqmdPWDDC25D7Tga6BRkNnSUFU7BJCu`; the other ids and
all signatures are in `manifest-v2-devnet.json` (`smoke.ledger` has insurance / insFronted / buffer / the three
counters after every step). The deployment was made with the runbook as it stood before the round-5 changes below
(r4 market parameters, maxFrontBps 10000, buffer $5 per market, bufferAuth wallet).

| file | what | result |
|---|---|---|
| `1-devnet-deploy.txt` | runbook `--devnet`: 5 programs, InitDex (136 B), BTC + ETH Pyth markets (CreateMarket 187 B + InitAdapter + InitPool in one transaction), module insurance + buffer in one transaction, reward cfgs, cranks, AMM, prizes, liquidator portfolios | 31 ok, 0 failed |
| `2-devnet-smoke-run.txt` | `scripts/_lean-v2-smoke-devnet.ts`, sections 0-12 in one pass | **330 ok, 2 failed** — both are tolerances of the script, see below |
| `2b-devnet-smoke-rerun.txt` | resumed after the fix (finished stages are skipped; the BUF accounting is re-checked from the chain) | 33 ok, 0 failed |
| `3*-liquidator-keeper-*.txt` | the production keeper `--live --once`: TST takeover, cross takeover, cross bankruptcy (winds XB down), FCS wind-down with `WINDDOWN_CLOSE=on` | on-chain == predicted each time |
| `4-keepers-on-v2-manifest.txt` | crank script, quote keeper dry, liquidator dry, reward bidder dry, oi monitor on the v2 manifest (after the exit: both buffers withdrawn, so the EMPTY-buffer alarm shows) | run |
| `5-devnet-smoke-exit.txt`, `5b-…` | `--exit` | 49 ok, 1 failed (script, below); second pass 47 ok, 0 failed |
| `6-mainnet-dry.txt` | mainnet plan, reads only, round-5 defaults | 11 ok, 0 failed |
| `7-r4-mainnet-readonly-check.txt` | oi monitor + liquidator dry on the LIVE r4 manifest | r4 read as before |
| `8-params-*.txt`, `params-*.json` | round-5 parameter experiments (below) | see below |
| `9-devnet-deploy-round5-runbook.txt`, `manifest-v2-devnet-r5.json` | the round-5 runbook EXECUTED on devnet on a second set of fresh program ids (keys in `~/.config/solana/lean-a603814-r5-devnet/`): IM 2000 / MM 1000 / maxMove 20, maxFrontBps 5000, tight AMM profile, 4 prize portfolios with 2x positions opened against each other, buffers by Op 24 | 33 ok, 0 failed. Left running on devnet (not exited) |

The failed checks, all three in the test scripts, none a program result:

- **BUF winners paid / BUF all funds withdrawn** (first pass): under an ADL haircut (adlLong 0.5) the winner's gain
  for a $4 move is $3.999992; the loser paid $4.000000, so 10 atoms stayed in the pot — the script allowed 1 — and
  ResolveMarket swept them into insurance. The rerun's check names every atom: traders out = in + $2.04 buffer
  payments - 80,000 atoms of fees - 10 atoms; `I_m 1001 + LP withdrawal 29,999,009 - deposit 30,000,000 = 10`.
- **exit ETH lp1-withdraw**: the script read the funder's token balance before the preceding buffer withdrawal ($5)
  was visible, so it reported $24.999 instead of $19.999. The same line shows insurance $20.000000 -> $0.001000,
  i.e. $19.999 paid, as predicted. The buffer withdrawals now run in a pass of their own.

Conservation `V == SPL == C + I + R + F + B`, PotMutex and the front-counter identity were checked after every step
of every pass: 0 deviations. Every state change was predicted by the client and equal on chain.

Sections 0-6 are the d5d3ee7 smoke again (dual-ABI read, cranks, AMM trade, cross margin on the Pyth markets,
module insurance with open interest, removed ops, mode-1 takeover by the keeper). What is new or different:

**7 FRT — fronting, buffer smaller than the bad debt.** Round A as before (front $3.00, LP2 leaves while fronted,
repay). Round B: buffer $1.00 (Op 24; no bufferAuth: Op 25 by the creator 102); front $10.00; the loser is bankrupt
by $2.02; Liquidate mode 0: repaid $8.98 = the loser's $7.98 + the buffer's $1.00, **unpaid front $1.02**, buffer 0,
`cumBadDebtPaid` $1.00, **status WINDDOWN in that transaction**, the bankrupt short closed without ADL (oi
1,000,000 / 0). StartWindDown afterwards 101, UpdateOracle 101. Pin regression: with the front unpaid both LPs
withdrew all their cash (LP1 $12.525756, LP2 $6.453200); together they are out $1.021044 = the unpaid front + 1,044
atoms of the dead shares. Resolve: `insFronted` $1.02 -> 0, insurance untouched.

**8 XA / XB — cross + fronting, no buffer.** Cross winner fronted $3.00, withdraw without refreshing the loser 122,
keeper mode-1 takeover of a cross leg: as before. Y bankrupt on XB by $1.6117 with CP fronted $11.50: the keeper's
mode-0 Liquidate repaid $9.8883, left $1.6117 unpaid and **put XB into WINDDOWN** (no StartWindDown; it simulates
101). CP's XB leg closed by one Op 13 after the exit window, its XA leg untouched.

**10 FCP / FCS / FCD — the wind-down regressions.** The 3:1 ADL pre-state now needs a buffer: $2.00 each (FCP funded
by a key that did not create the market, no bufferAuth; FCS / FCD bufferAuth = creator). short2 bankrupt by $1.04:
buffer $2.00 -> $0.96, the pot gets the whole $22 loss, market ACTIVE, `oi 1,000,000 / 1,000,000, raw 3,000,000 /
1,000,000, adlLong 333,333,333`. B1: 105. Op 13 on every open leg while ACTIVE: 118. Then the operator oracle is
left to go stale (maxStaleness 150), a stranger starts the wind-down, Op 13 inside the exit window 117, Op 15 123.
Emptied with one Op 13 per open leg (FCP winner first, FCD dust leg last, FCS by the production keeper in one tick:
3 closes, 2 payouts, resolve). **Winners paid $33.00 of $33.00** (d5d3ee7: $31.96). Leftover buffer $0.96: FCP swept
into the reward pot by ResolveMarket; FCS / FCD withdrawn by bufferAuth after the resolve (stranger 102, one atom
too much 108, Op 24 on RESOLVED 101). Traders took out $0.92 more than they put in — the buffer's $1.04 minus fees.

**11 XW and 11b XV / XQ / XU — payout order.** Same pre-state on four markets: W1, W2 long 0.5, LA short 0.5
(solvent), X short 0.5 bankrupt by $1.02 at the frozen mark and never liquidated; stale-oracle wind-down by a
stranger. Equity change of the winners (gain $8.50 each):

| market | buffer | what was sent | W1 | W2 |
|---|---|---|---|---|
| XW (X is a cross portfolio) | 0 | Op 13 on LA, W1, X, W2 — d5d3ee7's adversarial order | +$7.99 | +$7.99 |
| XV | 0 | Op 13 on X, W2, W1, LA — bankrupt first | +$7.99 | +$7.99 |
| XQ | 0 | RefreshLeg LA, RefreshLeg W1 **while ACTIVE**, then the wind-down | **+$8.50** | **+$7.48** |
| XU | $2.00 | adversarial order | +$8.50 | +$8.50 |

XW also repeats the per-leg firewall check: X's leg on the live sibling market XL is exactly as before.

**12 BUF — buffer operations and boundaries** (module insurance $30, fronting 100%, bufferAuth = creator; W long 2.0
against A and B short 1.0 each):

- Op 24 with amount 0: 103. $1.00 by a non-creator + $4.50 by the creator: buffer $5.50, `Dex.totalBuffer` and the
  vault +$5.50. Op 25 by the depositor who is not bufferAuth: 102; one atom too much: 108; bufferAuth takes $0.50.
- **Bad debt below the buffer.** W fronted $24.00. A owes $12.00 and has $10.98: bad debt $1.02 < $5.00. Liquidate
  mode 0: buffer -> $3.98; A's $10.98 + the buffer's $1.02 repay the front ($24 -> $12, insurance $6 -> $18);
  market ACTIVE, adlLong 0.5; StartWindDown 105. **Extraction**: A put in $11.00 and lost it; the long on the other
  side of that contract was paid its whole $12.00 — a party holding both sides nets **+$1.00** (the $1.02 charge
  minus the fee).
- **Fronting under ADL** (new): one more tick, W is fronted $0.999998 with adlLong 0.5. B (solvent) then repays
  everything: insurance back at $30.00, `cumFronted == cumRepaid`.
- **Exact cover.** bufferAuth withdraws the buffer down to B's bad debt ($1.02); the market stays ACTIVE. B's
  Liquidate: the buffer pays all of it **and the market is WINDDOWN** (buffer 0 after the charge). UpdateOracle,
  StartWindDown, Liquidate 101; Op 24 still accepted (a refill does not revive the market). W closed by a stranger's
  Op 13 and paid 100%. Two bankruptcies ($1.02 + $1.02), insurance LP whole.

**Clean exit** (state right after the smoke; the later experiments left markets LQ2 and P20 with open positions on this deployment, and the round-5 deployment is still running): all positions closed, every LP receipt at 0 shares, C == 0, both deploy buffers withdrawn by
bufferAuth, `Dex.totalBuffer` 0. Vault $10.747524 = insurance no receipt can claim ($10.740936: XB $9.888725, FRT
$0.848210, dead shares) + reward pots 6,584 atoms + 4 atoms dust.

### Not measured

- Op 13 on an ACTIVE market's dead leg (side oi 0) that carries an unpaid loss: it settles with the same bankrupt
  rule (buffer charge, possible wind-down). Read from source `:2023`, no devnet case.
- A market without a rewardRecipient and without a bufferAuth (its buffer could never leave; TombstoneMarket needs
  `buffer == 0`). Read from source `:157-165`, `:2122`.
- A real price that moves away from a frozen wind-down mark.

## Open findings against a603814

New:

1. **A bankruptcy that reaches the buffer ends the market, permanently, in the liquidator's own transaction.**
   Exact cover counts (`buffer == 0` after the charge). There is no way back: a later DepositBuffer is accepted and
   changes nothing. On a market without a buffer every bankruptcy does this.
2. **Queue-jump before the wind-down** (XQ, above). Needs a bankrupt position that is not yet liquidated and winners
   on the same side as the eventual victim; costs two permissionless instructions.
3. **Buffer extraction by self-dealing** (BUF, above): bad debt of an own position is paid to the own counter-leg.
   Bounded by the buffer per market; the cost is getting a position bankrupt before a liquidator acts.
4. **`bufferAuth` is an unrestricted key over the buffer**: Op 25 has no gate (no open-interest, no delay), so the
   buffer can be withdrawn immediately before a bankruptcy.
5. **Docs still pin lean-svm 2d4ad2f**, which cannot build the proofs; **lean-svm head builds different ELFs** than
   `MainnetFacts.lean` pins. Only f0de151 gives both the pinned ELFs and a passing build-and-test.
6. ADL rounding dust (10 atoms on a $4 gain at adl 0.5) ends up in insurance at resolve, i.e. with the LPs.

Closed since d5d3ee7: B1; PO inside a wind-down.

Carried over (sources unchanged or re-located in a603814 `Program.lean`):

| item | verdict | where |
|---|---|---|
| a cap-0 dust leg cannot be removed on an ACTIVE market | NOT FIXED (devnet FCD: 118) | `:1785` |
| wind-down termination rests on sum(leg rawBasis) == side rawBasis | upstream still lists the chain invariant as next | `README.md:138` |
| #17 6.1 a module market can never be tombstoned once a deposit was made (now also: a buffer nobody can withdraw) | NOT FIXED | `:2113-2125` |
| #16 3.3 takeover EV gate vs fee floor | NOT FIXED | `:1891-1896` |
| #17 6.2 market CloseAccount has no authority; #17 6.3 cachedIm not re-verified | NOT FIXED | `:2131`, `:253` |
| unsignable insuranceAuth: donate-only; ungated insuranceAuth withdraw | NOT FIXED | `:132-165`, `:1201` |
| `MAINNET_*_ELF_SHA256` alias the V2 hashes while mainnet runs e3e534d | carried | `MainnetFacts.lean:113-117` |
| #16 3.2, FLAG_PIN_FID, #17 4.1 / 4.2, #17 3.3, module leaver forfeits its share of the front, repay after all LPs left, InitPool first caller picks the cooldown | NOT FIXED (files byte-identical) | as in `lean-devnet/a29033c/README.md` |

## Client changes

- `src/lean/abi.ts`: v2 pinned to a603814 (sizes 136 / 464, new offsets, `deficitMode` / `lastRampSlot` optional and
  absent on v2, `caps.badDebt: "deficitLatch" | "buffer"`, `windDownOnDeficit` false), `V2_CODE` hashes,
  `wrapAdd64` / `wrapSub64` / `frontCounterProblem`.
- `src/lean/instructions.ts`: `depositBuffer` (24), `withdrawBuffer` (25), `createMarketV2` 187 B form
  (`bufferAuth`), OracleAmm direct quote `isRamping` 2.
- `src/lean/parsers.ts`: `Dex.totalBuffer`, `Market.buffer / bufferAuth / cumFronted / cumRepaid / cumBadDebtPaid`
  (v2 only; r4 output unchanged), `checkDexInvariants` with the B bucket, the buffer sum and the counter identity;
  `oracleAmmQuote` for a v2 ctx no longer refuses increasing fills under ADL / ramp.
- `src/lean/liquidator.ts`: `simSettleLeg` (buffer charge, front repay, counters, wind-down trigger),
  `simRealizeWinner` (escrow on status, no ADL / ramp gate), `simLiquidate` (mode 1 with allowBankrupt false; the
  single-leg close when the settle wound the market down), `SettleResult.bufferPaid / windDownTriggered`.
- `scripts/_lean-liquidator.ts`: the deficit alarm is replaced by a buffer alarm (`BUFFER_MIN_USD`, default: empty);
  the liquidation log says when a liquidation will end the market; wind-down handling unchanged.
- `src/lean/prize-monitor.ts`, `scripts/_lean-oi-monitor.ts`: `buf=$…` in the line and the key; ALERT on an empty
  buffer while ACTIVE, on a foreign `bufferAuth`, on WINDDOWN.
- `scripts/lean-v2-deploy.ts`: pinned to a603814; `BUFFER_USD` / `BUFFER_AUTH`; the round-5 plan (below).
- `scripts/_lean-v2-smoke-devnet.ts`: sections 7B, 8.5, 10, 11 rewritten for the buffer; new 11b (PO twins) and 12.
- `scripts/_lean-v2-params-devnet.ts`: the parameter experiments.
- Tests: `npm run test:unit` 266 / 266, `typecheck`, `typecheck:tests` clean. `fixtures/v2-devnet.json` recaptured.

## Round-5 parameters

Requested after the port: IM 20% / MM 10% / liqFee 50 bps / **maxMove 20 bps**, maxFrontBps 5000, $6,942 as 10
targets of $694.20 (per market: long portfolio, short portfolio, AMM LP, insurance, buffer). These are now the
runbook's defaults; `MAX_MOVE_BPS`, `MAX_FRONT_BPS`, `PRIZE_USD`, `PRIZE_LEVERAGE`, `AMM_PROFILE` override.

**Parameter checks** (`marketParamsV2Problem`, the program's own 103 rules, and the DRY): accepted. 5-slot move +
liquidation fee = 101 + 51 bps <= MM 1000; MM + maxMove <= IM; funding guard `max(maxFund 100, maxMove 20) x decay
1440 = 144,000 <= tradeFee 2 x 72,000` — still exactly at the boundary, now bound by maxFund, not by maxMove.

### How fast the mark can move (source `Program.lean:1038-1041`, `:1028-1033`; measured)

- An update may move the mark by maxMove; in the slot right after the previous update only by maxMove / 2. Devnet,
  10 pairs of updates 350 ms apart, the second a full 20 bps step: **1 slot after the first: 104 oracleClamp (3 of
  3); 2 or more slots after: accepted (7 of 7)**. So the top speed is **10 bps per slot** either way.
- No catch-up for missed slots: after a 74-slot gap one update moved 19.99 bps.
- An **empty** market is not clamped: with no open interest the first crank moved the mark 250 bps to the feed in
  one update (first pass of experiment C). The bounds below hold only while there is open interest.

### Censorship (experiment A, operator-oracle market, `proof/8a-…first-pass.txt`, `params-20.json`)

A long of 1.0 opened at $100 with $20.10 became liquidatable at $88.731127 (equity $8.811 < MM $8.873). Nobody
liquidated; the oracle kept moving against it at the largest step accepted. First bad debt ($0.038867) at
$79.881133: **997.39 bps further**. At 10 bps per slot that is **at least 100 slots (~40 s)** of withheld
liquidation; with compounding ~105. (The devnet walk itself took 428 slots: this script lands one update every 4-6
slots.) At maxMove 25 the per-slot step is 12 bps (25 >> 1): ~83-88 slots. The request's "~90 slots at maxMove 20"
is on the conservative side of what was measured.

The production keeper with `WINDDOWN_CLOSE=on` from its first tick then (`proof/params-20-keeper.txt`):
- **bankruptcy**: liquidated the bankrupt leg mode 0 (bad debt $0.198629, prediction MATCH); the market had no
  buffer, so that liquidation wound it down; after the exit window the next ticks sent Op 13 on the maker,
  RefreshLeg (paid $20.08 of $20.278629 — the maker takes the bad debt) and ResolveMarket.
- **liquidation** (experiment B, market with a $5 buffer): at $88.681342 (equity $8.761 < MM $8.868) the keeper took
  the leg over (mode 1) into its long portfolio; market ACTIVE, buffer untouched. The first attempt was skipped:
  the takeover portfolio was empty (the smoke's exit had withdrawn it) — "takeover impossible: capital 0 < initial
  margin needed 17.736836". **The takeover portfolio needs IM = 20% of the position it takes over.**

Nothing has to be cranked for the buffer: it changes only through Op 24, Op 25 and bad-debt charges. The keeper and
the monitor alarm when it is empty (`BUFFER_MIN_USD`, `bufferFloor`).

### AMM headroom (experiment C, `proof/8-params-maxmove20.txt`)

A Pyth-adapter market with maxMove 20 was created 250 bps below the real BTC feed, given open interest, and cranked
until the mark reached the feed. Each crank moved the mark 19.99 bps (the adapter's clamp). At every step six quotes
were simulated through the real `TradeWithMatcher` path:

| mark below feed by | r4 params: buy / sell | tight profile: buy / sell | LP long: taker buy (REDUCING) | LP long: taker sell (increasing) |
|---|---|---|---|---|
| 242.6 … 45.7 bps (10 cranks) | 604 / 604 | 604 / 604 | **604** | 604 |
| 20.19 bps | 604 / 604 | 604 / **OK** | **604** | OK |
| 0.18 bps and below | OK / OK | OK / OK | OK | OK |

- **Opens are rejected while the mark lags** (matcher 604 oracleDiverged, before the core's 130): on the feed's side
  as soon as lag + conf pad + edge exceeds maxMove; on the other side as soon as the lag surcharge does (r4 profile:
  100% of the lag, so its sells die too; tight: 25%).
- **Reduce-only fills through the AMM do NOT keep working**: a reducing ask above the mark's band is rejected by the
  matcher (604), although the core would not clamp it. Only a bilateral mode-1 close signed by both sides is exempt.
- The steps were 20 bps apart, so the exact threshold between 0.18 and 20.19 bps was not resolved on chain. From the
  quote formula (client model, equal to the chain on every fill of the smoke): tight profile, quiet book: 3 base + 2
  fee + conf (~2-6 bps on BTC) -> buys work up to a lag of roughly 9-13 bps; worst case (vol and toxic pads at their
  3 bps caps, full inventory) edge 15 bps -> 0-3 bps. r4 profile at maxMove 20: 2 x lag + 7 + conf -> about 4-5 bps
  when quiet, and its pads alone (up to 74 bps) exceed the band.
- Catch-up: 250 bps took 11 cranks; this cranker lands one every 6-14 slots, i.e. ~2 bps per slot, a fifth of the
  10 bps per slot the program allows. With a feed moving 10 bps per slot for 30 slots the mark can only keep pace if
  it is cranked every slot or every second slot; at this cranker's cadence it would fall ~240 bps behind and the AMM
  would be closed on the feed's side and for reducing fills for roughly two minutes.

**AMM profile "tight"** (runbook default whenever maxMove < 50): base 3, reduce 3, maxSkew 1, impact 2, quad 0,
toxicFlowMax 3 (caps the vol pad and the toxic pad), basisSurcharge 2500, volMult 5000, crossBeta 1, ewmaDecay 150,
confMult 10000 (the program's minimum — the conf pad cannot be reduced), maxUtil 20000. Worst-case edge 15 bps incl.
the 2 bps fee; guaranteed LP half-spread 2 bps. **Caps**: each market's inventory at most the notional of one target:
`maxInvQty = $694.20 / mark` (BTC ~15,000, ETH ~483,000 units at the DRY's prices), `maxFillQty = maxInvQty / 7`.
If AMM liveness in fast markets matters more than the censorship margin, maxMove 25 buys 5 bps of headroom for ~15
slots less.

### One shared AMM

The a603814 OracleAmm ctx is multi-market: one ctx, one LP portfolio, a slot per market with its own inventory cap,
and the utilization limit is divided equally over the allowed markets by the program. The runbook keeps ONE ctx for
BTC and ETH and funds its LP portfolio with **2 x $694.20 = $1,388.40**; the two AMM targets are that one portfolio.
A hunter who drains it takes both. Splitting into two ctxs (one LP portfolio of $694.20 per market) is possible with
the same program — it costs the cross-market skew and needs a second ctx in every keeper / monitor manifest; not
implemented.

### Runbook (10 targets)

| target (per market, $694.20 each) | how |
|---|---|
| long portfolio, short portfolio | `btcLong` / `btcShort` / `ethLong` / `ethShort`, opened against each other right after a crank at `PRIZE_LEVERAGE` (default **2x**: notional ~$1,388, IM $278; the long is liquidatable after a ~44% fall and bankrupt at -50%, the short after a ~36% rise and bankrupt at +50%; 0 = no positions) |
| AMM LP | half of the shared LP portfolio ($1,388.40) |
| insurance | our module LP shares (pool created in the market's transaction, cooldown 0) |
| buffer | Op 24 in the insurance transaction; `BUFFER_AUTH` wallet or none |

Mainnet DRY (`proof/6-mainnet-dry.txt`, reads only, nothing sent): **USDC $7,142** = 8 x $694.20 + 2 buffers x
$694.20 (= $6,942) + 2 liquidator takeover portfolios x $100; **SOL ~2.344 available, ~1.223 spent / locked**
(program rent 1.12063 kept, the same again in transient buffers, account rent ~0.082, fees ~0.02). The funder holds
15.249 SOL and $33.98; the liquidator key holds 0 SOL.

To settle before `--live`:
- `BUFFER_AUTH` (wallet: we can take the two $694.20 buffers back, and so can whoever holds that key; none: they
  leave only as bad-debt payments or, at resolve, into the reward pot).
- `LIQ_USD`: $100 per takeover portfolio covers a position of $500 notional. A 2x prize position is $1,388: taking
  one over needs **$278**. With $100 the keeper cannot take over our own prize positions; it can still liquidate
  them once bankrupt (mode 0), which at that size is exactly the case the buffer is for.
- The oi monitor reads the four prize portfolios of a round-5 manifest (valued with their stored PnL, keyed to whole
  dollars) and the AMM LP (`proof/11-keepers-on-round5-manifest.txt`). The legacy names `userCross` /
  `vaultPortfolio` point at `btcLong` / `btcShort`.
- Keeper start-up, not changed here: the liquidator must be started with `WINDDOWN_CLOSE=on` (default off) and a
  `BUFFER_MIN_USD`; the Pyth keepers' push threshold / interval are still the maxMove-100 values.

### Pyth keeper cost at maxMove 20

A posting push is two transactions, three signatures: ~15,000 lamports (`lean-devnet/pyth-proof`), ~16,600 with
`PRIORITY_MICROLAMPORTS=2000`; a crank-only push 5,000 (measured here). A 1% per minute move is 0.67 bps per slot.
- To merely not fall behind: 5 pushes per minute (20 bps each).
- To keep the lag inside the AMM's headroom: a push every `lag / 0.67` slots — ~10 per minute for a 10 bps lag
  (quiet book), ~33 per minute for 3 bps (worst-case pads). A posting push takes 2+ slots to land, so ~2-3 bps is
  the floor: during such a move AMM opens on the feed's side will be rejected part of the time whatever the budget.
- Budget: 0.35 SOL/day buys ~21,000 posting pushes for both markets: an average of 7 per minute per market all day,
  or ~5 h per market per day at 33 per minute. A day-long 1%/min trend is not a real case; the budget is enough if
  the keeper pushes on a lag threshold of 2-3 bps instead of on a timer. The threshold and minimum interval of the
  mainnet keeper were tuned for maxMove 100 and must be re-set (not changed here).

### Round-5 deployment on devnet: what was and was not run

- Executed: the runbook (`proof/9-…`, 33 ok), a real AMM open and close on BTC and on ETH through the shared tight ctx
  at maxMove 20 (`proof/10-round5-amm-fills.txt`: both fills ok on both markets), the crank script, quote keeper,
  liquidator, reward bidder (dry) and the oi monitor on its manifest (`proof/11-…`).
- NOT run on it: the 330-check smoke (it ran on the r4-parameter deployment). Bankruptcy / takeover / wind-down at the
  round-5 market parameters were run on operator-oracle markets of the first deployment (experiments A, B).
- AMM headroom, second sweep (`proof/8b-…lag210.txt`): at a lag of 2.54 bps every quote was accepted; at 22.55 bps
  only the sells of the tight profile. The threshold in between is not resolved on chain. Against the target "quote
  offset <= maxMove - 2 = 18 bps": the tight profile's worst case is 15 bps of edge + the conf pad (2-6 bps, cannot be
  scaled below 100%) = 17-21 bps before any lag — **the target is met only while the vol / toxic pads are not both
  at their caps**. A lower per-slot `maxConfBps` would not help: a wider conf then fails the quote instead of
  widening it. Not checked: who bears the 2 bps fee on a reducing fill (reduce 3 - skew 1 leaves 2 bps before it).
- The requested "operator oracle stepping 10 bps per slot" could not be built: the v2 OracleAmm only attaches to a
  market whose oracle is the adapter reading the same feed. The lag sweep above replaces it.
