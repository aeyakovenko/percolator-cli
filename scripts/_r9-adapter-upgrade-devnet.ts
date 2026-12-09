/**
 * DEVNET ONLY. In-place upgrade rehearsal of the oracle adapter (live 2e5f160 build 7efbdbb4 -> efb6525) on a private
 * mirror whose markets are cranked by the PRODUCTION quote keepers of the old client. Only generic helpers are
 * imported (no insurance / vault symbols).
 *
 *   R9_MANIFEST=<devnet manifest> R9_OUT=<evidence dir> npx tsx scripts/_r9-adapter-upgrade-devnet.ts <phase> ...
 *
 *   code                          which ELF the adapter runs, code space, deploy slot
 *   oi <usd>                      open interest for funding: ONE bilateral position of ~usd notional per market
 *                                 between two fresh portfolios of the funder (kept open)
 *   snap <label>                  raw bytes of EVERY account the adapter owns (the adapter cfgs)
 *   diff <a> <b> [identical]      byte diff of two snapshots
 *   upgrade <buffer> <elf> <label>  snapshot, `solana program upgrade <buffer> <adapter id>`, on-chain hash == <elf>,
 *                                 snapshot, byte diff; the switch (slot, label) is appended to adapter-state.json
 *   verify <fromSlot> [keeperLogDir]
 *                                 EVERY transaction on each adapter cfg since fromSlot, from the chain: per adapter
 *                                 build (by the switch slots) landed / failed cranks, slot gaps, and for each landed
 *                                 crank the adapter's ACTUAL UpdateOracle CPI (price, fundSign, fundE6) against the
 *                                 client's adapterCrankStep (the keeper's predictor) replayed on the previous crank;
 *                                 with keeperLogDir also the keeper's own logged prediction per signature
 * No secret is printed: RPC keys are masked, keypairs are only loaded.
 */
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, mintTo } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import bs58 from "bs58";
import {
  assertDevnet, maskSecrets, PORTFOLIO_SIZE, TRADE_MODE, IX, parseMarket, parseAdapterConfig, deriveDexVault,
  initPortfolio, depositCollateral, trade, adapterCrankStep, type VaultAccounts,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, Checks, conservation, programCodeHash, sleep } from "./_lean-lib.js";

const MANI = process.env.R9_MANIFEST!, OUT = process.env.R9_OUT!;
const SOLANA_CLI = process.env.SOLANA_CLI ?? `${HOME}/.local/agave-latest/bin/solana`;
/** R9_ADP_ELFS="name=path,name=path": the adapter builds this run knows by hash */
const ELFS = (process.env.R9_ADP_ELFS ?? "2e5f160 (live)=/home/ubuntu/build-tree/2bb0aa2/percolator-lean/build/oracle_adapter.so,efb6525 (new)=/home/ubuntu/build-tree/efb6525/percolator-lean/build/oracle_adapter.so")
  .split(",").map((s) => { const i = s.indexOf("="), b = fs.readFileSync(s.slice(i + 1)); return { name: s.slice(0, i), len: b.length, sha256: crypto.createHash("sha256").update(b).digest("hex") }; });
const [PHASE, A1, A2, A3] = process.argv.slice(2);
const mani = readManifest(MANI);
if (!String(mani.cluster).startsWith("devnet")) throw new Error(`${MANI} is not a devnet manifest`);
const rpcUrl = `https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").replace(/\s/g, "")}`;
const KEY = `${HOME}/.config/solana/id.json`;
const conn = makeConn(rpcUrl), funder = loadKp(KEY), O = funder.publicKey;
const P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc), VAULT = deriveDexVault(P, DEX)[0];
const say = (l: string) => console.log(maskSecrets(l));
const ck = new Checks();
fs.mkdirSync(OUT, { recursive: true });
const j = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v instanceof PublicKey ? v.toBase58() : v), 1) + "\n";
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
const SF = `${OUT}/adapter-state.json`;
const readS = (): any => (fs.existsSync(SF) ? JSON.parse(fs.readFileSync(SF, "utf8")) : { switches: [], oi: {} });
const writeS = (s: any) => fs.writeFileSync(SF, j(s));

