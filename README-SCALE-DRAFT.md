# README changes for the round-4 scale-up ($4,206.90) — DRAFT

Apply to `README.md` ("Bug bounty" section) **after** `scripts/lean-mainnet-r4-scale.ts --live` has completed on
mainnet (`R4-SCALE LIVE: … 0 failed`, `scale.completedAt` set in `lean-mainnet-r4.json`). Numbers marked ⟨…⟩ are
decided at run time — copy them from the manifest (`ammVault.markets[].maxInvQty / maxFillQty`, `scale.caps`,
`counterpartyRetired`) or from the run's `[7 final state]` block. The values shown are the ones the read-only mainnet
DRY run printed on 2026-11-30.

## 1. Section title

```diff
-## Bug bounty — LIVE (round 4, $420.69 on BTC/USD + ETH/USD) on percolator-lean `9431d62`
+## Bug bounty — LIVE (round 4, $4,206.90 on BTC/USD + ETH/USD) on percolator-lean `9431d62`
```

## 2. Intro paragraph

```diff
-built-in funding** (+0.01%/8h base, ±0.05% deadband, ±1%/8h cap), and **$420.69 split evenly ($84.138 each) across
-five prize targets**. Winning = …
+built-in funding** (+0.01%/8h base, ±0.05% deadband, ±1%/8h cap), and **$4,206.90 split evenly ($841.38 each) across
+five prize targets** (scaled up 10× on ⟨date⟩ — same programs, same accounts, deposit-only top-ups). Winning = …
```

## 3. Prize table (addresses unchanged)

| | Mainnet address |
|---|---|
| **Prize 1 — BTC insurance** | **$841.38** — market BTC/USD insurance pot (receipt `9LzCRhTBJX4dWydKXE9qiXPzn6W6Hu81X1nckj2nvmeJ`) |
| **Prize 2 — ETH insurance** | **$841.38** — market ETH/USD insurance pot (receipt `H5pNGMeRz4w6C2xPRUtbyqM7VYfvsakB65H6NQjUZCxF`) |
| **Prize 3 — vault portfolio** | **$841.38** loose collateral — `4oqFBi5VnGrUiwPEC8SZ9kJXHQi2QSucCBQE3TtGMMj7` |
| **Prize 4 — user cross position** | **$841.38** — **long 0.003 BTC + short 0.1 ETH**, cross-margined in one portfolio, **opened against the AMM vault** — `9vtoSvrhv5vw7qt6oUdBw835B4pejrmbjWmie3uz2RMh` |
| **Prize 5 — AMM vault** | **$841.38** — one shared LP portfolio quoting **both** markets, now also the counterparty of Prize 4 — LP `FZ2C2kHZAumbmW4fSTgPbFbYYsHEwGEoBNDzVSW5UUCQ`, ctx `9Uma1UzFPj3oV1snyR9XqGWs4pCSa36aquQBpwJbDYtJ` |

($841.38 × 5 = $4,206.90. Each target was worth exactly $841.38 at funding; Prizes 4 and 5 then move with the marks,
funding and the vault's spread income.)

## 4. Paragraph under the table (the counterparty is gone)

```diff
-Also in [`lean-mainnet-r4.json`](lean-mainnet-r4.json) (`markets.BTC`, `markets.ETH`, `ammVault`). The user's
-counterparty (short BTC / long ETH, `Afz1UwaeMBDCJzbm1aTXpvjVbDTo9r2Y76ae4MRnVbb1`) is ours too, but not a prize.
+Also in [`lean-mainnet-r4.json`](lean-mainnet-r4.json) (`markets.BTC`, `markets.ETH`, `ammVault`, `userCrossPosition`,
+`scale`). **The user's position now trades against the AMM vault**: its old operator-owned counterparty
+(`Afz1UwaeMBDCJzbm1aTXpvjVbDTo9r2Y76ae4MRnVbb1`) was closed out at the mark, fully withdrawn and its account closed
+(`counterpartyRetired`). The vault's LP therefore holds the opposite legs (short BTC / long ETH) on top of whatever
+takers have traded against it — between the user and the vault the operator is flat, so the two prizes hedge each
+other, and an attack on either one is an attack on real two-sided open interest.
```

## 5. AMM vault paragraph — per-fill and inventory caps

```diff
-… so they can't strip it either. Per-fill size caps: 0.0002 BTC / 0.0072 ETH.
+… so they can't strip it either. Per-fill size caps: **0.002 BTC / 0.05 ETH** ⟨scale.caps.*.maxFillQty⟩; inventory caps
+**0.0137 BTC / 0.492 ETH** ⟨scale.caps.*.maxInvQty⟩ per side (≈ $800 notional per market = 95% of the vault's
+utilization limit: `maxUtilBps` 20000 over two markets caps each market's inventory notional at 1× the LP's equity).
+The spread parameters were not touched by the scale-up.
```

## 6. "How to play" — setup script reference

```diff
-`scripts/_lean-builtin-funding.ts`, `scripts/_lean-e2e.ts` and `scripts/lean-mainnet-r4-eth.ts` (the exact setup and
-smoke of this round) show what has already been tried and the normal-case flows.
+`scripts/_lean-builtin-funding.ts`, `scripts/_lean-e2e.ts`, `scripts/lean-mainnet-r4-eth.ts` (the exact setup and
+smoke of this round) and `scripts/lean-mainnet-r4-scale.ts` (the 10× scale-up: cap raise, counterparty unwind, the
+user's re-open against the vault, funding, smoke) show what has already been tried and the normal-case flows.
```

## Not changed

Programs, DEX, markets, receipts, portfolios, ctx, feeds, oracle setup, fee routing and the rules are identical; no
ABI change, no program upgrade, no new account (the smoke taker portfolio already exists); one account — the old
counterparty portfolio — is closed.
