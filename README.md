# percolator-cli

The client, the keeper and the bug bounty of [percolator-lean](https://github.com/aeyakovenko/percolator-lean): a perpetual futures
exchange on Solana, written and proven in Lean 4, compiled by [lean-svm](https://github.com/aeyakovenko/lean-svm).

> **For education only. Not audited:** proofs in Lean are not an audit. Use it at your own risk, and read code from others, such as
> pull requests, before you run it.

<!-- ROUND:BEGIN (written by scripts/next-readme.ts; edit that, not this block) -->
## Bug bounty: round 17 is live on mainnet, $6,504.00 to take

Since 2026-12-25 04:59 UTC. The programs are percolator-lean `54c7ebe`. **Nobody can change them: the upgrade keys are burned.**

**To win, take it.** The money is ours and lies in the accounts below. Whoever gets it out through a bug keeps it. Nothing is paid
for reports. We can take our own money out at any time, by the same rules and waiting times as everybody.

| What | How much | Account |
| --- | --- | --- |
| A trader with two markets | $323.70: long 0.059098 BTC and short 1.86401 ETH | [`AR4X6d2ixxLVp9uG8juicPkZ22RS3LxkSpeXfzhxaKuY`](https://explorer.solana.com/address/AR4X6d2ixxLVp9uG8juicPkZ22RS3LxkSpeXfzhxaKuY) |
| A trader with one market | $15.00: short 0.005477 BTC | [`8wbJ6rWi6oNMd4jk33YTLBLzCHRTT3BzqpVYeR8t5aQw`](https://explorer.solana.com/address/8wbJ6rWi6oNMd4jk33YTLBLzCHRTT3BzqpVYeR8t5aQw) |
| A trader with one market | $15.00: long 0.172753 ETH | [`6v5LYV7jQ5hKASsCjVwUwvrfVuwxTFQRfqSSx2rAVKam`](https://explorer.solana.com/address/6v5LYV7jQ5hKASsCjVwUwvrfVuwxTFQRfqSSx2rAVKam) |
| The market maker, on the other side of all of them | $3,560.70 | [`G8oHVXDFBgr4KzJo8xUsCZ8yCK7HKkpGnjPz2Epr4VMD`](https://explorer.solana.com/address/G8oHVXDFBgr4KzJo8xUsCZ8yCK7HKkpGnjPz2Epr4VMD) |
| BTC insurance pool | $647.40 | [`J7ZQ9jJCm24LekawJW2Qc4q5js8s59Pf77Qh5bcYjib4`](https://explorer.solana.com/address/J7ZQ9jJCm24LekawJW2Qc4q5js8s59Pf77Qh5bcYjib4) |
| BTC buffer pool | $647.40 | [`2J7cABMLpN1RCB2xk7ZyNU5c7eWN6BLwg8jWGqe2PjXL`](https://explorer.solana.com/address/2J7cABMLpN1RCB2xk7ZyNU5c7eWN6BLwg8jWGqe2PjXL) |
| ETH insurance pool | $647.40 | [`Bmf9bGAttVm8mQgoRMpzaN46hwGhtbh6dzvUuDk8mxVY`](https://explorer.solana.com/address/Bmf9bGAttVm8mQgoRMpzaN46hwGhtbh6dzvUuDk8mxVY) |
| ETH buffer pool | $647.40 | [`4tykzQeecrd7xAEyK1yNke4jNyqM4aaaAnjCeWhonNhN`](https://explorer.solana.com/address/4tykzQeecrd7xAEyK1yNke4jNyqM4aaaAnjCeWhonNhN) |

The amounts are those of the start. The keeper's own portfolio [`5cX3B9HVNdiTViB32JpfVoyWpU9v6gn5MhhbUt5qXeCp`](https://explorer.solana.com/address/5cX3B9HVNdiTViB32JpfVoyWpU9v6gn5MhhbUt5qXeCp) is working money and not a prize.

### Rules

- Do it on mainnet, on these addresses. What you take is the prize.
- Not a win: trading gains, liquidation fees, a wrong price from Pyth, or USDC being frozen.
- No prize money, but credit: anything that keeps somebody from getting their money out for good. Open an issue with the transactions.
- The programs are proven, not audited. **Do not put in money that you cannot lose.**

### The terms of both markets

|  |  |
| --- | --- |
| Money | USDC [`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`](https://explorer.solana.com/address/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v) |
| Initial and maintenance margin | 5% and 2.5%, so at most 20 times your money, or up to 40 times with gains that are not paid yet |
| Trading fee | 0.02%, all of it to the reward auctions |
| Liquidation fee | 0.5% |
| Open positions | at most 0.507 BTC and 15.996 ETH on each side, about $25,000 at the start |
| Price | Pyth, at most 60 seconds old. One update moves the market's price by at most 0.05%; anybody can send one |
| Funding | at most 0.05% in 8 hours |
| Insurance lends to winners | at most 50% of the pool |
| A market without a price | for 9000 slots can be ended by anybody; then everybody is paid at the last price |
| Leaving a pool | ask, wait 2800 slots, take the money. The shares stay at risk while you wait |
| Reward auctions | every 9000 slots the fees are sold for wrapped SOL, and that SOL is destroyed |

### The market maker

Anybody can trade against it. It quotes from two prices, the market's and the real one from Pyth; you get the worse of the two, and pay
a spread of 0.04%, and 0.005% more for each second of the Pyth price's age (at most 15). One fill is at most 0.1 coins. [`scripts/next-trade.ts`](scripts/next-trade.ts) shows how to trade.

### Which keys still can do something

- **Programs, markets, pools, auctions and prices: none.** Their authorities are addresses of the programs themselves.
- **The market maker's settings: ours.** We can change its spread and its limits, or pause it, but not its markets or where its prices
  come from. It is one trader among others: without it you can still trade, be paid and leave.
- **The rent of a closed market** goes to the address that opened it, [`A3Mu2nQdjJXhJkuUDBbF2BdvgDs5KodNE9XsetXNMrCK`](https://explorer.solana.com/address/A3Mu2nQdjJXhJkuUDBbF2BdvgDs5KodNE9XsetXNMrCK).

### Addresses

| Program | Address | sha256 of the file |
| --- | --- | --- |
| Core (the DEX) | [`5wKJyhyfQg7gWXkk6s8pMCCLBAFwzXJgsDNozaDDsGcp`](https://explorer.solana.com/address/5wKJyhyfQg7gWXkk6s8pMCCLBAFwzXJgsDNozaDDsGcp) | `02ac408ab31285572d2da7a64c628ac7b5432a99470f1c15376c1e3853fc26bf` |
| Insurance pools | [`Gd4tR9tp52ytHpZBmFUWQtKpRmBeNvzs6hj1tJfAWEMd`](https://explorer.solana.com/address/Gd4tR9tp52ytHpZBmFUWQtKpRmBeNvzs6hj1tJfAWEMd) | `c6ecb9d0f9c31bd3c69146a7e0e39c1c6e47f2a044c013ca5901531385fe18ec` |
| Reward auctions | [`9rTjz8B1BMDeppTZprA8NPGUEL5oNWex7D7drwd4XZez`](https://explorer.solana.com/address/9rTjz8B1BMDeppTZprA8NPGUEL5oNWex7D7drwd4XZez) | `231e8039199b84627341254749da1030d07b1456c539266606598c5321f47b5a` |
| Oracle adapter | [`9Lcm7g1dEnyxr1d2LMoaKiU98tMZfBLhHwAiYfTERn1D`](https://explorer.solana.com/address/9Lcm7g1dEnyxr1d2LMoaKiU98tMZfBLhHwAiYfTERn1D) | `99bd4b17936941b51f25f30bbf4420c2120f8bb5f1cf3ce20e9fded940f1ff64` |
| PropAMM (market maker) | [`4WTUSzX5NFGt2v7vwQhrhBCjHSN8C9vWdXFrNQR5NFmR`](https://explorer.solana.com/address/4WTUSzX5NFGt2v7vwQhrhBCjHSN8C9vWdXFrNQR5NFmR) | `18e67cde02b55ef02ceba9f6ab7dbaf67dcd6f055a2bb4af208f08885d1227bd` |

|  | Market | Adapter | Reward |
| --- | --- | --- | --- |
| BTC | [`CxAoBc5mTAE3VcUx5ZryAwkXLX7zf2GBkcBiqyR9Nt8w`](https://explorer.solana.com/address/CxAoBc5mTAE3VcUx5ZryAwkXLX7zf2GBkcBiqyR9Nt8w) | [`6VLPtQZaJqsqMeP1QGwxjhEWXcKgDDVQkL3ZxxLXCpGg`](https://explorer.solana.com/address/6VLPtQZaJqsqMeP1QGwxjhEWXcKgDDVQkL3ZxxLXCpGg) | [`EkCaC3X9mJvNvJFZ45wgh1G5FnW8XuCQEQTwWF194agm`](https://explorer.solana.com/address/EkCaC3X9mJvNvJFZ45wgh1G5FnW8XuCQEQTwWF194agm) |
| ETH | [`8iK7WHxgPLoRr5w8WvQ3JTBGDYvhTk4L8LDqm7rcsfFk`](https://explorer.solana.com/address/8iK7WHxgPLoRr5w8WvQ3JTBGDYvhTk4L8LDqm7rcsfFk) | [`4UKpMgaaCJR3mSfuK7tbB54vtdW2KsA8YP9nQvx6NdWk`](https://explorer.solana.com/address/4UKpMgaaCJR3mSfuK7tbB54vtdW2KsA8YP9nQvx6NdWk) | [`53gt4ED5EmRhntZ8iZYNvCbi7iJct2A8ZxfsgmuSBxkr`](https://explorer.solana.com/address/53gt4ED5EmRhntZ8iZYNvCbi7iJct2A8ZxfsgmuSBxkr) |

DEX [`EihABDRHvU5LT32tdUQ1cTHBJAzA7JjwbZpzuX3XZWFn`](https://explorer.solana.com/address/EihABDRHvU5LT32tdUQ1cTHBJAzA7JjwbZpzuX3XZWFn), its USDC [`5fiD8HZDYPCJAzj3uZ4Hqnt4GDV2fGYn4m52GQCj23zz`](https://explorer.solana.com/address/5fiD8HZDYPCJAzj3uZ4Hqnt4GDV2fGYn4m52GQCj23zz), the market maker's settings [`3df1yu6bS8EbKGPo259Sk9uiEmF4jStMmm2uk7cB1Fqu`](https://explorer.solana.com/address/3df1yu6bS8EbKGPo259Sk9uiEmF4jStMmm2uk7cB1Fqu).

### Check it yourself

`solana program show 5wKJyhyfQg7gWXkk6s8pMCCLBAFwzXJgsDNozaDDsGcp` says `Authority: none`. `solana program dump 5wKJyhyfQg7gWXkk6s8pMCCLBAFwzXJgsDNozaDDsGcp core.so` gives the
program's bytes, followed by zeros; without them the hash is the one above. These are the hashes of the certified build, in
`Percolator/Verify/TypedCertifiedIndex.lean` of percolator-lean. What is proven, and what it assumes, is in `AUDIT.md` there.
<!-- ROUND:END -->

## How it works

- **Markets.** Anybody can open one and choose its terms. They are fixed for ever.
- **One portfolio, many markets.** All positions of a portfolio share its money. Each has a part of it locked, which other markets
  cannot take.
- **Trades.** Two owners sign together, or one trades against a program that quotes for the other, such as the PropAMM.
- **Gains.** A winner is paid from what losers have paid in. Insurance can lend the rest, up to the market's limit.
- **At risk.** Whoever is short of the maintenance margin can be taken over by anybody who has the money for the position, and pays the
  liquidation fee. It can be done with borrowed money, in one transaction.
- **Broke.** If a position is worth less than nothing, the market's buffer pays first, and then the other side of the market. A market ends if
  that uses up its buffer, or if it takes almost all contracts off a side (fewer than one in a thousand are left).
- **Pools.** Insurance and buffer belong to those who paid in, by shares. Nobody can take out the shares of another.
- **Funding.** Core computes it from the prices of the trades. Nobody passes it in.
- **The end of a market.** Without a price for long enough, anybody can end it. Everybody is then paid at the last price.

It is a rule of every step that the tokens in the vault are the sum of everybody's money, insurance, buffers, unpaid gains and fees.

## The client

[`src/next/`](src/next) speaks to the live round. Every call to a program is one function with the accounts it needs.

| File | What is in it |
|---|---|
| [`core.ts`](src/next/core.ts) | every call of Core: portfolios, money, trades, takeovers |
| [`insurance.ts`](src/next/insurance.ts), [`reward.ts`](src/next/reward.ts) | the pools, and the auctions |
| [`adapter.ts`](src/next/adapter.ts), [`prop-amm.ts`](src/next/prop-amm.ts), [`feed.ts`](src/next/feed.ts) | prices, the market maker, and Pyth |
| [`records.ts`](src/next/records.ts) | reads the accounts |
| [`keeper.ts`](src/next/keeper.ts) | who has to be refreshed, and who can be taken over |

To trade against the PropAMM, one transaction does this, in this order: record the Pyth price in the adapter, note it in the PropAMM, refresh both
portfolios, trade. [`scripts/next-trade.ts`](scripts/next-trade.ts) is a whole example.

Without `--live` every script only simulates:

```bash
pnpm install
export RPC_URL=<a mainnet RPC> PYTH_KEY_FILE=<a file with a Pyth key>
KEEPER_KEY=<key file> npx tsx scripts/next-keeper.ts mainnet-r17.json --once
PAYER_KEY=<key file> KEYS=<a directory> npx tsx scripts/next-auction.ts mainnet-r17.json BTC show
```

`pnpm test:unit` runs the tests. Node.js 20 or newer.

## The keeper

One process ([`scripts/next-keeper.ts`](scripts/next-keeper.ts)) looks at everything about every two seconds. It gives prices, refreshes every portfolio in our
markets, closes what is broke, takes over what is at risk and sells that to the PropAMM. **It has no rights that you do not have.** Anybody
can run one, and it is good to have more than one: if nobody comes in time, buffers pay.

It gives a price only when it is needed: when the market's price is more than 2% away, or when somebody comes close to being at risk, or
before the price gets too old. Who trades brings a new price along.

## A round of your own

[`scripts/next-round.sh`](scripts/next-round.sh) does all of it, on devnet unless told otherwise: it deploys the certified programs, opens the markets, trades,
runs the keeper and takes everything out again. Collateral has to be a token with 6 decimals, such as USDC. These programs need Agave
CLI 4 or newer.

## Earlier rounds

Rounds 4 to 16 are over and our money is out. Their programs from round 11 on cannot be changed either, and anybody who is still in one of
their markets can leave by its rules. Round 16 ended on 2026-12-25: [`lean-mainnet-v13.json`](lean-mainnet-v13.json) has its addresses, and
[`src/lean/`](src/lean) is its client. The README of that round, with the history of all the earlier ones, is
[in the git history](https://github.com/aeyakovenko/percolator-cli/blob/8045ced/README.md).

What each round has to be able to prove is kept in the [proof ledger](proof-ledger/).
