/**
 * MAINNET, READ-ONLY (getAccountInfo / getProgramAccounts; no keypair is loaded, no transaction is built): what an
 * in-place upgrade of reward_module from 2e5f160 to percolator-lean cac0572 would meet.
 *   npx tsx scripts/_lean-cac0572-mainnet-readonly.ts [manifest] [out.json]
 *   - the five programs: deployed code (revision by hash), code space vs the cac0572 ELF;
 *   - EVERY reward cfg the module owns: burn mode, the target mint (owner program, data length, is it wSOL), the quote
 *     mint, the three token accounts (owner program, length), open epoch, pot and the F7 bound (unchanged at cac0572).
 * cac0572 changes ONE check: InitReward's walk of a Token-2022 target mint's extensions, entered only when the mint's
 * data is longer than 82 B. An initialized cfg is never re-checked; this scan shows the live mints would not even enter it.
 */
import fs from "fs";
import crypto from "crypto";
import { PublicKey } from "@solana/web3.js";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { maskSecrets, accountKind, parseMarket, parseRewardCfg, V2_CODE_BY_REV, V2_PROGRAMS, type V2Program } from "../src/lean/index.js";
import { rewardVirtBids, rewardVirtBidsRejected, REWARD_MAX_VIRT_BIDS } from "../src/lean/reward-module.js";
import { HOME, makeConn, readManifest, programCodeHash } from "./_r4-eth-lib.js";

const MANI = process.argv[2] ?? "lean-mainnet-v4.json", OUT = process.argv[3] ?? "lean-devnet/cac0572/proof/mainnet-readonly.json";
const mani = readManifest(MANI);
const conn = makeConn(process.env.MAINNET_RPC_URL ?? `https://mainnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`);
const lines: string[] = [];
const say = (l: string) => { const m = maskSecrets(l); lines.push(m); console.log(m); };
const IDS: Record<V2Program, string> = { percolator: mani.percolator, oracle_adapter: mani.oracleAdapter, reward_module: mani.rewardModule, insurance_module: mani.insuranceModule, oracle_amm_matcher: mani.oracleAmmMatcher };
const NEW = V2_CODE_BY_REV["cac0572"], MAX_RATE_E6 = 1_000_000_000_000n;
const progName = (k: PublicKey) => (k.equals(TOKEN_PROGRAM_ID) ? "SPL Token" : k.equals(TOKEN_2022_PROGRAM_ID) ? "Token-2022" : k.toBase58());

