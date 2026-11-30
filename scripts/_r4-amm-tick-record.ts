/** READ-ONLY tick recorder (no chain access): records, with millisecond receipt times,
 *    pyth   the Hermes price STREAM for BTC + ETH (what the fast feed keeper consumes),
 *    cbws   Coinbase Exchange websocket ticker (best bid/ask mid: what an informed taker sees first),
 *    cb/kr  the Coinbase / Kraken REST tickers the keeper cross-checks against (polled every REST_MS, default 2000)
 *  as JSON lines { t, src, sym, p, ts?, conf? } into OUT (default ./ticks.jsonl). Stops after MINUTES (default 45).
 *  The file feeds scripts/_r4-amm-replay.ts (offline write-rate / gap replay) and the devnet latency-arb replay.
 *  Env: OUT, MINUTES, REST_MS, PYTH_KEY_FILE (default ~/.pyth; sent as a Bearer header, never printed), HERMES_URL. */
import * as fs from "fs";
import { HermesStream, PYTH_FEED_IDS, coinbaseSource, krakenSource, maskSecrets } from "../src/lean/index.js";

const HOME = process.env.HOME!;
const OUT = process.env.OUT ?? "ticks.jsonl";
const MINUTES = Number(process.env.MINUTES ?? 45), REST_MS = Number(process.env.REST_MS ?? 2000);
const SYMS = ["BTC", "ETH"];
const out = fs.createWriteStream(OUT, { flags: "a" });
const counts: Record<string, number> = {};
const rec = (o: { t: number; src: string; sym: string; p: number; ts?: number | null; conf?: number }) => { counts[`${o.src}:${o.sym}`] = (counts[`${o.src}:${o.sym}`] ?? 0) + 1; out.write(JSON.stringify(o) + "\n"); };
const log = (l: string) => console.log(`${new Date().toISOString()} ${maskSecrets(l)}`);

let key: string | undefined;
try { key = fs.readFileSync(process.env.PYTH_KEY_FILE ?? `${HOME}/.pyth`, "utf8").replace(/\s/g, "") || undefined; } catch { key = undefined; }
const symOf = new Map(SYMS.map((s) => [PYTH_FEED_IDS[s], s]));
const stream = new HermesStream({ feedIds: SYMS.map((s) => PYTH_FEED_IDS[s]), apiKey: key, url: process.env.HERMES_URL, log });
stream.onTick((t) => rec({ t: t.recvMs, src: "pyth", sym: symOf.get(t.feedId)!, p: Number(t.priceE6) / 1e6, ts: t.publishTime * 1000, conf: Number(t.confE6) / 1e6 }));
stream.start();

// Coinbase websocket ticker (public): the fastest view of the venue an informed taker would use
let ws: WebSocket | null = null, wsDrops = 0, stopping = false;
function connectWs() {
  if (stopping) return;
  ws = new WebSocket("wss://ws-feed.exchange.coinbase.com");
  ws.onopen = () => ws!.send(JSON.stringify({ type: "subscribe", product_ids: SYMS.map((s) => `${s}-USD`), channels: ["ticker"] }));
  ws.onmessage = (ev) => {
    try {
      const j = JSON.parse(String(ev.data));
      if (j.type !== "ticker") return;
      const bid = Number(j.best_bid), ask = Number(j.best_ask);
      if (!(bid > 0 && ask >= bid)) return;
      rec({ t: Date.now(), src: "cbws", sym: String(j.product_id).split("-")[0], p: (bid + ask) / 2, ts: Date.parse(j.time) });
    } catch { /* ignore */ }
  };
  ws.onclose = () => { if (!stopping) { wsDrops++; setTimeout(connectWs, 1000); } };
  ws.onerror = () => { try { ws?.close(); } catch { /* */ } };
}
connectWs();

const rest = SYMS.flatMap((s) => [{ sym: s, src: "cb", x: coinbaseSource({ symbol: s }) }, { sym: s, src: "kr", x: krakenSource({ symbol: s }) }]);
const poll = setInterval(() => { for (const r of rest) void r.x.read(Date.now()).then((v) => { if (v) rec({ t: v.fetchedMs, src: r.src, sym: r.sym, p: v.price, ts: v.tsMs }); }); }, REST_MS);
const stat = setInterval(() => log(`recorded ${JSON.stringify(counts)}; stream ${JSON.stringify(stream.stats)}; cbws drops ${wsDrops}`), 60_000);
const end = () => { if (stopping) return; stopping = true; clearInterval(poll); clearInterval(stat); stream.stop(); try { ws?.close(); } catch { /* */ } out.end(() => { log(`done: ${JSON.stringify(counts)}; stream ${JSON.stringify(stream.stats)}; cbws drops ${wsDrops} -> ${OUT}`); process.exit(0); }); };
setTimeout(end, MINUTES * 60_000);
process.on("SIGINT", end); process.on("SIGTERM", end);
log(`recording BTC+ETH ticks for ${MINUTES} min -> ${OUT}`);
