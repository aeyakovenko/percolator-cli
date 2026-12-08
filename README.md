# percolator-cli

TypeScript client for **[percolator-lean](https://github.com/aeyakovenko/percolator-lean)** — a formally verified
Lean 4 → Solana sBPF perpetuals DEX, compiled with [lean-svm](https://github.com/aeyakovenko/lean-svm).

- Client: [`src/lean/`](src/lean) (`import … from "percolator-cli/lean"`)
- Live mainnet deployment (round 5, `08abab6`, funded markets + the two legacy markets):
  [`lean-mainnet-v2-funded.json`](lean-mainnet-v2-funded.json)
- How round 5 got there (launched on `06b4f17`, upgraded in place to `08abab6` on 2026-12-07): devnet evidence, funding
  analysis and the migration rehearsal in [`lean-devnet/08abab6/`](lean-devnet/08abab6/README.md); the script is
  [`scripts/lean-mainnet-r5-migrate.ts`](scripts/lean-mainnet-r5-migrate.ts); the pre-migration manifest is
  [`lean-mainnet-v2.json`](lean-mainnet-v2.json). The client runs against both revisions.
- `8dc1bbe` (a new `insurance_module`: pool seeds with the cooldown, receipt signer, late-deposit guards) is ported
  next to `08abab6` but NOT deployed: an in-place upgrade of the live module would strand the existing pools
  (shown on devnet) — [`lean-devnet/8dc1bbe/`](lean-devnet/8dc1bbe/README.md).
- PREPARED, not run: round 6 — the round-5 markets wound down, `insurance_module` upgraded in place to `8dc1bbe`, new
  markets on the same DEX. Script, devnet rehearsal, mainnet dry run and the README it will generate:
  [`lean-devnet/r6/`](lean-devnet/r6/README.md).
- Previous round (round 4, `e3e534d`, ended): [`lean-mainnet-r4.json`](lean-mainnet-r4.json) · program ids in [`src/lean/constants.ts`](src/lean/constants.ts)
- Test harnesses: [`lean-devnet/`](lean-devnet/README.md), [`scripts/`](scripts)

> **For educational purposes only.** Not audited — formal verification at the Lean level is not an audit.
> Experimental software; use at your own risk. Third-party repositories and PRs are community contributions:
> review the code yourself before running anything.

## Bug bounty — round 5 LIVE: $6,945.70 on mainnet, now with funding

Percolator-lean **`08abab6`** runs four perp markets on one mainnet DEX: two **funded** markets, **BTC/USD** (id 3) and
**ETH/USD** (id 4), and the two **legacy** round-5 markets (ids 1 and 2, no funding). Round 4 has ended; see
[Round 4](#round-4-e3e534d--ended-2026-12-07-historical).

**What happened on 2026-12-07 (the funding migration).** Round 5 launched that day on `06b4f17` with $6,942 in ten
targets of $694.20 on markets 1 and 2, which carry no funding (a market's funding cap is fixed at creation). At
22:31 UTC we used the program upgrade key to **upgrade the five round-5 programs in place to `08abab6`** — same program
ids; `percolator`, `oracle_adapter` and `oracle_amm_matcher` changed, `reward_module` and `insurance_module` are
byte-identical — and created **two new markets with funding** on the same DEX. Our prize pairs on the legacy markets
were closed, our insurance receipts withdrawn, and that money was moved to the new markets with no new USDC, which is
why a funded target is $555.73 and not $694.20. The two legacy bad-debt buffers cannot be withdrawn by anyone, so
they stayed where they are and remain prizes. Migration run: 62 checks ok, 0 failed; conservation held after every
step.

**$6,945.70 in twelve prize targets:** ten of $555.73 on the funded markets and the two legacy buffers of $694.20.

| # | Target | Value at funding | Account |
|---|---|---|---|
| 1 | BTC 2x long portfolio | $555.73 | `3rc8snivQWvESxrA8fjN5jfN85U8oMrwooEL26LK2UZ7` |
| 2 | BTC 2x short portfolio | $555.73 | `F7tFGVvW8cZwsMu1G7YyoxCsojJFeC3kiFvku22ULyHZ` |
| 3 | BTC half of the shared AMM LP | $555.73 | LP portfolio `7Ed15rDCK8j9Sxcn4Rotdog1Twt99qcpCykLwb6d8dLt` ($1,111.46 for both funded markets) |
| 4 | BTC insurance | $555.73 | our LP shares in the BTC InsuranceModule pool `RiAinCBCoR9vX9axovDxui99BYRmqsvV1opcWKuC5C3` — receipt `8TYRCY5v6fRFGXzWK1pXJw3y6Km239uLCt7LJPeKhHX3` |
| 5 | BTC bad-debt buffer | $555.73 | the `buffer` of the funded BTC market account `4ENg346oJfpwqwDKEeFsoz4xaeMHdo1hjCTZz3YttGaf` |
| 6 | ETH 2x long portfolio | $555.73 | `H7jLD1fTGQv4qBHzErBJYKaQ9NHzWqfUsTGHwRdrhhyZ` |
| 7 | ETH 2x short portfolio | $555.73 | `CtMQDoCwr45J53aJD7EDu7b8jgwrVhJGcm55H2t9sAmx` |
| 8 | ETH half of the shared AMM LP | $555.73 | the same LP portfolio `7Ed15rDCK8j9Sxcn4Rotdog1Twt99qcpCykLwb6d8dLt` |
| 9 | ETH insurance | $555.73 | our LP shares in the ETH InsuranceModule pool `D756VWqcHjM1y4YoucxT9V3zhd5NN25oRj2jGjGhksye` — receipt `HduCSEF6v72uWhksrs66w51BRNbkcRSnExVBHv25sehE` |
| 10 | ETH bad-debt buffer | $555.73 | the `buffer` of the funded ETH market account `DUM3uwrc9fD6iPax5PjcnyZhBrvjPnNFxtwh7K528oiJ` |
| 11 | LEGACY BTC bad-debt buffer | $694.20 | the `buffer` of the legacy BTC market account `J8tfNV5PyKv1ocbueNYfRUPJ2ceV18AGAG9oLKgmgwPr` |
| 12 | LEGACY ETH bad-debt buffer | $694.20 | the `buffer` of the legacy ETH market account `2chdwNm8bxtRRiRDbB9HkNKYDpPyovvgkYwTTsVzNF6F` |

- **Long and short.** In each funded market the long and the short portfolio were opened against each other at 2x:
  BTC 0.023251, ETH 0.763801 (position units are 10⁻⁶). Each was funded with $555.73 and read $555.51 after the 2 bps
  opening fee (the fee is in the market's reward pot). They move with the mark and with funding; if one goes bankrupt
  the other keeps its gain and is deleveraged (ADL).
- **AMM LP.** One portfolio quotes both funded markets through one ownerless OracleAmm ctx. It moves with its
  inventory, its spread income and the funding on its inventory.
- **Insurance.** Insurance is LP shares in the market's InsuranceModule pool. Anyone can deposit and withdraw
  (cooldown 0); a withdrawal pays `floor(shares × I / totalShares)`.
- **Buffers.** `bufferAuth` is zero on all four markets: nobody can withdraw a buffer, us included. It only leaves by
  paying real bad debt; what is left when a market resolves goes to that market's reward pot.
- **Legacy markets (targets 11 and 12).** Still ACTIVE and cranked by our keepers. They hold only their buffer: no
  prize pair, no open interest at the migration, $0.001 of insurance (the pool's dead shares), no funding
  (`fundingCfg` 0, frozen), and **no AMM** — the legacy OracleAmm ctx gives no quotes since the matcher upgrade (see
  [The AMM vault](#the-amm-vault)). Bilateral trading, liquidations and the buffer work there as before.

**To win:** extract more than you put in from the live mainnet deployment, or break conservation on mainnet:
`V == SPL vault balance == C + I + R + F + B` (capital, insurance, residual, reward pots, buffers).

**Glory challenge (no prize money): DoS / prevent exits.** Break liveness on mainnet with any permissionless sequence
— e.g. leave a prize or third-party account unable to close its positions or withdraw what it is owed; leave a
wound-down market unable to resolve or pay its winners (`ResolveMarket` / `ClaimResolved`); push a market into
wind-down while its oracle is live and its buffer is not exhausted; or block the oracle crank so the market goes stale.
Anything that only a program upgrade could undo counts. Open an issue with the mainnet transactions and you get the
credit; the fix lands upstream.

**Rules — this is a live capture-the-flag, not a report-for-payout program.**

- **Everything listed here is in scope:** the four prize portfolios, the AMM LP and its ctx, the insurance pools,
  the four buffers (funded and legacy), the reward modules, and the Pyth price accounts the programs read. **Out of
  scope:** the liquidator's takeover portfolio — it is our keeper's working capital, not a prize, and no proof covers
  it.
- **You must execute the attack on mainnet** against the addresses here. The prize is only what your attack captures
  on-chain. Nothing is paid for reports, write-ups, PoCs or devnet/localnet reproductions.
- Fixes can land at any time. A bug patched before you execute it has nothing left to capture.
- Bug reports are welcome as issues, but they are not paid.

| Mainnet (round 5) | Address |
|---|---|
| percolator (core DEX) | `HYFrkpedXyt3sbUVx1BRaN8NifWyRtJR2u7DBJFxphFn` |
| oracle_adapter | `DDBZLhYyyxXsPGnTZXk8ncvY5ePk2zRXb9NpzdWSYMuU` |
| reward_module | `FZvzefaXuLqXgZnWABdshXudXosZi1W8T4U1AEnmDRXV` |
| insurance_module | `8sBbYVTLMaxKKo4BRiWQGkeyVoVoZU5ynDkpFcre7qpB` |
| oracle_amm_matcher | `C1sXGX9ud6n21sxGkYqxxVSamHZ6PZpa3bbbKHj8cHNB` |
| DEX | `7cBysoTzDtFJjkPqnkwVXQ1ud1ZRrFbzw1uBdXwpoR2p` |
| Collateral | USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` |
| Market BTC/USD, funded (id 3) | `4ENg346oJfpwqwDKEeFsoz4xaeMHdo1hjCTZz3YttGaf` — adapter cfg `EgtwY3k1jNVCxUysKyWAorcxrp9Ftn7gC6dvPxyv53tx`, reward cfg `BVwNdVyna8BTwLN4TyUHvetBidDkTQvXKkdA3BZvEkS5` |
| Market ETH/USD, funded (id 4) | `DUM3uwrc9fD6iPax5PjcnyZhBrvjPnNFxtwh7K528oiJ` — adapter cfg `9XU8qZtLKGJ822DKA2BVWVtudXQeiRvUJbJxMRpdr86t`, reward cfg `DzLXvVfFMZBM9dzxL8YgSiLJtARo8Qx4NbxoNMXFngc4` |
| OracleAmm ctx (ownerless, funded markets 3 and 4, pinned to the LP portfolio) | `FgGaMqX2B4Vzj1dzg5SzTxVvaPoz3VphC6XBS86Fbi48` |
| LEGACY market BTC/USD (id 1; `BTC0` in the manifest) | `J8tfNV5PyKv1ocbueNYfRUPJ2ceV18AGAG9oLKgmgwPr` — adapter cfg `9DmTbQNfm1Zp4jL7zheeNrPyc7EEVZbDdKNCVtPuniM5`, reward cfg `36CUPEKxpSyTRUmAoGoc564MUdjLK3nGQ89HvywJAx46` |
| LEGACY market ETH/USD (id 2; `ETH0` in the manifest) | `2chdwNm8bxtRRiRDbB9HkNKYDpPyovvgkYwTTsVzNF6F` — adapter cfg `6DP2smoLJo2NJ6E9NW8yyQ6LZJmHMdUeEULBg3XAER7A`, reward cfg `Ea2cAUy6vbZfjzDP3WJiDKaw3uYhXQDBimiWTTfkrUsF` |
| LEGACY OracleAmm ctx (dead: no quotes) | `4WkxizaAsa4tM9SN5jCCQSBp8mxHMFJPyfSQTWiYejbR` |
| Liquidator takeover portfolio ($45, our keeper's working capital — not a prize, out of scope) | `8HF8rgRmBZAUZXL4EyL75D2DoXYANon6WBkDa7WXfSTX` — owner `DzuxSBSYaVTYh8i12C19P4cA1QRRVbBSVRGqrhvD2Caa` |

All ids and the setup signatures of the funded markets: [`lean-mainnet-v2-funded.json`](lean-mainnet-v2-funded.json).

### Market parameters

All four markets, written once by `CreateMarket`; no instruction changes them. Only the funding and buffer rows differ
between the funded and the legacy markets.

| Parameter | Value | Meaning |
|---|---|---|
| Initial / maintenance margin | 20% / 10% | max leverage 5x |
| Liquidation fee | 50 bps of the closed notional, capped by the liquidated account | the fee is `min(50 bps x notional closed, the account's free capital + that leg's lockedMm)` (percolator-lean `Program.lean`, `liqFee := min maxFee availCap`): a full 50 bps unless the account is nearly wiped out; zero on a fully drawn-down leg |
| Trade fee | 2 bps | 100% goes to the market's reward pot, claimable only through the reward module's auction |
| `maxMove` | 5 bps per oracle update | half of that when updates land in consecutive slots. A leg at maintenance margin needs about 400 slots (≈ 160 s) of censored liquidations before it reaches bad debt (devnet: 421 slots, 168 s). Price step plus funding of one update stay inside this clamp |
| Opening band | IM − MM = 10% | a bilateral or matcher open may be priced up to 10% from the mark; both sides must still hold IM |
| `maxFrontBps` | 5000 | insurance can front up to 50% to winners. A front that is never repaid is a real loss to the insurance LPs, shared pro rata by shares |
| Funding, funded markets (ids 3, 4) | cap 5 bps / 8 h (`fundingCfg` 21474836480), adapter `fundingBpsPerStep` 1 | see [Funding](#funding) |
| Funding, legacy markets (ids 1, 2) | none (`fundingCfg` 0, adapter `fundingBpsPerStep` 0) | positions pay and receive no funding, under the upgraded adapter as before |
| `maxStaleness` | 9000 slots | once a market's oracle is older than that, anyone can start its wind-down (`StartWindDown`, irreversible) |
| Bad-debt buffer | $555.73 per funded market, $694.20 per legacy market | pays bad debt; a bankruptcy whose bad debt reaches the buffer winds the market down |

**Wind-down.** There is no exit window. Once a market is in wind-down anyone closes every open position at the frozen
mark; gains are paid only by `ClaimResolved` after `ResolveMarket`. All three steps are permissionless. At `08abab6` a
wind-down close that leaves a shortfall needs the portfolio's other open legs refreshed in the same slot and their
Market accounts passed as trailing accounts (122 otherwise).

**Fees.** Each market's reward pot is sold through its reward module's auction, run permissionlessly with
`StartEpoch` / `SubmitBid` / `SettleEpoch` / `ClaimQuote`. The auction settings were copied from the round-4 reward
cfgs at deploy.

### Funding

Read this before you take a side: the funding on markets 3 and 4 is **not** a premium or open-interest-imbalance
formula.

- **The core has no formula.** `UpdateOracle` applies the funding amount and sign its oracle authority passes with a
  price update, up to the market's cap: 5 bps of notional per 8 h (15 bps a day), pro rata to the slots since the last
  oracle update. Price step plus funding of one update stay inside the `maxMove` clamp.
- **The oracle authority is the adapter PDA, and at `08abab6` the adapter pays the cap rate in the direction of each
  crank's price step.** A crank that moves the mark toward the Pyth price by less than the clamp passes
  `min(mark × 1 bp, the cap for the elapsed slots, the clamp budget left)`; between ordinary cranks the cap term is
  the smallest, so the amount is the cap rate × the slots since the last update. Longs pay when the mark was above the
  feed, shorts pay when it was below.
- **Cranks that pay nothing:** a crank that finds feed == mark (it also restarts the clock, so the funding of that
  interval is gone), a crank whose price step uses the whole clamp, and any crank on an empty market.
- **The cranker can steer it.** The crank is permissionless and the sign is decided at the crank, so whoever cranks
  only while the feed is on their side of the mark decides which side collects the accumulated slots. On devnet,
  cranking only while the feed was above the mark gave the longs 77% of the cap rate and the shorts nothing
  ([`lean-devnet/08abab6/`](lean-devnet/08abab6/README.md), "Funding").
- **What bounds it is the small cap, nothing else.** No rule in the program makes steering unprofitable. At 5 bps / 8 h
  the AMM LP at its inventory caps (about $1,111 of notional over both markets) pays or receives at most **$1.67 a
  day**, and at most $1.67 a day moves between the long and the short prize portfolio of a market ($1,111.46 of
  notional per leg). A third-party position pays or receives at most 15 bps of its notional a day. With our keepers'
  gap and feed-age triggers the sign follows the price path and alternates.

This is how the `08abab6` adapter is written (a design property, not a deviation from its source). The legacy
markets have no funding at all.

### The AMM vault

`OracleAmmMatcher` quotes the two funded markets (ids 3 and 4) from the shared LP portfolio through the ctx
`FgGaMqX2B4Vzj1dzg5SzTxVvaPoz3VphC6XBS86Fbi48`. The taker needs one signature. The ctx is **ownerless** from creation:
its parameters and feeds are fixed and it has no pause instruction. At `08abab6` a ctx also stores its LP portfolio
(immutable) and the matcher quotes for that portfolio only (`605` otherwise).

- **Price.** Each quote starts from the worse of the market mark and the market's Pyth price account (the one the
  oracle adapter reads), plus a spread: base 3 bps, inventory skew up to 1 bp, size impact (`impactBps` 2), toxic-flow
  surcharge up to 3 bps, a 25% surcharge on the mark-vs-feed gap, a volatility surcharge (0.5× multiplier), the Pyth
  confidence, and the 2 bps trade fee on top. Devnet: an edge of 5 bps at rest, 15 bps worst case.
- **Caps.** Per fill: 0.001660 BTC / 0.054557 ETH. Inventory: 0.011625 BTC / 0.381900 ETH. Utilisation limit: 20000
  bps of the LP's equity.
- **Fails closed.** A fill is rejected (`300`) if the Pyth account is older than 300 s or its confidence is wider
  than 50 bps, and (`604`) if an inventory-increasing price would leave the opening band.
- **Exits.** A mode-1 close against the AMM exists only while the AMM holds the opposite inventory.
- **The legacy ctx is dead.** `4WkxizaAsa4tM9SN5jCCQSBp8mxHMFJPyfSQTWiYejbR` was created before `08abab6` and has no
  LP stored, so the upgraded matcher refuses every quote on it (`605`), for good. The legacy markets (ids 1 and 2) are
  not listed in the new ctx: there is no AMM on them. The migration refused to run unless no third party held an open
  leg on a legacy market and the LP held no inventory (both were 0 at the upgrade).

### Oracles and keepers

**Mark price.** Each market's oracle authority is an `oracle_adapter` PDA from creation (funded BTC
`BEETj1SGrV3ZrE3wnaZCrimW1bzRAHLStd1ZLN3CHiTB`, funded ETH `DYrHaWvXTFr2HvZ3YAfQARvBrUQDpG4JPDSGf43N6C4K`; legacy BTC
`Gn7LkN2cE1Nkt3Xt8jQDQN9izTMGHPD5tKmKxBkvJdBq`, legacy ETH `2C4UkNCmZpvwB5UtSdBH7frvQVwwU7t71iLtuYZ19C1V`). The mark
moves only through the adapter's permissionless `Crank`, which reads the pinned Pyth `PriceUpdateV2` account (max age
60 s, confidence ≤ 50 bps) and steps the mark toward it within `maxMove`; on the funded markets the same crank passes
the funding described above. Pyth price accounts (push-oracle shard 7, shared by the funded and the legacy market of
an asset): BTC `GJ2bfPSgXcEBWMfuFXicboWqWf75Xy4dESX36ojBciNV`, ETH `6YhCw6hZwkQQ22MtYeXn7zLwGRKqM1AUCTLkSiMpuuA9`.
Anyone can post a newer Pyth update to them and crank.

**Keepers we run.** None holds a privileged key; every instruction they send is permissionless, and anyone may run
their own. Both start scripts read [`lean-mainnet-v2-funded.json`](lean-mainnet-v2-funded.json).

- **Four Pyth oracle keepers**, one per market — `BTC`, `ETH` (funded), `BTC0`, `ETH0` (legacy)
  ([`scripts/lean-r5-keepers-start.sh`](scripts/lean-r5-keepers-start.sh)):
  - funded markets: post a Pyth update and crank on a gap between the Pyth price and the mark (script default: 4 bps),
    and post whenever the price account gets old (feed-age trigger), so that the account stays younger than 30 s.
    They have no funding duty: the adapter computes the funding itself, and every push cranks;
  - legacy markets: crank on the same gap trigger, plus a liveness push that keeps them from going stale (after 9000
    slots without an oracle update anyone can wind a market down, and its buffer would then go to its reward pot). No
    feed-age posts: no AMM reads their feed.
- **One liquidator over all four markets** ([`scripts/lean-r5-liquidator-start.sh`](scripts/lean-r5-liquidator-start.sh)):
  - takes over a leg below maintenance margin in slices (`Liquidate` mode 1) into one small shared portfolio ($45
    for both sides of all four markets) and unloads each slice to the AMM — on the funded markets only; the legacy
    markets have no AMM to unload to;
  - liquidates bankrupt legs (mode 0); the buffer pays the bad debt;
  - refreshes losing legs (`RefreshLeg`);
  - closes the positions of a wound-down market (with the sibling legs refreshed, as `08abab6` requires), resolves
    it, and cranks `ClaimResolved` for every pending gain;
  - keeps itself funded: the liquidation fees (paid to its token account) are deposited back into the takeover
    portfolio on the next quiet tick, and it alarms (`--health` degraded) when that portfolio's free capital is below
    $30 or its key's SOL below 0.05 ([devnet proof](lean-devnet/06b4f17/liquidator-recycle/README.md)). A refill from
    a funder wallet exists (`TOPUP_FROM_FUNDER`) and is off.

What the keepers do not guarantee: the takeover portfolio is small, and the unload stops at the AMM's inventory cap
(and does not exist on the legacy markets); beyond that a leg runs to bankruptcy and the buffer pays. If no oracle
update lands for 9000 slots, anyone can end the market.

Devnet evidence: funding, the LP pin, the wind-down close and the migration rehearsed on a mirror with keepers running
through the upgrade — [`lean-devnet/08abab6/`](lean-devnet/08abab6/README.md); smoke, takeovers at mainnet scale and a
17.5-minute rehearsal with keepers at these market parameters — [`lean-devnet/06b4f17/`](lean-devnet/06b4f17/README.md),
[`lean-devnet/dcf6996-takeover/`](lean-devnet/dcf6996-takeover/README.md).

### How to play

1. Read the ids from [`lean-mainnet-v2-funded.json`](lean-mainnet-v2-funded.json) (`LEAN_MAINNET` in `constants.ts`
   still holds the round-4 ids). `markets.BTC` / `markets.ETH` are the funded markets, `markets.BTC0` / `markets.ETH0`
   the legacy ones; `ammVault.ctx` is the live OracleAmm ctx.
2. Create a portfolio on the round-5 DEX and deposit USDC.
3. Trade bilaterally (any of the four markets), or against the AMM vault with `oracleAmmTradeFresh` (funded markets).

The client's parsers detect the ABI from the account; builders that differ between the two ABIs take an `abi`
argument (most default to `"r4"`; pass `"v2"` for round 5; `manifestAbi(manifest)` returns it). Read-only snapshot of the round:
`LEAN_MANIFEST=lean-mainnet-v2-funded.json LEAN_RPC_URL=<rpc> npx tsx scripts/_lean-oi-monitor.ts --once`.

## Trust model

**There is one key: the program upgrade authority. Everything else is keyless.** That key is not theoretical: we used
it on 2026-12-07, during the live round, for the in-place upgrade to `08abab6` (see [The one key](#the-one-key)).

### What has no key

Nothing in the first ten rows below can be changed, paused, re-pointed or withdrawn by us or anybody else. These are
not burned keys: the round-5 programs (percolator-lean `08abab6`, as `06b4f17` before) have no admin instruction at
all — the complete instruction lists are: core (21 instructions) InitDex, CreateMarket, UpdateOracle, InitPortfolio,
Deposit / WithdrawCollateral, Deposit / WithdrawInsurance, Deposit / WithdrawBuffer, RefreshLeg, Trade,
TradeWithMatcher, Liquidate, ClearDeadLeg, StartWindDown, ResolveMarket, ClaimResolved, CloseAccount, ClaimReward,
SetPortfolioMatcher; adapter InitAdapter, Crank; AMM InitOracleAmm, OracleAmmQuote; insurance module InitPool,
Deposit, Withdraw, CloseReceipt; reward module InitReward, StartEpoch, SubmitBid, SettleEpoch, ClaimQuote — and every
role an instruction checks is set to zero or to a program-derived address when the account is created and can never
be changed afterwards.

| role | value | what that means |
|---|---|---|
| DEX admin | does not exist (the Dex account has no admin field; no create fee, no fee vault) | nobody can list, delist, pause or charge |
| market parameters (IM, MM, fees, maxMove, funding cap, maxFrontBps, staleness) | written once by CreateMarket | no instruction changes them. There is no exit window: once a market is in wind-down anyone closes every open position at the frozen mark at once, and gains are paid by `ClaimResolved` after `ResolveMarket` (both permissionless) |
| funding | funded markets: cap 5 bps / 8 h in the Market, `fundingBpsPerStep` 1 in the adapter cfg, both written once. Legacy markets: **none** (`fundingCfg` 0) | nobody can change a cap or a step. Inside the cap the amount and sign are set by the adapter at each permissionless crank, in the direction of that crank's price step — whoever cranks chooses the moment, see [Funding](#funding) |
| market oracle authority | the oracle-adapter PDA of that market (funded BTC `BEETj1SGrV3ZrE3wnaZCrimW1bzRAHLStd1ZLN3CHiTB`, ETH `DYrHaWvXTFr2HvZ3YAfQARvBrUQDpG4JPDSGf43N6C4K`; legacy BTC `Gn7LkN2cE1Nkt3Xt8jQDQN9izTMGHPD5tKmKxBkvJdBq`, ETH `2C4UkNCmZpvwB5UtSdBH7frvQVwwU7t71iLtuYZ19C1V`) | the mark moves only through the adapter's permissionless crank, from the pinned Pyth feed id, clamped by maxMove |
| oracle adapter config (feed, max age, max conf, funding step) | written once, no admin field | nobody can re-point the feed |
| insurance authority | the InsuranceModule pool PDA of that market (funded BTC `RiAinCBCoR9vX9axovDxui99BYRmqsvV1opcWKuC5C3`, ETH `D756VWqcHjM1y4YoucxT9V3zhd5NN25oRj2jGjGhksye`; legacy BTC `FbLUnpPp2JBpRZZztyFTEUh9JnhVe4YzwZH7JDMCTFpK`, ETH `hGKcnTN6DYVgvwpzpy7oGmRMRgb9vLRWbbqQpBgfxNa`) | insurance leaves only as LP withdrawals of share holders (ours is one receipt among any others) and as fronts the program itself makes |
| InsuranceModule pool (cooldown) | written once by InitPool, in the market's own transaction | no admin |
| bad-debt buffer authority | **zero** on all four markets | the buffer leaves only as bad-debt payments; what is left at resolve goes to the reward pot. This is why the legacy buffers could not be moved in the migration |
| reward recipient | the reward-module PDA of that market (funded BTC `8Fa25BXqVbJnxZMJzS1b2M2F8iXuYvRskzBP3mxLBLLP`, ETH `5m3qBQzZgc9eu4t7at5RgVLgMoft5ThkURJP9n9f9i2o`; legacy BTC `BpufhtnUnrDMYrgWdT3GiqiKGsNkQ9DcejYHiTQfkB6N`, ETH `65rF3zfXzSCfgWHR3r1KC6iY2NHvMP4LG9wshLqbNV92`) | trade fees can only be claimed through the reward module's auction; it has no admin |
| OracleAmm ctx owner | none (ownerless from creation); the ctx's LP portfolio is stored at creation and cannot be changed | spreads, caps and the feed of the AMM are fixed; the ctx has no pause instruction |
| closing a market account | anybody, but only a market that is resolved and holds nothing (no positions, insurance, buffer, pot or reward balance) | `CloseAccount` returns the account's rent (~0.003 SOL) to whoever sends it. No funds can be inside; the four round-5 markets cannot reach that state while an insurance LP's dead shares remain |
| AMM LP portfolio, the four prize portfolios, our insurance receipts (owner: the funder wallet) | ordinary user accounts | these are the prizes (the liquidator's takeover portfolio, owner the liquidator wallet, is an ordinary account too but is not a prize). Their owner can do what any user can do with their own account, within the same margin rules: withdraw free collateral, close positions, withdraw insurance shares — and, for the LP portfolio, unbind it from the AMM (SetPortfolioMatcher), which stops the AMM from quoting |

Outside the programs: the quote token is USDC; its issuer can freeze token accounts.

### The one key

`A3Mu2nQdjJXhJkuUDBbF2BdvgDs5KodNE9XsetXNMrCK` — the same wallet that funds the round and owns the prize accounts —
is the **upgrade authority of all five programs** (percolator, oracle_adapter, reward_module, insurance_module,
oracle_amm_matcher). An upgrade replaces a program's code. Whoever holds this key can therefore, in principle, change
any rule above and move any funds the programs hold — yours included. No rule inside the programs limits it, and an
upgrade takes effect in the slot after it lands.

**It has been used.** On 2026-12-07, while round 5 was live, this key replaced the code of `percolator`,
`oracle_adapter` and `oracle_amm_matcher` in place (`06b4f17` → `08abab6`, slots 478756521 – 478756617). What that
upgrade changed for accounts that already existed:

- the legacy OracleAmm ctx stopped quoting, for good (the new matcher requires an LP stored in the ctx);
- a wind-down close (`ClearDeadLeg`) that leaves a shortfall now needs the portfolio's other open legs refreshed and
  passed (122 otherwise), on the legacy markets too;
- no account size, offset, opcode or error number changed; the legacy markets, their adapters (no funding: cap 0,
  step 0), pools and reward cfgs otherwise behave as before, and conservation was checked after every step of the
  migration.

No third party held an open leg on the legacy markets at that moment (the script checks this and refuses otherwise),
and third-party collateral on the DEX stayed withdrawable throughout. The key is still there and can be used again
at any time.

### Check it yourself

1. Who can upgrade, and since when: `solana program show <program id>` prints, for percolator,

   ```
   Program Id: HYFrkpedXyt3sbUVx1BRaN8NifWyRtJR2u7DBJFxphFn
   Owner: BPFLoaderUpgradeab1e11111111111111111111111
   ProgramData Address: GiNdsCPtmjk2uURZSR3yREXZ6oaPEEJF7ZcuU7rngPCQ
   Authority: A3Mu2nQdjJXhJkuUDBbF2BdvgDs5KodNE9XsetXNMrCK      <- the upgrade key (none = burned)
   Last Deployed In Slot: 478756521                               <- changes with every upgrade
   Data Length: 107272 (0x1a308) bytes                            <- the program-data capacity, see below
   ```
2. What code is running: `solana program dump <program id> out.so`, then hash the **first `ELF size` bytes**:
   `head -c <ELF size> out.so | sha256sum`. The three upgraded programs were extended before the upgrade
   (`ExtendProgram`, the loader's minimum of 10,240 B), so their dump is `Data Length` bytes — the ELF followed by
   zero bytes — and the hash of the whole dump is not the ELF hash. For `reward_module` and `insurance_module` (not
   redeployed: their `08abab6` ELFs are byte-identical to the `06b4f17` ones) the dump is the ELF. The hashes must
   equal the ELF table in upstream
   [`PROOFS.md`](https://github.com/aeyakovenko/percolator-lean/blob/08abab6/PROOFS.md). Read from mainnet this way
   on 2026-12-07 after the upgrade (all five matched; the bytes after the ELF were all zero):

   | program | id | ProgramData | deployed in slot | ELF size | Data Length | sha256 of the ELF |
   |---|---|---|---|---|---|---|
   | `percolator` | `HYFrkpedXyt3sbUVx1BRaN8NifWyRtJR2u7DBJFxphFn` | `GiNdsCPtmjk2uURZSR3yREXZ6oaPEEJF7ZcuU7rngPCQ` | 478756521 | 97416 | 107272 | `b5c6ff8bd87d29e3cb9e96205111a5640760aa0d5afeb3c98cb89f48dc7ad14f` |
   | `oracle_adapter` | `DDBZLhYyyxXsPGnTZXk8ncvY5ePk2zRXb9NpzdWSYMuU` | `9YakmauD1WVJYvWPnXmX94sBEhjC8JDauEcvTTbj2bP8` | 478756547 | 20368 | 30288 | `2f060ed911f41335a72591ab2e8aaad83202739fa59a0310ebe4b27b2221a9ef` |
   | `reward_module` | `FZvzefaXuLqXgZnWABdshXudXosZi1W8T4U1AEnmDRXV` | `EMNcT65XQvjjq3dUbvF1dLnh4Qqcdv6KEJuC441eYPnG` | 478674171 (unchanged) | 23560 | 23560 | `7f067ab8dfc04e8c7bd3ccbcdf996bd19b493b300cbb8f1298986a60755a279c` |
   | `insurance_module` | `8sBbYVTLMaxKKo4BRiWQGkeyVoVoZU5ynDkpFcre7qpB` | `CcyLNm9N7pNYdpguscbrZCkzzmDRRF36Bs6Wuj4zxMqn` | 478674206 (unchanged) | 15824 | 15824 | `f9114dfcbe44acd451ae105ea9688d7fdd0b53f0252109cd6cff110d6a8071c2` |
   | `oracle_amm_matcher` | `C1sXGX9ud6n21sxGkYqxxVSamHZ6PZpa3bbbKHj8cHNB` | `9nBTuPjkZ8JroDNdqLSeD6Q5bJBFVsC3fy6rkTmm1bqt` | 478756617 | 25656 | 35488 | `1fb047e96e73f109af8399765e236987af47b9cdaa87098f3764fde1aa56f02f` |

   Before the upgrade (`06b4f17`, slots 478674086 – 478674230): `percolator` 97032 B `8526e422…`, `oracle_adapter`
   20048 B `aa40b29e…`, `oracle_amm_matcher` 25248 B `943a6756…`.

   You can rebuild them from source: percolator-lean `08abab6` with the lean-svm revision its `lakefile.toml` pins
   (`0bf0352`), `scripts/build-and-test.sh`. Our build of that source gave these five hashes.
3. The keyless roles: read the accounts. `Market.oracleAuth`, `Market.insuranceAuth`, `Market.bufferAuth` (32 zero
   bytes), `Market.rewardRecipient` and `Market.fundingCfg` are in every Market account; the bounty monitor (the
   read-only snapshot command in [How to play](#how-to-play)) prints the state of all four markets, and raises an
   alert if a `bufferAuth` is not zero.

## Round 4 (e3e534d) — ended 2026-12-07 (historical)

**Round 4 has ended.** Both `e3e534d` markets were wound down and **resolved on 2026-12-07**, and our prize money was
withdrawn. Every third-party portfolio and the third-party insurance receipt remain withdrawable by their owners:
`WithdrawCollateral` and `WithdrawInsurance` (owner-signed), `ClaimResolved` (permissionless). The rest of this
section is the round-4 documentation as it stood while the round was live; nothing in it is a current prize.

Percolator-lean **`e3e534d`** ran two perp markets on mainnet, **BTC/USD** and **ETH/USD**. Both had built-in funding:
+0.01%/8h base, ±0.05% deadband, ±1%/8h cap. **$6,942 was split evenly across five prize targets** ($1,388.40 each).

| Prize | Value at funding | Account |
|---|---|---|
| **1 — BTC insurance** | $1,388.40 | BTC/USD insurance pot (receipt `9LzCRhTBJX4dWydKXE9qiXPzn6W6Hu81X1nckj2nvmeJ`) |
| **2 — ETH insurance** | $1,388.40 | ETH/USD insurance pot (receipt `H5pNGMeRz4w6C2xPRUtbyqM7VYfvsakB65H6NQjUZCxF`) |
| **3 — Vault portfolio** | $1,388.40 | loose collateral — `4oqFBi5VnGrUiwPEC8SZ9kJXHQi2QSucCBQE3TtGMMj7` |
| **4 — User cross position** | $1,388.40 | long 0.003 BTC + short 0.1 ETH in one cross-margined portfolio, held against the AMM vault — `9vtoSvrhv5vw7qt6oUdBw835B4pejrmbjWmie3uz2RMh` |
| **5 — AMM vault** | $1,388.40 | shared LP quoting both markets (counterparty of Prize 4) — LP `FZ2C2kHZAumbmW4fSTgPbFbYYsHEwGEoBNDzVSW5UUCQ`, ctx `WhYr5qxzNofkjywttnqFUTD7cbFSHXWqaEDHC2SWCcD` |

Prizes 4 and 5 move with the marks, funding and the vault's spread income after funding.

**To win (while it ran):** extract more than you put in from the live mainnet deployment, or break conservation on mainnet:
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

**How to play (round-4 ids):**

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

### Round 4: fees

Both markets charge **2 bps per side**. **100% of fees go to a wSOL buy-and-burn auction**, one per market, run
permissionlessly with `StartEpoch` / `SubmitBid` / `SettleEpoch` / `ClaimQuote`.

Our keeper starts an epoch and bids as soon as a market's pot reaches the on-chain `minBatchQuote` ($1), so accrued fees
always get auctioned and burned. Anyone can outbid it.

### Round 4: the AMM vault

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

### Round 4: oracles and keepers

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

The keepers post each Wormhole VAA through a scratch account at a public `createWithSeed` address. If someone sends
lamports to that address first, the next post takes the account over (top-up + `AllocateWithSeed`) instead of failing,
and the close returns those lamports to the keeper. Fix `2d82068`; devnet proof
[`scripts/_lean-pyth-prefund-devnet.ts`](scripts/_lean-pyth-prefund-devnet.ts) (11/11).

Upgrade evidence (burns, in-place upgrade, Pyth-fed AMM, full unwind):
[`lean-devnet/upgrade-proof/e3e534d/`](lean-devnet/upgrade-proof/e3e534d/).

**`oracle_amm_matcher` is on `217e27a`** (upstream #14, deployed 2026-12-02, matcher only): an inventory-increasing
price that would leave the mark's ±`maxMoveBps` band is now **rejected** (`604 oracleDiverged`) instead of clamped onto
the band edge. Reducing fills and the account layout are unchanged. In practice this only bites when Pyth runs ≥ ~40 bps
ahead of the mark, or ~10 bps with every surcharge at its cap. Evidence:
[`lean-devnet/upgrade-proof/217e27a/`](lean-devnet/upgrade-proof/217e27a/); check: `scripts/lean-mainnet-r4-217e27a.ts --verify`.

## What the program does

Permissionless multi-market, cross-margined perps. The list describes `e3e534d` (round 4); what differs at `06b4f17`
/ `08abab6` (round 5) follows it.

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

At `06b4f17` and `08abab6` (round 5; the lines marked `08abab6` are what the in-place upgrade changed):

- **Funding.** No built-in funding formula. The market's oracle authority may pass a funding amount with a price
  update, inside a cap fixed at creation. The `06b4f17` oracle adapter never passed any. `08abab6`: on a market with
  a cap and an adapter `fundingBpsPerStep` > 0, the adapter's crank passes funding at the cap rate in the direction of
  that crank's price step ([Funding](#funding)).
- **OracleAmm LP pin (`08abab6`).** `InitOracleAmm` stores the LP portfolio in the ctx and `OracleAmmQuote` serves
  that portfolio only (605); a ctx created before `08abab6` gets no quote.
- **Wind-down close freshness (`08abab6`).** `ClearDeadLeg` on a close that leaves a shortfall requires the
  portfolio's other open legs refreshed in the same slot, their Markets as trailing accounts (122).
- **Insurance.** A market's insurance authority can be an InsuranceModule pool: insurance is LP shares, withdrawable
  per the pool's cooldown.
- **Bad-debt buffer.** A per-market buffer pays bad debt; a bankruptcy that exhausts it winds the market down.
- **Fronting.** With `maxFrontBps > 0` insurance fronts winners' gains, bounded by that share; an unpaid front is a
  loss to the insurance LPs.
- **Wind-down.** No exit window; a wound-down market pays winners only through `ResolveMarket` + `ClaimResolved`.
- **Fees and liquidations.** 100% of the trade fee goes to the market's reward pot; the liquidation fee is flat; the
  opening band is IM − MM.
- **Events.** The core emits no `sol_log_64_` events.
- **Invariant.** `V == SPL vault balance == C + I + R + F + B`.

Round-4 fund-safety invariant: `V == SPL vault balance == C + I + R + S + totalRewards`. The round-4 flows were verified on mainnet by
[`scripts/lean-mainnet-verify.ts`](scripts/lean-mainnet-verify.ts), and conservation by
[`scripts/lean-attack.ts`](scripts/lean-attack.ts) and [`scripts/lean-bounty-validate.ts`](scripts/lean-bounty-validate.ts).

## Deployments

| Program | Mainnet round 5 (`08abab6` since 2026-12-07, live; same ids as at `06b4f17`) | Mainnet round 4 (`e3e534d`, ended) | Devnet (`LEAN_DEVNET`) |
|---|---|---|---|
| `percolator` | `HYFrkpedXyt3sbUVx1BRaN8NifWyRtJR2u7DBJFxphFn` | `EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB` | `4xw3wdbqbTXWKdxYkSYgfsk3GX2YTbKsiefKwFr9Q6TM` |
| `reward_module` | `FZvzefaXuLqXgZnWABdshXudXosZi1W8T4U1AEnmDRXV` | `CH9WNijiS9p6bKfSEgpHXujAJuxUJ29rgynZuZst9Utv` | `4vj8wK4HBsyxi5xMz7UXVpkKw1CqMBkrvRBmuM8YvHAi` |
| `oracle_adapter` | `DDBZLhYyyxXsPGnTZXk8ncvY5ePk2zRXb9NpzdWSYMuU` | `BTJX41YamU8Y74FCcUGMGbjxwamrc2artBUvViF9Tyoz` | `BkyW7iLvAWuyEozvnGAwgks4dyuTNm7Xnybd6DwQLu2x` |
| `insurance_module` | `8sBbYVTLMaxKKo4BRiWQGkeyVoVoZU5ynDkpFcre7qpB` | — | — |
| `oracle_amm_matcher` | `C1sXGX9ud6n21sxGkYqxxVSamHZ6PZpa3bbbKHj8cHNB` | `D9P5AejHuUh2ztuiGsey4qdBiUnMYwYN3SrGDr1ZAgo7` | — |

- **Upgrade authority.** `A3Mu2nQdjJXhJkuUDBbF2BdvgDs5KodNE9XsetXNMrCK` on every program of both rounds. Round 5:
  used on 2026-12-07 for the in-place upgrade `06b4f17` → `08abab6` (rehearsed on a devnet mirror first:
  [`lean-devnet/08abab6/`](lean-devnet/08abab6/README.md)); see [Trust model](#trust-model) for the sizes and hashes. Round-4 upgrades were proven on a devnet mirror first
  (evidence: `lean-devnet/upgrade-proof/`).
- **Round-4 binary hashes.** The `e3e534d` binaries were built with lean-svm `8abb4ca`:
  - core: `0cd5124b…`
  - adapter: `81994867…`
  - reward module: `2f184aec…`
  - matcher: `a1e48a5b…` (`217e27a`, the #14 fix; was `acd04404…`)

  Upstream `0859119`, `c63ba59` and `d27ae6d` build byte-identical binaries. So does `217e27a` for core, adapter and
  reward module; its matcher is `a1e48a5b…` (23,608 B; identical under lean-svm `8abb4ca` and `35b7c3c`) — staged, see above.
- **CLI.** Deploying these sBPF v3 binaries needs **Agave CLI ≥ 4.x**. solana-cli 2.1.0 rejects them with
  `ELF error: Offset or value is out of bounds`.
- **Collateral** must be a **6-decimal USD-style token** such as USDC. The DEX uses token base units as its E6
  accounting, so 9-decimal wSOL doesn't work.

## Installation

Node.js 20 or newer (`engines` in `package.json`) and pnpm.

```bash
pnpm install
pnpm build
```

Local checks, no network: `pnpm typecheck` (tsc) and `pnpm test:unit` (the unit suites). `pnpm test` is the devnet smoke test (`tests/lean/devnet-smoke.ts`): it sends devnet transactions and needs a funded devnet key.

## Client usage (`percolator-cli/lean`)

**Trailing leg markets are required.** A portfolio with an open position must pass the Market accounts of its legs as
trailing read-only accounts on `WithdrawCollateral` (even single-leg), multi-leg `Trade` and `Liquidate`. Without them
the program returns **122** (`stalePortfolioLeg`).

`withLegRefresh` and `oracleAmmTradeFresh` add them automatically. Call `appendLegMarkets` if you build bundles yourself.

```ts
import { Connection } from "@solana/web3.js";
import { LEAN_MAINNET, POS_SCALE, TRADE_MODE, trade, withLegRefresh, oracleAmmTradeFresh } from "percolator-cli/lean";

const P = LEAN_MAINNET.percolator; // round-4 ids; round 5: new PublicKey(manifest.percolator) from lean-mainnet-v2-funded.json
const conn = new Connection("https://api.mainnet-beta.solana.com", "confirmed");
// mint = a 6-decimal USDC-style collateral; vault = deriveDexVault(P, dex)[0]

// --- bilateral trade: both counterparties sign one Trade ---
const ix = trade(P, { dex, market, longPortfolio: pA, longOwner: ownerA.publicKey,
                      shortPortfolio: pB, shortOwner: ownerB.publicKey,
                      mode: TRADE_MODE.OPEN, qty: 2n * POS_SCALE });
const { instructions } = await withLegRefresh(conn, [ix], { percolator: P }); // refreshes every open leg in the same tx

// --- trade against the AMM vault with ONE signature ---
// addresses: lean-mainnet-v2-funded.json (round 5) or lean-mainnet-r4.json -> ammVault.{matcherProgram, ctx, lpPortfolio}, markets.{BTC,ETH}.market
const ixs = await oracleAmmTradeFresh(conn, P, {
  dex, takerPortfolio, taker: taker.publicKey, lpPortfolio, matcherProgram: oracleAmm, matcherCtx: ammCtx,
  leg: { market: ethMarket, mode: TRADE_MODE.NETTED, takerIsLong: false, maxQty: 3_000n, limitPrice },
});
// Prepends the RefreshLegs both portfolios need, passes the market's price feed and appends your other legs' Markets.
// Pair trade: two of these in one tx, the second built with `otherLegMarkets: [firstLegMarket]`.
// Fills clamp to maxFillQty; a limit inside the quote reverts with 130 (execPriceClamp). The oracle must be fresh.
```

Runnable end-to-end flows:

- market → positions → cross-margin (round 4): [`scripts/lean-mainnet-verify.ts`](scripts/lean-mainnet-verify.ts)
- the AMM vault (round 4): [`scripts/lean-mainnet-r4-eth.ts`](scripts/lean-mainnet-r4-eth.ts)
- the round-5 deployment, DRY by default: [`scripts/lean-v2-deploy.ts`](scripts/lean-v2-deploy.ts); the funding
  migration, DRY by default: [`scripts/lean-mainnet-r5-migrate.ts`](scripts/lean-mainnet-r5-migrate.ts); devnet smoke
  of the v2 ABI: [`scripts/_lean-v2-smoke-devnet.ts`](scripts/_lean-v2-smoke-devnet.ts)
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
  round-5 markets have `maxFrontBps = 5000` (round 4 had 0).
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

Tags 1–9 come from percolator, 41–44 from the reward module. The round-5 core (`06b4f17`, `08abab6`) emits none of tags 1–9.

**Discovery.** These use `getProgramAccounts` with size and magic filters. Pass the program that owns the account type:

- `discoverDexes`, `discoverMarkets`, `discoverPortfolios`, `discoverInsReceipts`, `snapshotDex`
- `discoverOracleAmmCtxs`, `discoverAdapterCfgs`, `discoverCustomFeeds`
- `discoverRewardCfgs`, `discoverEpochStates`, `discoverBidReceipts`

## Related repositories

- [percolator-lean](https://github.com/aeyakovenko/percolator-lean) — the deployed program (Lean 4 → sBPF).
- [lean-svm](https://github.com/aeyakovenko/lean-svm) — the Lean 4 → Solana sBPF compiler toolchain.
