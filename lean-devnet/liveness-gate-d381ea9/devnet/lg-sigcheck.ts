/** DEVNET ONLY. Post-burn signer audit of the liveness-gate bed (d381ea9; adapted from burn-verify-db65e9d/devnet/bv-sigcheck.ts).
 *  The burn slot is the latest slot of any transaction on the 6 ProgramData accounts (the set-upgrade-authority --final).
 *  Original: Walks EVERY transaction since the burn slot that touches any
 *  of the 6 programs, the dex, the dex vault, the two markets, the vault, the four pools, or the funder's key
 *  (getSignaturesForAddress, paginated, deduplicated), pulls each one with getTransaction and classifies its signers:
 *    - the former upgrade authority (= the funder) may sign ONLY (a) mock_pyth feed writes (the Pyth-publisher stand-in) and
 *      SPL/System instructions of its own wallet, or (b) instructions that name one of the funder's OWN accounts (its cross
 *      portfolio, its 4 pool receipts, its vault receipt) — the funder acting as a user over its own money;
 *    - no BPF-upgradeable-loader instruction may SUCCEED after the burn;
 *    - every other signer must be a user key of this bed, the cranker, the liquidator key, or a fresh account keypair
 *      created in that transaction (createAccount).
 *  Exit 0 = no violation. Writes bed/sigcheck.json (every tx: slot, ok/err, signers, programs, verdict). */
import { PublicKey, type ParsedTransactionWithMeta } from "@solana/web3.js";
import * as fs from "fs";
import { HOME, loadKp, readManifest, keypairFile, sleep } from "../../../scripts/_lean-lib.js";
import { conn, say, KEY_DIR, OUT, MANI_PATH, liqKey } from "../../../scripts/_r9-liq9-lib.js";
import { MOCK_PYTH } from "../../../scripts/_r9-liq9-mock.js";
import * as L from "../../../src/lean/index.js";

const m = readManifest(MANI_PATH), F = loadKp(`${HOME}/.config/solana/id.json`).publicKey;
let burnSlot = 0;
const P = new PublicKey(m.percolator), DEX = new PublicKey(m.dex);
const progs = [m.percolator, m.oracleAdapter, m.rewardModule, m.insuranceModule, m.oracleAmmMatcher, m.percolatorVault];
const watch = [...progs, m.dex, L.deriveDexVault(P, DEX)[0].toBase58(), m.markets.BTC.market, m.markets.ETH.market, m.ammVault.vault.state,
  m.markets.BTC.insPool, m.markets.BTC.bufPool, m.markets.ETH.insPool, m.markets.ETH.bufPool, F.toBase58()];
const jst = JSON.parse(fs.readFileSync(`${OUT}/../journey/state.json`, "utf8"));
const funderOwn = new Set<string>([m.prizes.userCross, m.markets.BTC.insReceipt, m.markets.BTC.bufReceipt, m.markets.ETH.insReceipt, m.markets.ETH.bufReceipt, m.ammVault.vault.receipt,
  ...Object.entries(jst.acc as Record<string, string>).filter(([k]) => k.startsWith("us-")).map(([, v]) => v),
  L.deriveDexVault(P, DEX)[0].toBase58() /* never alone: see below */]);
funderOwn.delete(L.deriveDexVault(P, DEX)[0].toBase58());
const userNames = new Map<string, string>([[F.toBase58(), "FUNDER"], [liqKey.publicKey.toBase58(), "liquidator"]]);
for (const n of ["tom", "olga", "vic", "lena", "ben", "wes"]) userNames.set(keypairFile(`${KEY_DIR}/ub-${n}.json`, false).kp.publicKey.toBase58(), n);
const LOADER = "BPFLoaderUpgradeab1e11111111111111111111111", SYS = "11111111111111111111111111111111", TOK = "TokenkegQfeZyiLWjYzkzrLWmmQ2uvWnokLuVvFMpQGcTtHw", ATA = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", CB = "ComputeBudget111111111111111111111111111111";

