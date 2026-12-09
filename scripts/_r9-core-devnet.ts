/** DEVNET ONLY. Core-only checks around an IN-PLACE upgrade of percolator (c1edaff build -> 27bc839) on a round-8
 *  mirror. Uses only core instructions and the Market / Portfolio layouts, which no revision since round 8 changed, so
 *  it runs from this client against a round-8 deployment.
 *    state   markets (status, I / F / R / B, OI, last oracle slot) and the cross / LP / takeover portfolios
 *    front   RefreshLeg of the cross portfolio's legs (a winner refreshed first is fronted from insurance), the
 *            market before / after, then again 20 s later (the running liquidator repays the front with its own
 *            RefreshLeg of the loser)
 *    moves   DepositCollateral $1 into the cross portfolio
 *  Env: R9_MANIFEST, SOLANA_RPC_URL. */
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { assertCluster, deriveDexVault, maskSecrets, parseMarket, parsePortfolio, refreshLeg, depositCollateral, type VaultAccounts } from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, conservation, sleep, programCodeHash } from "./_lean-lib.js";

const cmd = process.argv[2], mani = readManifest(process.env.R9_MANIFEST!);
if (!String(mani.cluster).startsWith("devnet")) throw new Error("devnet manifests only");
const conn = makeConn(process.env.SOLANA_RPC_URL!), funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const P = new PublicKey(mani.percolator), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc);
const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] }, fTok = getAssociatedTokenAddressSync(MINT, O);
const syms = Object.keys(mani.markets), mkt = (s: string) => new PublicKey(mani.markets[s].market), cross = new PublicKey(mani.prizes.userCross);
const say = (l: string) => console.log(maskSecrets(l));
const markets = async () => (await Promise.all(syms.map(async (s) => { const m = parseMarket((await acct(conn, mkt(s)))!); return `${s} status ${m.status} mark $${U(m.markPrice)} I $${U(m.insurance)} F $${U(m.insFronted)} R $${U(m.realizedPool)} B $${U(m.buffer ?? 0n)} oi ${m.oiLong}/${m.oiShort} lastOracleSlot ${m.lastOracleSlot}`; }))).join(" | ");
const pf = async (name: string, k: string) => { const p = parsePortfolio((await acct(conn, new PublicKey(k)))!); return `${name} ${k.slice(0, 8)}…: capital $${U(p.capital)} lockedMm $${U(p.totalLockedMm)} legs [${p.legs.filter((l) => l.rawBasis > 0n).map((l) => `m${l.marketId} ${l.side === 1 ? "long" : "short"} ${l.rawBasis} posPnl $${U(l.posPnl)}`).join(", ") || "flat"}]`; };

(async () => {
  await assertCluster(conn, "devnet");
  let code = "unknown";
  for (const [rev, len, sha] of [["c1edaff (live)", 86_944, "723105606b8e6028"], ["27bc839", Number(process.env.R9_CORE_LEN ?? "0"), process.env.R9_CORE_SHA ?? "-"]] as const) { if (!len) continue; const h = await programCodeHash(conn, P, len); if (h?.sha256.startsWith(sha) && h.restZero) code = `${rev}, sha256 ${h.sha256.slice(0, 16)}…`; }
  say(`[${cmd}] percolator ${P.toBase58()} runs ${code}; slot ${await conn.getSlot("confirmed")}`);
  if (cmd === "state") {
    say(`  ${await markets()}`);
    say(`  ${await pf("cross", mani.prizes.userCross)}`); say(`  ${await pf("LP", mani.prizes.ammLp)}`); say(`  ${await pf("takeover", mani.liquidator.portfolios.shared)}`);
  } else if (cmd === "front") {
    say(`  before: ${await markets()}`);
    say(`  RefreshLeg x${syms.length} of the cross portfolio: ${await sendTx(conn, funder, syms.map((s) => refreshLeg(P, { dex: DEX, market: mkt(s), portfolio: cross })))}`);
    say(`  after:  ${await markets()}`); say(`  ${await pf("cross", mani.prizes.userCross)}`);
    await sleep(20_000);
    say(`  +20 s:  ${await markets()}`);
  } else if (cmd === "moves") {
    say(`  DepositCollateral $1 into the cross portfolio: ${await sendTx(conn, funder, [depositCollateral(P, VA, { portfolio: cross, depositor: O, sourceToken: fTok, amount: 1_000_000n })])}`);
    say(`  ${await pf("cross", mani.prizes.userCross)}`);
  } else throw new Error("usage: _r9-core-devnet.ts state | front | moves");
  say(`conservation: ${(await conservation(conn, P, DEX)).line}`);
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1500)); process.exit(1); });
