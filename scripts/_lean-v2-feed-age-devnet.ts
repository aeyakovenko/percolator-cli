/** READ-ONLY sampler of the Pyth price accounts a v2 manifest's OracleAmm reads (sends nothing, loads no key).
 *  Every SAMPLE_MS (default 1000) for SAMPLE_MIN minutes (default 15), per symbol of SYMBOLS (default BTC,ETH):
 *  ONE getMultipleAccountsInfo of [price account, Clock sysvar], so the age is
 *      cluster age = Clock.unix_timestamp - publish_time       (what the matcher compares with the ctx's maxFeedAge)
 *      wall age    = this host's clock - publish_time           (what the keeper's trigger sees)
 *  Output: one line per change of publish_time (the age the account had reached when it was replaced) and a summary
 *  (samples, posts seen, max / p50 / p99 of both ages, samples older than LIMIT_S); JSON to SAMPLE_OUT.
 *  Env: LEAN_MANIFEST, LEAN_RPC_URL (default: devnet / mainnet Helius by the manifest's cluster), LIMIT_S (30). */
import { PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import * as fs from "fs";
import { maskSecrets, parsePriceUpdateV2 } from "../src/lean/index.js";
import { HOME, makeConn, readManifest, sleep } from "./_r4-eth-lib.js";

const mani = readManifest(process.env.LEAN_MANIFEST!);
const rpc = process.env.LEAN_RPC_URL ?? `https://${String(mani.cluster).startsWith("devnet") ? "devnet" : "mainnet"}.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
const conn = makeConn(rpc);
const MS = Number(process.env.SAMPLE_MS ?? "1000"), MIN = Number(process.env.SAMPLE_MIN ?? "15"), LIMIT = Number(process.env.LIMIT_S ?? "30");
const SYMS = (process.env.SYMBOLS ?? "BTC,ETH").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
const say = (l: string) => console.log(maskSecrets(l));
const q = (a: number[], p: number) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] : NaN);

(async () => {
  const st = Object.fromEntries(SYMS.map((s) => [s, { feed: new PublicKey(mani.pythOracle.markets[s].priceFeedAccount), cluster: [] as number[], wall: [] as number[], posts: 0, lastPub: -1n, lastAge: 0, atPost: [] as number[], failed: 0 }]));
  const end = Date.now() + MIN * 60_000;
  say(`feed-age sampler: ${SYMS.map((s) => `${s} ${st[s].feed.toBase58()}`).join(", ")}; every ${MS} ms for ${MIN} min; limit ${LIMIT}s (ctx maxFeedAge ${(mani.ammVault?.markets ?? []).map((x: any) => `${x.symbol} ${x.maxFeedAge}s`).join(" / ")})`);
  while (Date.now() < end) {
    const t0 = Date.now();
    await Promise.all(SYMS.map(async (s) => {
      const x = st[s];
      try {
        const [f, c] = await conn.getMultipleAccountsInfo([x.feed, SYSVAR_CLOCK_PUBKEY], "confirmed");
        if (!f || !c) { x.failed++; return; }
        const pub = parsePriceUpdateV2(Buffer.from(f.data)).publishTime, cluster = Number(Buffer.from(c.data).readBigInt64LE(32) - pub), wall = Date.now() / 1000 - Number(pub);
        if (x.lastPub >= 0n && pub !== x.lastPub) { x.posts++; x.atPost.push(x.lastAge); say(`${new Date().toISOString().slice(11, 19)} ${s} new post: the account had reached ${x.lastAge.toFixed(0)}s (cluster clock); now ${cluster}s`); }
        x.lastPub = pub; x.lastAge = cluster; x.cluster.push(cluster); x.wall.push(wall);
      } catch { x.failed++; }
    }));
    await sleep(Math.max(50, MS - (Date.now() - t0)));
  }
  const out: any = { manifest: process.env.LEAN_MANIFEST, sampleMs: MS, minutes: MIN, limitS: LIMIT, symbols: {} };
  for (const s of SYMS) {
    const x = st[s];
    const r = { samples: x.cluster.length, failedReads: x.failed, posts: x.posts, clusterAgeMax: Math.max(...x.cluster), clusterAgeP50: q(x.cluster, 0.5), clusterAgeP99: q(x.cluster, 0.99), wallAgeMax: Number(Math.max(...x.wall).toFixed(1)),
      overLimit: x.cluster.filter((a) => a > LIMIT).length, ageWhenReplacedMax: Math.max(0, ...x.atPost), ageWhenReplacedP50: q(x.atPost, 0.5) };
    out.symbols[s] = r;
    say(`SUMMARY ${s}: ${r.samples} samples (${r.failedReads} failed reads), ${r.posts} posts seen; price-account age by the CLUSTER clock: max ${r.clusterAgeMax}s, median ${r.clusterAgeP50}s, p99 ${r.clusterAgeP99}s; by this host's clock: max ${r.wallAgeMax}s; samples older than ${LIMIT}s: ${r.overLimit}; age when replaced: median ${r.ageWhenReplacedP50}s, max ${r.ageWhenReplacedMax}s`);
  }
  if (process.env.SAMPLE_OUT) fs.writeFileSync(process.env.SAMPLE_OUT, JSON.stringify(out, null, 1) + "\n");
  process.exit(0);
})().catch((e) => { console.error("ERR", maskSecrets(String((e as Error)?.message ?? e)).slice(0, 600)); process.exit(1); });
