# Round 7 liquidation canary (2026-12-09)

A small cross position of OURS that is meant to be liquidated, to show a real mainnet liquidation of a cross-margined
portfolio soon. **Nothing here was sent to mainnet**: `mainnet-dry.txt` is a DRY run; `--live` is the operator's.

`scripts/lean-r7-canary.ts` (DRY default, `--devnet`, `--live` with `CONFIRM_MAINNET=yes`, `--status`, `--close`;
resumable from its state file and the chain; conservation after every step):

- a NEW portfolio owned by the funder; its account key is written 0600 to `<key dir>/r7-canary-portfolio.json` before
  anything is sent;
- `CANARY_USD` (10) deposited — the preflight refuses unless `CANARY_KEEP_USD` (1) stays in the wallet;
- long BTC + short ETH against the round-7 OracleAmm, sized from the equity that is really left after each pair of
  fills: `notional = (equity + cost x open) / (IM x 1.01 + cost)` → **~19.8x** at IM 500 (the limit is 20x). A fill
  refused for margin halves the step; after three the position is accepted as it is;
- recorded as top-level `canary` in the manifest — NOT under `prizes`, which is what the liquidator's `OWN_PORTFOLIOS`
  defaults to: the production liquidator treats it as any third party's portfolio (no own-winner refresh) and
  liquidates it normally. The monitor shows `canary=…` as a separate position; the README generator lists it as "not
  a prize".

## Mainnet DRY (`mainnet-dry.txt`): 8 ok, 0 failed

$10 → ~$193.42 of notional ($96.71 per leg) = ~19.80x. The live ctx has room for $331 per market on top of the cross
prize's inventory. The wallet holds $13.04: $3.04 stays. Create + init + deposit + first fill simulate OK in one
transaction. The $45 takeover portfolio can take a whole canary leg in one Liquidate.

Expected distances (exact figures are printed from the chain once it is open): liquidatable after **~2.55 % against
both legs at once** (BTC down AND ETH up), about 5 % on one leg alone; bankrupt after ~5.05 % / ~10 %.

## Devnet rehearsal (driven-price bed C: the round-7 layout with its 19.4x cross prize, production liquidator)

| | file | result |
|---|---|---|
| open | `1-canary-open.txt` | 13 ok. Two fills: long 2,039 BTC + short 67,751 ETH, equity $9.767924 of $10 (the fills cost 12 bps), notional $193.40 = **19.79x**; liquidatable after BTC −5.24 % alone, ETH +4.98 % alone, both 2.56 %; bankrupt after both 5.06 % |
| BTC −2.62 %, ETH +2.62 % | `3-drive-against-the-canary.txt`, `liquidator.txt` | 2 s after the marks arrived: `LIQUIDATED mode 1 [under-margined] BTC long 2039 of <canary> (eq $2.239587 vs MM $2.353788 … bad debt $0) ; siblings refresh:ETH … [whole leg] … prediction MATCH`, fee $0.47; 4 s later `UNLOADED mode 1 sell 2039 of BTC` to the AMM |
| after | `4-canary-status-after.txt`, `5-monitor-after.txt` | the canary holds the ETH short only: equity $4.23, 23.46x, liquidatable after a further ETH +1.72 %. Monitor: `canary=$4.230207 [ETH S 67751 23.46x; …]` next to `userCross=…` and `ammLp=…` |
| the prize | `6-bed-report.txt` | untouched: the 19.4x cross prize was NOT liquidated by that move (its own distance is 2.65 %); buffers untouched, bad debt 0, conservation 192 / 192 |

What to expect on mainnet: a Liquidate closes ONE leg — the one whose equity (shared capital + its own lock) is below
its maintenance margin — and the other leg stays as a directional remainder until the next move or `--close`. The
cross prize (19.55x at opening) sits only ~0.1 % of relative move behind the canary: a move that liquidates the
canary is close to slicing the prize too.

(`2-monitor-before` is missing: the monitor needs manifest fields a bed manifest does not have; `5-monitor-after.txt`
was produced from a copy with them added.)

## Operator

1. Merge this branch into the checkout the keepers run from.
2. `npx tsx scripts/lean-r7-canary.ts` (DRY), then `CONFIRM_MAINNET=yes npx tsx scripts/lean-r7-canary.ts --live`.
3. Restart the monitor (it picks `canary` up from the manifest). The liquidator needs nothing.
4. `npx tsx scripts/lean-r7-canary.ts --status` any time; `--live --close` takes what is left home.
