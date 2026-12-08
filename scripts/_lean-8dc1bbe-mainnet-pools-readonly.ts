/**
 * MAINNET, READ-ONLY (getAccountInfo / getProgramAccounts; no keypair is loaded, no transaction is built):
 * what an in-place upgrade of the live insurance_module to 8dc1bbe would strand. For every market of the round-5
 * manifest: its pool (which seeds its address has), the insurance behind it and every receipt of the pool.
 *   npx tsx scripts/_lean-8dc1bbe-mainnet-pools-readonly.ts [manifest] [out.json]
 */
import fs from "fs";
import { PublicKey } from "@solana/web3.js";
import { maskSecrets, parseMarket, parseInsPool, insPoolSeedsOf, insPoolPayable, insModuleRevOfCode, insWithdrawPayout, insLateDepositProblem, discoverModuleInsReceipts, V2_CODE_BY_REV, STATUS } from "../src/lean/index.js";
import { HOME, U, makeConn, acct, readManifest, writeManifest, programCodeHash } from "./_r4-eth-lib.js";

const MANI = process.argv[2] ?? "lean-mainnet-v2-funded.json", OUT = process.argv[3] ?? "lean-devnet/8dc1bbe/proof/mainnet-pools-readonly.json";
const mani = readManifest(MANI);
const conn = makeConn(process.env.MAINNET_RPC_URL ?? `https://mainnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`);
const say = (l: string) => console.log(maskSecrets(l));
(async () => {
  const genesis = await conn.getGenesisHash();
  if (genesis !== "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d") throw new Error("not mainnet-beta");
  const P = new PublicKey(mani.percolator), INSM = new PublicKey(mani.insuranceModule), us = mani.upgradeAuthority as string;
  const OLD = V2_CODE_BY_REV["08abab6"].insurance_module, NEW = V2_CODE_BY_REV["8dc1bbe"].insurance_module;
  const h = (await programCodeHash(conn, INSM, OLD.len))!, rev = insModuleRevOfCode(h.sha256);
  say(`mainnet (READ-ONLY) @slot ${await conn.getSlot("confirmed")} — insurance_module ${INSM.toBase58()}: code sha256 ${h.sha256} = ${rev === "legacy" ? "the 08abab6 build" : rev ?? "UNKNOWN"}, code space ${h.codeLen} B (the 8dc1bbe ELF is ${NEW.len} B: ${h.codeLen < NEW.len ? `ExtendProgram needed, ${NEW.len - h.codeLen} B short` : "fits"}), upgrade authority ${h.authority}`);
  const out: any = { readAt: new Date().toISOString(), cluster: "mainnet-beta", readOnly: true, manifest: MANI, percolator: P.toBase58(), insuranceModule: { id: INSM.toBase58(), sha256: h.sha256, rev, codeSpace: h.codeLen, upgradeAuthority: h.authority }, markets: {} };
  let ours = 0n, others = 0n, total = 0n;
  for (const [s, e] of Object.entries<any>(mani.markets)) {
    const mkt = new PublicKey(e.market), m = parseMarket((await acct(conn, mkt))!), pool = m.insuranceAuth!;
    const pb = await acct(conn, pool), pl = pb ? parseInsPool(pb) : null;
    const seeds = pl ? insPoolSeedsOf(INSM, mkt, pool, pl.cooldownSlots) : null;
    const rcs = pl ? await discoverModuleInsReceipts(conn, INSM, { pool }) : [];
    const rows = rcs.map((r) => ({ receipt: r.address.toBase58(), owner: r.data.owner.toBase58(), ours: r.data.owner.toBase58() === us, shares: r.data.shares, cash: insWithdrawPayout(r.data.shares, m.insurance, pl!.totalShares) }));
    for (const r of rows) { if (r.ours) ours += r.cash; else others += r.cash; }
    total += m.insurance;
    const guard = insLateDepositProblem(m);
    // how the 8dc1bbe Withdraw CPI would fail: its signer seeds are ["ins_pool", market, cooldown u64 LE, the STORED bump]
    let mode = "n/a";
    if (pl && seeds === "legacy") {
      const cd = Buffer.alloc(8); cd.writeBigUInt64LE(pl.cooldownSlots, 0);
      try { const a = PublicKey.createProgramAddressSync([Buffer.from("ins_pool"), mkt.toBuffer(), cd, Buffer.from([pl.bump])], INSM); mode = `PrivilegeEscalation (the seeds sign for ${a.toBase58()}, not the pool)`; }
      catch { mode = "ProgramFailedToComplete (the seeds are no program address at all)"; }
    }
    say(`  ${s} market ${mkt.toBase58()} (${Object.entries(STATUS).find(([, v]) => v === m.status)?.[0]}): pool ${pool.toBase58()} seeds ${seeds ?? "?"}, cooldown ${pl?.cooldownSlots}, totalShares ${pl?.totalShares}; insurance $${U(m.insurance)}, insFronted $${U(m.insFronted)}, maxFrontBps ${m.maxFrontBps}; under an 8dc1bbe module: Withdraw ${seeds && insPoolPayable(seeds, "cooldown") ? "pays" : `FAILS — ${mode} (stranded)`}, Deposit ${guard ? `refused ${guard.code}` : "still accepted"}`);
    for (const r of rows) say(`      receipt ${r.receipt} owner ${r.owner}${r.ours ? " (OURS)" : " (THIRD PARTY)"}: ${r.shares} shares = $${U(r.cash)} cash now`);
    out.markets[s] = { market: mkt.toBase58(), status: m.status, pool: pool.toBase58(), poolSeeds: seeds, cooldownSlots: pl?.cooldownSlots.toString() ?? null, totalShares: pl?.totalShares.toString() ?? null, insurance: m.insurance.toString(), insFronted: m.insFronted.toString(),
      maxFrontBps: m.maxFrontBps.toString(), payableUnder8dc1bbe: !!seeds && insPoolPayable(seeds, "cooldown"), withdrawFailureUnder8dc1bbe: mode, depositUnder8dc1bbe: guard ? `refused ${guard.code}` : "accepted",
      receipts: rows.map((r) => ({ ...r, shares: r.shares.toString(), cash: r.cash.toString() })) };
  }
  out.totals = { insurance: total.toString(), oursCash: ours.toString(), thirdPartyCash: others.toString() };
  say(`  total insurance behind module pools $${U(total)}: our receipts $${U(ours)}, third-party receipts $${U(others)}`);
  writeManifest(OUT, out);
  say(`-> ${OUT}`);
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e))); process.exit(1); });
