/** DEVNET ONLY. Shared context + snapshot of the round-9 core-upgrade liquidation rehearsal (mirror 3, driven mock-Pyth
 *  feeds: scripts/_r9-liq9-mock.ts). Env: R9_MANIFEST, R9_KEY_DIR, R9_SCRATCH, LIQ_OUT, SOLANA_RPC_URL (set by scripts/_r9-liq.sh). */
import { PublicKey, type Connection } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as fs from "fs";
import {
  SIDE, assertCluster, deriveDexVault, evaluatePortfolio, marketState, maskSecrets, parseDex, parseMarket, portfolioState,
  type LegEval, type Market, type MktState, type PflState, type VaultAccounts,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, readManifest } from "./_lean-lib.js";
import { mockFeedFor, readMockFeed } from "./_r9-liq9-mock.js";

export const SYMS = ["BTC", "ETH"] as const;
export type Sym = (typeof SYMS)[number];
export const MANI_PATH = process.env.R9_MANIFEST!, KEY_DIR = process.env.R9_KEY_DIR!, SCRATCH = process.env.R9_SCRATCH!, OUT = process.env.LIQ_OUT!;
if (!MANI_PATH || !KEY_DIR || !SCRATCH || !OUT) throw new Error("R9_MANIFEST / R9_KEY_DIR / R9_SCRATCH / LIQ_OUT are not set (use scripts/_r9-liq.sh)");
export const mani = readManifest(MANI_PATH);
if (!String(mani.cluster).startsWith("devnet")) throw new Error(`${MANI_PATH} is not a devnet manifest`);
export const conn: Connection = makeConn(process.env.SOLANA_RPC_URL!);
export const funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
export const liqKey = loadKp(`${KEY_DIR}/liquidator.json`);
export const P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), AMM = new PublicKey(mani.oracleAmmMatcher), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc);
export const VAULT = deriveDexVault(P, DEX)[0], V: VaultAccounts = { dex: DEX, mint: MINT, vault: VAULT };
export const fTok = getAssociatedTokenAddressSync(MINT, O), liqTok = getAssociatedTokenAddressSync(MINT, liqKey.publicKey);
export const MK = (s: string) => new PublicKey(mani.markets[s].market), CFG = (s: string) => new PublicKey(mani.markets[s].adapterCfg), FEED = (s: string) => mockFeedFor(s);
export const P0 = (s: string) => BigInt(mani.markets[s].initPrice);
export const CTX = () => new PublicKey(mani.ammVault.ctx), LP = () => new PublicKey(mani.ammVault.lpPortfolio);
export const STATE_PATH = `${OUT}/bed-state.json`, TARGETS_PATH = `${SCRATCH}/targets.json`;
export const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${maskSecrets(l)}`);
export const devnet = () => assertCluster(conn, "devnet");
export const pctOf = (mark: bigint, p0: bigint) => Number(((mark - p0) * 1_000_000n) / p0) / 10_000;
export const fmtPct = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(2)}%`;

export function bedState(): any { return fs.existsSync(STATE_PATH) ? JSON.parse(fs.readFileSync(STATE_PATH, "utf8")) : { portfolios: {}, signatures: [] }; }
export function saveBedState(st: any) { fs.writeFileSync(`${STATE_PATH}.tmp`, JSON.stringify(st, null, 1) + "\n"); fs.renameSync(`${STATE_PATH}.tmp`, STATE_PATH); }
/** every portfolio the rehearsal watches: the manifest's (cross prize, vault LP, takeover, canary) + the bed's own (victims) */
export function watched(): Record<string, string> {
  const m = readManifest(MANI_PATH), w: Record<string, string> = {};
  if (m.prizes?.userCross) w.cross = m.prizes.userCross;
  if (m.ammVault?.lpPortfolio) w.vaultLp = m.ammVault.lpPortfolio;
  if (m.liquidator?.portfolios?.shared) w.takeover = m.liquidator.portfolios.shared;
  if (m.canary?.portfolio) w.canary = m.canary.portfolio;
  for (const [k, v] of Object.entries(bedState().portfolios ?? {})) w[k] = String(v);
  return w;
}