(async () => {
  for (const id of progs) {
    const pd = PublicKey.findProgramAddressSync([new PublicKey(id).toBuffer()], new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"))[0];
    const page = await conn.getSignaturesForAddress(pd, { limit: 20 }, "confirmed");
    for (const x of page) if (!x.err && x.slot > burnSlot) burnSlot = x.slot;
  }
  fs.writeFileSync(`${OUT}/burn-slot.txt`, `${burnSlot}\n`);
  say(`burn slot (latest successful tx on the 6 ProgramData accounts) ${burnSlot}`);
  const sigs = new Map<string, number>();
  for (const a of watch) {
    let before: string | undefined;
    for (;;) {
      const page = await conn.getSignaturesForAddress(new PublicKey(a), { before, limit: 1000 }, "confirmed");
      if (!page.length) break;
      for (const s of page) if (s.slot > burnSlot) sigs.set(s.signature, s.slot);
      if (page[page.length - 1].slot <= burnSlot) break;
      before = page[page.length - 1].signature;
    }
  }
  say(`${sigs.size} transactions after the burn slot ${burnSlot} touch the bed`);
  const out: any[] = []; let viol = 0, funderOwnerTx = 0, funderFeedTx = 0, failedTx = 0, loaderRejected = 0;
  const list = [...sigs.entries()].sort((x, y) => x[1] - y[1]);
  for (let i = 0; i < list.length; i += 50) {
    const chunk = list.slice(i, i + 50);
    let txs: (ParsedTransactionWithMeta | null)[] = [];
    for (let k = 0; ; k++) { try { txs = await conn.getParsedTransactions(chunk.map((c) => c[0]), { commitment: "confirmed", maxSupportedTransactionVersion: 0 }); break; } catch (e) { if (k > 4) throw e; await sleep(2000); } }
    txs.forEach((tx, j) => {
      const sig = chunk[j][0];
      if (!tx) { out.push({ sig, verdict: "NOT FOUND" }); viol++; return; }
      const keys = tx.transaction.message.accountKeys, signers = keys.filter((k) => k.signer).map((k) => k.pubkey.toBase58());
      const ixs = tx.transaction.message.instructions as any[];
      const created = new Set<string>(ixs.filter((x) => x.program === "system" && x.parsed?.type === "createAccount").map((x) => x.parsed.info.newAccount));
      const progIds = ixs.map((x) => x.programId.toBase58());
      const ok = !tx.meta?.err; if (!ok) failedTx++;
      const problems: string[] = [];
      if (ok && progIds.includes(LOADER)) problems.push("a BPF-loader instruction SUCCEEDED after the burn");
      if (!ok && progIds.includes(LOADER)) { loaderRejected++; out.push({ sig, slot: tx.slot, ok, signers: signers.map((s) => userNames.get(s) ?? s), programs: ["bpf-loader"], verdict: "OK (the former authority's loader instruction was REJECTED on chain: the expected post-burn proof)" }); return; }
      for (const s of signers) {
        if (s === F.toBase58()) {
          // every instruction that lists the funder as an account must be a mock_pyth write, an SPL / System / ATA op of its own wallet, or name one of its own accounts
          const bad = ixs.filter((x) => { const accs: string[] = (x.accounts ?? []).map((k: PublicKey) => k.toBase58()); const pid = x.programId.toBase58();
            const namesF = accs.includes(F.toBase58()) || (x.parsed?.info && JSON.stringify(x.parsed.info).includes(F.toBase58()));
            if (!namesF) return false;
            if (pid === MOCK_PYTH.toBase58() || pid === SYS || pid === TOK || pid === ATA || pid === CB) return false;
            return !accs.some((k) => funderOwn.has(k)); });
          if (bad.length) problems.push(`the funder signs ${bad.length} instruction(s) over accounts that are not its own (${bad.map((x) => x.programId.toBase58().slice(0, 6)).join(",")})`);
          else if (progIds.includes(MOCK_PYTH.toBase58())) funderFeedTx++; else funderOwnerTx++;
        } else if (!userNames.has(s) && !created.has(s)) problems.push(`unknown signer ${s}`);
      }
      if (problems.length) viol++;
      out.push({ sig, slot: tx.slot, ok, signers: signers.map((s) => userNames.get(s) ?? (created.has(s) ? "new-account" : s)), programs: [...new Set(progIds)].map((p) => (progs.includes(p) ? ["core", "adapter", "reward", "insurance", "matcher", "vault"][progs.indexOf(p)] : p === MOCK_PYTH.toBase58() ? "mock_pyth" : p.slice(0, 8))), verdict: problems.length ? problems.join("; ") : "OK" });
    });
  }
  fs.writeFileSync(`${OUT}/sigcheck.json`, JSON.stringify(out, null, 1) + "\n");
  const bySigner = new Map<string, number>(); for (const o of out) for (const s of o.signers ?? []) bySigner.set(s, (bySigner.get(s) ?? 0) + 1);
  say(`signers over ${out.length} post-burn transactions: ${[...bySigner.entries()].map(([k, v]) => `${k} ${v}`).join(", ")}`);
  say(`funder-signed: ${funderFeedTx} mock-Pyth feed writes (Pyth stand-in), ${funderOwnerTx} as owner of its own accounts; ${failedTx} transactions failed on chain (kept in the audit); ${loaderRejected} loader instructions of the former authority REJECTED on chain`);
  for (const o of out.filter((x) => !String(x.verdict).startsWith("OK"))) say(`  VIOLATION ${o.sig} slot ${o.slot}: ${o.verdict}`);
  say(viol === 0 ? "SIGCHECK PASS: no post-burn transaction needed an upgrade / admin key; no loader instruction succeeded" : `SIGCHECK FAIL: ${viol} violation(s)`);
  process.exit(viol === 0 ? 0 : 2);
})().catch((e) => { console.error("ERR", L.maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1500)); process.exit(1); });
