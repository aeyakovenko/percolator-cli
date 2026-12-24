import { test } from "node:test";
import assert from "node:assert/strict";
import { Connection, Keypair, SystemProgram } from "@solana/web3.js";
import { attempt, readAll, refusal } from "../../src/next/chain.js";
import { MARKET_SIZE, PORTFOLIO_SIZE } from "../../src/next/records.js";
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