async function code(): Promise<string> {
  for (const e of ELFS) { const h = await programCodeHash(conn, ADP, e.len); if (h && h.sha256 === e.sha256 && h.restZero) return `${e.name} ${e.sha256.slice(0, 8)}`; }
  return "UNKNOWN CODE";
}
async function deploySlot() { const pd = await conn.getAccountInfo(new PublicKey((await conn.getAccountInfo(ADP))!.data.subarray(4, 36))); return Buffer.from(pd!.data).readBigUInt64LE(4); }
async function codeLine() {
  const c = await code(), h = (await programCodeHash(conn, ADP, ELFS[0].len))!;
  say(`  oracle_adapter ${ADP.toBase58()} runs ${c}; code space ${h.codeLen} B, last deploy slot ${await deploySlot()}, upgrade authority ${h.authority}`);
  return c;
}

type Snap = { label: string; slot: number; code: string; accounts: Record<string, { owner: string; lamports: number; data: string; parsed?: unknown }> };
async function snap(label: string): Promise<Snap> {
  const r = await conn.getProgramAccounts(ADP, { commitment: "confirmed" });
  const out: Snap = { label, slot: await conn.getSlot("confirmed"), code: await code(), accounts: {} };
  for (const a of r) { const d = Buffer.from(a.account.data); let parsed: unknown; try { parsed = parseAdapterConfig(d); } catch { parsed = undefined; }
    out.accounts[a.pubkey.toBase58()] = { owner: a.account.owner.toBase58(), lamports: a.account.lamports, data: d.toString("base64"), parsed }; }
  fs.writeFileSync(`${OUT}/snap-adapter-${label}.json`, j(out));
  say(`  snapshot ${label} @slot ${out.slot} under ${out.code}: ${r.length} adapter-owned accounts (${r.map((a) => `${a.pubkey.toBase58().slice(0, 8)}… ${a.account.data.length} B sha256 ${sha(Buffer.from(a.account.data)).slice(0, 12)}`).join(", ")}) -> snap-adapter-${label}.json`);
  return out;
}
function diff(a: Snap, b: Snap, expectIdentical: boolean) {
  let changed = 0; const keys = new Set([...Object.keys(a.accounts), ...Object.keys(b.accounts)]);
  for (const k of keys) {
    const x = a.accounts[k], y = b.accounts[k];
    if (!x || !y) { changed++; say(`    ${k}: ${x ? "GONE" : "NEW"} in ${b.label}`); continue; }
    const dx = Buffer.from(x.data, "base64"), dy = Buffer.from(y.data, "base64");
    if (x.owner === y.owner && x.lamports === y.lamports && dx.equals(dy)) continue;
    changed++; const offs: number[] = []; for (let i = 0; i < Math.max(dx.length, dy.length); i++) if (dx[i] !== dy[i]) offs.push(i);
    say(`    ${k}: size ${dx.length} -> ${dy.length}, lamports ${x.lamports} -> ${y.lamports}, bytes changed at ${offs.slice(0, 40).join(",")}`);
  }
  const line = `${a.label} (slot ${a.slot}, ${a.code}) vs ${b.label} (slot ${b.slot}, ${b.code}): ${keys.size} adapter-owned accounts, ${changed} differ`;
  if (expectIdentical) ck.ok(changed === 0, `adapter cfgs BYTE-IDENTICAL (data, lamports, owner): ${line}`); else say(`  diff ${line}`);
}

