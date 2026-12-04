# Round 5 "insurance at risk": devnet rehearsal + fronting proof (2026-12-04)

Nothing here touched mainnet. `6-mainnet-dry-2026-12-04.txt` is a DRY run (reads + `simulateTransaction`, nothing signed).

**Why.** Insurance is only ever drawn by *fronting* (`Program.lean` `realizeWinnerPnl`): a winner settled while
`realizedPool < totalPosPnl` is paid by `I_m` iff `maxFrontBps > 0`. `maxFrontBps` is fixed at `CreateMarket`; the live
round-4 BTC / ETH markets have `maxFrontBps = 0`, so their insurance cannot be lost. Round 5 re-creates both markets on the
same DEX with `maxFrontBps = maxInsDrawBps = 10000` and moves the prizes.

Scripts: `scripts/lean-mainnet-r5-fronting.ts` (the runbook: DRY by default, `--devnet`, `--live` + `CONFIRM_MAINNET=yes`),
`scripts/_r5-devnet-setup.ts` (mirror), `scripts/_r5-fronting-devnet.ts` (proof), `src/lean/adl-heal.ts` (heal planner,
unit-tested in `tests/lean/adl-heal.test.ts`).

## Devnet programs = mainnet code

Core / oracle_adapter / reward_module e3e534d and OracleAmmMatcher 217e27a, sha256-checked against the mainnet builds
(`0-mirror-setup.txt`, step 0). Fresh DEX `ATuCu2GujuZU7dVpPTZVVVwtFCPVEpRmsYwEPzNSgc33` on percolator
`F6sHhYwivUsZ2d1oYFU32CJ6wp8bfjGAg4WGimKhdRAN`.

## Results

| log | what | result |
|---|---|---|
| `0-mirror-setup.txt` | mirror of the mainnet state incl. the dust-ADL pin | 18 ok, 0 failed |
| `1-devnet-dry.txt` | runbook DRY on the mirror | 10 ok, 0 failed, 0 sent |
| `2-devnet-live-run1.txt` | runbook `--devnet`, first run | 54 ok, 4 failed, 26 txs (see note) |
| `3-devnet-live-run2-idempotent.txt` | same manifest again | 42 ok, 0 failed, 3 txs (refreshes only) |
| `4-devnet-second-market-set-final-funding-order.txt` | a second market set with the final funding order | 49 ok, 0 failed, 21 txs |
| `5-fronting-proof.txt` / `fronting-evidence.json` | fronting proof | 25 ok, 0 failed |
| `6-mainnet-dry-2026-12-04.txt` | runbook DRY against mainnet | 11 ok, 0 failed, 3 notes, 0 sent |
| `7-guards.txt` | USDC preflight (oversized target refuses before sending), `--live` on a devnet RPC with / without `CONFIRM_MAINNET`, manifest overwrite guard | all refused, 0 sent |
| `8-devnet-r5b-rerun.txt` | second market set again with the final script | 42 ok, 0 failed, 4 txs (refreshes + a $0.11 top-up) |
| `9-keeper-compat.txt` | the existing `_lean-r4-crank.ts` (BTC, ETH) and `_lean-oi-monitor.ts --once` with `LEAN_MANIFEST` = the r5 manifest | both cranks landed, monitor baseline OK |

Note on run 1: the 4 failures are one cause — the two new insurance receipts read $100.031 instead of $100.000. With
funding off, the non-reward half of every trade fee is credited to the market's insurance, and run 1 deposited insurance
*before* our own opens. The runbook now opens first and deposits insurance last (log 4: exactly $100.000000), and verify
accepts insurance >= target (it grows with fees).

## What was proven

**Mirror = mainnet shape** (`0-mirror-setup.txt`): BTC oi 3001/3001 rawBasis 3001/3019 (adlShort 994037760), ETH oi
99999/99999 rawBasis 99999/100000 (adlShort 999990000), the LP holding no ETH leg, third parties on the other side,
`WithdrawInsurance` failing 118 on both. The pin was produced the same way as on mainnet: a solvent `Liquidate mode=0`
of an attacker leg (BTC `5u45sX1k5EMXQkTDbPAjp2LYkAJMXrpt4xmoHs2HMJV7Kx6xsoU5H3kRBmRoj889x3iTyjKpjZD5mZev5TeESfZS`,
ETH `47papjYtZEfVSSRMaT22rdbfBsuiHbCWaLQxNrxtJ2ux8fuvnQ7VvautkcnE2ag9oXK4mtSNZbFpnnJqRtzrCCZT`).

