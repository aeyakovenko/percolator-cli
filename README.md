# percolator-cli

TypeScript client for **[percolator-lean](https://github.com/aeyakovenko/percolator-lean)** — a formally verified
Lean 4 → Solana sBPF perpetuals DEX, compiled with [lean-svm](https://github.com/aeyakovenko/lean-svm).

- Client: [`src/lean/`](src/lean) (`import … from "percolator-cli/lean"`)
- Live mainnet deployment: [`lean-mainnet-r4.json`](lean-mainnet-r4.json) · program ids in [`src/lean/constants.ts`](src/lean/constants.ts)
- Test harnesses: [`lean-devnet/`](lean-devnet/README.md), [`scripts/`](scripts)

> **For educational purposes only.** Not audited — formal verification at the Lean level is not an audit.
> Experimental software; use at your own risk. Third-party repositories and PRs are community contributions:
> review the code yourself before running anything.

## Bug bounty — LIVE: $4,206.90 on mainnet, no admin keys

Percolator-lean **`e3e534d`** runs two perp markets on mainnet, **BTC/USD** and **ETH/USD**. Both have built-in funding:
+0.01%/8h base, ±0.05% deadband, ±1%/8h cap. **$4,206.90 is split evenly across five prize targets** ($841.38 each).

| Prize | Value at funding | Account |
|---|---|---|
| **1 — BTC insurance** | $841.38 | BTC/USD insurance pot (receipt `9LzCRhTBJX4dWydKXE9qiXPzn6W6Hu81X1nckj2nvmeJ`) |
| **2 — ETH insurance** | $841.38 | ETH/USD insurance pot (receipt `H5pNGMeRz4w6C2xPRUtbyqM7VYfvsakB65H6NQjUZCxF`) |
| **3 — Vault portfolio** | $841.38 | loose collateral — `4oqFBi5VnGrUiwPEC8SZ9kJXHQi2QSucCBQE3TtGMMj7` |
| **4 — User cross position** | $841.38 | long 0.003 BTC + short 0.1 ETH in one cross-margined portfolio, held against the AMM vault — `9vtoSvrhv5vw7qt6oUdBw835B4pejrmbjWmie3uz2RMh` |
| **5 — AMM vault** | $841.38 | shared LP quoting both markets (counterparty of Prize 4) — LP `FZ2C2kHZAumbmW4fSTgPbFbYYsHEwGEoBNDzVSW5UUCQ`, ctx `WhYr5qxzNofkjywttnqFUTD7cbFSHXWqaEDHC2SWCcD` |

Prizes 4 and 5 move with the marks, funding and the vault's spread income after funding.

**To win:** extract more than you put in from the live mainnet deployment, or break conservation on mainnet:
`V == SPL vault balance == C + I + R + S + totalRewards`.

**No admin.** Since 2026-12-02 every admin and owner role we held is burned:
- both market admins and both oracle-adapter admins are zero;
- the AMM is ownerless from creation;
- the DEX admin is the keyless incinerator address.

Nobody can pause, re-point an oracle, change AMM parameters or wind down a market with a live oracle. Every admin
instruction returns 102. The only key left is the **program upgrade authority**, which is our escape hatch.

**Glory challenge: freeze our funds.** Leave any prize account, or our positions, unable to exit, so that only a
program upgrade can release them. There is no extra payout, only credit here.

**Rules — this is a live capture-the-flag, not a report-for-payout program.**

- **Everything is in scope:**
  - both insurance funds;
  - the vault portfolio;
  - the user's cross position;
  - the AMM vault: its LP, quoting and the Pyth price accounts it reads;
  - both reward modules.
- **You must execute the attack on mainnet** against the addresses here. The prize is only what your attack captures
  on-chain. Nothing is paid for reports, write-ups, PoCs or devnet/localnet reproductions.
- Fixes can land at any time. A bug patched before you execute it has nothing left to capture.
- Bug reports are welcome as issues, but they are not paid.

| Mainnet | Address |
|---|---|
| percolator (core DEX) | `EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB` |
| reward_module (wSOL buy-and-burn) | `CH9WNijiS9p6bKfSEgpHXujAJuxUJ29rgynZuZst9Utv` |
| oracle_adapter | `BTJX41YamU8Y74FCcUGMGbjxwamrc2artBUvViF9Tyoz` |
| oracle_amm_matcher | `D9P5AejHuUh2ztuiGsey4qdBiUnMYwYN3SrGDr1ZAgo7` |
| DEX | `6ogqEo6qbCY5dmjkBQNXntoESE4HDHwKQGnushbPysFn` |
| Collateral | USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` |
| Market BTC/USD (id 1) | `4EWHoCLweWAbb1DZ2sUfLRLnL9xvNJEwhnekaV7qthAp` — reward cfg `5CjsnHViXk6Nvj8hoGSW54W9YhggxzTggMsHitRxbAzx` |
| Market ETH/USD (id 6) | `74R9JRiAPgt1J7Aq9UVS2uhzY8hNds6J5tEjGwqAbB16` — reward cfg `2FMCzrsec1i2ZdXxHyRzfdy7KXSaahBkZCMyauehraEM` |

**How to play:**

1. Point this client at a mainnet RPC with `LEAN_MAINNET`.
2. Create a portfolio and deposit USDC.
3. Trade against each other, or against the AMM vault with `oracleAmmTradeFresh`.

Earlier attempts and the normal-case flows are in:

- `scripts/lean-attack.ts`
- `scripts/_lean-exploit.ts`
- `scripts/_lean-xmargin-drain.ts`
- `scripts/_lean-builtin-funding.ts`
- `scripts/_lean-e2e.ts`
- `scripts/lean-mainnet-r4-eth.ts` — this round's setup and smoke

### Fees

Both markets charge **2 bps per side**. **100% of fees go to a wSOL buy-and-burn auction**, one per market, run
permissionlessly with `StartEpoch` / `SubmitBid` / `SettleEpoch` / `ClaimQuote`.

Our keeper starts an epoch and bids as soon as a market's pot reaches the on-chain `minBatchQuote` ($1), so accrued fees
always get auctioned and burned. Anyone can outbid it.

### The AMM vault

`OracleAmmMatcher` quotes both markets from one shared LP portfolio. It is always on, and the taker needs only one
signature. The ctx is **ownerless**: its parameters and price feeds are fixed for good.

**Price.** Each quote starts from the worse of the market mark and the market's own Pyth price account, the same one
the oracle adapter reads. A dynamic spread is added:

- base 5 bps;
- inventory skew, up to 1 bp;
- size impact, linear and quadratic;
- a volatility surcharge (0.5× multiplier, Hawkes time decay);
- a toxic-flow surcharge (VPIN-style), driven only by the vault's real inventory changes;
- a mark/feed basis surcharge;
- the Pyth confidence interval, on both sides (typically 5–10 bps);
- a BTC/ETH cross-hedge discount, up to 1 bp;
- the market's 2 bps trade fee on inventory-increasing fills.

**Floor.** Every quote is **at least 4 bps from the reference on both sides, net of fees**, plus the Pyth confidence.
Typical quotes at max size are 11–17 bps from the reference.

**Caps.** Per fill: 0.002 BTC / 0.05 ETH. Inventory: 0.0137 BTC / 0.492 ETH.

**Fails closed.** If the Pyth account is more than 60 s old, or its confidence is wider than 50 bps, every fill is
rejected with `300 feedStale` instead of being quoted at a stale price. Anyone can post a fresh Pyth update.

**Integrity.** Calling the quote instruction directly can't spoof the toxic-flow state or strip the volatility
surcharge.

**Execution.** One leg per `TradeWithMatcher`. A BTC+ETH pair trade is two instructions in one transaction.

### Oracles and keepers

**Mark price.** Each market's `oracleAuth` is an `oracle_adapter` PDA:

- BTC: `CB8HJt554EkZyqnVi86dj32uX75DScTYF2gJDmZuSAZD`
- ETH: `FFNcaoKdB68cGVPZo5WFzTY4S64dYH9KwTR6PxzZu5QY`

The mark can only move through a permissionless adapter `Crank`. The crank reads a fully Wormhole-verified Pyth
`PriceUpdateV2` account and steps the mark toward it within `±maxMoveBps`, stepping funding too. The account must be
owned by the Pyth receiver, with feed id and account pinned, max age 60 s and confidence ≤ 50 bps.

The Pyth price accounts are on push-oracle shard 7: BTC `GJ2bfPSgXcEBWMfuFXicboWqWf75Xy4dESX36ojBciNV`, ETH
`6YhCw6hZwkQQ22MtYeXn7zLwGRKqM1AUCTLkSiMpuuA9`. Anyone can post a newer Pyth update to them and crank.

**Keepers.** Two keepers, one per market (`scripts/_lean-quote-keeper.ts`), hold no privileged key. They post a Pyth
update and crank on every ≥ 2 bps move, and at least every ~40 s. Both actions are permissionless: the keepers' key only
pays fees, and anyone else can do the same. They cross-check Pyth against Coinbase and Kraken, and skip pushes that
disagree by more than 50 bps.

They share a budget of **0.22 SOL/day**. When spend runs ahead, the triggers widen, but liveness pushes always go
out. A 5-minute cron crank backs them up.

Upgrade evidence (burns, in-place upgrade, Pyth-fed AMM, full unwind):
[`lean-devnet/upgrade-proof/e3e534d/`](lean-devnet/upgrade-proof/e3e534d/).

**Staged, not deployed: `oracle_amm_matcher` `217e27a`.** Upstream #14 changes one thing in the vault's quote: an
inventory-increasing price that would leave the mark's ±`maxMoveBps` band is **rejected** (`604 oracleDiverged`)
instead of being clamped onto the band edge. Reducing fills, the ctx layout and the three other programs are
unchanged. With the live parameters that only matters when the Pyth price runs ≥ ~30–45 bps ahead of the mark (it used
to fill at mark ± 100 bps there); from ~10 bps if the vault's vol, toxic-flow and inventory surcharges are all at
their caps, and at any gap if the Pyth confidence is also near its 50 bps limit. The matcher-only in-place upgrade is
proven on a no-admin devnet mirror ([`lean-devnet/upgrade-proof/217e27a/`](lean-devnet/upgrade-proof/217e27a/)); the
client replica follows the deployed revision by code hash (`ORACLE_AMM_CODE`), so it is correct before and after the
deploy. Preflight / post-deploy check (read-only): `scripts/lean-mainnet-r4-217e27a.ts [--verify]`.

## What the program does

Permissionless multi-market, cross-margined perps:

- **Markets and insurance.** Anyone can create a market and provide insurance.
- **Matchers.** Anyone can build a matcher; the AMM vault above is one.
- **Positions.** Bilateral trades, single-signer trades against a matcher, or an atomic flip.
- **Cross-margin.** A portfolio cross-margins across markets on shared capital. A per-leg `lockedMm` firewall stops one
  market from raiding another's margin or insurance.
- **Funding.** Optional built-in HL/Binance-style funding, set immutably with `packFundingCfg()`. It accrues trustlessly
  from the perp-vs-spot premium on every oracle update.
- **Rewards.** A market can route its fees to a `reward_module` buy-and-burn auction (Gavel xy=k batch).
- **Oracles.** Pyth (`PriceUpdateV2`), Chainlink (OCR2) or Switchboard On-Demand, through `oracle_adapter`. Optional
  2-leg composite ratios and EWMA / Hybrid After-Hours smoothing.
- **Deficit mode.** After a bankrupt liquidation leaves an uncovered shortfall, new opens on that market are rejected
  (115). Winners' PnL is held until every leg is flat, then paid pro-rata.
- **Insurance withdrawals.** An insurance LP can withdraw while open interest is open, 160 slots after its last deposit
  (see `insWithdrawReadyAt`). This needs no fronted debt or ADL deficit on the market.

Fund-safety invariant: `V == SPL vault balance == C + I + R + S + totalRewards`. These flows are verified on mainnet by
[`scripts/lean-mainnet-verify.ts`](scripts/lean-mainnet-verify.ts), and conservation by
[`scripts/lean-attack.ts`](scripts/lean-attack.ts) and [`scripts/lean-bounty-validate.ts`](scripts/lean-bounty-validate.ts).

## Deployments

| Program | Mainnet (`e3e534d`) | Devnet |
|---|---|---|
| `percolator` | `EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB` | `4xw3wdbqbTXWKdxYkSYgfsk3GX2YTbKsiefKwFr9Q6TM` |
| `reward_module` | `CH9WNijiS9p6bKfSEgpHXujAJuxUJ29rgynZuZst9Utv` | `4vj8wK4HBsyxi5xMz7UXVpkKw1CqMBkrvRBmuM8YvHAi` |
| `oracle_adapter` | `BTJX41YamU8Y74FCcUGMGbjxwamrc2artBUvViF9Tyoz` | `BkyW7iLvAWuyEozvnGAwgks4dyuTNm7Xnybd6DwQLu2x` |
| `oracle_amm_matcher` | `D9P5AejHuUh2ztuiGsey4qdBiUnMYwYN3SrGDr1ZAgo7` | — |

- **Upgrades.** The upgrade authority `A3Mu2nQdjJXhJkuUDBbF2BdvgDs5KodNE9XsetXNMrCK` is the only key left. Upgrades
  are proven on a devnet mirror first, including a full unwind of every account type, then deployed in place
  (evidence: `lean-devnet/upgrade-proof/`).
- **Binary hashes.** The `e3e534d` binaries were built with lean-svm `8abb4ca`:
  - core: `0cd5124b…`
  - adapter: `81994867…`
  - reward module: `2f184aec…`
  - matcher: `acd04404…`

  Upstream `0859119`, `c63ba59` and `d27ae6d` build byte-identical binaries. So does `217e27a` for core, adapter and
  reward module; its matcher is `a1e48a5b…` (23,608 B; identical under lean-svm `8abb4ca` and `35b7c3c`) — staged, see above.
- **CLI.** Deploying these sBPF v3 binaries needs **Agave CLI ≥ 4.x**. solana-cli 2.1.0 rejects them with
  `ELF error: Offset or value is out of bounds`.
- **Collateral** must be a **6-decimal USD-style token** such as USDC. The DEX uses token base units as its E6
  accounting, so 9-decimal wSOL doesn't work.

## Installation

```bash
pnpm install
pnpm build
```

## Client usage (`percolator-cli/lean`)

**Trailing leg markets are required.** A portfolio with an open position must pass the Market accounts of its legs as
trailing read-only accounts on `WithdrawCollateral` (even single-leg), multi-leg `Trade` and `Liquidate`. Without them
the program returns **122** (`stalePortfolioLeg`).

`withLegRefresh` and `oracleAmmTradeFresh` add them automatically. Call `appendLegMarkets` if you build bundles yourself.

```ts
import { Connection } from "@solana/web3.js";
import { LEAN_MAINNET, POS_SCALE, TRADE_MODE, trade, withLegRefresh, oracleAmmTradeFresh } from "percolator-cli/lean";

const P = LEAN_MAINNET.percolator;
const conn = new Connection("https://api.mainnet-beta.solana.com", "confirmed");
// mint = a 6-decimal USDC-style collateral; vault = deriveDexVault(P, dex)[0]

// --- bilateral trade: both counterparties sign one Trade ---
const ix = trade(P, { dex, market, longPortfolio: pA, longOwner: ownerA.publicKey,
                      shortPortfolio: pB, shortOwner: ownerB.publicKey,
                      mode: TRADE_MODE.OPEN, qty: 2n * POS_SCALE });
const { instructions } = await withLegRefresh(conn, [ix], { percolator: P }); // refreshes every open leg in the same tx

// --- trade against the AMM vault with ONE signature ---
// addresses: lean-mainnet-r4.json -> ammVault.{matcherProgram, ctx, lpPortfolio}, markets.{BTC,ETH}.market
const ixs = await oracleAmmTradeFresh(conn, P, {
  dex, takerPortfolio, taker: taker.publicKey, lpPortfolio, matcherProgram: oracleAmm, matcherCtx: ammCtx,
  leg: { market: ethMarket, mode: TRADE_MODE.NETTED, takerIsLong: false, maxQty: 3_000n, limitPrice },
});
// Prepends the RefreshLegs both portfolios need, passes the market's price feed and appends your other legs' Markets.
// Pair trade: two of these in one tx, the second built with `otherLegMarkets: [firstLegMarket]`.
// Fills clamp to maxFillQty; a limit inside the quote reverts with 130 (execPriceClamp). The oracle must be fresh.
```

Runnable end-to-end flows:

- market → positions → cross-margin: [`scripts/lean-mainnet-verify.ts`](scripts/lean-mainnet-verify.ts)
- the AMM vault: [`scripts/lean-mainnet-r4-eth.ts`](scripts/lean-mainnet-r4-eth.ts)
- devnet feature smoke: `pnpm test`
- read-only invariant survey of every DEX: `pnpm lean:survey` (add `--json` for machine output)

### Read-only helpers

None of these sign or send anything.

**`buildAtomicBundle(conn, { percolator, action, adapter?, order? })`** builds the same-slot bundle that a `Trade`,
`TradeWithMatcher`, `WithdrawCollateral` or `Liquidate` needs. It returns unsigned instructions in this order:

1. an adapter `Crank`, only if `adapter` is given;
2. a `RefreshLeg` for every open leg, winners first;
3. the action.

**Bundle order and liquidations:**

- **Why winners go first.** Their gains land in free capital before a losing leg of the same portfolio draws on it.
- **`order: "losers-first"`.** Use it when the bundle refreshes both sides of one market that has `maxFrontBps > 0`. The
  live markets have `maxFrontBps = 0`.
- **`Liquidate`.** The victim's other legs are never refreshed automatically: pass them in `refresh: [...]`.

```ts
const { instructions, legs } = await buildAtomicBundle(conn, {
  percolator: P,
  action: withdrawCollateral(P, vault, { portfolio, owner, destToken, amount }),
  adapter: { program: ADAPTER, cfg, market, feed, expectedMark }, // optional
});
// legs: [{ market, portfolio, class: "winner" | "neutral" | "loser", pnl }] in bundle order
```

**`decodeSolLog64(logs, { program? })`** decodes the programs' `sol_log_64_` events from `meta.logMessages`.
Unrelated or malformed lines are skipped.

| tag | constant | fields |
|---|---|---|
| 1 | `EvtTag.oracle` | marketId, newPrice, fundSign (0 = longs pay), fundE6 |
| 2 | `EvtTag.trade` | (marketId << 8) \| mode, qty, execPrice, markPrice |
| 3 | `EvtTag.liquidate` | (marketId << 8) \| mode, rawClose, liqFee, shortfall |
| 4 | `EvtTag.deposit` | portfolioId, amount, newCapital |
| 5 | `EvtTag.withdraw` | portfolioId, amount, newCapital |
| 6 | `EvtTag.forceClose` | marketId, closedQty, remainingOiLong, slot |
| 7 | `EvtTag.resolve` | marketId, resolvedNum, resolvedDen |
| 8 | `EvtTag.sweepSurplus` | sweepAmt, remainingSurplus |
| 9 | `EvtTag.claimReward` | marketId, claimAmt, remainingReward |
| 41 | `EVT_EPOCH_START` | epochId, quotePot, virtBids, endSlot |
| 42 | `EVT_SUBMIT_BID` | epochId, received, receiptAmount, totalBids |
| 43 | `EVT_SETTLE_EPOCH` | epochId, quotePaid, totalBids, nextRateE6 |
| 44 | `EVT_CLAIM_QUOTE` | epochId, bidAmount, payout, claimedQuote |

Tags 1–9 come from percolator, 41–44 from the reward module.

**Discovery.** These use `getProgramAccounts` with size and magic filters. Pass the program that owns the account type:

- `discoverDexes`, `discoverMarkets`, `discoverPortfolios`, `discoverInsReceipts`, `snapshotDex`
- `discoverOracleAmmCtxs`, `discoverAdapterCfgs`, `discoverCustomFeeds`
- `discoverRewardCfgs`, `discoverEpochStates`, `discoverBidReceipts`

## Related repositories

- [percolator-lean](https://github.com/aeyakovenko/percolator-lean) — the deployed program (Lean 4 → sBPF).
- [lean-svm](https://github.com/aeyakovenko/lean-svm) — the Lean 4 → Solana sBPF compiler toolchain.
