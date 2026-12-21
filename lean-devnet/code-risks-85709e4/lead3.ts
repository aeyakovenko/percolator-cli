/** DEVNET ONLY. CODE-RISKS-85709e4 lead 3: InsuranceModule Op 2 reads minPayout only when ix.len == 17
 *  (InsuranceModule.lean:682 @85709e4). Frozen 85709e4 core + insurance module on fresh ids (deploy.sh).
 *  One market whose insuranceAuth = the module pool PDA (cooldown 0, delay 0), alice deposits $10, then:
 *    W1  17-byte Withdraw [2, burn, minPayout = 2^63]          -> 515 minPayoutNotMet expected
 *    W2  the SAME bytes + 1 trailing zero byte (18 B)          -> lands, guard silently skipped (payout < minPayout)
 *  Env: CR_CORE, CR_INS, CR_FUNDER, CR_OUT, SOLANA_RPC_URL. */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { createMint, createAccount, mintTo } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { insInitPool, insDeposit, insWithdraw, deriveInsPool } from "../../src/lean/insurance-module.js";
import { loadKp, makeConn, sendTx, sendNoPreflight, acct, U } from "../../scripts/_lean-lib.js";

const P = new PublicKey(process.env.CR_CORE!), INSM = new PublicKey(process.env.CR_INS!), funder = loadKp(process.env.CR_FUNDER!), O = funder.publicKey, OUT = process.env.CR_OUT!;
const conn = makeConn(process.env.SOLANA_RPC_URL!), E6 = 1_000_000n;
const rows: any[] = []; const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${L.maskSecrets(l)}`);
let pass = 0, fail = 0;
function row(id: string, ok: boolean, what: string, expect: string, actual: string, sig?: string) { ok ? pass++ : fail++; rows.push({ id, ok, what, expect, actual, sig: sig ?? null }); fs.writeFileSync(`${OUT}/rows-lead3.json`, JSON.stringify(rows, null, 1) + "\n"); say(`${ok ? "PASS" : "FAIL"} ${id}: ${what} | expect ${expect} | actual ${actual}${sig ? ` | ${sig}` : ""}`); }
function tagOf(err: string | null) { if (!err) return "OK"; const ie = JSON.parse(err)?.InstructionError; if (!ie) return err; const v = ie[1]; return (typeof v === "string" ? v : "Custom" in v ? `Custom:${v.Custom}` : JSON.stringify(v)) + ` (ix#${ie[0]})`; }

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`LEAD3 core ${P.toBase58()} ins ${INSM.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL)`);
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const alice = Keypair.generate(), orc = Keypair.generate(), bufK = Keypair.generate();
  await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: alice.publicKey, lamports: 20_000_000 })]);
  const aTok = await createAccount(conn, funder, mint, alice.publicKey, Keypair.generate(), { commitment: "confirmed" });
  await mintTo(conn, funder, mint, aTok, funder, 100n * E6, [], { commitment: "confirmed" });
  const dk = Keypair.generate();
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: dk.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: P }),
    L.initDex(P, { dex: dk.publicKey, admin: O, mint, decimals: 6 })], [dk]);
  const DEX = dk.publicKey, VA: L.VaultAccounts = { dex: DEX, mint, vault: L.deriveDexVault(P, DEX)[0] };
  const mk = Keypair.generate(), MK = mk.publicKey, [POOL] = deriveInsPool(INSM, MK, 0n, 0n, 0);
  const params: L.MarketParams = { initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: 0n, maxMoveBps: 30n, maxOi: 1_000_000n * E6, maxStaleness: 150n, minMm: E6,
    insuranceAuth: POOL, bufferAuth: bufK.publicKey, maxFrontBps: 5000n };
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: MK, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: P }),
    L.createMarket(P, { dex: DEX, market: MK, mint, oracleAuth: orc.publicKey, params })], [mk]);
  say(`init pool: ${await sendTx(conn, funder, [insInitPool(INSM, { payer: O, market: MK, dex: DEX, quoteMint: mint, percolatorProgram: P, cooldownSlots: 0n })])}`);
  const base = { market: MK, owner: alice.publicKey, percolatorProgram: P, poolCooldownSlots: 0n };
  const rk = Keypair.generate(), RSIZE = 136;
  say(`alice deposits $10: ${await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rk.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(RSIZE), space: RSIZE, programId: INSM }),
    insDeposit(INSM, VA, { ...base, receipt: rk.publicKey, sourceToken: aTok, amount: 10n * E6, receiptSigner: true })], [rk, alice])}`);
  const shares = (await acct(conn, rk.publicKey))!.readBigUInt64LE(8);
  const bal = async () => BigInt((await conn.getTokenAccountBalance(aTok)).value.amount);
  const HUGE = 1n << 63n, burn = shares / 2n;
  const w17 = insWithdraw(INSM, VA, { ...base, receipt: rk.publicKey, destToken: aTok, burnShares: burn, minPayout: HUGE });
  const w18 = new TransactionInstruction({ programId: w17.programId, keys: w17.keys, data: Buffer.concat([w17.data, Buffer.from([0])]) });
  { const b0 = await bal(); const r = await sendNoPreflight(conn, funder, [w17], [alice]); const t = tagOf(r.err);
    row("W1.len17", t.startsWith("Custom:515"), `17-byte Withdraw burn ${burn} of ${shares} shares, minPayout 2^63`, "Custom:515 minPayoutNotMet", `${t}; alice +${U((await bal()) - b0)}`, r.sig); }
  { const b0 = await bal(); const r = await sendNoPreflight(conn, funder, [w18], [alice]); const t = tagOf(r.err), got = (await bal()) - b0;
    row("W2.len18", t === "OK" && got < HUGE, "the same Withdraw + 1 trailing byte (18 B), minPayout 2^63", "OK although payout < minPayout (guard skipped)", `${t}; alice paid $${U(got)} << minPayout`, r.sig); }
  say(`DONE pass ${pass} fail ${fail}`);
})().catch((e) => { console.error(L.maskSecrets(String(e?.stack ?? e))); process.exit(1); });