async function oi(usd: number) {
  const V: VaultAccounts = { dex: DEX, mint: MINT, vault: VAULT }, fTok = getAssociatedTokenAddressSync(MINT, O), s = readS();
  const dep = BigInt(Math.round(usd * 1e6));   // collateral = notional: 1x, far from any margin limit
  const bal = (await acct(conn, fTok))!.readBigUInt64LE(64);
  if (bal < 4n * dep) await mintTo(conn, funder, MINT, fTok, funder, 8n * dep);
  const rent = await conn.getMinimumBalanceForRentExemption(PORTFOLIO_SIZE);
  for (const [sym, e] of Object.entries<any>(mani.markets)) {
    if (s.oi[sym]) { say(`  ${sym}: position already open (${s.oi[sym].long} / ${s.oi[sym].short})`); continue; }
    const mk = new PublicKey(e.market), L = Keypair.generate(), S = Keypair.generate();
    for (const kp of [L, S]) await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: rent, space: PORTFOLIO_SIZE, programId: P }), initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: O }), depositCollateral(P, V, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount: dep })], [kp], 400_000);
    const m0 = parseMarket((await acct(conn, mk))!), qty = (dep * 1_000_000n) / m0.markPrice;
    const sig = await sendTx(conn, funder, [trade(P, { dex: DEX, market: mk, longPortfolio: L.publicKey, longOwner: O, shortPortfolio: S.publicKey, shortOwner: O, mode: TRADE_MODE.OPEN, qty })], [], 600_000);
    const m1 = parseMarket((await acct(conn, mk))!);
    ck.ok(m1.oiLong > 0n && m1.oiLong === m1.oiShort, `${sym}: bilateral OPEN of ${qty} units (~$${U(dep)}) at the mark -> oiLong ${m1.oiLong} == oiShort ${m1.oiShort}; fundingCfg ${m1.fundingCfg} (cap ${m1.maxFund8hBps} bps / 8 h) [${sig}]`);
    s.oi[sym] = { long: L.publicKey.toBase58(), short: S.publicKey.toBase58(), qty, sig }; writeS(s);
  }
  const c = await conservation(conn, P, DEX); ck.ok(c.ok, `core conservation: ${c.line}`);
}

async function upgrade(buffer: string, elf: string, label: string) {
  const want = fs.readFileSync(elf), wantSha = sha(want), from = await codeLine();
  const before = await snap(`${label}-before`);
  const args = ["program", "upgrade", buffer, ADP.toBase58(), "--upgrade-authority", KEY, "-u", rpcUrl, "-k", KEY, "--commitment", "confirmed"];
  say(`  $ solana ${args.join(" ").split(HOME).join("~")}`);
  const t0 = Date.now(), r = spawnSync(SOLANA_CLI, args, { encoding: "utf8", maxBuffer: 1 << 24 });
  for (const l of `${r.stdout ?? ""}\n${r.stderr ?? ""}`.split("\n").filter((x) => x.trim())) say(`    ${l}`);
  say(`    (exit ${r.status}, ${Date.now() - t0} ms)`);
  if (r.status !== 0) throw new Error("program upgrade failed");
  let h = await programCodeHash(conn, ADP, want.length);
  for (let i = 0; i < 20 && h?.sha256 !== wantSha; i++) { await sleep(300); h = await programCodeHash(conn, ADP, want.length); }
  const ds = await deploySlot();
  ck.ok(h!.sha256 === wantSha && h!.restZero && h!.authority === O.toBase58(), `oracle_adapter ${ADP.toBase58()} upgraded IN PLACE at slot ${ds} (keepers running): on-chain sha256 ${h!.sha256} == ${elf.replace(/^.*build-tree\//, "")} (${want.length} B), the rest of the ${h!.codeLen} B code space is zero, upgrade authority unchanged`);
  const after = await snap(`${label}-after`);
  diff(before, after, true);
  const s = readS(); s.switches.push({ label, slot: ds, from, to: await code(), sig: /Signature: (\S+)/.exec(r.stdout ?? "")?.[1] ?? null, at: new Date().toISOString() }); writeS(s);
}

