/** Core's instructions for the next round, as the pages in percolator-lean `Percolator/Core/Audit` list them. */
import { AccountMeta, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import type { Portfolio } from "./records.js";

export const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const INSTRUCTIONS_SYSVAR = new PublicKey("Sysvar1nstructions1111111111111111111111111");
export const NOBODY = PublicKey.default;
export const U64_MAX = (1n << 64n) - 1n;

export const OP = {
  initDex: 0, createMarket: 2, updateOracle: 4, initPortfolio: 5, depositCollateral: 6, withdrawCollateral: 7,
  depositInsurance: 8, withdrawInsurance: 9, refresh: 10, trade: 11, closeBroke: 12, clearPosition: 13,
  startWindDown: 14, takeover: 15, resolveMarket: 16, claimResolved: 17, closePortfolio: 19, claimReward: 21,
  setMatcher: 22, tradeWithMatcher: 23, depositBuffer: 24, withdrawBuffer: 25, closeMarket: 26,
} as const;

const read = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false });
const write = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });
const signs = (m: AccountMeta): AccountMeta => ({ ...m, isSigner: true });

const u8 = (n: number) => Buffer.from([n]);
function u64(n: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
}
const call = (programId: PublicKey, keys: AccountMeta[], ...data: Buffer[]) =>
  new TransactionInstruction({ programId, keys, data: Buffer.concat(data) });

/** One DEX: the program, its account, its money and the vault that holds it. */
export interface DexKeys { program: PublicKey; dex: PublicKey; mint: PublicKey; vault: PublicKey }

export const vaultOf = (program: PublicKey, dex: PublicKey): PublicKey =>
  PublicKey.findProgramAddressSync([Buffer.from("dvlt"), dex.toBuffer()], program)[0];

/** A market with its number. Core wants passed markets in ascending number, each once. */
export interface MarketRef { market: PublicKey; marketId: bigint }

export function ascending(...lists: MarketRef[][]): MarketRef[] {
  const byKey = new Map(lists.flat().map((m) => [m.market.toBase58(), m]));
  return [...byKey.values()].sort((a, b) => (a.marketId < b.marketId ? -1 : a.marketId > b.marketId ? 1 : 0));
}
export const marketsOf = (p: Portfolio): MarketRef[] => ascending(p.legs);

// ---- a DEX and its markets ----

export const initDex = (d: DexKeys, payer: PublicKey, allowFreeze: boolean) => call(d.program,
  [signs(write(d.dex)), signs(write(payer)), read(d.mint), write(d.vault), read(TOKEN_PROGRAM),
    read(SystemProgram.programId)],
  u8(OP.initDex), u8(allowFreeze ? 1 : 0));

export interface Terms {
  imBps: bigint; mmBps: bigint; liqFeeBps: bigint; tradeFeeBps: bigint; maxMoveBps: bigint; maxOi: bigint;
  maxStaleness: bigint; minMm: bigint; fundingCfg: bigint; maxFrontBps: bigint;
  rewardRecipient: PublicKey; insuranceAuth: PublicKey; bufferAuth: PublicKey; rentTo: PublicKey;
}
/** The market's funding: the cap in basis points per eight hours, and in how many slots the premium fades (0: never). */
export const fundingCfg = (capBps: number, fadeSlots: number): bigint =>
  capBps === 0 ? 0n : (BigInt(fadeSlots) << 48n) | (BigInt(capBps) << 32n);

/** `NOBODY` is allowed for a key where the program allows it (`CreateMarket.Sound`). */
export const createMarket = (d: DexKeys, market: PublicKey, oracleAuth: PublicKey, t: Terms) => call(d.program,
  [write(d.dex), signs(write(market)), read(d.mint), read(oracleAuth)],
  u8(OP.createMarket),
  ...[t.imBps, t.mmBps, t.liqFeeBps, t.tradeFeeBps, t.maxMoveBps, t.maxOi, t.maxStaleness, t.minMm, t.fundingCfg,
    t.maxFrontBps].map(u64),
  ...[t.rewardRecipient, t.insuranceAuth, t.bufferAuth, t.rentTo].map((k) => k.toBuffer()));

const marketOnly = (op: number) => (program: PublicKey, market: PublicKey) => call(program, [write(market)], u8(op));
export const startWindDown = marketOnly(OP.startWindDown);
export const resolveMarket = marketOnly(OP.resolveMarket);

export const closeMarket = (program: PublicKey, market: PublicKey, rentTo: PublicKey) =>
  call(program, [write(market), write(rentTo)], u8(OP.closeMarket));

// ---- a portfolio ----

export const initPortfolio = (d: DexKeys, portfolio: PublicKey, owner: PublicKey) =>
  call(d.program, [read(d.dex), signs(write(portfolio)), signs(read(owner))], u8(OP.initPortfolio));

/** `matcher` is the matcher's account that may trade for this portfolio, or `NOBODY`. */
export const setMatcher = (program: PublicKey, portfolio: PublicKey, owner: PublicKey, matcher: PublicKey) =>
  call(program, [write(portfolio), signs(read(owner)), read(matcher)], u8(OP.setMatcher));

export const closePortfolio = (program: PublicKey, portfolio: PublicKey, owner: PublicKey) =>
  call(program, [write(portfolio), signs(write(owner))], u8(OP.closePortfolio));

// ---- money: `signer` pays or takes, `tokens` is the token account of the other end ----

const pay = (op: number) =>
  (d: DexKeys, place: PublicKey, signer: PublicKey, tokens: PublicKey, amount: bigint, passed: MarketRef[] = []) =>
    call(d.program,
      [read(d.dex), write(place), signs(read(signer)), write(tokens), read(d.mint), write(d.vault), read(TOKEN_PROGRAM),
        ...passed.map((m) => read(m.market))],
      u8(op), u64(amount));
