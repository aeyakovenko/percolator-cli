# percolator-lean d5d3ee7 — client port, devnet SMOKE, single-leg wind-down regressions (2026-12-06)

Upstream head `d5d3ee7` ("Change 1: single-leg Op 13 wind-down close, delete Op 15 ForceClosePair, and plain-English
waterfall docs") replaces `a29033c` as the client's `abi: "v2"` table. Nothing was sent to mainnet. The r4 (e3e534d)
tables, builders and parser output are untouched (`tests/lean/fixtures/r4-golden.json` unchanged, golden test passes).

## Verdict

**NOT READY as the blockers were stated: B1 is unchanged.** Two items need a decision before a deploy:

1. **B1** — upstream documents and proves it as an exit path (`README.md:36`, `:104`;
   `Liveness.op14_startWindDown_deficitMode_succeeds`). Accept as designed, or not.
2. **Payout order in a wind-down without a latched deficit** (finding 1 below, measured on devnet in section 11): the
   sender of the permissionless closes decided that one winner got 100% and the other 88%. Upstream's README says
   "no winner can jump the queue". On mainnet it needs an oracle older than `maxStaleness` (9,000 slots, ~1 h) and a
   position that is bankrupt at the frozen mark and was never liquidated.

If both are accepted, nothing else found here blocks the deploy. Wind-down termination, the part d5d3ee7 changed,
worked on every pre-state tried.

| item | verdict | source (d5d3ee7 `Percolator/Program.lean`) | devnet |
|---|---|---|---|
| **B1** StartWindDown is permissionless while `deficitMode != 0`, fresh oracle | **NOT FIXED** (the handler is byte-for-byte the a29033c one) | `:1974` `require (age > maxStale \|\| defMode != 0)` | 4 markets: a non-creator wound down a live market with an oracle 3-10 slots old right after one bankruptcy (FCP `AVfjUHmV…`, FCS `4h7DctFw…`, FCD `66AhbNM9…`, XB `5UkT7nyv…`). Before the bankruptcy the same call simulates 105 |
| Wind-down termination (the a29033c B2 fix, redone as "Change 1") | **WORKS** on every pre-state tried | `:1899-1916` `closeSingleLegSide`, `:1918-1959` `handleClearDeadLeg` | FCP / FCS / FCD (haircut ratio 3) and XW emptied with one Op 13 per open leg, in three different orders, by a stranger or by the keeper; every solvent party paid and withdrew |

What B1 costs is what it cost at a29033c: the market stops (mark frozen, `UpdateOracle` 101, no new positions), and
after `exitWindow` (10 slots = ~4 s in the mainnet parameters) anyone closes any leg at the frozen mark, now without
needing a counterparty leg. In these runs the frozen mark was the current price and the only loss was the
bankruptcy's own bad debt. Not measured: a real price that has moved away from the frozen mark. On a bounty: one
bankruptcy our liquidator does not prevent lets anyone end that BTC or ETH market; market, pool, reward cfg and the
ownerless AMM ctx then have to be created again.

## What changed a29033c -> d5d3ee7 (read from source)

Outside `Percolator/Verify/`, the docs and the LiteSVM runner, **only `Percolator/Program.lean` changed** (110 lines:
+31 / -79). `Layout.lean` and the eight other programs are byte-identical: no account size, offset or error number
moved; only `percolator.so` has a new hash.

| item | a29033c | d5d3ee7 |
|---|---|---|
| **Op 15 ForceClosePair** | closes an opposing long / short pair in WINDDOWN | **deleted**: 123 `invalidInstruction` (20 live opcodes `0, 2, 4..14, 16..19, 21..23`). Its `log64` event (tag 6) is never emitted |
| **Op 13 ClearDeadLeg, WINDDOWN** (same bytes `[13]`, accounts dex / market / portfolio writable, no signer) | only a leg whose close cap is 0, at any time | after `windDownSlot + exitWindow` **any open leg, alone**: the leg is settled (`settleAndRefreshLeg`, `allowBankrupt = true`), the side loses `floor(rawLeg x oi / rawSide)` of oi — all of it when the leg holds the whole side — and `rawLeg` of raw basis. `oiLong != oiShort` between the first and the last close |
| Op 13 inside the exit window | allowed for a cap-0 leg | **117 `exitWindowActive`**, also for a leg on a side whose oi is already 0 |
| Op 13, ACTIVE market | side oi must be 0 (118) | the same |
| StartWindDown, Liquidate, trades, fees, reward routing, insurance, fronting, repay, resolve write-off | — | unchanged |

### The wind-down waterfall, as the code runs it

Upstream's new README section ("How a bankruptcy is handled") describes the order below; the lines are d5d3ee7
`Program.lean`. Each Op 13 settles ONE leg at the frozen mark:

1. A **losing** leg pays, in this order: its own unpaid profit on this market, the portfolio's free capital, **this
   leg's** locked margin (`settleFirewallLoss :634-655`). Margin locked on the portfolio's other markets is not
   touched (devnet, section 11). What it pays goes to `insFronted` first (the insurance front is repaid before
   anything else), the rest to the market's pot `R_m` (`creditMarketFromLoser :502-512`; read from source — no Op 13
   on devnet settled a loss on a market with an outstanding front).
