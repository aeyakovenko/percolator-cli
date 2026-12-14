/** DEVNET ONLY. r13 gap hunt: print the market fields the realisation rule reads (realizedPool, totalPosPnl, insurance,
 *  insFronted, maxFrontBps, the front capacity) for BTC and ETH of $R9_MANIFEST, plus portfolio legs (state.json names). */
import { PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import { parseMarket, parsePortfolio } from "../src/lean/index.js";
import { makeConn, acct, readManifest } from "./_lean-lib.js";
const mani = readManifest(process.env.R9_MANIFEST!);
if (!String(mani.cluster).startsWith("devnet")) throw new Error("not devnet");
const conn = makeConn(process.env.SOLANA_RPC_URL!);
const U = (x: bigint) => (Number(x) / 1e6).toFixed(6);
(async () => {
  const slot = await conn.getSlot("confirmed");
  for (const s of ["BTC", "ETH"]) {
    const m: any = parseMarket((await acct(conn, new PublicKey(mani.markets[s].market)))!);
    const nav = m.insurance + m.insFronted, cap = (nav * BigInt(m.maxFrontBps)) / 10000n;
    const avail = cap > m.insFronted ? (cap - m.insFronted < m.insurance ? cap - m.insFronted : m.insurance) : 0n;
    console.log(`slot ${slot} ${s} status ${m.status} mark ${m.markPrice} realizedPool ${U(m.realizedPool)} totalPosPnl ${U(m.totalPosPnl)} insurance ${U(m.insurance)} insFronted ${U(m.insFronted)} maxFrontBps ${m.maxFrontBps} frontAvail ${U(avail)} realizable(rPool+avail>=totPnl) ${m.realizedPool + avail >= m.totalPosPnl} buffer ${U(m.buffer)} oiL ${m.oiLong} oiS ${m.oiShort} resolvedNum ${m.resolvedNum} resolvedDen ${m.resolvedDen}`);
  }
  const st = JSON.parse(fs.readFileSync(process.env.UB_OUT + "/state.json", "utf8"));
  for (const a of process.argv.slice(2)) {
    const k = st.acc[a] ?? a;
    const p: any = parsePortfolio((await acct(conn, new PublicKey(k)))!);
    console.log(`pfl ${a} capital ${U(p.capital)} legs ${JSON.stringify(p.legs.filter((l: any) => l.active).map((l: any) => ({ side: l.side, raw: String(l.rawBasis), posPnl: String(l.posPnl) })))}`);
  }
})().then(() => process.exit(0), (e) => { console.error(String(e)); process.exit(1); });
