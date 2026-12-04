# Liquidator + refresher keeper — devnet proof (2026-12-04)

**Result: 48 / 48 checks pass** (`RESULTS.txt`). Every keeper transaction's on-chain outcome matched the keeper's own
prediction, and the unit tests replay nine of those transactions bit for bit
(`tests/lean/fixtures/liquidator-devnet.json`, test "devnet replay").

| What | Where |
|---|---|
| Keeper | `scripts/_lean-liquidator.ts` (config, discovery, simulate-then-send, budget, lock, health) |
| Math, policy, selection | `src/lean/liquidator.ts` (port of `settleAndRefreshLeg`, `realizeWinnerPnl`, `syncLegMargins`, `handleLiquidate`) |
| Start script | `scripts/lean-liquidator-start.sh` (env file `~/.lean-liquidator.env`) |
| This proof | `scripts/_lean-liquidator-devnet.ts` |
| Unit tests | `tests/lean/liquidator.test.ts` (28 tests, in `npm run test:unit`) |

## Setup

- Cluster: **devnet**. The proof asserts the genesis hash before setup's first transaction and before every program
  transaction it sends; the keeper asserts the manifest's cluster before each of its own signatures.
- Program `BqTuFq8zjs1znWF2sAhnR63CMnzeg28YSmzBkLtBp8iH` = the core mainnet runs: `staging/e3e534d/percolator.so`,
  sha256 `0cd5124bcb5a9e1a1aa8b31ef53e3a6097eddef0bde96ebe3cb0e94a15d945e3` (identical at 217e27a).
- Fresh mint and DEX `GP99ZQiYXDrY2cSqomRmerRx1Z94f8vebMQ4NUJShCQo`, ten markets with an operator-key oracle, all with
  im 10% / mm 6% / liqFee 0.5% / tradeFee 2 bps / maxMove 1% / **maxFrontBps 2500**, mark $100, $50 insurance each
  (F, H, I: none).
- Liquidator key `kjQ7FKaeDSJzZEQP6h5ikBnAGU9vmasXpUXLkK9MMtB` (devnet only, 0600, in the scratch `OUT_DIR`).
- One market per scenario, because a mode-0 liquidation and every large oracle step change market-wide fronting state.

## Scenarios and transactions