export interface Snap {
  slot: bigint; mk: Record<string, Market>; ms: Map<string, MktState>; feed: Record<string, bigint>; pct: Record<string, number>;
  pf: Record<string, { key: string; st: PflState; ev: LegEval[] } | null>;
  cons: { ok: boolean; line: string };
}
export async function snapshot(): Promise<Snap> {
  const w = watched(), names = Object.keys(w);
  const keys = [MK("BTC"), MK("ETH"), DEX, VAULT, FEED("BTC"), FEED("ETH"), ...names.map((n) => new PublicKey(w[n]))];
  const r = await conn.getMultipleAccountsInfoAndContext(keys, "confirmed"), slot = BigInt(r.context.slot);
  const b = r.value.map((a) => (a ? Buffer.from(a.data) : null));
  const mk = { BTC: parseMarket(b[0]!), ETH: parseMarket(b[1]!) }, d = parseDex(b[2]!), spl = b[3]!.readBigUInt64LE(64);
  const ms = new Map<string, MktState>([[keys[0].toBase58(), marketState(keys[0], b[0]!)], [keys[1].toBase58(), marketState(keys[1], b[1]!)]]);
  const sum = d.totalCapital + d.totalInsurance + d.totalResidual + d.totalRewards + d.totalBuffer;
  const pf: Snap["pf"] = {};
  names.forEach((n, i) => {
    const buf = b[6 + i];
    if (!buf || buf.length === 0) { pf[n] = null; return; }
    const st = portfolioState(w[n], buf);
    let ev: LegEval[] = [];
    try { ev = evaluatePortfolio(st, ms, slot + 1n); } catch { /* a leg the simulator cannot evaluate */ }
    pf[n] = { key: w[n], st, ev };
  });
  return { slot, mk, ms, feed: { BTC: readMockFeed(b[4]!).priceE6, ETH: readMockFeed(b[5]!).priceE6 }, pct: { BTC: pctOf(mk.BTC.markPrice, P0("BTC")), ETH: pctOf(mk.ETH.markPrice, P0("ETH")) }, pf,
    cons: { ok: d.vaultBalance === spl && spl === sum, line: `V=$${U(d.vaultBalance)} SPL=$${U(spl)} C=$${U(d.totalCapital)} I=$${U(d.totalInsurance)} R=$${U(d.totalResidual)} F=$${U(d.totalRewards)} B=$${U(d.totalBuffer)} (C+I+R+F+B=$${U(sum)})` } };
}
export const symOf = (marketKey: string) => SYMS.find((s) => mani.markets[s].market === marketKey) ?? marketKey.slice(0, 6);
export const sideName = (s: number) => (s === SIDE.LONG ? "L" : s === SIDE.SHORT ? "S" : "flat");
/** one line per market: everything a liquidation / bankruptcy / front moves */
export function marketLine(s: string, m: Market, pct: number): string {
  return `${s} ${m.statusName} mark $${U(m.markPrice)} (${fmtPct(pct)}) | oi L ${m.oiLong} S ${m.oiShort} | raw L ${m.rawBasisLong} S ${m.rawBasisShort} | adl L ${m.adlLong} S ${m.adlShort} | insurance $${U(m.insurance)} insFronted $${U(m.insFronted)} cumFronted $${U(m.cumFronted)} cumRepaid $${U(m.cumRepaid)} (insFronted + cumRepaid ${m.insFronted + m.cumRepaid === m.cumFronted ? "==" : "!="} cumFronted) | buffer $${U(m.buffer)} cumBadDebtPaid $${U(m.cumBadDebtPaid)} | realizedPool $${U(m.realizedPool)} totalPosPnl $${U(m.totalPosPnl)} rewardPot $${U(m.rewardAccrued)} activeLegs ${m.activeLegs}`;
}
export function portfolioLine(name: string, p: Snap["pf"][string]): string {
  if (!p) return `${name}: (no account)`;
  const legs = p.st.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n).map((l) => {
    const e = p.ev.find((x) => x.legIndex === l.index);
    return `${symOf(l.market)} ${sideName(l.side)} ${l.rawBasis} posPnl $${U(l.posPnl)} lockedMm $${U(l.lockedMm)} cachedMm $${U(l.cachedMm)} cachedIm $${U(l.cachedIm)}${e ? ` unsettled $${U(e.pnl)} | after siblings: eq $${U(e.liq.eq)} vs MM $${U(e.liq.mm)} ${e.liq.liquidatable ? `LIQUIDATABLE${e.liq.settle.badDebt > 0n ? ` BANKRUPT bad debt $${U(e.liq.settle.badDebt)}` : ""}` : "healthy"}` : ""}`;
  });
  return `${name} ${p.key}: capital $${U(p.st.capital)} lockedMm $${U(p.st.totalLockedMm)} totalMm $${U(p.st.totalMm)} totalIm $${U(p.st.totalIm)} | ${legs.length ? legs.join(" || ") : "no open leg"}`;
}