type Pay = (d: DexKeys, place: PublicKey, signer: PublicKey, tokens: PublicKey, amount: bigint) => TransactionInstruction;

export const depositCollateral: Pay = pay(OP.depositCollateral);
/** Core judges a withdrawal by the markets of all positions, so they are passed. */
export const withdrawCollateral = (d: DexKeys, portfolio: PublicKey, p: Portfolio, tokens: PublicKey, amount: bigint) =>
  pay(OP.withdrawCollateral)(d, portfolio, p.owner, tokens, amount, marketsOf(p));
export const depositInsurance: Pay = pay(OP.depositInsurance);
export const withdrawInsurance: Pay = pay(OP.withdrawInsurance);
export const depositBuffer: Pay = pay(OP.depositBuffer);
export const withdrawBuffer: Pay = pay(OP.withdrawBuffer);
/** Amount 0 takes the whole reward pot. */
export const claimReward: Pay = pay(OP.claimReward);

// ---- keepers: anybody may call these ----

const wholePortfolio = (op: number) => (d: DexKeys, portfolio: PublicKey, p: Portfolio) => call(d.program,
  [read(d.dex), write(portfolio), ...marketsOf(p).map((m) => write(m.market))], u8(op));
/** Op 10 settles the whole portfolio at the newest prices. */
export const refresh = wholePortfolio(OP.refresh);
/** Op 12 closes the positions that their owner's money cannot pay for. */
export const closeBroke = wholePortfolio(OP.closeBroke);

export const clearPosition = (program: PublicKey, market: PublicKey, portfolio: PublicKey) =>
  call(program, [write(market), write(portfolio)], u8(OP.clearPosition));
export const claimResolved = (program: PublicKey, market: PublicKey, portfolio: PublicKey, place: number) =>
  call(program, [write(market), write(portfolio)], u8(OP.claimResolved), u8(place));

/**
 * Op 15: `taker` takes over up to `contracts` of the loser's position in `market`, and never more than needed. Both
 * portfolios have to be up to date: refresh both before, in the same transaction.
 */
export function takeover(d: DexKeys, a: {
  market: PublicKey; loserKey: PublicKey; loser: Portfolio; takerKey: PublicKey; taker: Portfolio; contracts?: bigint;
}) {
  const markets = ascending(marketsOf(a.loser), marketsOf(a.taker));
  if (!markets.some((m) => m.market.equals(a.market))) throw new Error("takeover: the loser has no position there");
  return call(d.program,
    [read(d.dex), write(a.loserKey), write(a.takerKey), signs(read(a.taker.owner)),
      ...markets.map((m) => write(m.market))],
    u8(OP.takeover), ...markets.map((m) => u64(m.market.equals(a.market) ? a.contracts ?? U64_MAX : 0n)));
}

// ---- trades ----

/** `flag1` and `flag2` mean different things in Op 11 and Op 23. */
const orderLine = (flag1: boolean, flag2: boolean, qty: bigint, price: bigint) =>
  Buffer.concat([u8(flag1 ? 1 : 0), u8(flag2 ? 1 : 0), u64(qty), u64(price)]);

/** One line for every market that is traded or in which one of the two has a position. */
function orderLines<O extends MarketRef>(a: Portfolio, b: Portfolio, orders: O[], line: (o: O) => Buffer) {
  const byMarket = new Map(orders.map((o) => [o.market.toBase58(), o]));
  if (byMarket.size !== orders.length) throw new Error("trade: two orders in one market");
  const markets = ascending(orders, marketsOf(a), marketsOf(b));
  const lines = markets.map((m) => {
    const o = byMarket.get(m.market.toBase58());
    return o ? line(o) : orderLine(false, false, 0n, 0n);
  });
  return { markets: markets.map((m) => write(m.market)), lines };
}

/** Price 0 is the mark. */
export interface SignedOrder extends MarketRef {
  qty: bigint; price: bigint; buyerOnlyReduces?: boolean; sellerOnlyReduces?: boolean;
}
export function trade(d: DexKeys, a: {
  buyerKey: PublicKey; buyer: Portfolio; sellerKey: PublicKey; seller: Portfolio; orders: SignedOrder[];
}) {
  const { markets, lines } = orderLines(a.buyer, a.seller, a.orders,
    (o) => orderLine(!!o.buyerOnlyReduces, !!o.sellerOnlyReduces, o.qty, o.price));
  return call(d.program,
    [read(d.dex), write(a.buyerKey), write(a.sellerKey), signs(read(a.buyer.owner)), signs(read(a.seller.owner)),
      ...markets],
    u8(OP.trade), ...lines);
}

/** A limit price is required. Who accepts any price says so with an extreme number. */
export interface MatcherOrder extends MarketRef { takerBuys: boolean; maxQty: bigint; limit: bigint; onlyReduce?: boolean }
export function tradeWithMatcher(d: DexKeys, a: {
  takerKey: PublicKey; taker: Portfolio; makerKey: PublicKey; maker: Portfolio; matcherProgram: PublicKey;
  orders: MatcherOrder[];
}) {
  if (a.orders.some((o) => o.limit === 0n)) throw new Error("tradeWithMatcher: every order needs a limit price");
  const { markets, lines } = orderLines(a.taker, a.maker, a.orders,
    (o) => orderLine(!!o.onlyReduce, o.takerBuys, o.maxQty, o.limit));
  return call(d.program,
    [read(d.dex), write(a.takerKey), signs(read(a.taker.owner)), write(a.makerKey), read(a.matcherProgram),
      write(a.maker.matcherCtx), read(INSTRUCTIONS_SYSVAR), ...markets],
    u8(OP.tradeWithMatcher), ...lines);
}
