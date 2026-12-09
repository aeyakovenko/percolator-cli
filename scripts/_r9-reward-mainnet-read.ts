/** MAINNET READ ONLY (no transaction is built or sent): the live reward module and every account it owns, for the
 *  in-place upgrade cac0572 -> 96d7760. Prints the ProgramData code space, the on-chain code hash, every reward cfg
 *  with its parameters and pot, every epoch and bid receipt, and the over-cap distance of each cfg. */
import { PublicKey } from "@solana/web3.js";
import * as crypto from "crypto";
import * as fs from "fs";
import { parseRewardCfg, parseEpochState, parseBidReceipt, parseMarket, accountKind, maskSecrets } from "../src/lean/index.js";
import { rewardVirtBids, REWARD_MAX_VIRT_BIDS } from "../src/lean/reward-module.js";
import { HOME, U, makeConn, acct, programCodeHash } from "./_lean-lib.js";

const MANI = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const NEW_ELF = process.argv[3], OLD_ELF = process.argv[4];
const conn = makeConn(`https://mainnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").replace(/\s/g, "")}`);
const say = (l: string) => console.log(maskSecrets(l));
const j = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v instanceof PublicKey ? v.toBase58() : v));
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

(async () => {
  const RM = new PublicKey(MANI.rewardModule), slot = await conn.getSlot("confirmed");
  const oldElf = fs.readFileSync(OLD_ELF), newElf = fs.readFileSync(NEW_ELF);
  say(`mainnet read only @slot ${slot}: reward_module ${RM.toBase58()}`);
  say(`  local live ELF ${oldElf.length} B sha256 ${sha(oldElf)}`);
  say(`  local new  ELF ${newElf.length} B sha256 ${sha(newElf)}`);
  const h = (await programCodeHash(conn, RM, oldElf.length))!;
  say(`  on-chain: code space ${h.codeLen} B, sha256(first ${oldElf.length} B) ${h.sha256} ${h.sha256 === sha(oldElf) ? "== the live ELF" : "!= THE LIVE ELF"}, rest zero ${h.restZero}, upgrade authority ${h.authority}`);
  say(`  new ELF ${newElf.length} B ${newElf.length <= h.codeLen ? `FITS (${h.codeLen - newElf.length} B spare): no extend` : `DOES NOT FIT: extend by ${newElf.length - h.codeLen} B first`}`);
  const pd = await conn.getAccountInfo(new PublicKey((await conn.getAccountInfo(RM))!.data.subarray(4, 36)));
  say(`  programdata ${pd!.data.length} B, ${pd!.lamports} lamports, last deploy slot ${Buffer.from(pd!.data).readBigUInt64LE(4)}`);
  const all = await conn.getProgramAccounts(RM, { commitment: "confirmed" });
  const kinds: Record<string, number> = {};
  for (const a of all) { const k = accountKind(Buffer.from(a.account.data)) ?? `other(${a.account.data.length} B, magic ${Buffer.from(a.account.data).subarray(0, 4).toString("hex")})`; kinds[k] = (kinds[k] ?? 0) + 1; }
  say(`  accounts owned by the module: ${all.length} ${j(kinds)}`);
  const live = new Set<string>(Object.values<any>(MANI.markets).map((e) => e.rewardCfg));
  for (const a of all) {
    const d = Buffer.from(a.account.data);
    if (accountKind(d) !== "rewardCfg") continue;
    const c = parseRewardCfg(d), mraw = await acct(conn, c.market), m = mraw ? parseMarket(mraw) : null;
    const pot = c.rolloverQuote + (m?.rewardAccrued ?? 0n), vb = rewardVirtBids(pot, c.reserveRateE6);
    const tm = await conn.getAccountInfo(c.targetMint);
    say(`  cfg ${a.pubkey.toBase58()}${live.has(a.pubkey.toBase58()) ? " [LIVE round]" : ""}: burnMode ${c.burnMode}, target ${c.targetMint.toBase58()} (owner ${tm?.owner.toBase58()}, ${tm?.data.length} B), tokProg ${c.targetTokProg.toBase58()}, epochSlots ${c.epochSlots}, minBatch $${U(c.minBatchQuote)}, rate ${c.reserveRateE6}, activeEpochId ${c.activeEpochId}, activeQuote $${U(c.activeQuote)}, rollover $${U(c.rolloverQuote)}, pendingClaims $${U(c.pendingClaims)}, spent $${U(c.totalQuoteSpent)}, burned ${c.totalTargetBurned}; market ${m ? `${m.statusName} accrued $${U(m.rewardAccrued)}` : "GONE"}; pot $${U(pot)} -> virtBids ${vb} = ${(Number(vb) / Number(REWARD_MAX_VIRT_BIDS)).toExponential(2)} of the cap; pot cap at this rate $${U((REWARD_MAX_VIRT_BIDS * 1_000_000n) / c.reserveRateE6 > (1n << 64n) - 1n ? (1n << 64n) - 1n : (REWARD_MAX_VIRT_BIDS * 1_000_000n) / c.reserveRateE6)}`);
  }
  for (const a of all) {
    const d = Buffer.from(a.account.data), k = accountKind(d);
    if (k === "epochState") { const e = parseEpochState(d); say(`  epoch ${a.pubkey.toBase58()}: ${j(e)}${!e.settled ? `  OPEN (slot now ${slot})` : e.claimedQuote < e.quotePaid ? `  UNCLAIMED $${U(e.quotePaid - e.claimedQuote)}` : ""}`); }
    else if (k === "bidReceipt") say(`  receipt ${a.pubkey.toBase58()}: ${j(parseBidReceipt(d))}`);
  }
})().catch((e) => { console.error(maskSecrets(String(e?.stack ?? e))); process.exit(1); });
