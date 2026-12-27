/** Reading a DEX and sending to it. Everything is simulated first: what the program refuses costs no fee. */
import {
  ComputeBudgetProgram, Connection, Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import type { At } from "./keeper.js";
import { MARKET_SIZE, PORTFOLIO_SIZE, isRecord, readMarket, readPortfolio, type Market, type Portfolio } from "./records.js";

const BATCH = 100;

export interface Seen { slot: bigint; markets: Map<string, Market>; portfolios: At<Portfolio>[] }

/** All markets and portfolios of a DEX. Which there are is one question, what they hold another: see `readAll`. */
export async function findAll(conn: Connection, program: PublicKey, dex: PublicKey): Promise<PublicKey[]> {
  const of = (dataSize: number, offset: number) => conn.getProgramAccounts(program, {
    commitment: "confirmed", dataSlice: { offset: 0, length: 0 },
    filters: [{ dataSize }, { memcmp: { offset, bytes: dex.toBase58() } }],
  });
  const [markets, portfolios] = await Promise.all([of(MARKET_SIZE, 16), of(PORTFOLIO_SIZE, 8)]);
  return [...markets, ...portfolios].map((a) => a.pubkey);
}

/**
 * Up to 100 accounts are read at one moment. With more, a portfolio can be newer than its market: simulation tells.
 * Anybody can open a market and a position in it after `keys` were found, so markets that a portfolio names and `keys`
 * lack are read too. A portfolio whose market is still missing is left out: it must not stop the work for all others.
 */
export async function readAll(conn: Connection, program: PublicKey, keys: PublicKey[], minContextSlot?: number): Promise<Seen> {
  const seen: Seen = { slot: 0n, markets: new Map(), portfolios: [] };
  const add = async (wanted: PublicKey[], from?: number) => {
    const batches = Array.from({ length: Math.ceil(wanted.length / BATCH) }, (_, i) => wanted.slice(i * BATCH, (i + 1) * BATCH));
    const answers = await Promise.all(batches.map((b) =>
      caughtUp(() => conn.getMultipleAccountsInfoAndContext(b, { commitment: "confirmed", minContextSlot: from }))));
    answers.forEach(({ context, value }, i) => {
      if (BigInt(context.slot) > seen.slot) seen.slot = BigInt(context.slot);
      value.forEach((a, j) => {
        if (!a?.owner.equals(program)) return; // closed since it was found
        const key = batches[i][j];
        if (isRecord(a.data, MARKET_SIZE, "MKTP")) seen.markets.set(key.toBase58(), readMarket(a.data));
        else if (isRecord(a.data, PORTFOLIO_SIZE, "PFLO")) seen.portfolios.push({ key, value: readPortfolio(a.data) });
      });
    });
  };
  await add(keys, minContextSlot);
  const isKnown = (l: { market: PublicKey }) => seen.markets.has(l.market.toBase58());
  const missing = new Map(seen.portfolios.flatMap(({ value }) => value.legs.filter((l) => !isKnown(l))
    .map((l) => [l.market.toBase58(), l.market] as const)));
  if (missing.size > 0) {
    await add([...missing.values()], Number(seen.slot));
    seen.portfolios = seen.portfolios.filter(({ value }) => value.legs.every(isKnown));
  }
  return seen;
}

/** Asks again while the node that answers is behind the slot that was asked for: behind one address there are many. */
export async function caughtUp<T>(ask: () => Promise<T>, tries = 20, pauseMs = 300): Promise<T> {
  for (let n = 1; ; n++) {
    try { return await ask(); } catch (e) {
      if (n >= tries || !/minimum context slot/i.test(String(e))) throw e;
      await new Promise((done) => setTimeout(done, pauseMs));
    }
  }
}

/** `refused` is the program's own error number, or -1 for any other failure. */
export type Outcome =
  | { kind: "sent"; signature: string; slot: number }
  | { kind: "would work" }
  | { kind: "refused"; refused: number; text: string };

export function refusal(err: unknown): { refused: number; text: string } {
  const text = JSON.stringify(err);
  const custom = /"Custom":(\d+)/.exec(text);
  return { refused: custom ? Number(custom[1]) : -1, text };
}

const MOST_UNITS = 1_400_000;

/** How long one request to the RPC may take. Reading every account of the program is the slowest one. */
const RPC_TIMEOUT_MS = 20_000;

/** A connection whose requests end: one that hangs would otherwise stop the keeper for good. */
export function connect(url: string, timeoutMs = RPC_TIMEOUT_MS): Connection {
  return new Connection(url, {
    commitment: "confirmed",
    fetch: (input, init) => fetch(input as string, { ...(init as RequestInit), signal: AbortSignal.timeout(timeoutMs) }),
  });
}

/** Simulates, and with `live` sends and waits. An error of the network is thrown; then it is unknown whether it landed. */
export async function attempt(conn: Connection, payer: Keypair, steps: TransactionInstruction[], o: {
  live: boolean; signers?: Keypair[]; minContextSlot?: number; resendMs?: number;
}): Promise<Outcome> {
  const { value: block, context } = await conn.getLatestBlockhashAndContext("confirmed");
  const signers = [...new Map([payer, ...(o.signers ?? [])].map((k) => [k.publicKey.toBase58(), k])).values()];
  const built = (units: number) => {
    const tx = new VersionedTransaction(new TransactionMessage({
      payerKey: payer.publicKey, recentBlockhash: block.blockhash,
      instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units }), ...steps],
    }).compileToLegacyMessage());
    tx.sign(signers);
    return tx;
  };
  const minContextSlot = Math.max(context.slot, o.minContextSlot ?? 0);
  const { value: tried } = await caughtUp(() =>
    conn.simulateTransaction(built(MOST_UNITS), { commitment: "confirmed", minContextSlot }));
  if (tried.err) return { kind: "refused", ...refusal(tried.err) };
  if (!o.live) return { kind: "would work" };
  // a fifth more than it took: a transaction that asks for little lands sooner
  const units = Math.min(MOST_UNITS, Math.ceil((tried.unitsConsumed ?? MOST_UNITS) * 1.2) + 1_000);
  const tx = built(units);
  const send = () => conn.sendTransaction(tx, { skipPreflight: true, maxRetries: 5 });
  const signature = await send();
  // The same signed transaction again until it is confirmed or expires: it can land only once, and one that got lost
  // would hold up everything after it.
  const again = setInterval(() => { send().catch(() => {}); }, o.resendMs ?? 2_000);
  const { value: done, context: at } = await conn.confirmTransaction({ signature, ...block }, "confirmed")
    .finally(() => clearInterval(again));
  return done.err ? { kind: "refused", ...refusal(done.err) } : { kind: "sent", signature, slot: at.slot };
}
