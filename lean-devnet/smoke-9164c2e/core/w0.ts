/** DEVNET ONLY. Add-on to smoke.ts: Op 14 rewrites the whole word 0 of the Market (magic u32 @0, status u8 @4, pad @5,
 *  maxFrontBps u16 @6). smoke.ts used maxFrontBps 0, so bytes 5..7 were zero before and after. Here: a market with
 *  maxFrontBps 5000 (live rounds use 5000), stale -> Op 14 -> the byte diff must be exactly byte 4 and maxFrontBps must
 *  still read 5000; then Resolve (empty market) + CloseAccount to get the rent back. Same env as smoke.ts. */
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { createMint } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../../src/lean/index.js";
import { loadKp, makeConn, sendTx, sendNoPreflight, acct, sleep } from "../../../scripts/_lean-lib.js";

const LABEL = process.env.SMOKE_LABEL!, P = new PublicKey(process.env.SMOKE_CORE!), FUNDER = process.env.SMOKE_FUNDER!, OUT = process.env.SMOKE_OUT!;
if (/\/\.config\/solana\/id\.json$/.test(FUNDER)) throw new Error("refusing ~/.config/solana/id.json");
const funder = loadKp(FUNDER), O = funder.publicKey, conn = makeConn(process.env.SOLANA_RPC_URL!);
const rows: any[] = []; let fail = 0;
const row = (id: string, ok: boolean, what: string, actual: string, sig?: string) => { if (!ok) fail++; rows.push({ id, ok, what, actual, sig: sig ?? null }); console.log(`${ok ? "PASS" : "FAIL"} ${id}: ${what} | ${actual}${sig ? ` | ${sig}` : ""}`); };
const diff = (a: Buffer, b: Buffer) => { const d: number[] = []; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d.push(i); return d.join(",") || "none"; };
(async () => {
  await L.assertCluster(conn, "devnet");
  const E6 = 1_000_000n, STALE = 10n;
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const dexKp = Keypair.generate(), DEX = dexKp.publicKey, mkKp = Keypair.generate(), MK = mkKp.publicKey, oracle = Keypair.generate();
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: DEX, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: P }), L.initDex(P, { dex: DEX, admin: O, mint, decimals: 6 })], [dexKp]);
  const params: L.MarketParams = { initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: 0n, maxMoveBps: 20n, maxOi: 1_000_000n * E6, maxStaleness: STALE, minMm: E6, maxFrontBps: 5000n };
  const s0 = await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: MK, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: P }), L.createMarket(P, { dex: DEX, market: MK, mint, oracleAuth: oracle.publicKey, params })], [mkKp]);
  const b0 = (await acct(conn, MK))!;
  row("X0.create", L.parseMarket(b0).maxFrontBps === 5000n && b0.readUInt16LE(6) === 5000, `market ${MK.toBase58()} maxFrontBps 5000 (word 0 = ${b0.subarray(0, 8).toString("hex")})`, `maxFrontBps ${L.parseMarket(b0).maxFrontBps}`, s0);
  const last = L.parseMarket(b0).lastOracleSlot;
  while (BigInt(await conn.getSlot("confirmed")) - last <= STALE + 2n) await sleep(1000);
  const r = await sendNoPreflight(conn, funder, [new (await import("@solana/web3.js")).TransactionInstruction({ programId: P, keys: [{ pubkey: MK, isWritable: true, isSigner: false }], data: Buffer.from([14]) })]);
  const b1 = (await acct(conn, MK))!, m1 = L.parseMarket(b1);
  row("X1.start", r.ok && m1.status === 1, "Op 14 on the stale maxFrontBps-5000 market", `${r.ok ? "OK" : r.err}, status ${m1.status}`, r.sig);
  row("X1.frame", diff(b0, b1) === "4" && m1.maxFrontBps === 5000n && b1.readUInt32LE(0) === L.MAGIC.MARKET, "byte diff == 4 only; maxFrontBps (bytes 6..7) still 5000; magic intact", `diff ${diff(b0, b1)}; word 0 ${b0.subarray(0, 8).toString("hex")} -> ${b1.subarray(0, 8).toString("hex")}; maxFrontBps ${m1.maxFrontBps}`);
  const s2 = await sendTx(conn, funder, [L.resolveMarket(P, { dex: DEX, market: MK })]);
  const s3 = await sendTx(conn, funder, [L.closeAccount(P, { account: MK, authority: O, destination: O })]);
  row("X2.cleanup", !(await conn.getAccountInfo(MK, "confirmed")), "Resolve (empty) + CloseAccount: market rent back", "market account gone", `${s2} ${s3}`);
  fs.writeFileSync(`${OUT}/rows-w0-${LABEL}.json`, JSON.stringify(rows, null, 1) + "\n");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log(`ABORT: ${L.maskSecrets(String(e?.stack ?? e))}`); process.exit(2); });