| # | Scenario | Keeper did | Transaction |
|---|---|---|---|
| key | `--live` with no liquidator key file. | Printed how to create and fund it, exit 2. Created nothing, sent nothing. | none |
| A | Winner refreshed by a user: $0.40 **fronted** from insurance. | DRY: planned the loser refresh, simulated OK, sent nothing. Budget 0.00002 SOL/day: **deferred**, sent nothing. LIVE: refreshed the **loser** only; insFronted $0.40 → 0, insurance back to $50.04; winner leg untouched. | `59upzfx4jHrivvSPNV2zXhcEdhVcXitWv319UgHK4itVUVqohqA9DJVukG6HJRx8ZpaN2RDCQUuGTZo5HznuH6Yi` |
| D | Solvent **dust** leg (100 units, $0.0105 notional), eq 598 < MM 630 atoms. | Logged `SKIP [dust]` in every run; the portfolio is byte-identical after all runs. | none (by design) |
| B | Solvent leg below maintenance (eq $5.98 < MM $6.276), **not bankrupt**. | `SOLVENT_POLICY=never` (DRY): skipped. Default: liquidated in **mode 0**; shortfall 0; liquidator ATA received **$0.296** = the event's liqFee = the prediction; victim keeps $5.684; insurance untouched. | `3mnoSoMSUJUNa9X6RRtoHZyCGzWThHASW7EGHm5Gts3eZ59jUHeERRANbAywmBcKdVsDmwBLamAPxoTpHeQadpEk` |
| C | **Bankrupt** leg (loss $12 vs $10.58) whose winner had been fronted $12. `RefreshLeg` on it reverts with 107. | Liquidated in mode 0. $10.58 repaid, **$1.42 written off against insurance** ($50.04 → $48.62). This is the loss the keeper prevents by acting at B's stage. | `58zzQqNe5d1yJiHjZaoLp13SUuMbTFTGrq3XWdfXCJzdJ8oTqE41TpTQ7xPNvGWo6ZXQBR5GPbZrvn2XY96sLzQJ` |
| E | Two-leg victim (E short + F long); E leg bankrupt, nothing fronted. | One tx: `RefreshLeg` of the F sibling, then Liquidate with F as trailing market. Event shortfall **$1.322** → ADL; insurance untouched; the F leg keeps its own lockedMm. | `5NLU73dv3p9T6xa6AtkBWauBKcwccvroaNmTozmKanWE2HSg3W4oVzKhyDabp5FM6M1NiUksPLpFLtEhouEScgG3` |
| G | Two-leg victim, G leg solvent; keeper run with `LIQ_PORTFOLIO`. | **Takeover (mode 1)**: oi and adl stay ADL_ONE / ADL_ONE; the liquidator's portfolio now holds the 1.0 short; fee **$0.304** received. | `48DwEgpjvuYR23XsVuR4Y4KU9chpp82cSfNPdL3PbkP39B8tBCiqBs8KdhnGe5JKFmaU4KuKAeTLA5ccbintTTbJ` |
| H+I | One portfolio short on two markets, **both** legs bankrupt (sibling refresh impossible). | Tick 1: bankrupt **probe** (`RefreshLeg [10, 2]`) of the I leg + Liquidate H. Tick 2: Liquidate I. Shortfalls $0.84 and $10.00. | `2Fxfjso3uPSqFXi7GRnyEkvDbA18MiEiBpV7dy92MSRUF7p4pYqSJCzTq4kYJH4UcWBW4NkQbK3CNcVTwrsTfJCM`, `4gnZmpDARbeXFRwNR8GhTvBnXKnLy6UdYLH1qT88CwmM3pfkbF9vZCkqkR8B8ENaykw3X2ordZ5cFvQ2UBEux8PL` |
| J-1 | Long 2.0 against two shorts 1.0; one short under-margined. | Mode 0 leaves **adlLong 0.5 with open interest left** (oi 1.0 for rawBasis 2.0) — the state mainnet r4 is in. Fee $0.296. | `3gUpN2erqwQMg9R8VRqf4u7csRqG24kds8e55Sop86srxKoKX5wdL5UmxHDcjqK2NiVWx7x7xGaAnZNLpYShWZCV` |
| J-2 | A new 1.0 long opened on the haircut side (rawBasis 2.0), then under-margined. | Mode 0 on a market **already off ADL_ONE**: rawBasis 2.0 closed = 1.0 of open interest off both sides. Fee $0.284926. | `5eoheJoscbGXVdMUtst2gXWLRtg1CzNw2NRBE5tTR6qvN7JvfwtM2Xjjbii2etJix1f6qM3XudfWkoTsjxBspqHq` |
| J-3 | The original long (on the haircut side) is now a loser with $9.20 of unrealized posPnl. | Refreshed: loss $5.200006 burned from posPnl, the rest realized from the pool. | `3f74R5bQPB4gvH2iKoJThQHr2wtvAFeJ53zaw5eLZWBg1SvPTTy1LVMgdvZiuv4XSfCzLDB7Aqsreogz968TAfY3` |
| final | Nothing left to do. | No transaction; dust still skipped; `--health` = 0. | none |
| daemon | `lean-liquidator-start.sh` with an env file. | Runs, prints heartbeat stats, a second start exits on the lock, `--health` = 0, SIGTERM stops it and releases the lock. | none |

Required behaviours, mapped: (a) refreshes the loser — A, J-3. (b) liquidates the unhealthy leg before bankruptcy, fee
received — B, G, J-1, J-2. (c) bankrupt via mode 0 — C, E, H+I. (d) skips dust per config — D. (e) respects budget and
DRY — A (runs 02, 03), B and C dry runs.

Total cost on devnet: 10 keeper transactions at 5,000 lamports each, plus one ATA creation. Fees earned: $1.180926.

## What the proof showed about the program

1. **Mode 0 always leaves `adl != ADL_ONE`.** After B, C, E, H, I the market reads `oi 0/0, adl 0/1000000000`: the
   whole opposite side was deleveraged at the mark. That pins `WithdrawInsurance` (118) and switches fronting off on
   that market. It holds for every mode-0 close, solvent or bankrupt (unit test, 300 random cases). Mode 1 (G) leaves
   oi, rawBasis and adl untouched.
2. **A repaying refresh stamps `lastRampSlot`.** Fronting and inventory-increasing AMM fills pause for 150 slots. The
   keeper sends one burst per market and then waits `REPAY_COOLDOWN_SLOTS` (750).
3. **A fronted bad debt is written off silently.** In C the liquidate event reports `shortfall 0`: the $1.42 was taken
   from `insFronted`, so the only trace is the lower insurance balance.
