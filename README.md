# percolator-cli

TypeScript client for **percolator-lean** — a formally verified Lean 4 → Solana
sBPF perpetuals DEX (core + matcher + oracle_adapter), built with
[`lean-svm`](https://github.com/aeyakovenko/lean-svm) and living in the sibling repo
[`percolator-lean`](https://github.com/aeyakovenko/percolator-lean).

The client is in [`src/lean/`](src/lean) (`import … from "percolator-cli/lean"`).
Deployed program ids and ELF hashes are in [`lean-mainnet.json`](lean-mainnet.json)
and [`lean-devnet.json`](lean-devnet.json); the devnet/mainnet test harnesses are in
[`lean-devnet/`](lean-devnet/README.md) and [`scripts/`](scripts).

> The legacy v16 Rust protocol and its client have been removed from this repo. The
> last commit containing them is in git history before the lean migration. Its last mainnet program
> (`4m3ipBQDYX6JQ9YSmUXDjESDHMtGWtiXforkWr9Qoxdi`, Bounty 7) was closed on 2026-11-30.

## Related Repositories

- [percolator-lean](https://github.com/aeyakovenko/percolator-lean) — formally verified Lean 4 → sBPF perps DEX (the deployed program).
- [lean-svm](https://github.com/aeyakovenko/lean-svm) — Lean 4 → Solana sBPF compiler toolchain that builds it.

**Third-party repositories are community contributions. Do not trust — always verify. Review the code yourself before running or deploying anything.**

## Disclaimer

**FOR EDUCATIONAL PURPOSES ONLY.** This code has **NOT been audited** (it is formally
verified at the Lean level, which is not the same as an audit). The percolator program
is experimental software. Use at your own risk.

## Installation

```bash
pnpm install
pnpm build
```

## Deployments

**Deployed on mainnet: `9431d62`** (= latest upstream, 2026-11-29; core `percolator.so` sha256 `61760d52…`). `9431d62`
(fixes #126): a `Trade` in mode 1/2/3 — including `TradeWithMatcher` against the AMM vault, where the taker always pays the
spread — whose portfolio **pays** an off-mark spread now fails with **107** unless that portfolio is at initial margin on its
remaining legs afterwards (previously it only had to keep maintenance margin, so a spread could move out collateral that
`WithdrawCollateral` would refuse). Closes at the mark, trades where the counterparty pays, full single-leg closes and anyone
already at/above initial margin are unaffected; a below-IM portfolio reduces enough in one fill to restore IM, deposits first,
or closes at the mark. Previous core `911a5fb` (`89e2f6ef…`); matcher /
oracle_adapter / reward_module byte-identical to `887ba02`; AMM `oracle_amm_matcher` = `b8cca72`: time-decay (Hawkes) volatility, so direct quotes can no longer strip the volatility surcharge). `911a5fb` (Issue #124):
trade-driven funding premium now accrues over at most `decaySlots` of an oracle gap — `min(dt, decaySlots)` — with the rest
of the gap at the zero-premium baseline rate, so a long gap between oracle updates can no longer apply a stale premium
retroactively (identical to before whenever `dt ≤ decaySlots`, i.e. ~10 min on these markets). `3faf5b3`: the built-in-funding guard now budgets the **full**
trade fee, so a funded market may route **100% of fees to buy-and-burn** (`rewardBps = 10000`) at 2 bps; and #122 — a
`forceHaircut` refresh no longer pays a haircut early while other legs are open (a flat winner waiting on a lagging loser
should refresh the loser, which is permissionless). Upgraded in place `887ba02` → `46969cd` → `6fe70e8` → `3faf5b3` → `911a5fb` → `9431d62`, each
hop after a devnet proof (same path, fresh ids) that
every pre-existing account (multi-leg, AMM LP with inventory, insurance, rewards, solvent/bankrupt/multi-leg liquidation,
deficit mode, wind-down) still unwinds to zero — no funds stranded. Evidence: `lean-devnet/upgrade-proof/`.
Since `55c167f` (Issue #117) an insurance LP can withdraw while OI is open if the market has no fronted debt and no ADL
deficit, after a 160-slot cooldown from its last deposit (`insWithdrawReadyAt` in the client); an empty market withdraws
immediately.

> **Client update required (hunters: `git pull`).** Since `8774e86` the program re-verifies every open leg against its
> Market, so a portfolio with an open position must pass its legs' Market accounts as trailing read-only accounts on
> **WithdrawCollateral** (even single-leg), multi-leg **Trade** and **Liquidate**. `withLegRefresh` / `tradeWithMatcherFresh`
> do it automatically (`appendLegMarkets` if you build bundles yourself); without it the program returns **122**
> (`stalePortfolioLeg`). Nothing is stranded — it only needs the extra accounts. (`8774e86`–`8dc071b` briefly rejected
> funding + `rewardBps = 10000` for new markets; `3faf5b3` lifted that — see above.) New: **deficit mode** — after a bankrupt
> liquidation with an uncovered shortfall, new opens on that market are rejected (115) and winners' PnL is escrowed until
> every leg is flat, then paid pro-rata.

**Round 4 (LIVE, `9431d62`)** runs on **fresh mainnet program ids**
(launched on `9b45ad1`, upgraded in place to `887ba02`, `46969cd`, `6fe70e8`, `3faf5b3`, `911a5fb`, then `9431d62` — no account-layout change since): `9b45ad1` changed the ABI (Market grew 400 → 416 bytes for the built-in funding engine), so it could not be
upgraded in place without stranding open positions. The **round-3 programs (`6NeT5…`, `a31a1f8`) are deprecated
but left running untouched** so the users who still hold positions there can refresh and close them (its oracle
keeps being cranked). Round-2 programs (`GVV4HC…`) are deprecated and left as-is.

| Program | Mainnet round 4 (`9431d62`) | Devnet (`887ba02`) |
|---|---|---|
| `percolator` (core DEX) | `EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB` | `4xw3wdbqbTXWKdxYkSYgfsk3GX2YTbKsiefKwFr9Q6TM` |
| `reward_module` (wSOL buy-and-burn) | `CH9WNijiS9p6bKfSEgpHXujAJuxUJ29rgynZuZst9Utv` | `4vj8wK4HBsyxi5xMz7UXVpkKw1CqMBkrvRBmuM8YvHAi` |
| `matcher` (passive-LP / PropAMM) | ~~`GVN3LTDV…`~~ closed 2026-11-30 (retired; the vault runs on `oracle_amm_matcher`) | `2HQtUrH1u4KnPGABxyVNNmXo9SJ3zQg9otz6wyfJMJip` |
| `oracle_adapter` | `BTJX41YamU8Y74FCcUGMGbjxwamrc2artBUvViF9Tyoz` | `BkyW7iLvAWuyEozvnGAwgks4dyuTNm7Xnybd6DwQLu2x` |

Deprecated round-3 (`a31a1f8`, 400-byte Market) — exported as `LEAN_MAINNET_R3`: percolator
`6NeT5VYzF2DAj8RcUJtLfgv21CR8WiehNpABFV1t4M3Q`, reward `D8V9aNXEPjgan1Kz4wjYrW5UJZzJWsGYsVJpa6NPtEMw`,
matcher `EFLgSpuiyXxHJHFAWCZtmzdcTXeHguiMSUyRHN3z3FDR`, adapter `B4v96XfX4df9NtPbHjYsLTYkrjccGqWt4nsgyPpJbCSN`.
**This client (416-byte Market) cannot parse round-3 markets** — to manage a round-3 position use
`percolator-cli@5ba2b70`. Deprecated round-2 percolator: `GVV4HCAohuWDTXRHUYLpFECvTUhCUF2qys36vQKtYJsm`.

Upgrade authority: `A3Mu2nQdjJXhJkuUDBbF2BdvgDs5KodNE9XsetXNMrCK`. The ids are exported as
`LEAN_MAINNET` / `LEAN_DEVNET` in [`src/lean/constants.ts`](src/lean/constants.ts) —
the same client talks to either cluster. Deploying these sBPF v3 binaries needs **Agave CLI ≥ 4.x**
(solana-cli 2.1.0 rejects them with `ELF error: Offset or value is out of bounds`).

> **Collateral note:** the DEX stores token base units directly as its E6 accounting,
> so a market's collateral must be a **6-decimal USD-style token** (e.g. USDC) — not
> 9-decimal wSOL.

## What the program does

Permissionless multi-market cross-margin perps: anyone can create a market, provide
insurance, build their own matcher (passive-LP AMM / CPI-out PropAMM), open positions
(bilateral, single-signer against a matcher, or an atomic flip), and cross-margin a
portfolio across markets on shared capital — with a **per-leg `lockedMm` firewall** so
one market can never raid another's isolated margin or insurance. A market can route a
share of its trade fees to an external **`reward_module`**: a permissionless per-market
Gavel xy=k batch **buy-and-burn** (`StartEpoch`/`SubmitBid`/`SettleEpoch`/`ClaimQuote`),
e.g. BTC/USD fees → wSOL burn. Oracles are read natively from Pyth (`PriceUpdateV2`),
Chainlink (OCR2), or Switchboard (On-Demand), with optional 2-leg composite ratios and
EWMA / Hybrid After-Hours smoothing, all cranked permissionlessly via `oracle_adapter`.
Since `9b45ad1` a market can enable a **built-in HL/Binance-style funding engine** (immutable `fundingCfg`:
base interest, deadband, ±cap per 8h, premium-EWMA decay — build it with `packFundingCfg()`); funding then accrues
trustlessly on every oracle update from the perp-vs-spot premium, and externally pushed funding is rejected.
Fund-safety invariant: `V == SPL vault balance == C + I + R + S + totalRewards`.

All of these flows are verified on the live mainnet program by
[`scripts/lean-mainnet-verify.ts`](scripts/lean-mainnet-verify.ts) (7/7), and the
fund-safety / conservation (`V == SPL vault balance`) surface by
[`scripts/lean-attack.ts`](scripts/lean-attack.ts) and
[`scripts/lean-bounty-validate.ts`](scripts/lean-bounty-validate.ts).

## CLI examples (`percolator-cli/lean`)

```ts
import { Connection, Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import {
  LEAN_MAINNET, POS_SCALE, TRADE_MODE, PROP_CTX_SIZE,
  trade, withLegRefresh,
  setPortfolioMatcher, oracleAmmTradeFresh,
} from "percolator-cli/lean";

const P = LEAN_MAINNET.percolator, M = LEAN_MAINNET.matcher;
const conn = new Connection("https://api.mainnet-beta.solana.com", "confirmed");
// (mint = a 6-decimal USDC-style collateral; vault = deriveDexVault(P, dex)[0])

// --- open a position: both counterparties sign one bilateral Trade ---
trade(P, { dex, market, longPortfolio: pA, longOwner: ownerA.publicKey,
           shortPortfolio: pB, shortOwner: ownerB.publicKey,
           mode: TRADE_MODE.OPEN, qty: 2n * POS_SCALE });
// NOTE: a Trade/Withdraw needs every open leg refreshed in the same tx —
// wrap with withLegRefresh(conn, [ix], { percolator: P }).

// --- trade against the live AMM vault (OracleAmmMatcher, BTC + ETH, one shared LP) with ONE signature ---
// addresses: lean-mainnet-r4.json -> ammVault.{matcherProgram, ctx, lpPortfolio}, markets.{BTC,ETH}.market
const ixs = await oracleAmmTradeFresh(conn, P, {
  dex, takerPortfolio, taker: taker.publicKey, lpPortfolio, matcherProgram: oracleAmm, matcherCtx: ammCtx,
  leg: { market: ethMarket, mode: TRADE_MODE.NETTED, takerIsLong: false, maxQty: 3_000n, limitPrice },
});
// The helper prepends the RefreshLegs both portfolios need, passes the market's pinned price feed, and appends the
// Markets of your other open legs (required since 8774e86). One leg per instruction: for a BTC+ETH pair trade, put
// two of these in one transaction and build the second with `otherLegMarkets: [firstLegMarket]`.
// Quotes: worse of mark and feed, dynamic spread (>= 4 bps from the reference on both sides, net of the fee), fills clamp to the
// per-market maxFillQty; a limit inside the quote reverts with 130 (execPriceClamp). The oracle must be fresh.
//
// (Running your own vault: create the ctx + init it in ONE transaction, then setPortfolioMatcher(P, { portfolio,
//  owner, matcherCtx }). The older single-market PropAMM (propAmmInit / tradeWithMatcherFresh) still works too.)
```

Runnable end-to-end flows: market → positions → cross-margin → matcher
([`scripts/lean-mainnet-verify.ts`](scripts/lean-mainnet-verify.ts)) and the AMM vault
([`scripts/lean-mainnet-r4-eth.ts`](scripts/lean-mainnet-r4-eth.ts) — the live BTC + ETH setup and smoke). Full feature
smoke on devnet: `pnpm test` ([`tests/lean/devnet-smoke.ts`](tests/lean/devnet-smoke.ts)).
Read-only invariant survey of every DEX: `pnpm lean:survey`.

### Read-only helpers: atomic bundles, event logs, discovery, survey JSON

None of these sign or send anything.

**`buildAtomicBundle(conn, { percolator, action, adapter? })`** — one call for the same-slot bundle a `Trade`,
`TradeWithMatcher`, `WithdrawCollateral` or `Liquidate` needs. Returns unsigned instructions in the order
`[adapter Crank (only if adapter is given), RefreshLeg for every open leg — winners first, then losers —, action]`;
the action keeps the trailing leg Markets `withLegRefresh` appends (it is built on `withLegRefresh`, which still works on its own).

```ts
import { buildAtomicBundle, withdrawCollateral } from "percolator-cli/lean";
const { instructions, legs } = await buildAtomicBundle(conn, {
  percolator: P,
  action: withdrawCollateral(P, vault, { portfolio, owner, destToken, amount }),
  adapter: { program: ADAPTER, cfg, market, feed, expectedMark }, // optional crank; expectedMark is optional too
});
// legs: [{ market, portfolio, class: "winner" | "neutral" | "loser", pnl }] in bundle order — then sign + send yourself
```

A leg is a *winner* when its market's cumulative K on the leg's side is above the leg's `entryK` (RefreshLeg credits the gain
and realizes it into the portfolio's free capital) and a *loser* when it is below (RefreshLeg debits the leg's `posPnl`, then
free capital, then that leg's locked margin — and reverts the whole transaction with 107 if that is not enough). Winners go
first so their gains are in free capital before a losing leg of the same portfolio draws on it. The classification is a
snapshot at build time: the crank moves K before the refreshes run (`adapter.expectedMark` classifies the cranked market at
the projected price).

Use `order: "losers-first"` when the bundle refreshes BOTH sides of one market (a `Trade`'s two portfolios, or a taker and
the AMM LP each holding a leg on the traded market) and that market has `maxFrontBps > 0`: there the loser's payment is what
funds the winner's payout, and paying the winner first makes the program front it from insurance and then — when the loser
repays the front — pause new fronting and AMM quoting on that market for 150 slots, which can also revert the bundle's own
`TradeWithMatcher`. Markets with `maxFrontBps == 0` (the round-4 mainnet markets) are not affected.

`Liquidate`: the victim's legs are never refreshed automatically. For a multi-leg victim pass RefreshLeg instructions for
its other legs in `refresh: [...]` (a plain `refreshLeg`, or the bankrupt probe for a bankrupt leg) — they are ordered with the rest.

**`decodeSolLog64(logs, { program? })`** — decodes the programs' structured `sol_log_64_` events from a transaction's
`meta.logMessages` (lines of the form `Program log: 0x2, 0x601, 0x1c20, 0x61ae868f, 0x61ff5184`). Each event carries the
tag, its name, the named fields and the program that logged it; unrelated or malformed lines are skipped, never thrown on.
Pass `program` to keep only one program's events.

| tag | constant | fields |
|---|---|---|
| 1 | `EvtTag.oracle` | marketId, newPrice, fundSign (0 = longs pay), fundE6 |
| 2 | `EvtTag.trade` | (marketId << 8) \| mode → `marketId`, `mode`; qty, execPrice, markPrice |
| 3 | `EvtTag.liquidate` | (marketId << 8) \| mode → `marketId`, `mode`; rawClose, liqFee, shortfall |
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

Tags 1–9 are logged by the percolator program, 41–44 by the reward module.

**Discovery** (`getProgramAccounts` with exact size + magic filters, parsed with the matching `parse*`; pass the program
that OWNS the account type): `discoverPropAmmCtxs(conn, matcher, { owner? })`,
`discoverOracleAmmCtxs(conn, oracleAmm, { owner?, layout? })` (1,744 B by default; `layout: "3faf5b3"` for the retired 1,584 B ctx),
`discoverMatcherCfgs(conn, matcher, { owner?, market?, lpPortfolio? })` (legacy), `discoverRewardCfgs(conn, reward, { market?, dex? })`,
`discoverEpochStates(conn, reward, { cfg? })`, `discoverBidReceipts(conn, reward, { cfg?, bidder?, epochAcc? })`,
`discoverAdapterCfgs(conn, adapter, { market?, admin? })`, `discoverCustomFeeds(conn, feedProgram, { authority? })` —
next to the existing `discoverDexes` / `discoverMarkets` / `discoverPortfolios` / `discoverInsReceipts` / `snapshotDex`.

**`pnpm lean:survey --json`** — the survey now also checks every market's insurance-receipt share sum
(Σ receipt.shares ≤ totalInsShares). `--json` (run it as `pnpm -s lean:survey --json` so pnpm's own banner stays out of stdout) prints one JSON document (`ok`, `failed`, `counts`, and per DEX the totals,
`problems` and per-market share sums) instead of the text lines; the exit code is 1 on any invariant failure in both modes.
`LEAN_PROG=<program id> SOLANA_RPC_URL=<rpc> pnpm -s lean:survey --json` for another cluster / program.

The prize monitor (`scripts/_lean-oi-monitor.ts`) appends the AMM state (`amm=live|PAUSED spread=.. feedAge=..`) and each
market's reward pot (`rewardPot=..` = fees accrued on the market + the cfg's rollover, i.e. what the next epoch will auction;
the pot of an epoch already being auctioned is not included) to the end of its line when the manifest declares them. With
those fields a `[CHANGE]` line is also printed on an AMM pause / parameter change, a feed going stale or fresh, and a new
reward epoch. `LEAN_MONITOR_EXTRAS=0` turns the extra fields (and those extra `[CHANGE]` triggers) off.

## Bug bounty — LIVE (round 4, $4,206.90 on BTC/USD + ETH/USD) on percolator-lean `9431d62`

> **History.** Round 1 was claimed via an insurance account-reuse bug (fixed in `bb54ac6`).
> Round 2 (SOL/USD, 70 USDC) was claimed via a **cross-margin + hostile-oracle insurance drain**
> — a throwaway market with an attacker-controlled oracle, cross-margined against the honest prize
> market, bled its insurance through shared capital. Fixed from `a056eee` on (structural
> cross-market isolation), verified on devnet (`scripts/_lean-xmargin-drain.ts` → BLOCKED).
> Round 3 (BTC/USD, `6NeT5…` / market `9JWceeR4…`) ran through `e189ef2` → `71d38f0` → `a31a1f8` and was not
> claimed; it was retired for round 4 when `9b45ad1` changed the ABI. Its market is **deprecated but still
> live** for the users who hold positions there (its insurance stays in place until their OI reaches 0).

**Round 4** runs on fresh mainnet programs (`9431d62`) with **two markets — BTC/USD and ETH/USD** — both with
**built-in funding** (+0.01%/8h base, ±0.05% deadband, ±1%/8h cap), and **$4,206.90 split evenly ($841.38 each) across
five prize targets**. Winning = actually extracting more than you put in **from the live mainnet deployment**, or
violating conservation (`V == SPL == C + I + R + S + totalRewards`) on mainnet.

> **Rules — this is a live capture-the-flag, not a report-for-payout program.**
> - **Everything is in scope:** both insurance funds, the vault portfolio, the user's cross position, the AMM vault
>   (its LP portfolio, its quoting and its price feeds), and both reward modules (`quoteVault` / burn auctions). Any
>   way to extract funds counts.
> - **To claim the bounty you must actually execute the attack on mainnet**, against the addresses below.
> - **The only prize is what your attack actually captures on-chain.** Nothing is paid out on top of
>   that, and nothing is paid for reports, write-ups, PoCs, or devnet / localnet / LiteSVM reproductions.
> - Fixes can land at any time. If a bug is patched before you execute it on mainnet, there is nothing
>   to capture.
> - Bug reports are still welcome as issues, but they are not paid.

| | Mainnet address |
|---|---|
| percolator | `EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB` |
| reward_module | `CH9WNijiS9p6bKfSEgpHXujAJuxUJ29rgynZuZst9Utv` |
| oracle_amm_matcher (multi-market AMM, `b8cca72`) | `D9P5AejHuUh2ztuiGsey4qdBiUnMYwYN3SrGDr1ZAgo7` |
| feed program (operator price feeds for the AMM) | `GAtaoDQ8xE3JabMgcJj79PMwQTZLWfp9eZbJ1sTzR2zX` |
| DEX | `6ogqEo6qbCY5dmjkBQNXntoESE4HDHwKQGnushbPysFn` |
| Collateral | USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` |
| Market BTC/USD (id 1) | `4EWHoCLweWAbb1DZ2sUfLRLnL9xvNJEwhnekaV7qthAp` — reward cfg `5CjsnHViXk6Nvj8hoGSW54W9YhggxzTggMsHitRxbAzx` |
| Market ETH/USD (id 6) | `74R9JRiAPgt1J7Aq9UVS2uhzY8hNds6J5tEjGwqAbB16` — reward cfg `2FMCzrsec1i2ZdXxHyRzfdy7KXSaahBkZCMyauehraEM` |
| **Prize 1 — BTC insurance** | **$841.38** — market BTC/USD insurance pot (receipt `9LzCRhTBJX4dWydKXE9qiXPzn6W6Hu81X1nckj2nvmeJ`) |
| **Prize 2 — ETH insurance** | **$841.38** — market ETH/USD insurance pot (receipt `H5pNGMeRz4w6C2xPRUtbyqM7VYfvsakB65H6NQjUZCxF`) |
| **Prize 3 — vault portfolio** | **$841.38** loose collateral — `4oqFBi5VnGrUiwPEC8SZ9kJXHQi2QSucCBQE3TtGMMj7` |
| **Prize 4 — user cross position** | **$841.38** — **long 0.003 BTC + short 0.1 ETH**, cross-margined in one portfolio, **opened against the AMM vault** — `9vtoSvrhv5vw7qt6oUdBw835B4pejrmbjWmie3uz2RMh` |
| **Prize 5 — AMM vault** | **$841.38** — one shared LP portfolio quoting **both** markets, and the counterparty of Prize 4 — LP `FZ2C2kHZAumbmW4fSTgPbFbYYsHEwGEoBNDzVSW5UUCQ`, ctx `9Uma1UzFPj3oV1snyR9XqGWs4pCSa36aquQBpwJbDYtJ` |

Also in [`lean-mainnet-r4.json`](lean-mainnet-r4.json) (`markets.BTC`, `markets.ETH`, `ammVault`). Scaled 10× on
2026-11-30 (deposit-only top-ups, same accounts): each target was worth exactly $841.38 at funding; Prizes 4 and 5 then
move with the marks, funding and the vault's spread income. Prize 4's position is held against the AMM vault (the vault is
short BTC / long ETH), so the old counterparty account was closed.

**Fees.** Both markets charge a **2 bps** trade fee (per side), **100% routed to a wSOL buy-and-burn** reward module —
one auction per market (permissionless `StartEpoch`/`SubmitBid`/`SettleEpoch`/`ClaimQuote`). Our keeper (`scripts/_lean-r3-reward-bid.ts`, hourly per market)
starts an epoch and bids as soon as a market's pot reaches the on-chain `minBatchQuote` ($1), so accrued fees always get
auctioned and burned; anyone can outbid it.

**The AMM vault** (`OracleAmmMatcher`, `b8cca72`) quotes both markets from one shared LP portfolio, always on, single
signature for the taker. Its price is the worse of the market mark and a per-market price feed, plus a dynamic spread:
base 5 bps, inventory skew (≤ 1 bp), size impact (linear + quadratic), a volatility and a toxic-flow (VPIN-style)
surcharge, a mark/feed basis surcharge, a BTC/ETH cross-hedge discount (≤ 1 bp), and — since `b8208ca` — **the market's
trade fee on top** of inventory-increasing fills. Every quote is **at least 4 bps from the reference on both sides, net
of the fee the vault pays**, at any inventory (tightened 2026-11-30 from 10 bps; volatility multiplier 0.5×). Typical live
quote at max size: 5–16 bps from the feed (was 34–51 bps before the fast keepers booked every feed move). The toxic-flow state only moves with the vault's real (authenticated)
inventory changes, so calling the quote instruction directly can't spoof it; since `b8cca72` the volatility surcharge decays
over time only, and direct quotes with no fill and an unchanged feed write no state at all, so they can't strip it either. Per-fill size caps: 0.002 BTC / 0.05 ETH; inventory caps 0.0137 BTC / 0.492 ETH.
One leg per `TradeWithMatcher`; a BTC+ETH pair trade = two instructions in one transaction (`oracleAmmTradeFresh`).
**The vault fails closed:** its price feeds expire after 150 slots (~60 s); if they aren't refreshed, every fill is
rejected (`300 feedStale`) rather than quoted at a stale price.

**Oracles — real Pyth.** Both markets' `oracleAuth` is the `oracle_adapter` PDA (BTC `CB8HJt554EkZyqnVi86dj32uX75DScTYF2gJDmZuSAZD`,
ETH `FFNcaoKdB68cGVPZo5WFzTY4S64dYH9KwTR6PxzZu5QY`; adapter `BTJX41YamU8Y74FCcUGMGbjxwamrc2artBUvViF9Tyoz`), so the mark can only move
via a **permissionless adapter `Crank`** that reads a **fully Wormhole-verified Pyth `PriceUpdateV2`** account (owner = Pyth
receiver, feed id + account pinned, max age 60 s, confidence ≤ 50 bps) and steps toward it within `±maxMoveBps` (also stepping
the built-in funding). Our price accounts are Pyth push-oracle shard 7: BTC `GJ2bfPSgXcEBWMfuFXicboWqWf75Xy4dESX36ojBciNV`,
ETH `6YhCw6hZwkQQ22MtYeXn7zLwGRKqM1AUCTLkSiMpuuA9` (anyone can post a newer Pyth update to them and crank). To keep the bounty
cheap the keepers (`scripts/_lean-quote-keeper.ts`, `ORACLE_SOURCE=pyth`) push lazily — a Hermes update posted + crank only on
a ≥ 10 bps move vs the mark or a liveness heartbeat — and refuse to push if Pyth disagrees with Coinbase/Kraken by > 50 bps.
The AMM's own price feeds are written from the **Hermes price stream** (1 update/s, cross-checked against Coinbase/Kraken):
a write on every ≥ 2 bps move (price → on-chain ~0.3 s), each carrying a permissionless OracleAmm quote that books the move into
the vault's volatility state, the mark pushed on a ≥ 5 bps move, and a **guard write** (feed with a confidence band as wide as
the disagreement) when Pyth and the exchanges disagree by > 50 bps or a jump is unconfirmed. A dedicated oracle key pays
(1 signature per feed write) under a **shared budget governor of 0.14 SOL/day (~$10/day)** for both keepers: when spend runs
ahead it raises the triggers (up to 4×), then drops to heartbeats only, so the feeds never expire. 5-minute cron cranks back up
both. Runbook + devnet evidence (latency-arb replay, fee audit, hard-cap proof): `lean-devnet/tight-amm/RUNBOOK.md`. Setup / rollback: `scripts/lean-mainnet-r4-pyth.ts` (`--rotate`, `--rollback`).

**How to play:** point the `percolator-cli/lean` client (pull the latest — see the client-update note above) at a
mainnet RPC + `LEAN_MAINNET`, create a portfolio, deposit USDC, trade each other or against the AMM vault with
`oracleAmmTradeFresh` — and find a way to drain an insurance fund, steal the vault portfolio or the user's cross
position, drain the AMM vault, game the funding engine, or break a reward auction. The harnesses
`scripts/lean-attack.ts`, `scripts/_lean-exploit.ts`, `scripts/_lean-xmargin-drain.ts`,
`scripts/_lean-builtin-funding.ts`, `scripts/_lean-e2e.ts` and `scripts/lean-mainnet-r4-eth.ts` (the exact setup and
smoke of this round) show what has already been tried and the normal-case flows.

**Next round (rehearsed on devnet):** see [ROUND5-REHEARSAL.md](ROUND5-REHEARSAL.md) — full setup, 36/36 normal-ops checks, and a 16-attack catalogue against the PropAMM vault (13 blocked, latency arbitrage bounded by 2× the effective half-spread, 2 informational: reduce-only closes at a stale mark, permissionless wind-down once stale).
