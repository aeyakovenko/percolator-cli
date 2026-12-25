/**
 * Prints the README's section about the live round, from the files of the round. It sends and reads nothing on chain.
 *
 *   npx tsx scripts/next-readme.ts <round> <round.json> <deployment.json> <CERTIFIED> <percolator-lean commit> <since>
 *
 * CERTIFIED is the list of the frozen programs, as sha256sum writes it. Run it after the upgrade keys are burned: it says so.
 */
import * as fs from "fs";

const [round, planFile, deploymentFile, certified, commit, since] = process.argv.slice(2);
if (!since) throw new Error("usage: next-readme.ts <round> <round.json> <deployment.json> <CERTIFIED> <commit> <since>");
const plan = JSON.parse(fs.readFileSync(planFile, "utf8")), dep = JSON.parse(fs.readFileSync(deploymentFile, "utf8"));
const hashes = new Map(fs.readFileSync(certified, "utf8").trim().split("\n").map((l) => l.split(/\s+/)).map(([hash, f]) => [f, hash]));
const PROGRAMS = [["Core (the DEX)", "core", "percolator.so"], ["Insurance pools", "insurance", "insurance_module.so"],
  ["Reward auctions", "reward", "reward_module.so"], ["Oracle adapter", "oracleAdapter", "oracle_adapter.so"],
  ["PropAMM (market maker)", "propAmm", "propamm.so"]];