(async () => {
  if ((await conn.getGenesisHash()) !== "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d") throw new Error("not mainnet-beta");
  const slot = await conn.getSlot("confirmed");
  say(`mainnet (READ-ONLY) @slot ${slot}, manifest ${MANI} (round ${mani.round}, commit ${mani.commit}); candidate cac0572`);
  const out: any = { readAt: new Date().toISOString(), slot, cluster: "mainnet-beta", readOnly: true, manifest: MANI, candidate: "cac0572", programs: {}, rewardCfgs: {}, problems: [] as string[] };
  const problem = (s: string) => { out.problems.push(s); say(`  PROBLEM ${s}`); };
  for (const p of V2_PROGRAMS) {
    const id = new PublicKey(IDS[p]), pa = await conn.getAccountInfo(id, "confirmed"), pd = await conn.getAccountInfo(new PublicKey(pa!.data.subarray(4, 36)), "confirmed");
    const code = Buffer.from(pd!.data).subarray(45);
    const liveRev = Object.entries(V2_CODE_BY_REV).filter(([, t]) => crypto.createHash("sha256").update(code.subarray(0, t[p].len)).digest("hex") === t[p].sha256 && code.subarray(t[p].len).every((x) => x === 0)).map(([r]) => r);
    const h = (await programCodeHash(conn, id, liveRev.length ? V2_CODE_BY_REV[liveRev[0] as keyof typeof V2_CODE_BY_REV][p].len : code.length))!;
    const need = NEW[p].len - h.codeLen, same = h.sha256 === NEW[p].sha256;
    out.programs[p] = { id: id.toBase58(), sha256: h.sha256, liveRevs: liveRev, codeSpace: h.codeLen, upgradeAuthority: h.authority, new: NEW[p], sameElf: same, extendBy: need > 0 ? need : 0 };
    say(`  ${p.padEnd(18)} ${id.toBase58()} live ${h.sha256.slice(0, 8)}… (${liveRev.join(" = ") || "UNKNOWN"}) code space ${h.codeLen} B; cac0572 ELF ${NEW[p].len} B ${NEW[p].sha256.slice(0, 8)}… -> ${same ? "IDENTICAL (no upgrade)" : need > 0 ? `ExtendProgram by ${need} B first` : `UPGRADE, fits (${-need} B spare)`}; upgrade authority ${h.authority}`);
    if (!liveRev.includes("2e5f160")) problem(`${p} does not run the 2e5f160 ELF`);
  }
  const rew = await conn.getProgramAccounts(new PublicKey(IDS.reward_module), { commitment: "confirmed" });
  const cfgs = rew.filter((a) => accountKind(Buffer.from(a.account.data)) === "rewardCfg");
  say(`reward_module owns ${rew.length} accounts, ${cfgs.length} reward cfgs`);
  for (const a of cfgs) {
    const k = a.pubkey.toBase58(), c = parseRewardCfg(Buffer.from(a.account.data));
    const [tm, qm, qv, te, bs, ma] = await conn.getMultipleAccountsInfo([c.targetMint, c.quoteMint, c.quoteVault, c.targetEscrow, c.burnSinkTok, c.market], "confirmed");
    let accrued = 0n, mStatus = "closed / not a Market";
    if (ma && ma.owner.toBase58() === IDS.percolator && accountKind(Buffer.from(ma.data)) === "market") { const m = parseMarket(Buffer.from(ma.data)); accrued = m.rewardAccrued; mStatus = m.statusName; }
    const pot = c.rolloverQuote + accrued, wsol = c.targetMint.equals(NATIVE_MINT), entersTlv = (tm?.data.length ?? 0) > 82;
    const tok = (x: typeof tm) => (x ? `${progName(x.owner)} ${x.data.length} B` : "MISSING");
    out.rewardCfgs[k] = { market: c.market.toBase58(), marketStatus: mStatus, burnMode: c.burnMode, targetMint: c.targetMint.toBase58(), targetIsWsol: wsol, targetMintOwner: tm?.owner.toBase58() ?? null, targetMintLen: tm?.data.length ?? null, entersTlvCheckAtInit: entersTlv, targetTokProg: c.targetTokProg.toBase58(), quoteMint: c.quoteMint.toBase58(), quoteMintOwner: qm?.owner.toBase58() ?? null, quoteMintLen: qm?.data.length ?? null, quoteVault: tok(qv), targetEscrow: tok(te), burnSink: tok(bs), activeQuote: c.activeQuote.toString(), reserveRateE6: c.reserveRateE6.toString(), pot: pot.toString(), virtBids: rewardVirtBids(pot, c.reserveRateE6).toString(), f7Rejected: rewardVirtBidsRejected(pot, c.reserveRateE6), f7RejectedAtMaxRate: rewardVirtBidsRejected(pot, MAX_RATE_E6) };
    say(`  REWARD ${k}: market ${c.market.toBase58().slice(0, 8)}… ${mStatus}, burnMode ${c.burnMode}; target mint ${wsol ? "wSOL" : c.targetMint.toBase58()} (${tok(tm)}; cfg.targetTokProg ${progName(c.targetTokProg)}) -> ${entersTlv ? "WOULD ENTER the Token-2022 TLV check at init" : "82 B: the changed check is never entered"}; quote mint ${c.quoteMint.toBase58().slice(0, 8)}… (${tok(qm)}); quoteVault ${tok(qv)}, targetEscrow ${tok(te)}, burnSink ${tok(bs)}; ${c.activeQuote > 0n ? `an epoch is OPEN ($${c.activeQuote})` : "no open epoch"}; rate ${c.reserveRateE6}, pot ${pot} atoms, virtBids ${rewardVirtBids(pot, c.reserveRateE6)} (F7 bound ${REWARD_MAX_VIRT_BIDS}: ${rewardVirtBidsRejected(pot, c.reserveRateE6) ? "REJECTED" : "accepted"})`);
    if (c.burnMode !== 1 || !wsol || entersTlv || !tm?.owner.equals(TOKEN_PROGRAM_ID) || !qm?.owner.equals(TOKEN_PROGRAM_ID)) problem(`reward cfg ${k}: not the burnMode 1 / wSOL / classic SPL layout`);
    if (rewardVirtBidsRejected(pot, c.reserveRateE6)) problem(`reward cfg ${k}: StartEpoch of the current pot would be rejected (F7, already live at 2e5f160)`);
  }
  say(`${out.problems.length} problem(s)`);
  fs.mkdirSync(OUT.replace(/\/[^/]*$/, ""), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1) + "\n");
  fs.writeFileSync(OUT.replace(/\.json$/, ".txt"), lines.join("\n") + "\n");
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e))); process.exit(1); });