/** every transaction on each adapter cfg since `fromSlot`, from the chain */
async function verify(fromSlot: number, keeperDir?: string) {
  const s = readS(), sw: { slot: string; to: string; from: string }[] = s.switches;
  const now = await code();
  const eraOf = (slot: number) => { let e = sw.length ? sw[0].from : now; for (const x of sw) if (slot > Number(x.slot)) e = x.to; return e; };
  await codeLine();
  say(`  switches: ${sw.map((x: any) => `${x.label} @${x.slot} ${x.from} -> ${x.to}`).join("; ") || "none"}`);
  for (const [sym, e] of Object.entries<any>(mani.markets)) {
    const cfgK = new PublicKey(e.adapterCfg), mk = new PublicKey(e.market), m = parseMarket((await acct(conn, mk))!), ac = parseAdapterConfig((await acct(conn, cfgK))!);
    // keeper's own logged predictions: "push A->B ... <sig prefix>…"
    const pred = new Map<string, number>();
    if (keeperDir) { const f = `${keeperDir}/lean-r5-keeper-${sym.toLowerCase()}.out`; if (fs.existsSync(f)) for (const l of fs.readFileSync(f, "utf8").split("\n")) { const x = /push [\d.]+->([\d.]+) .* ([1-9A-HJ-NP-Za-km-z]{12})…/.exec(l); if (x) pred.set(x[2], Number(x[1])); } }
    const sigs: { signature: string; slot: number; err: unknown }[] = [];
    for (let before: string | undefined; ;) { const page = await conn.getSignaturesForAddress(cfgK, { before, limit: 1000 }, "confirmed"); const keep = page.filter((x) => x.slot >= fromSlot); sigs.push(...keep); if (keep.length < page.length || page.length < 1000) break; before = page[page.length - 1].signature; }
    sigs.reverse();
    type Era = { landed: number; failed: number; failCodes: Record<string, number>; checked: number; markMismatch: number; fundMismatch: number; fundNonZero: number; capped: number; uncapped: number; unverifiable: number; maxGap: number; first: number; last: number; keeperChecked: number; keeperMismatch: number; cu: number[] };
    const eras: Record<string, Era> = {}; const E = (n: string): Era => (eras[n] ??= { landed: 0, failed: 0, failCodes: {}, checked: 0, markMismatch: 0, fundMismatch: 0, fundNonZero: 0, capped: 0, uncapped: 0, unverifiable: 0, maxGap: 0, first: 0, last: 0, keeperChecked: 0, keeperMismatch: 0, cu: [] });
    let prev = null as { slot: number; price: bigint } | null, lastLanded = 0;
    for (const sg of sigs) {
      const era = E(eraOf(sg.slot));
      if (sg.err) { era.failed++; const c = JSON.stringify(sg.err); era.failCodes[c] = (era.failCodes[c] ?? 0) + 1; continue; }
      const tx = await conn.getTransaction(sg.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      if (!tx?.meta) { era.unverifiable++; continue; }
      const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses }), pIdx = [...Array(keys.length).keys()].find((i) => keys.get(i)!.equals(P));
      let cpi: Buffer | null = null;
      for (const g of tx.meta.innerInstructions ?? []) for (const ii of g.instructions) if (ii.programIdIndex === pIdx) { const d = Buffer.from(bs58.decode(ii.data)); if (d[0] === IX.UpdateOracle && d.length >= 18) cpi = d; }
      if (!cpi) continue;   // not a crank (InitAdapter)
      era.landed++; if (!era.first) era.first = sg.slot; era.last = sg.slot;
      if (lastLanded) era.maxGap = Math.max(era.maxGap, sg.slot - lastLanded); lastLanded = sg.slot;
      const cu = (tx.meta.logMessages ?? []).map((l) => new RegExp(`^Program ${ADP.toBase58()} consumed (\\d+) of`).exec(l)?.[1]).find(Boolean); if (cu) era.cu.push(Number(cu));
      const price = cpi.readBigUInt64LE(1), fundSign = cpi[9], fundE6 = cpi.readBigUInt64LE(10);
      const kp = pred.get(sg.signature.slice(0, 12));
      if (kp !== undefined) { era.keeperChecked++; if (Math.abs(kp - Number(price) / 1e6) > 0.0051) { era.keeperMismatch++; say(`    ${sym} KEEPER PREDICTION MISMATCH ${sg.signature}: logged ${kp}, on-chain ${Number(price) / 1e6}`); } }
      if (prev) {
        // replay the client's predictor on the previous crank's mark; the feed price is the pushed price itself when
        // the step was not capped (any feed beyond the clamp gives the same capped result)
        const dir = price >= prev.price ? 1n : -1n, far = prev.price + dir * prev.price;   // a feed beyond every clamp
        const capStep = adapterCrankStep({ mark: prev.price, feedPrice: far < 1n ? 1n : far, maxMoveBps: m.maxMoveBps, landingSlot: BigInt(sg.slot), lastOracleSlot: BigInt(prev.slot), isEmpty: false, fundingCfg: m.fundingCfg, fundBps: ac.fundingBpsPerStep });
        const isCapped: boolean = capStep.price === price && price !== prev.price;
        const p = isCapped ? capStep : adapterCrankStep({ mark: prev.price, feedPrice: price, maxMoveBps: m.maxMoveBps, landingSlot: BigInt(sg.slot), lastOracleSlot: BigInt(prev.slot), isEmpty: false, fundingCfg: m.fundingCfg, fundBps: ac.fundingBpsPerStep });
        era.checked++; if (isCapped) era.capped++; else era.uncapped++;
        const within = (price >= prev.price ? price - prev.price : prev.price - price) <= p.maxAllowed;
        if (p.price !== price || !within) { era.markMismatch++; say(`    ${sym} MARK MISMATCH ${sg.signature}: predicted ${p.price}, on-chain ${price} (prev ${prev.price} @${prev.slot}, slot ${sg.slot})`); }
        if (p.fundE6 !== fundE6 || (fundE6 > 0n && p.fundSign !== fundSign)) { era.fundMismatch++; say(`    ${sym} FUNDING MISMATCH ${sg.signature}: predicted sign ${p.fundSign} ${p.fundE6}, on-chain sign ${fundSign} ${fundE6}`); }
        if (fundE6 > 0n) era.fundNonZero++;
      }
      prev = { slot: sg.slot, price };
    }
    for (const [n, x] of Object.entries(eras)) {
      const cuS = x.cu.length ? `${Math.min(...x.cu)}..${Math.max(...x.cu)} (median ${[...x.cu].sort((a, b) => a - b)[x.cu.length >> 1]})` : "-";
      ck.ok(x.markMismatch === 0 && x.fundMismatch === 0 && x.keeperMismatch === 0 && x.landed > 0,
        `${sym} under adapter ${n}: slots ${x.first}..${x.last}: ${x.landed} cranks landed, ${x.failed} failed ${JSON.stringify(x.failCodes)}, largest gap between cranks ${x.maxGap} slots; replayed with the client's adapterCrankStep: ${x.checked} checked (${x.capped} clamped, ${x.uncapped} at the feed), MARK mismatches ${x.markMismatch}, FUNDING mismatches ${x.fundMismatch} (${x.fundNonZero} cranks paid funding); keeper's logged prediction vs chain: ${x.keeperChecked} matched by signature, ${x.keeperMismatch} mismatches; adapter CU ${cuS}`);
    }
    const mNow = parseMarket((await acct(conn, mk))!), slot = await conn.getSlot("confirmed");
    say(`  ${sym} now: ${mNow.statusName}, mark ${mNow.markPrice}, last oracle slot ${mNow.lastOracleSlot} (${BigInt(slot) - mNow.lastOracleSlot} slots ago), oi ${mNow.oiLong}/${mNow.oiShort}, kLong ${mNow.kLong} kShort ${mNow.kShort}`);
  }
  const c = await conservation(conn, P, DEX); ck.ok(c.ok, `core conservation: ${c.line}`);
}

(async () => {
  await assertDevnet(conn);
  say(`[${[PHASE, A1, A2, A3].filter(Boolean).join(" ")}] ${new Date().toISOString()} mirror ${MANI.replace(/^.*lean-devnet/, "lean-devnet")}`);
  if (PHASE === "code") await codeLine();
  else if (PHASE === "oi") await oi(Number(A1 ?? "300"));
  else if (PHASE === "snap") { await codeLine(); await snap(A1!); }
  else if (PHASE === "diff") diff(JSON.parse(fs.readFileSync(`${OUT}/snap-adapter-${A1}.json`, "utf8")), JSON.parse(fs.readFileSync(`${OUT}/snap-adapter-${A2}.json`, "utf8")), A3 === "identical");
  else if (PHASE === "upgrade") await upgrade(A1!, A2!, A3!);
  else if (PHASE === "verify") await verify(Number(A1), A2);
  else throw new Error("phase: code | oi | snap | diff | upgrade | verify");
  say(`  => ${ck.pass} ok, ${ck.fails.length} failed`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error(maskSecrets(String(e?.stack ?? e))); process.exit(1); });