const usd = (units: string | bigint) =>
  `$${(Number(units) / 1e6).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (bps: string | number) => `${Number(bps) / 100}%`;
const code = (s: string) => "`" + s + "`";
const key = (k: string) => `[${code(k)}](https://explorer.solana.com/address/${k})`;
const { terms, pools, feed, reward, amm } = plan.settings, money = plan.money;
interface Trader { name: string; money: string; positions: Record<string, string> }
const [big, ...small] = plan.traders as Trader[];
const side = (p: Record<string, string>) =>
  Object.entries(p).map(([s, q]) => `${q.startsWith("-") ? "short" : "long"} ${Math.abs(Number(q)) / 1e6} ${s}`).join(" and ");
const sum = (...a: string[]) => a.reduce((n, x) => n + BigInt(x), 0n);
const prize = sum(money.maker, ...(plan.traders as Trader[]).map((t) => t.money)) +
  BigInt(dep.markets.length) * sum(money.insurance, money.buffer);
const table = (head: string[], ...rows: string[][]) =>
  [head, head.map(() => "---"), ...rows].map((c) => `| ${c.join(" | ")} |`).join("\n");
const markets = dep.markets as Record<string, string>[];

const prizes = table(["What", "How much", "Account"],
  ["A trader with two markets", `${usd(big.money)}: ${side(big.positions)}`, key(dep.traders[0].portfolio)],
  ...small.map((t, i) => ["A trader with one market", `${usd(t.money)}: ${side(t.positions)}`, key(dep.traders[i + 1].portfolio)]),
  ["The market maker, on the other side of all of them", usd(money.maker), key(dep.maker)],
  ...markets.flatMap((m) => [[`${m.symbol} insurance pool`, usd(money.insurance), key(m.insurancePool)],
    [`${m.symbol} buffer pool`, usd(money.buffer), key(m.bufferPool)]]));

const conditions = table(["", ""],
  ["Money", `USDC ${key(dep.mint)}`],
  ["Initial and maintenance margin", `${pct(terms.imBps)} and ${pct(terms.mmBps)}, so at most ${10_000 / Number(terms.imBps)} times your money, or up to ${10_000 / Number(terms.mmBps)} times with gains that are not paid yet`],
  ["Trading fee", `${pct(terms.tradeFeeBps)}, all of it to the reward auctions`],
  ["Liquidation fee", pct(terms.liqFeeBps)],
  ["Open positions", `at most ${(plan.markets as { symbol: string; maxOi: string }[]).map((m) => `${(Number(m.maxOi) / 1e6).toFixed(3)} ${m.symbol}`).join(" and ")} on each side, about $25,000 at the start`],
  ["Price", `Pyth, at most ${feed.maxFeedAge} seconds old. One update moves the market's price by at most ${pct(terms.maxMoveBps)}; anybody can send one`],
  ["Funding", `at most ${pct(terms.fundCapBps)} in 8 hours`],
  ["Insurance lends to winners", `at most ${pct(terms.maxFrontBps)} of the pool`],
  ["A market without a price", `for ${terms.maxStaleness} slots can be ended by anybody; then everybody is paid at the last price`],
  ["Leaving a pool", `ask, wait ${pools.insurance.delay} slots, take the money. The shares stay at risk while you wait`],
  ["Reward auctions", `every ${reward.epochSlots} slots the fees are sold for wrapped SOL, and that SOL is destroyed`]);

const programs = table(["Program", "Address", "sha256 of the file"], ...PROGRAMS.map(([name, id, file]) => {
  const hash = hashes.get(file);
  if (!hash) throw new Error(`there is no hash of ${file}`);
  return [name, key(dep[id]), code(hash)];
}));
const addresses = table(["", "Market", "Adapter", "Reward"], ...markets.map((m) => [m.symbol, key(m.market), key(m.adapter), key(m.reward)]));

console.log(`<!-- ROUND:BEGIN (written by scripts/next-readme.ts; edit that, not this block) -->
## Bug bounty: round ${round} is live on mainnet, ${usd(prize)} to take

Since ${since}. The programs are percolator-lean ${code(commit)}. **Nobody can change them: the upgrade keys are burned.**

**To win, take it.** The money is ours and lies in the accounts below. Whoever gets it out through a bug keeps it. Nothing is paid
for reports. We can take our own money out at any time, by the same rules and waiting times as everybody.

${prizes}

The amounts are those of the start. The keeper's own portfolio ${key(dep.takers[0])} is working money and not a prize.

### Rules

- Do it on mainnet, on these addresses. What you take is the prize.
- Not a win: trading gains, liquidation fees, a wrong price from Pyth, or USDC being frozen.
- No prize money, but credit: anything that keeps somebody from getting their money out for good. Open an issue with the transactions.
- The programs are proven, not audited. **Do not put in money that you cannot lose.**

### The terms of both markets

${conditions}

### The market maker

Anybody can trade against it. It quotes from two prices, the market's and the real one from Pyth; you get the worse of the two, and pay
a spread of ${pct(amm.halfSpreadBps)}, and ${pct(Number(amm.staleCentiBps) / 100)} more for each second of the Pyth price's age (at most ${amm.maxAge}). One fill is at most ${Number(amm.maxFillQty) / 1e6} coins. [${code("scripts/next-trade.ts")}](scripts/next-trade.ts) shows how to trade.

### Which keys still can do something

- **Programs, markets, pools, auctions and prices: none.** Their authorities are addresses of the programs themselves.
- **The market maker's settings: ours.** We can change its spread and its limits, or pause it, but not its markets or where its prices
  come from. It is one trader among others: without it you can still trade, be paid and leave.
- **The rent of a closed market** goes to the address that opened it, ${key(dep.owner)}.

### Addresses

${programs}

${addresses}

DEX ${key(dep.dex)}, its USDC ${key(dep.vault)}, the market maker's settings ${key(dep.ammContext)}.

### Check it yourself

${code(`solana program show ${dep.core}`)} says ${code("Authority: none")}. ${code(`solana program dump ${dep.core} core.so`)} gives the
program's bytes, followed by zeros; without them the hash is the one above. These are the hashes of the certified build, in
${code("Percolator/Verify/TypedCertifiedIndex.lean")} of percolator-lean. What is proven, and what it assumes, is in ${code("AUDIT.md")} there.
<!-- ROUND:END -->`);