4. **No fronting while `adl != ADL_ONE`.** In J the winner's refresh left its $9.20 gain as unrealized posPnl.
5. Trade fees are paid into the market's insurance (insurance reads $50.04 after two $100 fills).

## Files

- `RESULTS.txt` — the check list with every transaction signature and the final state of all markets.
- `01-…` to `18-…` — the keeper's own output for each run, with the command line. `98-daemon.txt`, `99-health.txt`.
- `tests/lean/fixtures/liquidator-devnet.json` — account bytes before and after nine keeper transactions
  (A, B, C, E, G, H, J-1, J-2, J-3).

## Reproduce

```bash
export OUT_DIR=<new scratch dir>
scripts/lean-r4-eth-devnet-deploy.sh percolator /home/ubuntu/build-tree/staging/e3e534d/percolator.so
npx tsx scripts/_lean-liquidator-devnet.ts        # ~10 minutes; rewrites this directory's evidence and the fixture
npm run test:unit
```

A rerun produces new accounts and signatures: update the table above from the new `RESULTS.txt`.

## Running it on mainnet (not started by this work)

```bash
# 1. key (the keeper never creates or funds keys)
solana-keygen new --no-bip39-passphrase -o ~/.config/solana/lean-mainnet-liquidator.json
solana transfer --allow-unfunded-recipient $(solana-keygen pubkey ~/.config/solana/lean-mainnet-liquidator.json) 0.3
# 2. settings (optional): ~/.lean-liquidator.env
#      LEAN_MANIFEST=lean-mainnet-r5.json
#      LIQ_PORTFOLIO=<portfolio owned by the liquidator key, funded with USDC>   # recommended, see risks
# 3. look first, then start
scripts/lean-liquidator-start.sh --dry
scripts/lean-liquidator-start.sh            # --live, background, log ~/lean-liquidator.out
scripts/lean-liquidator-start.sh --health
```

Cost: 5,000 lamports per transaction and nothing while idle. Derived, not measured: the $0.25 refresh trigger on the
current ~$155 legs fires about once per 0.16% adverse move, so roughly 10–400 transactions a day, i.e. 0.00005–0.002
SOL/day. Ceilings: refreshes stop at `BUDGET_SOL_PER_DAY` (0.1); bankrupt or fee-positive liquidations may overdraw to
3x that (0.3). One-time ATA rent is 0.00204 SOL. The low-balance alarm fires below 0.02 SOL.

### Risks

- **Mode 0 hurts the insurance LP** (point 1 above). Without `LIQ_PORTFOLIO` the default policy still liquidates solvent
  legs above $1 notional in mode 0, because a bankruptcy costs more. `SOLVENT_POLICY=near-bankrupt` waits until the leg
  is within two oracle steps of zero; `never` leaves every solvent leg alone. Anyone else can still send the same
  mode-0 liquidation.
- **Round 4 today (read-only check, 2026-12-04).** Portfolio `J1T1Fd…` holds the entire ETH long open interest
  (99,999 units, ~$158) at equity / maintenance 1.25. A mode-0 close of it would zero ETH open interest and fully
  deleverage the ETH short of prize portfolio `9vtoSv…`. Fund a `LIQ_PORTFOLIO` (about $16 initial margin plus
  headroom) before starting the keeper on round 4.
- **Takeover means holding the position.** `LIQ_PORTFOLIO` needs free capital of at least the position's initial margin
  (10% of notional), inherits the leg at the mark, and is excluded from the keeper's own liquidations and refreshes.
  Someone has to unwind it.
- **No oracle crank.** Liquidate needs a fresh oracle; the keeper relies on the quote keepers and raises an ALARM when a
  market is stale. It does not crank itself, because a same-slot crank collision (126) would revert the liquidation.
- **Speed.** It polls every 5 s. The oracle can move 1% per update and maintenance is 6%, so a leg at the margin edge
  needs about six consecutive maximum steps to go bankrupt. A violent move can outrun a 5 s poll; lower `POLL_MS` if
  that matters.
- **Sibling winners get paid.** Liquidating a multi-leg victim must refresh its other legs; a winning sibling on a
  market with `maxFrontBps > 0` is fronted by that refresh.
- **Refresh pauses the AMM briefly** (point 2 above): at most 150 of every 750 slots per market by default.
- **Races.** State can change between read and landing. Every transaction is simulated first; one that fails after
  landing still costs 5,000 lamports, and the target backs off (15 s doubling to 10 min, shown as `blocked`).
