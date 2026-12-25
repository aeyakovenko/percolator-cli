/**
 * Sets a round up: the DEX, its markets with their adapters, pools and rewards, the portfolios of the PropAMM, of our traders
 * and of the keeper. A step whose account exists is left out, so it can be stopped and started again.
 *
 *   npx tsx scripts/next-setup.ts <round.json> [--live]
 *
 * Without `--live` it checks the settings and says what is missing; nothing is sent. Environment: RPC_URL; KEYS, the
 * directory of the round's keys, made here where they are missing; PAYER_KEY, the file of the key that pays.
 *
 * round.json: { cluster, core, insurance, reward, oracleAdapter, propAmm, mint, targetMint, allowFreeze, settings,
 * markets: [{ symbol, feedId, price, maxOi }], money: { maker, keeper, insurance, buffer }, traders: [{ name, money, positions: { BTC:
 * contracts } }] }: amounts are strings of smallest units, a short has a minus. The addresses are written to <round>.deployment.json, which
 * `next-keeper.ts` reads.
 */
import { NATIVE_MINT, createAssociatedTokenAccountIdempotentInstruction, createInitializeAccount3Instruction,
  getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Connection, Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import { assertCluster, manifestCluster } from "../src/lean/cluster.js";
import { errText, maskSecrets } from "../src/lean/mask.js";
import * as adapter from "../src/next/adapter.js";
import { attempt, caughtUp } from "../src/next/chain.js";
import * as core from "../src/next/core.js";
import * as insurance from "../src/next/insurance.js";
import { initPropAmm } from "../src/next/prop-amm.js";
import * as rec from "../src/next/records.js";
import * as reward from "../src/next/reward.js";
import { feedAccount } from "../src/next/feed.js";
import { faults, maxOiAt, type Settings, type Waits } from "../src/next/round.js";
import { TOKEN_PROGRAM } from "../src/next/wire.js";

const file = process.argv[2];
if (!file || file.startsWith("--")) throw new Error("usage: next-setup.ts <round.json> [--live]");
const LIVE = process.argv.includes("--live");
const env = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
};
const log = (l: string) => console.log(`${new Date().toISOString()} ${maskSecrets(l)}`);

/** Strings of digits are amounts. */
const plan = JSON.parse(fs.readFileSync(file, "utf8"), (_, v) => (typeof v === "string" && /^-?\d+$/.test(v) ? BigInt(v) : v));
const settings: Settings = plan.settings, money: Record<string, bigint> = plan.money;
interface Trader { name: string; money: bigint; positions: Record<string, bigint> }
const traders: Trader[] = plan.traders;
const pub = (v: string) => new PublicKey(v);
const P = { core: pub(plan.core), insurance: pub(plan.insurance), reward: pub(plan.reward), oracle: pub(plan.oracleAdapter), amm: pub(plan.propAmm) };
const mint = pub(plan.mint), targetMint = pub(plan.targetMint);
const conn = new Connection(env("RPC_URL"), "confirmed");
const fromFile = (f: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(f, "utf8"))));
const payer = fromFile(env("PAYER_KEY"));

/** A key of the round, by its name. A new one is on the disk before anything is sent to it. */
function key(name: string): Keypair {
  const f = path.join(env("KEYS"), `${name}.json`);
  if (fs.existsSync(f)) return fromFile(f);
  if (!LIVE) return Keypair.generate(); // only for the dry run
  const k = Keypair.generate(), fd = fs.openSync(f, "wx", 0o600);
  fs.writeSync(fd, JSON.stringify([...k.secretKey]));
  fs.fsyncSync(fd);
  fs.closeSync(fd);
  return k;
}

let ours = 0;
/** Sends the steps, unless `made` is there already. A refusal ends the setup: later steps need this one. */
async function step(what: string, made: PublicKey, build: () => Promise<TransactionInstruction[]>, signers: Keypair[] = []) {
  const { value } = await caughtUp(() => conn.getAccountInfoAndContext(made, { commitment: "confirmed", minContextSlot: ours }));
  if (value) return;
  if (!LIVE) { log(`missing: ${what}`); return; }
  const o = await attempt(conn, payer, await build(), { live: true, signers, minContextSlot: ours });
  if (o.kind !== "sent") throw new Error(`${what}: ${o.kind === "refused" ? o.text : o.kind}`);
  ours = Math.max(ours, o.slot);
  log(`${what}: ${o.signature}`);
}
const empty = async (at: PublicKey, space: number, programId: PublicKey) => SystemProgram.createAccount({
  fromPubkey: payer.publicKey, newAccountPubkey: at, space, programId, lamports: await conn.getMinimumBalanceForRentExemption(space) });
