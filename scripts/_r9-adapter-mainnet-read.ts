/** MAINNET READ ONLY (nothing is built or sent): the live oracle adapter and reward module against candidate ELFs.
 *  usage: _r9-adapter-mainnet-read.ts <manifest> <new adapter ELF> <new reward ELF>
 *  Prints, per program: code space, on-chain hash, whether the new ELF fits; every adapter cfg (feed type, flags,
 *  maxFeedAge, maxConfBps, EWMA fields, size) and the live Pyth conf against the cfg's bound (how far the ceiling
 *  rounding of efb6525 is from flipping a crank); every reward cfg's token accounts (owner program + length). */
import { PublicKey } from "@solana/web3.js";
import * as crypto from "crypto";
import * as fs from "fs";
import { parseAdapterConfig, parseRewardCfg, parsePriceUpdateV2, accountKind, maskSecrets } from "../src/lean/index.js";
import { HOME, U, makeConn, programCodeHash } from "./_lean-lib.js";

const MANI = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const conn = makeConn(`https://mainnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").replace(/\s/g, "")}`);
const say = (l: string) => console.log(maskSecrets(l));
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

async function program(name: string, id: PublicKey, liveLen: number, liveSha: string, newElf: string) {
  const nb = fs.readFileSync(newElf), h = (await programCodeHash(conn, id, liveLen))!;
  const pd = await conn.getAccountInfo(new PublicKey((await conn.getAccountInfo(id))!.data.subarray(4, 36)));
  say(`${name} ${id.toBase58()}: code space ${h.codeLen} B, sha256(first ${liveLen} B) ${h.sha256} ${h.sha256 === liveSha ? "== the manifest's live build" : "!= THE MANIFEST"}, rest zero ${h.restZero}, upgrade authority ${h.authority}, last deploy slot ${Buffer.from(pd!.data).readBigUInt64LE(4)}`);
  say(`  new ELF ${newElf.replace(/^.*build-tree\//, "")}: ${nb.length} B sha256 ${sha(nb)} -> ${nb.length <= h.codeLen ? `FITS (${h.codeLen - nb.length} B spare): no extend` : `DOES NOT FIT: extend by >= ${nb.length - h.codeLen} B (CLI minimum 10240) first`}`);
}

(async () => {
  const slot = await conn.getSlot("confirmed");
  say(`mainnet read only @slot ${slot}`);
  const ADP = new PublicKey(MANI.oracleAdapter), RM = new PublicKey(MANI.rewardModule);
  await program("oracle_adapter", ADP, MANI.programs.oracle_adapter.len, MANI.programs.oracle_adapter.sha256, process.argv[3]);
  await program("reward_module", RM, MANI.programs.reward_module.len, MANI.programs.reward_module.sha256, process.argv[4]);

  const live = new Map<string, string>(Object.entries<any>(MANI.markets).map(([s, e]) => [e.adapterCfg, s]));
  const adp = await conn.getProgramAccounts(ADP, { commitment: "confirmed" });
  say(`\naccounts owned by the adapter: ${adp.length}`);
  for (const a of adp) {
    const d = Buffer.from(a.account.data);
    if (accountKind(d) !== "adapterCfg") { say(`  ${a.pubkey.toBase58()}: ${d.length} B, magic ${d.subarray(0, 4).toString("hex")} (not an adapter cfg)`); continue; }
    const c = parseAdapterConfig(d) as any;
    let conf = "";
    try {
      const f = await conn.getAccountInfo(c.feed);
      if (f && c.feedType === 1) { const p = parsePriceUpdateV2(Buffer.from(f.data)) as any; const bound: bigint = (BigInt(p.priceE6) * BigInt(c.maxConfBps)) / 10_000n; const div: bigint = p.expo < -6 ? 10n ** BigInt(-p.expo - 6) : 1n;
        conf = `; Pyth account now: price ${p.price} conf ${p.conf} expo ${p.expo} -> priceE6 ${p.priceE6}, conf floor ${p.confE6} / ceil ${p.conf / div + (p.conf % div ? 1n : 0n)} E6 against the bound floor(price * maxConfBps / 1e4) = ${bound} (conf is ${(Number(p.confE6 * 1_000_000n / p.priceE6) / 100).toFixed(2)} bps of the price)`; }
    } catch (e) { conf = `; feed unreadable (${String((e as Error).message).slice(0, 60)})`; }
    say(`  cfg ${a.pubkey.toBase58()}${live.has(a.pubkey.toBase58()) ? ` [LIVE ${live.get(a.pubkey.toBase58())}]` : ""}: ${d.length} B, feedType ${c.feedType}, flags byte ${d[7]} (hasQuote ${c.hasQuote}, hybridAH ${c.hybridAfterHours}), maxFeedAge ${c.maxFeedAge}, maxConfBps ${c.maxConfBps}, fundingBpsPerStep ${c.fundingBpsPerStep}, ewmaAlphaBps ${c.ewmaAlphaBps}, ewmaPrice ${c.ewmaPrice}, ewmaMaxDevBps ${c.ewmaMaxDevBps} -> ${c.ewmaAlphaBps === 0n && !c.hybridAfterHours ? "PASS-THROUGH (the EWMA blend / maxDev code is never entered)" : "USES THE EWMA PATH"}${conf}`);
  }

  const rew = await conn.getProgramAccounts(RM, { commitment: "confirmed" });
  const liveR = new Set<string>(Object.values<any>(MANI.markets).map((e) => e.rewardCfg));
  say(`\nreward cfgs: token accounts (checkInitializedTokAcc of efb6525 only changes accounts longer than 165 B, and runs at InitReward only)`);
  for (const a of rew) {
    const d = Buffer.from(a.account.data); if (accountKind(d) !== "rewardCfg") continue;
    const c = parseRewardCfg(d), ks = [c.quoteVault, c.targetEscrow, c.burnSinkTok, c.targetMint, c.quoteMint], inf = await conn.getMultipleAccountsInfo(ks);
    say(`  cfg ${a.pubkey.toBase58()}${liveR.has(a.pubkey.toBase58()) ? " [LIVE]" : ""}: burnMode ${c.burnMode}; ${["quoteVault", "targetEscrow", "burnSink", "targetMint", "quoteMint"].map((n, i) => `${n} ${inf[i]?.data.length} B owner ${inf[i]?.owner.toBase58().slice(0, 8)}…`).join(", ")}; totalQuoteSpent $${U(c.totalQuoteSpent)}, totalTargetBurned ${c.totalTargetBurned}`);
  }
  process.exit(0);
})().catch((e) => { console.error(maskSecrets(String(e?.stack ?? e))); process.exit(1); });