2. What the loser cannot pay is **written off** and latches `deficitMode = 1` (`writeOffShortfall :602-606`). There
   is no liquidation and no liquidation fee in WINDDOWN (`Liquidate` -> 101).
3. A **winning** leg's gain is added to `P+` and then (`realizeWinnerPnl :544-594`):
   - `deficitMode != 0`: nothing is paid while any raw basis is open (the leg's own included, so a winner is never
     paid inside its own Op 13). Once the market is empty a permissionless `RefreshLeg` pays
     `floor(gain x min(R_m, P+) / P+)` — every winner the same fraction.
   - `deficitMode == 0` and `R_m >= P+`: paid 1:1 at once.
   - otherwise pending. **Insurance fronts nothing in WINDDOWN** (fronting needs an ACTIVE market, `:578`; read from
     source — the wind-down markets with a winner to pay had no insurance).
4. `ResolveMarket` (oi, raw basis, active legs all 0): an unpaid front is zeroed — the insurance LPs' loss; what is
   in `I_m` is not touched (devnet: FRT $2.02, XB $1.6117 written off, insurance unchanged). Winners who never
   refreshed claim `gain x resolvedNum / resolvedDen`.

Insurance is never drawn to cover bad debt, at wind-down or at resolve; its loss is the unpaid front only.

## Build

- `/home/ubuntu/build-tree/d5d3ee7/percolator-lean` (fresh clone at d5d3ee7) with sibling `lean-svm` **2d4ad2f**
  (fresh clone; the revision `INVARIANTS.md` names four times), `build/noop.so` built with lean-svm's own build step.
  No source was modified.
