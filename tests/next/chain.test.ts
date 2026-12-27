import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Connection, Keypair, SystemProgram, type VersionedTransaction } from "@solana/web3.js";
import { attempt, connect, readAll, refusal } from "../../src/next/chain.js";
import { LEG, MARKET_SIZE, PORTFOLIO, PORTFOLIO_SIZE, sizeOf } from "../../src/next/records.js";
import { key } from "./world.js";

const account = (magic: string, size: number, owner = key(50)) =>
  ({ owner, data: Buffer.concat([Buffer.from(magic), Buffer.alloc(size - 4)]), lamports: 1, executable: false });

test("a closed account, a foreign one and one of another kind are left out", async () => {
  const given = [account("MKTP", MARKET_SIZE), null, account("PFLO", PORTFOLIO_SIZE), account("PFLO", PORTFOLIO_SIZE, key(51)),
    account("PDEX", MARKET_SIZE)];
  const conn = { getMultipleAccountsInfoAndContext: async () => ({ context: { slot: 7 }, value: given }) } as unknown as Connection;
  const seen = await readAll(conn, key(50), [1, 2, 3, 4, 5].map(key));
  assert.deepEqual([seen.slot, [...seen.markets.keys()], seen.portfolios.map((p) => p.key.toBase58())],
    [7n, [key(1).toBase58()], [key(3).toBase58()]]);
});

test("it reads at most 100 accounts at a time and keeps them apart", async () => {
  const sizes: number[] = [];
  const conn = { getMultipleAccountsInfoAndContext: async (ks: unknown[]) => {
    sizes.push(ks.length);
    return { context: { slot: sizes.length }, value: ks.map(() => account("PFLO", PORTFOLIO_SIZE)) };
  } } as unknown as Connection;
  const keys = Array.from({ length: 150 }, () => Keypair.generate().publicKey);
  const seen = await readAll(conn, key(50), keys);
  assert.deepEqual([sizes, seen.slot], [[100, 50], 2n]);
  assert.deepEqual(seen.portfolios.map((p) => p.key), keys);
});

test("nothing is sent that the simulation refuses, nor in a dry run", async () => {
  let sent = 0;
  const conn = (err: unknown) => ({
    getLatestBlockhashAndContext: async () => ({ context: { slot: 5 }, value: { blockhash: key(1).toBase58(), lastValidBlockHeight: 9 } }),
    simulateTransaction: async () => ({ value: { err, unitsConsumed: 100 } }),
    sendTransaction: async () => { sent++; return "sig"; },
    confirmTransaction: async () => ({ context: { slot: 6 }, value: { err: null } }),
  }) as unknown as Connection;
  const payer = Keypair.generate();
  const steps = [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: key(2), lamports: 1 })];
  const refused = { InstructionError: [1, { Custom: 116 }] };
  assert.deepEqual(await attempt(conn(refused), payer, steps, { live: true }), { kind: "refused", ...refusal(refused) });
  assert.deepEqual(await attempt(conn(null), payer, steps, { live: false }), { kind: "would work" });
  assert.equal(sent, 0);
  assert.deepEqual(await attempt(conn(null), payer, steps, { live: true }), { kind: "sent", signature: "sig", slot: 6 });
  assert.equal(sent, 1);
  assert.deepEqual([refusal(refused).refused, refusal("BlockhashNotFound").refused], [116, -1]);
});

for (const end of ["confirmed", "expired"]) test(`the same transaction is sent again until it is ${end}, then no more`, async () => {
  const sent: string[] = [];
  const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const conn = {
    getLatestBlockhashAndContext: async () => ({ context: { slot: 5 }, value: { blockhash: key(1).toBase58(), lastValidBlockHeight: 9 } }),
    simulateTransaction: async () => ({ value: { err: null, unitsConsumed: 100 } }),
    sendTransaction: async (tx: VersionedTransaction) => {
      sent.push(Buffer.from(tx.serialize()).toString("hex"));
      if (sent.length === 2) throw new Error("the network is away"); // a failed repeat changes nothing
      return "sig";
    },
    confirmTransaction: async () => {
      while (sent.length < 4) await pause(1);
      if (end === "expired") throw new Error("block height exceeded");
      return { context: { slot: 6 }, value: { err: null } };
    },
  } as unknown as Connection;
  const payer = Keypair.generate();
  const step = SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: key(2), lamports: 1 });
  const going = attempt(conn, payer, [step], { live: true, resendMs: 2 });
  if (end === "expired") await assert.rejects(going, /block height exceeded/);
  else assert.deepEqual(await going, { kind: "sent", signature: "sig", slot: 6 });
  const n = sent.length;
  await pause(20);
  assert.deepEqual([sent.length, new Set(sent).size], [n, 1]);
});

test("a request that the RPC never answers ends", async () => {
  const server = createServer(() => {});
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  try {
    await assert.rejects(connect(`http://127.0.0.1:${port}`, 200).getSlot(), /timeout|abort/i);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("a market opened since the last search is read when a portfolio names it, and one that is gone stops nobody else", async () => {
  const holder = (market: number) => {
    const a = account("PFLO", PORTFOLIO_SIZE), at = sizeOf(PORTFOLIO);
    a.data.writeUInt8(1, at + LEG.active[1]);
    key(market).toBuffer().copy(a.data, at + LEG.market[1]);
    return a;
  };
  const chain = new Map([[1, account("MKTP", MARKET_SIZE)], [2, account("MKTP", MARKET_SIZE)],
    [3, holder(1)], [4, holder(2)], [5, holder(2)], [6, holder(7)]].map(([n, a]) => [key(n as number).toBase58(), a]));
  const asked: [string[], number | undefined][] = [];
  const conn = { getMultipleAccountsInfoAndContext: async (ks: { toBase58(): string }[], o: { minContextSlot?: number }) => {
    asked.push([ks.map((k) => k.toBase58()), o.minContextSlot]);
    return { context: { slot: 7 + asked.length }, value: ks.map((k) => chain.get(k.toBase58()) ?? null) };
  } } as unknown as Connection;
  const names = (...ns: number[]) => ns.map((n) => key(n).toBase58());
  const seen = await readAll(conn, key(50), [1, 3, 4, 5, 6].map(key), 3);
  assert.deepEqual(asked, [[names(1, 3, 4, 5, 6), 3], [names(2, 7), 8]]);
  assert.deepEqual([[...seen.markets.keys()], seen.portfolios.map((p) => p.key.toBase58())], [names(1, 2), names(3, 4, 5)]);
});
