/** DEVNET ONLY. ONE permissionless Pyth crank of an old market of the round-6 rehearsal mirror, paid by a STRANGER's key
 *  (the rehearsal's "idle" third party): what anybody can do to restart a market's staleness wait.
 *  R6_MANIFEST=<mirror funded manifest> R6_KEY_DIR=<its keys> npx tsx scripts/_r6-devnet-crank.ts <SYM> */
import { PublicKey, SystemProgram } from "@solana/web3.js";
import * as fs from "fs";
import { assertDevnet, maskSecrets } from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, readManifest, sendTx } from "./_r4-eth-lib.js";
import { pythCranker, keypairFile } from "./_r5-lib.js";
(async () => {
  const mani = readManifest(process.env.R6_MANIFEST!), s = process.argv[2];
  if (!String(mani.cluster).startsWith("devnet")) throw new Error("not a devnet manifest");
  const conn = makeConn(process.env.SOLANA_RPC_URL ?? `https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`);
  await assertDevnet(conn);
  const stranger = keypairFile(`${process.env.R6_KEY_DIR}/r6-third-idle.json`, false).kp, funder = loadKp(`${HOME}/.config/solana/id.json`);
  if ((await conn.getBalance(stranger.publicKey)) < 100_000_000) await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: stranger.publicKey, lamports: 300_000_000 })]);
  const e = mani.pythOracle.markets[s];
  const cr = pythCranker(conn, stranger, { adapter: new PublicKey(mani.oracleAdapter), adapterCfg: new PublicKey(mani.markets[s].adapterCfg), percolator: new PublicKey(mani.percolator), market: new PublicKey(mani.markets[s].market), feedId: e.feedId, symbol: mani.markets[s].spotSymbol ?? s.replace(/0$/, ""), shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: "str", log: () => undefined });
  const c = await cr.crank();
  console.log(`stranger ${stranger.publicKey.toBase58()} cranked ${s}: mark $${U(c.market.markPrice)}, lastOracleSlot ${c.market.lastOracleSlot} (${c.sig})`);
  process.exit(0);
})().catch((e) => { console.error("ERR", maskSecrets(String((e as Error)?.message ?? e)).slice(0, 500)); process.exit(1); });
