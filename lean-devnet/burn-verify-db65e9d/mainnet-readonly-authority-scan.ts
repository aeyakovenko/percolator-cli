// READ-ONLY mainnet scan (sends nothing, signs nothing): for the round-11 deployment in lean-mainnet-v8.json, which
// keys could still act on funds if the upgrade authority were burned? For every market: oracleAuth / insuranceAuth /
// bufferAuth / rewardRecipient read from the Market account and re-derived as PDAs of the pinned programs; the
// upgrade authority + code hash of each program; and the deployed code hash vs the db65e9d build.
//   npx tsx lean-devnet/burn-verify-db65e9d/mainnet-readonly-authority-scan.ts
import { Connection, PublicKey } from "@solana/web3.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const RPC = process.env.MAINNET_READ_RPC ?? "https://api.mainnet-beta.solana.com";
const conn = new Connection(RPC, "confirmed");
const m = JSON.parse(readFileSync(new URL("../../lean-mainnet-v8.json", import.meta.url), "utf8"));
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const BUILD = "/home/ubuntu/build-tree/db65e9d/percolator-lean/build";
const le64 = (n: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b; };
const pk = (d: Buffer, o: number) => new PublicKey(d.subarray(o, o + 32));
let bad = 0;
const ok = (c: boolean, s: string) => { if (!c) bad++; console.log(`  ${c ? "OK  " : "FAIL"} ${s}`); };