const tokens = getAssociatedTokenAddressSync(mint, payer.publicKey);

async function main() {
  const wrong = faults(settings);
  for (const m of plan.markets as { symbol: string; price: bigint; maxOi: bigint }[])
    if (!(m.price > 0n && m.maxOi > 0n && m.maxOi <= maxOiAt(m.price))) wrong.push(`${m.symbol}: no limit of the open positions, or too high a one`);
  if (wrong.length) throw new Error(`these settings are not good:\n  ${wrong.join("\n  ")}`);
  await assertCluster(conn, manifestCluster(plan) ?? "mainnet");
  for (const [name, p] of Object.entries(P))
    if (!(await conn.getAccountInfo(p))?.executable) throw new Error(`there is no program ${name} at ${p.toBase58()}`);
  const me = payer.publicKey;

  const dex = key("dex");
  const d: core.DexKeys = { program: P.core, dex: dex.publicKey, mint, vault: core.vaultOf(P.core, dex.publicKey) };
  await step("dex", d.dex, async () => [await empty(d.dex, rec.DEX_SIZE, P.core), core.initDex(d, me, plan.allowFreeze)], [dex]);

  const markets: object[] = [], listed: { id: bigint; adapter: PublicKey }[] = [];
  for (const { symbol, feedId: id, maxOi } of plan.markets as { symbol: string; feedId: string; maxOi: bigint }[]) {
    const [market, oracle, config, quoteVault, escrow] = ["market", "adapter", "reward", "quote-vault", "escrow"].map((n) => key(`${symbol}.${n}`));
    const feedId = Buffer.from(id.replace(/^0x/, ""), "hex"), feed = feedAccount(feedId);
    const pool = (kind: insurance.PoolKind, w: Waits): insurance.PoolKeys =>
      ({ program: P.insurance, kind, market: market.publicKey, pool: insurance.poolOf(P.insurance, kind, market.publicKey, w.cooldown, w.delay) });
    const pools = { insurance: pool("insurance", settings.pools.insurance), buffer: pool("buffer", settings.pools.buffer) };
    const { fundCapBps, fundFadeSlots, ...terms } = settings.terms;
    const r: reward.RewardKeys = { program: P.reward, config: config.publicKey, market: market.publicKey,
      quoteVault: quoteVault.publicKey, targetMint, escrow: escrow.publicKey };
    const owner = reward.authorityOf(P.reward, r.config);

    // one transaction: the first price is given by whoever holds the price key, so that is fixed together with the market
    await step(`${symbol} market`, market.publicKey, async () => [
      await empty(market.publicKey, rec.MARKET_SIZE, P.core), await empty(oracle.publicKey, rec.ADAPTER_SIZE, P.oracle),
      core.createMarket(d, market.publicKey, adapter.authorityOf(P.oracle, oracle.publicKey), { ...terms, maxOi,
        fundingCfg: core.fundingCfg(fundCapBps, fundFadeSlots), rewardRecipient: owner,
        insuranceAuth: pools.insurance.pool, bufferAuth: pools.buffer.pool, rentTo: me }),
      adapter.initPyth(P.oracle, P.core, { adapter: oracle.publicKey, market: market.publicKey, feed, feedId, ...settings.feed }),
    ], [market, oracle]);

    for (const [kind, p] of Object.entries(pools)) {
      const w = settings.pools[p.kind], receipt = key(`${symbol}.${kind}-receipt`), amount = money[kind];
      await step(`${symbol} ${kind} pool`, p.pool, async () => [insurance.initPool(p, d, me, w.cooldown, w.delay)]);
      // cash of nobody's in a buffer lets its pool take deposits again after any loss
      const first = p.kind === "buffer" ? [core.depositBuffer(d, p.market, me, tokens, 1_000n)] : [];
      await step(`${symbol} ${kind} money`, receipt.publicKey, async () => [
        await empty(receipt.publicKey, rec.RECEIPT_SIZE, P.insurance), ...first,
        insurance.deposit(p, d, { receipt: receipt.publicKey, newReceipt: true, owner: me, tokens, amount, leastShares: amount - 1_000n }),
      ], [receipt]);
    }

    const vault = async (at: Keypair, of: PublicKey) =>
      [await empty(at.publicKey, 165, TOKEN_PROGRAM), createInitializeAccount3Instruction(at.publicKey, of, owner)];
    await step(`${symbol} reward`, r.config, async () => [
      ...await vault(quoteVault, mint), ...await vault(escrow, targetMint), await empty(r.config, rec.REWARD_SIZE, P.reward),
      reward.initReward(r, d, settings.reward),
    ], [config, quoteVault, escrow]);

    const { value: made } = await caughtUp(() => conn.getAccountInfoAndContext(market.publicKey, { commitment: "confirmed", minContextSlot: ours }));
    if (made) listed.push({ id: rec.readMarket(made.data).marketId, adapter: oracle.publicKey });
    else if (LIVE) throw new Error(`${symbol}: its market was not found`); // the AMM's list of markets is for ever
    markets.push({ symbol, market: market.publicKey, adapter: oracle.publicKey, feedId: id, reward: r.config, quoteVault: r.quoteVault,
      escrow: r.escrow, insurancePool: pools.insurance.pool, bufferPool: pools.buffer.pool });
  }

  // the maker has an owner of its own: Core refuses a trade of a portfolio with another one of the same owner
  const context = key("amm-context"), amm = settings.amm, places: Record<string, PublicKey> = {};
  const owners = { maker: key("maker-owner"), trader: key("trader-owner"), keeper: key("keeper") };
  const portfolios = [{ who: "maker", owner: owners.maker, amount: money.maker }, { who: "keeper", owner: owners.keeper, amount: money.keeper },
    ...traders.map((t) => ({ who: t.name, owner: owners.trader, amount: t.money }))];
  await step("AMM", context.publicKey, async () => [await empty(context.publicKey, rec.PROP_AMM_SIZE, P.amm),
    initPropAmm(P.amm, context.publicKey, owners.maker.publicKey, amm, P.oracle, listed)], [context, owners.maker]);
  for (const { who, owner, amount } of portfolios) {
    const p = key(`${who}-portfolio`), matcher = who === "maker" ? [core.setMatcher(P.core, p.publicKey, owner.publicKey, context.publicKey)] : [];
    places[who] = p.publicKey;
    await step(`${who}'s portfolio`, p.publicKey, async () => [
      await empty(p.publicKey, rec.PORTFOLIO_SIZE, P.core), core.initPortfolio(d, p.publicKey, owner.publicKey), ...matcher,
      createAssociatedTokenAccountIdempotentInstruction(me, getAssociatedTokenAddressSync(mint, owner.publicKey), owner.publicKey, mint),
      core.depositCollateral(d, p.publicKey, me, tokens, amount),
    ], [p, owner]);
  }

  if (!LIVE) return log("the settings are good; nothing was sent");
  const out = file.replace(/\.json$/, "") + ".deployment.json";
  fs.writeFileSync(out, JSON.stringify({ cluster: plan.cluster, core: P.core, insurance: P.insurance, reward: P.reward, oracleAdapter: P.oracle,
    propAmm: P.amm, dex: d.dex, mint, vault: d.vault, targetMint, isWrappedSol: targetMint.equals(NATIVE_MINT), markets, ammContext: context.publicKey,
    maker: places.maker, takers: [places.keeper], owner: me,
    traders: traders.map((t) => ({ portfolio: places[t.name], positions: Object.fromEntries(Object.entries(t.positions).map(([k, v]) => [k, `${v}`])) })),
  }, null, 2) + "\n");
  log(`written: ${out}`);
}
main().then(() => process.exit(0)).catch((e) => { log(`FAILED: ${errText(e)}`); process.exit(1); });
