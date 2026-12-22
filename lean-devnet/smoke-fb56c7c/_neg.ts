/** DEVNET ONLY, simulation only (nothing lands). Every single-fault variant of one instruction: each account repeated as every other one,
 *  replaced by an unused key or by a system account, without its signer / writable flag, the account list cut short, the data cut short.
 *  Writes neg-<label>.json: id -> outcome + CU of the program under test. */
import { Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction, ComputeBudgetProgram, type AccountMeta } from "@solana/web3.js";
import * as fs from "fs";
import { LABEL, OUT, O, conn, outcome, sleep } from "./_h.js";
const all: Record<string, { tag: string; ix: number | null; cu: number | null }> = {};
const stranger = Keypair.fromSeed(Buffer.alloc(32, 7)).publicKey;
export async function neg(op: string, pre: TransactionInstruction[], base: TransactionInstruction): Promise<number> {
  const n = base.keys.length, v: [string, AccountMeta[], Buffer][] = [["base", base.keys, base.data]];
  const swap = (i: number, m: Partial<AccountMeta>) => base.keys.map((k, x) => (x === i ? { ...k, ...m } : k));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) if (i !== j) v.push([`acc${i}=acc${j}`, swap(i, { pubkey: base.keys[j].pubkey }), base.data]);
    v.push([`acc${i}=unused`, swap(i, { pubkey: stranger }), base.data], [`acc${i}=system`, swap(i, { pubkey: O }), base.data]);
    if (base.keys[i].isSigner) v.push([`acc${i}-unsigned`, swap(i, { isSigner: false }), base.data]);
    if (base.keys[i].isWritable) v.push([`acc${i}-readonly`, swap(i, { isWritable: false }), base.data]);
    v.push([`first${i}`, base.keys.slice(0, i), base.data]);
  }
  v.push(["extra-dup", [...base.keys, base.keys[0]], base.data]);
  for (let l = 0; l < base.data.length; l++) v.push([`data${l}`, base.keys, Buffer.from(base.data.subarray(0, l))]);
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  let next = 0;
  const work = async () => { while (next < v.length) {
    const [id, keys, data] = v[next++];
    const msg = new TransactionMessage({ payerKey: O, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ...pre,
      new TransactionInstruction({ programId: base.programId, keys, data })] }).compileToV0Message();
    for (let t = 0; ; t++) try {
      const r = (await conn.simulateTransaction(new VersionedTransaction(msg), { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" })).value;
      const o = outcome(r.err ? JSON.stringify(r.err) : null);
      const own = (r.logs ?? []).filter((l) => l.startsWith(`Program ${base.programId.toBase58()} consumed `)).pop();
      all[`${op}.${id}`] = { ...o, cu: own ? Number(own.split(" ")[3]) : null }; break;
    } catch (e) { if (t >= 6) { all[`${op}.${id}`] = { tag: "RPC-ERROR", ix: null, cu: null }; break; } await sleep(500 * 2 ** t); }
  } };
  await Promise.all(Array.from({ length: 6 }, work));
  fs.writeFileSync(`${OUT}/neg-${LABEL}.json`, JSON.stringify(all, null, 0).replace(/\},/g, "},\n") + "\n");
  return v.length;
}