**Migration order heal -> WithdrawInsurance -> close** (`2-devnet-live-run1.txt`):
- BTC: 18 qty-1 closes userCross/LP + `WithdrawInsurance` in ONE transaction
  `43TTifbdzCU7d75nSr9X9rBuPz57fFV5crT2fVyudNwvUHr1DZPfcuRDxGpyNByVi7Z3FZMkD5MeUsh5JC2N8RiM` -> 2983/2983, $100 back;
  then close 2164 `2QFMaGgpezYqoAXbqiYjG1jsdsV679VAcDc4dDifLEei4jMnm2r9fpW7M4YwiEzFniGp8RcGtLZdtDzU8J8U5oUA`.
- ETH (no friendly long): open 2 LP/userCross, 2 qty-1 closes, `WithdrawInsurance` in ONE transaction
  `477ox5AcAG7QPxd3tHcJQyH5n4nLPWaC9uuY1QSbkciv1MoSdDa4DnwXwmRwTDoLJHEVoVoX4Tk27ha5ihYoUfpG` -> 99999/99999, $100 back.
- The wrong order (close first, then withdraw) simulates 118 (`1-devnet-dry.txt`, and on mainnet in log 6).
- What cannot be closed: userCross long 818 BTC and short 99999 ETH face third parties. They stay in the old userCross
  with 3 x initial margin; the rest was withdrawn.

**New markets** (`manifest-r5-devnet.json`, `manifest-r5b-devnet.json`): `maxFrontBps` 10000, `maxInsDrawBps` 10000,
oracleAuth = the Pyth adapter PDA from birth, market / adapter / AMM-ctx admin bytes zero, admin ops simulate 102, the
first real-Pyth adapter crank accepted, AMM ctx params and caps equal to the old ctx, prizes at target,
V == SPL == C+I+R+S+Rew.

**Fronting** (`5-fronting-proof.txt`; operator-keyed twins F1 `FJb9of23…`/F2 `GwMoDsGe…` for the big moves, sigs in
`fronting-evidence.json`):

| | check | evidence |
|---|---|---|
| P | real Pyth move on the r5 BTC market, winner (LP short) first: insurance $100.031003 -> $99.695634, insFronted 335369; loser refreshed: insurance back | crank `5jhJ1gXEy5N5mjKAwBopjXyYGdoyrrTiVjdmakSdGy54ZU8fDNivUF66TnLJCAHgzoEmQBySgfnB6NMGz1VTshuu`, front `4gYA71rwZykdVNWjL2RvygzXn5zTUgynccpREwSpehrjBVEvpK5ETy6bYhwcuaAoeGZJDqa75hRNvVBkjYWWK22o`, repay `2kRkjaVieYpZNJ1eEnNYztbvCqeqqMkQE2zG8ywvocnwdqCAbAZRJdgL8PqfCNXAPGwQAgY7ZpgNsqfqGJed7NEF` |
| i | +20 bps, winner first: W +$2.00, insurance $500.40 -> $498.40, insFronted 2000000 | `5dbwEtLrRPbCWEfkgQ6r3Wff8S1raSGoBgccz5tZz2355Kdtv3AV7PaWt54jyuvKesokkVW3pp23QnTC6pW1NGnS` |
| ii | losers refreshed: insFronted -> 0, insurance $500.40, lastRampSlot stamped | `4VnuvPa3sPFghP9PmeZ1yDGRmoLEipRYVcW5zhsKwBzQjFNeue1xWkP2hVBW5wZLD7f6jNNuiKLQDbUuKqzLrGVP` |
| iii | loser at the IM edge walked 10.9% under water, never refreshed, `Liquidate mode 0`: of $14.112448 fronted, $8.434148 came back and **$5.678300 was written off** — insurance $500.40 -> $494.7217, still so after the solvent loser settled | `4UspCZoK54oXVKJ28oYMzLD8qvch32EBdGA9KREm8sCsaWUjkf3YBuC6Vtrdya2ZEM2kAuDRjsjunKnBn5kn6Mrg` |
| iv-a | adlLong 500000000 after that liquidation, cooldown over, insurance ample: winner NOT fronted ($1.111356 pending) | `4kEeBLjY7nBfB2jxPXFhcLSSga32iE27wfNqAeweekoXan9MJneR9PiRTiwfXC9jDzXUg5Qe9vn3RbNzS4maMGTJ` |
| iv-b | 12 slots after the repay stamp: NOT fronted ($2.004 pending); after 150 slots: fronted | `42E8ozrRgVWaenJaUtV2B1VgATN7XoFpBSNSp2oUWCsk9sjyUzjdP3ZocxxXeyCUzX1EgcYjAS5m4dvmKScM1C5r`, `2WehBmptcbwpwYEmNHvrcYvTF7Wxu9dZpVH1213rBp8zUnCsgUr4vDeSZKxXSTcYqRkyC4buNG6vd8oRt3yKGwJQ` |
| iv-c | insurance $1.42: winner A (+$2.00) refused, then winner B (+$0.10) refused although it fits alone; control: B first -> fronted $0.1002 | `2iAq9PM92rkUaswQCADZ6TFStbNXFpasdkFtdXXtvBbnmjVYa8jveAbgfztEvpM6pHpALXKkYf8WuY9a4hN1ztQd`, `5too68YP1xhzhZgD2qBKiP7TJsnp5gFqoaUVMX5u8yRs6xd4d9Fw951yPkbQKrurtg8Y587oHGsQUS33fxW7yMw2`, `4jurADoPVkNQTNNfQKpLRdQVHDypN8sXgNiFhq9MGoxdkgfkuUSFNSd3Li21S9W89DR6ivyMzRqaFWf9rCZQ4JoB` |