async function main() {
  const genesis = await conn.getGenesisHash();
  console.log(`RPC genesis ${genesis} (mainnet-beta = 5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d)`);
  const P = m.programs;
  console.log("\n[programs] upgrade authority (kept today by the owner's rule) and code hash vs the db65e9d build");
  for (const [name, e] of Object.entries<any>(P)) {
    const id = new PublicKey(e.id);
    const [pd] = PublicKey.findProgramAddressSync([id.toBuffer()], LOADER);
    const a = await conn.getAccountInfo(pd);
    if (!a) { ok(false, `${name}: no ProgramData`); continue; }
    const authOpt = a.data[12];
    const auth = authOpt === 1 ? pk(a.data, 13).toBase58() : "None";
    const local = readFileSync(`${BUILD}/${name}.so`);
    const onchain = a.data.subarray(45, 45 + local.length);
    const h = createHash("sha256").update(onchain).digest("hex");
    const tailZero = a.data.subarray(45 + local.length).every((x) => x === 0);
    ok(h === e.sha256 && h === createHash("sha256").update(local).digest("hex") && tailZero,
      `${name} ${e.id}: on-chain code sha256 ${h.slice(0, 16)}… == pin == db65e9d build (${local.length} B, rest of ProgramData zero: ${tailZero}); upgrade authority ${auth}`);
    console.log(`       ProgramData ${a.data.length} B = 45 + ${a.data.length - 45}: T-loader's size premise (len == 45 + ELF) ${a.data.length === 45 + local.length ? "HOLDS" : "does NOT hold"}`);
  }
  const ADP = new PublicKey(P.oracle_adapter.id), INS = new PublicKey(P.insurance_module.id), REW = new PublicKey(P.reward_module.id);
  console.log("\n[markets] every authority stored in the Market account is a PDA of a pinned program (no wallet)");
  for (const [sym, e] of Object.entries<any>(m.markets)) {
    const mk = new PublicKey(e.market);
    const a = await conn.getAccountInfo(mk);
    if (!a) { ok(false, `${sym}: market missing`); continue; }
    const d = a.data;
    const status = d[4];
    const oracleAuth = pk(d, 48), rewardRecipient = pk(d, 312), insAuth = pk(d, 368), bufAuth = pk(d, 408);
    const [orac] = PublicKey.findProgramAddressSync([Buffer.from("orac"), new PublicKey(e.adapterCfg).toBuffer()], ADP);
    const [rew] = PublicKey.findProgramAddressSync([Buffer.from("rewm"), new PublicKey(e.rewardCfg).toBuffer()], REW);
    const seeds = (tag: string) => [Buffer.from(tag), mk.toBuffer(), le64(BigInt(e.insCooldownSlots ?? 0)),
      ...(BigInt(e.insWithdrawDelaySlots ?? 0) > 0n ? [le64(BigInt(e.insWithdrawDelaySlots))] : [])];
    const [insPda] = PublicKey.findProgramAddressSync(seeds("ins_pool"), INS);
    const bseeds = [Buffer.from("buf_pool"), mk.toBuffer(), le64(BigInt(e.bufCooldownSlots ?? 0)),
      ...(BigInt(e.bufWithdrawDelaySlots ?? 0) > 0n ? [le64(BigInt(e.bufWithdrawDelaySlots))] : [])];
    const [bufPda] = PublicKey.findProgramAddressSync(bseeds, INS);
    console.log(`  ${sym} market ${e.market} status ${status} (0 = ACTIVE)`);
    ok(oracleAuth.equals(orac), `${sym} oracleAuth ${oracleAuth.toBase58()} == adapter PDA ["orac", cfg] (cfg pins the Pyth feed id + feed owner; no instruction re-points it)`);
    ok(insAuth.equals(insPda), `${sym} insuranceAuth ${insAuth.toBase58()} == InsuranceModule pool PDA ["ins_pool", market, cooldown, delay]`);
    ok(bufAuth.equals(bufPda), `${sym} bufferAuth ${bufAuth.toBase58()} == InsuranceModule BUFFER pool PDA ["buf_pool", market, cooldown, delay]`);
    ok(rewardRecipient.equals(rew), `${sym} rewardRecipient ${rewardRecipient.toBase58()} == RewardModule auth PDA ["rewm", rewardCfg]`);
    for (const [what, k] of [["oracleAuth", oracleAuth], ["insuranceAuth", insAuth], ["bufferAuth", bufAuth], ["rewardRecipient", rewardRecipient]] as const)
      ok(!PublicKey.isOnCurve(k.toBytes()), `${sym} ${what} is off-curve (no private key exists)`);
  }
  console.log("\n[all markets of the core program] (getProgramAccounts, 464 B): any wallet (on-curve) authority left on ANY market, incl. retired ones?");
  const CORE = new PublicKey(P.percolator.id);
  const all = await conn.getProgramAccounts(CORE, { filters: [{ dataSize: 464 }] });
  const u64 = (d: Buffer, o: number) => d.readBigUInt64LE(o);
  for (const { pubkey, account } of all) {
    const d = account.data;
    const auths = [["oracleAuth", pk(d, 48)], ["rewardRecipient", pk(d, 312)], ["insuranceAuth", pk(d, 368)], ["bufferAuth", pk(d, 408)]] as const;
    const wallets = auths.filter(([, k]) => !k.equals(PublicKey.default) && PublicKey.isOnCurve(k.toBytes())).map(([w, k]) => `${w}=${k.toBase58()} (WALLET)`);
    const zero = auths.filter(([, k]) => k.equals(PublicKey.default)).map(([w]) => w);
    console.log(`  market ${pubkey.toBase58()} id ${u64(d, 8)} status ${d[4]} I ${u64(d, 184)} B ${u64(d, 400)} F ${u64(d, 304)} oiL ${u64(d, 208)} oiS ${u64(d, 216)} legs ${u64(d, 288)}` +
      ` | ${wallets.length ? wallets.join(", ") : "no wallet authority"}${zero.length ? ` | zero: ${zero.join(",")}` : ""}`);
    if (wallets.length) bad++;
  }
  console.log(`\nverdict: ${bad === 0 ? "no wallet key is stored as an authority of any market of the core program; the only key over funds is the upgrade authority" : `${bad} finding(s): a market of the core program still stores a WALLET authority (it survives an upgrade-key burn) or a check failed — see above`}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