- **The proof build fails against lean-svm 2d4ad2f**: `scripts/build-and-test.sh` exits 1 (`EXIT=1` after 11m39s,
  `build-tree/d5d3ee7/build-percolator.log`) in step 1 with five
  `Unknown identifier` errors in `Percolator/Verify/Liveness.lean` (`singleLegClose_cap_le_oi` :4841 :4874,
  `singleLegClose_oi_le_raw` :4893, `singleLegClose_last_leg_zeroes` :4897,
  `LeanSVM.Verify.activeLegs_winddown_bounded_termination` :5851). Those lemmas are in lean-svm **f0de151**
  ("ProRata single-leg wind-down…", 2026-12-06 17:20Z, lean-svm's head; +440 lines in `LeanSVM/Verify/` only).
  d5d3ee7's docs still say 2d4ad2f.
- Second tree `/home/ubuntu/build-tree/d5d3ee7/f0de151/` (fresh clones, lean-svm f0de151): `build-and-test.sh`,
  unmodified, **exit 0** in 15m14s — HygieneCheck "3928 theorems", "ALL 17 … SUITES PASSED 100%", and its new step 4
  `cargo test --release` **46 passed, 0 failed** incl. `boring_45_s10_winddown_nonexact_adl_terminates` and
  `boring_46_s10_clear_dead_leg_cap_zero_sweep` (`build-percolator.log`; run again separately: 46 / 46,
  `cargo-test.log`).
- The program ELFs do not depend on which of the two lean-svm revisions is used: the 9 ELFs built with 2d4ad2f
  (`elf-early/`), with f0de151 (`f0de151/elf-early/`) and by build-and-test (`f0de151/percolator-lean/build/`) are
  byte-identical, and all equal the `V2_*_ELF_SHA256` constants of `Percolator/Verify/MainnetFacts.lean`:

| binary | size | sha256 | vs a29033c |
|---|---|---|---|
| `percolator.so` | 121824 | `52bb58c09e5c749f2a868fe38e1053104a75fe43c8b17869fa24ccb15faafdaa` | **new** (was 127288 B `0fc730ce…`) |
| `oracle_adapter.so` | 19408 | `801830f6b451b4a1d2cadc76dc17f72a0b84b89dbe6477b83b04402bf78fa45d` | same |
| `reward_module.so` | 27520 | `be86c43e88dbfae29a99f1fd2f23cb8e4a0e5663c46ba83525c2bd0c16578521` | same |
| `insurance_module.so` | 17120 | `30bde70eede407feb85f42182e187493317e034d0fbcc49a6bb1e26cdffe5314` | same |
| `oracle_amm_matcher.so` | 25968 | `68624c5d04f53fcd7c7ed2004f17a9c7320e02f5c9af5bf6e4d1814bb48efb7f` | same |
| `percolator_vault.so` | 34456 | `b7642c098be9ad83000e32bb34202012d8f51316f16150777014033323989ef9` | same |
| `ewma_oracle.so` | 22864 | `7565a2479decc2e84cbd1cade31484ac3e012dac07747a0cd480d9822a7d104a` | same |
| `limit_matcher.so` | 16024 | `5782a0f7c675718c4a804abc84e4516896cc4f2c6330e4ade6294cd35fdb49a6` | same |
| `matcher.so` | 6672 | `641f24246afcccb768130d6d87c2679a72fb56fc054aae1ce7065c1c13b704d8` | same |

## Devnet smoke (`proof/`)

Fresh program ids (keys in `~/.config/solana/lean-d5d3ee7-devnet/`, on-chain sha256 == the build):
percolator `B2eHKxTQfRtmspS5PL6UpjK4e9rMxNQSbipqu29m36VM`, oracle_adapter `3uMGr3KevjwKm9XHuJg2iksTZdrPeHpa4t3FGwCba4Cm`,
reward_module `5nb374jtcp7FcEwbf3GJe2zBui7oAQjoq4gVw2vc8JBU`, insurance_module `FG5RYSmCa1YPhEqH1PWFdWbH5Nn512s427GgKmuEFU3a`,
oracle_amm_matcher `4toGQkkgSaJukRzuTjX9t4W1opoDPtKyDYjLGWbvvSsV`. DEX `38N3rdhTg56ZnzvcQiYqHG2tojmRyjQgrv7DhNXKGGcR`.
All signatures are in `manifest-v2-devnet.json` (`signatures`, `smoke.signatures`; `smoke.ledger` has insurance /
insFronted after every step, `smoke.wd` the three regression markets, `smoke.xw` the cross wind-down).

| file | what | result |
|---|---|---|
| `1-devnet-deploy.txt` | `INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=48 LIQ_USD=40 scripts/lean-v2-deploy.ts --devnet`: 5 programs, InitDex, BTC + ETH Pyth markets (CreateMarket + InitAdapter + InitPool in one 988 B transaction), insurance as module deposits, reward cfgs, first Pyth cranks, ownerless OracleAmm ctx + LP, prizes, liquidator portfolios | 29 ok, 0 failed |
| `2-devnet-smoke-run.txt` | `scripts/_lean-v2-smoke-devnet.ts`, sections 0-11 in one pass | **217 ok, 1 failed** — the failure is the script's own final cross-check, see below |
| `2b-devnet-smoke-rerun.txt` | the same script resumed after the fix (finished sections are skipped) | 32 ok, 0 failed |
| `3-…`, `3b-…`, `3c-liquidator-keeper-*.txt` | the production keeper `--live --once`: TST takeover, cross takeover, cross bankruptcy | on-chain event == prediction each time |
| `3d-liquidator-keeper-winddown.txt` | the production keeper with `WINDDOWN_CLOSE=on` on FCS | 3 closes, 2 payouts, resolve in one tick |
| `4-keepers-on-v2-manifest.txt` | crank script (BTC, ETH), quote keeper `--dry`, liquidator `--dry --once`, reward bidder dry, oi monitor on the v2 manifest (after the exit, balances 0) | run |
| `5-devnet-smoke-exit.txt` | `--exit` | 35 ok, 0 failed |
| `6-mainnet-dry.txt` | `INS_COOLDOWN_SLOTS=0 scripts/lean-v2-deploy.ts` (mainnet plan, reads only) | 11 ok, 0 failed |
| `7-r4-mainnet-readonly-check.txt` | oi monitor + liquidator `--dry --once` on the LIVE `lean-mainnet-r4.json` (read only) | r4 state read as before (the one failed refresh simulation is the unfunded mainnet liquidator key) |

The one failed check of the first pass: the script's closing `checkDexInvariants` summed the reward pots over a
market list that did not include the two markets section 11 adds (`ΣrewardAccrued 569980 != totalRewards 629980`;
the difference is exactly their pots, 40,000 + 20,000 atoms). It is a list in the test script, not a program
result; with XW and XL in the list the rerun passes over all 13 markets. Conservation `V == SPL == C + I + R + F`
was checked after every step of both passes, 0 deviations; PotMutex held on every market named in a step.

Every step was predicted by the client and was equal on chain. Sections 0-9 are the a29033c smoke again with the
same results (the Pyth marks differ):

1. **Dual-ABI read**, Pyth cranks on BTC and ETH through the v2 adapter, **AMM trade** (userCross bought 200 BTC
   units, fee 3,692 atoms -> reward pot, insurance unchanged).
2. **Cross on the Pyth markets**: one portfolio, BTC (AMM) + ETH (bilateral) legs, `totalMm $2.00 = 1.00 + 1.00`.
3. **InsuranceModule with open interest**: LP2 $5 -> 5,000,000 shares; cooldown 505; foreign owner 111; core op 9
   by a wallet 102; paid exactly $5.00 back after the cooldown. Removed ops 123; S9 `fundE6 = 1` -> 104.
4. **Mode-1 takeover by our keeper** (TST): solvent under-margined long (eq $4.98 < MM $5.694), keeper took it over.
5. **Fronting with two LPs** (FRT): front $3.00 -> LP2 leaves while fronted (cash $6.80, forfeits $1.20) -> repay;
   front $10.00 -> bankrupt loser liquidated mode 0 -> repaid $7.98, **unpaid front $2.02**. **Pin regression**:
   with the front unpaid both LPs withdrew all their cash: LP1 -$0.134189, LP2 -$1.886800, together $2.020989 =
   the unpaid front + 989 atoms left to the dead shares.
6. **Cross + fronting** (XA / XB): X = long XA + short XB in one portfolio, `totalMm $12`, `totalIm $20`; winning
   leg fronted $3.00, withdraw without refreshing the loser -> 122; keeper **mode-1 takeover** of X's XB leg; Y
   bankrupt on XB (bad debt $1.6117): CP fronted $11.50, the only LP left while fronted (paid $8.499575), keeper
   mode 0 -> repaid $9.8883, unpaid $1.6117. New here: XB's wind-down is finished with one Op 13 on CP's leg — 117
   inside the exit window, then closed; CP's capital and locked margin as predicted, its XA leg untouched.
7. **InitPool probes** (PM), the **wallet path** (WAL), **resolve** of FRT and XB (`insFronted` -> 0, insurance
   untouched, deposits 101): unchanged.

### 10. Wind-down regressions with Op 13 (and B1)

Three operator-oracle markets (no insurance, no fronting, exit window 40 slots so the in-window probes land), each
built to the same pre-state as at a29033c: longs of 3.0 in total against short1 1.0 and short2 2.0; at $111 short2
is bankrupt by $1.04 -> Liquidate mode 0 -> **oi 1,000,000 / 1,000,000, raw basis 3,000,000 / 1,000,000, `adlLong`
333,333,333, deficitMode 1**. Checked on each before the wind-down: the open legs' raw basis sums to the market's
(3,000,000 / 1,000,000).

**B1.** StartWindDown signed by the liquidator key (not the creator, owner of none of the portfolios) simulated 105
while the market was healthy; after the one bankruptcy the same key sent it with the oracle 9-10 slots old
(maxStaleness 9,000). `UpdateOracle` by the oracle authority then simulates 101: the mark is frozen at $111.

**Probes** (each market): Op 13 on every open leg while ACTIVE -> 118; Op 13 inside the exit window -> 117; Op 15
as raw bytes -> 123 (the client's builder refuses to build it for v2).

**Emptying.** After the exit window every transaction below was paid and signed by that stranger key only.

| market | long legs | order | Op 13 steps (oi long / short after each) | winners paid by RefreshLeg (predicted = actual) | deposits -> withdrawn |
|---|---|---|---|---|---|
| **FCP** `EXMRkjm3…` | 3,000,000 | winner first | long0 closes 1,000,000 -> 0 / 1,000,000 (`3xrFWnZi…`); short1 -> 0 / 0 (`4dn8UWc8…`) | long0 $33.00 -> **$31.96** | $111.00 -> $110.88 |
| **FCS** `ChWsHoTx…` | 2,000,000 + 1,000,000 | **production keeper**, loser first | short1 -> 1,000,000 / 0; long1 closes 333,333 -> 666,667 / 0; long0 closes 666,667 -> 0 / 0 | long0 $22.00 -> $21.306666, long1 $11.00 -> $10.653334 | $121.00 -> $120.88 |
| **FCD** `NkksUZy2…` | 2,999,998 + dust 2 | big leg, dust leg, short | long0 closes 999,999 -> 1 / 1,000,000; the dust leg (now the whole side) closes the last 1 -> 0 / 1,000,000; short1 -> 0 / 0 | long0 $32.999978 -> $31.959977, dust $0.000022 -> $0.000022 | $116.00 -> $115.879998 |

- Steps == open legs on every market (2 / 3 / 3), every market, portfolio and leg number after every step equal to
  the client's simulation (`simWindDownCloseLeg`: settlement, side update, margins).
- In the one-sided states (`oi 0 / 1,000,000`, `1 / 1,000,000`) RefreshLeg on a still-open leg simulates OK and
  ResolveMarket 118.
- The payouts are the a29033c ones to the atom: $31.96 of $33.00 on each market; the difference between deposits
  and withdrawals is the trade fees in the reward pot (120,000 / 120,000 / 120,002 atoms). Then ResolveMarket and
  every portfolio withdrew everything.
- FCS was done by `scripts/_lean-liquidator.ts --live --once` with `WINDDOWN_CLOSE=on`: 6 transactions in one tick
  (3 Op 13, 2 RefreshLeg, ResolveMarket), 30,000 lamports, equities equal to what the smoke predicted beforehand.

### 11. A cross portfolio in a stale-oracle wind-down: who is paid in what order

XW (maxStaleness 120) and XL (stays live). W1, W2 long 0.5 XW each; LA short 0.5 XW; **X = short 0.5 XW + long 0.5
XL in one portfolio**, capital $10.50; CPL short 0.5 XL. XW walks to $117: X's XW leg has a loss of $8.50 against
$4.48 free capital + $3.00 locked on that leg — bankrupt by $1.02. Nobody liquidates it; the XW oracle is left to go
stale (StartWindDown before that: 105) and a stranger winds XW down with `deficitMode 0`. `Liquidate` on X then
simulates 101: only Op 13 can close the bankrupt leg.

The stranger closed the four legs in the order LA, W1, X, W2:

| step | on chain (== predicted) |
|---|---|
| Op 13 LA (solvent loser) | pays $8.50 into `R_m` |
| Op 13 W1 | gain $8.50, **paid $8.50 at once** (`R_m >= P+`, no deficit latched yet) |
| Op 13 X (bankrupt, cross) | free capital $4.48 -> 0, the XW leg's locked $3.00 -> 0, **$1.02 written off**, deficitMode 1, `R_m` $7.48. **X's XL leg is exactly as before** (long 500,000, locked $3.00, not refreshed); the XL market is untouched |
| Op 13 W2 | gain $8.50 pending; RefreshLeg then pays **$7.48** |

So **W1 received 100% of its gain and W2 88%: the order of the permissionless closes decided who took the bad
debt.** The same pre-state closed bankrupt-leg-first (the order `planWindDown` gives our keeper) pays W1 and W2
$7.99 each — that figure is the client's simulation of the other order on the same pre-state, not a second chain
run (the simulation of the order that was sent matched the chain to the atom). See finding 1 below. Afterwards X can withdraw nothing (equity $3.00 vs IM $5.00 of its XL leg; the
smoke's withdraw simulation there was not meaningful — it named an unfunded fee payer); XW was resolved by the
stranger, X closed its XL leg, all five portfolios withdrew: in $101.50, out $101.44, the difference the trade
fees in the two reward pots.

**Clean exit**: all positions closed, every LP receipt at 0 shares, C == 0 (`+$396.525121` back to the funder in the
exit pass, $6.1132 in LP2's own account). Vault `$11.337854` = insurance no receipt can claim $11.331273 (XB
$9.888725 + FRT $1.439548 + 3 x 1,000 atoms of dead shares) + reward pots 6,578 atoms + 3 atoms dust — the same
stranded amounts as at a29033c.

### Deviations from the request

- lean-svm: the revision the docs name (2d4ad2f) does not build d5d3ee7's proofs. The ELFs were built with it and
  match; build-and-test and `cargo test` passed in a second tree with lean-svm f0de151. The devnet deploy read
  `build-tree/d5d3ee7/elf-early/` (2d4ad2f); the mainnet DRY read `f0de151/percolator-lean/build/` (identical bytes).
- The regression markets use `exitWindow` 40 (mainnet: 10) so that "Op 13 inside the exit window" can be measured.
- FCS was emptied by the keeper instead of a hand-written sequence; FCP and FCD by explicit stranger transactions.
- The first smoke pass has one failed check (the script's market list, above); `2b-…` is the resumed pass.
- `3d-liquidator-keeper-winddown.txt` was written by the keeper before a fix to its log line: the second REALIZE
  line says "predicted: paid $10.653333" where the chain paid $10.653334 (the smoke's own prediction, $35.633334
  equity, was exact). The committed keeper carries the pot forward between payouts; that corrected line has not
  been run on chain. `7-r4-…` was re-run with the committed keeper.
- X's "cannot withdraw" after its close (section 11) is the client's prediction only.
- B1 "plus B1": measured on FCP / FCS / FCD and XB (deficit path). XW is the stale-oracle path, where B1 does not
  apply.

## Open findings against d5d3ee7

New at d5d3ee7:

1. **In a wind-down without a latched deficit, the sender of the Op 13 transactions decides which winner takes the
   bad debt** (devnet XW: W1 $8.50 of $8.50, W2 $7.48 of $8.50; bankrupt-first order: $7.99 each). It needs a
   position that is bankrupt at the frozen mark and was not liquidated before the wind-down — the normal state
   after an oracle death, since `Liquidate` needs a fresh oracle and is 101 in WINDDOWN (measured). On mainnet
   parameters: oracle age above 9,000 slots. A winner can send: Op 13 on the solvent losers, Op 13 on itself (paid
   1:1, `realizeWinnerPnl :564-571`), and leave the bankrupt leg to the others. Upstream's "no winner can jump the
   queue" (`README.md:36`) holds only from the moment `deficitMode` is latched. It does not arise on the B1 path
   (deficit already latched). Read from source, not measured: the same settlement code ran at a29033c (one
   ForceClosePair on the right pair plus a RefreshLeg) and runs on an ACTIVE market (a winner's RefreshLeg before
   the liquidation), so the mechanism is probably older than d5d3ee7; Op 13 makes the order a free choice of one
   sender. Our keeper closes bankrupt legs first, which helps only if it is running with `WINDDOWN_CLOSE=on`
   before the exit window ends and its transactions land first.
2. **d5d3ee7 does not build against the lean-svm revision its docs pin** (2d4ad2f; needs f0de151). ELF hashes are
   not affected.
3. **Termination rests on `sum(leg rawBasis) == side rawBasis`**: only the leg that holds the whole remaining side
   takes the side's last open interest. Upstream lists that chain invariant as "next" (`README.md:107`). The smoke
   asserted it on 4 pre-states (FCP / FCS / FCD after a mode-0 ADL, XW after plain opens; not after a mode-1
   takeover or a partial close); the client's exhaustive test covers
   every closing order of up to 4 legs on small states (43,264 orders) and shows what happens if it were ever
   false (`windDownPlanV2` leaves oi 1, nothing can close it).
4. Op 13 on a leg whose side oi is 0 now waits for the exit window in WINDDOWN (117); a29033c cleared it at once.
5. `MAINNET_*_ELF_SHA256` still alias the V2 hashes while mainnet runs e3e534d (carried over).

Closed since a29033c: `build-and-test.sh` now runs `cargo test --release` (step 4, 46 / 46).

Carried over, re-located in d5d3ee7 `Program.lean` (everything else is byte-identical, so the a29033c line numbers
of the other files stand):

| item | verdict | where |
|---|---|---|
| B1 permissionless wind-down on `deficitMode != 0` | NOT FIXED; documented by upstream as intended | `:1961-1977`, check `:1974` |
| a cap-0 dust leg cannot be removed on an ACTIVE market | NOT FIXED | `:1903`; devnet: 118 on every open leg while ACTIVE |
| #17 6.1 a module market can never be tombstoned once a deposit was made | NOT FIXED | `:2036-2047` (`:2044`) |
| #16 3.3 takeover EV gate 0.5x vs 0.25x fee floor | NOT FIXED | `:1792`; `PercolatorVault.lean:1144` |
| #17 6.2 market CloseAccount has no authority | NOT FIXED | `:2053-2074` |
| #17 6.3 cachedIm not re-verified | NOT FIXED | `:241-263` |
| unsignable insuranceAuth: donate-only, never swept | NOT FIXED | `:129-150` |
| ungated insuranceAuth withdraw (moot in module mode) | NOT FIXED | `:1185-1212` |
| #16 3.2 receipt init without signer; FLAG_PIN_FID for a zero feed id; #17 4.1 / 4.2 OracleAmm vol through a dust fill; #17 3.3 reward token accounts; module leaver forfeits its share of the front; repay after all LPs left -> dead shares; InitPool first caller picks the cooldown | NOT FIXED (files unchanged) | as in `lean-devnet/a29033c/README.md` |

## Client changes

- `src/lean/abi.ts`: `LEAN_ABI.v2.commit = "d5d3ee7"`, `V2_CODE.percolator` = 121,824 B `52bb58c0…`,
  `removedOps.core` = `[1, 3, 15, 20]`, cap `windDownSideCap` replaced by `windDown: "pair" | "singleLeg"` (r4 /
  v2), header section "d5d3ee7 vs a29033c".
- `src/lean/instructions.ts`: `forceClosePair(p, a, abi = "r4")` throws for `"v2"`; the r4 bytes are unchanged.
  `clearDeadLeg` documented with both meanings, alias `windDownCloseLeg`.
- `src/lean/adl-heal.ts`: `windDownCloseLegV2`, `clearDeadLegV2`, `windDownPlanV2` (one step per open leg, any
  order). The a29033c pair kernels are kept as history under `…A29033c` names.
- `src/lean/liquidator.ts`: `simWindDownCloseLeg` (the whole Op 13 handler: settlement with write-off, side update,
  margins) and `planWindDown` (phase, closes ordered bankrupt -> losers -> winners, flat legs to realize, side-sum
  check). `MktState` gets `windDownSlot / exitWindow / activeLegs` on v2 markets only (the r4 state is frozen by
  the golden fixture).
- `scripts/_lean-liquidator.ts`: a manifest market in WINDDOWN is reported every tick (ALARM + what is left); a v2
  ACTIVE market with `deficitMode != 0` is reported ("anyone can StartWindDown"). **`WINDDOWN_CLOSE=on`** (default
  off) makes the keeper finish a v2 wind-down: Op 13 per open leg, RefreshLeg on flat legs with pending PnL,
  ResolveMarket. Liquidation and refresh behaviour is unchanged.
- `src/lean/prize-monitor.ts` (bounty snapshot, v2 markets only): `deficitMode` is read; "deficitMode while ACTIVE"
  and "WINDDOWN since slot …" are ALERT problems and part of the change key.
- `src/lean/events.ts`: tag 6 `forceClose` marked r4-only. No v2 keeper or monitor waits for it.
- `scripts/lean-v2-deploy.ts`: pinned to d5d3ee7 (build dir `build-tree/d5d3ee7/f0de151/percolator-lean/build`,
  key dir, manifest dir). `INSURANCE_AUTH` defaults to `module`; `--live` still requires an explicit
  `INS_COOLDOWN_SLOTS`.
- `scripts/_lean-v2-smoke-devnet.ts`: section 10 rewritten for Op 13 (three orders, probes, the keeper), new
  section 11 (cross portfolio, stale-oracle wind-down, payout order), XB's wind-down waits for the exit window.
- Tests (`tests/lean/abi-v2.test.ts`): pin and hash, removed op 15 and builder bytes, the single-leg kernels on the
  devnet states, every closing order on small states, `simWindDownCloseLeg` / `planWindDown`, the monitor alerts,
  the d5d3ee7 devnet manifest; the a29033c tests are kept as history. `fixtures/v2-devnet.json` recaptured from
  this deployment. `npm run test:unit` 263 / 263, `typecheck`, `typecheck:tests` clean.

## Mainnet DRY plan (`proof/6-mainnet-dry.txt`; nothing sent)

`CONFIRM_MAINNET=yes INS_COOLDOWN_SLOTS=0 npx tsx scripts/lean-v2-deploy.ts --live` (module is the default), on NEW
program ids:

- **SOL ~2.260 available, ~1.175 spent / locked** (program rent 1.08471 kept + 1.08471 transient buffers refunded +
  account rent 0.07058 + fees ~0.02); the funder holds 15.249. Below a29033c (2.316 / 1.203): percolator.so is
  5,464 B smaller.
- **USDC $7,142** (5 prizes x $1,388.40 + 2 liquidator portfolios x $100); the funder holds $33.98 — the round-4
  prizes are still on the old DEX. The mainnet liquidator key holds 0 SOL (fund ~0.3).
- Insurance: `module`, pool created in the market's own 988 B transaction, cooldown 0; each insurance prize is
  1,388,399,000 shares on the funder's receipt (1,000 dead shares per market).

Operating rules, unchanged: never burn our shares or deposit while `insFronted > 0`. With B1 open: the liquidator
and the oi monitor now alarm on `deficitMode != 0` on BTC / ETH — a non-zero value means anyone can end that market.

To decide before the deploy: `WINDDOWN_CLOSE` is **off** by default. The mainnet exit window is 10 slots (~4 s), so
turning it on after a wind-down has started is too late to be the first closer; the bankrupt-first order only has a
chance if the liquidator runs with `WINDDOWN_CLOSE=on` from the start. With it on, the keeper closes every open leg
of a wound-down BTC / ETH market (our prize portfolios' legs included) at the frozen mark as soon as the window
ends — which anyone else can do as well.