A refused front is not an error: `RefreshLeg` succeeds and the posPnl stays on the leg. Every check asserts state.

## Findings that change the plan

1. **The live fee / funding combination cannot be re-created.** e3e534d `checkFundingCfg` needs an irrecoverable fee
   slice; tradeFee 2 / rewardBps 10000 / funding on is rejected with 103 (the live markets predate the guard).
   Decision: `fundingCfg = 0` (built-in funding OFF), tradeFee 2, `rewardBps 5000` with a new RewardCfg per market;
   the other half of the fee goes to that market's insurance. Recorded in the r5 manifest (`feeModel`).
2. **There is nothing to burn.** On e3e534d market, adapter cfg and AMM ctx are adminless from birth; adapter
   `BurnAdmin` / `BurnAmmOwner` return 102. The runbook verifies the zero bytes instead.
3. **ETH has no friendly long on mainnet today** (the LP's ETH leg is gone, a third party holds 99999 long). The heal
   is "open 2, close 1, close 1", not one close.
4. **The old markets cannot be fully emptied.** Legs facing third parties stay (mainnet today: BTC long 818, ETH short
   99999 in the old userCross).
5. **The liquidation event's shortfall is the UNFRONTED remainder**, 0 when insurance absorbed it. A monitor that reads
   only the event misses an insurance loss; read `Market.insurance` / `insFronted`.
6. **A front in flight pins every insurance LP** (`WithdrawInsurance` = 118 while `insFronted > 0`), and the dust-ADL
   pin both blocks withdrawal and pauses fronting on the new markets too.

## Not mirrored exactly

The mirror's OLD markets use rewardBps 5000 and funding decay 720 (mainnet: 10000 and 1440) because e3e534d refuses to
create the mainnet combination. The "old combination is rejected -> funding off" branch is therefore only exercised by
the mainnet DRY simulation (log 6), not by a devnet send.

## Reproduce

```
OUT_DIR=/home/ubuntu/build-tree/<new> scripts/lean-r4-eth-devnet-run.sh scripts/_r5-devnet-setup.ts
OUT_DIR=... OLD_LP_KEEP_USD=5 scripts/lean-r4-eth-devnet-run.sh scripts/lean-mainnet-r5-fronting.ts            # DRY
OUT_DIR=... OLD_LP_KEEP_USD=5 scripts/lean-r4-eth-devnet-run.sh scripts/lean-mainnet-r5-fronting.ts --devnet
OUT_DIR=... scripts/lean-r4-eth-devnet-run.sh scripts/_r5-fronting-devnet.ts
```
